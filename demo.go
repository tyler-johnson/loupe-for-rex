package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	demoLocalSessionID  = "demo-sess-local"
	demoLocalWindowID   = "demo-win-local"
	demoLocalBlockMain  = "demo-blk-claude"
	demoLocalBlockAux   = "demo-blk-server"
	demoRemoteHostID    = "host-build-box"
	demoRemoteHostLabel = "build-box"
	demoRemoteEndpoint  = "ssh://build-box.internal"
	demoRemoteSessionID = "demo-sess-remote"
	demoRemoteWindowID  = "demo-win-remote"
	demoRemoteBlockMain = "demo-blk-codex"
	demoRemoteRootPath  = "/srv/gpu-train"

	minWindowWidth  = 800
	maxWindowWidth  = 3840
	minWindowHeight = 600
	maxWindowHeight = 2160
)

// CLIFlags holds startup CLI configuration parsed before launching Wails.
type CLIFlags struct {
	Demo          bool
	Width         int
	Height        int
	DemoPreset    string
	DemoTheme     string
	SessionFilter string
	NoRemotes     bool
	Workspace     string
}

// DemoExpandedDir describes a sidebar tree directory to pre-expand on demo startup.
type DemoExpandedDir struct {
	Host      string `json:"host"`
	Path      string `json:"path"`
	SessionID string `json:"sessionId"`
	BlockID   string `json:"blockId"`
}

// DemoTabSpec describes an initial editor/preview tab opened by a demo preset.
type DemoTabSpec struct {
	Host     string `json:"host"`
	Path     string `json:"path"`
	RootPath string `json:"rootPath"`
	ViewMode string `json:"viewMode"` // "preview" | "split" | "source"
}

// DemoPresetState is returned to the frontend when --demo is active so the UI
// opens reproducible tabs, expanded tree nodes, and modals automatically.
type DemoPresetState struct {
	Active                  bool              `json:"active"`
	Preset                  string            `json:"preset"`
	Theme                   string            `json:"theme"`
	LocalRootPath           string            `json:"localRootPath"`
	DisplayLocalRoot        string            `json:"displayLocalRoot"`
	ExpandedDirs            []DemoExpandedDir `json:"expandedDirs"`
	Tabs                    []DemoTabSpec     `json:"tabs"`
	ActiveTabIndex          int               `json:"activeTabIndex"`
	ExplorerViewMode        string            `json:"explorerViewMode"`
	OpenSettingsTab         string            `json:"openSettingsTab"`
	OpenWorkspaceSwitcher   bool              `json:"openWorkspaceSwitcher"`
	OpenContextMenuHost     string            `json:"openContextMenuHost"`
	OpenContextMenuPath     string            `json:"openContextMenuPath"`
	OpenContextMenuRootPath string            `json:"openContextMenuRootPath"`
	OpenContextMenuSubmenu  bool              `json:"openContextMenuSubmenu"`
}

// isCLIFlagWithValue returns true for Loupe startup flags whose value is passed as the next CLI argument.
func isCLIFlagWithValue(arg string) bool {
	switch strings.ToLower(strings.TrimSpace(arg)) {
	case "--size", "--demo-preset", "--demo-theme", "--session", "--workspace":
		return true
	default:
		return false
	}
}

func parseCLIFlags(args []string) CLIFlags {
	return ParseDemoFlags(args, os.Getenv)
}

// ParseDemoFlags parses --demo, --size WxH, --demo-preset, --demo-theme, --session, --no-remotes, and LOUPE_DEMO.
func ParseDemoFlags(args []string, envLookup func(string) string) CLIFlags {
	var flags CLIFlags

	if envLookup != nil {
		switch strings.ToLower(strings.TrimSpace(envLookup("LOUPE_DEMO"))) {
		case "1", "true", "yes":
			flags.Demo = true
		}
	}

	for i := 0; i < len(args); i++ {
		trimmed := strings.TrimSpace(args[i])
		if trimmed == "" {
			continue
		}
		if trimmed == "--" {
			break
		}

		lower := strings.ToLower(trimmed)
		switch {
		case lower == "--demo":
			flags.Demo = true
		case strings.HasPrefix(lower, "--demo="):
			val := strings.TrimSpace(lower[len("--demo="):])
			flags.Demo = val == "" || val == "1" || val == "true" || val == "yes"
		case lower == "--size":
			if i+1 < len(args) {
				i++
				if w, h, ok := parseWindowSize(args[i]); ok {
					flags.Width = w
					flags.Height = h
				}
			}
		case strings.HasPrefix(lower, "--size="):
			if w, h, ok := parseWindowSize(trimmed[len("--size="):]); ok {
				flags.Width = w
				flags.Height = h
			}
		case lower == "--demo-preset":
			if i+1 < len(args) {
				i++
				flags.DemoPreset = normalizeDemoPreset(args[i])
			}
		case strings.HasPrefix(lower, "--demo-preset="):
			flags.DemoPreset = normalizeDemoPreset(trimmed[len("--demo-preset="):])
		case lower == "--demo-theme":
			if i+1 < len(args) {
				i++
				flags.DemoTheme = strings.ToLower(strings.TrimSpace(args[i]))
			}
		case strings.HasPrefix(lower, "--demo-theme="):
			flags.DemoTheme = strings.ToLower(strings.TrimSpace(trimmed[len("--demo-theme="):]))
		case lower == "--session":
			if i+1 < len(args) {
				i++
				flags.SessionFilter = strings.TrimSpace(args[i])
			}
		case strings.HasPrefix(lower, "--session="):
			flags.SessionFilter = strings.TrimSpace(trimmed[len("--session="):])
		case lower == "--workspace":
			if i+1 < len(args) {
				i++
				flags.Workspace = strings.TrimSpace(args[i])
			}
		case strings.HasPrefix(lower, "--workspace="):
			flags.Workspace = strings.TrimSpace(trimmed[len("--workspace="):])
		case lower == "--no-remotes":
			flags.NoRemotes = true
		case strings.HasPrefix(lower, "--no-remotes="):
			val := strings.TrimSpace(lower[len("--no-remotes="):])
			flags.NoRemotes = val == "" || val == "1" || val == "true" || val == "yes"
		}
	}

	if flags.Demo && flags.DemoPreset == "" {
		flags.DemoPreset = "hero"
	}
	if flags.SessionFilter != "" {
		flags.NoRemotes = true
	}

	return flags
}

func parseWindowSize(raw string) (int, int, bool) {
	s := strings.ToLower(strings.TrimSpace(raw))
	parts := strings.Split(s, "x")
	if len(parts) != 2 {
		return 0, 0, false
	}
	w, errW := strconv.Atoi(strings.TrimSpace(parts[0]))
	h, errH := strconv.Atoi(strings.TrimSpace(parts[1]))
	if errW != nil || errH != nil || w <= 0 || h <= 0 {
		return 0, 0, false
	}
	if w < minWindowWidth {
		w = minWindowWidth
	} else if w > maxWindowWidth {
		w = maxWindowWidth
	}
	if h < minWindowHeight {
		h = minWindowHeight
	} else if h > maxWindowHeight {
		h = maxWindowHeight
	}
	return w, h, true
}

func normalizeDemoPreset(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "hero", "markdown", "html", "remote", "settings", "diff", "workspaces":
		return strings.ToLower(strings.TrimSpace(raw))
	default:
		return "hero"
	}
}

func isValidColorScheme(raw string) bool {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "system", "light", "dark":
		return true
	default:
		return false
	}
}

func isValidDarkThemeID(raw string) bool {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "dark",
		"catppuccin-mocha",
		"tokyo-night",
		"nord",
		"gruvbox-dark",
		"rose-pine",
		"dracula",
		"one-dark",
		"kanagawa",
		"everforest-dark",
		"solarized-dark",
		"monokai-pro":
		return true
	default:
		return false
	}
}

func isValidLightThemeID(raw string) bool {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "light",
		"solarized-light",
		"catppuccin-latte",
		"rose-pine-dawn",
		"github-light",
		"tokyo-night-day",
		"nord-light",
		"gruvbox-light",
		"one-light",
		"kanagawa-lotus",
		"everforest-light",
		"ayu-light":
		return true
	default:
		return false
	}
}

func isValidThemeID(raw string) bool {
	t := strings.ToLower(strings.TrimSpace(raw))
	return t == "system" || isValidDarkThemeID(t) || isValidLightThemeID(t)
}

// DemoBackend manages an isolated temporary workspace and synthetic Rex state
// for reproducible, sanitized screenshots without touching real user state or Rex.
type DemoBackend struct {
	baseDir       string
	localRootDir  string
	remoteRootDir string
	homeDir       string
	preset        string
	theme         string
	cleanupOnce   sync.Once
}

// NewDemoBackend creates the temporary demo workspaces and writes all synthetic sample files.
func NewDemoBackend(preset string, themeOverride string) (*DemoBackend, error) {
	normPreset := normalizeDemoPreset(preset)
	resolvedTheme := "dark"
	if normPreset == "settings" {
		resolvedTheme = "tokyo-night"
	}
	if isValidThemeID(themeOverride) {
		resolvedTheme = strings.ToLower(strings.TrimSpace(themeOverride))
	}

	baseDir, err := os.MkdirTemp("", "loupe-demo-*")
	if err != nil {
		return nil, fmt.Errorf("create demo temp dir: %w", err)
	}

	localRoot := filepath.Join(baseDir, "api-gateway")
	remoteRoot := filepath.Join(baseDir, "remote", demoRemoteHostLabel, "gpu-train")
	homeDir := filepath.Join(baseDir, "home")

	d := &DemoBackend{
		baseDir:       baseDir,
		localRootDir:  localRoot,
		remoteRootDir: remoteRoot,
		homeDir:       homeDir,
		preset:        normPreset,
		theme:         resolvedTheme,
	}

	if err := d.populateWorkspace(); err != nil {
		d.Cleanup()
		return nil, err
	}

	return d, nil
}

// Cleanup removes the temporary demo workspace directory safely.
func (d *DemoBackend) Cleanup() {
	if d == nil {
		return
	}
	d.cleanupOnce.Do(func() {
		if d.baseDir != "" {
			_ = os.RemoveAll(d.baseDir)
		}
	})
}

// InitialSettings returns clean in-memory settings tuned for the active demo preset.
func (d *DemoBackend) InitialSettings() AppSettings {
	s := defaultAppSettings()
	applyLegacyThemeToSettings(&s, d.theme)
	s.PinnedCollapsed = true
	s.SidebarWidth = 270
	s.CheckForUpdates = false
	return sanitizeSettings(s)
}

func (d *DemoBackend) displayLocalRoot() string {
	if runtime.GOOS == "windows" {
		return `C:\workspace\api-gateway`
	}
	return "~/workspace/api-gateway"
}

func (d *DemoBackend) displayLocalFileURIPrefix() string {
	if runtime.GOOS == "windows" {
		return "file:///C:/workspace/api-gateway"
	}
	return "file:///Users/dev/workspace/api-gateway"
}

// SanitizeLocalFileURI maps a temp demo path into a clean username-free file:/// URI for display.
func (d *DemoBackend) SanitizeLocalFileURI(fullPath string) (string, bool) {
	if d == nil || fullPath == "" {
		return "", false
	}
	rel, ok := relativeWithinRoot(d.localRootDir, fullPath)
	if !ok {
		return "", false
	}
	prefix := d.displayLocalFileURIPrefix()
	if rel == "" {
		return prefix, true
	}
	return prefix + "/" + filepath.ToSlash(rel), true
}

// ResolveSanitizedFileURI maps a sanitized demo display URI back to the real temp path.
func (d *DemoBackend) ResolveSanitizedFileURI(raw string) (string, bool) {
	if d == nil {
		return "", false
	}
	trimmed := strings.TrimSpace(raw)
	prefix := d.displayLocalFileURIPrefix()
	if len(trimmed) < len(prefix) || !strings.EqualFold(trimmed[:len(prefix)], prefix) {
		return "", false
	}
	rest := trimmed[len(prefix):]
	if rest != "" && !strings.HasPrefix(rest, "/") {
		return "", false
	}
	rel := strings.TrimPrefix(rest, "/")
	fullPath := filepath.Clean(filepath.Join(d.localRootDir, filepath.FromSlash(rel)))
	if !isPathWithinRoot(d.localRootDir, fullPath) {
		return "", false
	}
	return fullPath, true
}

// BuildState constructs the synthetic RexState for demo mode, respecting hiddenHosts in memory.
func (d *DemoBackend) BuildState(registry *RootRegistry, hiddenHosts map[string]struct{}) RexState {
	localRootID := ""
	if registry != nil {
		localRootID = registry.RegisterRoot(d.localRootDir)
	}

	_, remoteHidden := hiddenHosts[demoRemoteHostLabel]
	hosts := []RexHost{
		{
			ID:         demoRemoteHostID,
			Label:      demoRemoteHostLabel,
			Endpoints:  []string{demoRemoteEndpoint},
			Enabled:    !remoteHidden,
			Connected:  !remoteHidden,
			Connecting: false,
			Error:      "",
		},
	}

	localSession := RexSession{
		Host:           "",
		SessionID:      demoLocalSessionID,
		Label:          "api-gateway",
		ActiveWindowID: demoLocalWindowID,
		FocusedBlockID: demoLocalBlockMain,
		Blocks: []RexBlock{
			{
				Host:        "",
				BlockID:     demoLocalBlockMain,
				Label:       "claude",
				Title:       "API gateway latency audit",
				App:         "claude-code",
				WindowID:    demoLocalWindowID,
				WindowLabel: "main",
				CreatorName: "com.superlogical.terminal",
				Flavor:      "terminal",
				CWD:         d.localRootDir,
				Focused:     true,
				ProcessName: "claude",
			},
			{
				Host:        "",
				BlockID:     demoLocalBlockAux,
				Label:       "server",
				Title:       "go test ./...",
				App:         "powershell",
				WindowID:    demoLocalWindowID,
				WindowLabel: "main",
				CreatorName: "com.superlogical.terminal",
				Flavor:      "terminal",
				CWD:         d.localRootDir,
				Focused:     false,
				ProcessName: "go",
			},
		},
		Roots: []RexRoot{
			{
				RootID:    localRootID,
				Host:      "",
				SessionID: demoLocalSessionID,
				BlockID:   demoLocalBlockMain,
				Path:      d.localRootDir,
				Name:      "api-gateway",
				BlockIDs:  []string{demoLocalBlockMain, demoLocalBlockAux},
			},
		},
	}

	sessions := []RexSession{localSession}
	if !remoteHidden {
		sessions = append(sessions, RexSession{
			Host:           demoRemoteHostLabel,
			SessionID:      demoRemoteSessionID,
			Label:          "gpu-train",
			ActiveWindowID: demoRemoteWindowID,
			FocusedBlockID: demoRemoteBlockMain,
			Blocks: []RexBlock{
				{
					Host:        demoRemoteHostLabel,
					BlockID:     demoRemoteBlockMain,
					Label:       "codex",
					Title:       "Eval metrics run #42",
					App:         "codex",
					WindowID:    demoRemoteWindowID,
					WindowLabel: "train",
					CreatorName: "com.superlogical.terminal",
					Flavor:      "terminal",
					CWD:         demoRemoteRootPath,
					Focused:     true,
					ProcessName: "codex",
				},
			},
			Roots: []RexRoot{
				{
					RootID:    remoteRootID(demoRemoteHostLabel, demoRemoteRootPath),
					Host:      demoRemoteHostLabel,
					SessionID: demoRemoteSessionID,
					BlockID:   demoRemoteBlockMain,
					Path:      demoRemoteRootPath,
					Name:      "gpu-train",
					BlockIDs:  []string{demoRemoteBlockMain},
				},
			},
		})
	}

	return RexState{
		Connecting:       false,
		Connected:        true,
		RexFound:         true,
		RexPath:          "rex (demo)",
		Error:            "",
		Sessions:         sessions,
		Hosts:            hosts,
		OS:               osName(),
		FileManagerLabel: fileManagerLabel(),
	}
}

// PresetState returns the frontend auto-setup configuration for the active demo preset.
func (d *DemoBackend) PresetState() *DemoPresetState {
	if d == nil {
		return nil
	}

	archMD := filepath.Join(d.localRootDir, "ARCHITECTURE.md")
	benchHTML := filepath.Join(d.localRootDir, "benchmark-report.html")
	routerGo := filepath.Join(d.localRootDir, "internal", "router.go")
	middlewareTS := filepath.Join(d.localRootDir, "web", "middleware.ts")
	internalDir := filepath.Join(d.localRootDir, "internal")
	assetsDir := filepath.Join(d.localRootDir, "assets")

	remoteEval := demoRemoteRootPath + "/eval_metrics.py"
	remoteReport := demoRemoteRootPath + "/training-report.md"

	localRootExpand := DemoExpandedDir{
		Host:      "",
		Path:      d.localRootDir,
		SessionID: demoLocalSessionID,
		BlockID:   demoLocalBlockMain,
	}
	localInternalExpand := DemoExpandedDir{
		Host:      "",
		Path:      internalDir,
		SessionID: demoLocalSessionID,
		BlockID:   demoLocalBlockMain,
	}
	localAssetsExpand := DemoExpandedDir{
		Host:      "",
		Path:      assetsDir,
		SessionID: demoLocalSessionID,
		BlockID:   demoLocalBlockMain,
	}
	remoteRootExpand := DemoExpandedDir{
		Host:      demoRemoteHostLabel,
		Path:      demoRemoteRootPath,
		SessionID: demoRemoteSessionID,
		BlockID:   demoRemoteBlockMain,
	}

	state := &DemoPresetState{
		Active:           true,
		Preset:           d.preset,
		Theme:            d.theme,
		LocalRootPath:    d.localRootDir,
		DisplayLocalRoot: d.displayLocalRoot(),
		ActiveTabIndex:   0,
	}

	switch d.preset {
	case "markdown":
		state.ExpandedDirs = []DemoExpandedDir{remoteRootExpand, localRootExpand}
		state.Tabs = []DemoTabSpec{
			{Host: demoRemoteHostLabel, Path: remoteReport, RootPath: demoRemoteRootPath, ViewMode: "split"},
			{Host: "", Path: archMD, RootPath: d.localRootDir, ViewMode: "split"},
			{Host: "", Path: routerGo, RootPath: d.localRootDir, ViewMode: "source"},
		}
	case "html":
		state.ExpandedDirs = []DemoExpandedDir{localRootExpand, localAssetsExpand}
		state.Tabs = []DemoTabSpec{
			{Host: "", Path: benchHTML, RootPath: d.localRootDir, ViewMode: "preview"},
			{Host: "", Path: archMD, RootPath: d.localRootDir, ViewMode: "split"},
		}
	case "remote":
		state.ExpandedDirs = []DemoExpandedDir{remoteRootExpand, localRootExpand}
		state.Tabs = []DemoTabSpec{
			{Host: demoRemoteHostLabel, Path: remoteEval, RootPath: demoRemoteRootPath, ViewMode: "source"},
			{Host: demoRemoteHostLabel, Path: remoteReport, RootPath: demoRemoteRootPath, ViewMode: "split"},
			{Host: "", Path: archMD, RootPath: d.localRootDir, ViewMode: "split"},
		}
		state.OpenContextMenuHost = demoRemoteHostLabel
		state.OpenContextMenuPath = remoteEval
		state.OpenContextMenuRootPath = demoRemoteRootPath
		state.OpenContextMenuSubmenu = true
	case "settings":
		state.ExpandedDirs = []DemoExpandedDir{localRootExpand}
		state.Tabs = []DemoTabSpec{
			{Host: "", Path: archMD, RootPath: d.localRootDir, ViewMode: "split"},
		}
		state.OpenSettingsTab = "appearance"
	case "diff":
		state.ExplorerViewMode = "changes"
		state.ExpandedDirs = []DemoExpandedDir{localRootExpand, localInternalExpand}
		state.Tabs = []DemoTabSpec{
			{Host: "", Path: routerGo, RootPath: d.localRootDir, ViewMode: "diff"},
			{Host: "", Path: archMD, RootPath: d.localRootDir, ViewMode: "rich-diff"},
			{Host: "", Path: middlewareTS, RootPath: d.localRootDir, ViewMode: "diff"},
		}
	case "workspaces":
		state.ExpandedDirs = []DemoExpandedDir{localRootExpand, remoteRootExpand}
		state.Tabs = []DemoTabSpec{
			{Host: "", Path: archMD, RootPath: d.localRootDir, ViewMode: "split"},
			{Host: "", Path: routerGo, RootPath: d.localRootDir, ViewMode: "source"},
			{Host: demoRemoteHostLabel, Path: remoteEval, RootPath: demoRemoteRootPath, ViewMode: "source"},
		}
		state.OpenWorkspaceSwitcher = true
	default: // "hero"
		state.ExpandedDirs = []DemoExpandedDir{localRootExpand, localInternalExpand, remoteRootExpand}
		state.Tabs = []DemoTabSpec{
			{Host: "", Path: archMD, RootPath: d.localRootDir, ViewMode: "split"},
			{Host: "", Path: benchHTML, RootPath: d.localRootDir, ViewMode: "preview"},
			{Host: "", Path: routerGo, RootPath: d.localRootDir, ViewMode: "source"},
			{Host: demoRemoteHostLabel, Path: remoteEval, RootPath: demoRemoteRootPath, ViewMode: "source"},
		}
	}

	return state
}

// ResolveRemoteLocalPath maps a synthetic remote host + POSIX path into the demo temp directory.
func (d *DemoBackend) ResolveRemoteLocalPath(host string, remotePath string) (string, bool) {
	if d == nil || host != demoRemoteHostLabel {
		return "", false
	}
	cleaned := cleanRemotePath(remotePath)
	if cleaned == "" {
		return "", false
	}
	rel, ok := relativeWithinRemoteRoot(demoRemoteRootPath, cleaned)
	if !ok {
		return "", false
	}
	fullPath := filepath.Clean(filepath.Join(d.remoteRootDir, filepath.FromSlash(rel)))
	if !isPathWithinRoot(d.remoteRootDir, fullPath) {
		return "", false
	}
	return fullPath, true
}

// ListRemoteDir lists a synthetic remote directory directly from the demo temp folder.
func (d *DemoBackend) ListRemoteDir(host string, dirPath string, excludedFiles []string, hideDotfiles bool) ([]FileEntry, error) {
	localDir, ok := d.ResolveRemoteLocalPath(host, dirPath)
	if !ok {
		return nil, fmt.Errorf("remote path not found: %s", dirPath)
	}
	entries, err := os.ReadDir(localDir)
	if err != nil {
		return nil, err
	}

	cleanedRemoteDir := cleanRemotePath(dirPath)
	result := make([]FileEntry, 0, len(entries))
	for _, entry := range entries {
		name := entry.Name()
		if isExcludedFileName(name, excludedFiles) {
			continue
		}
		if shouldHideDotfile(name, hideDotfiles) {
			continue
		}
		isDir := entry.IsDir()
		var size int64
		var modTime int64
		if info, infoErr := entry.Info(); infoErr == nil {
			size = info.Size()
			modTime = info.ModTime().UnixMilli()
		}
		ext := ""
		if !isDir {
			ext = strings.ToLower(path.Ext(name))
		}
		result = append(result, FileEntry{
			Name:      name,
			Path:      joinRemotePath(cleanedRemoteDir, name),
			IsDir:     isDir,
			Size:      size,
			ModTime:   modTime,
			Ext:       ext,
			IsHidden:  strings.HasPrefix(name, "."),
			IsIgnored: false,
		})
	}

	sort.Slice(result, func(i, j int) bool {
		if result[i].IsDir != result[j].IsDir {
			return result[i].IsDir
		}
		return strings.ToLower(result[i].Name) < strings.ToLower(result[j].Name)
	})

	return result, nil
}

func (d *DemoBackend) populateWorkspace() error {
	files := map[string]string{
		// Local workspace: api-gateway
		filepath.Join(d.localRootDir, "ARCHITECTURE.md"):              demoArchitectureMD,
		filepath.Join(d.localRootDir, "benchmark-report.html"):        demoBenchmarkHTML,
		filepath.Join(d.localRootDir, "internal", "router.go"):        demoRouterGo,
		filepath.Join(d.localRootDir, "web", "middleware.ts"):         demoMiddlewareTS,
		filepath.Join(d.localRootDir, "assets", "topology.svg"):       demoTopologySVG,
		filepath.Join(d.localRootDir, ".gitignore"):                   "dist/\n*.log\n",
		filepath.Join(d.localRootDir, ".github", "workflows", "ci.yml"): demoCIWorkflowYML,
		filepath.Join(d.localRootDir, "dist", "bundle.min.js"):        demoDistBundleJS,
		filepath.Join(d.localRootDir, "debug.log"):                    demoDebugLog,

		// Remote workspace: build-box -> /srv/gpu-train
		filepath.Join(d.remoteRootDir, "eval_metrics.py"):    demoEvalMetricsPy,
		filepath.Join(d.remoteRootDir, "training-report.md"): demoTrainingReportMD,
		filepath.Join(d.remoteRootDir, "loss-curve.svg"):     demoLossCurveSVG,
	}

	if err := os.MkdirAll(d.homeDir, 0755); err != nil {
		return fmt.Errorf("create demo home dir: %w", err)
	}

	for fullPath, content := range files {
		if err := os.MkdirAll(filepath.Dir(fullPath), 0755); err != nil {
			return fmt.Errorf("create demo dir %s: %w", filepath.Dir(fullPath), err)
		}
		if err := os.WriteFile(fullPath, []byte(content), 0644); err != nil {
			return fmt.Errorf("write demo file %s: %w", fullPath, err)
		}
	}

	// Optionally run `git init` so `.gitignore` dimming works on dist/ and debug.log.
	// For the "diff" preset, also commit the baseline and apply clean working-tree edits
	// so the Explorer Changes view and Diff Viewer display realistic real-git diffs.
	if gitBin, err := exec.LookPath("git"); err == nil && gitBin != "" {
		runGit := func(args ...string) error {
			ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
			defer cancel()
			cmd := exec.CommandContext(ctx, gitBin, args...)
			cmd.Dir = d.localRootDir
			hideCmdWindow(cmd)
			return cmd.Run()
		}

		if runGit("init", "-q") == nil {
			_ = runGit("config", "user.name", "Loupe Demo")
			_ = runGit("config", "user.email", "demo@loupe.local")
			_ = runGit("add", "-A")
			if runGit("commit", "-q", "-m", "Initial edge gateway baseline") == nil && d.preset == "diff" {
				diffEdits := map[string]string{
					filepath.Join(d.localRootDir, "internal", "router.go"): demoRouterGoDiff,
					filepath.Join(d.localRootDir, "ARCHITECTURE.md"):       demoArchitectureMDDiff,
					filepath.Join(d.localRootDir, "web", "middleware.ts"):  demoMiddlewareTSDiff,
					filepath.Join(d.localRootDir, "internal", "health.go"): demoHealthGoDiff,
				}
				for fullPath, content := range diffEdits {
					_ = os.MkdirAll(filepath.Dir(fullPath), 0755)
					_ = os.WriteFile(fullPath, []byte(content), 0644)
				}
			}
		}
	}

	return nil
}

// DemoWorkspaces returns sanitized sample workspaces for the "workspaces" demo preset.
func (d *DemoBackend) DemoWorkspaces() []WorkspaceProfile {
	if d == nil || d.preset != "workspaces" {
		return nil
	}
	return []WorkspaceProfile{
		{
			ID: "ws-demo-api-session",
			Scope: WorkspaceScope{
				Kind:         "session",
				Host:         "",
				SessionID:    demoLocalSessionID,
				SessionLabel: "api-gateway",
			},
			Name:  "api-gateway",
			Color: "blue",
		},
		{
			ID: "ws-demo-gpu-folder",
			Scope: WorkspaceScope{
				Kind: "folder",
				Host: demoRemoteHostLabel,
				Path: demoRemoteRootPath,
			},
			Name:  "gpu-train",
			Color: "purple",
		},
		{
			ID: "ws-demo-build-host",
			Scope: WorkspaceScope{
				Kind: "host",
				Host: demoRemoteHostLabel,
			},
			Name:  demoRemoteHostLabel,
			Color: "teal",
		},
	}
}

const demoArchitectureMD = `# API Gateway — Edge Routing & Observability

Zero-copy HTTP/2 edge gateway handling token verification, adaptive rate limiting, and upstream connection pooling across regional PoPs.

> [!NOTE]
> Launch live artifacts directly from any Rex terminal pane with ` + "`loupe://`" + ` deep links — Loupe for Rex resolves ` + "`$REX_BLOCK`" + ` automatically across both local and remote sessions.

## Endpoint Latency Budget

| Endpoint | Route Pool | Latency p95 | Status |
| --- | --- | ---: | --- |
| ` + "`POST /v2/tokens/verify`" + ` | Edge Auth | 4.2 ms | Healthy |
| ` + "`GET /v2/streams/events`" + ` | SSE Fan-out | 11.8 ms | Healthy |
| ` + "`POST /v2/inference/batch`" + ` | GPU Upstream | 38.4 ms | Watching |
| ` + "`GET /v2/assets/manifest`" + ` | Edge Cache | 1.9 ms | Healthy |

## Rollout Checklist

- [x] Enable sliding-window token bucket per tenant in ` + "`internal/router.go`" + `
- [x] Propagate W3C ` + "`traceparent`" + ` headers through ` + "`web/middleware.ts`" + `
- [x] Verify p99 tail latency below 50 ms in [benchmark-report.html](./benchmark-report.html)
- [ ] Promote canary pool from 15% to 50% traffic in ` + "`us-west-2`" + `

## Middleware Pipeline

` + "```go" + `
router := gateway.NewRouter(
    gateway.WithTimeout(120 * time.Millisecond),
    gateway.WithRateLimit(4_000, time.Second),
    gateway.WithCircuitBreaker(0.02),
)
router.Handle("POST /v2/tokens/verify", authHandler)
` + "```" + `

## Open Reports from Rex

` + "```bash" + `
# macOS / Linux (xdg-open) — on Windows PowerShell use: Start-Process "loupe://..."
open "loupe://open?block=$REX_BLOCK&path=benchmark-report.html"
` + "```" + `
`

const demoRouterGo = `package internal

import (
	"context"
	"encoding/json"
	"net/http"
	"sync/atomic"
	"time"
)

// RouteConfig defines timeout and concurrency limits for an upstream route.
type RouteConfig struct {
	Pattern       string
	UpstreamPool  string
	Timeout       time.Duration
	MaxInFlight   int64
}

// GatewayRouter multiplexes edge requests with deadline enforcement and telemetry.
type GatewayRouter struct {
	mux      *http.ServeMux
	routes   map[string]RouteConfig
	inFlight atomic.Int64
}

func NewGatewayRouter() *GatewayRouter {
	return &GatewayRouter{
		mux:    http.NewServeMux(),
		routes: make(map[string]RouteConfig),
	}
}

func (g *GatewayRouter) Register(cfg RouteConfig, handler http.Handler) {
	if cfg.Timeout <= 0 {
		cfg.Timeout = 150 * time.Millisecond
	}
	g.routes[cfg.Pattern] = cfg

	g.mux.Handle(cfg.Pattern, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		current := g.inFlight.Add(1)
		defer g.inFlight.Add(-1)

		if cfg.MaxInFlight > 0 && current > cfg.MaxInFlight {
			writeJSONError(w, http.StatusTooManyRequests, "edge concurrency budget exceeded")
			return
		}

		ctx, cancel := context.WithTimeout(r.Context(), cfg.Timeout)
		defer cancel()

		start := time.Now()
		w.Header().Set("X-Gateway-Pool", cfg.UpstreamPool)
		handler.ServeHTTP(w, r.WithContext(ctx))
		w.Header().Set("X-Gateway-Duration-Ms", time.Since(start).String())
	}))
}

func (g *GatewayRouter) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	g.mux.ServeHTTP(w, r)
}

func writeJSONError(w http.ResponseWriter, status int, msg string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"error":  msg,
		"status": status,
	})
}
`

const demoRouterGoDiff = `package internal

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"sync/atomic"
	"time"
)

// RouteConfig defines timeout, retry, and concurrency limits for an upstream route.
type RouteConfig struct {
	Pattern       string
	UpstreamPool  string
	Timeout       time.Duration
	MaxInFlight   int64
	RetryAfterSec int
}

// GatewayRouter multiplexes edge requests with deadline enforcement and telemetry.
type GatewayRouter struct {
	mux      *http.ServeMux
	routes   map[string]RouteConfig
	inFlight atomic.Int64
}

func NewGatewayRouter() *GatewayRouter {
	return &GatewayRouter{
		mux:    http.NewServeMux(),
		routes: make(map[string]RouteConfig),
	}
}

func (g *GatewayRouter) Register(cfg RouteConfig, handler http.Handler) {
	if cfg.Timeout <= 0 {
		cfg.Timeout = 120 * time.Millisecond
	}
	if cfg.RetryAfterSec <= 0 {
		cfg.RetryAfterSec = 2
	}
	g.routes[cfg.Pattern] = cfg

	g.mux.Handle(cfg.Pattern, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		current := g.inFlight.Add(1)
		defer g.inFlight.Add(-1)

		if cfg.MaxInFlight > 0 && current > cfg.MaxInFlight {
			w.Header().Set("Retry-After", strconv.Itoa(cfg.RetryAfterSec))
			writeJSONError(w, http.StatusTooManyRequests, "edge concurrency budget exceeded")
			return
		}

		ctx, cancel := context.WithTimeout(r.Context(), cfg.Timeout)
		defer cancel()

		start := time.Now()
		w.Header().Set("X-Gateway-Pool", cfg.UpstreamPool)
		w.Header().Set("X-Gateway-Inflight", strconv.FormatInt(current, 10))
		handler.ServeHTTP(w, r.WithContext(ctx))
		w.Header().Set("X-Gateway-Duration-Ms", strconv.FormatInt(time.Since(start).Milliseconds(), 10))
	}))
}

func (g *GatewayRouter) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	g.mux.ServeHTTP(w, r)
}

func writeJSONError(w http.ResponseWriter, status int, msg string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"error":  msg,
		"status": status,
	})
}
`

const demoArchitectureMDDiff = `# API Gateway — Edge Routing & Observability

Zero-copy HTTP/2 edge gateway handling token verification, adaptive rate limiting, circuit-breaker shedding, and upstream connection pooling across regional PoPs.

> [!NOTE]
> Launch live artifacts directly from any Rex terminal pane with ` + "`loupe://`" + ` deep links — Loupe for Rex resolves ` + "`$REX_BLOCK`" + ` automatically across both local and remote sessions.

## Endpoint Latency Budget

| Endpoint | Route Pool | Latency p95 | Status |
| --- | --- | ---: | --- |
| ` + "`POST /v2/tokens/verify`" + ` | Edge Auth | 3.8 ms | Healthy |
| ` + "`GET /v2/streams/events`" + ` | SSE Fan-out | 10.4 ms | Healthy |
| ` + "`POST /v2/inference/batch`" + ` | GPU Upstream | 31.2 ms | Healthy |
| ` + "`GET /v2/assets/manifest`" + ` | Edge Cache | 1.9 ms | Healthy |

## Rollout Checklist

- [x] Enable sliding-window token bucket per tenant in ` + "`internal/router.go`" + `
- [x] Emit ` + "`Retry-After`" + ` and ` + "`X-Gateway-Inflight`" + ` backpressure telemetry headers
- [x] Propagate W3C ` + "`traceparent`" + ` headers through ` + "`web/middleware.ts`" + `
- [x] Verify p99 tail latency below 50 ms in [benchmark-report.html](./benchmark-report.html)
- [x] Promote canary pool from 15% to 50% traffic in ` + "`us-west-2`" + `
`

const demoMiddlewareTSDiff = `export interface EdgeRequestContext {
  requestId: string;
  tenantId: string;
  region: string;
  startedAt: number;
  retryBudget?: number;
}

export interface EdgeResponse {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

type NextHandler = (ctx: EdgeRequestContext) => Promise<EdgeResponse>;

export function withTraceTiming(next: NextHandler): NextHandler {
  return async (ctx: EdgeRequestContext): Promise<EdgeResponse> => {
    const start = performance.now();
    const traceHeader = ` + "`00-${ctx.requestId.replace(/-/g, '')}-01`" + `;

    try {
      const response = await next(ctx);
      const elapsedMs = (performance.now() - start).toFixed(2);

      return {
        ...response,
        headers: {
          ...response.headers,
          "traceparent": traceHeader,
          "x-edge-region": ctx.region,
          "x-tenant-id": ctx.tenantId,
          "server-timing": ` + "`edge;dur=${elapsedMs}`" + `,
        },
      };
    } catch (err) {
      return {
        status: 503,
        headers: {
          "traceparent": traceHeader,
          "x-edge-region": ctx.region,
          "retry-after": String(ctx.retryBudget ?? 2),
        },
        body: { error: err instanceof Error ? err.message : "upstream unavailable" },
      };
    }
  };
}
`

const demoHealthGoDiff = `package internal

import (
	"encoding/json"
	"net/http"
	"time"
)

// HealthStatus reports live PoP readiness and active request depth.
type HealthStatus struct {
	Status    string ` + "`json:\"status\"`" + `
	Region    string ` + "`json:\"region\"`" + `
	InFlight  int64  ` + "`json:\"inFlight\"`" + `
	Timestamp string ` + "`json:\"timestamp\"`" + `
}

func (g *GatewayRouter) HandleHealth(region string) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_ = json.NewEncoder(w).Encode(HealthStatus{
			Status:    "ok",
			Region:    region,
			InFlight:  g.inFlight.Load(),
			Timestamp: time.Now().UTC().Format(time.RFC3339),
		})
	}
}
`

const demoMiddlewareTS = `export interface EdgeRequestContext {
  requestId: string;
  tenantId: string;
  region: string;
  startedAt: number;
}

export interface EdgeResponse {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

type NextHandler = (ctx: EdgeRequestContext) => Promise<EdgeResponse>;

export function withTraceTiming(next: NextHandler): NextHandler {
  return async (ctx: EdgeRequestContext): Promise<EdgeResponse> => {
    const start = performance.now();
    const traceHeader = ` + "`00-${ctx.requestId.replace(/-/g, '')}-01`" + `;

    try {
      const response = await next(ctx);
      const elapsedMs = (performance.now() - start).toFixed(2);

      return {
        ...response,
        headers: {
          ...response.headers,
          "traceparent": traceHeader,
          "x-edge-region": ctx.region,
          "server-timing": ` + "`edge;dur=${elapsedMs}`" + `,
        },
      };
    } catch (err) {
      return {
        status: 502,
        headers: { "traceparent": traceHeader, "x-edge-region": ctx.region },
        body: { error: err instanceof Error ? err.message : "upstream unavailable" },
      };
    }
  };
}
`

const demoTopologySVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 840 360" width="840" height="360">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0d1117"/>
      <stop offset="100%" stop-color="#131926"/>
    </linearGradient>
    <linearGradient id="accent" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#5b8af5"/>
      <stop offset="100%" stop-color="#34d399"/>
    </linearGradient>
    <marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="#5b8af5"/>
    </marker>
  </defs>
  <rect width="840" height="360" rx="14" fill="url(#bg)"/>
  <g stroke="#1f293d" stroke-width="1" opacity="0.45">
    <line x1="0" y1="60" x2="840" y2="60"/>
    <line x1="0" y1="120" x2="840" y2="120"/>
    <line x1="0" y1="180" x2="840" y2="180"/>
    <line x1="0" y1="240" x2="840" y2="240"/>
    <line x1="0" y1="300" x2="840" y2="300"/>
  </g>
  <text x="32" y="40" fill="#e6edf3" font-family="system-ui, -apple-system, sans-serif" font-size="16" font-weight="600">Edge Gateway Topology</text>
  <text x="32" y="58" fill="#8b949e" font-family="ui-monospace, monospace" font-size="11">HTTP/2 Ingress · Regional PoPs · p95 &lt; 12ms</text>

  <!-- Client -->
  <rect x="40" y="138" width="144" height="84" rx="10" fill="#161b26" stroke="#2c374b" stroke-width="1.5"/>
  <text x="112" y="174" text-anchor="middle" fill="#e6edf3" font-family="system-ui, sans-serif" font-size="14" font-weight="600">Edge Clients</text>
  <text x="112" y="196" text-anchor="middle" fill="#7d899c" font-family="ui-monospace, monospace" font-size="11">TLS 1.3 / h2</text>

  <!-- Gateway -->
  <rect x="260" y="114" width="210" height="132" rx="12" fill="#172033" stroke="url(#accent)" stroke-width="2"/>
  <text x="365" y="148" text-anchor="middle" fill="#9ec0ff" font-family="system-ui, sans-serif" font-size="14" font-weight="700">API Gateway</text>
  <rect x="280" y="164" width="170" height="24" rx="6" fill="#0f1522" stroke="#273654"/>
  <text x="365" y="180" text-anchor="middle" fill="#c9d6ea" font-family="ui-monospace, monospace" font-size="11">Token Bucket + Auth</text>
  <rect x="280" y="198" width="170" height="24" rx="6" fill="#0f1522" stroke="#273654"/>
  <text x="365" y="214" text-anchor="middle" fill="#6ee7b7" font-family="ui-monospace, monospace" font-size="11">Circuit Breaker (2%)</text>

  <!-- Upstreams -->
  <rect x="556" y="76" width="240" height="62" rx="10" fill="#161b26" stroke="#2c374b" stroke-width="1.5"/>
  <circle cx="578" cy="107" r="5" fill="#34d399"/>
  <text x="594" y="103" fill="#e6edf3" font-family="system-ui, sans-serif" font-size="13" font-weight="600">Auth &amp; Session Pool</text>
  <text x="594" y="121" fill="#7d899c" font-family="ui-monospace, monospace" font-size="11">p95 4.2ms · 99.99% ok</text>

  <rect x="556" y="152" width="240" height="62" rx="10" fill="#161b26" stroke="#2c374b" stroke-width="1.5"/>
  <circle cx="578" cy="183" r="5" fill="#5b8af5"/>
  <text x="594" y="179" fill="#e6edf3" font-family="system-ui, sans-serif" font-size="13" font-weight="600">SSE Event Streamers</text>
  <text x="594" y="197" fill="#7d899c" font-family="ui-monospace, monospace" font-size="11">p95 11.8ms · 42k conns</text>

  <rect x="556" y="228" width="240" height="62" rx="10" fill="#161b26" stroke="#2c374b" stroke-width="1.5"/>
  <circle cx="578" cy="259" r="5" fill="#a78bfa"/>
  <text x="594" y="255" fill="#e6edf3" font-family="system-ui, sans-serif" font-size="13" font-weight="600">Inference Workers</text>
  <text x="594" y="273" fill="#7d899c" font-family="ui-monospace, monospace" font-size="11">p95 38.4ms · build-box</text>

  <!-- Connectors -->
  <line x1="184" y1="180" x2="256" y2="180" stroke="#5b8af5" stroke-width="2" marker-end="url(#arrow)"/>
  <path d="M 470 156 C 510 156, 514 107, 552 107" fill="none" stroke="#5b8af5" stroke-width="1.8" marker-end="url(#arrow)"/>
  <line x1="470" y1="183" x2="552" y2="183" stroke="#5b8af5" stroke-width="1.8" marker-end="url(#arrow)"/>
  <path d="M 470 210 C 510 210, 514 259, 552 259" fill="none" stroke="#5b8af5" stroke-width="1.8" marker-end="url(#arrow)"/>
</svg>
`

const demoCIWorkflowYML = `name: CI
on: [push, pull_request]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-go@v5
        with:
          go-version: "1.23"
      - run: go test -race ./...
`

const demoDistBundleJS = `/* minified build artifact (git-ignored) */
export const VERSION="2.4.1";export function initEdge(e){return{ok:!0,region:e||"us-west-2"}}
`

const demoDebugLog = `2026-04-12T10:14:02Z level=info msg="gateway listening" addr=":8443" pool="us-west-2"
2026-04-12T10:14:09Z level=info msg="benchmark sweep finished" p50_ms=3.1 p95_ms=11.8 p99_ms=26.4
`

const demoBenchmarkHTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>API Gateway — Latency &amp; Throughput Benchmark</title>
  <style>
    :root {
      --bg: #0b0e14;
      --surface: #121722;
      --surface-2: #171e2c;
      --border: #232d42;
      --text: #e6edf7;
      --muted: #8b98b2;
      --sapphire: #5b8af5;
      --emerald: #34d399;
      --violet: #a78bfa;
      --amber: #fbbf24;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 28px 32px 40px;
      background: radial-gradient(circle at 12% 0%, rgba(91, 138, 245, 0.14), transparent 38%),
                  radial-gradient(circle at 90% 8%, rgba(52, 211, 153, 0.09), transparent 34%),
                  var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    .wrap { max-width: 1120px; margin: 0 auto; }
    .header {
      display: flex;
      align-items: flex-end;
      justify-content: space-between;
      gap: 16px;
      flex-wrap: wrap;
      margin-bottom: 22px;
    }
    .eyebrow {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      font-size: 11.5px;
      font-weight: 600;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--emerald);
      margin-bottom: 6px;
    }
    .dot {
      width: 7px;
      height: 7px;
      border-radius: 999px;
      background: var(--emerald);
      box-shadow: 0 0 10px rgba(52, 211, 153, 0.7);
    }
    h1 {
      margin: 0;
      font-size: 24px;
      font-weight: 650;
      letter-spacing: -0.02em;
    }
    .subtitle {
      margin: 6px 0 0;
      font-size: 13.5px;
      color: var(--muted);
    }
    .tabs {
      display: inline-flex;
      padding: 4px;
      border-radius: 10px;
      background: var(--surface);
      border: 1px solid var(--border);
      gap: 4px;
    }
    .tab-btn {
      border: 0;
      background: transparent;
      color: var(--muted);
      font-size: 12.5px;
      font-weight: 550;
      padding: 7px 13px;
      border-radius: 7px;
      cursor: pointer;
      transition: all 0.15s ease;
    }
    .tab-btn:hover { color: var(--text); background: rgba(255, 255, 255, 0.04); }
    .tab-btn.active {
      background: rgba(91, 138, 245, 0.18);
      color: #a9c5ff;
      box-shadow: inset 0 0 0 1px rgba(91, 138, 245, 0.42);
    }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 14px;
      margin-bottom: 18px;
    }
    .kpi {
      background: linear-gradient(180deg, rgba(255, 255, 255, 0.025), rgba(255, 255, 255, 0.008));
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 16px 18px;
    }
    .kpi-label {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 12px;
      color: var(--muted);
      margin-bottom: 10px;
    }
    .badge {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 11px;
      padding: 2px 7px;
      border-radius: 999px;
      background: rgba(52, 211, 153, 0.13);
      color: var(--emerald);
      border: 1px solid rgba(52, 211, 153, 0.3);
    }
    .badge.blue {
      background: rgba(91, 138, 245, 0.15);
      color: #9dc0ff;
      border-color: rgba(91, 138, 245, 0.35);
    }
    .kpi-val {
      font-size: 28px;
      font-weight: 700;
      letter-spacing: -0.03em;
      font-variant-numeric: tabular-nums;
    }
    .kpi-unit {
      font-size: 14px;
      font-weight: 500;
      color: var(--muted);
      margin-left: 3px;
    }
    .kpi-foot {
      margin-top: 8px;
      font-size: 12px;
      color: var(--muted);
    }
    .charts {
      display: grid;
      grid-template-columns: 1.35fr 1fr;
      gap: 14px;
      margin-bottom: 18px;
    }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 18px 20px;
    }
    .card-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 14px;
    }
    .card-title { font-size: 14px; font-weight: 600; }
    .card-meta {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 11.5px;
      color: var(--muted);
    }
    .bar-list { display: flex; flex-direction: column; gap: 11px; }
    .bar-row { display: grid; grid-template-columns: 175px 1fr 64px; align-items: center; gap: 12px; }
    .bar-name {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 12px;
      color: #c8d3e6;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .bar-track {
      height: 10px;
      border-radius: 999px;
      background: #1c2436;
      overflow: hidden;
    }
    .bar-fill {
      height: 100%;
      border-radius: 999px;
      background: linear-gradient(90deg, #5b8af5, #34d399);
      transition: width 0.25s ease;
    }
    .bar-val {
      text-align: right;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 12px;
      color: var(--text);
    }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th {
      text-align: left;
      font-size: 11.5px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--muted);
      padding: 0 12px 10px 0;
      border-bottom: 1px solid var(--border);
    }
    td {
      padding: 11px 12px 11px 0;
      border-bottom: 1px solid rgba(35, 45, 66, 0.65);
      font-variant-numeric: tabular-nums;
    }
    tr:last-child td { border-bottom: 0; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12.5px; }
    .pill-ok {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 2px 9px;
      border-radius: 999px;
      font-size: 11.5px;
      background: rgba(52, 211, 153, 0.12);
      color: var(--emerald);
      border: 1px solid rgba(52, 211, 153, 0.28);
    }
    .pill-warn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 2px 9px;
      border-radius: 999px;
      font-size: 11.5px;
      background: rgba(251, 191, 36, 0.12);
      color: var(--amber);
      border: 1px solid rgba(251, 191, 36, 0.28);
    }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="header">
      <div>
        <div class="eyebrow"><span class="dot"></span> Benchmark Suite · Release v2.4.1</div>
        <h1>API Gateway Performance Report</h1>
        <p class="subtitle">60-second sustained load across 4 regional edge PoPs · 1,280 virtual clients · HTTP/2 keep-alive</p>
      </div>
      <div class="tabs" role="tablist" aria-label="Route filter">
        <button class="tab-btn active" data-filter="all">All Routes</button>
        <button class="tab-btn" data-filter="auth">Auth &amp; Tokens</button>
        <button class="tab-btn" data-filter="stream">Streaming</button>
        <button class="tab-btn" data-filter="cache">Edge Cache</button>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi">
        <div class="kpi-label"><span>Median Latency (p50)</span><span class="badge" id="d-p50">-14%</span></div>
        <div class="kpi-val"><span id="v-p50">3.1</span><span class="kpi-unit">ms</span></div>
        <div class="kpi-foot">Target budget &le; 8.0 ms</div>
      </div>
      <div class="kpi">
        <div class="kpi-label"><span>Tail Latency (p95)</span><span class="badge" id="d-p95">-19%</span></div>
        <div class="kpi-val"><span id="v-p95">11.8</span><span class="kpi-unit">ms</span></div>
        <div class="kpi-foot">Target budget &le; 20.0 ms</div>
      </div>
      <div class="kpi">
        <div class="kpi-label"><span>Extreme Tail (p99)</span><span class="badge blue" id="d-p99">SLA Pass</span></div>
        <div class="kpi-val"><span id="v-p99">26.4</span><span class="kpi-unit">ms</span></div>
        <div class="kpi-foot">99.98% under 50 ms cap</div>
      </div>
      <div class="kpi">
        <div class="kpi-label"><span>Sustained Throughput</span><span class="badge" id="d-rps">+22%</span></div>
        <div class="kpi-val"><span id="v-rps">48.6</span><span class="kpi-unit">k req/s</span></div>
        <div class="kpi-foot">Error rate <strong style="color:var(--emerald)">0.004%</strong></div>
      </div>
    </div>

    <div class="charts">
      <div class="card">
        <div class="card-head">
          <span class="card-title">p95 Latency by Endpoint</span>
          <span class="card-meta">milliseconds · lower is better</span>
        </div>
        <div class="bar-list" id="bar-list"></div>
      </div>

      <div class="card">
        <div class="card-head">
          <span class="card-title">Throughput Sparkline (60s)</span>
          <span class="card-meta" id="spark-meta">peak 51.2k req/s</span>
        </div>
        <svg id="spark-svg" viewBox="0 0 420 175" width="100%" height="175" aria-label="Throughput trend">
          <defs>
            <linearGradient id="sparkFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#5b8af5" stop-opacity="0.38" />
              <stop offset="100%" stop-color="#5b8af5" stop-opacity="0.02" />
            </linearGradient>
          </defs>
          <g stroke="#1e273a" stroke-width="1">
            <line x1="0" y1="30" x2="420" y2="30" />
            <line x1="0" y1="75" x2="420" y2="75" />
            <line x1="0" y1="120" x2="420" y2="120" />
            <line x1="0" y1="158" x2="420" y2="158" />
          </g>
          <path id="spark-area" fill="url(#sparkFill)" d="" />
          <path id="spark-line" fill="none" stroke="#5b8af5" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" d="" />
          <circle id="spark-dot" r="4.5" fill="#34d399" stroke="#0b0e14" stroke-width="2" cx="408" cy="48" />
          <text x="4" y="172" fill="#7c8aa6" font-family="ui-monospace, monospace" font-size="10">0s</text>
          <text x="196" y="172" fill="#7c8aa6" font-family="ui-monospace, monospace" font-size="10">30s</text>
          <text x="394" y="172" fill="#7c8aa6" font-family="ui-monospace, monospace" font-size="10">60s</text>
        </svg>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <span class="card-title">Route Breakdown</span>
        <span class="card-meta">Click filter tabs above to slice metrics</span>
      </div>
      <table>
        <thead>
          <tr>
            <th>Endpoint</th>
            <th>Pool</th>
            <th>p50</th>
            <th>p95</th>
            <th>p99</th>
            <th>Throughput</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody id="route-tbody"></tbody>
      </table>
    </div>
  </div>

  <script>
    const DATA = {
      all: {
        p50: "3.1", p95: "11.8", p99: "26.4", rps: "48.6",
        dp50: "-14%", dp95: "-19%", dp99: "SLA Pass", drps: "+22%",
        peak: "peak 51.2k req/s",
        spark: [34, 39, 43, 45, 44, 47, 48, 46, 49, 51, 50, 48, 49, 51],
        routes: [
          { path: "GET /v2/assets/manifest", pool: "Edge Cache", p50: 0.9, p95: 1.9, p99: 4.1, rps: "21.4k/s", status: "Healthy" },
          { path: "POST /v2/tokens/verify", pool: "Edge Auth", p50: 2.1, p95: 4.2, p99: 9.6, rps: "14.8k/s", status: "Healthy" },
          { path: "GET /v2/streams/events", pool: "SSE Fan-out", p50: 5.4, p95: 11.8, p99: 21.2, rps: "8.9k/s", status: "Healthy" },
          { path: "POST /v2/inference/batch", pool: "GPU Upstream", p50: 18.2, p95: 38.4, p99: 47.9, rps: "3.5k/s", status: "Watching" }
        ]
      },
      auth: {
        p50: "2.1", p95: "4.2", p99: "9.6", rps: "14.8",
        dp50: "-21%", dp95: "-24%", dp99: "SLA Pass", drps: "+18%",
        peak: "peak 16.1k req/s",
        spark: [11, 13, 14, 14.5, 15, 14.8, 15.2, 15.6, 15.1, 16.1, 15.4, 14.9, 15.3, 15.8],
        routes: [
          { path: "POST /v2/tokens/verify", pool: "Edge Auth", p50: 2.1, p95: 4.2, p99: 9.6, rps: "11.2k/s", status: "Healthy" },
          { path: "POST /v2/tokens/refresh", pool: "Edge Auth", p50: 2.8, p95: 5.9, p99: 11.4, rps: "3.6k/s", status: "Healthy" }
        ]
      },
      stream: {
        p50: "5.4", p95: "11.8", p99: "21.2", rps: "8.9",
        dp50: "-11%", dp95: "-16%", dp99: "SLA Pass", drps: "+29%",
        peak: "peak 9.7k req/s",
        spark: [6.4, 7.1, 7.8, 8.2, 8.5, 8.9, 9.1, 8.8, 9.3, 9.7, 9.2, 9.0, 9.4, 9.5],
        routes: [
          { path: "GET /v2/streams/events", pool: "SSE Fan-out", p50: 5.4, p95: 11.8, p99: 21.2, rps: "6.4k/s", status: "Healthy" },
          { path: "POST /v2/streams/publish", pool: "SSE Fan-out", p50: 4.1, p95: 9.3, p99: 17.8, rps: "2.5k/s", status: "Healthy" }
        ]
      },
      cache: {
        p50: "0.9", p95: "1.9", p99: "4.1", rps: "21.4",
        dp50: "-9%", dp95: "-12%", dp99: "SLA Pass", drps: "+31%",
        peak: "peak 23.0k req/s",
        spark: [17, 18.5, 19.8, 20.4, 21.1, 21.8, 21.4, 22.1, 22.6, 23.0, 22.2, 21.9, 22.4, 22.8],
        routes: [
          { path: "GET /v2/assets/manifest", pool: "Edge Cache", p50: 0.9, p95: 1.9, p99: 4.1, rps: "16.1k/s", status: "Healthy" },
          { path: "GET /v2/assets/bundles", pool: "Edge Cache", p50: 1.2, p95: 2.6, p99: 5.4, rps: "5.3k/s", status: "Healthy" }
        ]
      }
    };

    function render(key) {
      const d = DATA[key] || DATA.all;
      document.getElementById("v-p50").textContent = d.p50;
      document.getElementById("v-p95").textContent = d.p95;
      document.getElementById("v-p99").textContent = d.p99;
      document.getElementById("v-rps").textContent = d.rps;
      document.getElementById("d-p50").textContent = d.dp50;
      document.getElementById("d-p95").textContent = d.dp95;
      document.getElementById("d-p99").textContent = d.dp99;
      document.getElementById("d-rps").textContent = d.drps;
      document.getElementById("spark-meta").textContent = d.peak;

      const maxP95 = Math.max(...d.routes.map(r => r.p95), 10);
      const barList = document.getElementById("bar-list");
      barList.innerHTML = d.routes.map(r => {
        const pct = Math.max(8, Math.round((r.p95 / maxP95) * 100));
        return '<div class="bar-row">' +
          '<div class="bar-name" title="' + r.path + '">' + r.path + '</div>' +
          '<div class="bar-track"><div class="bar-fill" style="width:' + pct + '%"></div></div>' +
          '<div class="bar-val">' + r.p95.toFixed(1) + ' ms</div>' +
        '</div>';
      }).join("");

      const tbody = document.getElementById("route-tbody");
      tbody.innerHTML = d.routes.map(r => {
        const pill = r.status === "Healthy" ? "pill-ok" : "pill-warn";
        return '<tr>' +
          '<td class="mono">' + r.path + '</td>' +
          '<td style="color:var(--muted)">' + r.pool + '</td>' +
          '<td class="mono">' + r.p50.toFixed(1) + ' ms</td>' +
          '<td class="mono">' + r.p95.toFixed(1) + ' ms</td>' +
          '<td class="mono">' + r.p99.toFixed(1) + ' ms</td>' +
          '<td class="mono">' + r.rps + '</td>' +
          '<td><span class="' + pill + '">' + r.status + '</span></td>' +
        '</tr>';
      }).join("");

      const minV = Math.min(...d.spark) * 0.9;
      const maxV = Math.max(...d.spark) * 1.06;
      const pts = d.spark.map((v, i) => {
        const x = 10 + (i / (d.spark.length - 1)) * 400;
        const y = 148 - ((v - minV) / Math.max(1, maxV - minV)) * 116;
        return [x.toFixed(1), y.toFixed(1)];
      });
      const lineD = pts.map((p, i) => (i === 0 ? "M" : "L") + p[0] + " " + p[1]).join(" ");
      const areaD = lineD + " L " + pts[pts.length - 1][0] + " 158 L " + pts[0][0] + " 158 Z";
      document.getElementById("spark-line").setAttribute("d", lineD);
      document.getElementById("spark-area").setAttribute("d", areaD);
      const last = pts[pts.length - 1];
      document.getElementById("spark-dot").setAttribute("cx", last[0]);
      document.getElementById("spark-dot").setAttribute("cy", last[1]);
    }

    document.querySelectorAll(".tab-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
        btn.classList.add("active");
        render(btn.dataset.filter);
      });
    });

    render("all");
  </script>
</body>
</html>
`

const demoEvalMetricsPy = `"""Evaluation metrics summary for multi-GPU training checkpoints on build-box."""

from __future__ import annotations

from dataclasses import dataclass
import math
import statistics


@dataclass(frozen=True)
class CheckpointResult:
    epoch: int
    train_loss: float
    val_loss: float
    tokens_per_sec: float
    grad_norm: float

    @property
    def perplexity(self) -> float:
        return math.exp(min(self.val_loss, 20.0))


def summarize_run(checkpoints: list[CheckpointResult]) -> dict[str, float]:
    """Compute aggregate convergence and throughput metrics for a training sweep."""
    if not checkpoints:
        raise ValueError("checkpoints must not be empty")

    best = min(checkpoints, key=lambda c: c.val_loss)
    mean_tps = statistics.fmean(c.tokens_per_sec for c in checkpoints)
    final_gap = checkpoints[-1].val_loss - checkpoints[-1].train_loss

    return {
        "best_epoch": float(best.epoch),
        "best_val_loss": round(best.val_loss, 4),
        "best_perplexity": round(best.perplexity, 2),
        "mean_tokens_per_sec": round(mean_tps, 1),
        "generalization_gap": round(final_gap, 4),
    }


def format_report(summary: dict[str, float]) -> str:
    lines = [
        "=== Remote Evaluation Summary (build-box) ===",
        f"Best Checkpoint : epoch {int(summary['best_epoch'])}",
        f"Validation Loss : {summary['best_val_loss']:.4f}",
        f"Perplexity      : {summary['best_perplexity']:.2f}",
        f"Throughput      : {summary['mean_tokens_per_sec']:,.1f} tok/s",
        f"Gen. Gap        : {summary['generalization_gap']:+.4f}",
    ]
    return "\n".join(lines)


if __name__ == "__main__":
    sweep = [
        CheckpointResult(epoch=1, train_loss=2.418, val_loss=2.304, tokens_per_sec=142_800, grad_norm=1.18),
        CheckpointResult(epoch=2, train_loss=1.842, val_loss=1.795, tokens_per_sec=146_200, grad_norm=0.94),
        CheckpointResult(epoch=3, train_loss=1.419, val_loss=1.462, tokens_per_sec=148_950, grad_norm=0.81),
        CheckpointResult(epoch=4, train_loss=1.184, val_loss=1.298, tokens_per_sec=150_100, grad_norm=0.72),
        CheckpointResult(epoch=5, train_loss=1.021, val_loss=1.214, tokens_per_sec=151_400, grad_norm=0.68),
    ]
    print(format_report(summarize_run(sweep)))
`

const demoTrainingReportMD = `# GPU Training Report — ` + "`build-box`" + `

Remote fine-tuning run tracked directly over Rex (` + "`/srv/gpu-train`" + `). Files, charts, and checkpoints stream on demand without manual SCP or syncing.

> [!TIP]
> Right-click any remote file in the sidebar and choose **Send to Rex** to drop its POSIX path (` + "`@eval_metrics.py`" + `) straight into the active remote ` + "`codex`" + ` pane.

## Convergence Summary

| Epoch | Train Loss | Val Loss | Perplexity | Throughput |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 2.418 | 2.304 | 10.01 | 142.8k tok/s |
| 2 | 1.842 | 1.795 | 6.02 | 146.2k tok/s |
| 3 | 1.419 | 1.462 | 4.31 | 148.9k tok/s |
| 4 | 1.184 | 1.298 | 3.66 | 150.1k tok/s |
| **5** | **1.021** | **1.214** | **3.37** | **151.4k tok/s** |

## Loss Curve

![Training and Validation Loss Curve](./loss-curve.svg)
`

const demoLossCurveSVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 760 320" width="760" height="320">
  <defs>
    <linearGradient id="lossBg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0d1118"/>
      <stop offset="100%" stop-color="#141b29"/>
    </linearGradient>
    <linearGradient id="valFill" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#34d399" stop-opacity="0.24"/>
      <stop offset="100%" stop-color="#34d399" stop-opacity="0.01"/>
    </linearGradient>
  </defs>
  <rect width="760" height="320" rx="12" fill="url(#lossBg)"/>
  <text x="32" y="36" fill="#e6edf7" font-family="system-ui, -apple-system, sans-serif" font-size="15" font-weight="600">Training vs. Validation Loss (build-box)</text>
  <text x="32" y="54" fill="#8b98b2" font-family="ui-monospace, monospace" font-size="11">bf16 · cosine lr · best checkpoint epoch 5 (val 1.214)</text>

  <!-- Legend -->
  <g font-family="system-ui, sans-serif" font-size="11.5" fill="#c9d6ea">
    <line x1="540" y1="34" x2="562" y2="34" stroke="#5b8af5" stroke-width="2.5"/>
    <text x="568" y="38">Train Loss</text>
    <line x1="646" y1="34" x2="668" y2="34" stroke="#34d399" stroke-width="2.5"/>
    <text x="674" y="38">Val Loss</text>
  </g>

  <!-- Grid -->
  <g stroke="#202a3d" stroke-width="1">
    <line x1="68" y1="84" x2="720" y2="84"/>
    <line x1="68" y1="136" x2="720" y2="136"/>
    <line x1="68" y1="188" x2="720" y2="188"/>
    <line x1="68" y1="240" x2="720" y2="240"/>
    <line x1="68" y1="274" x2="720" y2="274" stroke="#2d3b54"/>
  </g>

  <!-- Y axis labels -->
  <g fill="#7d8ba6" font-family="ui-monospace, monospace" font-size="10.5" text-anchor="end">
    <text x="58" y="88">2.5</text>
    <text x="58" y="140">2.0</text>
    <text x="58" y="192">1.5</text>
    <text x="58" y="244">1.0</text>
  </g>

  <!-- X axis labels -->
  <g fill="#7d8ba6" font-family="ui-monospace, monospace" font-size="10.5" text-anchor="middle">
    <text x="92" y="294">Epoch 1</text>
    <text x="242" y="294">Epoch 2</text>
    <text x="392" y="294">Epoch 3</text>
    <text x="542" y="294">Epoch 4</text>
    <text x="692" y="294">Epoch 5</text>
  </g>

  <!-- Val loss shaded area -->
  <path d="M 92 104 C 165 132, 196 149, 242 157 C 304 176, 336 186, 392 192 C 454 202, 488 206, 542 209 C 600 214, 646 216, 692 218 L 692 274 L 92 274 Z" fill="url(#valFill)"/>

  <!-- Train loss curve -->
  <path d="M 92 92 C 160 124, 198 144, 242 152 C 302 178, 340 190, 392 196 C 452 214, 492 219, 542 221 C 600 232, 644 236, 692 238" fill="none" stroke="#5b8af5" stroke-width="2.8" stroke-linecap="round"/>

  <!-- Val loss curve -->
  <path d="M 92 104 C 165 132, 196 149, 242 157 C 304 176, 336 186, 392 192 C 454 202, 488 206, 542 209 C 600 214, 646 216, 692 218" fill="none" stroke="#34d399" stroke-width="2.8" stroke-linecap="round"/>

  <!-- Best checkpoint highlight -->
  <circle cx="692" cy="218" r="5.5" fill="#34d399" stroke="#0d1118" stroke-width="2"/>
  <rect x="576" y="176" width="128" height="28" rx="6" fill="#172234" stroke="#34d399" stroke-width="1"/>
  <text x="640" y="194" text-anchor="middle" fill="#6ee7b7" font-family="ui-monospace, monospace" font-size="11">best: 1.214</text>
</svg>
`
