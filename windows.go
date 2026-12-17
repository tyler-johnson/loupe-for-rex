package main

import (
	"errors"
	"fmt"
	"net/url"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// WindowInitTab holds the initial tab state transferred to a newly detached Loupe window.
type WindowInitTab struct {
	Host     string `json:"host"`
	Path     string `json:"path"`
	RootPath string `json:"rootPath"`
	ViewMode string `json:"viewMode"`
	Line     int    `json:"line"`
	Dirty    bool   `json:"dirty"`
	Content  string `json:"content"`
}

// DetachTabRequest describes a tab to open in a new Loupe window along with optional drop coordinates.
type DetachTabRequest struct {
	Host        string `json:"host"`
	Path        string `json:"path"`
	RootPath    string `json:"rootPath"`
	ViewMode    string `json:"viewMode"`
	Line        int    `json:"line"`
	Dirty       bool   `json:"dirty"`
	Content     string `json:"content"`
	ScreenX     int    `json:"screenX"`
	ScreenY     int    `json:"screenY"`
	WorkspaceID string `json:"workspaceId,omitempty"`
}

// macTitleBarHiddenCompact is MacTitleBarHiddenInset with a unified-compact toolbar.
// The preset's "Automatic" toolbar style resolves to the full unified style, whose
// titlebar is 52pt tall on macOS 26 with traffic lights centred 26pt from the top,
// below the 38px web title bar. Unified-compact keeps the lights centred inside a
// title-bar-sized strip (40pt on macOS 26), matching macTitleBarHeight below.
var macTitleBarHiddenCompact = application.MacTitleBar{
	AppearsTransparent:   true,
	HideTitle:            true,
	FullSizeContent:      true,
	UseToolbar:           true,
	HideToolbarSeparator: true,
	ToolbarStyle:         application.MacToolbarStyleUnifiedCompact,
}

// macTitleBarHeight must match the macOS header height in frontend TitleBar.tsx.
const macTitleBarHeight = 40

// defaultWindowOptions returns the shared cross-platform chrome options used for both
// the main Loupe for Rex window and detached secondary windows.
func defaultWindowOptions(name, title, targetURL string, width, height int) application.WebviewWindowOptions {
	if strings.TrimSpace(title) == "" {
		title = "Loupe for Rex"
	}
	if strings.TrimSpace(targetURL) == "" {
		targetURL = "/"
	}
	if width <= 0 {
		width = 1120
	}
	if height <= 0 {
		height = 760
	}

	return application.WebviewWindowOptions{
		Name:             name,
		Title:            title,
		Width:            width,
		Height:           height,
		MinWidth:         760,
		MinHeight:        500,
		Frameless:                  runtime.GOOS == "windows",
		DefaultContextMenuDisabled: true,
		BackgroundColour:           application.NewRGB(15, 17, 21),
		URL:              targetURL,
		InitialPosition:  application.WindowCentered,
		Windows: application.WindowsWindow{
			Theme:       application.Dark,
			DisableMenu: true,
		},
		Mac: application.MacWindow{
			Appearance:              application.NSAppearanceNameDarkAqua,
			TitleBar:                macTitleBarHiddenCompact,
			Backdrop:                application.MacBackdropNormal,
			InvisibleTitleBarHeight: macTitleBarHeight,
		},
	}
}

// WindowService manages creating detached secondary windows and passing initial tab state to them.
type WindowService struct {
	app        *application.App
	workspaces *WorkspaceService

	mu          sync.Mutex
	seq         uint64
	pendingInit map[string]WindowInitTab
}

func NewWindowService() *WindowService {
	return &WindowService{
		pendingInit: make(map[string]WindowInitTab),
	}
}

func (w *WindowService) setApp(app *application.App) {
	w.mu.Lock()
	w.app = app
	w.mu.Unlock()
}

func (w *WindowService) setWorkspaces(ws *WorkspaceService) {
	w.mu.Lock()
	w.workspaces = ws
	w.mu.Unlock()
}

func (w *WindowService) storePendingInit(tab WindowInitTab) string {
	w.mu.Lock()
	w.seq++
	windowID := fmt.Sprintf("%d-%d", w.seq, time.Now().UnixNano())
	w.pendingInit[windowID] = tab
	w.mu.Unlock()
	return windowID
}

// ConsumeWindowInitTab atomically pops and returns the initial tab payload for windowId.
// Returns nil if windowId is empty, unknown, or already consumed.
func (w *WindowService) ConsumeWindowInitTab(windowId string) *WindowInitTab {
	id := strings.TrimSpace(windowId)
	if id == "" {
		return nil
	}

	w.mu.Lock()
	tab, ok := w.pendingInit[id]
	if ok {
		delete(w.pendingInit, id)
	}
	w.mu.Unlock()

	if !ok {
		return nil
	}
	return &tab
}

// OpenTabInNewWindow creates a new Loupe for Rex window preloaded with the requested tab.
func (w *WindowService) OpenTabInNewWindow(req DetachTabRequest) error {
	filePath := strings.TrimSpace(req.Path)
	if filePath == "" {
		return errors.New("missing file path for new window")
	}

	w.mu.Lock()
	app := w.app
	w.mu.Unlock()
	if app == nil {
		return errors.New("application window manager is not initialized")
	}

	initTab := WindowInitTab{
		Host:     strings.TrimSpace(req.Host),
		Path:     filePath,
		RootPath: strings.TrimSpace(req.RootPath),
		ViewMode: normalizeOpenMode(req.ViewMode),
		Line:     req.Line,
		Dirty:    req.Dirty,
		Content:  req.Content,
	}
	if initTab.Line < 0 {
		initTab.Line = 0
	}
	if !initTab.Dirty {
		initTab.Content = ""
	}

	windowID := w.storePendingInit(initTab)
	instID := "loupe-win-" + windowID

	parentWorkspaceID := strings.TrimSpace(req.WorkspaceID)
	if parentWorkspaceID == "" {
		parentWorkspaceID = mainWorkspaceID
	}
	inheritedScope := WorkspaceScope{Kind: "all"}
	workspaceTitleSuffix := "Loupe for Rex"

	w.mu.Lock()
	ws := w.workspaces
	w.mu.Unlock()
	if ws != nil && parentWorkspaceID != mainWorkspaceID {
		ws.mu.RLock()
		if prof, ok := ws.workspaces[parentWorkspaceID]; ok {
			inheritedScope = prof.Scope
			if strings.TrimSpace(prof.Name) != "" {
				workspaceTitleSuffix = prof.Name + " — Loupe for Rex"
			}
		} else {
			parentWorkspaceID = mainWorkspaceID
		}
		ws.mu.RUnlock()
	}

	title := workspaceTitleSuffix
	if base := detachedWindowBaseName(filePath); base != "" {
		title = base + " — " + workspaceTitleSuffix
	}

	targetURL := "/?windowId=" + url.QueryEscape(windowID) + "&windowInstanceId=" + url.QueryEscape(instID)
	if parentWorkspaceID != mainWorkspaceID {
		targetURL += "&workspaceId=" + url.QueryEscape(parentWorkspaceID)
	}

	opts := defaultWindowOptions(
		instID,
		title,
		targetURL,
		1120,
		760,
	)

	if req.ScreenX != 0 || req.ScreenY != 0 {
		if screen := app.Screen.ScreenNearestDipPoint(application.Point{X: req.ScreenX, Y: req.ScreenY}); screen != nil && !screen.WorkArea.IsEmpty() {
			work := screen.WorkArea
			relX := (req.ScreenX - 180) - work.X
			relY := (req.ScreenY - 24) - work.Y

			maxRelX := work.Width - opts.Width
			if maxRelX < 0 {
				maxRelX = 0
			}
			maxRelY := work.Height - opts.Height
			if maxRelY < 0 {
				maxRelY = 0
			}

			if relX < 0 {
				relX = 0
			} else if relX > maxRelX {
				relX = maxRelX
			}
			if relY < 0 {
				relY = 0
			} else if relY > maxRelY {
				relY = maxRelY
			}

			opts.Screen = screen
			opts.InitialPosition = application.WindowXY
			opts.X = relX
			opts.Y = relY
		}
	}

	win := app.Window.NewWithOptions(opts)
	if win == nil {
		w.mu.Lock()
		delete(w.pendingInit, windowID)
		w.mu.Unlock()
		return errors.New("failed to create new window")
	}

	if ws != nil {
		ws.registerLiveWindow(instID, parentWorkspaceID, true, inheritedScope, win)
	}

	win.Focus()
	return nil
}

func detachedWindowBaseName(filePath string) string {
	trimmed := strings.TrimRight(strings.TrimSpace(filePath), `/\`)
	if trimmed == "" {
		return ""
	}
	idx := strings.LastIndexAny(trimmed, `/\`)
	if idx >= 0 && idx+1 < len(trimmed) {
		return trimmed[idx+1:]
	}
	return trimmed
}
