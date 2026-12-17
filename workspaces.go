package main

import (
	"crypto/sha1"
	"encoding/hex"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

const mainWorkspaceID = "main"

// WorkspaceScope defines what roots and Rex blocks a Loupe window isolates.
type WorkspaceScope struct {
	Kind         string `json:"kind"`                   // "all" | "folder" | "host" | "session"
	Host         string `json:"host,omitempty"`         // "" for local, host label for remote Rex machine
	Path         string `json:"path,omitempty"`         // folder path for kind == "folder"
	SessionID    string `json:"sessionId,omitempty"`    // session ID for kind == "session"
	SessionLabel string `json:"sessionLabel,omitempty"` // human label / fallback match for kind == "session"
}

// WindowBounds stores remembered window position, dimensions, and maximised state.
type WindowBounds struct {
	X         int  `json:"x"`
	Y         int  `json:"y"`
	Width     int  `json:"width"`
	Height    int  `json:"height"`
	Maximised bool `json:"maximised,omitempty"`
}

// WorkspaceProfile is a persisted workspace entry stored in state.json.
type WorkspaceProfile struct {
	ID            string            `json:"id"`
	Scope         WorkspaceScope    `json:"scope"`
	Name          string            `json:"name"`
	Color         string            `json:"color"`                 // none | blue | purple | green | amber | rose | teal
	Theme         string            `json:"theme,omitempty"`       // legacy single theme override (migrated on load)
	ColorScheme   string            `json:"colorScheme,omitempty"` // "" (inherit) | system | light | dark
	DarkTheme     string            `json:"darkTheme,omitempty"`   // "" (inherit) | any dark ThemeId
	LightTheme    string            `json:"lightTheme,omitempty"`  // "" (inherit) | any light ThemeId
	PinnedFolders []string               `json:"pinnedFolders"`
	TreeState     ExplorerTreeState      `json:"treeState"`
	SessionState  *WorkspaceSessionState `json:"sessionState,omitempty"`
	Bounds        *WindowBounds          `json:"bounds,omitempty"`
}

// WorkspacesState is broadcast to all open windows whenever saved workspaces or open-window state changes.
type WorkspacesState struct {
	Workspaces         []WorkspaceProfile `json:"workspaces"`
	OpenWorkspaceIDs   []string           `json:"openWorkspaceIds"`
	MainOpen           bool               `json:"mainOpen"`
	LastMultiWindowSet []string           `json:"lastMultiWindowSet"`
}

// CreateWorkspaceRequest creates (or focuses/opens if it already exists) a workspace for Scope.
type CreateWorkspaceRequest struct {
	Scope       WorkspaceScope `json:"scope"`
	Name        string         `json:"name"`
	Color       string         `json:"color"`
	Theme       string         `json:"theme,omitempty"`
	ColorScheme string         `json:"colorScheme,omitempty"`
	DarkTheme   string         `json:"darkTheme,omitempty"`
	LightTheme  string         `json:"lightTheme,omitempty"`
}

// UpdateWorkspaceRequest updates a saved workspace's visual identity.
type UpdateWorkspaceRequest struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Color       string `json:"color"`
	Theme       string `json:"theme,omitempty"`
	ColorScheme string `json:"colorScheme,omitempty"`
	DarkTheme   string `json:"darkTheme,omitempty"`
	LightTheme  string `json:"lightTheme,omitempty"`
}

// WindowContext describes the scope and identity of a specific Loupe window instance.
type WindowContext struct {
	WindowInstanceID string            `json:"windowInstanceId"`
	WorkspaceID      string            `json:"workspaceId"`
	IsDetached       bool              `json:"isDetached"`
	Scope            WorkspaceScope    `json:"scope"`
	Profile          *WorkspaceProfile `json:"profile,omitempty"`
}

type workspacePersistedData struct {
	Workspaces         map[string]WorkspaceProfile
	MainBounds         *WindowBounds
	LastOpenWindows    []string
	LastMultiWindowSet []string
}

type registeredWindow struct {
	instanceID     string
	workspaceID    string
	isDetached     bool
	scope          WorkspaceScope
	win            *application.WebviewWindow
	frontendReady  bool
	pendingTargets []OpenTargetRequest
}

// WorkspaceService owns the in-process WindowRegistry, persistent workspace profiles,
// bounds restoration, and deterministic target routing across all Loupe windows.
type WorkspaceService struct {
	app      *application.App
	files    *FileService
	settings *SettingsService
	rex      *RexService

	mu                 sync.RWMutex
	demo               bool
	readOnly           bool
	defaultWidth       int
	defaultHeight      int
	quitting           bool
	workspaces         map[string]WorkspaceProfile
	mainBounds         *WindowBounds
	lastOpenWindows    []string
	lastMultiWindowSet []string
	windows            map[string]*registeredWindow
	boundsSaveTimer    *time.Timer
	onSaveState        func() error
}

func NewWorkspaceService(files *FileService, settings *SettingsService, rex *RexService) *WorkspaceService {
	ws := &WorkspaceService{
		files:         files,
		settings:      settings,
		rex:           rex,
		defaultWidth:  1280,
		defaultHeight: 820,
		workspaces:    make(map[string]WorkspaceProfile),
		windows:       make(map[string]*registeredWindow),
	}
	if files != nil {
		files.setWorkspaceService(ws)
	}
	return ws
}

func (ws *WorkspaceService) setApp(app *application.App) {
	ws.mu.Lock()
	ws.app = app
	ws.mu.Unlock()
}

func (ws *WorkspaceService) setDemo(demo bool) {
	ws.mu.Lock()
	ws.demo = demo
	ws.mu.Unlock()
}

func (ws *WorkspaceService) seedDemoWorkspaces(profiles []WorkspaceProfile) {
	if len(profiles) == 0 {
		return
	}
	ws.mu.Lock()
	for _, p := range profiles {
		if p.ID != "" {
			ws.workspaces[p.ID] = cloneWorkspaceProfile(p)
		}
	}
	ws.mu.Unlock()
}

func (ws *WorkspaceService) setReadOnly(readOnly bool) {
	ws.mu.Lock()
	ws.readOnly = readOnly
	ws.mu.Unlock()
}

func (ws *WorkspaceService) setDefaultSize(width, height int) {
	ws.mu.Lock()
	if width > 0 {
		ws.defaultWidth = width
	}
	if height > 0 {
		ws.defaultHeight = height
	}
	ws.mu.Unlock()
}

func (ws *WorkspaceService) persistState() {
	ws.mu.RLock()
	demo := ws.demo
	readOnly := ws.readOnly
	onSave := ws.onSaveState
	files := ws.files
	ws.mu.RUnlock()
	if demo || readOnly {
		return
	}
	if onSave != nil {
		_ = onSave()
		return
	}
	if files != nil {
		_ = files.savePersistedState()
	}
}

func (ws *WorkspaceService) scheduleBoundsSave() {
	ws.mu.Lock()
	if ws.demo || ws.readOnly {
		ws.mu.Unlock()
		return
	}
	if ws.boundsSaveTimer != nil {
		ws.boundsSaveTimer.Reset(500 * time.Millisecond)
		ws.mu.Unlock()
		return
	}
	ws.boundsSaveTimer = time.AfterFunc(500*time.Millisecond, func() {
		ws.persistState()
	})
	ws.mu.Unlock()
}

// importPersistedData hydrates workspace state loaded from state.json by FileService.
func (ws *WorkspaceService) importPersistedData(data workspacePersistedData) {
	ws.mu.Lock()
	ws.workspaces = make(map[string]WorkspaceProfile, len(data.Workspaces))
	localDirsToRegister := make([]string, 0)
	for rawKey, rawProf := range data.Workspaces {
		prof, ok := sanitizeWorkspaceProfile(rawProf)
		if !ok {
			if rawProf.ID == "" && strings.TrimSpace(rawKey) != "" {
				rawProf.ID = strings.TrimSpace(rawKey)
				prof, ok = sanitizeWorkspaceProfile(rawProf)
			}
			if !ok {
				continue
			}
		}
		ws.workspaces[prof.ID] = prof
		if prof.Scope.Kind == "folder" && prof.Scope.Host == "" && prof.Scope.Path != "" {
			localDirsToRegister = append(localDirsToRegister, prof.Scope.Path)
		}
		for _, pinned := range prof.PinnedFolders {
			if strings.TrimSpace(pinned) != "" {
				localDirsToRegister = append(localDirsToRegister, pinned)
			}
		}
	}
	if data.MainBounds != nil && isValidWindowBounds(*data.MainBounds) {
		b := *data.MainBounds
		ws.mainBounds = &b
	} else {
		ws.mainBounds = nil
	}
	ws.lastOpenWindows = sanitizeWorkspaceIDList(data.LastOpenWindows, ws.workspaces)
	ws.lastMultiWindowSet = sanitizeWorkspaceIDList(data.LastMultiWindowSet, ws.workspaces)
	files := ws.files
	ws.mu.Unlock()

	if files != nil {
		for _, dir := range localDirsToRegister {
			_, _ = files.registerLocalDirWithoutPersist(dir)
		}
	}
}

// exportPersistedData snapshots workspace state for atomic persistence into state.json.
func (ws *WorkspaceService) exportPersistedData() workspacePersistedData {
	ws.mu.RLock()
	defer ws.mu.RUnlock()

	outWorkspaces := make(map[string]WorkspaceProfile, len(ws.workspaces))
	for id, prof := range ws.workspaces {
		outWorkspaces[id] = cloneWorkspaceProfile(prof)
	}
	var mainBounds *WindowBounds
	if ws.mainBounds != nil && isValidWindowBounds(*ws.mainBounds) {
		b := *ws.mainBounds
		mainBounds = &b
	}
	return workspacePersistedData{
		Workspaces:         outWorkspaces,
		MainBounds:         mainBounds,
		LastOpenWindows:    append([]string{}, ws.lastOpenWindows...),
		LastMultiWindowSet: append([]string{}, ws.lastMultiWindowSet...),
	}
}

func cloneWorkspaceProfile(p WorkspaceProfile) WorkspaceProfile {
	cp := p
	cp.PinnedFolders = append([]string{}, p.PinnedFolders...)
	cp.TreeState = cloneExplorerTreeState(p.TreeState)
	if p.SessionState != nil {
		ss := cloneWorkspaceSessionState(*p.SessionState)
		cp.SessionState = &ss
	}
	if p.Bounds != nil {
		b := *p.Bounds
		cp.Bounds = &b
	}
	return cp
}

func isValidWindowBounds(b WindowBounds) bool {
	return b.Width >= 400 && b.Height >= 300
}

// SanitizeWorkspaceColor returns a valid workspace accent color preset.
func SanitizeWorkspaceColor(color string) string {
	switch strings.ToLower(strings.TrimSpace(color)) {
	case "none", "blue", "purple", "green", "amber", "rose", "teal":
		return strings.ToLower(strings.TrimSpace(color))
	default:
		return "none"
	}
}

// SanitizeWorkspaceTheme returns "" (inherit global theme) or a valid ThemeId.
func SanitizeWorkspaceTheme(theme string) string {
	t := strings.ToLower(strings.TrimSpace(theme))
	if t == "" || !isValidThemeID(t) {
		return ""
	}
	return t
}

func SanitizeWorkspaceColorScheme(scheme string) string {
	s := strings.ToLower(strings.TrimSpace(scheme))
	if s == "" || !isValidColorScheme(s) {
		return ""
	}
	return s
}

func SanitizeWorkspaceDarkTheme(theme string) string {
	t := strings.ToLower(strings.TrimSpace(theme))
	if t == "" || !isValidDarkThemeID(t) {
		return ""
	}
	return t
}

func SanitizeWorkspaceLightTheme(theme string) string {
	t := strings.ToLower(strings.TrimSpace(theme))
	if t == "" || !isValidLightThemeID(t) {
		return ""
	}
	return t
}

func normalizeWorkspaceThemeFields(legacyTheme, colorScheme, darkTheme, lightTheme string) (string, string, string) {
	cs := SanitizeWorkspaceColorScheme(colorScheme)
	dt := SanitizeWorkspaceDarkTheme(darkTheme)
	lt := SanitizeWorkspaceLightTheme(lightTheme)
	if cs == "" && dt == "" && lt == "" {
		ltLegacy := SanitizeWorkspaceTheme(legacyTheme)
		switch {
		case ltLegacy == "system":
			cs = "system"
		case isValidLightThemeID(ltLegacy):
			cs = "light"
			lt = ltLegacy
		case isValidDarkThemeID(ltLegacy):
			cs = "dark"
			dt = ltLegacy
		}
	}
	return cs, dt, lt
}

// normalizeWorkspacePathForKey returns a canonical slash-separated path string for stable workspace IDs
// and containment matching.
func normalizeWorkspacePathForKey(p string, host string) string {
	trimmed := strings.TrimSpace(p)
	if trimmed == "" {
		return ""
	}
	if host == "" {
		trimmed = filepath.Clean(trimmed)
	}
	slashed := strings.ReplaceAll(trimmed, `\`, "/")
	for len(slashed) > 1 && strings.HasSuffix(slashed, "/") {
		// Preserve Windows drive root like "C:/"
		if len(slashed) == 3 && isASCIIAlpha(slashed[0]) && slashed[1] == ':' {
			break
		}
		slashed = slashed[:len(slashed)-1]
	}
	isWin := (host == "" && runtime.GOOS == "windows") || isWindowsDrivePath(slashed)
	if isWin {
		slashed = strings.ToLower(slashed)
	}
	return slashed
}

// pathWithinWorkspaceDir reports whether candidatePath is equal to or nested inside rootPath on the same host.
func pathWithinWorkspaceDir(rootPath, candidatePath, host string) bool {
	normRoot := normalizeWorkspacePathForKey(rootPath, host)
	normCand := normalizeWorkspacePathForKey(candidatePath, host)
	if normRoot == "" || normCand == "" {
		return false
	}
	if normCand == normRoot {
		return true
	}
	if normRoot == "/" {
		return strings.HasPrefix(normCand, "/")
	}
	if strings.HasSuffix(normRoot, "/") {
		return strings.HasPrefix(normCand, normRoot)
	}
	return strings.HasPrefix(normCand, normRoot+"/")
}

// NormalizeWorkspaceScope validates and normalizes a WorkspaceScope.
func NormalizeWorkspaceScope(scope WorkspaceScope) (WorkspaceScope, error) {
	kind := strings.ToLower(strings.TrimSpace(scope.Kind))
	host := strings.TrimSpace(scope.Host)

	switch kind {
	case "all":
		return WorkspaceScope{Kind: "all"}, nil

	case "folder":
		rawPath := strings.TrimSpace(scope.Path)
		if rawPath == "" {
			return WorkspaceScope{}, errors.New("folder workspace requires a path")
		}
		if host == "" {
			cleaned := filepath.Clean(rawPath)
			if abs, err := filepath.Abs(cleaned); err == nil {
				rawPath = abs
			} else {
				rawPath = cleaned
			}
		} else {
			rawPath = cleanRemotePath(rawPath)
		}
		return WorkspaceScope{
			Kind: "folder",
			Host: host,
			Path: rawPath,
		}, nil

	case "host":
		return WorkspaceScope{
			Kind: "host",
			Host: host,
		}, nil

	case "session":
		sid := strings.TrimSpace(scope.SessionID)
		label := strings.TrimSpace(scope.SessionLabel)
		if sid == "" && label == "" {
			return WorkspaceScope{}, errors.New("session workspace requires a sessionId or sessionLabel")
		}
		return WorkspaceScope{
			Kind:         "session",
			Host:         host,
			SessionID:    sid,
			SessionLabel: label,
		}, nil

	default:
		return WorkspaceScope{}, fmt.Errorf("unsupported workspace scope kind %q", scope.Kind)
	}
}

// CanonicalWorkspaceID computes the stable persisted key for a WorkspaceScope.
func CanonicalWorkspaceID(scope WorkspaceScope) string {
	kind := strings.ToLower(strings.TrimSpace(scope.Kind))
	hostPart := "local"
	if h := strings.TrimSpace(scope.Host); h != "" {
		hostPart = strings.ToLower(h)
	}
	switch kind {
	case "all":
		return mainWorkspaceID
	case "folder":
		normPath := normalizeWorkspacePathForKey(scope.Path, strings.TrimSpace(scope.Host))
		return "folder:" + hostPart + ":" + normPath
	case "host":
		return "host:" + hostPart
	case "session":
		key := strings.TrimSpace(scope.SessionLabel)
		if key == "" {
			key = strings.TrimSpace(scope.SessionID)
		}
		return "session:" + hostPart + ":" + strings.ToLower(key)
	default:
		return ""
	}
}

// DefaultWorkspaceName derives a concise human-readable display name for a scope.
func DefaultWorkspaceName(scope WorkspaceScope) string {
	switch strings.ToLower(strings.TrimSpace(scope.Kind)) {
	case "all":
		return "All"
	case "folder":
		trimmed := strings.TrimRight(strings.TrimSpace(scope.Path), `/\`)
		if trimmed == "" {
			return "Folder"
		}
		idx := strings.LastIndexAny(trimmed, `/\`)
		if idx >= 0 && idx+1 < len(trimmed) {
			return trimmed[idx+1:]
		}
		return trimmed
	case "host":
		if strings.TrimSpace(scope.Host) == "" {
			return "Local"
		}
		return strings.TrimSpace(scope.Host)
	case "session":
		if strings.TrimSpace(scope.SessionLabel) != "" {
			return strings.TrimSpace(scope.SessionLabel)
		}
		sid := strings.TrimSpace(scope.SessionID)
		if len(sid) > 12 {
			return sid[:12]
		}
		if sid != "" {
			return sid
		}
		return "Session"
	default:
		return "Workspace"
	}
}

func sanitizeWorkspaceProfile(raw WorkspaceProfile) (WorkspaceProfile, bool) {
	scope, err := NormalizeWorkspaceScope(raw.Scope)
	if err != nil || scope.Kind == "all" {
		return WorkspaceProfile{}, false
	}
	id := CanonicalWorkspaceID(scope)
	if id == "" || id == mainWorkspaceID {
		return WorkspaceProfile{}, false
	}
	name := strings.TrimSpace(raw.Name)
	if name == "" {
		name = DefaultWorkspaceName(scope)
	}
	pinned := make([]string, 0, len(raw.PinnedFolders))
	seenPinned := make(map[string]struct{}, len(raw.PinnedFolders))
	for _, p := range raw.PinnedFolders {
		trimmed := strings.TrimSpace(p)
		if trimmed == "" {
			continue
		}
		norm := normalizePathForCompare(trimmed)
		if _, dup := seenPinned[norm]; dup {
			continue
		}
		seenPinned[norm] = struct{}{}
		pinned = append(pinned, trimmed)
	}
	var bounds *WindowBounds
	if raw.Bounds != nil && isValidWindowBounds(*raw.Bounds) {
		b := *raw.Bounds
		bounds = &b
	}
	var sessionSt *WorkspaceSessionState
	if raw.SessionState != nil {
		san := sanitizeWorkspaceSessionState(*raw.SessionState)
		if san.HasSavedState || len(san.Tabs) > 0 || san.ExplorerViewMode == "changes" || len(san.ReviewComments) > 0 {
			san.HasSavedState = true
			sessionSt = &san
		}
	}
	cs, dt, lt := normalizeWorkspaceThemeFields(raw.Theme, raw.ColorScheme, raw.DarkTheme, raw.LightTheme)
	return WorkspaceProfile{
		ID:            id,
		Scope:         scope,
		Name:          name,
		Color:         SanitizeWorkspaceColor(raw.Color),
		ColorScheme:   cs,
		DarkTheme:     dt,
		LightTheme:    lt,
		PinnedFolders: pinned,
		TreeState:     sanitizeExplorerTreeState(raw.TreeState),
		SessionState:  sessionSt,
		Bounds:        bounds,
	}, true
}

func sanitizeWorkspaceIDList(ids []string, valid map[string]WorkspaceProfile) []string {
	out := make([]string, 0, len(ids))
	seen := make(map[string]struct{}, len(ids))
	for _, raw := range ids {
		id := strings.TrimSpace(raw)
		if id == "" {
			continue
		}
		if _, dup := seen[id]; dup {
			continue
		}
		if id != mainWorkspaceID {
			if _, ok := valid[id]; !ok {
				continue
			}
		}
		seen[id] = struct{}{}
		out = append(out, id)
	}
	return out
}

func workspaceWindowInstanceID(workspaceID string) string {
	if workspaceID == "" || workspaceID == mainWorkspaceID {
		return mainWorkspaceID
	}
	sum := sha1.Sum([]byte(workspaceID))
	return "ws-" + hex.EncodeToString(sum[:8])
}

func workspaceWindowTitle(profile *WorkspaceProfile) string {
	if profile == nil || strings.TrimSpace(profile.Name) == "" {
		return "Loupe for Rex"
	}
	return strings.TrimSpace(profile.Name) + " — Loupe for Rex"
}

func (ws *WorkspaceService) emitStateChanged() {
	ws.mu.RLock()
	app := ws.app
	ws.mu.RUnlock()
	if app == nil {
		return
	}
	state := ws.GetWorkspacesState()
	app.Event.Emit("workspaces:state-changed", state)
}

// GetWorkspacesState returns all saved workspaces, open workspace IDs, Main open status,
// and the remembered multi-window set.
func (ws *WorkspaceService) GetWorkspacesState() WorkspacesState {
	ws.mu.RLock()
	defer ws.mu.RUnlock()

	list := make([]WorkspaceProfile, 0, len(ws.workspaces))
	for _, prof := range ws.workspaces {
		list = append(list, cloneWorkspaceProfile(prof))
	}
	sort.Slice(list, func(i, j int) bool {
		li := strings.ToLower(list[i].Name)
		lj := strings.ToLower(list[j].Name)
		if li != lj {
			return li < lj
		}
		return list[i].ID < list[j].ID
	})

	openSet := make(map[string]struct{})
	mainOpen := false
	for _, rw := range ws.windows {
		if rw.isDetached {
			continue
		}
		if rw.workspaceID == mainWorkspaceID {
			mainOpen = true
		}
		openSet[rw.workspaceID] = struct{}{}
	}
	openIDs := make([]string, 0, len(openSet))
	for id := range openSet {
		openIDs = append(openIDs, id)
	}
	sort.Strings(openIDs)

	multiSet := sanitizeWorkspaceIDList(ws.lastMultiWindowSet, ws.workspaces)
	if len(multiSet) < 2 {
		multiSet = []string{}
	}

	return WorkspacesState{
		Workspaces:         list,
		OpenWorkspaceIDs:   openIDs,
		MainOpen:           mainOpen,
		LastMultiWindowSet: multiSet,
	}
}

// GetWindowContext returns the resolved workspace scope/profile for the calling window instance.
func (ws *WorkspaceService) GetWindowContext(windowInstanceId string) WindowContext {
	instID := strings.TrimSpace(windowInstanceId)
	if instID == "" {
		instID = mainWorkspaceID
	}

	ws.mu.RLock()
	defer ws.mu.RUnlock()

	if rw, ok := ws.windows[instID]; ok {
		var prof *WorkspaceProfile
		if rw.workspaceID != mainWorkspaceID {
			if p, exists := ws.workspaces[rw.workspaceID]; exists {
				cp := cloneWorkspaceProfile(p)
				prof = &cp
			}
		}
		return WindowContext{
			WindowInstanceID: rw.instanceID,
			WorkspaceID:      rw.workspaceID,
			IsDetached:       rw.isDetached,
			Scope:            rw.scope,
			Profile:          prof,
		}
	}

	return WindowContext{
		WindowInstanceID: instID,
		WorkspaceID:      mainWorkspaceID,
		IsDetached:       false,
		Scope:            WorkspaceScope{Kind: "all"},
	}
}

// focusedWindowInstanceID returns the WindowRegistry instance ID of the currently focused window.
func (ws *WorkspaceService) focusedWindowInstanceID() string {
	ws.mu.RLock()
	app := ws.app
	ws.mu.RUnlock()
	if app == nil {
		return mainWorkspaceID
	}
	if cur := app.Window.Current(); cur != nil {
		if name := strings.TrimSpace(cur.Name()); name != "" {
			return name
		}
	}
	return mainWorkspaceID
}

// ensureMainWindow returns the existing Main window or creates one if it is currently closed.
func (ws *WorkspaceService) ensureMainWindow() *application.WebviewWindow {
	return ws.ensureWorkspaceWindow(mainWorkspaceID, false)
}

// FocusOrOpenMainWindow focuses the Main window, reopening it if closed.
func (ws *WorkspaceService) FocusOrOpenMainWindow() error {
	win := ws.ensureWorkspaceWindow(mainWorkspaceID, true)
	if win == nil {
		return errors.New("application window manager is not initialized")
	}
	return nil
}

// OpenWorkspace focuses an already-open workspace window or spawns it from its saved profile.
func (ws *WorkspaceService) OpenWorkspace(workspaceID string) (*WorkspaceProfile, error) {
	id := strings.TrimSpace(workspaceID)
	if id == "" || id == mainWorkspaceID {
		if err := ws.FocusOrOpenMainWindow(); err != nil {
			return nil, err
		}
		return nil, nil
	}

	ws.mu.RLock()
	prof, exists := ws.workspaces[id]
	ws.mu.RUnlock()
	if !exists {
		return nil, fmt.Errorf("workspace %q not found", id)
	}

	win := ws.ensureWorkspaceWindow(id, true)
	if win == nil {
		return nil, errors.New("failed to open workspace window")
	}
	cp := cloneWorkspaceProfile(prof)
	return &cp, nil
}

// CreateOrOpenWorkspace creates a persistent workspace profile (or reuses an existing one for the same scope)
// and focuses or spawns its dedicated window.
func (ws *WorkspaceService) CreateOrOpenWorkspace(req CreateWorkspaceRequest) (*WorkspaceProfile, error) {
	scope, err := NormalizeWorkspaceScope(req.Scope)
	if err != nil {
		return nil, err
	}
	if scope.Kind == "all" {
		if err := ws.FocusOrOpenMainWindow(); err != nil {
			return nil, err
		}
		return nil, nil
	}

	// Validate and register local folder scopes so they are immediately readable & watched.
	if scope.Kind == "folder" && scope.Host == "" {
		info, statErr := os.Stat(scope.Path)
		if statErr != nil {
			return nil, statErr
		}
		if !info.IsDir() {
			return nil, errors.New("workspace folder path is not a directory")
		}
		if ws.files != nil {
			_, _ = ws.files.registerLocalDirWithoutPersist(scope.Path)
		}
	}

	id := CanonicalWorkspaceID(scope)
	if id == "" || id == mainWorkspaceID {
		return nil, errors.New("invalid workspace scope")
	}

	ws.mu.Lock()
	existing, already := ws.workspaces[id]
	if !already {
		name := strings.TrimSpace(req.Name)
		if name == "" {
			name = DefaultWorkspaceName(scope)
		}
		color := SanitizeWorkspaceColor(req.Color)
		if strings.TrimSpace(req.Color) == "" {
			// Pick a clean default accent color cycling across existing workspaces so new windows stand out.
			color = defaultAccentColorForIndex(len(ws.workspaces))
		}
		cs, dt, lt := normalizeWorkspaceThemeFields(req.Theme, req.ColorScheme, req.DarkTheme, req.LightTheme)
		existing = WorkspaceProfile{
			ID:            id,
			Scope:         scope,
			Name:          name,
			Color:         color,
			ColorScheme:   cs,
			DarkTheme:     dt,
			LightTheme:    lt,
			PinnedFolders: []string{},
			TreeState: ExplorerTreeState{
				ExpandedDirs:      []ExpandedDirEntry{},
				CollapsedSessions: []string{},
			},
		}
		ws.workspaces[id] = existing
	} else {
		// Refresh sessionId if a session workspace was re-created with an updated live sessionId.
		if scope.Kind == "session" && scope.SessionID != "" && existing.Scope.SessionID != scope.SessionID {
			existing.Scope.SessionID = scope.SessionID
			if scope.SessionLabel != "" {
				existing.Scope.SessionLabel = scope.SessionLabel
			}
			ws.workspaces[id] = existing
		}
	}
	ws.mu.Unlock()

	ws.persistState()
	ws.emitStateChanged()

	if ws.app != nil {
		ws.ensureWorkspaceWindow(id, true)
	}

	cp := cloneWorkspaceProfile(existing)
	return &cp, nil
}

func defaultAccentColorForIndex(idx int) string {
	palette := []string{"blue", "amber", "teal", "purple", "rose", "green"}
	if idx < 0 {
		idx = 0
	}
	return palette[idx%len(palette)]
}

// CreateOrOpenFolderWorkspaceFromPicker prompts the user to select a local folder
// and opens it in a persistent Folder workspace window.
func (ws *WorkspaceService) CreateOrOpenFolderWorkspaceFromPicker() (*WorkspaceProfile, error) {
	if ws.files == nil {
		return nil, errors.New("file service not initialized")
	}
	selected, err := ws.files.PickFolderPath("Open Folder as Workspace")
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(selected) == "" {
		return nil, nil
	}
	return ws.CreateOrOpenWorkspace(CreateWorkspaceRequest{
		Scope: WorkspaceScope{
			Kind: "folder",
			Host: "",
			Path: selected,
		},
	})
}

// UpdateWorkspace updates a workspace's custom display name, accent color, and theme override.
func (ws *WorkspaceService) UpdateWorkspace(req UpdateWorkspaceRequest) (*WorkspaceProfile, error) {
	id := strings.TrimSpace(req.ID)
	if id == "" || id == mainWorkspaceID {
		return nil, errors.New("cannot customize main window as a scoped workspace")
	}

	ws.mu.Lock()
	prof, exists := ws.workspaces[id]
	if !exists {
		ws.mu.Unlock()
		return nil, fmt.Errorf("workspace %q not found", id)
	}
	if name := strings.TrimSpace(req.Name); name != "" {
		prof.Name = name
	} else {
		prof.Name = DefaultWorkspaceName(prof.Scope)
	}
	prof.Color = SanitizeWorkspaceColor(req.Color)
	cs, dt, lt := normalizeWorkspaceThemeFields(req.Theme, req.ColorScheme, req.DarkTheme, req.LightTheme)
	prof.Theme = ""
	prof.ColorScheme = cs
	prof.DarkTheme = dt
	prof.LightTheme = lt
	ws.workspaces[id] = prof

	// Update OS window titles for any open windows belonging to this workspace.
	var openWins []*application.WebviewWindow
	for _, rw := range ws.windows {
		if rw.workspaceID == id && rw.win != nil {
			openWins = append(openWins, rw.win)
		}
	}
	cp := cloneWorkspaceProfile(prof)
	ws.mu.Unlock()

	newTitle := workspaceWindowTitle(&cp)
	for _, win := range openWins {
		win.SetTitle(newTitle)
	}

	ws.persistState()
	ws.emitStateChanged()
	return &cp, nil
}

// CloseWorkspaceWindow closes the primary window for workspaceID (marking it dormant)
// without removing its saved profile.
func (ws *WorkspaceService) CloseWorkspaceWindow(workspaceID string) error {
	id := strings.TrimSpace(workspaceID)
	if id == "" {
		id = mainWorkspaceID
	}

	ws.mu.RLock()
	var target *application.WebviewWindow
	for _, rw := range ws.windows {
		if rw.workspaceID == id && !rw.isDetached && rw.win != nil {
			target = rw.win
			break
		}
	}
	ws.mu.RUnlock()

	if target != nil {
		target.Close()
	}
	return nil
}

// RemoveWorkspace dissolves a saved workspace profile, restores its roots to Main,
// and closes any open windows belonging to that workspace.
func (ws *WorkspaceService) RemoveWorkspace(workspaceID string) error {
	id := strings.TrimSpace(workspaceID)
	if id == "" || id == mainWorkspaceID {
		return errors.New("cannot remove main window")
	}

	ws.mu.Lock()
	if _, exists := ws.workspaces[id]; !exists {
		ws.mu.Unlock()
		return nil
	}
	delete(ws.workspaces, id)
	ws.lastOpenWindows = sanitizeWorkspaceIDList(ws.lastOpenWindows, ws.workspaces)
	ws.lastMultiWindowSet = sanitizeWorkspaceIDList(ws.lastMultiWindowSet, ws.workspaces)

	var winsToClose []*application.WebviewWindow
	remainingOtherWindows := 0
	for _, rw := range ws.windows {
		if rw.workspaceID == id {
			if rw.win != nil {
				winsToClose = append(winsToClose, rw.win)
			}
		} else {
			remainingOtherWindows++
		}
	}
	hasApp := ws.app != nil
	ws.mu.Unlock()

	// If removing this workspace would close the last open window, reopen Main first
	// so the app smoothly returns the user to Main instead of quitting.
	if hasApp && len(winsToClose) > 0 && remainingOtherWindows == 0 {
		ws.ensureWorkspaceWindow(mainWorkspaceID, true)
	}

	for _, win := range winsToClose {
		win.Close()
	}

	ws.persistState()
	ws.emitStateChanged()
	return nil
}

// ReopenLastWorkspaceSet opens every workspace remembered in lastMultiWindowSet.
func (ws *WorkspaceService) ReopenLastWorkspaceSet() error {
	ws.mu.RLock()
	set := sanitizeWorkspaceIDList(ws.lastMultiWindowSet, ws.workspaces)
	ws.mu.RUnlock()

	if len(set) == 0 {
		return ws.FocusOrOpenMainWindow()
	}

	for i, id := range set {
		ws.ensureWorkspaceWindow(id, i == len(set)-1)
	}
	return nil
}

// QuitApp snapshots all currently open workspace windows (and bounds) into lastOpenWindows
// and triggers an orderly application exit.
func (ws *WorkspaceService) QuitApp() {
	ws.snapshotOpenWindowsForQuit()
	ws.mu.RLock()
	app := ws.app
	ws.mu.RUnlock()
	if app != nil {
		app.Quit()
	}
}

// snapshotOpenWindowsForQuit captures all currently open primary windows and their bounds
// so the next launch restores the full multi-window workspace set.
func (ws *WorkspaceService) snapshotOpenWindowsForQuit() {
	ws.mu.Lock()
	if ws.quitting {
		ws.mu.Unlock()
		return
	}
	ws.quitting = true

	var windowsToCapture []*registeredWindow
	openIDs := make([]string, 0, len(ws.windows))
	seen := make(map[string]struct{})
	for _, rw := range ws.windows {
		if rw.isDetached {
			continue
		}
		windowsToCapture = append(windowsToCapture, rw)
		if _, dup := seen[rw.workspaceID]; !dup {
			seen[rw.workspaceID] = struct{}{}
			openIDs = append(openIDs, rw.workspaceID)
		}
	}
	ws.mu.Unlock()

	for _, rw := range windowsToCapture {
		ws.captureWindowBounds(rw.workspaceID, rw.win)
	}

	sortWorkspaceOpenOrder(openIDs)

	ws.mu.Lock()
	if len(openIDs) > 0 {
		ws.lastOpenWindows = openIDs
		if len(openIDs) >= 2 {
			ws.lastMultiWindowSet = append([]string{}, openIDs...)
		}
	}
	ws.mu.Unlock()

	ws.persistState()
}

func sortWorkspaceOpenOrder(ids []string) {
	sort.Slice(ids, func(i, j int) bool {
		if ids[i] == mainWorkspaceID {
			return true
		}
		if ids[j] == mainWorkspaceID {
			return false
		}
		return ids[i] < ids[j]
	})
}

func (ws *WorkspaceService) recordOpenWindowsSnapshotLocked() {
	openIDs := make([]string, 0, len(ws.windows))
	seen := make(map[string]struct{})
	for _, rw := range ws.windows {
		if rw.isDetached {
			continue
		}
		if _, dup := seen[rw.workspaceID]; !dup {
			seen[rw.workspaceID] = struct{}{}
			openIDs = append(openIDs, rw.workspaceID)
		}
	}
	sortWorkspaceOpenOrder(openIDs)
	if len(openIDs) > 0 {
		ws.lastOpenWindows = openIDs
	}
	if len(openIDs) >= 2 {
		ws.lastMultiWindowSet = append([]string{}, openIDs...)
	}
}

func (ws *WorkspaceService) captureWindowBounds(workspaceID string, win *application.WebviewWindow) {
	if win == nil {
		return
	}
	if win.IsMinimised() {
		return
	}
	maximised := win.IsMaximised()
	w, h := win.Size()
	if w < 400 || h < 300 {
		return
	}
	x, y := win.Position()

	ws.mu.Lock()
	var prev *WindowBounds
	if workspaceID == mainWorkspaceID {
		prev = ws.mainBounds
	} else if prof, ok := ws.workspaces[workspaceID]; ok {
		prev = prof.Bounds
	}

	bounds := WindowBounds{
		X:         x,
		Y:         y,
		Width:     w,
		Height:    h,
		Maximised: maximised,
	}
	// When maximised, preserve the previously saved normal (un-maximised) rect so un-maximising
	// or restarting preserves the user's normal window position and dimensions.
	if maximised && prev != nil && isValidWindowBounds(*prev) {
		bounds.X = prev.X
		bounds.Y = prev.Y
		bounds.Width = prev.Width
		bounds.Height = prev.Height
	}

	if workspaceID == mainWorkspaceID {
		b := bounds
		ws.mainBounds = &b
	} else if prof, ok := ws.workspaces[workspaceID]; ok {
		b := bounds
		prof.Bounds = &b
		ws.workspaces[workspaceID] = prof
	}
	ws.mu.Unlock()
}

func clampBoundsToScreen(bounds WindowBounds, screen *application.Screen) (relX, relY, width, height int) {
	width = bounds.Width
	height = bounds.Height
	work := screen.WorkArea
	if width > work.Width {
		width = work.Width
	}
	if height > work.Height {
		height = work.Height
	}

	relX = bounds.X - work.X
	relY = bounds.Y - work.Y
	maxRelX := work.Width - width
	if maxRelX < 0 {
		maxRelX = 0
	}
	maxRelY := work.Height - height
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
	return relX, relY, width, height
}

func (ws *WorkspaceService) applySavedBounds(opts *application.WebviewWindowOptions, bounds *WindowBounds) {
	if opts == nil || bounds == nil || !isValidWindowBounds(*bounds) {
		return
	}
	opts.Width = bounds.Width
	opts.Height = bounds.Height
	opts.InitialPosition = application.WindowXY
	opts.X = bounds.X
	opts.Y = bounds.Y
	if bounds.Maximised {
		opts.StartState = application.WindowStateMaximised
	}

	ws.mu.RLock()
	app := ws.app
	ws.mu.RUnlock()
	if app == nil {
		return
	}

	center := application.Point{
		X: bounds.X + bounds.Width/2,
		Y: bounds.Y + bounds.Height/2,
	}
	screen := app.Screen.ScreenNearestDipPoint(center)
	if screen == nil {
		screen = app.Screen.GetPrimary()
	}
	if screen == nil || screen.WorkArea.IsEmpty() {
		// ScreenManager is populated once app.Run() starts; keep absolute WindowXY coordinates
		// so Wails places the window at (bounds.X, bounds.Y) immediately, then clamp on ApplicationStarted.
		return
	}

	relX, relY, width, height := clampBoundsToScreen(*bounds, screen)
	opts.Width = width
	opts.Height = height
	opts.Screen = screen
	opts.InitialPosition = application.WindowXY
	opts.X = relX
	opts.Y = relY
}

// clampStartupWindowsToScreens ensures restored startup windows are visible on a connected monitor
// once Wails's ScreenManager has enumerated displays.
func (ws *WorkspaceService) clampStartupWindowsToScreens() {
	ws.mu.RLock()
	app := ws.app
	if app == nil || ws.demo || ws.readOnly {
		ws.mu.RUnlock()
		return
	}
	type item struct {
		win    *application.WebviewWindow
		bounds *WindowBounds
	}
	items := make([]item, 0, len(ws.windows))
	for _, rw := range ws.windows {
		if rw.isDetached || rw.win == nil {
			continue
		}
		var b *WindowBounds
		if rw.workspaceID == mainWorkspaceID {
			if ws.mainBounds != nil {
				cp := *ws.mainBounds
				b = &cp
			}
		} else if prof, ok := ws.workspaces[rw.workspaceID]; ok && prof.Bounds != nil {
			cp := *prof.Bounds
			b = &cp
		}
		if b != nil && isValidWindowBounds(*b) {
			items = append(items, item{win: rw.win, bounds: b})
		}
	}
	ws.mu.RUnlock()

	for _, it := range items {
		if it.bounds.Maximised || it.win.IsMaximised() {
			continue
		}
		center := application.Point{
			X: it.bounds.X + it.bounds.Width/2,
			Y: it.bounds.Y + it.bounds.Height/2,
		}
		screen := app.Screen.ScreenNearestDipPoint(center)
		if screen == nil {
			screen = app.Screen.GetPrimary()
		}
		if screen == nil || screen.WorkArea.IsEmpty() {
			continue
		}
		relX, relY, width, height := clampBoundsToScreen(*it.bounds, screen)
		absX := screen.WorkArea.X + relX
		absY := screen.WorkArea.Y + relY
		curX, curY := it.win.Position()
		curW, curH := it.win.Size()
		if curW != width || curH != height {
			it.win.SetSize(width, height)
		}
		if curX != absX || curY != absY {
			it.win.SetPosition(absX, absY)
		}
	}
}

func (ws *WorkspaceService) ensureWorkspaceWindow(workspaceID string, focus bool) *application.WebviewWindow {
	id := strings.TrimSpace(workspaceID)
	if id == "" {
		id = mainWorkspaceID
	}

	ws.mu.Lock()
	app := ws.app
	if app == nil {
		ws.mu.Unlock()
		return nil
	}

	// If a primary window for this workspace is already open, reuse and focus it.
	instID := workspaceWindowInstanceID(id)
	if existing, ok := ws.windows[instID]; ok && existing.win != nil {
		win := existing.win
		ws.mu.Unlock()
		if focus {
			focusWebviewWindow(win)
		}
		return win
	}

	var scope WorkspaceScope
	var title string
	var savedBounds *WindowBounds
	if id == mainWorkspaceID {
		scope = WorkspaceScope{Kind: "all"}
		title = "Loupe for Rex"
		if ws.mainBounds != nil {
			b := *ws.mainBounds
			savedBounds = &b
		}
	} else {
		prof, ok := ws.workspaces[id]
		if !ok {
			ws.mu.Unlock()
			return nil
		}
		scope = prof.Scope
		title = workspaceWindowTitle(&prof)
		if prof.Bounds != nil {
			b := *prof.Bounds
			savedBounds = &b
		}
	}

	width, height := ws.defaultWidth, ws.defaultHeight
	demo := ws.demo
	readOnly := ws.readOnly
	ws.mu.Unlock()

	targetURL := "/?windowInstanceId=" + url.QueryEscape(instID) + "&workspaceId=" + url.QueryEscape(id)
	if id == mainWorkspaceID {
		targetURL = "/"
	}

	opts := defaultWindowOptions(instID, title, targetURL, width, height)
	if !demo && !readOnly && savedBounds != nil {
		ws.applySavedBounds(&opts, savedBounds)
	}

	win := app.Window.NewWithOptions(opts)
	if win == nil {
		return nil
	}

	ws.registerLiveWindow(instID, id, false, scope, win)
	if focus {
		focusWebviewWindow(win)
	}
	return win
}

func (ws *WorkspaceService) registerLiveWindow(
	instID string,
	workspaceID string,
	isDetached bool,
	scope WorkspaceScope,
	win *application.WebviewWindow,
) {
	ws.mu.Lock()
	ws.windows[instID] = &registeredWindow{
		instanceID:     instID,
		workspaceID:    workspaceID,
		isDetached:     isDetached,
		scope:          scope,
		win:            win,
		pendingTargets: []OpenTargetRequest{},
	}
	if !isDetached {
		ws.recordOpenWindowsSnapshotLocked()
	}
	ws.mu.Unlock()

	if !isDetached {
		ws.persistState()
		ws.emitStateChanged()

		win.OnWindowEvent(events.Common.WindowDidMove, func(_ *application.WindowEvent) {
			ws.captureWindowBounds(workspaceID, win)
			ws.scheduleBoundsSave()
		})
		win.OnWindowEvent(events.Common.WindowDidResize, func(_ *application.WindowEvent) {
			ws.captureWindowBounds(workspaceID, win)
			ws.scheduleBoundsSave()
		})
	}

	win.OnWindowEvent(events.Common.WindowClosing, func(_ *application.WindowEvent) {
		if !isDetached {
			ws.captureWindowBounds(workspaceID, win)
		}

		ws.mu.Lock()
		quitting := ws.quitting
		_, existed := ws.windows[instID]
		if !quitting && existed {
			if !isDetached {
				// Count remaining primary windows before removing this one.
				primaryCount := 0
				for _, rw := range ws.windows {
					if !rw.isDetached {
						primaryCount++
					}
				}
				if primaryCount == 1 {
					// Closing the final window individually with ×: snapshot just this window
					// while preserving lastMultiWindowSet so the user can restore the full set later.
					ws.lastOpenWindows = []string{workspaceID}
				}
			}
			delete(ws.windows, instID)
			if !isDetached {
				remainingPrimary := 0
				for _, rw := range ws.windows {
					if !rw.isDetached {
						remainingPrimary++
					}
				}
				if remainingPrimary > 0 {
					ws.recordOpenWindowsSnapshotLocked()
				}
			}
		} else if existed {
			delete(ws.windows, instID)
		}
		ws.mu.Unlock()

		if !isDetached {
			ws.persistState()
			if !quitting {
				ws.emitStateChanged()
			}
		}
	})
}

// openInitialWindows opens the startup window(s) according to CLI flags and restoreWorkspaceWindows.
func (ws *WorkspaceService) openInitialWindows(cliWorkspace string) {
	ws.mu.RLock()
	demo := ws.demo
	readOnly := ws.readOnly
	lastOpen := sanitizeWorkspaceIDList(ws.lastOpenWindows, ws.workspaces)
	restoreEnabled := true
	if ws.settings != nil {
		restoreEnabled = ws.settings.GetSettings().RestoreWorkspaceWindows
	}
	ws.mu.RUnlock()

	if demo || readOnly {
		ws.ensureWorkspaceWindow(mainWorkspaceID, true)
		return
	}

	openedAny := false
	if restoreEnabled && len(lastOpen) > 0 {
		for i, id := range lastOpen {
			if win := ws.ensureWorkspaceWindow(id, i == len(lastOpen)-1); win != nil {
				openedAny = true
			}
		}
	}

	if strings.TrimSpace(cliWorkspace) != "" {
		if _, err := ws.OpenWorkspaceByQuery(cliWorkspace); err == nil {
			openedAny = true
		}
	}

	if !openedAny {
		ws.ensureWorkspaceWindow(mainWorkspaceID, true)
	}
}

// OpenWorkspaceByQuery finds a saved workspace by exact ID or case-insensitive name,
// or opens a local folder path as a Folder workspace if the query points to an existing directory.
func (ws *WorkspaceService) OpenWorkspaceByQuery(query string) (*WorkspaceProfile, error) {
	q := strings.TrimSpace(query)
	if q == "" {
		return nil, errors.New("empty workspace query")
	}
	if strings.EqualFold(q, mainWorkspaceID) || strings.EqualFold(q, "all") {
		if err := ws.FocusOrOpenMainWindow(); err != nil {
			return nil, err
		}
		return nil, nil
	}

	ws.mu.RLock()
	if _, ok := ws.workspaces[q]; ok {
		ws.mu.RUnlock()
		return ws.OpenWorkspace(q)
	}
	for _, prof := range ws.workspaces {
		if strings.EqualFold(prof.Name, q) {
			id := prof.ID
			ws.mu.RUnlock()
			return ws.OpenWorkspace(id)
		}
	}
	ws.mu.RUnlock()

	// Fallback: if query is an existing local directory, create/open a Folder workspace for it.
	if info, err := os.Stat(q); err == nil && info.IsDir() {
		return ws.CreateOrOpenWorkspace(CreateWorkspaceRequest{
			Scope: WorkspaceScope{Kind: "folder", Path: q},
		})
	}
	return nil, fmt.Errorf("workspace %q not found", q)
}

// ResolveTargetWorkspace selects the target workspace ID for a resolved OpenTargetRequest
// using strict specificity:
//  1. Folder(host, path) containing req.Path (deepest path wins)
//  2. Session(host, session) matching req.SessionID or sessionLabel
//  3. Host(host) matching req.Host
//  4. All (Main)
// Within the same tier/specificity, an already-open workspace window wins over a dormant one.
func (ws *WorkspaceService) ResolveTargetWorkspace(req OpenTargetRequest, sessionLabel string) (string, bool) {
	ws.mu.RLock()
	defer ws.mu.RUnlock()

	openSet := make(map[string]bool, len(ws.windows))
	for _, rw := range ws.windows {
		if !rw.isDetached {
			openSet[rw.workspaceID] = true
		}
	}

	reqHost := strings.TrimSpace(req.Host)
	reqPath := strings.TrimSpace(req.Path)
	reqSessionID := strings.TrimSpace(req.SessionID)
	reqSessionLabel := strings.TrimSpace(sessionLabel)

	// 1. Folder(host, path) — deepest path wins.
	bestFolderID := ""
	bestFolderLen := -1
	bestFolderOpen := false
	if reqPath != "" {
		for id, prof := range ws.workspaces {
			if prof.Scope.Kind != "folder" || prof.Scope.Host != reqHost {
				continue
			}
			if !pathWithinWorkspaceDir(prof.Scope.Path, reqPath, reqHost) {
				continue
			}
			depthLen := len(normalizeWorkspacePathForKey(prof.Scope.Path, reqHost))
			isOpen := openSet[id]
			if depthLen > bestFolderLen || (depthLen == bestFolderLen && isOpen && !bestFolderOpen) {
				bestFolderID = id
				bestFolderLen = depthLen
				bestFolderOpen = isOpen
			}
		}
	}
	if bestFolderID != "" {
		return bestFolderID, bestFolderOpen
	}

	// 2. Session(host, session) — match SessionID or case-insensitive SessionLabel.
	bestSessionID := ""
	bestSessionOpen := false
	if reqSessionID != "" || reqSessionLabel != "" {
		for id, prof := range ws.workspaces {
			if prof.Scope.Kind != "session" || prof.Scope.Host != reqHost {
				continue
			}
			matched := false
			if reqSessionID != "" && prof.Scope.SessionID != "" && prof.Scope.SessionID == reqSessionID {
				matched = true
			}
			if !matched && reqSessionLabel != "" && prof.Scope.SessionLabel != "" && strings.EqualFold(prof.Scope.SessionLabel, reqSessionLabel) {
				matched = true
			}
			if !matched && reqSessionID != "" && prof.Scope.SessionLabel != "" && strings.EqualFold(prof.Scope.SessionLabel, reqSessionID) {
				matched = true
			}
			if !matched {
				continue
			}
			isOpen := openSet[id]
			if bestSessionID == "" || (isOpen && !bestSessionOpen) {
				bestSessionID = id
				bestSessionOpen = isOpen
			}
		}
	}
	if bestSessionID != "" {
		return bestSessionID, bestSessionOpen
	}

	// 3. Host(host)
	bestHostID := ""
	bestHostOpen := false
	for id, prof := range ws.workspaces {
		if prof.Scope.Kind != "host" || prof.Scope.Host != reqHost {
			continue
		}
		isOpen := openSet[id]
		if bestHostID == "" || (isOpen && !bestHostOpen) {
			bestHostID = id
			bestHostOpen = isOpen
		}
	}
	if bestHostID != "" {
		return bestHostID, bestHostOpen
	}

	// 4. All (Main)
	return mainWorkspaceID, openSet[mainWorkspaceID]
}

// deliverResolvedTarget routes a resolved OpenTargetRequest to the winning workspace window,
// spawning dormant workspaces (or reopening Main) automatically.
func (ws *WorkspaceService) deliverResolvedTarget(req OpenTargetRequest, focus bool) {
	sessionLabel := ""
	if ws.rex != nil && req.SessionID != "" {
		sessionLabel = ws.rex.findSessionLabel(req.Host, req.SessionID)
	}
	targetWorkspaceID, _ := ws.ResolveTargetWorkspace(req, sessionLabel)
	win := ws.ensureWorkspaceWindow(targetWorkspaceID, focus)
	instID := workspaceWindowInstanceID(targetWorkspaceID)

	req.TargetWindowID = instID

	ws.mu.Lock()
	app := ws.app
	rw, exists := ws.windows[instID]
	if !exists {
		ws.mu.Unlock()
		return
	}
	if !rw.frontendReady {
		if !containsSameRequest(rw.pendingTargets, req) {
			rw.pendingTargets = append(rw.pendingTargets, req)
		}
		ws.mu.Unlock()
		return
	}
	ws.mu.Unlock()

	if focus && win != nil {
		focusWebviewWindow(win)
	}
	if app != nil {
		app.Event.Emit("ui:open-target", req)
	}
}

// markWindowReadyAndDrainTargets marks windowInstanceId as ready and returns any queued open targets for it.
func (ws *WorkspaceService) markWindowReadyAndDrainTargets(windowInstanceId string) []OpenTargetRequest {
	instID := strings.TrimSpace(windowInstanceId)
	if instID == "" {
		instID = mainWorkspaceID
	}

	ws.mu.Lock()
	defer ws.mu.Unlock()
	rw, ok := ws.windows[instID]
	if !ok {
		return nil
	}
	rw.frontendReady = true
	queued := rw.pendingTargets
	rw.pendingTargets = []OpenTargetRequest{}
	return queued
}

// Workspace-scoped pinned folders & tree state helpers used by FileService.

func (ws *WorkspaceService) getWorkspacePinnedPaths(workspaceID string) ([]string, bool) {
	ws.mu.RLock()
	defer ws.mu.RUnlock()
	prof, ok := ws.workspaces[workspaceID]
	if !ok {
		return nil, false
	}
	return append([]string{}, prof.PinnedFolders...), true
}

func (ws *WorkspaceService) addWorkspacePinnedPath(workspaceID string, absPath string) bool {
	norm := normalizePathForCompare(absPath)
	ws.mu.Lock()
	prof, ok := ws.workspaces[workspaceID]
	if !ok {
		ws.mu.Unlock()
		return false
	}
	exists := false
	for _, existing := range prof.PinnedFolders {
		if normalizePathForCompare(existing) == norm {
			exists = true
			break
		}
	}
	if !exists {
		prof.PinnedFolders = append(prof.PinnedFolders, absPath)
		ws.workspaces[workspaceID] = prof
	}
	ws.mu.Unlock()

	ws.persistState()
	ws.emitStateChanged()
	return true
}

func (ws *WorkspaceService) removeWorkspacePinnedPath(workspaceID string, dirPath string) bool {
	norm := normalizePathForCompare(dirPath)
	ws.mu.Lock()
	prof, ok := ws.workspaces[workspaceID]
	if !ok {
		ws.mu.Unlock()
		return false
	}
	filtered := make([]string, 0, len(prof.PinnedFolders))
	for _, existing := range prof.PinnedFolders {
		if normalizePathForCompare(existing) != norm {
			filtered = append(filtered, existing)
		}
	}
	prof.PinnedFolders = filtered
	ws.workspaces[workspaceID] = prof
	ws.mu.Unlock()

	ws.persistState()
	ws.emitStateChanged()
	return true
}

func (ws *WorkspaceService) getWorkspaceTreeState(workspaceID string) (ExplorerTreeState, bool) {
	ws.mu.RLock()
	defer ws.mu.RUnlock()
	prof, ok := ws.workspaces[workspaceID]
	if !ok {
		return ExplorerTreeState{
			ExpandedDirs:      []ExpandedDirEntry{},
			CollapsedSessions: []string{},
		}, false
	}
	return cloneExplorerTreeState(prof.TreeState), true
}

func (ws *WorkspaceService) saveWorkspaceTreeState(workspaceID string, state ExplorerTreeState) bool {
	ws.mu.Lock()
	prof, ok := ws.workspaces[workspaceID]
	if !ok {
		ws.mu.Unlock()
		return false
	}
	sanitized := sanitizeExplorerTreeState(state)
	sanitized.HasSavedState = true
	prof.TreeState = sanitized
	ws.workspaces[workspaceID] = prof
	ws.mu.Unlock()

	ws.persistState()
	return true
}

func (ws *WorkspaceService) getWorkspaceSessionState(workspaceID string) (WorkspaceSessionState, bool) {
	ws.mu.RLock()
	defer ws.mu.RUnlock()
	prof, ok := ws.workspaces[workspaceID]
	if !ok || prof.SessionState == nil {
		return emptyWorkspaceSessionState(), false
	}
	return cloneWorkspaceSessionState(*prof.SessionState), true
}

func (ws *WorkspaceService) saveWorkspaceSessionState(workspaceID string, state WorkspaceSessionState) bool {
	ws.mu.Lock()
	prof, ok := ws.workspaces[workspaceID]
	if !ok {
		ws.mu.Unlock()
		return false
	}
	sanitized := sanitizeWorkspaceSessionState(state)
	sanitized.HasSavedState = true
	prof.SessionState = &sanitized
	ws.workspaces[workspaceID] = prof
	ws.mu.Unlock()

	ws.persistState()
	return true
}

func focusWebviewWindow(win *application.WebviewWindow) {
	if win == nil {
		return
	}
	if win.IsMinimised() {
		win.UnMinimise()
	}
	win.Show()
	win.Focus()
}
