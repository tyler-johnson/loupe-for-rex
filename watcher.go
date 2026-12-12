package main

import (
	"context"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/fsnotify/fsnotify"
	"github.com/wailsapp/wails/v3/pkg/application"
)

type DirChangedEvent struct {
	DirPath string `json:"dirPath"`
}

type FileChangedEvent struct {
	FilePath string `json:"filePath"`
	Op       string `json:"op"`
}

// WatcherService wraps fsnotify to watch active workspace directories and open files,
// emitting debounced Wails events when disk contents change.
type WatcherService struct {
	app *application.App

	mu          sync.Mutex
	watcher     *fsnotify.Watcher
	watchedDirs map[string]struct{} // normalized dir path -> struct{}
	dirCanonical map[string]string  // normalized dir path -> canonical dir path
	openFiles   map[string]string   // normalized file path -> canonical file path
	cancel      context.CancelFunc

	pendingDirs  map[string]string // normalized dir -> canonical dir
	pendingFiles map[string]FileChangedEvent
	flushTimer   *time.Timer
}

func NewWatcherService() *WatcherService {
	return &WatcherService{
		watchedDirs:  make(map[string]struct{}),
		dirCanonical: make(map[string]string),
		openFiles:    make(map[string]string),
		pendingDirs:  make(map[string]string),
		pendingFiles: make(map[string]FileChangedEvent),
	}
}

func (ws *WatcherService) setApp(app *application.App) {
	ws.app = app
}

func (ws *WatcherService) ServiceStartup(ctx context.Context, _ application.ServiceOptions) error {
	w, err := fsnotify.NewWatcher()
	if err != nil {
		return err
	}

	runCtx, cancel := context.WithCancel(ctx)
	ws.mu.Lock()
	ws.watcher = w
	ws.cancel = cancel
	// Register any directories requested before startup completed.
	for norm, canon := range ws.dirCanonical {
		if _, ok := ws.watchedDirs[norm]; ok {
			_ = w.Add(canon)
		}
	}
	ws.mu.Unlock()

	go ws.loop(runCtx, w)
	return nil
}

func (ws *WatcherService) ServiceShutdown() error {
	ws.mu.Lock()
	cancel := ws.cancel
	w := ws.watcher
	if ws.flushTimer != nil {
		ws.flushTimer.Stop()
	}
	ws.watcher = nil
	ws.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	if w != nil {
		return w.Close()
	}
	return nil
}

// WatchDir ensures a directory is actively watched for creates/renames/deletes/writes.
func (ws *WatcherService) WatchDir(dirPath string) {
	if dirPath == "" {
		return
	}
	absDir, err := filepath.Abs(filepath.Clean(dirPath))
	if err != nil {
		return
	}
	info, err := os.Stat(absDir)
	if err != nil || !info.IsDir() {
		return
	}

	norm := normalizePathForCompare(absDir)
	ws.mu.Lock()
	defer ws.mu.Unlock()

	if _, exists := ws.watchedDirs[norm]; exists {
		return
	}
	ws.watchedDirs[norm] = struct{}{}
	ws.dirCanonical[norm] = absDir
	if ws.watcher != nil {
		_ = ws.watcher.Add(absDir)
	}
}

// WatchFile registers an open file so write/rename/remove events emit fs:file-changed.
func (ws *WatcherService) WatchFile(filePath string) {
	if filePath == "" {
		return
	}
	absFile, err := filepath.Abs(filepath.Clean(filePath))
	if err != nil {
		return
	}
	parentDir := filepath.Dir(absFile)
	ws.WatchDir(parentDir)

	norm := normalizePathForCompare(absFile)
	ws.mu.Lock()
	ws.openFiles[norm] = absFile
	ws.mu.Unlock()
}

// UnwatchFile stops prioritizing change events for a closed tab's file.
func (ws *WatcherService) UnwatchFile(filePath string) {
	if filePath == "" {
		return
	}
	absFile, err := filepath.Abs(filepath.Clean(filePath))
	if err != nil {
		return
	}
	norm := normalizePathForCompare(absFile)
	ws.mu.Lock()
	delete(ws.openFiles, norm)
	ws.mu.Unlock()
}

func (ws *WatcherService) loop(ctx context.Context, w *fsnotify.Watcher) {
	for {
		select {
		case <-ctx.Done():
			return
		case ev, ok := <-w.Events:
			if !ok {
				return
			}
			ws.handleEvent(ev)
		case _, ok := <-w.Errors:
			if !ok {
				return
			}
		}
	}
}

func (ws *WatcherService) handleEvent(ev fsnotify.Event) {
	if ev.Name == "" {
		return
	}
	cleanName := filepath.Clean(ev.Name)
	parentDir := filepath.Dir(cleanName)
	normParent := normalizePathForCompare(parentDir)
	normFile := normalizePathForCompare(cleanName)

	isTreeOp := ev.Op&(fsnotify.Create|fsnotify.Remove|fsnotify.Rename) != 0
	isContentOp := ev.Op&(fsnotify.Write|fsnotify.Create|fsnotify.Rename|fsnotify.Remove) != 0

	ws.mu.Lock()
	defer ws.mu.Unlock()

	changed := false

	if isTreeOp {
		canonDir := parentDir
		if c, ok := ws.dirCanonical[normParent]; ok {
			canonDir = c
		}
		ws.pendingDirs[normParent] = canonDir
		changed = true
	}

	if isContentOp {
		if canonFile, tracked := ws.openFiles[normFile]; tracked {
			opName := "write"
			switch {
			case ev.Op&fsnotify.Remove != 0:
				opName = "remove"
			case ev.Op&fsnotify.Rename != 0:
				opName = "rename"
			case ev.Op&fsnotify.Create != 0:
				opName = "create"
			}
			ws.pendingFiles[normFile] = FileChangedEvent{
				FilePath: canonFile,
				Op:       opName,
			}
			changed = true
		}
	}

	if changed {
		if ws.flushTimer != nil {
			ws.flushTimer.Stop()
		}
		ws.flushTimer = time.AfterFunc(160*time.Millisecond, ws.flush)
	}
}

func (ws *WatcherService) flush() {
	ws.mu.Lock()
	dirs := ws.pendingDirs
	files := ws.pendingFiles
	ws.pendingDirs = make(map[string]string)
	ws.pendingFiles = make(map[string]FileChangedEvent)
	app := ws.app
	ws.mu.Unlock()

	if app == nil {
		return
	}

	for _, dirPath := range dirs {
		app.Event.Emit("fs:dir-changed", DirChangedEvent{DirPath: dirPath})
	}
	for _, fileEv := range files {
		app.Event.Emit("fs:file-changed", fileEv)
	}
}
