//go:build darwin

package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

func hideCmdWindow(_ *exec.Cmd) {
	// Not needed on macOS.
}

func isRunningInSession0() bool {
	return false
}

func ensureInteractiveLauncherTaskForCurrentExe() {
	// Windows Session 0 -> Session 1 launcher only.
}

func tryLaunchMainInstanceFromSession0(_ []string, _ string) bool {
	return false
}

func revealInFileManager(targetPath string) error {
	cleanPath, err := filepath.Abs(filepath.Clean(targetPath))
	if err != nil {
		return err
	}
	return exec.Command("open", "-R", cleanPath).Start()
}

func openWithDefaultApp(targetPath string) error {
	target := strings.TrimSpace(targetPath)
	lower := strings.ToLower(target)
	if !strings.HasPrefix(lower, "http://") && !strings.HasPrefix(lower, "https://") && !strings.HasPrefix(lower, "mailto:") && !strings.HasPrefix(lower, "file://") {
		absPath, err := filepath.Abs(filepath.Clean(target))
		if err != nil {
			return err
		}
		target = absPath
	}
	return exec.Command("open", target).Start()
}

func findRexBinaryOS() string {
	if p, err := exec.LookPath("rex"); err == nil && p != "" && isRexCLIBinary(p) {
		return p
	}

	homeDir, _ := os.UserHomeDir()
	candidates := []string{
		"/opt/homebrew/bin/rex",
		"/usr/local/bin/rex",
		filepath.Join(homeDir, ".local", "bin", "rex"),
		filepath.Join(homeDir, ".cargo", "bin", "rex"),
		// Rex.app installs and auto-updates its CLI/server here; this is what Rex's own
		// terminals put on PATH, but Finder-launched apps never see that PATH entry.
		filepath.Join(homeDir, "Library", "Application Support", "com.superlogical.rex",
			"RexServer", "Versions", "Current", "Rex Server.app", "Contents", "MacOS", "rex"),
		// CLI bundled inside Rex.app (used to seed the location above).
		"/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex",
		filepath.Join(homeDir, "Applications", "Rex.app", "Contents", "Helpers", "Rex Server.rex", "Contents", "MacOS", "rex"),
		// Legacy location. On the default case-insensitive APFS volume a plain os.Stat of
		// this path matches the Rex GUI executable "Rex", which never exits when invoked as
		// `rex ls --json`; isRexCLIBinary rejects that case-only match.
		"/Applications/Rex.app/Contents/MacOS/rex",
	}

	for _, c := range candidates {
		if c == "" {
			continue
		}
		if isRexCLIBinary(c) {
			return c
		}
	}

	// Fallback: ask login shell for PATH resolution when launched from Finder.
	shells := []string{os.Getenv("SHELL"), "/bin/zsh", "/bin/bash"}
	for _, sh := range shells {
		if sh == "" {
			continue
		}
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		out, err := exec.CommandContext(ctx, sh, "-lc", "command -v rex").Output()
		cancel()
		if err == nil {
			found := strings.TrimSpace(string(out))
			if found != "" && isRexCLIBinary(found) {
				return found
			}
		}
	}

	return ""
}

// isRexCLIBinary reports whether path is a regular file whose on-disk name is exactly
// "rex". os.Stat alone is not enough on case-insensitive volumes: ".../MacOS/rex" would
// also match the Rex GUI app binary ".../MacOS/Rex".
func isRexCLIBinary(path string) bool {
	info, err := os.Stat(path)
	if err != nil || info.IsDir() {
		return false
	}
	entries, err := os.ReadDir(filepath.Dir(path))
	if err != nil {
		return false
	}
	base := filepath.Base(path)
	for _, e := range entries {
		if e.Name() == base {
			return true
		}
	}
	return false
}

func osName() string {
	return "darwin"
}

func fileManagerLabel() string {
	return "Reveal in Finder"
}

func platformWindowsOptions() application.WindowsOptions {
	return application.WindowsOptions{}
}

func configurePlatformMenu(app *application.App, workspaces *WorkspaceService) {
	menu := app.Menu.New()
	menu.AddRole(application.AppMenu)

	ensureMain := func() *application.WebviewWindow {
		if workspaces == nil {
			return nil
		}
		return workspaces.ensureMainWindow()
	}

	emitCmd := func(cmd string) func(*application.Context) {
		return func(_ *application.Context) {
			if len(app.Window.GetAll()) == 0 {
				if win := ensureMain(); win != nil {
					win.Show()
					win.Focus()
				}
			}
			targetID := mainWorkspaceID
			if workspaces != nil {
				targetID = workspaces.focusedWindowInstanceID()
			}
			app.Event.Emit("ui:app-command", AppCommandEvent{
				Command:        cmd,
				TargetWindowID: targetID,
			})
		}
	}

	fileMenu := menu.AddSubmenu("File")
	fileMenu.Add("New Window").SetAccelerator("CmdOrCtrl+N").OnClick(func(_ *application.Context) {
		if win := ensureMain(); win != nil {
			focusWebviewWindow(win)
		}
	})
	fileMenu.Add("Open Folder...").SetAccelerator("CmdOrCtrl+O").OnClick(emitCmd("file.open-folder"))
	fileMenu.Add("Quick Open...").SetAccelerator("CmdOrCtrl+P").OnClick(emitCmd("file.quick-open"))
	fileMenu.AddSeparator()
	fileMenu.Add("Save").SetAccelerator("CmdOrCtrl+S").OnClick(emitCmd("file.save"))
	fileMenu.Add("Close Tab").SetAccelerator("CmdOrCtrl+W").OnClick(emitCmd("file.close-tab"))
	fileMenu.Add("Close All Tabs").OnClick(emitCmd("file.close-all"))
	fileMenu.AddSeparator()
	fileMenu.Add("Settings...").SetAccelerator("CmdOrCtrl+,").OnClick(emitCmd("app.settings"))

	editMenu := menu.AddSubmenu("Edit")
	editMenu.AddRole(application.Undo)
	editMenu.AddRole(application.Redo)
	editMenu.AddSeparator()
	editMenu.AddRole(application.Cut)
	editMenu.AddRole(application.Copy)
	editMenu.AddRole(application.Paste)
	editMenu.AddSeparator()
	editMenu.AddRole(application.SelectAll)
	editMenu.AddSeparator()
	editMenu.Add("Find").SetAccelerator("CmdOrCtrl+F").OnClick(emitCmd("edit.find"))
	editMenu.Add("Find and Replace").SetAccelerator("Option+CmdOrCtrl+F").OnClick(emitCmd("edit.replace"))
	editMenu.AddSeparator()
	editMenu.Add("Toggle Line Comment").SetAccelerator("CmdOrCtrl+/").OnClick(emitCmd("edit.toggle-comment"))
	editMenu.Add("Word Wrap").SetAccelerator("Alt+Z").OnClick(emitCmd("edit.toggle-word-wrap"))
	editMenu.AddSeparator()
	editMenu.Add("Copy Relative Path").OnClick(emitCmd("edit.copy-relative"))
	editMenu.Add("Copy Absolute Path").OnClick(emitCmd("edit.copy-absolute"))
	editMenu.Add("Send Active File to Rex").OnClick(emitCmd("edit.send-rex"))

	viewMenu := menu.AddSubmenu("View")
	viewMenu.Add("Toggle Sidebar").SetAccelerator("CmdOrCtrl+B").OnClick(emitCmd("view.toggle-sidebar"))
	viewMenu.Add("Move Sidebar Left / Right").OnClick(emitCmd("view.toggle-sidebar-position"))
	viewMenu.Add("Show Git-Ignored Files").OnClick(emitCmd("view.toggle-hidden"))
	viewMenu.Add("Toggle Preview / Source").SetAccelerator("CmdOrCtrl+Shift+V").OnClick(emitCmd("view.toggle-preview"))
	viewMenu.AddSeparator()
	viewMenu.Add("Refresh Rex Sessions").OnClick(emitCmd("rex.refresh"))

	windowMenu := menu.AddSubmenu("Window")
	windowMenu.Add("Workspace Switcher...").SetAccelerator("CmdOrCtrl+Shift+W").OnClick(emitCmd("window.switcher"))
	windowMenu.Add("Focus Main Window").SetAccelerator("CmdOrCtrl+Shift+M").OnClick(func(_ *application.Context) {
		if workspaces != nil {
			_ = workspaces.FocusOrOpenMainWindow()
		}
	})
	windowMenu.Add("Reopen Last Workspace Set").OnClick(func(_ *application.Context) {
		if workspaces != nil {
			_ = workspaces.ReopenLastWorkspaceSet()
		}
	})
	windowMenu.AddSeparator()
	windowMenu.Add("Customize Workspace...").OnClick(emitCmd("window.customize"))

	app.Menu.SetApplicationMenu(menu)

	// Reopen/recreate the main window when clicking the macOS Dock icon after closing all windows.
	app.Event.OnApplicationEvent(events.Mac.ApplicationShouldHandleReopen, func(event *application.ApplicationEvent) {
		if event != nil && event.Context() != nil && event.Context().HasVisibleWindows() {
			return
		}
		windows := app.Window.GetAll()
		if len(windows) == 0 {
			if win := ensureMain(); win != nil {
				win.Show()
				win.Focus()
			}
			return
		}
		for _, win := range windows {
			if win.IsMinimised() {
				win.UnMinimise()
			}
			win.Show()
			win.Focus()
		}
	})
}

func normalizePathForCompare(p string) string {
	return filepath.Clean(p)
}

func registerURLScheme() error {
	// URL scheme registration on macOS is declared via CFBundleURLTypes in Info.plist.
	return nil
}

func shSingleQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'"'"'`) + "'"
}

func applyDownloadedUpdate(
	info UpdateInfo,
	downloadedPath string,
	exePath string,
	emit func(UpdateProgressEvent),
	quit func(),
) error {
	if emit == nil {
		emit = func(UpdateProgressEvent) {}
	}

	switch info.InstallKind {
	case "app-bundle":
		targetBundle := macAppBundlePath(exePath)
		if targetBundle == "" {
			target := info.ReleaseURL
			if target == "" {
				target = defaultGitHubReleasesPageURL
			}
			return openWithDefaultApp(target)
		}

		tempDir := filepath.Dir(downloadedPath)
		extractDir := filepath.Join(tempDir, "extracted")
		if err := os.MkdirAll(extractDir, 0755); err != nil {
			return fmt.Errorf("create extract dir: %w", err)
		}

		emit(UpdateProgressEvent{
			Stage:   "extracting",
			Percent: 100,
			Message: "Extracting Loupe for Rex.app...",
		})
		if out, err := exec.Command("ditto", "-xk", downloadedPath, extractDir).CombinedOutput(); err != nil {
			return fmt.Errorf("ditto extract failed: %v (%s)", err, strings.TrimSpace(string(out)))
		}

		newBundle := filepath.Join(extractDir, "Loupe for Rex.app")
		if !dirExists(newBundle) {
			entries, _ := os.ReadDir(extractDir)
			for _, e := range entries {
				if e.IsDir() && strings.HasSuffix(e.Name(), ".app") {
					newBundle = filepath.Join(extractDir, e.Name())
					break
				}
			}
		}
		if !dirExists(newBundle) {
			return fmt.Errorf("no .app bundle found inside %s", filepath.Base(downloadedPath))
		}

		emit(UpdateProgressEvent{
			Stage:   "installing",
			Percent: 100,
			Message: "Installing update and restarting...",
		})

		scriptPath := filepath.Join(tempDir, "apply-update.sh")
		script := fmt.Sprintf(`#!/bin/sh
TARGET_PID=%d
TARGET_APP=%s
NEW_APP=%s
TEMP_DIR=%s

i=0
while [ "$i" -lt 60 ]; do
  if ! kill -0 "$TARGET_PID" 2>/dev/null; then
    break
  fi
  sleep 0.25
  i=$((i + 1))
done

rm -rf "${TARGET_APP}.bak"
if mv "$TARGET_APP" "${TARGET_APP}.bak"; then
  if mv "$NEW_APP" "$TARGET_APP"; then
    rm -rf "${TARGET_APP}.bak"
    open -a "$TARGET_APP"
  else
    mv "${TARGET_APP}.bak" "$TARGET_APP"
  fi
fi

rm -rf "$TEMP_DIR"
`, os.Getpid(), shSingleQuote(targetBundle), shSingleQuote(newBundle), shSingleQuote(tempDir))

		if err := os.WriteFile(scriptPath, []byte(script), 0700); err != nil {
			return fmt.Errorf("write macOS update script: %w", err)
		}

		cmd := exec.Command("/bin/sh", scriptPath)
		cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
		if err := cmd.Start(); err != nil {
			return fmt.Errorf("start macOS update helper: %w", err)
		}

		emit(UpdateProgressEvent{
			Stage:   "ready",
			Percent: 100,
			Message: "Restarting Loupe for Rex...",
		})
		if quit != nil {
			time.AfterFunc(300*time.Millisecond, quit)
		}
		return nil

	default:
		target := downloadedPath
		if target == "" || !strings.HasSuffix(strings.ToLower(target), ".dmg") {
			target = info.ReleaseURL
			if target == "" {
				target = defaultGitHubReleasesPageURL
			}
		}
		if err := openWithDefaultApp(target); err != nil {
			return err
		}
		emit(UpdateProgressEvent{
			Stage:   "ready",
			Percent: 100,
			Message: "Opened update package.",
		})
		return nil
	}
}
