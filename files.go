package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/wailsapp/wails/v3/pkg/application"
)

const maxTextPreviewBytes = 5 * 1024 * 1024 // 5 MB text editor cap

type ManualRoot struct {
	RootID string `json:"rootId"`
	Path   string `json:"path"`
	Name   string `json:"name"`
}

type FileEntry struct {
	Name      string `json:"name"`
	Path      string `json:"path"`
	IsDir     bool   `json:"isDir"`
	Size      int64  `json:"size"`
	ModTime   int64  `json:"modTime"`
	Ext       string `json:"ext"`
	IsHidden  bool   `json:"isHidden"`
	IsIgnored bool   `json:"isIgnored"`
}

type FileContent struct {
	Path       string `json:"path"`
	Name       string `json:"name"`
	Ext        string `json:"ext"`
	Size       int64  `json:"size"`
	ModTime    int64  `json:"modTime"`
	Kind       string `json:"kind"` // markdown | html | svg | pdf | image | video | audio | text | binary
	LocalURL   string `json:"localUrl"`
	Content    string `json:"content"`
	Encoding   string `json:"encoding"`
	IsTooLarge bool   `json:"isTooLarge"`
}

type QuickOpenItem struct {
	Name     string `json:"name"`
	Path     string `json:"path"`
	RelPath  string `json:"relPath"`
	RootPath string `json:"rootPath"`
	RootName string `json:"rootName"`
	Ext      string `json:"ext"`
	Score    int    `json:"score"`
}

type TreeContextMenuRequest struct {
	X                 int    `json:"x"`
	Y                 int    `json:"y"`
	Path              string `json:"path"`
	RootPath          string `json:"rootPath"`
	Name              string `json:"name"`
	IsDir             bool   `json:"isDir"`
	HasTargetRexBlock bool   `json:"hasTargetRexBlock"`
}

type ContextMenuActionEvent struct {
	Action   string `json:"action"`
	Path     string `json:"path"`
	RootPath string `json:"rootPath"`
	Name     string `json:"name"`
	IsDir    bool   `json:"isDir"`
}

type TopBarMenuRequest struct {
	MenuID            string `json:"menuId"` // "file" | "edit" | "view"
	X                 int    `json:"x"`
	Y                 int    `json:"y"`
	HasActiveTab      bool   `json:"hasActiveTab"`
	CanSave           bool   `json:"canSave"`
	HasTabs           bool   `json:"hasTabs"`
	CanTogglePreview  bool   `json:"canTogglePreview"`
	HasTargetRexBlock bool   `json:"hasTargetRexBlock"`
	WordWrap          bool   `json:"wordWrap"`
	SidebarOpen       bool   `json:"sidebarOpen"`
	ShowHidden        bool   `json:"showHidden"`
}

type AppCommandEvent struct {
	Command        string `json:"command"`
	TargetWindowID string `json:"targetWindowId,omitempty"`
}

// ExpandedDirEntry records an expanded directory in the Explorer sidebar so
// Loupe can restore and reload open folders across restarts.
type ExpandedDirEntry struct {
	Scope string `json:"scope,omitempty"`
	Host  string `json:"host"`
	Path  string `json:"path"`
}

// ExplorerTreeState holds persisted Explorer sidebar expansion state.
type ExplorerTreeState struct {
	HasSavedState     bool               `json:"hasSavedState"`
	ExpandedDirs      []ExpandedDirEntry `json:"expandedDirs"`
	CollapsedSessions []string           `json:"collapsedSessions"`
}

// PersistedTab records an open tab so Loupe restores tabs across restarts and
// workspace window close/reopen cycles.
type PersistedTab struct {
	Kind        string `json:"kind"`                  // "file" | "web" | "newtab"
	Host        string `json:"host,omitempty"`
	Path        string `json:"path,omitempty"`
	RootPath    string `json:"rootPath,omitempty"`
	Name        string `json:"name,omitempty"`
	WebURL      string `json:"webUrl,omitempty"`
	Hash        string `json:"hash,omitempty"`
	Preview     bool   `json:"preview,omitempty"`
	ViewMode    string `json:"viewMode,omitempty"`    // preview | split | source | diff | rich-diff
	DiffMode    string `json:"diffMode,omitempty"`    // working | staged | branch | compare
	DiffBaseRef string `json:"diffBaseRef,omitempty"`
	ComparePath string `json:"comparePath,omitempty"`
	CompareName string `json:"compareName,omitempty"`
	ScrollX     int    `json:"scrollX,omitempty"`
	ScrollY     int    `json:"scrollY,omitempty"`
}

// PersistedReviewComment stores a queued inline review comment across restarts.
type PersistedReviewComment struct {
	ID            string `json:"id"`
	Host          string `json:"host,omitempty"`
	Path          string `json:"path"`
	RootPath      string `json:"rootPath,omitempty"`
	FileName      string `json:"fileName,omitempty"`
	StartLine     int    `json:"startLine,omitempty"`
	EndLine       int    `json:"endLine,omitempty"`
	Heading       string `json:"heading,omitempty"`
	Page          int    `json:"page,omitempty"`
	DiffSide      string `json:"diffSide,omitempty"`
	DiffBaseLabel string `json:"diffBaseLabel,omitempty"`
	SelectedText  string `json:"selectedText,omitempty"`
	Body          string `json:"body"`
	CreatedAt     int64  `json:"createdAt"`
}

// WorkspaceSessionState holds persisted tabs, view modes, git selections, target
// pane selection, and review comments for a workspace window (or Main).
type WorkspaceSessionState struct {
	HasSavedState    bool                     `json:"hasSavedState"`
	Tabs             []PersistedTab           `json:"tabs"`
	ActiveTabIndex   int                      `json:"activeTabIndex"`
	ExplorerViewMode string                   `json:"explorerViewMode,omitempty"`
	GitModeByRoot    map[string]string        `json:"gitModeByRoot,omitempty"`
	GitBaseRefByRoot map[string]string        `json:"gitBaseRefByRoot,omitempty"`
	TargetBlockMode  string                   `json:"targetBlockMode,omitempty"`
	ManualTargetKey  string                   `json:"manualTargetKey,omitempty"`
	ReviewComments   []PersistedReviewComment `json:"reviewComments,omitempty"`
}

type persistedState struct {
	ManualRoots        []string                    `json:"manualRoots"`
	HasTreeState       bool                        `json:"hasTreeState,omitempty"`
	ExpandedDirs       []ExpandedDirEntry          `json:"expandedDirs,omitempty"`
	CollapsedSessions  []string                    `json:"collapsedSessions,omitempty"`
	MainSessionState   *WorkspaceSessionState      `json:"mainSessionState,omitempty"`
	Workspaces         map[string]WorkspaceProfile `json:"workspaces,omitempty"`
	MainBounds         *WindowBounds               `json:"mainBounds,omitempty"`
	LastOpenWindows    []string                    `json:"lastOpenWindows,omitempty"`
	LastMultiWindowSet []string                    `json:"lastMultiWindowSet,omitempty"`
}

const (
	maxPersistedExpandedDirs      = 300
	maxPersistedCollapsedSessions = 100
	maxPersistedTabs              = 64
	maxPersistedGitRootPrefs      = 100
	maxPersistedReviewComments    = 200
)

type FileService struct {
	app         *application.App
	registry    *RootRegistry
	watcher     *WatcherService
	rex         *RexService
	remoteCache *RemoteCache
	settings    *SettingsService
	workspaces  *WorkspaceService
	demo        *DemoBackend

	mu                sync.RWMutex
	readOnly          bool
	stateLoaded       bool
	statePathOverride string
	manualRoots       []ManualRoot
	treeState         ExplorerTreeState
	sessionState      WorkspaceSessionState
	quickOpen         quickOpenCache
}

func NewFileService(registry *RootRegistry, watcher *WatcherService, rex *RexService, remoteCache *RemoteCache, settings *SettingsService) *FileService {
	return &FileService{
		registry:    registry,
		watcher:     watcher,
		rex:         rex,
		remoteCache: remoteCache,
		settings:    settings,
		manualRoots: []ManualRoot{},
		treeState: ExplorerTreeState{
			ExpandedDirs:      []ExpandedDirEntry{},
			CollapsedSessions: []string{},
		},
		sessionState: emptyWorkspaceSessionState(),
	}
}

func (fsSvc *FileService) excludedFiles() []string {
	if fsSvc.settings == nil {
		return defaultExcludedFiles()
	}
	return fsSvc.settings.GetSettings().ExcludedFiles
}

func (fsSvc *FileService) hideDotfilesSetting() bool {
	if fsSvc.settings == nil {
		return false
	}
	return fsSvc.settings.GetSettings().HideDotfiles
}

func (fsSvc *FileService) setApp(app *application.App) {
	fsSvc.app = app
}

func (fsSvc *FileService) setDemo(demo *DemoBackend) {
	fsSvc.demo = demo
}

func (fsSvc *FileService) setWorkspaceService(ws *WorkspaceService) {
	fsSvc.mu.Lock()
	fsSvc.workspaces = ws
	fsSvc.mu.Unlock()
}

func (fsSvc *FileService) setReadOnly(readOnly bool) {
	fsSvc.mu.Lock()
	fsSvc.readOnly = readOnly
	fsSvc.mu.Unlock()
}

func (fsSvc *FileService) ensureStateLoaded() {
	if fsSvc.demo != nil {
		return
	}
	fsSvc.mu.RLock()
	already := fsSvc.stateLoaded
	fsSvc.mu.RUnlock()
	if already {
		return
	}
	fsSvc.loadPersistedState()
}

func (fsSvc *FileService) ServiceStartup(_ context.Context, _ application.ServiceOptions) error {
	if fsSvc.demo != nil {
		return nil
	}
	fsSvc.ensureStateLoaded()
	return nil
}

func (fsSvc *FileService) GetExplorerTreeState() ExplorerTreeState {
	return fsSvc.GetExplorerTreeStateForWorkspace(mainWorkspaceID)
}

func (fsSvc *FileService) GetExplorerTreeStateForWorkspace(workspaceId string) ExplorerTreeState {
	if fsSvc.demo != nil {
		return ExplorerTreeState{
			HasSavedState:     false,
			ExpandedDirs:      []ExpandedDirEntry{},
			CollapsedSessions: []string{},
		}
	}
	wsID := strings.TrimSpace(workspaceId)
	if wsID != "" && wsID != mainWorkspaceID {
		fsSvc.mu.RLock()
		ws := fsSvc.workspaces
		fsSvc.mu.RUnlock()
		if ws != nil {
			if st, ok := ws.getWorkspaceTreeState(wsID); ok {
				return st
			}
		}
		return ExplorerTreeState{
			HasSavedState:     false,
			ExpandedDirs:      []ExpandedDirEntry{},
			CollapsedSessions: []string{},
		}
	}
	fsSvc.mu.RLock()
	defer fsSvc.mu.RUnlock()
	return cloneExplorerTreeState(fsSvc.treeState)
}

func (fsSvc *FileService) SaveExplorerTreeState(state ExplorerTreeState) error {
	return fsSvc.SaveExplorerTreeStateForWorkspace(mainWorkspaceID, state)
}

func (fsSvc *FileService) SaveExplorerTreeStateForWorkspace(workspaceId string, state ExplorerTreeState) error {
	if fsSvc.demo != nil {
		return nil
	}
	wsID := strings.TrimSpace(workspaceId)
	if wsID != "" && wsID != mainWorkspaceID {
		fsSvc.mu.RLock()
		readOnly := fsSvc.readOnly
		ws := fsSvc.workspaces
		fsSvc.mu.RUnlock()
		if readOnly || ws == nil {
			return nil
		}
		ws.saveWorkspaceTreeState(wsID, state)
		return nil
	}

	sanitized := sanitizeExplorerTreeState(state)
	sanitized.HasSavedState = true

	fsSvc.mu.Lock()
	readOnly := fsSvc.readOnly
	fsSvc.treeState = sanitized
	fsSvc.mu.Unlock()

	if readOnly {
		return nil
	}
	return fsSvc.savePersistedState()
}

func (fsSvc *FileService) GetWorkspaceSessionState(workspaceId string) WorkspaceSessionState {
	if fsSvc.demo != nil {
		return emptyWorkspaceSessionState()
	}
	fsSvc.ensureStateLoaded()
	wsID := strings.TrimSpace(workspaceId)
	if wsID != "" && wsID != mainWorkspaceID {
		fsSvc.mu.RLock()
		ws := fsSvc.workspaces
		fsSvc.mu.RUnlock()
		if ws != nil {
			if st, ok := ws.getWorkspaceSessionState(wsID); ok {
				return st
			}
		}
		return emptyWorkspaceSessionState()
	}
	fsSvc.mu.RLock()
	defer fsSvc.mu.RUnlock()
	return cloneWorkspaceSessionState(fsSvc.sessionState)
}

func (fsSvc *FileService) SaveWorkspaceSessionState(workspaceId string, state WorkspaceSessionState) error {
	if fsSvc.demo != nil {
		return nil
	}
	fsSvc.ensureStateLoaded()
	wsID := strings.TrimSpace(workspaceId)
	if wsID != "" && wsID != mainWorkspaceID {
		fsSvc.mu.RLock()
		readOnly := fsSvc.readOnly
		ws := fsSvc.workspaces
		fsSvc.mu.RUnlock()
		if readOnly || ws == nil {
			return nil
		}
		ws.saveWorkspaceSessionState(wsID, state)
		return nil
	}

	sanitized := sanitizeWorkspaceSessionState(state)
	sanitized.HasSavedState = true

	fsSvc.mu.Lock()
	readOnly := fsSvc.readOnly
	fsSvc.sessionState = sanitized
	fsSvc.mu.Unlock()

	if readOnly {
		return nil
	}
	return fsSvc.savePersistedState()
}

func (fsSvc *FileService) GetManualRoots() []ManualRoot {
	return fsSvc.GetManualRootsForWorkspace(mainWorkspaceID)
}

func (fsSvc *FileService) GetManualRootsForWorkspace(workspaceId string) []ManualRoot {
	wsID := strings.TrimSpace(workspaceId)
	if wsID != "" && wsID != mainWorkspaceID {
		fsSvc.mu.RLock()
		ws := fsSvc.workspaces
		fsSvc.mu.RUnlock()
		if ws == nil {
			return []ManualRoot{}
		}
		paths, ok := ws.getWorkspacePinnedPaths(wsID)
		if !ok || len(paths) == 0 {
			return []ManualRoot{}
		}
		out := make([]ManualRoot, 0, len(paths))
		for _, p := range paths {
			root, err := fsSvc.registerLocalDirWithoutPersist(p)
			if err != nil {
				continue
			}
			out = append(out, root)
		}
		return out
	}

	fsSvc.mu.RLock()
	defer fsSvc.mu.RUnlock()
	out := make([]ManualRoot, len(fsSvc.manualRoots))
	copy(out, fsSvc.manualRoots)
	return out
}

func isDialogCancelledError(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(strings.TrimSpace(err.Error()))
	return strings.Contains(msg, "cancelled by user") ||
		strings.Contains(msg, "canceled by user") ||
		msg == "cancelled" ||
		msg == "canceled"
}

func (fsSvc *FileService) PickFolderPath(title string) (string, error) {
	if fsSvc.app == nil {
		return "", errors.New("application not initialized")
	}
	if strings.TrimSpace(title) == "" {
		title = "Open Folder in Loupe"
	}

	dlg := fsSvc.app.Dialog.OpenFile().
		SetTitle(title).
		CanChooseDirectories(true).
		CanChooseFiles(false)

	if win := fsSvc.app.Window.Current(); win != nil {
		dlg.AttachToWindow(win)
	}

	selected, err := dlg.PromptForSingleSelection()
	if err != nil {
		if isDialogCancelledError(err) {
			return "", nil
		}
		return "", err
	}
	return strings.TrimSpace(selected), nil
}

func (fsSvc *FileService) PickAndAddFolder() (*ManualRoot, error) {
	return fsSvc.PickAndAddFolderForWorkspace(mainWorkspaceID)
}

func (fsSvc *FileService) PickAndAddFolderForWorkspace(workspaceId string) (*ManualRoot, error) {
	selected, err := fsSvc.PickFolderPath("Open Folder in Loupe")
	if err != nil {
		return nil, err
	}
	if selected == "" {
		return nil, nil
	}
	return fsSvc.AddManualRootForWorkspace(workspaceId, selected)
}

func (fsSvc *FileService) registerLocalDirWithoutPersist(dirPath string) (ManualRoot, error) {
	absPath, err := filepath.Abs(filepath.Clean(dirPath))
	if err != nil {
		return ManualRoot{}, err
	}
	info, err := os.Stat(absPath)
	if err != nil {
		return ManualRoot{}, err
	}
	if !info.IsDir() {
		return ManualRoot{}, errors.New("selected path is not a directory")
	}

	rootID := fsSvc.registry.RegisterRoot(absPath)
	if fsSvc.watcher != nil {
		fsSvc.watcher.WatchDir(absPath)
	}

	name := filepath.Base(absPath)
	if name == "" || name == "." || name == string(filepath.Separator) {
		name = absPath
	}
	return ManualRoot{
		RootID: rootID,
		Path:   absPath,
		Name:   name,
	}, nil
}

func (fsSvc *FileService) AddManualRoot(dirPath string) (*ManualRoot, error) {
	return fsSvc.AddManualRootForWorkspace(mainWorkspaceID, dirPath)
}

func (fsSvc *FileService) AddManualRootForWorkspace(workspaceId string, dirPath string) (*ManualRoot, error) {
	root, err := fsSvc.registerLocalDirWithoutPersist(dirPath)
	if err != nil {
		return nil, err
	}

	wsID := strings.TrimSpace(workspaceId)
	if wsID != "" && wsID != mainWorkspaceID {
		fsSvc.mu.RLock()
		ws := fsSvc.workspaces
		fsSvc.mu.RUnlock()
		if ws == nil {
			return nil, errors.New("workspace service not initialized")
		}
		if !ws.addWorkspacePinnedPath(wsID, root.Path) {
			return nil, fmt.Errorf("workspace %q not found", wsID)
		}
		return &root, nil
	}

	norm := normalizePathForCompare(root.Path)
	fsSvc.mu.Lock()
	exists := false
	for _, r := range fsSvc.manualRoots {
		if normalizePathForCompare(r.Path) == norm {
			exists = true
			root = r
			break
		}
	}
	if !exists {
		fsSvc.manualRoots = append(fsSvc.manualRoots, root)
	}
	fsSvc.mu.Unlock()

	fsSvc.savePersistedManualRoots()
	return &root, nil
}

func (fsSvc *FileService) RemoveManualRoot(dirPath string) error {
	return fsSvc.RemoveManualRootForWorkspace(mainWorkspaceID, dirPath)
}

func (fsSvc *FileService) RemoveManualRootForWorkspace(workspaceId string, dirPath string) error {
	wsID := strings.TrimSpace(workspaceId)
	if wsID != "" && wsID != mainWorkspaceID {
		fsSvc.mu.RLock()
		ws := fsSvc.workspaces
		fsSvc.mu.RUnlock()
		if ws != nil {
			ws.removeWorkspacePinnedPath(wsID, dirPath)
		}
		return nil
	}

	norm := normalizePathForCompare(dirPath)
	fsSvc.mu.Lock()
	filtered := make([]ManualRoot, 0, len(fsSvc.manualRoots))
	for _, r := range fsSvc.manualRoots {
		if normalizePathForCompare(r.Path) != norm {
			filtered = append(filtered, r)
		}
	}
	fsSvc.manualRoots = filtered
	fsSvc.mu.Unlock()

	fsSvc.savePersistedManualRoots()
	return nil
}

func (fsSvc *FileService) ListDir(dirPath string, showIgnored bool) ([]FileEntry, error) {
	absDir, err := filepath.Abs(filepath.Clean(dirPath))
	if err != nil {
		return nil, err
	}

	entries, err := os.ReadDir(absDir)
	if err != nil {
		return nil, err
	}

	if fsSvc.watcher != nil {
		fsSvc.watcher.WatchDir(absDir)
	}

	excluded := fsSvc.excludedFiles()
	hideDotfiles := fsSvc.hideDotfilesSetting()
	candidates := make([]os.DirEntry, 0, len(entries))
	candidateNames := make([]string, 0, len(entries))
	for _, entry := range entries {
		name := entry.Name()
		if isExcludedFileName(name, excluded) {
			continue
		}
		if shouldHideDotfile(name, hideDotfiles) {
			continue
		}
		candidates = append(candidates, entry)
		candidateNames = append(candidateNames, name)
	}

	ignoredSet := gitCheckIgnored(absDir, candidateNames)

	result := make([]FileEntry, 0, len(candidates))
	for _, entry := range candidates {
		name := entry.Name()
		isIgnored := ignoredSet[name]
		if !showIgnored && isIgnored {
			continue
		}

		fullPath := filepath.Join(absDir, name)
		isDir := entry.IsDir()
		var size int64
		var modTime int64

		if info, infoErr := entry.Info(); infoErr == nil {
			size = info.Size()
			modTime = info.ModTime().UnixMilli()
			// Follow symlinks to directories accurately.
			if info.Mode()&os.ModeSymlink != 0 {
				if targetInfo, statErr := os.Stat(fullPath); statErr == nil {
					isDir = targetInfo.IsDir()
					size = targetInfo.Size()
					modTime = targetInfo.ModTime().UnixMilli()
				}
			}
		}

		ext := ""
		if !isDir {
			ext = strings.ToLower(filepath.Ext(name))
		}

		result = append(result, FileEntry{
			Name:      name,
			Path:      fullPath,
			IsDir:     isDir,
			Size:      size,
			ModTime:   modTime,
			Ext:       ext,
			IsHidden:  strings.HasPrefix(name, "."),
			IsIgnored: isIgnored,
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

func (fsSvc *FileService) ReadFile(filePath string) (*FileContent, error) {
	absPath, err := filepath.Abs(filepath.Clean(filePath))
	if err != nil {
		return nil, err
	}

	info, err := os.Stat(absPath)
	if err != nil {
		return nil, err
	}
	if info.IsDir() {
		return nil, errors.New("cannot open directory as file")
	}

	if fsSvc.watcher != nil {
		fsSvc.watcher.WatchFile(absPath)
	}

	localURL, ok := fsSvc.registry.ResolveLocalURL(absPath)
	if !ok {
		// Ensure the parent directory is registered if opened directly via relative link/dialog.
		fsSvc.registry.RegisterRoot(filepath.Dir(absPath))
		localURL, _ = fsSvc.registry.ResolveLocalURL(absPath)
	}

	name := filepath.Base(absPath)
	ext := strings.ToLower(filepath.Ext(name))
	kind := classifyFileKind(ext)

	fc := &FileContent{
		Path:     absPath,
		Name:     name,
		Ext:      ext,
		Size:     info.Size(),
		ModTime:  info.ModTime().UnixMilli(),
		Kind:     kind,
		LocalURL: localURL,
		Encoding: "UTF-8",
	}

	// Media and PDF files are streamed via asset middleware rather than reading full text into memory.
	if kind == "pdf" || kind == "image" || kind == "video" || kind == "audio" {
		fc.Encoding = "Binary"
		return fc, nil
	}

	if info.Size() > maxTextPreviewBytes {
		fc.IsTooLarge = true
		if kind == "text" {
			// Check first 8KB to determine if it's binary even when large.
			if isBinaryFile(absPath) {
				fc.Kind = "binary"
				fc.Encoding = "Binary"
			}
		}
		return fc, nil
	}

	data, err := os.ReadFile(absPath)
	if err != nil {
		return nil, err
	}

	if kind == "text" && isBinaryData(data) {
		fc.Kind = "binary"
		fc.Encoding = "Binary"
		return fc, nil
	}

	fc.Content = string(data)
	return fc, nil
}

func (fsSvc *FileService) UnwatchFile(filePath string) {
	if fsSvc.watcher != nil {
		fsSvc.watcher.UnwatchFile(filePath)
	}
}

func (fsSvc *FileService) WriteFile(filePath string, content string) error {
	absPath, err := filepath.Abs(filepath.Clean(filePath))
	if err != nil {
		return err
	}

	perm := os.FileMode(0644)
	if info, statErr := os.Stat(absPath); statErr == nil {
		perm = info.Mode().Perm()
	}

	return os.WriteFile(absPath, []byte(content), perm)
}

func (fsSvc *FileService) ListDirRemote(host string, sessionID string, blockID string, dirPath string, showIgnored bool) ([]FileEntry, error) {
	if fsSvc.rex == nil {
		return nil, errors.New("rex service not available")
	}
	if !fsSvc.rex.IsRemoteHostAllowed(host) {
		return nil, fmt.Errorf("remote host %q is disabled or unknown", host)
	}
	if fsSvc.demo != nil {
		return fsSvc.demo.ListRemoteDir(host, dirPath, fsSvc.excludedFiles(), fsSvc.hideDotfilesSetting())
	}
	if strings.TrimSpace(sessionID) == "" || strings.TrimSpace(blockID) == "" {
		return nil, errors.New("missing remote session or block ID")
	}

	rexBin := fsSvc.rex.GetRexBinary()
	if rexBin == "" {
		return nil, errors.New("rex CLI not found")
	}

	cleanedDir := cleanRemotePath(dirPath)
	payloadBytes, err := json.Marshal(map[string]any{
		"path":  cleanedDir,
		"files": true,
	})
	if err != nil {
		return nil, err
	}

	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()

	args := rexArgs(host, "block", "call", "-s", sessionID, "-b", blockID, "list_dir", string(payloadBytes))
	out, stderrMsg, err := runRexCmdWithStderr(ctx, rexBin, args...)
	if err != nil {
		if stderrMsg != "" {
			return nil, fmt.Errorf("remote list_dir failed: %s", stderrMsg)
		}
		return nil, fmt.Errorf("remote list_dir failed: %w", err)
	}

	return parseRemoteListDir(out, cleanedDir, showIgnored, fsSvc.excludedFiles(), fsSvc.hideDotfilesSetting())
}

func (fsSvc *FileService) ReadFileRemote(host string, remotePath string) (*FileContent, error) {
	if fsSvc.rex == nil || (fsSvc.remoteCache == nil && fsSvc.demo == nil) {
		return nil, errors.New("remote file support not initialized")
	}
	if !fsSvc.rex.IsRemoteHostAllowed(host) {
		return nil, fmt.Errorf("remote host %q is disabled or unknown", host)
	}

	cleaned := cleanRemotePath(remotePath)
	if cleaned == "" {
		return nil, errors.New("empty remote path")
	}

	var cachedPath string
	if fsSvc.demo != nil {
		localPath, ok := fsSvc.demo.ResolveRemoteLocalPath(host, cleaned)
		if !ok {
			return nil, fmt.Errorf("remote file not found: %s", cleaned)
		}
		cachedPath = localPath
	} else {
		rexBin := fsSvc.rex.GetRexBinary()
		if rexBin == "" {
			return nil, errors.New("rex CLI not found")
		}

		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		defer cancel()

		var err error
		cachedPath, err = fsSvc.remoteCache.EnsureFetched(ctx, rexBin, host, cleaned, true, "")
		if err != nil {
			return nil, err
		}
	}

	info, err := os.Stat(cachedPath)
	if err != nil {
		return nil, err
	}
	if info.IsDir() {
		return nil, errors.New("cannot open directory as file")
	}

	name := remoteBaseName(cleaned)
	ext := strings.ToLower(path.Ext(name))
	kind := classifyFileKind(ext)
	remoteURL := buildRemoteAssetURL(host, cleaned)

	fc := &FileContent{
		Path:     cleaned,
		Name:     name,
		Ext:      ext,
		Size:     info.Size(),
		ModTime:  info.ModTime().UnixMilli(),
		Kind:     kind,
		LocalURL: remoteURL,
		Encoding: "UTF-8",
	}

	if kind == "pdf" || kind == "image" || kind == "video" || kind == "audio" {
		fc.Encoding = "Binary"
		return fc, nil
	}

	if info.Size() > maxTextPreviewBytes {
		fc.IsTooLarge = true
		if kind == "text" && isBinaryFile(cachedPath) {
			fc.Kind = "binary"
			fc.Encoding = "Binary"
		}
		return fc, nil
	}

	data, err := os.ReadFile(cachedPath)
	if err != nil {
		return nil, err
	}

	if kind == "text" && isBinaryData(data) {
		fc.Kind = "binary"
		fc.Encoding = "Binary"
		return fc, nil
	}

	fc.Content = string(data)
	return fc, nil
}

func (fsSvc *FileService) WriteFileRemote(host string, remotePath string, content string) error {
	if fsSvc.rex == nil || (fsSvc.remoteCache == nil && fsSvc.demo == nil) {
		return errors.New("remote file support not initialized")
	}
	if !fsSvc.rex.IsRemoteHostAllowed(host) {
		return fmt.Errorf("remote host %q is disabled or unknown", host)
	}

	cleaned := cleanRemotePath(remotePath)
	if cleaned == "" {
		return errors.New("empty remote path")
	}

	if fsSvc.demo != nil {
		localPath, ok := fsSvc.demo.ResolveRemoteLocalPath(host, cleaned)
		if !ok {
			return fmt.Errorf("remote path not writable: %s", cleaned)
		}
		return os.WriteFile(localPath, []byte(content), 0644)
	}

	rexBin := fsSvc.rex.GetRexBinary()
	if rexBin == "" {
		return errors.New("rex CLI not found")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	return fsSvc.remoteCache.Upload(ctx, rexBin, host, cleaned, []byte(content))
}

func (fsSvc *FileService) DownloadRemoteFile(host string, remotePath string) (string, error) {
	if fsSvc.app == nil {
		return "", errors.New("application not initialized")
	}
	if fsSvc.rex == nil || (fsSvc.remoteCache == nil && fsSvc.demo == nil) {
		return "", errors.New("remote file support not initialized")
	}
	if !fsSvc.rex.IsRemoteHostAllowed(host) {
		return "", fmt.Errorf("remote host %q is disabled or unknown", host)
	}

	cleaned := cleanRemotePath(remotePath)
	if cleaned == "" {
		return "", errors.New("empty remote path")
	}

	dlg := fsSvc.app.Dialog.SaveFile().
		SetMessage(fmt.Sprintf("Save remote file from %s", host)).
		SetFilename(remoteBaseName(cleaned))

	if win := fsSvc.app.Window.Current(); win != nil {
		dlg.AttachToWindow(win)
	}

	destPath, err := dlg.PromptForSingleSelection()
	if err != nil {
		if isDialogCancelledError(err) {
			return "", nil
		}
		return "", err
	}
	if strings.TrimSpace(destPath) == "" {
		return "", nil
	}

	if fsSvc.demo != nil {
		localSrc, ok := fsSvc.demo.ResolveRemoteLocalPath(host, cleaned)
		if !ok {
			return "", fmt.Errorf("remote file not found: %s", cleaned)
		}
		data, readErr := os.ReadFile(localSrc)
		if readErr != nil {
			return "", readErr
		}
		if writeErr := os.WriteFile(destPath, data, 0644); writeErr != nil {
			return "", writeErr
		}
		return destPath, nil
	}

	rexBin := fsSvc.rex.GetRexBinary()
	if rexBin == "" {
		return "", errors.New("rex CLI not found")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	if err := fsSvc.remoteCache.DownloadTo(ctx, rexBin, host, cleaned, destPath); err != nil {
		return "", err
	}
	return destPath, nil
}

func (fsSvc *FileService) ResolveRemoteRelativePath(baseRemotePath string, href string) string {
	return resolveRemoteRelativePath(baseRemotePath, href)
}

func (fsSvc *FileService) CreateFile(parentDir string, name string) (*FileEntry, error) {
	cleanName, err := validateSingleName(name)
	if err != nil {
		return nil, err
	}
	absParent, err := filepath.Abs(filepath.Clean(parentDir))
	if err != nil {
		return nil, err
	}
	fullPath := filepath.Join(absParent, cleanName)
	if _, statErr := os.Stat(fullPath); statErr == nil {
		return nil, fmt.Errorf("file already exists: %s", cleanName)
	}

	f, err := os.OpenFile(fullPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0644)
	if err != nil {
		return nil, err
	}
	_ = f.Close()
	fsSvc.quickOpen.invalidateAll()

	info, _ := os.Stat(fullPath)
	var modTime int64
	if info != nil {
		modTime = info.ModTime().UnixMilli()
	}

	return &FileEntry{
		Name:      cleanName,
		Path:      fullPath,
		IsDir:     false,
		Size:      0,
		ModTime:   modTime,
		Ext:       strings.ToLower(filepath.Ext(cleanName)),
		IsHidden:  strings.HasPrefix(cleanName, "."),
		IsIgnored: false,
	}, nil
}

func (fsSvc *FileService) CreateFolder(parentDir string, name string) (*FileEntry, error) {
	cleanName, err := validateSingleName(name)
	if err != nil {
		return nil, err
	}
	absParent, err := filepath.Abs(filepath.Clean(parentDir))
	if err != nil {
		return nil, err
	}
	fullPath := filepath.Join(absParent, cleanName)
	if _, statErr := os.Stat(fullPath); statErr == nil {
		return nil, fmt.Errorf("folder already exists: %s", cleanName)
	}
	if err := os.Mkdir(fullPath, 0755); err != nil {
		return nil, err
	}
	fsSvc.quickOpen.invalidateAll()

	info, _ := os.Stat(fullPath)
	var modTime int64
	if info != nil {
		modTime = info.ModTime().UnixMilli()
	}

	return &FileEntry{
		Name:      cleanName,
		Path:      fullPath,
		IsDir:     true,
		Size:      0,
		ModTime:   modTime,
		Ext:       "",
		IsHidden:  strings.HasPrefix(cleanName, "."),
		IsIgnored: false,
	}, nil
}

func (fsSvc *FileService) RenamePath(oldPath string, newName string) (string, error) {
	cleanName, err := validateSingleName(newName)
	if err != nil {
		return "", err
	}
	absOld, err := filepath.Abs(filepath.Clean(oldPath))
	if err != nil {
		return "", err
	}
	newPath := filepath.Join(filepath.Dir(absOld), cleanName)
	if normalizePathForCompare(absOld) == normalizePathForCompare(newPath) && filepath.Base(absOld) == cleanName {
		return newPath, nil
	}
	if err := os.Rename(absOld, newPath); err != nil {
		return "", err
	}
	fsSvc.quickOpen.invalidateAll()
	return newPath, nil
}

func (fsSvc *FileService) DeletePath(targetPath string) error {
	absTarget, err := filepath.Abs(filepath.Clean(targetPath))
	if err != nil {
		return err
	}
	// Safety check: refuse deleting filesystem roots.
	if absTarget == filepath.Dir(absTarget) {
		return errors.New("refusing to delete filesystem root")
	}
	if err := os.RemoveAll(absTarget); err != nil {
		return err
	}
	fsSvc.quickOpen.invalidateAll()
	return nil
}

func (fsSvc *FileService) RevealInFileManager(targetPath string) error {
	return revealInFileManager(targetPath)
}

func (fsSvc *FileService) OpenWithDefaultApp(targetPath string) error {
	return openWithDefaultApp(targetPath)
}

// ResolveLocalURLToFileURI converts an internal `/__local__/<rootId>/<rel>` URL into a clean
// user-facing `file:///...` URI or `/__remote__/<host>/<path>` into `rex://<host>/<path>`
// (preserving query/hash fragments). Other URLs are returned as-is.
func (fsSvc *FileService) ResolveLocalURLToFileURI(rawURL string) string {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return ""
	}

	// Check for remote asset URL `/__remote__/<host>/...`.
	if idx := strings.Index(trimmed, remoteAssetPrefix); idx >= 0 {
		pathPart := trimmed[idx:]
		suffix := ""
		if sIdx := strings.IndexAny(pathPart, "?#"); sIdx >= 0 {
			suffix = pathPart[sIdx:]
			pathPart = pathPart[:sIdx]
		}
		if strings.HasPrefix(suffix, "?v=") {
			if hashIdx := strings.IndexByte(suffix, '#'); hashIdx >= 0 {
				suffix = suffix[hashIdx:]
			} else {
				suffix = ""
			}
		}

		rest := strings.TrimPrefix(pathPart, remoteAssetPrefix)
		slashIdx := strings.IndexByte(rest, '/')
		if slashIdx <= 0 {
			return trimmed
		}
		hostEnc := rest[:slashIdx]
		relEnc := rest[slashIdx+1:]
		host := hostEnc
		if decHost, err := url.PathUnescape(hostEnc); err == nil {
			host = decHost
		}
		segs := strings.Split(relEnc, "/")
		for i, s := range segs {
			if dec, err := url.PathUnescape(s); err == nil {
				segs[i] = dec
			}
		}
		joined := strings.Join(segs, "/")
		return "rex://" + host + "/" + strings.TrimPrefix(joined, "/") + suffix
	}

	// Strip origin prefix if caller passed full http://wails.localhost/__local__/...
	pathPart := trimmed
	if idx := strings.Index(trimmed, localAssetPrefix); idx >= 0 {
		pathPart = trimmed[idx:]
	}
	if !strings.HasPrefix(pathPart, localAssetPrefix) {
		return trimmed
	}

	suffix := ""
	if idx := strings.IndexAny(pathPart, "?#"); idx >= 0 {
		suffix = pathPart[idx:]
		pathPart = pathPart[:idx]
	}
	// Strip internal cache-busting query param `?v=...` from displayed URL.
	if strings.HasPrefix(suffix, "?v=") {
		if hashIdx := strings.IndexByte(suffix, '#'); hashIdx >= 0 {
			suffix = suffix[hashIdx:]
		} else {
			suffix = ""
		}
	}

	rest := strings.TrimPrefix(pathPart, localAssetPrefix)
	slashIdx := strings.IndexByte(rest, '/')
	if slashIdx <= 0 {
		return trimmed
	}
	rootID := rest[:slashIdx]
	relEnc := rest[slashIdx+1:]

	rootPath, ok := fsSvc.registry.GetRootPath(rootID)
	if !ok {
		return trimmed
	}

	// Decode percent-encoded segments cleanly.
	segs := strings.Split(relEnc, "/")
	for i, s := range segs {
		if dec, err := url.PathUnescape(s); err == nil {
			segs[i] = dec
		}
	}
	fullPath := filepath.Clean(filepath.Join(rootPath, filepath.FromSlash(strings.Join(segs, "/"))))
	if fsSvc.demo != nil {
		if sanitized, ok := fsSvc.demo.SanitizeLocalFileURI(fullPath); ok {
			return sanitized + suffix
		}
	}
	return pathToFileURI(fullPath) + suffix
}

// ResolveNavigationTarget turns a user-entered address bar value (file:///..., rex://<host>/...,
// OS path, or http(s)://...) into a loadable URL for the preview iframe.
func (fsSvc *FileService) ResolveNavigationTarget(input string) (string, error) {
	trimmed := strings.TrimSpace(input)
	if trimmed == "" {
		return "", errors.New("empty address")
	}
	lower := strings.ToLower(trimmed)
	if strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") {
		return trimmed, nil
	}
	if strings.HasPrefix(trimmed, localAssetPrefix) || strings.HasPrefix(trimmed, remoteAssetPrefix) {
		return trimmed, nil
	}

	// Preserve any #hash fragment on local/remote URIs.
	hash := ""
	clean := trimmed
	if idx := strings.IndexByte(clean, '#'); idx >= 0 {
		hash = clean[idx:]
		clean = clean[:idx]
	}

	if strings.HasPrefix(strings.ToLower(clean), "rex://") {
		rest := clean[len("rex://"):]
		slashIdx := strings.IndexByte(rest, '/')
		if slashIdx <= 0 || slashIdx == len(rest)-1 {
			return "", errors.New("invalid rex:// URL")
		}
		host := rest[:slashIdx]
		rawRel := rest[slashIdx+1:]
		if fsSvc.rex != nil && !fsSvc.rex.IsRemoteHostAllowed(host) {
			return "", fmt.Errorf("remote host %q is disabled or unknown", host)
		}
		remotePath := reconstructRemotePathFromURLRel(rawRel)
		if remotePath == "" {
			return "", errors.New("invalid remote path")
		}
		return buildRemoteAssetURL(host, remotePath) + hash, nil
	}

	var localPath string
	if fsSvc.demo != nil {
		if mapped, ok := fsSvc.demo.ResolveSanitizedFileURI(clean); ok {
			localPath = mapped
		}
	}
	if localPath == "" {
		localPath = parseRexPWD(clean)
	}
	absPath, err := filepath.Abs(filepath.Clean(localPath))
	if err != nil {
		return "", err
	}
	if _, err := os.Stat(absPath); err != nil {
		return "", fmt.Errorf("file not found: %s", absPath)
	}

	localURL, ok := fsSvc.registry.ResolveLocalURL(absPath)
	if !ok {
		fsSvc.registry.RegisterRoot(filepath.Dir(absPath))
		localURL, ok = fsSvc.registry.ResolveLocalURL(absPath)
		if !ok {
			return "", errors.New("unable to resolve local file")
		}
	}
	return localURL + hash, nil
}

// ResolveAssetURLToTarget resolves an internal preview URL (`/__local__/<rootId>/...`,
// `/__remote__/<host>/...`), `file://...` URI, or `rex://<host>/...` URI into an
// OpenTargetRequest suitable for opening in a new Loupe tab.
func (fsSvc *FileService) ResolveAssetURLToTarget(rawURL string) (*OpenTargetRequest, error) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return nil, errors.New("empty URL")
	}

	// Remote asset URL `/__remote__/<host>/<rel>` (with optional origin prefix, query, or hash).
	if idx := strings.Index(trimmed, remoteAssetPrefix); idx >= 0 {
		pathPart := trimmed[idx:]
		if sIdx := strings.IndexAny(pathPart, "?#"); sIdx >= 0 {
			pathPart = pathPart[:sIdx]
		}
		rest := strings.TrimPrefix(pathPart, remoteAssetPrefix)
		slashIdx := strings.IndexByte(rest, '/')
		if slashIdx <= 0 || slashIdx == len(rest)-1 {
			return nil, errors.New("invalid remote asset URL")
		}
		hostEnc := rest[:slashIdx]
		relEnc := rest[slashIdx+1:]
		host := hostEnc
		if decHost, err := url.PathUnescape(hostEnc); err == nil {
			host = decHost
		}
		if fsSvc.rex != nil && !fsSvc.rex.IsRemoteHostAllowed(host) {
			return nil, fmt.Errorf("remote host %q is disabled or unknown", host)
		}
		segs := strings.Split(relEnc, "/")
		for i, s := range segs {
			if dec, err := url.PathUnescape(s); err == nil {
				segs[i] = dec
			}
		}
		remotePath := reconstructRemotePathFromURLRel(strings.Join(segs, "/"))
		if remotePath == "" {
			return nil, errors.New("invalid remote asset path")
		}
		return &OpenTargetRequest{
			Host: host,
			Path: remotePath,
		}, nil
	}

	// Local asset URL `/__local__/<rootId>/<rel>` (with optional origin prefix, query, or hash).
	if idx := strings.Index(trimmed, localAssetPrefix); idx >= 0 {
		pathPart := trimmed[idx:]
		if sIdx := strings.IndexAny(pathPart, "?#"); sIdx >= 0 {
			pathPart = pathPart[:sIdx]
		}
		rest := strings.TrimPrefix(pathPart, localAssetPrefix)
		slashIdx := strings.IndexByte(rest, '/')
		if slashIdx <= 0 || slashIdx == len(rest)-1 {
			return nil, errors.New("invalid local asset URL")
		}
		rootID := rest[:slashIdx]
		relEnc := rest[slashIdx+1:]
		rootPath, ok := fsSvc.registry.GetRootPath(rootID)
		if !ok {
			return nil, errors.New("unknown local asset root")
		}
		segs := strings.Split(relEnc, "/")
		for i, s := range segs {
			if dec, err := url.PathUnescape(s); err == nil {
				segs[i] = dec
			}
		}
		fullPath := filepath.Clean(filepath.Join(rootPath, filepath.FromSlash(strings.Join(segs, "/"))))
		if !isPathWithinRoot(rootPath, fullPath) {
			return nil, errors.New("asset path escapes workspace root")
		}
		resolvedPath, err := resolveOpenableLocalTargetFile(fullPath)
		if err != nil {
			return nil, err
		}
		return &OpenTargetRequest{
			Host:     "",
			Path:     resolvedPath,
			RootPath: rootPath,
		}, nil
	}

	// Strip query/hash for direct `rex://` or `file://` URIs.
	clean := trimmed
	if idx := strings.IndexAny(clean, "?#"); idx >= 0 {
		clean = clean[:idx]
	}
	lower := strings.ToLower(clean)

	if strings.HasPrefix(lower, "rex://") {
		rest := clean[len("rex://"):]
		slashIdx := strings.IndexByte(rest, '/')
		if slashIdx <= 0 || slashIdx == len(rest)-1 {
			return nil, errors.New("invalid rex:// URL")
		}
		hostEnc := rest[:slashIdx]
		rawRel := rest[slashIdx+1:]
		host := hostEnc
		if decHost, err := url.PathUnescape(hostEnc); err == nil {
			host = decHost
		}
		if fsSvc.rex != nil && !fsSvc.rex.IsRemoteHostAllowed(host) {
			return nil, fmt.Errorf("remote host %q is disabled or unknown", host)
		}
		segs := strings.Split(rawRel, "/")
		for i, s := range segs {
			if dec, err := url.PathUnescape(s); err == nil {
				segs[i] = dec
			}
		}
		remotePath := reconstructRemotePathFromURLRel(strings.Join(segs, "/"))
		if remotePath == "" {
			return nil, errors.New("invalid remote path")
		}
		return &OpenTargetRequest{
			Host: host,
			Path: remotePath,
		}, nil
	}

	if strings.HasPrefix(lower, "file://") {
		var localPath string
		if fsSvc.demo != nil {
			if mapped, ok := fsSvc.demo.ResolveSanitizedFileURI(clean); ok {
				localPath = mapped
			}
		}
		if localPath == "" {
			localPath = parseRexPWD(clean)
		}
		absPath, err := filepath.Abs(filepath.Clean(localPath))
		if err != nil {
			return nil, err
		}
		resolvedPath, err := resolveOpenableLocalTargetFile(absPath)
		if err != nil {
			return nil, err
		}
		return &OpenTargetRequest{
			Host:     "",
			Path:     resolvedPath,
			RootPath: filepath.Dir(resolvedPath),
		}, nil
	}

	return nil, errors.New("URL cannot be opened in a Loupe tab")
}

func resolveOpenableLocalTargetFile(absPath string) (string, error) {
	info, err := os.Stat(absPath)
	if err != nil {
		return "", fmt.Errorf("file not found: %s", absPath)
	}
	if info.IsDir() {
		indexPath := filepath.Join(absPath, "index.html")
		if idxInfo, idxErr := os.Stat(indexPath); idxErr == nil && !idxInfo.IsDir() {
			return indexPath, nil
		}
		return "", fmt.Errorf("target is a directory: %s", absPath)
	}
	return absPath, nil
}

func pathToFileURI(absPath string) string {
	slash := filepath.ToSlash(filepath.Clean(absPath))
	if strings.HasPrefix(slash, "/") {
		return "file://" + slash
	}
	return "file:///" + slash
}

// ShowTreeContextMenu displays a native OS context menu for a file or folder in the sidebar.
// Native popup menus automatically dismiss on outside clicks, clicks inside iframes, Escape, or focus loss.
func (fsSvc *FileService) ShowTreeContextMenu(req TreeContextMenuRequest) error {
	if fsSvc.app == nil {
		return errors.New("application not initialized")
	}
	win := fsSvc.app.Window.Current()
	if win == nil {
		all := fsSvc.app.Window.GetAll()
		if len(all) == 0 {
			return errors.New("no active window")
		}
		win = all[0]
	}

	const menuID = "loupe-tree-context-menu"
	if prev, ok := fsSvc.app.ContextMenu.Get(menuID); ok && prev != nil {
		fsSvc.app.ContextMenu.Remove(menuID)
		prev.Destroy()
	}

	emitAction := func(action string) func(*application.Context) {
		return func(_ *application.Context) {
			fsSvc.app.Event.Emit("ui:context-action", ContextMenuActionEvent{
				Action:   action,
				Path:     req.Path,
				RootPath: req.RootPath,
				Name:     req.Name,
				IsDir:    req.IsDir,
			})
		}
	}

	cm := fsSvc.app.ContextMenu.New()

	if !req.IsDir {
		cm.Add("Open").OnClick(emitAction("open"))
		cm.Add("Open in Source Editor").OnClick(emitAction("open-source"))
		cm.AddSeparator()
	}

	if req.HasTargetRexBlock {
		rexSub := cm.AddSubmenu("Send to Rex")
		rexSub.Add("@relative/path").OnClick(emitAction("send-rex-at"))
		rexSub.Add("relative/path").OnClick(emitAction("send-rex-relative"))
		rexSub.Add("absolute/path").OnClick(emitAction("send-rex-absolute"))
	} else {
		cm.Add("Send to Rex (No Active Block)").SetEnabled(false)
	}

	cm.AddSeparator()
	cm.Add("Copy Relative Path").OnClick(emitAction("copy-relative"))
	cm.Add("Copy Absolute Path").OnClick(emitAction("copy-absolute"))

	cm.AddSeparator()
	cm.Add(fileManagerLabel()).OnClick(emitAction("reveal"))
	cm.Add("Open with Default App").OnClick(emitAction("open-default"))

	cm.AddSeparator()
	cm.Add("New File...").OnClick(emitAction("new-file"))
	cm.Add("New Folder...").OnClick(emitAction("new-folder"))

	isRoot := normalizePathForCompare(req.Path) == normalizePathForCompare(req.RootPath)
	if !isRoot {
		cm.AddSeparator()
		cm.Add("Rename...").OnClick(emitAction("rename"))
		cm.Add("Delete...").OnClick(emitAction("delete"))
	}

	fsSvc.app.ContextMenu.Add(menuID, cm)

	// Show asynchronously so the RPC returns immediately while the OS popup menu tracks input.
	go func() {
		win.OpenContextMenu(&application.ContextMenuData{
			Id: menuID,
			X:  req.X,
			Y:  req.Y,
		})
	}()

	return nil
}

// ShowTopBarMenu opens a native OS dropdown menu for the integrated VS Code-style top bar
// ("file", "edit", or "view").
func (fsSvc *FileService) ShowTopBarMenu(req TopBarMenuRequest) error {
	if fsSvc.app == nil {
		return errors.New("application not initialized")
	}
	win := fsSvc.app.Window.Current()
	if win == nil {
		all := fsSvc.app.Window.GetAll()
		if len(all) == 0 {
			return errors.New("no active window")
		}
		win = all[0]
	}

	const menuID = "loupe-topbar-menu"
	if prev, ok := fsSvc.app.ContextMenu.Get(menuID); ok && prev != nil {
		fsSvc.app.ContextMenu.Remove(menuID)
		prev.Destroy()
	}

	emitCmd := func(cmd string) func(*application.Context) {
		return func(_ *application.Context) {
			fsSvc.app.Event.Emit("ui:app-command", AppCommandEvent{Command: cmd})
		}
	}

	cm := fsSvc.app.ContextMenu.New()
	mod := "Ctrl+"
	if osName() == "darwin" {
		mod = "âŒ˜"
	}

	switch req.MenuID {
	case "file":
		cm.Add("Open Folder...\t" + mod + "O").OnClick(emitCmd("file.open-folder"))
		cm.Add("Quick Open File...\t" + mod + "P").OnClick(emitCmd("file.quick-open"))
		cm.AddSeparator()
		cm.Add("Save\t" + mod + "S").SetEnabled(req.CanSave).OnClick(emitCmd("file.save"))
		cm.Add("Reload Active File").SetEnabled(req.HasActiveTab).OnClick(emitCmd("file.reload"))
		cm.Add("Close Tab\t" + mod + "W").SetEnabled(req.HasActiveTab).OnClick(emitCmd("file.close-tab"))
		cm.Add("Close All Tabs").SetEnabled(req.HasTabs).OnClick(emitCmd("file.close-all"))
		cm.AddSeparator()
		cm.Add(fileManagerLabel()).SetEnabled(req.HasActiveTab).OnClick(emitCmd("file.reveal"))
		cm.Add("Open with Default App").SetEnabled(req.HasActiveTab).OnClick(emitCmd("file.open-default"))
		cm.AddSeparator()
		cm.Add("Settings...\t" + mod + ",").OnClick(emitCmd("app.settings"))
		cm.AddSeparator()
		quitLabel := "Exit"
		if osName() == "darwin" {
			quitLabel = "Quit Loupe for Rex"
		}
		cm.Add(quitLabel).OnClick(func(_ *application.Context) {
			fsSvc.app.Quit()
		})

	case "edit":
		cm.AddCheckbox("Word Wrap\tAlt+Z", req.WordWrap).OnClick(emitCmd("edit.toggle-word-wrap"))
		cm.AddSeparator()
		cm.Add("Copy Relative Path").SetEnabled(req.HasActiveTab).OnClick(emitCmd("edit.copy-relative"))
		cm.Add("Copy Absolute Path").SetEnabled(req.HasActiveTab).OnClick(emitCmd("edit.copy-absolute"))
		cm.Add("Send Active File to Rex").SetEnabled(req.HasActiveTab && req.HasTargetRexBlock).OnClick(emitCmd("edit.send-rex"))
		cm.AddSeparator()
		cm.Add("Settings...\t" + mod + ",").OnClick(emitCmd("app.settings"))

	case "view":
		cm.AddCheckbox("Show Sidebar\t" + mod + "B", req.SidebarOpen).OnClick(emitCmd("view.toggle-sidebar"))
		cm.AddCheckbox("Show Git-Ignored Files", req.ShowHidden).OnClick(emitCmd("view.toggle-hidden"))
		cm.Add("Toggle Preview / Source\t" + mod + "Shift+V").SetEnabled(req.CanTogglePreview).OnClick(emitCmd("view.toggle-preview"))
		cm.AddSeparator()
		cm.Add("Refresh Rex Sessions").OnClick(emitCmd("rex.refresh"))

	default:
		return nil
	}

	fsSvc.app.ContextMenu.Add(menuID, cm)

	go func() {
		win.OpenContextMenu(&application.ContextMenuData{
			Id: menuID,
			X:  req.X,
			Y:  req.Y,
		})
	}()
	return nil
}

func (fsSvc *FileService) ResolveRelativePath(baseFilePath string, href string) (string, error) {
	if baseFilePath == "" || href == "" {
		return "", errors.New("empty path")
	}
	// Strip query/hash fragments from markdown relative links.
	cleanHref := href
	if idx := strings.IndexAny(cleanHref, "?#"); idx >= 0 {
		cleanHref = cleanHref[:idx]
	}
	if cleanHref == "" {
		return "", errors.New("anchor-only link")
	}

	baseDir := filepath.Dir(filepath.Clean(baseFilePath))
	target := filepath.Clean(filepath.Join(baseDir, filepath.FromSlash(cleanHref)))
	info, err := os.Stat(target)
	if err != nil || info.IsDir() {
		return "", fmt.Errorf("file not found: %s", cleanHref)
	}
	return target, nil
}

func (fsSvc *FileService) FormatPathForRex(filePath string, rootPath string, mode string) string {
	// Handle foreign/remote path conventions without corrupting separators via local filepath.Clean:
	// e.g. POSIX `/home/user/src/app.ts` on Windows, or Windows `C:\repo\src\app.ts` on macOS/Linux.
	if isPosixPath(filePath) || (runtime.GOOS != "windows" && isWindowsDrivePath(filePath)) {
		cleanFile := cleanRemotePath(filePath)
		cleanRoot := cleanRemotePath(rootPath)
		switch mode {
		case "at", "relative":
			var rel string
			if cleanRoot != "" {
				if r, ok := relativeWithinRemoteRoot(cleanRoot, cleanFile); ok && r != "" {
					rel = r
				}
			}
			if rel == "" {
				rel = remoteBaseName(cleanFile)
			}
			if mode == "at" {
				if strings.ContainsAny(rel, " \t") {
					return fmt.Sprintf(`@"%s"`, rel)
				}
				return "@" + rel
			}
			if strings.ContainsAny(rel, " \t") {
				return fmt.Sprintf(`"%s"`, rel)
			}
			return rel
		default: // "absolute"
			if strings.ContainsAny(cleanFile, " \t") {
				return fmt.Sprintf(`"%s"`, cleanFile)
			}
			return cleanFile
		}
	}

	cleanFile := filepath.Clean(filePath)
	cleanRoot := filepath.Clean(rootPath)

	switch mode {
	case "at", "relative":
		var rel string
		if cleanRoot != "" {
			if r, ok := relativeWithinRoot(cleanRoot, cleanFile); ok && r != "" {
				rel = filepath.ToSlash(r)
			}
		}
		if rel == "" {
			rel = filepath.ToSlash(filepath.Base(cleanFile))
		}
		if mode == "at" {
			if strings.ContainsAny(rel, " \t") {
				return fmt.Sprintf(`@"%s"`, rel)
			}
			return "@" + rel
		}
		if strings.ContainsAny(rel, " \t") {
			return fmt.Sprintf(`"%s"`, rel)
		}
		return rel
	default: // "absolute"
		if strings.ContainsAny(cleanFile, " \t") {
			return fmt.Sprintf(`"%s"`, cleanFile)
		}
		return cleanFile
	}
}

func shouldHideDotfile(name string, hideDotfiles bool) bool {
	return hideDotfiles && strings.HasPrefix(name, ".")
}

func hasDotfilePathSegment(relSlash string, hideDotfiles bool) bool {
	if !hideDotfiles || relSlash == "" {
		return false
	}
	for _, seg := range strings.Split(relSlash, "/") {
		if shouldHideDotfile(seg, true) {
			return true
		}
	}
	return false
}

func isExcludedFileName(name string, patterns []string) bool {
	lowerName := strings.ToLower(strings.TrimSpace(name))
	if lowerName == "" || len(patterns) == 0 {
		return false
	}
	for _, raw := range patterns {
		lp := strings.ToLower(strings.TrimSpace(raw))
		if lp == "" {
			continue
		}
		if lowerName == lp {
			return true
		}
		if matched, err := path.Match(lp, lowerName); err == nil && matched {
			return true
		}
	}
	return false
}

func hasExcludedPathSegment(relSlash string, patterns []string) bool {
	if len(patterns) == 0 || relSlash == "" {
		return false
	}
	for _, seg := range strings.Split(relSlash, "/") {
		if isExcludedFileName(seg, patterns) {
			return true
		}
	}
	return false
}

func findGitRoot(dirPath string) string {
	cur := filepath.Clean(dirPath)
	for {
		if strings.EqualFold(filepath.Base(cur), ".git") {
			return ""
		}
		if _, err := os.Stat(filepath.Join(cur, ".git")); err == nil {
			return cur
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			return ""
		}
		cur = parent
	}
}

func gitCheckIgnored(dirPath string, names []string) map[string]bool {
	if len(names) == 0 {
		return nil
	}
	if os.Getenv("GIT_DIR") == "" && findGitRoot(dirPath) == "" {
		return nil
	}

	var stdinBuf bytes.Buffer
	for _, name := range names {
		if name == "" || strings.EqualFold(name, ".git") {
			continue
		}
		stdinBuf.WriteString(name)
		stdinBuf.WriteByte(0)
	}
	if stdinBuf.Len() == 0 {
		return nil
	}

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	cmd := exec.CommandContext(ctx, "git", "-C", dirPath, "check-ignore", "--stdin", "-z")
	hideCmdWindow(cmd)
	cmd.Stdin = &stdinBuf
	var stdout bytes.Buffer
	cmd.Stdout = &stdout

	// Exit code 0 = at least one ignored; exit code 1 = none ignored; exit code 128 = not a git repo.
	if err := cmd.Run(); err != nil {
		return nil
	}

	ignored := make(map[string]bool)
	for _, part := range bytes.Split(stdout.Bytes(), []byte{0}) {
		if len(part) == 0 {
			continue
		}
		ignored[string(part)] = true
	}
	return ignored
}

func gitListNonIgnoredFiles(dirPath string) ([]string, bool) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	cmd := exec.CommandContext(ctx, "git", "-C", dirPath, "ls-files", "--cached", "--others", "--exclude-standard", "-z")
	hideCmdWindow(cmd)
	var stdout bytes.Buffer
	cmd.Stdout = &stdout

	if err := cmd.Run(); err != nil {
		return nil, false
	}

	parts := bytes.Split(stdout.Bytes(), []byte{0})
	files := make([]string, 0, len(parts))
	for _, p := range parts {
		if len(p) == 0 {
			continue
		}
		files = append(files, string(p))
	}
	return files, true
}

func classifyFileKind(ext string) string {
	switch ext {
	case ".md", ".mdx", ".markdown":
		return "markdown"
	case ".html", ".htm":
		return "html"
	case ".svg":
		return "svg"
	case ".pdf":
		return "pdf"
	case ".png", ".jpg", ".jpeg", ".webp", ".gif", ".ico", ".avif", ".bmp":
		return "image"
	case ".mp4", ".webm", ".mov", ".m4v", ".ogv":
		return "video"
	case ".mp3", ".wav", ".ogg", ".m4a", ".flac", ".aac":
		return "audio"
	case ".exe", ".dll", ".so", ".dylib", ".zip", ".tar", ".gz", ".7z", ".rar",
		".woff", ".woff2", ".ttf", ".otf", ".eot", ".wasm", ".bin", ".dat",
		".sqlite", ".db", ".dmg", ".iso", ".class", ".pyc", ".o", ".a", ".lib":
		return "binary"
	default:
		return "text"
	}
}

func isBinaryFile(path string) bool {
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	buf := make([]byte, 8192)
	n, _ := f.Read(buf)
	return isBinaryData(buf[:n])
}

func isBinaryData(data []byte) bool {
	if len(data) == 0 {
		return false
	}
	sample := data
	if len(sample) > 8192 {
		sample = sample[:8192]
	}
	if bytes.IndexByte(sample, 0) >= 0 {
		return true
	}
	if !utf8.Valid(sample) {
		// Trim up to 3 trailing bytes in case sample split a multibyte UTF-8 sequence.
		trimmed := sample
		for i := 0; i < 3 && len(trimmed) > 0; i++ {
			trimmed = trimmed[:len(trimmed)-1]
			if utf8.Valid(trimmed) {
				return false
			}
		}
		return true
	}
	return false
}

func validateSingleName(name string) (string, error) {
	trimmed := strings.TrimSpace(name)
	if trimmed == "" || trimmed == "." || trimmed == ".." {
		return "", errors.New("invalid name")
	}
	if strings.ContainsAny(trimmed, `/\`) {
		return "", errors.New("name cannot contain path separators")
	}
	return trimmed, nil
}

func stateFilePath() string {
	cfgDir, err := os.UserConfigDir()
	if err != nil || cfgDir == "" {
		return ""
	}
	return filepath.Join(cfgDir, "loupe", "state.json")
}

func (fsSvc *FileService) resolvedStateFilePath() string {
	fsSvc.mu.RLock()
	override := strings.TrimSpace(fsSvc.statePathOverride)
	fsSvc.mu.RUnlock()
	if override != "" {
		return override
	}
	return stateFilePath()
}

func emptyWorkspaceSessionState() WorkspaceSessionState {
	return WorkspaceSessionState{
		HasSavedState:    false,
		Tabs:             []PersistedTab{},
		ActiveTabIndex:   -1,
		ExplorerViewMode: "files",
		GitModeByRoot:    map[string]string{},
		GitBaseRefByRoot: map[string]string{},
		TargetBlockMode:  "auto",
		ReviewComments:   []PersistedReviewComment{},
	}
}

func cloneWorkspaceSessionState(st WorkspaceSessionState) WorkspaceSessionState {
	tabs := make([]PersistedTab, len(st.Tabs))
	copy(tabs, st.Tabs)
	gitModes := make(map[string]string, len(st.GitModeByRoot))
	for k, v := range st.GitModeByRoot {
		gitModes[k] = v
	}
	gitRefs := make(map[string]string, len(st.GitBaseRefByRoot))
	for k, v := range st.GitBaseRefByRoot {
		gitRefs[k] = v
	}
	comments := make([]PersistedReviewComment, len(st.ReviewComments))
	copy(comments, st.ReviewComments)
	return WorkspaceSessionState{
		HasSavedState:    st.HasSavedState,
		Tabs:             tabs,
		ActiveTabIndex:   st.ActiveTabIndex,
		ExplorerViewMode: st.ExplorerViewMode,
		GitModeByRoot:    gitModes,
		GitBaseRefByRoot: gitRefs,
		TargetBlockMode:  st.TargetBlockMode,
		ManualTargetKey:  st.ManualTargetKey,
		ReviewComments:   comments,
	}
}

func sanitizeWorkspaceSessionState(st WorkspaceSessionState) WorkspaceSessionState {
	tabs := make([]PersistedTab, 0, len(st.Tabs))
	for _, raw := range st.Tabs {
		kind := strings.ToLower(strings.TrimSpace(raw.Kind))
		if kind == "" {
			if strings.TrimSpace(raw.WebURL) != "" {
				kind = "web"
			} else if strings.TrimSpace(raw.Path) != "" {
				kind = "file"
			} else {
				kind = "newtab"
			}
		}
		if kind != "file" && kind != "web" && kind != "newtab" {
			kind = "file"
		}
		host := strings.TrimSpace(raw.Host)
		p := strings.TrimSpace(raw.Path)
		webURL := strings.TrimSpace(raw.WebURL)
		if kind == "file" && p == "" {
			continue
		}
		if kind == "web" && webURL == "" {
			continue
		}
		viewMode := normalizeOpenMode(raw.ViewMode)
		diffMode := strings.ToLower(strings.TrimSpace(raw.DiffMode))
		switch diffMode {
		case "working", "staged", "branch", "compare":
		default:
			diffMode = ""
		}
		sx := raw.ScrollX
		if sx < 0 {
			sx = 0
		}
		sy := raw.ScrollY
		if sy < 0 {
			sy = 0
		}
		tabs = append(tabs, PersistedTab{
			Kind:        kind,
			Host:        host,
			Path:        p,
			RootPath:    strings.TrimSpace(raw.RootPath),
			Name:        strings.TrimSpace(raw.Name),
			WebURL:      webURL,
			Hash:        strings.TrimSpace(raw.Hash),
			Preview:     raw.Preview,
			ViewMode:    viewMode,
			DiffMode:    diffMode,
			DiffBaseRef: strings.TrimSpace(raw.DiffBaseRef),
			ComparePath: strings.TrimSpace(raw.ComparePath),
			CompareName: strings.TrimSpace(raw.CompareName),
			ScrollX:     sx,
			ScrollY:     sy,
		})
		if len(tabs) >= maxPersistedTabs {
			break
		}
	}

	activeIdx := st.ActiveTabIndex
	if len(tabs) == 0 {
		activeIdx = -1
	} else if activeIdx < 0 || activeIdx >= len(tabs) {
		activeIdx = len(tabs) - 1
	}

	explorerMode := strings.ToLower(strings.TrimSpace(st.ExplorerViewMode))
	if explorerMode != "changes" {
		explorerMode = "files"
	}

	gitModes := make(map[string]string, len(st.GitModeByRoot))
	for k, v := range st.GitModeByRoot {
		key := strings.TrimSpace(k)
		val := strings.ToLower(strings.TrimSpace(v))
		if key == "" {
			continue
		}
		if val != "working" && val != "staged" && val != "branch" {
			continue
		}
		gitModes[key] = val
		if len(gitModes) >= maxPersistedGitRootPrefs {
			break
		}
	}

	gitRefs := make(map[string]string, len(st.GitBaseRefByRoot))
	for k, v := range st.GitBaseRefByRoot {
		key := strings.TrimSpace(k)
		val := strings.TrimSpace(v)
		if key == "" || val == "" {
			continue
		}
		gitRefs[key] = val
		if len(gitRefs) >= maxPersistedGitRootPrefs {
			break
		}
	}

	targetMode := strings.ToLower(strings.TrimSpace(st.TargetBlockMode))
	if targetMode != "manual" {
		targetMode = "auto"
	}
	manualKey := strings.TrimSpace(st.ManualTargetKey)
	if targetMode != "manual" {
		manualKey = ""
	}

	comments := make([]PersistedReviewComment, 0, len(st.ReviewComments))
	for _, c := range st.ReviewComments {
		body := strings.TrimSpace(c.Body)
		p := strings.TrimSpace(c.Path)
		id := strings.TrimSpace(c.ID)
		if body == "" || p == "" || id == "" {
			continue
		}
		diffSide := strings.ToLower(strings.TrimSpace(c.DiffSide))
		if diffSide != "original" && diffSide != "modified" {
			diffSide = ""
		}
		comments = append(comments, PersistedReviewComment{
			ID:            id,
			Host:          strings.TrimSpace(c.Host),
			Path:          p,
			RootPath:      strings.TrimSpace(c.RootPath),
			FileName:      strings.TrimSpace(c.FileName),
			StartLine:     c.StartLine,
			EndLine:       c.EndLine,
			Heading:       strings.TrimSpace(c.Heading),
			Page:          c.Page,
			DiffSide:      diffSide,
			DiffBaseLabel: strings.TrimSpace(c.DiffBaseLabel),
			SelectedText:  c.SelectedText,
			Body:          body,
			CreatedAt:     c.CreatedAt,
		})
		if len(comments) >= maxPersistedReviewComments {
			break
		}
	}

	return WorkspaceSessionState{
		HasSavedState:    st.HasSavedState,
		Tabs:             tabs,
		ActiveTabIndex:   activeIdx,
		ExplorerViewMode: explorerMode,
		GitModeByRoot:    gitModes,
		GitBaseRefByRoot: gitRefs,
		TargetBlockMode:  targetMode,
		ManualTargetKey:  manualKey,
		ReviewComments:   comments,
	}
}

func cloneExplorerTreeState(st ExplorerTreeState) ExplorerTreeState {
	dirs := make([]ExpandedDirEntry, len(st.ExpandedDirs))
	copy(dirs, st.ExpandedDirs)
	sessions := make([]string, len(st.CollapsedSessions))
	copy(sessions, st.CollapsedSessions)
	return ExplorerTreeState{
		HasSavedState:     st.HasSavedState,
		ExpandedDirs:      dirs,
		CollapsedSessions: sessions,
	}
}

func sanitizeExplorerTreeState(st ExplorerTreeState) ExplorerTreeState {
	dirs := make([]ExpandedDirEntry, 0, len(st.ExpandedDirs))
	seenDirs := make(map[string]struct{}, len(st.ExpandedDirs))
	for _, entry := range st.ExpandedDirs {
		scope := strings.TrimSpace(entry.Scope)
		host := strings.TrimSpace(entry.Host)
		rawPath := strings.TrimSpace(entry.Path)
		if rawPath == "" {
			continue
		}
		var normPath string
		if host == "" {
			normPath = normalizePathForCompare(rawPath)
		} else {
			normPath = strings.TrimRight(rawPath, `/\`)
			if normPath == "" {
				normPath = rawPath
			}
			if isWindowsDrivePath(normPath) {
				normPath = strings.ToLower(normPath)
			}
		}
		dedupeKey := scope + "@@" + host + "::" + normPath
		if _, dup := seenDirs[dedupeKey]; dup {
			continue
		}
		seenDirs[dedupeKey] = struct{}{}
		dirs = append(dirs, ExpandedDirEntry{Scope: scope, Host: host, Path: rawPath})
		if len(dirs) >= maxPersistedExpandedDirs {
			break
		}
	}

	sessions := make([]string, 0, len(st.CollapsedSessions))
	seenSessions := make(map[string]struct{}, len(st.CollapsedSessions))
	for _, rawKey := range st.CollapsedSessions {
		k := strings.TrimSpace(rawKey)
		if k == "" {
			continue
		}
		if _, dup := seenSessions[k]; dup {
			continue
		}
		seenSessions[k] = struct{}{}
		sessions = append(sessions, k)
		if len(sessions) >= maxPersistedCollapsedSessions {
			break
		}
	}

	return ExplorerTreeState{
		HasSavedState:     st.HasSavedState,
		ExpandedDirs:      dirs,
		CollapsedSessions: sessions,
	}
}

func (fsSvc *FileService) loadPersistedState() {
	fsSvc.mu.Lock()
	fsSvc.stateLoaded = true
	fsSvc.mu.Unlock()
	p := fsSvc.resolvedStateFilePath()
	if p == "" {
		return
	}
	raw, err := os.ReadFile(p)
	if err != nil {
		return
	}
	var st persistedState
	if err := json.Unmarshal(raw, &st); err != nil {
		return
	}

	hasTree := st.HasTreeState || len(st.ExpandedDirs) > 0 || len(st.CollapsedSessions) > 0
	loadedTree := sanitizeExplorerTreeState(ExplorerTreeState{
		HasSavedState:     hasTree,
		ExpandedDirs:      st.ExpandedDirs,
		CollapsedSessions: st.CollapsedSessions,
	})

	loadedSession := emptyWorkspaceSessionState()
	if st.MainSessionState != nil {
		loadedSession = sanitizeWorkspaceSessionState(*st.MainSessionState)
		if len(loadedSession.Tabs) > 0 || loadedSession.ExplorerViewMode == "changes" || len(loadedSession.ReviewComments) > 0 {
			loadedSession.HasSavedState = true
		}
	}

	fsSvc.mu.Lock()
	fsSvc.treeState = loadedTree
	fsSvc.sessionState = loadedSession
	ws := fsSvc.workspaces
	prevReadOnly := fsSvc.readOnly
	// Avoid rewriting state.json on every AddManualRoot call while hydrating startup state.
	fsSvc.readOnly = true
	fsSvc.mu.Unlock()

	for _, dirPath := range st.ManualRoots {
		_, _ = fsSvc.AddManualRoot(dirPath)
	}
	if ws != nil {
		ws.importPersistedData(workspacePersistedData{
			Workspaces:         st.Workspaces,
			MainBounds:         st.MainBounds,
			LastOpenWindows:    st.LastOpenWindows,
			LastMultiWindowSet: st.LastMultiWindowSet,
		})
	}

	fsSvc.mu.Lock()
	fsSvc.readOnly = prevReadOnly
	fsSvc.mu.Unlock()
}

func (fsSvc *FileService) savePersistedManualRoots() {
	_ = fsSvc.savePersistedState()
}

func (fsSvc *FileService) savePersistedState() error {
	if fsSvc.demo != nil {
		return nil
	}
	p := fsSvc.resolvedStateFilePath()
	if p == "" {
		return nil
	}
	fsSvc.mu.RLock()
	if fsSvc.readOnly {
		fsSvc.mu.RUnlock()
		return nil
	}
	paths := make([]string, 0, len(fsSvc.manualRoots))
	for _, r := range fsSvc.manualRoots {
		paths = append(paths, r.Path)
	}
	tree := cloneExplorerTreeState(fsSvc.treeState)
	sessionSt := cloneWorkspaceSessionState(fsSvc.sessionState)
	ws := fsSvc.workspaces
	fsSvc.mu.RUnlock()

	if err := os.MkdirAll(filepath.Dir(p), 0755); err != nil {
		return err
	}
	payload := persistedState{
		ManualRoots:       paths,
		HasTreeState:      tree.HasSavedState,
		ExpandedDirs:      tree.ExpandedDirs,
		CollapsedSessions: tree.CollapsedSessions,
	}
	if sessionSt.HasSavedState {
		payload.MainSessionState = &sessionSt
	}
	if ws != nil {
		wsData := ws.exportPersistedData()
		if len(wsData.Workspaces) > 0 {
			payload.Workspaces = wsData.Workspaces
		}
		payload.MainBounds = wsData.MainBounds
		if len(wsData.LastOpenWindows) > 0 {
			payload.LastOpenWindows = wsData.LastOpenWindows
		}
		if len(wsData.LastMultiWindowSet) > 0 {
			payload.LastMultiWindowSet = wsData.LastMultiWindowSet
		}
	}
	data, err := json.MarshalIndent(payload, "", "  ")
	if err != nil {
		return err
	}
	return atomicWriteFile(p, data, 0644)
}
