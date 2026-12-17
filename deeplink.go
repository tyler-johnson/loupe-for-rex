package main

import (
	"errors"
	"fmt"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// OpenTargetRequest represents a file (local or remote) requested via deep link,
// CLI arguments, OS file/URL launch, or Rex terminal url_clicked events.
type OpenTargetRequest struct {
	Action         string `json:"action,omitempty"` // "" | "open" | "changes"
	Host           string `json:"host"`
	Path           string `json:"path"`
	RootPath       string `json:"rootPath"`
	Mode           string `json:"mode"`           // "preview" | "split" | "source" | "diff" | "rich-diff" | ""
	Base           string `json:"base,omitempty"` // "head" | "staged" | "branch" | <git-ref>
	Line           int    `json:"line"`
	BlockID        string `json:"blockId"`
	SessionID      string `json:"sessionId"`
	Client         string `json:"client,omitempty"`
	Routed         bool   `json:"routed,omitempty"`
	TargetWindowID string `json:"targetWindowId,omitempty"`
}

func normalizeOpenMode(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "preview", "split", "source", "diff", "rich-diff":
		return strings.ToLower(strings.TrimSpace(raw))
	default:
		return ""
	}
}

func parsePositiveLine(raw string) int {
	s := strings.TrimSpace(raw)
	if s == "" {
		return 0
	}
	n, err := strconv.Atoi(s)
	if err != nil || n <= 0 {
		return 0
	}
	return n
}

func isRelativeTargetPath(p string) bool {
	trimmed := strings.TrimSpace(p)
	if trimmed == "" {
		return false
	}
	if isWindowsDrivePath(trimmed) {
		return false
	}
	if strings.HasPrefix(trimmed, "/") || strings.HasPrefix(trimmed, `\`) {
		return false
	}
	return !filepath.IsAbs(trimmed)
}

func cleanLocalOpenPath(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if strings.HasPrefix(strings.ToLower(s), "file://") {
		if p, _, ok := parseFileURI(s); ok {
			s = p
		}
	}
	if runtime.GOOS == "windows" && len(s) >= 3 && s[0] == '/' && isASCIIAlpha(s[1]) && s[2] == ':' {
		s = s[1:]
	}
	if isRelativeTargetPath(s) {
		return filepath.Clean(filepath.FromSlash(s))
	}
	cleaned := filepath.Clean(s)
	if abs, err := filepath.Abs(cleaned); err == nil {
		return abs
	}
	return cleaned
}

// splitPathAndLine splits an optional trailing `:line` or `:line:col` suffix from a path
// without disturbing Windows drive prefixes like `C:\foo\bar.ts`.
// If existingPathCheck is provided and returns true for the unsplit string, the suffix is kept.
func splitPathAndLine(raw string, existingPathCheck func(string) bool) (string, int) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", 0
	}
	if existingPathCheck != nil && existingPathCheck(s) {
		return s, 0
	}

	// Minimum index where a `:line` colon may appear (skip Windows drive letter `C:`).
	minColonIdx := 1
	if isWindowsDrivePath(s) {
		minColonIdx = 2
	}

	lastColon := strings.LastIndexByte(s, ':')
	if lastColon < minColonIdx {
		return s, 0
	}

	tail := s[lastColon+1:]
	lastNum := parsePositiveLine(tail)
	if lastNum == 0 {
		return s, 0
	}

	beforeLast := s[:lastColon]
	// Check for `:line:col` form.
	prevColon := strings.LastIndexByte(beforeLast, ':')
	if prevColon >= minColonIdx {
		maybeLine := parsePositiveLine(beforeLast[prevColon+1:])
		if maybeLine > 0 && strings.TrimSpace(beforeLast[:prevColon]) != "" {
			return beforeLast[:prevColon], maybeLine
		}
	}

	if strings.TrimSpace(beforeLast) == "" {
		return s, 0
	}
	return beforeLast, lastNum
}

// parseFileURI converts a `file://...` URI to a native local path and optional line number.
func parseFileURI(raw string) (string, int, bool) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || !strings.EqualFold(u.Scheme, "file") {
		return "", 0, false
	}

	p := u.Path
	if unesc, unescErr := url.PathUnescape(p); unescErr == nil {
		p = unesc
	}
	if p == "" {
		return "", 0, false
	}

	// Handle UNC paths: file://server/share/file.txt -> \\server\share\file.txt on Windows.
	if u.Host != "" && !strings.EqualFold(u.Host, "localhost") {
		if runtime.GOOS == "windows" {
			p = `\\` + u.Host + filepath.FromSlash(p)
		} else {
			p = "/" + u.Host + p
		}
	} else if len(p) >= 3 && p[0] == '/' && isASCIIAlpha(p[1]) && p[2] == ':' {
		// Normalize `/C:/Users/...` -> `C:/Users/...`.
		p = p[1:]
	}

	line := 0
	frag := strings.TrimSpace(u.Fragment)
	if frag != "" {
		fragTrim := strings.TrimPrefix(strings.TrimPrefix(frag, "L"), "l")
		if idx := strings.IndexAny(fragTrim, "-,:"); idx > 0 {
			fragTrim = fragTrim[:idx]
		}
		line = parsePositiveLine(fragTrim)
	}

	if line == 0 {
		var splitLine int
		p, splitLine = splitPathAndLine(p, nil)
		line = splitLine
	}

	if isWindowsDrivePath(p) && runtime.GOOS == "windows" {
		return filepath.Clean(filepath.FromSlash(p)), line, true
	}
	return filepath.Clean(filepath.FromSlash(p)), line, true
}

// ParseLoupeURL parses `loupe://open?...` (and `loupe://file?...` or `loupe:///...`) deep links
// into an OpenTargetRequest.
func ParseLoupeURL(rawURL string) (OpenTargetRequest, error) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return OpenTargetRequest{}, errors.New("empty loupe URL")
	}

	u, err := url.Parse(trimmed)
	if err != nil {
		return OpenTargetRequest{}, fmt.Errorf("invalid loupe URL: %w", err)
	}
	if !strings.EqualFold(u.Scheme, "loupe") {
		return OpenTargetRequest{}, fmt.Errorf("unsupported URL scheme %q", u.Scheme)
	}

	action := strings.ToLower(strings.TrimSpace(u.Host))
	if action != "" && action != "open" && action != "file" && action != "changes" {
		return OpenTargetRequest{}, fmt.Errorf("unsupported loupe action %q", u.Host)
	}

	q := u.Query()
	rawPath := strings.TrimSpace(q.Get("path"))
	if rawPath == "" {
		urlPath := strings.TrimSpace(u.Path)
		if urlPath != "" && urlPath != "/" {
			// Normalize `/C:/path` -> `C:/path` from URL path fallback.
			if len(urlPath) >= 3 && urlPath[0] == '/' && isASCIIAlpha(urlPath[1]) && urlPath[2] == ':' {
				urlPath = urlPath[1:]
			}
			rawPath = urlPath
		}
	}
	if action != "changes" && rawPath == "" {
		return OpenTargetRequest{}, errors.New("missing path in loupe URL")
	}

	line := parsePositiveLine(q.Get("line"))
	if line == 0 && rawPath != "" {
		var splitLine int
		rawPath, splitLine = splitPathAndLine(rawPath, nil)
		line = splitLine
	}

	clientTarget := strings.TrimSpace(q.Get("client"))
	if clientTarget == "" {
		clientTarget = strings.TrimSpace(q.Get("device"))
	}
	routedRaw := strings.ToLower(strings.TrimSpace(q.Get("routed")))
	routed := routedRaw == "1" || routedRaw == "true"

	base := strings.TrimSpace(q.Get("base"))
	mode := normalizeOpenMode(q.Get("mode"))
	if action != "changes" && mode == "" && base != "" {
		mode = "diff"
	}

	reqAction := ""
	if action == "changes" {
		reqAction = "changes"
	}

	return OpenTargetRequest{
		Action:    reqAction,
		Host:      strings.TrimSpace(q.Get("host")),
		Path:      rawPath,
		Mode:      mode,
		Base:      base,
		Line:      line,
		BlockID:   strings.TrimSpace(q.Get("block")),
		SessionID: strings.TrimSpace(q.Get("session")),
		Client:    clientTarget,
		Routed:    routed,
	}, nil
}

// ParseCLIArg parses a single CLI argument (`loupe://...`, `file://...`, or a local path with
// optional `:line` suffix), resolving relative local paths against workingDir.
func ParseCLIArg(arg string, workingDir string) (OpenTargetRequest, bool) {
	trimmed := strings.TrimSpace(arg)
	if trimmed == "" || strings.HasPrefix(trimmed, "-") {
		return OpenTargetRequest{}, false
	}

	lower := strings.ToLower(trimmed)
	if strings.HasPrefix(lower, "loupe://") {
		req, err := ParseLoupeURL(trimmed)
		if err != nil {
			return OpenTargetRequest{}, false
		}
		return req, true
	}

	if strings.HasPrefix(lower, "file://") {
		p, line, ok := parseFileURI(trimmed)
		if !ok || p == "" {
			return OpenTargetRequest{}, false
		}
		return OpenTargetRequest{
			Path: p,
			Line: line,
		}, true
	}

	// Ignore unrelated URL schemes (http://, https://, etc.).
	if strings.Contains(trimmed, "://") {
		return OpenTargetRequest{}, false
	}

	resolveBase := func(candidate string) string {
		if !isRelativeTargetPath(candidate) {
			return filepath.Clean(candidate)
		}
		base := strings.TrimSpace(workingDir)
		if base == "" {
			if wd, err := os.Getwd(); err == nil {
				base = wd
			}
		}
		if base != "" {
			return filepath.Clean(filepath.Join(base, candidate))
		}
		return filepath.Clean(candidate)
	}

	pathPart, line := splitPathAndLine(trimmed, func(cand string) bool {
		_, err := os.Stat(resolveBase(cand))
		return err == nil
	})
	if strings.TrimSpace(pathPart) == "" {
		return OpenTargetRequest{}, false
	}

	resolved := resolveBase(pathPart)
	if abs, err := filepath.Abs(resolved); err == nil {
		resolved = abs
	}

	return OpenTargetRequest{
		Path: resolved,
		Line: line,
	}, true
}

// ParseCLIArgs parses a slice of CLI arguments (without argv[0]) into OpenTargetRequests.
func ParseCLIArgs(args []string, workingDir string) []OpenTargetRequest {
	out := make([]OpenTargetRequest, 0, len(args))
	afterDashDash := false
	for i := 0; i < len(args); i++ {
		trimmed := strings.TrimSpace(args[i])
		if trimmed == "" {
			continue
		}
		if !afterDashDash {
			if trimmed == "--" {
				afterDashDash = true
				continue
			}
			if isCLIFlagWithValue(trimmed) {
				if i+1 < len(args) && !strings.HasPrefix(strings.TrimSpace(args[i+1]), "-") {
					i++
				}
				continue
			}
			// Skip boolean/equals flags such as --demo, --no-remotes, --session=..., --size=...
			if strings.HasPrefix(trimmed, "-") {
				continue
			}
		}
		if req, ok := ParseCLIArg(trimmed, workingDir); ok {
			out = append(out, req)
		}
	}
	return out
}

// cliFlagValueSet holds the arguments consumed as values of Loupe's value-taking flags,
// e.g. "1360x820" in `--size 1360x820`.
type cliFlagValueSet map[string]struct{}

// newCLIFlagValueSet collects flag values from args (without argv[0]), using the same
// rules as ParseCLIArgs. Relative values are also recorded resolved against workingDir.
func newCLIFlagValueSet(args []string, workingDir string) cliFlagValueSet {
	set := cliFlagValueSet{}
	for i := 0; i < len(args); i++ {
		trimmed := strings.TrimSpace(args[i])
		if trimmed == "--" {
			break
		}
		if !isCLIFlagWithValue(trimmed) || i+1 >= len(args) {
			continue
		}
		val := strings.TrimSpace(args[i+1])
		if val == "" || strings.HasPrefix(val, "-") {
			continue
		}
		i++
		set[filepath.Clean(val)] = struct{}{}
		if !filepath.IsAbs(val) && workingDir != "" {
			set[filepath.Join(workingDir, val)] = struct{}{}
		}
	}
	return set
}

// contains reports whether an OS-delivered "opened file" is really one of Loupe's own
// flag values. On macOS, AppKit treats every argv entry that doesn't start with "-" as a
// document and re-delivers it through ApplicationOpenedWithFile, so launching
// `loupe --size 1360x820` would otherwise open a bogus "1360x820" tab.
func (s cliFlagValueSet) contains(filePath string) bool {
	trimmed := strings.TrimSpace(filePath)
	if trimmed == "" {
		return false
	}
	_, ok := s[filepath.Clean(trimmed)]
	return ok
}

// ResolveOpenTarget enriches an OpenTargetRequest using tracked RexService state:
// - Resolves BlockID to infer Host, SessionID, CWD, and RootPath.
// - Resolves relative paths against the matching block's CWD (local or remote).
// - Normalizes paths and computes a fallback RootPath.
func ResolveOpenTarget(req OpenTargetRequest, rex *RexService) OpenTargetRequest {
	res := OpenTargetRequest{
		Action:    strings.ToLower(strings.TrimSpace(req.Action)),
		Host:      strings.TrimSpace(req.Host),
		Path:      strings.TrimSpace(req.Path),
		RootPath:  strings.TrimSpace(req.RootPath),
		Mode:      normalizeOpenMode(req.Mode),
		Base:      strings.TrimSpace(req.Base),
		Line:      req.Line,
		BlockID:   strings.TrimSpace(req.BlockID),
		SessionID: strings.TrimSpace(req.SessionID),
	}
	if res.Line < 0 {
		res.Line = 0
	}
	if res.Path == "" && res.Action != "changes" {
		return res
	}

	// Smart $REX_BLOCK resolution across local and remote sessions.
	if res.BlockID != "" && rex != nil {
		if blockHost, blockSessionID, block, found := rex.findBlock(res.Host, res.SessionID, res.BlockID); found {
			if res.Host == "" {
				res.Host = blockHost
			}
			if res.SessionID == "" {
				res.SessionID = blockSessionID
			}
			if block.CWD != "" {
				if res.Host != "" {
					if res.Path == "" {
						res.Path = cleanRemotePath(block.CWD)
					} else if isRelativeTargetPath(res.Path) {
						res.Path = resolveRemotePathFromDir(block.CWD, res.Path)
					} else {
						res.Path = cleanRemotePath(res.Path)
					}
					if res.RootPath == "" {
						res.RootPath = cleanRemotePath(block.CWD)
					}
				} else {
					if res.Path == "" {
						res.Path = cleanLocalOpenPath(block.CWD)
					} else if isRelativeTargetPath(res.Path) {
						joined := filepath.Join(block.CWD, filepath.FromSlash(res.Path))
						if abs, err := filepath.Abs(filepath.Clean(joined)); err == nil {
							res.Path = abs
						} else {
							res.Path = filepath.Clean(joined)
						}
					} else {
						res.Path = cleanLocalOpenPath(res.Path)
					}
					if res.RootPath == "" {
						res.RootPath = cleanLocalOpenPath(block.CWD)
					}
				}
			}
		}
	}

	if res.Path == "" {
		return res
	}

	// Normalize final path and fill fallback RootPath.
	if res.Host != "" {
		res.Path = cleanRemotePath(res.Path)
		if res.RootPath == "" {
			if rex != nil {
				res.RootPath = rex.findMatchingRoot(res.Host, res.Path)
			}
			if res.RootPath == "" {
				if res.Action == "changes" {
					res.RootPath = res.Path
				} else {
					res.RootPath = remoteDirName(res.Path)
				}
			}
		} else {
			res.RootPath = cleanRemotePath(res.RootPath)
		}
	} else {
		res.Path = cleanLocalOpenPath(res.Path)
		if res.RootPath == "" {
			if rex != nil {
				res.RootPath = rex.findMatchingRoot("", res.Path)
			}
			if res.RootPath == "" && res.Path != "" && !isRelativeTargetPath(res.Path) {
				if res.Action == "changes" {
					res.RootPath = res.Path
				} else {
					res.RootPath = filepath.Dir(res.Path)
				}
			}
		} else {
			res.RootPath = cleanLocalOpenPath(res.RootPath)
		}
	}

	return res
}

// shouldRegisterURLSchemeForExe returns true only for a built Loupe executable,
// skipping `go test` binaries and temporary `go-build` outputs so tests never touch the OS registry.
func shouldRegisterURLSchemeForExe(exePath string) bool {
	trimmed := strings.TrimSpace(exePath)
	if trimmed == "" {
		return false
	}
	lowerPath := strings.ToLower(strings.ReplaceAll(trimmed, "/", `\`))
	base := strings.ToLower(path.Base(strings.ReplaceAll(trimmed, `\`, "/")))
	if strings.HasSuffix(base, ".test.exe") || strings.HasSuffix(base, ".test") {
		return false
	}
	if strings.Contains(lowerPath, `\go-build`) {
		return false
	}
	if tmpDir := strings.TrimSpace(os.TempDir()); tmpDir != "" {
		lowerTmp := strings.ToLower(strings.ReplaceAll(filepath.Clean(tmpDir), "/", `\`))
		if lowerTmp != "" && strings.HasPrefix(lowerPath, lowerTmp+`\`) {
			return false
		}
	}
	return strings.HasPrefix(base, "loupe") && strings.HasSuffix(base, ".exe")
}

// DeepLinkService manages deep-link parsing, cold-start queuing, second-instance forwarding,
// and Wails event emission (`ui:open-target`).
type DeepLinkService struct {
	app          *application.App
	mainWindow   *application.WebviewWindow
	ensureWindow func() *application.WebviewWindow
	rex          *RexService
	workspaces   *WorkspaceService

	mu                sync.Mutex
	pending           []OpenTargetRequest
	frontendReady     bool
	coldStartSkipOnce map[string]struct{}
}

func NewDeepLinkService(rex *RexService) *DeepLinkService {
	return &DeepLinkService{
		rex:               rex,
		pending:           []OpenTargetRequest{},
		coldStartSkipOnce: make(map[string]struct{}),
	}
}

func (d *DeepLinkService) setApp(app *application.App) {
	d.mu.Lock()
	d.app = app
	d.mu.Unlock()
}

func (d *DeepLinkService) setMainWindow(win *application.WebviewWindow) {
	d.mu.Lock()
	d.mainWindow = win
	d.mu.Unlock()
}

func (d *DeepLinkService) clearMainWindow(win *application.WebviewWindow) {
	d.mu.Lock()
	if d.mainWindow == win {
		d.mainWindow = nil
		d.frontendReady = false
	}
	d.mu.Unlock()
}

func (d *DeepLinkService) setWindowFactory(fn func() *application.WebviewWindow) {
	d.mu.Lock()
	d.ensureWindow = fn
	d.mu.Unlock()
}

func (d *DeepLinkService) setWorkspaces(ws *WorkspaceService) {
	d.mu.Lock()
	d.workspaces = ws
	d.mu.Unlock()
}

// ConsumePendingOpenTargets drains startup/queued open-target requests for the Main window.
func (d *DeepLinkService) ConsumePendingOpenTargets() []OpenTargetRequest {
	return d.ConsumePendingOpenTargetsForWindow(mainWorkspaceID)
}

// ConsumePendingOpenTargetsForWindow drains startup/queued open-target requests for a specific window instance.
// Requests that depend on initial Rex discovery are resolved asynchronously as soon as Rex state is ready
// and routed to the winning workspace window via `ui:open-target`.
func (d *DeepLinkService) ConsumePendingOpenTargetsForWindow(windowInstanceId string) []OpenTargetRequest {
	d.mu.Lock()
	d.frontendReady = true
	queued := d.pending
	d.pending = []OpenTargetRequest{}
	ws := d.workspaces
	d.mu.Unlock()

	if ws != nil {
		var deferred []OpenTargetRequest
		for _, req := range queued {
			if d.needsAsyncRexWait(req) {
				deferred = append(deferred, req)
				continue
			}
			resolved := ResolveOpenTarget(req, d.rex)
			if resolved.Path != "" || resolved.Action == "changes" {
				ws.deliverResolvedTarget(resolved, false)
			}
		}
		if len(deferred) > 0 {
			go d.resolveAndEmitDeferred(deferred, true)
		}
		ready := ws.markWindowReadyAndDrainTargets(windowInstanceId)
		if ready == nil {
			return []OpenTargetRequest{}
		}
		return ready
	}

	ready := make([]OpenTargetRequest, 0, len(queued))
	var deferred []OpenTargetRequest

	for _, req := range queued {
		if d.needsAsyncRexWait(req) {
			deferred = append(deferred, req)
			continue
		}
		resolved := ResolveOpenTarget(req, d.rex)
		if resolved.Path != "" || resolved.Action == "changes" {
			ready = append(ready, resolved)
		}
	}

	if len(deferred) > 0 {
		go d.resolveAndEmitDeferred(deferred, false)
	}

	return ready
}

// enqueueColdStartArgs parses `os.Args[1:]` before `app.Run()` and queues them until React mounts.
func (d *DeepLinkService) enqueueColdStartArgs(args []string, workingDir string) {
	for _, raw := range args {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" || strings.HasPrefix(trimmed, "-") {
			continue
		}
		if strings.HasPrefix(strings.ToLower(trimmed), "loupe://") {
			d.mu.Lock()
			d.coldStartSkipOnce[trimmed] = struct{}{}
			d.mu.Unlock()
		}
	}

	reqs := ParseCLIArgs(args, workingDir)
	for _, req := range reqs {
		d.deliverTarget(req, false)
	}
}

// handleSecondInstance handles Wails v3 SingleInstanceOptions.OnSecondInstanceLaunch.
func (d *DeepLinkService) handleSecondInstance(data application.SecondInstanceData) {
	var cliArgs []string
	if len(data.Args) > 1 {
		cliArgs = data.Args[1:]
	}

	flags := ParseDemoFlags(cliArgs, nil)
	d.mu.Lock()
	ws := d.workspaces
	d.mu.Unlock()

	if flags.Workspace != "" && ws != nil {
		_, _ = ws.OpenWorkspaceByQuery(flags.Workspace)
	}

	reqs := ParseCLIArgs(cliArgs, data.WorkingDir)
	if len(reqs) > 0 {
		for _, req := range reqs {
			d.deliverTarget(req, true)
		}
		return
	}
	if flags.Workspace == "" {
		d.focusMainWindow()
	}
}

// HandleURL parses and delivers a raw `loupe://` URL, focusing the main window.
func (d *DeepLinkService) HandleURL(rawURL string) {
	d.handleURL(rawURL, "", "", "")
}

// handleURL handles OS protocol launches (`ApplicationLaunchedWithUrl`) and Rex `url_clicked` events.
func (d *DeepLinkService) handleURL(rawURL string, fallbackHost string, fallbackSessionID string, fallbackBlockID string) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return
	}

	// Avoid double-opening when Windows/Linux Wails startup emits ApplicationLaunchedWithUrl
	// for the exact same URL already parsed from os.Args[1:] on cold start.
	if fallbackHost == "" && fallbackSessionID == "" && fallbackBlockID == "" {
		d.mu.Lock()
		if _, skip := d.coldStartSkipOnce[trimmed]; skip {
			delete(d.coldStartSkipOnce, trimmed)
			d.mu.Unlock()
			return
		}
		d.mu.Unlock()
	}

	req, err := ParseLoupeURL(trimmed)
	if err != nil {
		return
	}
	if req.Host == "" && fallbackHost != "" {
		req.Host = strings.TrimSpace(fallbackHost)
	}
	if req.SessionID == "" && fallbackSessionID != "" {
		req.SessionID = strings.TrimSpace(fallbackSessionID)
	}
	if req.BlockID == "" && fallbackBlockID != "" {
		req.BlockID = strings.TrimSpace(fallbackBlockID)
	}

	d.deliverTarget(req, true)
}

// handleOpenFile handles OS "Open With" file launches (`ApplicationOpenedWithFile`).
func (d *DeepLinkService) handleOpenFile(filePath string) {
	trimmed := strings.TrimSpace(filePath)
	if trimmed == "" {
		return
	}
	req, ok := ParseCLIArg(trimmed, "")
	if !ok {
		return
	}
	d.deliverTarget(req, true)
}

func (d *DeepLinkService) needsAsyncRexWait(req OpenTargetRequest) bool {
	if d.rex == nil || !d.rex.isRunning() {
		return false
	}
	if !d.rex.hasCompletedInitialRefresh() && (req.BlockID != "" || req.Host != "") {
		return true
	}
	if req.BlockID != "" {
		if _, _, _, found := d.rex.findBlock(req.Host, req.SessionID, req.BlockID); !found {
			return true
		}
	}
	return false
}

func (d *DeepLinkService) resolveAndEmitDeferred(reqs []OpenTargetRequest, focus bool) {
	if d.rex != nil && d.rex.isRunning() {
		if !d.rex.hasCompletedInitialRefresh() {
			d.rex.waitInitialRefresh(5 * time.Second)
		}

		// If any request references a BlockID still missing from cached state (e.g. newly created pane),
		// refresh Rex state once before resolving.
		needRefresh := false
		for _, req := range reqs {
			if req.BlockID != "" {
				if _, _, _, found := d.rex.findBlock(req.Host, req.SessionID, req.BlockID); !found {
					needRefresh = true
					break
				}
			}
		}
		if needRefresh {
			d.rex.Refresh()
		}
	}

	d.mu.Lock()
	ws := d.workspaces
	d.mu.Unlock()

	for _, req := range reqs {
		resolved := ResolveOpenTarget(req, d.rex)
		if resolved.Path != "" || resolved.Action == "changes" {
			if ws != nil {
				ws.deliverResolvedTarget(resolved, focus)
			} else {
				d.emitOpenTarget(resolved)
			}
		}
	}
}

func (d *DeepLinkService) deliverTarget(req OpenTargetRequest, focus bool) {
	d.mu.Lock()
	ready := d.frontendReady
	ws := d.workspaces
	if !ready {
		if !containsSameRequest(d.pending, req) {
			d.pending = append(d.pending, req)
		}
		d.mu.Unlock()
		if focus {
			d.focusMainWindow()
		}
		return
	}
	d.mu.Unlock()

	if d.needsAsyncRexWait(req) {
		go d.resolveAndEmitDeferred([]OpenTargetRequest{req}, focus)
		return
	}

	resolved := ResolveOpenTarget(req, d.rex)
	if resolved.Path != "" || resolved.Action == "changes" {
		if ws != nil {
			ws.deliverResolvedTarget(resolved, focus)
			return
		}
		if focus {
			d.focusMainWindow()
		}
		d.emitOpenTarget(resolved)
	} else if focus {
		d.focusMainWindow()
	}
}

func (d *DeepLinkService) emitOpenTarget(req OpenTargetRequest) {
	d.mu.Lock()
	app := d.app
	d.mu.Unlock()

	if app != nil {
		app.Event.Emit("ui:open-target", req)
	}
}

func (d *DeepLinkService) focusMainWindow() {
	d.mu.Lock()
	app := d.app
	win := d.mainWindow
	ensureWindow := d.ensureWindow
	d.mu.Unlock()

	if win == nil && ensureWindow != nil {
		win = ensureWindow()
	}
	if win != nil {
		if win.IsMinimised() {
			win.UnMinimise()
		}
		win.Show()
		win.Focus()
		return
	}
	if app != nil {
		if cur := app.Window.Current(); cur != nil {
			if cur.IsMinimised() {
				cur.UnMinimise()
			}
			cur.Show()
			cur.Focus()
		}
	}
}

func containsSameRequest(list []OpenTargetRequest, candidate OpenTargetRequest) bool {
	for _, existing := range list {
		if existing == candidate {
			return true
		}
	}
	return false
}
