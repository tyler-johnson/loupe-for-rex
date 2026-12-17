package main

import (
	"embed"
	"log"
	"os"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

//go:embed all:frontend/dist
var assets embed.FS

func init() {
	application.RegisterEvent[RexState]("rex:state-changed")
	application.RegisterEvent[DirChangedEvent]("fs:dir-changed")
	application.RegisterEvent[FileChangedEvent]("fs:file-changed")
	application.RegisterEvent[ContextMenuActionEvent]("ui:context-action")
	application.RegisterEvent[AppCommandEvent]("ui:app-command")
	application.RegisterEvent[OpenTargetRequest]("ui:open-target")
	application.RegisterEvent[UpdateProgressEvent]("update:progress")
	application.RegisterEvent[UpdateInfo]("update:available")
	application.RegisterEvent[AppSettings]("settings:changed")
	application.RegisterEvent[WorkspacesState]("workspaces:state-changed")
}

func main() {
	// Fast-exit CLI subcommands (`loupe skill setup|status|remove|print`) before launching Wails GUI.
	if len(os.Args) >= 2 && os.Args[1] == "skill" {
		os.Exit(handleSkillCLI(os.Args[2:]))
	}

	cliFlags := parseCLIFlags(os.Args[1:])

	// Before launching Wails / SingleInstance:
	// 1. If the HTTPS link redirector setting is enabled and a `loupe://` URL targets a
	//    remote Rex client (explicit `&client=<device>` or `$REX_BLOCK`'s active owner),
	//    hand off via `rex open --client <id> <https-redirect-url>` to that device.
	// 2. Forward matching `loupe://` deep links to any running isolated `--session` window
	//    so they route directly without touching main Loupe.
	// 3. Forward to any running main Loupe instance over localhost IPC. On Windows this
	//    crosses the Session 0 -> Session 1 boundary (e.g. shells/agents spawned by the
	//    rex-server Windows service reaching the desktop Loupe app), where Wails's
	//    Win32 mutex + WM_COPYDATA single-instance check cannot cross sessions.
	if !cliFlags.Demo && cliFlags.SessionFilter == "" {
		if tryRouteCLIArgsToRemoteRexClient(os.Args[1:]) {
			return
		}
		if tryForwardCLIArgsToIsolatedSession(os.Args[1:]) {
			return
		}
		wd, _ := os.Getwd()
		if tryForwardToMainInstance(os.Args, wd) {
			return
		}
		if isRunningInSession0() {
			if tryLaunchMainInstanceFromSession0(os.Args, wd) {
				return
			}
			log.Printf("loupe: cannot launch desktop GUI from Windows Session 0 and no running Loupe instance answered; open Loupe for Rex on your desktop first")
			os.Exit(1)
		}
	}

	var demoBackend *DemoBackend
	if cliFlags.Demo {
		var err error
		demoBackend, err = NewDemoBackend(cliFlags.DemoPreset, cliFlags.DemoTheme)
		if err != nil {
			log.Fatalf("failed to initialize demo workspace: %v", err)
		}
	}

	registry := NewRootRegistry()
	remoteCache := NewRemoteCache()
	watcherService := NewWatcherService()
	settingsService := NewSettingsService()
	rexService := NewRexService(registry, watcherService, settingsService)
	fileService := NewFileService(registry, watcherService, rexService, remoteCache, settingsService)
	gitService := NewGitService(registry, watcherService)
	deepLinkService := NewDeepLinkService(rexService)
	agentIntegrationService := NewAgentIntegrationService()
	agentIntegrationService.setSettings(settingsService)
	updateService := NewUpdateService(settingsService)
	windowService := NewWindowService()
	workspaceService := NewWorkspaceService(fileService, settingsService, rexService)

	if demoBackend != nil {
		settingsService.setDemo(demoBackend)
		rexService.setDemo(demoBackend)
		fileService.setDemo(demoBackend)
		gitService.setDemo(demoBackend)
		agentIntegrationService = newAgentIntegrationServiceWithHome(demoBackend.homeDir)
		agentIntegrationService.setSettings(settingsService)
		updateService.setDemo(demoBackend)
		workspaceService.setDemo(true)
		workspaceService.seedDemoWorkspaces(demoBackend.DemoWorkspaces())
	}

	isolatedSession := cliFlags.SessionFilter != ""
	noRemotes := cliFlags.NoRemotes || isolatedSession
	if isolatedSession || noRemotes {
		rexService.SetSessionFilter(cliFlags.SessionFilter, noRemotes)
	}
	if isolatedSession {
		// Isolated --session windows run cleanly alongside an existing Loupe instance
		// without mutating persisted settings, state, or running passive update checks.
		settingsService.setReadOnly(true)
		fileService.setReadOnly(true)
		updateService.setDisableAutoChecks(true)
		workspaceService.setReadOnly(true)
	}

	var singleInstance *application.SingleInstanceOptions
	if demoBackend == nil && !isolatedSession {
		singleInstance = &application.SingleInstanceOptions{
			UniqueID: "dev.loupe.rex",
			OnSecondInstanceLaunch: func(data application.SecondInstanceData) {
				deepLinkService.handleSecondInstance(data)
			},
		}
	}

	app := application.New(application.Options{
		Name:        "Loupe for Rex",
		Description: "Lightweight cross-platform desktop companion for Rex",
		Services: []application.Service{
			application.NewService(watcherService),
			application.NewService(settingsService),
			application.NewService(fileService),
			application.NewService(gitService),
			application.NewService(rexService),
			application.NewService(deepLinkService),
			application.NewService(agentIntegrationService),
			application.NewService(updateService),
			application.NewService(windowService),
			application.NewService(workspaceService),
		},
		OnShutdown: func() {
			workspaceService.snapshotOpenWindowsForQuit()
		},
		SingleInstance: singleInstance,
		Assets: application.AssetOptions{
			Handler:        application.AssetFileServerFS(assets),
			Middleware:     LocalAssetMiddleware(registry, rexService, remoteCache),
			DisableLogging: true,
		},
		Windows: platformWindowsOptions(),
		Mac: application.MacOptions{
			// Keep the main macOS app alive in the Dock after closing the window (Cmd+Q quits),
			// while still exiting isolated `--session` and `--demo` runs when their window closes.
			ApplicationShouldTerminateAfterLastWindowClosed: isolatedSession || demoBackend != nil,
		},
	})

	watcherService.setApp(app)
	rexService.setApp(app)
	fileService.setApp(app)
	gitService.setApp(app)
	settingsService.setApp(app)
	deepLinkService.setApp(app)
	updateService.setApp(app)
	windowService.setApp(app)
	windowService.setWorkspaces(workspaceService)
	workspaceService.setApp(app)
	deepLinkService.setWorkspaces(workspaceService)

	rexService.setLoupeURLHandler(func(rawURL, host, sessionID, blockID string) {
		deepLinkService.handleURL(rawURL, host, sessionID, blockID)
	})

	if demoBackend == nil {
		if !isolatedSession {
			// Register user-level `loupe://` protocol handler (HKCU on Windows, no-op on macOS/Linux)
			// and interactive desktop launcher task (Windows Session 0 -> Session 1 auto-launch).
			_ = registerURLScheme()
			go ensureInteractiveLauncherTaskForCurrentExe()
		}

		// Queue any cold-start CLI arguments (`loupe path/to/file.md`, `loupe "loupe://..."`).
		if len(os.Args) > 1 {
			wd, _ := os.Getwd()
			deepLinkService.enqueueColdStartArgs(os.Args[1:], wd)
		}
	}

	app.Event.OnApplicationEvent(events.Common.ApplicationLaunchedWithUrl, func(event *application.ApplicationEvent) {
		if event == nil || event.Context() == nil {
			return
		}
		if rawURL := event.Context().URL(); rawURL != "" {
			if !isolatedSession && demoBackend == nil {
				if tryRouteURLToRemoteRexClient(rawURL, settingsService.GetSettings().UseWebLinkRedirect) {
					return
				}
				if tryForwardURLToIsolatedSession(rawURL) {
					return
				}
			}
			deepLinkService.handleURL(rawURL, "", "", "")
		}
	})

	// AppKit re-delivers bare argv entries as opened files, including the values of our
	// own flags (`--size 1360x820`); those must not be opened as tabs.
	startupWD, _ := os.Getwd()
	cliFlagValues := newCLIFlagValueSet(os.Args[1:], startupWD)
	openFile := func(f string) {
		if cliFlagValues.contains(f) {
			return
		}
		deepLinkService.handleOpenFile(f)
	}

	app.Event.OnApplicationEvent(events.Common.ApplicationOpenedWithFile, func(event *application.ApplicationEvent) {
		if event == nil || event.Context() == nil {
			return
		}
		ctx := event.Context()
		if files := ctx.OpenedFiles(); len(files) > 0 {
			for _, f := range files {
				openFile(f)
			}
			return
		}
		if filename := ctx.Filename(); filename != "" {
			openFile(filename)
		}
	})

	winWidth, winHeight := 1280, 820
	if cliFlags.Width > 0 && cliFlags.Height > 0 {
		winWidth, winHeight = cliFlags.Width, cliFlags.Height
	}
	workspaceService.setDefaultSize(winWidth, winHeight)

	if demoBackend == nil {
		settingsService.ensureLoaded()
		fileService.ensureStateLoaded()
	}

	deepLinkService.setWindowFactory(workspaceService.ensureMainWindow)
	configurePlatformMenu(app, workspaceService)
	app.Event.OnApplicationEvent(events.Common.ApplicationStarted, func(_ *application.ApplicationEvent) {
		workspaceService.clampStartupWindowsToScreens()
	})
	workspaceService.openInitialWindows(cliFlags.Workspace)

	var ipcServer *sessionIPCServer
	if isolatedSession && demoBackend == nil {
		var err error
		ipcServer, err = startSessionIPCServer(
			cliFlags.SessionFilter,
			func(req OpenTargetRequest) bool {
				if req.Host != "" {
					return false
				}
				return rexService.MatchesIsolatedTarget(req.BlockID, req.SessionID)
			},
			func(rawURL string) {
				deepLinkService.HandleURL(rawURL)
			},
		)
		if err != nil {
			log.Printf("loupe: warning: failed to start isolated session IPC server: %v", err)
		} else {
			defer ipcServer.Close()
		}
	} else if demoBackend == nil {
		var err error
		ipcServer, err = startMainIPCServer(func(args []string, workingDir string) {
			deepLinkService.handleSecondInstance(application.SecondInstanceData{
				Args:       args,
				WorkingDir: workingDir,
			})
		})
		if err != nil {
			log.Printf("loupe: warning: failed to start main loopback IPC server: %v", err)
		} else {
			defer ipcServer.Close()
		}
		// Drain any Session 0 cold-start launch requests queued while Loupe was starting.
		for _, entry := range drainPendingLaunchQueue() {
			if len(entry.Args) > 1 {
				deepLinkService.enqueueColdStartArgs(entry.Args[1:], entry.WorkingDir)
			}
		}
	}

	err := app.Run()
	if ipcServer != nil {
		ipcServer.Close()
	}
	if err != nil {
		log.Fatal(err)
	}
}
