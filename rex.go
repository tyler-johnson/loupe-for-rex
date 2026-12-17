package main

import (
	"bufio"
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
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

type RexHost struct {
	ID         string   `json:"id"`
	Label      string   `json:"label"`
	Endpoints  []string `json:"endpoints"`
	Enabled    bool     `json:"enabled"`
	Connecting bool     `json:"connecting"`
	Connected  bool     `json:"connected"`
	Error      string   `json:"error"`
}

type RexBlock struct {
	Host        string `json:"host"`
	BlockID     string `json:"blockId"`
	Label       string `json:"label"`
	Title       string `json:"title"`
	App         string `json:"app"`
	WindowID    string `json:"windowId"`
	WindowLabel string `json:"windowLabel"`
	CreatorName string `json:"creatorName"`
	Flavor      string `json:"flavor"`
	CWD         string `json:"cwd"`
	Focused     bool   `json:"focused"`
	ProcessName string `json:"processName"`
}

type RexRoot struct {
	RootID    string   `json:"rootId"`
	Host      string   `json:"host"`
	SessionID string   `json:"sessionId"`
	BlockID   string   `json:"blockId"`
	Path      string   `json:"path"`
	Name      string   `json:"name"`
	BlockIDs  []string `json:"blockIds"`
}

type RexSession struct {
	Host           string     `json:"host"`
	SessionID      string     `json:"sessionId"`
	Label          string     `json:"label"`
	ActiveWindowID string     `json:"activeWindowId"`
	FocusedBlockID string     `json:"focusedBlockId"`
	Blocks         []RexBlock `json:"blocks"`
	Roots          []RexRoot  `json:"roots"`
}

type RexState struct {
	Connecting       bool         `json:"connecting"`
	Connected        bool         `json:"connected"`
	RexFound         bool         `json:"rexFound"`
	RexPath          string       `json:"rexPath"`
	Error            string       `json:"error"`
	Sessions         []RexSession `json:"sessions"`
	Hosts            []RexHost    `json:"hosts"`
	OS               string       `json:"os"`
	FileManagerLabel string       `json:"fileManagerLabel"`
}

// Raw Rex CLI JSON structures (verified against rex ls / window ls / block call / events / hosts).
type rexHostsResponse struct {
	Home *struct {
		Label       string `json:"label"`
		Endpoint    string `json:"endpoint"`
		ThisMachine bool   `json:"this_machine"`
		Reached     bool   `json:"reached"`
	} `json:"home"`
	Hosts []struct {
		Host struct {
			ID        string   `json:"id"`
			Label     string   `json:"label"`
			Endpoints []string `json:"endpoints"`
		} `json:"host"`
		From string `json:"from"`
		Held bool   `json:"held"`
	} `json:"hosts"`
	Warnings []string `json:"warnings"`
}

type rexListResponse struct {
	Sessions []struct {
		SessionID string `json:"session_id"`
		Label     string `json:"label"`
	} `json:"sessions"`
}

type rexWindowListResponse struct {
	Revision       int    `json:"revision"`
	SessionID      string `json:"session_id"`
	Label          string `json:"label"`
	ActiveWindowID string `json:"active_window_id"`
	Windows        []struct {
		WindowID       string `json:"window_id"`
		Label          string `json:"label"`
		FocusedBlockID string `json:"focused_block_id"`
		Layers         []struct {
			LayerID string `json:"layer_id"`
			Blocks  []struct {
				BlockID     string `json:"block_id"`
				Label       string `json:"label"`
				CreatorName string `json:"creator_name"`
				Flavor      string `json:"flavor"`
			} `json:"blocks"`
		} `json:"layers"`
	} `json:"windows"`
}

type rexOwnerInfo struct {
	PID  int    `json:"pid"`
	Name string `json:"name"`
}

type rexPwdResponse struct {
	Pwd   string        `json:"pwd"`
	Owner *rexOwnerInfo `json:"owner"`
}

type rexTitleResponse struct {
	Title string        `json:"title"`
	Owner *rexOwnerInfo `json:"owner"`
}

type rexProgramStatusRecord struct {
	ID           string        `json:"id"`
	State        string        `json:"state"`
	App          string        `json:"app"`
	EffectiveApp string        `json:"effective_app"`
	Title        string        `json:"title"`
	Msg          string        `json:"msg"`
	UpdatedAt    string        `json:"updated_at"`
	Owner        *rexOwnerInfo `json:"owner"`
}

type rexProgramStatusResponse struct {
	Records []rexProgramStatusRecord `json:"records"`
}

type rexProcessInfo struct {
	PID    int    `json:"pid"`
	Name   string `json:"name"`
	Argv0  string `json:"argv0"`
	Script string `json:"script"`
	CWD    string `json:"cwd"`
}

type rexProcessResponse struct {
	Child      *rexProcessInfo `json:"child"`
	Foreground *rexProcessInfo `json:"foreground"`
	Home       string          `json:"home"`
}

type rexRawEvent struct {
	Type    string          `json:"type"`
	Payload json.RawMessage `json:"payload"`
}

type rexSessionEventPayload struct {
	SessionID string      `json:"session_id"`
	Event     rexRawEvent `json:"event"`
}

type rexBlockEventPayload struct {
	BlockID     string          `json:"block_id"`
	CreatorName string          `json:"creator_name"`
	Name        string          `json:"name"`
	Payload     json.RawMessage `json:"payload"`
}

type RexService struct {
	app      *application.App
	registry *RootRegistry
	watcher  *WatcherService
	settings *SettingsService
	demo     *DemoBackend

	mu                 sync.RWMutex
	rexBin             string
	state              RexState
	refreshGen         uint64
	runCtx             context.Context
	cancel             context.CancelFunc
	hiddenHosts        map[string]struct{}
	remoteStreams      map[string]context.CancelFunc
	sessionFilter      string
	noRemotes          bool
	refreshTimer       *time.Timer
	refreshMu          sync.Mutex
	initialRefreshDone chan struct{}
	initialRefreshOnce sync.Once
	onLoupeURL         func(rawURL, host, sessionID, blockID string)
}

func NewRexService(registry *RootRegistry, watcher *WatcherService, settings *SettingsService) *RexService {
	return &RexService{
		registry:           registry,
		watcher:            watcher,
		settings:           settings,
		hiddenHosts:        make(map[string]struct{}),
		remoteStreams:      make(map[string]context.CancelFunc),
		initialRefreshDone: make(chan struct{}),
		state: RexState{
			Connecting:       true,
			OS:               osName(),
			FileManagerLabel: fileManagerLabel(),
			Sessions:         []RexSession{},
			Hosts:            []RexHost{},
		},
	}
}

func (rs *RexService) setApp(app *application.App) {
	rs.app = app
}

func (rs *RexService) setDemo(demo *DemoBackend) {
	rs.mu.Lock()
	rs.demo = demo
	rs.mu.Unlock()
}

// SetSessionFilter restricts Loupe to local Rex sessions matching filter (by exact
// SessionID, SessionID suffix, or case-insensitive Label) and optionally disables
// all remote Rex host discovery and streaming. A non-empty filter always disables remotes.
func (rs *RexService) SetSessionFilter(filter string, noRemotes bool) {
	trimmed := strings.TrimSpace(filter)
	rs.mu.Lock()
	rs.sessionFilter = trimmed
	rs.noRemotes = noRemotes || trimmed != ""
	rs.mu.Unlock()
}

// matchesSessionFilter returns true when a session matches a --session filter by exact
// session ID, session ID suffix, or case-insensitive label.
func matchesSessionFilter(filter, sessionID, label string) bool {
	f := strings.TrimSpace(filter)
	if f == "" {
		return true
	}
	id := strings.TrimSpace(sessionID)
	lbl := strings.TrimSpace(label)
	if id != "" && (id == f || strings.HasSuffix(id, f)) {
		return true
	}
	if lbl != "" && strings.EqualFold(lbl, f) {
		return true
	}
	return false
}

// filterRexSessions returns only sessions matching filter (or all sessions if filter is empty).
func filterRexSessions(sessions []RexSession, filter string) []RexSession {
	f := strings.TrimSpace(filter)
	if f == "" {
		return sessions
	}
	out := make([]RexSession, 0, len(sessions))
	for _, s := range sessions {
		if matchesSessionFilter(f, s.SessionID, s.Label) {
			out = append(out, s)
		}
	}
	return out
}

func (rs *RexService) isSessionAllowedLocked(host string, sessionID string) bool {
	if (rs.noRemotes || rs.sessionFilter != "") && host != "" {
		return false
	}
	if rs.sessionFilter == "" {
		return true
	}
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return false
	}
	for _, s := range rs.state.Sessions {
		if s.Host == "" && s.SessionID == sid && matchesSessionFilter(rs.sessionFilter, s.SessionID, s.Label) {
			return true
		}
	}
	if len(rs.state.Sessions) == 0 {
		return matchesSessionFilter(rs.sessionFilter, sid, "")
	}
	return false
}

// MatchesIsolatedTarget reports whether a deep link targeting blockID and/or sessionID
// belongs to this RexService's isolated --session filter.
func (rs *RexService) MatchesIsolatedTarget(blockID, sessionID string) bool {
	if rs == nil {
		return false
	}
	targetBlock := strings.TrimSpace(blockID)
	targetSession := strings.TrimSpace(sessionID)
	if targetBlock == "" && targetSession == "" {
		return false
	}

	checkCached := func() (matched bool, active bool) {
		rs.mu.RLock()
		defer rs.mu.RUnlock()
		filter := strings.TrimSpace(rs.sessionFilter)
		if filter == "" {
			return false, false
		}
		if targetSession != "" && matchesSessionFilter(filter, targetSession, "") {
			return true, true
		}
		for _, sess := range rs.state.Sessions {
			if sess.Host != "" || !matchesSessionFilter(filter, sess.SessionID, sess.Label) {
				continue
			}
			if targetSession != "" && sess.SessionID == targetSession {
				return true, true
			}
			if targetBlock != "" {
				for _, b := range sess.Blocks {
					if b.BlockID == targetBlock {
						return true, true
					}
				}
			}
		}
		return false, true
	}

	matched, active := checkCached()
	if !active || matched {
		return matched
	}

	// Not found in cached state (e.g. newly created block or startup race): perform one
	// quick bounded refresh before deciding.
	if rs.isRunning() {
		ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
		rs.refreshInternal(ctx)
		cancel()
		matched, _ = checkCached()
	}
	return matched
}

// GetDemoPreset returns the active demo workspace preset, or nil in normal mode.
func (rs *RexService) GetDemoPreset() *DemoPresetState {
	rs.mu.RLock()
	demo := rs.demo
	rs.mu.RUnlock()
	if demo == nil {
		return nil
	}
	return demo.PresetState()
}

func (rs *RexService) setLoupeURLHandler(fn func(rawURL, host, sessionID, blockID string)) {
	rs.mu.Lock()
	rs.onLoupeURL = fn
	rs.mu.Unlock()
}

func (rs *RexService) isRunning() bool {
	rs.mu.RLock()
	defer rs.mu.RUnlock()
	return rs.runCtx != nil && rs.runCtx.Err() == nil
}

func (rs *RexService) hasCompletedInitialRefresh() bool {
	select {
	case <-rs.initialRefreshDone:
		return true
	default:
		return false
	}
}

func (rs *RexService) waitInitialRefresh(timeout time.Duration) {
	if !rs.isRunning() {
		return
	}
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case <-rs.initialRefreshDone:
	case <-timer.C:
	}
}

// findBlock searches tracked Rex sessions (local and remote) for a matching block ID.
// If host or sessionID are non-empty, they narrow the match.
func (rs *RexService) findBlock(host string, sessionID string, blockID string) (string, string, RexBlock, bool) {
	targetBlock := strings.TrimSpace(blockID)
	if targetBlock == "" {
		return "", "", RexBlock{}, false
	}
	targetHost := strings.TrimSpace(host)
	targetSession := strings.TrimSpace(sessionID)

	rs.mu.RLock()
	defer rs.mu.RUnlock()

	// First pass: respect host and sessionID hints if given.
	for _, sess := range rs.state.Sessions {
		if targetHost != "" && sess.Host != targetHost {
			continue
		}
		if targetSession != "" && sess.SessionID != targetSession {
			continue
		}
		for _, b := range sess.Blocks {
			if b.BlockID == targetBlock {
				resolvedHost := b.Host
				if resolvedHost == "" {
					resolvedHost = sess.Host
				}
				return resolvedHost, sess.SessionID, b, true
			}
		}
	}

	// Second pass: if sessionID hint didn't match (e.g. stale), match by host + blockID.
	if targetSession != "" {
		for _, sess := range rs.state.Sessions {
			if targetHost != "" && sess.Host != targetHost {
				continue
			}
			for _, b := range sess.Blocks {
				if b.BlockID == targetBlock {
					resolvedHost := b.Host
					if resolvedHost == "" {
						resolvedHost = sess.Host
					}
					return resolvedHost, sess.SessionID, b, true
				}
			}
		}
	}

	return "", "", RexBlock{}, false
}

// findSessionLabel returns the display label for a tracked Rex session on host.
func (rs *RexService) findSessionLabel(host string, sessionID string) string {
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return ""
	}
	targetHost := strings.TrimSpace(host)
	rs.mu.RLock()
	defer rs.mu.RUnlock()
	for _, sess := range rs.state.Sessions {
		if sess.Host == targetHost && sess.SessionID == sid {
			return strings.TrimSpace(sess.Label)
		}
	}
	return ""
}

// findMatchingRoot returns the most specific tracked Rex root containing filePath on host.
func (rs *RexService) findMatchingRoot(host string, filePath string) string {
	if strings.TrimSpace(filePath) == "" {
		return ""
	}
	rs.mu.RLock()
	defer rs.mu.RUnlock()

	best := ""
	for _, sess := range rs.state.Sessions {
		if sess.Host != host {
			continue
		}
		for _, r := range sess.Roots {
			if host != "" {
				if _, ok := relativeWithinRemoteRoot(r.Path, filePath); ok {
					if len(r.Path) > len(best) {
						best = r.Path
					}
				}
			} else {
				normRoot := normalizePathForCompare(r.Path)
				normFile := normalizePathForCompare(filePath)
				if normFile == normRoot || strings.HasPrefix(normFile, normRoot+string(filepath.Separator)) {
					if len(r.Path) > len(best) {
						best = r.Path
					}
				}
			}
		}
	}
	return best
}

func (rs *RexService) ServiceStartup(ctx context.Context, _ application.ServiceOptions) error {
	runCtx, cancel := context.WithCancel(ctx)

	hidden := make(map[string]struct{})
	if rs.settings != nil {
		for _, h := range rs.settings.GetSettings().HiddenRemoteHosts {
			trimmed := strings.TrimSpace(h)
			if trimmed != "" {
				hidden[trimmed] = struct{}{}
			}
		}
	}

	rs.mu.Lock()
	rs.runCtx = runCtx
	rs.cancel = cancel
	rs.hiddenHosts = hidden
	demo := rs.demo
	if demo != nil {
		rs.rexBin = ""
		rs.mu.Unlock()
		demoState := demo.BuildState(rs.registry, hidden)
		rs.setStateAndEmit(demoState)
		rs.initialRefreshOnce.Do(func() {
			close(rs.initialRefreshDone)
		})
		return nil
	}
	rs.rexBin = findRexBinaryOS()
	rs.state.RexFound = rs.rexBin != ""
	rs.state.RexPath = rs.rexBin
	if rs.rexBin == "" {
		rs.state.Connecting = false
		rs.state.Error = "rex CLI not found on PATH"
	} else {
		rs.state.Connecting = true
	}
	rs.mu.Unlock()

	// Do initial query in background so window opens instantaneously. The query must be
	// bounded: if any rex call wedges, the UI would otherwise sit on "Connecting to Rex..."
	// forever because Connecting is only cleared when refreshInternal returns.
	go func() {
		initCtx, initCancel := context.WithTimeout(runCtx, 10*time.Second)
		rs.refreshInternal(initCtx)
		initCancel()
		rs.initialRefreshOnce.Do(func() {
			close(rs.initialRefreshDone)
		})
		rs.streamEventsLoop(runCtx)
	}()

	return nil
}

func (rs *RexService) ServiceShutdown() error {
	rs.mu.Lock()
	cancel := rs.cancel
	demo := rs.demo
	for label, stop := range rs.remoteStreams {
		stop()
		delete(rs.remoteStreams, label)
	}
	rs.mu.Unlock()

	rs.refreshMu.Lock()
	if rs.refreshTimer != nil {
		rs.refreshTimer.Stop()
	}
	rs.refreshMu.Unlock()

	if cancel != nil {
		cancel()
	}
	if demo != nil {
		demo.Cleanup()
	}
	return nil
}

func (rs *RexService) GetRexBinary() string {
	rs.mu.RLock()
	if rs.demo != nil {
		rs.mu.RUnlock()
		return ""
	}
	rexBin := rs.rexBin
	rs.mu.RUnlock()
	if rexBin != "" {
		return rexBin
	}
	found := findRexBinaryOS()
	if found != "" {
		rs.mu.Lock()
		rs.rexBin = found
		rs.state.RexFound = true
		rs.state.RexPath = found
		rs.mu.Unlock()
	}
	return found
}

// IsRemoteHostAllowed returns true iff host is a known, currently visible (not hidden) remote host.
func (rs *RexService) IsRemoteHostAllowed(host string) bool {
	if strings.TrimSpace(host) == "" {
		return false
	}
	rs.mu.RLock()
	defer rs.mu.RUnlock()
	if rs.noRemotes || rs.sessionFilter != "" {
		return false
	}
	if _, hidden := rs.hiddenHosts[host]; hidden {
		return false
	}
	for _, h := range rs.state.Hosts {
		if h.Label == host && h.Enabled {
			return true
		}
	}
	return false
}

func (rs *RexService) GetState() RexState {
	rs.mu.RLock()
	defer rs.mu.RUnlock()
	return cloneRexState(rs.state)
}

func (rs *RexService) Refresh() RexState {
	rs.mu.Lock()
	demo := rs.demo
	if demo != nil {
		hidden := make(map[string]struct{}, len(rs.hiddenHosts))
		for k := range rs.hiddenHosts {
			hidden[k] = struct{}{}
		}
		rs.mu.Unlock()
		return rs.setStateAndEmit(demo.BuildState(rs.registry, hidden))
	}
	if rs.rexBin == "" {
		rs.rexBin = findRexBinaryOS()
	}
	rs.mu.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	return rs.refreshInternal(ctx)
}

// SetHiddenRemoteHosts updates the list of hidden remote host labels, stops event streams
// for hidden hosts, starts streams for newly shown hosts, and refreshes Rex state.
func (rs *RexService) SetHiddenRemoteHosts(hosts []string) RexState {
	cleaned := sanitizeStringSlice(hosts)
	nextHidden := make(map[string]struct{}, len(cleaned))
	for _, h := range cleaned {
		nextHidden[h] = struct{}{}
	}

	rs.mu.Lock()
	rs.hiddenHosts = nextHidden
	rs.refreshGen++
	// Immediately stop streams for any host now hidden.
	for label, stop := range rs.remoteStreams {
		if _, hidden := nextHidden[label]; hidden {
			stop()
			delete(rs.remoteStreams, label)
		}
	}
	// Immediately clear hidden hosts' sessions and Connecting/Connected state.
	if len(rs.state.Hosts) > 0 {
		updatedHosts := make([]RexHost, len(rs.state.Hosts))
		copy(updatedHosts, rs.state.Hosts)
		for i := range updatedHosts {
			if _, hidden := nextHidden[updatedHosts[i].Label]; hidden {
				updatedHosts[i].Enabled = false
				updatedHosts[i].Connecting = false
				updatedHosts[i].Connected = false
				updatedHosts[i].Error = ""
			}
		}
		rs.state.Hosts = updatedHosts
	}
	if len(rs.state.Sessions) > 0 {
		filtered := make([]RexSession, 0, len(rs.state.Sessions))
		for _, s := range rs.state.Sessions {
			if s.Host != "" {
				if _, hidden := nextHidden[s.Host]; hidden {
					continue
				}
			}
			filtered = append(filtered, s)
		}
		rs.state.Sessions = filtered
	}
	rs.mu.Unlock()

	return rs.Refresh()
}

// SendToBlock sends text to a Rex terminal block's input without pressing Enter.
func (rs *RexService) SendToBlock(host string, sessionID string, blockID string, text string) error {
	if strings.TrimSpace(text) == "" {
		return errors.New("text is empty")
	}
	if strings.TrimSpace(blockID) == "" {
		return errors.New("no target Rex block selected")
	}
	if host != "" && !rs.IsRemoteHostAllowed(host) {
		return fmt.Errorf("remote host %q is disabled or unknown", host)
	}

	rs.mu.RLock()
	isDemo := rs.demo != nil
	rs.mu.RUnlock()
	if isDemo {
		return nil
	}

	rexBin := rs.GetRexBinary()
	if rexBin == "" {
		return errors.New("rex CLI not found")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()

	args := rexArgs(host, "send")
	if sessionID != "" {
		args = append(args, "-s", sessionID)
	}
	args = append(args, "-b", blockID)

	cmd := exec.CommandContext(ctx, rexBin, args...)
	hideCmdWindow(cmd)
	// Pass text via stdin so Rex sends it verbatim without newline and without CLI arg escaping issues.
	cmd.Stdin = strings.NewReader(text)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr

	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg != "" {
			return fmt.Errorf("rex send failed: %s", msg)
		}
		return fmt.Errorf("rex send failed: %w", err)
	}
	return nil
}

// OpenInRex opens a new terminal pane in an existing Rex session (when sessionID is non-empty)
// or creates a new Rex session (when sessionID is empty) starting in cwd.
func (rs *RexService) OpenInRex(host string, sessionID string, cwd string) error {
	host = strings.TrimSpace(host)
	sessionID = strings.TrimSpace(sessionID)
	cwd = strings.TrimSpace(cwd)
	if cwd == "" {
		return errors.New("folder path is empty")
	}
	if host != "" && !rs.IsRemoteHostAllowed(host) {
		return fmt.Errorf("remote host %q is disabled or unknown", host)
	}

	rs.mu.RLock()
	isDemo := rs.demo != nil
	rs.mu.RUnlock()
	if isDemo {
		return nil
	}

	rexBin := rs.GetRexBinary()
	if rexBin == "" {
		return errors.New("rex CLI not found")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()

	targetSessionID := sessionID
	if sessionID != "" {
		args := rexArgs(host, "split", "-s", sessionID, "--cwd", cwd)
		_, stderrMsg, err := runRexCmdWithStderr(ctx, rexBin, args...)
		if err != nil {
			// Fallback to opening a new window/tab in the session if it has no active block to split.
			fallbackArgs := rexArgs(host, "window", "new", "-s", sessionID, "--cwd", cwd)
			_, fallbackStderr, fallbackErr := runRexCmdWithStderr(ctx, rexBin, fallbackArgs...)
			if fallbackErr != nil {
				msg := strings.TrimSpace(fallbackStderr)
				if msg == "" {
					msg = strings.TrimSpace(stderrMsg)
				}
				if msg != "" {
					return fmt.Errorf("rex open pane failed: %s", msg)
				}
				return fmt.Errorf("rex open pane failed: %w", fallbackErr)
			}
		}
	} else {
		args := rexArgs(host, "new", "--cwd", cwd, "--json")
		out, stderrMsg, err := runRexCmdWithStderr(ctx, rexBin, args...)
		if err != nil {
			msg := strings.TrimSpace(stderrMsg)
			if msg != "" {
				return fmt.Errorf("rex new session failed: %s", msg)
			}
			return fmt.Errorf("rex new session failed: %w", err)
		}
		targetSessionID = parseNewRexSessionID(out)
	}

	if targetSessionID != "" {
		selectCtx, selectCancel := context.WithTimeout(context.Background(), 2*time.Second)
		rs.selectSessionInAppClient(selectCtx, rexBin, host, targetSessionID)
		selectCancel()
	}

	go func() {
		rs.Refresh()
	}()
	return nil
}

func parseNewRexSessionID(out []byte) string {
	trimmed := bytes.TrimSpace(out)
	if len(trimmed) == 0 {
		return ""
	}
	var payload struct {
		SessionID string `json:"session_id"`
		ID        string `json:"id"`
		Session   *struct {
			SessionID string `json:"session_id"`
			ID        string `json:"id"`
		} `json:"session"`
	}
	if json.Unmarshal(trimmed, &payload) == nil {
		if payload.SessionID != "" {
			return payload.SessionID
		}
		if payload.ID != "" {
			return payload.ID
		}
		if payload.Session != nil {
			if payload.Session.SessionID != "" {
				return payload.Session.SessionID
			}
			if payload.Session.ID != "" {
				return payload.Session.ID
			}
		}
	}
	firstLine := strings.TrimSpace(strings.Split(string(trimmed), "\n")[0])
	if strings.HasPrefix(firstLine, "session:") {
		return firstLine
	}
	return ""
}

func (rs *RexService) selectSessionInAppClient(ctx context.Context, rexBin string, host string, sessionID string) {
	out, err := runRexCmd(ctx, rexBin, rexArgs(host, "client", "ls", "--json")...)
	if err != nil {
		return
	}
	var resp struct {
		Clients []struct {
			ClientID        string `json:"client_id"`
			ConnectionState string `json:"connection_state"`
			Info            struct {
				Kind string `json:"kind"`
			} `json:"info"`
		} `json:"clients"`
	}
	if json.Unmarshal(out, &resp) != nil {
		return
	}
	for _, c := range resp.Clients {
		if c.ClientID == "" || c.Info.Kind != "app" || c.ConnectionState != "connected" {
			continue
		}
		_, _ = runRexCmd(ctx, rexBin, rexArgs(host, "-C", c.ClientID, "do", "session.select", "session_id="+sessionID)...)
		return
	}
}

func (rs *RexService) scheduleRefresh(ctx context.Context) {
	rs.refreshMu.Lock()
	defer rs.refreshMu.Unlock()
	if rs.refreshTimer != nil {
		rs.refreshTimer.Stop()
	}
	rs.refreshTimer = time.AfterFunc(180*time.Millisecond, func() {
		if ctx.Err() != nil {
			return
		}
		qCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		rs.refreshInternal(qCtx)
	})
}

func (rs *RexService) streamEventsLoop(ctx context.Context) {
	backoff := 2 * time.Second
	for {
		if ctx.Err() != nil {
			return
		}

		rexBin := rs.GetRexBinary()
		if rexBin == "" {
			select {
			case <-ctx.Done():
				return
			case <-time.After(5 * time.Second):
				continue
			}
		}

		connectedOnce := rs.runEventStream(ctx, rexBin, "")
		if ctx.Err() != nil {
			return
		}

		if connectedOnce {
			backoff = 2 * time.Second
		} else if backoff < 6*time.Second {
			backoff += time.Second
		}

		// Refresh state to reflect disconnect or reconnect.
		qCtx, cancel := context.WithTimeout(ctx, 6*time.Second)
		rs.refreshInternal(qCtx)
		cancel()

		select {
		case <-ctx.Done():
			return
		case <-time.After(backoff):
		}
	}
}

func (rs *RexService) streamRemoteEventsLoop(ctx context.Context, host string) {
	backoff := 3 * time.Second
	for {
		if ctx.Err() != nil {
			return
		}

		rexBin := rs.GetRexBinary()
		if rexBin == "" {
			select {
			case <-ctx.Done():
				return
			case <-time.After(5 * time.Second):
				continue
			}
		}

		connectedOnce := rs.runEventStream(ctx, rexBin, host)
		if ctx.Err() != nil {
			return
		}

		if connectedOnce {
			backoff = 3 * time.Second
			rs.scheduleRefresh(ctx)
		} else if backoff < 15*time.Second {
			backoff += 2 * time.Second
		}

		select {
		case <-ctx.Done():
			return
		case <-time.After(backoff):
		}
	}
}

func (rs *RexService) syncRemoteStreams(hosts []RexHost) {
	rs.mu.Lock()
	defer rs.mu.Unlock()

	if rs.runCtx == nil || rs.runCtx.Err() != nil {
		return
	}

	desired := make(map[string]struct{}, len(hosts))
	if !rs.noRemotes && rs.sessionFilter == "" {
		for _, h := range hosts {
			if h.Label != "" && h.Enabled {
				if _, hidden := rs.hiddenHosts[h.Label]; !hidden {
					desired[h.Label] = struct{}{}
				}
			}
		}
	}

	// Stop streams for hosts that are now hidden or no longer configured.
	for label, stop := range rs.remoteStreams {
		if _, ok := desired[label]; !ok {
			stop()
			delete(rs.remoteStreams, label)
		}
	}

	// Start streams for newly enabled hosts.
	for label := range desired {
		if _, running := rs.remoteStreams[label]; running {
			continue
		}
		hCtx, hCancel := context.WithCancel(rs.runCtx)
		rs.remoteStreams[label] = hCancel
		go rs.streamRemoteEventsLoop(hCtx, label)
	}
}

func (rs *RexService) runEventStream(ctx context.Context, rexBin string, host string) bool {
	args := rexArgs(host, "events", "--all", "--json")
	cmd := exec.CommandContext(ctx, rexBin, args...)
	hideCmdWindow(cmd)

	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return false
	}
	if err := cmd.Start(); err != nil {
		return false
	}

	gotEvent := false
	scanner := bufio.NewScanner(stdout)
	// Allow large JSON lines (up to 2MB) for verbose events.
	scanner.Buffer(make([]byte, 64*1024), 2*1024*1024)

	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		gotEvent = true
		if rs.handleEventLine(host, line) {
			rs.scheduleRefresh(ctx)
		}
	}

	_ = cmd.Wait()
	return gotEvent
}

func (rs *RexService) handleEventLine(host string, line string) bool {
	if rawURL, sessionID, blockID, ok := extractLoupeURLClickedEvent(line); ok {
		rs.mu.RLock()
		handler := rs.onLoupeURL
		allowed := rs.isSessionAllowedLocked(host, sessionID)
		rs.mu.RUnlock()
		if allowed && handler != nil {
			go handler(rawURL, host, sessionID, blockID)
		}
		return false
	}
	return rs.isRelevantEvent(line)
}

// extractLoupeURLClickedEvent detects Rex `block_event` notifications with `name == "url_clicked"`
// (or `"terminal.url_clicked"`) whose payload contains a `loupe://` URL.
func extractLoupeURLClickedEvent(line string) (rawURL string, sessionID string, blockID string, ok bool) {
	var raw rexRawEvent
	if err := json.Unmarshal([]byte(line), &raw); err != nil {
		return "", "", "", false
	}
	if raw.Type != "session_event" {
		return "", "", "", false
	}
	var se rexSessionEventPayload
	if err := json.Unmarshal(raw.Payload, &se); err != nil {
		return "", "", "", false
	}
	if se.Event.Type != "block_event" {
		return "", "", "", false
	}
	var be rexBlockEventPayload
	if err := json.Unmarshal(se.Event.Payload, &be); err != nil {
		return "", "", "", false
	}
	if be.Name != "url_clicked" && be.Name != "terminal.url_clicked" {
		return "", "", "", false
	}

	candidate := extractURLFromEventPayload(be.Payload)
	if candidate == "" || !strings.HasPrefix(strings.ToLower(candidate), "loupe://") {
		return "", "", "", false
	}
	return candidate, strings.TrimSpace(se.SessionID), strings.TrimSpace(be.BlockID), true
}

func extractURLFromEventPayload(payload json.RawMessage) string {
	trimmed := bytes.TrimSpace(payload)
	if len(trimmed) == 0 {
		return ""
	}
	var direct string
	if err := json.Unmarshal(trimmed, &direct); err == nil {
		return strings.TrimSpace(direct)
	}
	var obj map[string]any
	if err := json.Unmarshal(trimmed, &obj); err != nil {
		return ""
	}
	for _, key := range []string{"url", "uri", "href", "URL", "URI"} {
		if val, exists := obj[key]; exists {
			if s, isStr := val.(string); isStr && strings.TrimSpace(s) != "" {
				return strings.TrimSpace(s)
			}
		}
	}
	return ""
}

func (rs *RexService) isRelevantEvent(line string) bool {
	var raw rexRawEvent
	if err := json.Unmarshal([]byte(line), &raw); err != nil {
		return false
	}

	switch raw.Type {
	case "session_created", "session_destroyed", "session_moved":
		return true
	case "session_event":
		var se rexSessionEventPayload
		if err := json.Unmarshal(raw.Payload, &se); err != nil {
			return false
		}
		switch se.Event.Type {
		case "session_label_changed", "session_view_changed", "focus_changed",
			"block_created", "block_closed",
			"window_created", "window_closed", "window_label_changed", "active_window_changed":
			return true
		case "block_event":
			var be rexBlockEventPayload
			if err := json.Unmarshal(se.Event.Payload, &be); err != nil {
				return false
			}
			switch be.Name {
			case "pwd_changed", "process_changed", "title_changed", "program_status_changed", "focus_changed":
				return true
			}
		}
	}
	return false
}

func (rs *RexService) copyHiddenHosts() map[string]struct{} {
	rs.mu.RLock()
	defer rs.mu.RUnlock()
	out := make(map[string]struct{}, len(rs.hiddenHosts))
	for k := range rs.hiddenHosts {
		out[k] = struct{}{}
	}
	return out
}

// parseRexHostsJSON parses `rex --autostart=false hosts --json` into RexHost entries.
// Hosts are enabled (shown) by default unless their label appears in hiddenSet.
func parseRexHostsJSON(data []byte, hiddenSet map[string]struct{}) ([]RexHost, error) {
	var resp rexHostsResponse
	if err := json.Unmarshal(data, &resp); err != nil {
		return nil, err
	}
	hosts := make([]RexHost, 0, len(resp.Hosts))
	seen := make(map[string]struct{}, len(resp.Hosts))
	for _, item := range resp.Hosts {
		label := strings.TrimSpace(item.Host.Label)
		if label == "" {
			continue
		}
		if _, dup := seen[label]; dup {
			continue
		}
		seen[label] = struct{}{}
		endpoints := item.Host.Endpoints
		if endpoints == nil {
			endpoints = []string{}
		}
		_, hidden := hiddenSet[label]
		hosts = append(hosts, RexHost{
			ID:        item.Host.ID,
			Label:     label,
			Endpoints: endpoints,
			Enabled:   !hidden,
		})
	}
	return hosts, nil
}

func cloneRexState(s RexState) RexState {
	out := s
	if s.Hosts != nil {
		out.Hosts = make([]RexHost, len(s.Hosts))
		copy(out.Hosts, s.Hosts)
	} else {
		out.Hosts = []RexHost{}
	}
	if s.Sessions != nil {
		out.Sessions = make([]RexSession, len(s.Sessions))
		copy(out.Sessions, s.Sessions)
	} else {
		out.Sessions = []RexSession{}
	}
	return out
}

func (rs *RexService) refreshInternal(ctx context.Context) RexState {
	rs.mu.RLock()
	rexBin := rs.rexBin
	sessionFilter := rs.sessionFilter
	noRemotes := rs.noRemotes || sessionFilter != ""
	rs.mu.RUnlock()

	if rexBin == "" {
		nextState := RexState{
			Connecting:       false,
			RexFound:         false,
			RexPath:          "",
			Error:            "rex CLI not found on PATH",
			OS:               osName(),
			FileManagerLabel: fileManagerLabel(),
			Sessions:         []RexSession{},
			Hosts:            []RexHost{},
		}
		snap := rs.setStateAndEmit(nextState)
		rs.initialRefreshOnce.Do(func() {
			close(rs.initialRefreshDone)
		})
		return snap
	}

	hiddenSet := rs.copyHiddenHosts()

	// Phase 1: Fast local sessions + local host registry in parallel (never waits on remote hosts).
	var (
		localSessions []RexSession
		localErr      string
		localConn     bool
		hosts         []RexHost
	)

	var topWg sync.WaitGroup
	topWg.Add(1)

	go func() {
		defer topWg.Done()
		lsCtx, lsCancel := context.WithTimeout(ctx, 5*time.Second)
		lsOut, err := runRexCmd(lsCtx, rexBin, rexArgs("", "ls", "--json")...)
		timedOut := errors.Is(lsCtx.Err(), context.DeadlineExceeded)
		lsCancel()
		if err != nil {
			localConn = false
			if timedOut {
				localErr = "Rex CLI timed out"
			} else {
				localErr = "Rex server not running"
			}
			return
		}
		var listResp rexListResponse
		if err := json.Unmarshal(lsOut, &listResp); err != nil {
			localConn = false
			localErr = "Unable to parse Rex sessions"
			return
		}
		localConn = true
		if sessionFilter != "" {
			filteredResp := rexListResponse{}
			for _, s := range listResp.Sessions {
				if matchesSessionFilter(sessionFilter, s.SessionID, s.Label) {
					filteredResp.Sessions = append(filteredResp.Sessions, s)
				}
			}
			listResp = filteredResp
		}
		localSessions = filterRexSessions(rs.inspectSessionList(ctx, rexBin, "", listResp), sessionFilter)
	}()

	if !noRemotes {
		topWg.Add(1)
		go func() {
			defer topWg.Done()
			hostsCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
			defer cancel()
			hostsOut, err := runRexCmd(hostsCtx, rexBin, "--autostart=false", "hosts", "--json")
			if err != nil {
				return
			}
			if parsed, parseErr := parseRexHostsJSON(hostsOut, hiddenSet); parseErr == nil {
				hosts = parsed
			}
		}()
	}

	topWg.Wait()

	if noRemotes || hosts == nil {
		hosts = []RexHost{}
	}

	// Merge Phase 1 local results with preserved remote host/session state so local refreshes
	// never cause remote sessions to flicker out while Phase 2 async probes run.
	rs.mu.Lock()
	prevHostByLabel := make(map[string]RexHost, len(rs.state.Hosts))
	for _, h := range rs.state.Hosts {
		prevHostByLabel[h.Label] = h
	}
	prevRemoteSessionsByHost := make(map[string][]RexSession)
	for _, s := range rs.state.Sessions {
		if s.Host != "" {
			prevRemoteSessionsByHost[s.Host] = append(prevRemoteSessionsByHost[s.Host], s)
		}
	}

	hostsToProbe := make([]string, 0, len(hosts))
	for i := range hosts {
		_, hidden := rs.hiddenHosts[hosts[i].Label]
		hosts[i].Enabled = !hidden
		if !hosts[i].Enabled {
			hosts[i].Connecting = false
			hosts[i].Connected = false
			hosts[i].Error = ""
			continue
		}
		hostsToProbe = append(hostsToProbe, hosts[i].Label)
		if prev, ok := prevHostByLabel[hosts[i].Label]; ok && prev.Connected {
			hosts[i].Connected = true
			hosts[i].Error = prev.Error
			hosts[i].Connecting = false
		} else {
			hosts[i].Connected = false
			hosts[i].Error = ""
			hosts[i].Connecting = true
		}
	}

	allSessions := make([]RexSession, 0, len(localSessions))
	allSessions = append(allSessions, localSessions...)
	for _, h := range hosts {
		if !h.Enabled {
			continue
		}
		if prevSess, ok := prevRemoteSessionsByHost[h.Label]; ok {
			allSessions = append(allSessions, prevSess...)
		}
	}

	nextState := RexState{
		Connecting:       false,
		Connected:        localConn,
		RexFound:         true,
		RexPath:          rexBin,
		Error:            localErr,
		Sessions:         allSessions,
		Hosts:            hosts,
		OS:               osName(),
		FileManagerLabel: fileManagerLabel(),
	}

	rs.refreshGen++
	gen := rs.refreshGen
	rs.state = cloneRexState(nextState)
	snapshot := cloneRexState(rs.state)
	app := rs.app
	probeBaseCtx := rs.runCtx
	if probeBaseCtx == nil {
		probeBaseCtx = context.Background()
	}
	rs.mu.Unlock()

	if app != nil {
		app.Event.Emit("rex:state-changed", snapshot)
	}
	rs.initialRefreshOnce.Do(func() {
		close(rs.initialRefreshDone)
	})
	rs.syncRemoteStreams(snapshot.Hosts)

	// Phase 2: Probe each enabled remote host asynchronously without blocking startup or Refresh().
	if probeBaseCtx.Err() == nil {
		for _, label := range hostsToProbe {
			go rs.probeRemoteHost(probeBaseCtx, gen, rexBin, label)
		}
	}

	return snapshot
}

func (rs *RexService) probeRemoteHost(baseCtx context.Context, gen uint64, rexBin string, label string) {
	if baseCtx.Err() != nil {
		return
	}
	hCtx, cancel := context.WithTimeout(baseCtx, 4*time.Second)
	defer cancel()

	lsOut, stderrMsg, err := runRexCmdWithStderr(hCtx, rexBin, rexArgs(label, "ls", "--json")...)
	if err != nil {
		errMsg := stderrMsg
		if errMsg == "" {
			errMsg = "Host unreachable"
		}
		rs.applyRemoteHostResult(gen, label, false, errMsg, nil)
		return
	}

	var listResp rexListResponse
	if err := json.Unmarshal(lsOut, &listResp); err != nil {
		rs.applyRemoteHostResult(gen, label, false, "Unable to parse remote sessions", nil)
		return
	}

	remoteSessions := rs.inspectSessionList(hCtx, rexBin, label, listResp)
	rs.applyRemoteHostResult(gen, label, true, "", remoteSessions)
}

// applyRemoteHostResult merges a single async remote host probe into rs.state if its
// refreshGen is still current and the host has not been hidden. It preserves all local
// sessions and all other remote hosts' sessions in clean (local, then hosts-list) order.
func (rs *RexService) applyRemoteHostResult(gen uint64, hostLabel string, connected bool, errMsg string, sessions []RexSession) (RexState, bool) {
	rs.mu.Lock()
	if rs.refreshGen != gen {
		rs.mu.Unlock()
		return RexState{}, false
	}
	if _, hidden := rs.hiddenHosts[hostLabel]; hidden {
		rs.mu.Unlock()
		return RexState{}, false
	}

	hostIdx := -1
	for i, h := range rs.state.Hosts {
		if h.Label == hostLabel {
			hostIdx = i
			break
		}
	}
	if hostIdx == -1 || !rs.state.Hosts[hostIdx].Enabled {
		rs.mu.Unlock()
		return RexState{}, false
	}

	updatedHosts := make([]RexHost, len(rs.state.Hosts))
	copy(updatedHosts, rs.state.Hosts)
	updatedHosts[hostIdx].Connecting = false
	updatedHosts[hostIdx].Connected = connected
	if connected {
		updatedHosts[hostIdx].Error = ""
	} else {
		updatedHosts[hostIdx].Error = errMsg
	}

	localSessions := make([]RexSession, 0)
	otherRemoteByHost := make(map[string][]RexSession)
	for _, s := range rs.state.Sessions {
		if s.Host == "" {
			localSessions = append(localSessions, s)
		} else if s.Host != hostLabel {
			otherRemoteByHost[s.Host] = append(otherRemoteByHost[s.Host], s)
		}
	}

	updatedSessions := make([]RexSession, 0, len(localSessions)+len(sessions))
	updatedSessions = append(updatedSessions, localSessions...)
	for _, h := range updatedHosts {
		if !h.Enabled {
			continue
		}
		if h.Label == hostLabel {
			if connected && len(sessions) > 0 {
				updatedSessions = append(updatedSessions, sessions...)
			}
		} else if existing, ok := otherRemoteByHost[h.Label]; ok {
			updatedSessions = append(updatedSessions, existing...)
		}
	}

	rs.state.Hosts = updatedHosts
	rs.state.Sessions = updatedSessions
	snapshot := cloneRexState(rs.state)
	app := rs.app
	rs.mu.Unlock()

	if app != nil {
		app.Event.Emit("rex:state-changed", snapshot)
	}
	return snapshot, true
}

func (rs *RexService) inspectSessionList(ctx context.Context, rexBin string, host string, listResp rexListResponse) []RexSession {
	sessions := make([]RexSession, len(listResp.Sessions))
	var wg sync.WaitGroup
	for i, s := range listResp.Sessions {
		wg.Add(1)
		go func(idx int, sessionID, label string) {
			defer wg.Done()
			sessions[idx] = rs.inspectSession(ctx, rexBin, host, sessionID, label)
		}(i, s.SessionID, s.Label)
	}
	wg.Wait()
	return sessions
}

func (rs *RexService) inspectSession(ctx context.Context, rexBin, host, sessionID, fallbackLabel string) RexSession {
	sess := RexSession{
		Host:      host,
		SessionID: sessionID,
		Label:     fallbackLabel,
		Blocks:    []RexBlock{},
		Roots:     []RexRoot{},
	}

	winCtx, winCancel := context.WithTimeout(ctx, 4*time.Second)
	out, err := runRexCmd(winCtx, rexBin, rexArgs(host, "window", "ls", "-s", sessionID, "--json")...)
	winCancel()
	if err != nil {
		return sess
	}

	var winResp rexWindowListResponse
	if err := json.Unmarshal(out, &winResp); err != nil {
		return sess
	}

	if winResp.Label != "" {
		sess.Label = winResp.Label
	}
	sess.ActiveWindowID = winResp.ActiveWindowID

	type rawBlockItem struct {
		blockID     string
		label       string
		windowID    string
		windowLabel string
		creatorName string
		flavor      string
		focused     bool
	}

	var items []rawBlockItem
	seenBlocks := make(map[string]struct{})
	for _, w := range winResp.Windows {
		isActiveWin := w.WindowID == winResp.ActiveWindowID || winResp.ActiveWindowID == ""
		if isActiveWin && w.FocusedBlockID != "" && sess.FocusedBlockID == "" {
			sess.FocusedBlockID = w.FocusedBlockID
		}
		for _, layer := range w.Layers {
			for _, b := range layer.Blocks {
				if _, dup := seenBlocks[b.BlockID]; dup {
					continue
				}
				seenBlocks[b.BlockID] = struct{}{}
				isFocused := b.BlockID == w.FocusedBlockID && isActiveWin
				items = append(items, rawBlockItem{
					blockID:     b.BlockID,
					label:       b.Label,
					windowID:    w.WindowID,
					windowLabel: w.Label,
					creatorName: b.CreatorName,
					flavor:      b.Flavor,
					focused:     isFocused,
				})
			}
		}
	}

	blocks := make([]RexBlock, len(items))
	var wg sync.WaitGroup
	for i, item := range items {
		blocks[i] = RexBlock{
			Host:        host,
			BlockID:     item.blockID,
			Label:       item.label,
			WindowID:    item.windowID,
			WindowLabel: item.windowLabel,
			CreatorName: item.creatorName,
			Flavor:      item.flavor,
			Focused:     item.focused,
		}
		if item.creatorName == "com.superlogical.terminal" {
			wg.Add(1)
			go func(idx int, bID, bLabel string) {
				defer wg.Done()
				cwd, procName, title, app := rs.fetchTerminalMeta(ctx, rexBin, host, sessionID, bID, bLabel)
				blocks[idx].CWD = cwd
				blocks[idx].ProcessName = procName
				blocks[idx].Title = title
				blocks[idx].App = app
			}(i, item.blockID, item.label)
		}
	}
	wg.Wait()

	// Fallback focused block if active window had none.
	if sess.FocusedBlockID == "" && len(blocks) > 0 {
		for _, b := range blocks {
			if b.CreatorName == "com.superlogical.terminal" {
				sess.FocusedBlockID = b.BlockID
				break
			}
		}
	}

	sess.Blocks = blocks
	sess.Roots = rs.dedupeSessionRoots(host, sessionID, blocks)
	return sess
}

func (rs *RexService) fetchTerminalMeta(ctx context.Context, rexBin, host, sessionID, blockID, blockLabel string) (string, string, string, string) {
	isRemote := host != ""

	parsePWD := func(raw string) string {
		if isRemote {
			return cleanRemotePath(raw)
		}
		return parseRexPWD(raw)
	}

	var (
		procResp   *rexProcessResponse
		pwdResp    *rexPwdResponse
		titleResp  *rexTitleResponse
		progStatus *rexProgramStatusResponse
	)

	callTimeout := 2500 * time.Millisecond
	var wg sync.WaitGroup
	wg.Add(4)

	// 1. Process info (foreground/child process name + cwd)
	go func() {
		defer wg.Done()
		cCtx, cancel := context.WithTimeout(ctx, callTimeout)
		defer cancel()
		if out, err := runRexCmd(cCtx, rexBin, rexArgs(host, "block", "call", "-s", sessionID, "-b", blockID, "process")...); err == nil {
			var pr rexProcessResponse
			if json.Unmarshal(out, &pr) == nil {
				procResp = &pr
			}
		}
	}()

	// 2. OSC-reported pwd
	go func() {
		defer wg.Done()
		cCtx, cancel := context.WithTimeout(ctx, callTimeout)
		defer cancel()
		if out, err := runRexCmd(cCtx, rexBin, rexArgs(host, "block", "call", "-s", sessionID, "-b", blockID, "pwd")...); err == nil {
			var pr rexPwdResponse
			if json.Unmarshal(out, &pr) == nil {
				pwdResp = &pr
			}
		}
	}()

	// 3. Live OSC terminal title
	go func() {
		defer wg.Done()
		cCtx, cancel := context.WithTimeout(ctx, callTimeout)
		defer cancel()
		if out, err := runRexCmd(cCtx, rexBin, rexArgs(host, "block", "call", "-s", sessionID, "-b", blockID, "title")...); err == nil {
			var tr rexTitleResponse
			if json.Unmarshal(out, &tr) == nil {
				titleResp = &tr
			}
		}
	}()

	// 4. Live program_status records (agent identity + task message/title)
	go func() {
		defer wg.Done()
		cCtx, cancel := context.WithTimeout(ctx, callTimeout)
		defer cancel()
		if out, err := runRexCmd(cCtx, rexBin, rexArgs(host, "block", "call", "-s", sessionID, "-b", blockID, "program_status")...); err == nil {
			var ps rexProgramStatusResponse
			if json.Unmarshal(out, &ps) == nil {
				progStatus = &ps
			}
		}
	}()

	wg.Wait()

	var cwd string
	var procName string

	if procResp != nil {
		if procResp.Foreground != nil {
			procName = cleanProcessLabel(procResp.Foreground)
			if procResp.Foreground.CWD != "" {
				cwd = parsePWD(procResp.Foreground.CWD)
			}
		}
		if procName == "" && procResp.Child != nil {
			procName = cleanProcessLabel(procResp.Child)
		}
		if cwd == "" && procResp.Child != nil && procResp.Child.CWD != "" {
			cwd = parsePWD(procResp.Child.CWD)
		}
	}

	if pwdResp != nil {
		parsed := parsePWD(pwdResp.Pwd)
		if parsed != "" {
			if isRemote {
				cwd = parsed
			} else if info, statErr := os.Stat(parsed); statErr == nil && info.IsDir() {
				cwd = parsed
			} else if cwd == "" {
				cwd = parsed
			}
		}
		if procName == "" && pwdResp.Owner != nil {
			procName = stripExeSuffix(pwdResp.Owner.Name)
		}
	}

	rawTitle := ""
	if titleResp != nil {
		rawTitle = titleResp.Title
		if procName == "" && titleResp.Owner != nil {
			procName = stripExeSuffix(titleResp.Owner.Name)
		}
	}

	title, app := resolveTerminalTitleAndAppWithProcess(rawTitle, blockLabel, procName, procResp, progStatus)
	return cwd, procName, title, app
}

// resolveTerminalTitleAndApp resolves a clean live pane display title and normalized
// agent/app key from Rex's live `title`, `program_status`, block label, and process info.
func resolveTerminalTitleAndApp(rawTitle, blockLabel, procName string, progStatus *rexProgramStatusResponse) (string, string) {
	return resolveTerminalTitleAndAppWithProcess(rawTitle, blockLabel, procName, nil, progStatus)
}

func resolveTerminalTitleAndAppWithProcess(rawTitle, blockLabel, procName string, procResp *rexProcessResponse, progStatus *rexProgramStatusResponse) (string, string) {
	primaryRec := selectPrimaryProgramStatus(progStatus)

	// 1. Resolve normalized app key: prefer program_status effective_app/app,
	//    then foreground process / runtime script fallback, then process/owner name.
	app := ""
	if primaryRec != nil {
		if app == "" {
			app = normalizeAppKey(primaryRec.EffectiveApp)
		}
		if app == "" {
			app = normalizeAppKey(primaryRec.App)
		}
	}
	if app == "" {
		app = extractAgentFromProcessResponse(procResp)
	}
	if app == "" {
		app = normalizeAppKey(procName)
	}
	if app == "" && primaryRec != nil && primaryRec.Owner != nil {
		app = normalizeAppKey(primaryRec.Owner.Name)
	}
	if app == "" {
		app = "terminal"
	}

	// 2. Resolve display title with Rex-matching priority:
	//    (a) Live OSC title unless empty or raw executable path (e.g. C:\WINDOWS\system32\cmd.exe)
	trimmedRaw := strings.TrimSpace(rawTitle)
	if trimmedRaw != "" && !isRawExecutableTitle(trimmedRaw) {
		return trimmedRaw, app
	}

	//    (b) msg or title from primary program_status record
	if primaryRec != nil {
		if msg := strings.TrimSpace(primaryRec.Msg); msg != "" {
			return msg, app
		}
		if psTitle := strings.TrimSpace(primaryRec.Title); psTitle != "" {
			return psTitle, app
		}
	}

	//    (c) Non-generic block label (anything other than "shell" / "terminal" / "")
	if lbl := strings.TrimSpace(blockLabel); !isGenericBlockLabel(lbl) {
		return lbl, app
	}

	//    (d) Friendly app / process name fallback
	return friendlyAppDisplayName(app, procName), app
}

func selectPrimaryProgramStatus(ps *rexProgramStatusResponse) *rexProgramStatusRecord {
	if ps == nil || len(ps.Records) == 0 {
		return nil
	}
	pickBest := func(candidates []int) *rexProgramStatusRecord {
		if len(candidates) == 0 {
			return nil
		}
		bestIdx := candidates[0]
		bestTime, bestParsed := parseProgramStatusTime(ps.Records[bestIdx].UpdatedAt)
		for _, idx := range candidates[1:] {
			cur := ps.Records[idx]
			curTime, curParsed := parseProgramStatusTime(cur.UpdatedAt)
			if curParsed && (!bestParsed || curTime.After(bestTime)) {
				bestIdx = idx
				bestTime = curTime
				bestParsed = true
			} else if !curParsed && !bestParsed && strings.TrimSpace(cur.UpdatedAt) > strings.TrimSpace(ps.Records[bestIdx].UpdatedAt) {
				bestIdx = idx
			}
		}
		rec := ps.Records[bestIdx]
		return &rec
	}

	rootIndices := make([]int, 0, len(ps.Records))
	allIndices := make([]int, 0, len(ps.Records))
	for i, rec := range ps.Records {
		allIndices = append(allIndices, i)
		if strings.TrimSpace(rec.ID) == "" {
			rootIndices = append(rootIndices, i)
		}
	}
	if len(rootIndices) > 0 {
		return pickBest(rootIndices)
	}
	return pickBest(allIndices)
}

func parseProgramStatusTime(raw string) (time.Time, bool) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return time.Time{}, false
	}
	if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
		return t, true
	}
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return t, true
	}
	return time.Time{}, false
}

func normalizeAppKey(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	slashed := strings.ReplaceAll(s, "\\", "/")
	if strings.Contains(slashed, "/") {
		slashed = path.Base(slashed)
	}
	slashed = strings.TrimPrefix(slashed, "-")
	slashed = stripExeSuffix(slashed)
	lower := strings.ToLower(strings.TrimSpace(slashed))
	for _, ext := range []string{".cmd", ".bat", ".ps1"} {
		lower = strings.TrimSuffix(lower, ext)
	}
	switch lower {
	case "":
		return ""
	case "claude-code", "claude_code", "claude":
		return "claude-code"
	case "antigravity", "agy", "antigravity-cli", "antigravity_cli":
		return "antigravity"
	case "codex", "openai-codex", "openai_codex", "openai":
		return "codex"
	case "opencode", "open-code", "open_code", "opencode-ai":
		return "opencode"
	case "pi", "pi-coding-agent", "pi_coding_agent", "pi-agent":
		return "pi"
	case "gemini", "gemini-cli", "gemini_cli":
		return "gemini"
	case "copilot", "copilot-cli", "copilot_cli", "github-copilot", "github_copilot", "gh-copilot":
		return "copilot"
	case "aider", "aider-chat", "aider_chat":
		return "aider"
	case "amp", "amp-cli", "amp_cli", "ampcode":
		return "amp"
	case "goose", "goose-cli", "goose_cli":
		return "goose"
	case "cursor-agent", "cursor_agent", "cursor-cli", "cursor_cli":
		return "cursor-agent"
	case "cline", "cline-cli", "cline_cli":
		return "cline"
	case "droid", "factory-droid", "factory_droid":
		return "droid"
	case "kiro", "kiro-cli", "kiro_cli":
		return "kiro"
	case "pwsh", "powershell", "powershell_ise", "windows-powershell":
		return "powershell"
	case "bash", "git-bash":
		return "bash"
	case "zsh":
		return "zsh"
	case "fish":
		return "fish"
	case "cmd":
		return "cmd"
	case "sh", "dash", "ash":
		return "sh"
	case "nu", "nushell":
		return "nushell"
	case "terminal", "shell":
		return "terminal"
	default:
		return lower
	}
}

func isKnownAgentKey(key string) bool {
	switch key {
	case "claude-code", "codex", "opencode", "pi", "gemini", "copilot", "antigravity",
		"aider", "amp", "goose", "cursor-agent", "cline", "droid", "kiro":
		return true
	default:
		return false
	}
}

func isRuntimeInterpreter(raw string) bool {
	s := strings.TrimSpace(raw)
	if s == "" {
		return false
	}
	slashed := strings.ReplaceAll(s, "\\", "/")
	if strings.Contains(slashed, "/") {
		slashed = path.Base(slashed)
	}
	slashed = strings.TrimPrefix(slashed, "-")
	lower := strings.ToLower(stripExeSuffix(slashed))
	for _, ext := range []string{".cmd", ".bat", ".ps1"} {
		lower = strings.TrimSuffix(lower, ext)
	}
	switch lower {
	case "node", "nodejs", "bun", "deno", "python", "python3", "py", "ruby", "npx", "uv", "uvx":
		return true
	}
	if strings.HasPrefix(lower, "python3.") || strings.HasPrefix(lower, "python2.") {
		return true
	}
	return false
}

func extractAgentFromProcessResponse(procResp *rexProcessResponse) string {
	if procResp == nil {
		return ""
	}
	if procResp.Foreground != nil {
		return extractAgentFromProcessInfo(procResp.Foreground)
	}
	if procResp.Child != nil {
		return extractAgentFromProcessInfo(procResp.Child)
	}
	return ""
}

func extractAgentFromProcessInfo(p *rexProcessInfo) string {
	if p == nil {
		return ""
	}
	if key := normalizeAppKey(cleanProcessLabel(p)); isKnownAgentKey(key) {
		return key
	}
	if key := normalizeAppKey(p.Name); isKnownAgentKey(key) {
		return key
	}
	if isRuntimeInterpreter(cleanProcessLabel(p)) || isRuntimeInterpreter(p.Name) || isRuntimeInterpreter(p.Argv0) {
		if key := extractAgentFromScriptOrArgv(p.Script); key != "" {
			return key
		}
		if key := extractAgentFromScriptOrArgv(p.Argv0); key != "" {
			return key
		}
	}
	return ""
}

func extractAgentFromScriptOrArgv(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	slashed := strings.ReplaceAll(s, "\\", "/")
	if key := normalizeScriptToken(path.Base(slashed)); isKnownAgentKey(key) {
		return key
	}
	parts := strings.Split(slashed, "/")
	if len(parts) < 2 {
		return ""
	}
	for i := len(parts) - 2; i >= 0; i-- {
		seg := strings.ToLower(strings.TrimSpace(parts[i]))
		if seg == "" || seg == "." || seg == ".." {
			continue
		}
		if key := normalizeCompoundAgentSegment(seg); key != "" {
			return key
		}
		if isUnderPackageRoot(parts, i) {
			if key := normalizeScriptToken(seg); isKnownAgentKey(key) {
				return key
			}
		}
	}
	return ""
}

func normalizeScriptToken(token string) string {
	s := strings.TrimSpace(token)
	s = strings.TrimPrefix(s, "-")
	lower := strings.ToLower(s)
	for _, ext := range []string{".exe", ".cmd", ".bat", ".ps1", ".mjs", ".cjs", ".js", ".ts", ".py", ".rb", ".sh"} {
		if strings.HasSuffix(lower, ext) {
			lower = lower[:len(lower)-len(ext)]
			break
		}
	}
	return normalizeAppKey(lower)
}

func normalizeCompoundAgentSegment(seg string) string {
	switch seg {
	case "claude-code", "claude_code":
		return "claude-code"
	case "openai-codex", "openai_codex":
		return "codex"
	case "opencode", "open-code", "open_code", "opencode-ai":
		return "opencode"
	case "pi-coding-agent", "pi_coding_agent", "pi-agent":
		return "pi"
	case "gemini-cli", "gemini_cli":
		return "gemini"
	case "copilot-cli", "copilot_cli", "github-copilot", "github_copilot", "gh-copilot":
		return "copilot"
	case "antigravity", "antigravity-cli", "antigravity_cli":
		return "antigravity"
	case "aider-chat", "aider_chat":
		return "aider"
	case "amp-cli", "amp_cli", "ampcode":
		return "amp"
	case "goose-cli", "goose_cli":
		return "goose"
	case "cursor-agent", "cursor_agent", "cursor-cli", "cursor_cli":
		return "cursor-agent"
	case "cline-cli", "cline_cli":
		return "cline"
	case "factory-droid", "factory_droid":
		return "droid"
	case "kiro-cli", "kiro_cli":
		return "kiro"
	default:
		return ""
	}
}

func isUnderPackageRoot(parts []string, idx int) bool {
	if idx < 1 {
		return false
	}
	parent := strings.ToLower(strings.TrimSpace(parts[idx-1]))
	switch parent {
	case "node_modules", "site-packages", "dist-packages", ".bin", "libexec", "cellar":
		return true
	}
	if idx >= 2 && strings.HasPrefix(parent, "@") && strings.ToLower(strings.TrimSpace(parts[idx-2])) == "node_modules" {
		return true
	}
	return false
}

func isRawExecutableTitle(raw string) bool {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return true
	}
	lower := strings.ToLower(trimmed)
	if strings.HasSuffix(lower, ".exe") || strings.HasSuffix(lower, ".cmd") || strings.HasSuffix(lower, ".bat") {
		return true
	}
	if strings.Contains(lower, `windowsapps\microsoft.powershell`) || strings.Contains(lower, `windowsapps/microsoft.powershell`) {
		return true
	}
	for _, exe := range []string{"pwsh.exe", "powershell.exe", "cmd.exe"} {
		if lower == exe ||
			strings.HasPrefix(lower, exe+" ") ||
			strings.Contains(lower, `\`+exe) ||
			strings.Contains(lower, `/`+exe) {
			return true
		}
	}
	switch lower {
	case "/bin/bash", "/bin/zsh", "/bin/sh", "/usr/bin/bash", "/usr/bin/zsh", "/usr/bin/fish", "/opt/homebrew/bin/fish", "/usr/local/bin/zsh", "/usr/local/bin/bash":
		return true
	}
	return false
}

func isGenericBlockLabel(label string) bool {
	switch strings.ToLower(strings.TrimSpace(label)) {
	case "", "shell", "terminal":
		return true
	default:
		return false
	}
}

func friendlyAppDisplayName(appKey, procName string) string {
	switch appKey {
	case "claude-code":
		return "Claude Code"
	case "antigravity":
		return "Antigravity"
	case "codex":
		return "Codex"
	case "opencode":
		return "OpenCode"
	case "pi":
		return "Pi"
	case "gemini":
		return "Gemini CLI"
	case "copilot":
		return "GitHub Copilot"
	case "aider":
		return "Aider"
	case "amp":
		return "Amp"
	case "goose":
		return "Goose"
	case "cursor-agent":
		return "Cursor Agent"
	case "cline":
		return "Cline"
	case "droid":
		return "Droid"
	case "kiro":
		return "Kiro"
	case "powershell":
		return "PowerShell"
	case "bash":
		return "bash"
	case "zsh":
		return "zsh"
	case "fish":
		return "fish"
	case "cmd":
		return "cmd"
	case "sh":
		return "sh"
	case "nushell":
		return "Nushell"
	}
	if cleaned := strings.TrimSpace(stripExeSuffix(procName)); !isGenericBlockLabel(cleaned) {
		return cleaned
	}
	return "Terminal"
}

func (rs *RexService) dedupeSessionRoots(host string, sessionID string, blocks []RexBlock) []RexRoot {
	roots := []RexRoot{}
	byNorm := make(map[string]int)

	for _, b := range blocks {
		if b.CWD == "" {
			continue
		}

		if host != "" {
			cleanPath := cleanRemotePath(b.CWD)
			if cleanPath == "" {
				continue
			}
			norm := normalizeRemotePathForCompare(cleanPath)
			if idx, exists := byNorm[norm]; exists {
				roots[idx].BlockIDs = append(roots[idx].BlockIDs, b.BlockID)
				continue
			}
			byNorm[norm] = len(roots)
			roots = append(roots, RexRoot{
				RootID:    remoteRootID(host, cleanPath),
				Host:      host,
				SessionID: sessionID,
				BlockID:   b.BlockID,
				Path:      cleanPath,
				Name:      remoteBaseName(cleanPath),
				BlockIDs:  []string{b.BlockID},
			})
			continue
		}

		absPath, err := filepath.Abs(filepath.Clean(b.CWD))
		if err != nil {
			continue
		}
		info, err := os.Stat(absPath)
		if err != nil || !info.IsDir() {
			continue
		}

		norm := normalizePathForCompare(absPath)
		if idx, exists := byNorm[norm]; exists {
			roots[idx].BlockIDs = append(roots[idx].BlockIDs, b.BlockID)
			continue
		}

		rootID := rs.registry.RegisterRoot(absPath)
		if rs.watcher != nil {
			rs.watcher.WatchDir(absPath)
		}

		name := filepath.Base(absPath)
		if name == "" || name == "." || name == string(filepath.Separator) {
			name = absPath
		}

		byNorm[norm] = len(roots)
		roots = append(roots, RexRoot{
			RootID:    rootID,
			Host:      "",
			SessionID: sessionID,
			BlockID:   b.BlockID,
			Path:      absPath,
			Name:      name,
			BlockIDs:  []string{b.BlockID},
		})
	}

	return roots
}

func (rs *RexService) setStateAndEmit(next RexState) RexState {
	rs.mu.Lock()
	rs.refreshGen++
	rs.state = cloneRexState(next)
	snap := cloneRexState(rs.state)
	app := rs.app
	rs.mu.Unlock()

	if app != nil {
		app.Event.Emit("rex:state-changed", snap)
	}
	return snap
}

func rexArgs(host string, args ...string) []string {
	out := make([]string, 0, len(args)+3)
	out = append(out, "--autostart=false")
	if host != "" {
		out = append(out, "-S", host)
	}
	out = append(out, args...)
	return out
}

// rexCmdWaitDelay bounds how long Wait blocks after the context kills rex if a
// grandchild still holds its stdout/stderr pipes open.
const rexCmdWaitDelay = 2 * time.Second

func runRexCmd(ctx context.Context, rexBin string, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, rexBin, args...)
	cmd.WaitDelay = rexCmdWaitDelay
	hideCmdWindow(cmd)
	return cmd.Output()
}

func runRexCmdWithStderr(ctx context.Context, rexBin string, args ...string) ([]byte, string, error) {
	cmd := exec.CommandContext(ctx, rexBin, args...)
	cmd.WaitDelay = rexCmdWaitDelay
	hideCmdWindow(cmd)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	err := cmd.Run()
	return stdout.Bytes(), strings.TrimSpace(stderr.String()), err
}

// parseRexPWD converts Rex's reported PWD (either a file:// URL from OSC 7 or a plain path)
// into a clean native OS filesystem path.
func parseRexPWD(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if strings.HasPrefix(strings.ToLower(s), "file://") {
		u, err := url.Parse(s)
		if err == nil {
			p, unescErr := url.PathUnescape(u.Path)
			if unescErr != nil {
				p = u.Path
			}
			// On Windows, file:///C:/foo or file://host/C:/foo yields "/C:/foo".
			if runtime.GOOS == "windows" && len(p) >= 3 && p[0] == '/' && p[2] == ':' {
				p = p[1:]
			}
			if p != "" {
				return filepath.Clean(filepath.FromSlash(p))
			}
		}
	}
	// Handle /C:/foo style paths on Windows too.
	if runtime.GOOS == "windows" && len(s) >= 3 && s[0] == '/' && s[2] == ':' {
		s = s[1:]
	}
	return filepath.Clean(s)
}

func cleanProcessLabel(p *rexProcessInfo) string {
	if p == nil {
		return ""
	}
	candidate := p.Argv0
	if candidate == "" {
		candidate = p.Name
	}
	// Handle both POSIX `/` and Windows `\` paths regardless of local OS.
	slashed := strings.ReplaceAll(candidate, "\\", "/")
	base := path.Base(slashed)
	base = strings.TrimPrefix(base, "-")
	return stripExeSuffix(base)
}

func stripExeSuffix(name string) string {
	lower := strings.ToLower(name)
	if strings.HasSuffix(lower, ".exe") {
		return name[:len(name)-4]
	}
	return name
}
