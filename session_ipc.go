package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

type sessionIPCDescriptor struct {
	PID           int    `json:"pid"`
	Port          int    `json:"port"`
	Token         string `json:"token"`
	SessionFilter string `json:"sessionFilter"`
}

type sessionIPCOpenRequest struct {
	Token string `json:"token"`
	URL   string `json:"url"`
}

type mainIPCLaunchRequest struct {
	Token      string   `json:"token"`
	Args       []string `json:"args"`
	WorkingDir string   `json:"workingDir"`
}

type sessionIPCServer struct {
	descPath   string
	port       int
	token      string
	httpServer *http.Server
	closeOnce  sync.Once
}

func sessionListenersDir() string {
	dir := appConfigDir()
	if dir == "" {
		return ""
	}
	return filepath.Join(dir, "session-listeners")
}

func mainListenerPath() string {
	dir := appConfigDir()
	if dir == "" {
		return ""
	}
	return filepath.Join(dir, "main-listener.json")
}

func generateSessionIPCToken() (string, error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

func startSessionIPCServer(
	sessionFilter string,
	matches func(OpenTargetRequest) bool,
	onOpen func(rawURL string),
) (*sessionIPCServer, error) {
	return startSessionIPCServerInDir(sessionListenersDir(), os.Getpid(), sessionFilter, matches, onOpen)
}

func startSessionIPCServerInDir(
	dir string,
	pid int,
	sessionFilter string,
	matches func(OpenTargetRequest) bool,
	onOpen func(rawURL string),
) (*sessionIPCServer, error) {
	if strings.TrimSpace(dir) == "" {
		return nil, errors.New("session listeners directory is unavailable")
	}
	token, err := generateSessionIPCToken()
	if err != nil {
		return nil, fmt.Errorf("generate session IPC token: %w", err)
	}

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, fmt.Errorf("listen on loopback: %w", err)
	}
	tcpAddr, ok := ln.Addr().(*net.TCPAddr)
	if !ok || tcpAddr.Port <= 0 {
		_ = ln.Close()
		return nil, errors.New("failed to determine bound loopback port")
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/open", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		defer r.Body.Close()

		body, err := io.ReadAll(io.LimitReader(r.Body, 64*1024))
		if err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}

		var payload sessionIPCOpenRequest
		if err := json.Unmarshal(body, &payload); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}

		if subtle.ConstantTimeCompare([]byte(payload.Token), []byte(token)) != 1 {
			w.WriteHeader(http.StatusForbidden)
			return
		}

		rawURL := strings.TrimSpace(payload.URL)
		req, err := ParseLoupeURL(rawURL)
		if err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}

		if matches == nil || !matches(req) {
			w.WriteHeader(http.StatusNoContent)
			return
		}

		if onOpen != nil {
			onOpen(rawURL)
		}
		w.WriteHeader(http.StatusOK)
	})

	httpSrv := &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 2 * time.Second,
	}

	desc := sessionIPCDescriptor{
		PID:           pid,
		Port:          tcpAddr.Port,
		Token:         token,
		SessionFilter: strings.TrimSpace(sessionFilter),
	}
	descBytes, err := json.Marshal(desc)
	if err != nil {
		_ = ln.Close()
		return nil, fmt.Errorf("marshal session IPC descriptor: %w", err)
	}

	if err := os.MkdirAll(dir, 0700); err != nil {
		_ = ln.Close()
		return nil, fmt.Errorf("create session listeners dir: %w", err)
	}

	descPath := filepath.Join(dir, fmt.Sprintf("%d.json", pid))
	if err := atomicWriteFile(descPath, descBytes, 0600); err != nil {
		_ = ln.Close()
		return nil, fmt.Errorf("write session IPC descriptor: %w", err)
	}

	srv := &sessionIPCServer{
		descPath:   descPath,
		port:       tcpAddr.Port,
		token:      token,
		httpServer: httpSrv,
	}

	go func() {
		_ = httpSrv.Serve(ln)
	}()

	return srv, nil
}

func (s *sessionIPCServer) Close() {
	if s == nil {
		return
	}
	s.closeOnce.Do(func() {
		if s.descPath != "" {
			// Only remove the descriptor if it still belongs to this listener instance,
			// so a shutting-down process never clobbers a newer instance's descriptor.
			if raw, err := os.ReadFile(s.descPath); err == nil {
				var existing sessionIPCDescriptor
				if json.Unmarshal(raw, &existing) != nil || existing.Token == s.token {
					_ = os.Remove(s.descPath)
				}
			}
		}
		if s.httpServer != nil {
			ctx, cancel := context.WithTimeout(context.Background(), time.Second)
			_ = s.httpServer.Shutdown(ctx)
			cancel()
		}
	})
}

func startMainIPCServer(onLaunch func(args []string, workingDir string)) (*sessionIPCServer, error) {
	return startMainIPCServerAt(mainListenerPath(), os.Getpid(), onLaunch)
}

func startMainIPCServerAt(
	descPath string,
	pid int,
	onLaunch func(args []string, workingDir string),
) (*sessionIPCServer, error) {
	if strings.TrimSpace(descPath) == "" {
		return nil, errors.New("main IPC descriptor path is unavailable")
	}
	token, err := generateSessionIPCToken()
	if err != nil {
		return nil, fmt.Errorf("generate main IPC token: %w", err)
	}

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, fmt.Errorf("listen on loopback: %w", err)
	}
	tcpAddr, ok := ln.Addr().(*net.TCPAddr)
	if !ok || tcpAddr.Port <= 0 {
		_ = ln.Close()
		return nil, errors.New("failed to determine bound loopback port")
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/launch", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		defer r.Body.Close()

		body, err := io.ReadAll(io.LimitReader(r.Body, 256*1024))
		if err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}

		var payload mainIPCLaunchRequest
		if err := json.Unmarshal(body, &payload); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}

		if subtle.ConstantTimeCompare([]byte(payload.Token), []byte(token)) != 1 {
			w.WriteHeader(http.StatusForbidden)
			return
		}

		if onLaunch != nil {
			onLaunch(payload.Args, payload.WorkingDir)
		}
		w.WriteHeader(http.StatusOK)
	})

	httpSrv := &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 2 * time.Second,
	}

	desc := sessionIPCDescriptor{
		PID:   pid,
		Port:  tcpAddr.Port,
		Token: token,
	}
	descBytes, err := json.Marshal(desc)
	if err != nil {
		_ = ln.Close()
		return nil, fmt.Errorf("marshal main IPC descriptor: %w", err)
	}

	if err := os.MkdirAll(filepath.Dir(descPath), 0700); err != nil {
		_ = ln.Close()
		return nil, fmt.Errorf("create main IPC descriptor dir: %w", err)
	}
	if err := atomicWriteFile(descPath, descBytes, 0600); err != nil {
		_ = ln.Close()
		return nil, fmt.Errorf("write main IPC descriptor: %w", err)
	}

	srv := &sessionIPCServer{
		descPath:   descPath,
		port:       tcpAddr.Port,
		token:      token,
		httpServer: httpSrv,
	}

	go func() {
		_ = httpSrv.Serve(ln)
	}()

	return srv, nil
}

// shouldTryEarlyMainIPCForward reports whether a new process should try forwarding
// over the main loopback IPC listener before Wails initialization.
// On macOS, LaunchServices delivers `loupe://` URLs via AppleEvent (not argv), so
// bare launches (`len(args) <= 1`) must proceed into Wails SingleInstance so
// `captureLaunchURL()` can forward the URL instead of dropping it.
func shouldTryEarlyMainIPCForward(goos string, args []string) bool {
	if goos == "darwin" {
		return len(args) > 1
	}
	return true
}

func tryForwardToMainInstance(args []string, workingDir string) bool {
	if !shouldTryEarlyMainIPCForward(runtime.GOOS, args) {
		return false
	}
	return tryForwardToMainInstanceAt(mainListenerPath(), args, workingDir)
}

func tryForwardToMainInstanceAt(descPath string, args []string, workingDir string) bool {
	if strings.TrimSpace(descPath) == "" {
		return false
	}
	raw, err := os.ReadFile(descPath)
	if err != nil {
		return false
	}
	var desc sessionIPCDescriptor
	if err := json.Unmarshal(raw, &desc); err != nil {
		return false
	}
	if desc.Port <= 0 || desc.Port > 65535 || strings.TrimSpace(desc.Token) == "" {
		return false
	}

	statusCode, dialFailed, err := postToMainIPCListener(desc, args, workingDir)
	if err != nil {
		if dialFailed {
			_ = os.Remove(descPath)
		}
		return false
	}
	return statusCode == http.StatusOK
}

func tryForwardURLToIsolatedSession(rawURL string) bool {
	return tryForwardURLToIsolatedSessionInDir(sessionListenersDir(), rawURL)
}

func tryForwardURLToIsolatedSessionInDir(dir string, rawURL string) bool {
	trimmedURL := strings.TrimSpace(rawURL)
	if trimmedURL == "" || strings.TrimSpace(dir) == "" {
		return false
	}
	if _, err := ParseLoupeURL(trimmedURL); err != nil {
		return false
	}

	entries, err := os.ReadDir(dir)
	if err != nil {
		return false
	}

	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		name := entry.Name()
		if strings.HasPrefix(name, ".") || !strings.HasSuffix(strings.ToLower(name), ".json") {
			continue
		}

		fullPath := filepath.Join(dir, name)
		raw, err := os.ReadFile(fullPath)
		if err != nil {
			continue
		}
		var desc sessionIPCDescriptor
		if err := json.Unmarshal(raw, &desc); err != nil {
			continue
		}
		if desc.Port <= 0 || desc.Port > 65535 || strings.TrimSpace(desc.Token) == "" {
			continue
		}

		statusCode, dialFailed, err := postToSessionIPCListener(desc, trimmedURL)
		if err != nil {
			if dialFailed {
				_ = os.Remove(fullPath)
			}
			continue
		}
		if statusCode == http.StatusOK {
			return true
		}
	}
	return false
}

func postToSessionIPCListener(desc sessionIPCDescriptor, rawURL string) (statusCode int, dialFailed bool, err error) {
	bodyBytes, err := json.Marshal(sessionIPCOpenRequest{
		Token: desc.Token,
		URL:   rawURL,
	})
	if err != nil {
		return 0, false, err
	}
	return postLoopbackIPC(desc.Port, "/open", bodyBytes)
}

func postToMainIPCListener(desc sessionIPCDescriptor, args []string, workingDir string) (statusCode int, dialFailed bool, err error) {
	bodyBytes, err := json.Marshal(mainIPCLaunchRequest{
		Token:      desc.Token,
		Args:       args,
		WorkingDir: workingDir,
	})
	if err != nil {
		return 0, false, err
	}
	return postLoopbackIPC(desc.Port, "/launch", bodyBytes)
}

func postLoopbackIPC(port int, endpointPath string, bodyBytes []byte) (statusCode int, dialFailed bool, err error) {
	dialer := &net.Dialer{Timeout: 350 * time.Millisecond}
	transport := &http.Transport{
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			conn, dErr := dialer.DialContext(ctx, network, addr)
			if dErr != nil {
				dialFailed = true
			}
			return conn, dErr
		},
	}
	defer transport.CloseIdleConnections()

	client := &http.Client{
		Transport: transport,
		Timeout:   2 * time.Second,
	}

	endpoint := fmt.Sprintf("http://127.0.0.1:%d%s", port, endpointPath)
	req, err := http.NewRequest(http.MethodPost, endpoint, bytes.NewReader(bodyBytes))
	if err != nil {
		return 0, false, err
	}
	req.Header.Set("Content-Type", "application/json")

	resp, err := client.Do(req)
	if err != nil {
		return 0, dialFailed, err
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, resp.Body)
	return resp.StatusCode, false, nil
}

func extractLoupeURLArgs(args []string) (urls []string, hasOtherPositional bool) {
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
			if strings.HasPrefix(trimmed, "-") {
				continue
			}
		}
		if strings.HasPrefix(strings.ToLower(trimmed), "loupe://") {
			urls = append(urls, trimmed)
		} else {
			hasOtherPositional = true
		}
	}
	return urls, hasOtherPositional
}

func tryForwardCLIArgsToIsolatedSession(args []string) bool {
	urls, hasOther := extractLoupeURLArgs(args)
	if len(urls) == 0 || hasOther {
		return false
	}
	forwardedAll := true
	for _, u := range urls {
		if !tryForwardURLToIsolatedSession(u) {
			forwardedAll = false
		}
	}
	return forwardedAll
}

const pendingLaunchMaxAge = 60 * time.Second

type pendingLaunchEntry struct {
	ID         string   `json:"id"`
	Args       []string `json:"args"`
	WorkingDir string   `json:"workingDir"`
	CreatedAt  int64    `json:"createdAt"`
}

func pendingLaunchPath() string {
	dir := appConfigDir()
	if dir == "" {
		return ""
	}
	return filepath.Join(dir, "pending-launch.json")
}

func enqueuePendingLaunch(args []string, workingDir string) (string, error) {
	return enqueuePendingLaunchAt(pendingLaunchPath(), args, workingDir, time.Now())
}

func enqueuePendingLaunchAt(queuePath string, args []string, workingDir string, now time.Time) (string, error) {
	if strings.TrimSpace(queuePath) == "" {
		return "", errors.New("empty pending launch path")
	}
	if err := os.MkdirAll(filepath.Dir(queuePath), 0o700); err != nil {
		return "", err
	}

	idBytes := make([]byte, 12)
	if _, err := rand.Read(idBytes); err != nil {
		return "", err
	}
	id := hex.EncodeToString(idBytes)

	entries := readUnexpiredPendingLaunches(queuePath, now)
	argsCopy := make([]string, len(args))
	copy(argsCopy, args)
	entries = append(entries, pendingLaunchEntry{
		ID:         id,
		Args:       argsCopy,
		WorkingDir: workingDir,
		CreatedAt:  now.Unix(),
	})

	if err := writePendingLaunchEntriesAtomic(queuePath, entries); err != nil {
		return "", err
	}
	return id, nil
}

func removePendingLaunch(id string) {
	removePendingLaunchAt(pendingLaunchPath(), id, time.Now())
}

func removePendingLaunchAt(queuePath, id string, now time.Time) {
	if strings.TrimSpace(queuePath) == "" || strings.TrimSpace(id) == "" {
		return
	}
	entries := readUnexpiredPendingLaunches(queuePath, now)
	if len(entries) == 0 {
		_ = os.Remove(queuePath)
		return
	}
	filtered := make([]pendingLaunchEntry, 0, len(entries))
	for _, e := range entries {
		if e.ID != id {
			filtered = append(filtered, e)
		}
	}
	if len(filtered) == 0 {
		_ = os.Remove(queuePath)
		return
	}
	_ = writePendingLaunchEntriesAtomic(queuePath, filtered)
}

func drainPendingLaunchQueue() []pendingLaunchEntry {
	return drainPendingLaunchQueueAt(pendingLaunchPath(), time.Now())
}

func drainPendingLaunchQueueAt(queuePath string, now time.Time) []pendingLaunchEntry {
	if strings.TrimSpace(queuePath) == "" {
		return nil
	}
	// Atomically claim the queue file via rename so concurrent writers start a fresh file
	// instead of having their entries lost during drain.
	claimPath := fmt.Sprintf("%s.drain.%d.%d", queuePath, os.Getpid(), now.UnixNano())
	if err := os.Rename(queuePath, claimPath); err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		// Fallback to direct read + remove if rename failed.
		entries := readUnexpiredPendingLaunches(queuePath, now)
		_ = os.Remove(queuePath)
		return entries
	}
	entries := readUnexpiredPendingLaunches(claimPath, now)
	_ = os.Remove(claimPath)
	return entries
}

func readUnexpiredPendingLaunches(queuePath string, now time.Time) []pendingLaunchEntry {
	raw, err := os.ReadFile(queuePath)
	if err != nil {
		return nil
	}
	var entries []pendingLaunchEntry
	if err := json.Unmarshal(raw, &entries); err != nil {
		return nil
	}
	cutoff := now.Add(-pendingLaunchMaxAge).Unix()
	out := make([]pendingLaunchEntry, 0, len(entries))
	for _, e := range entries {
		if e.CreatedAt >= cutoff {
			out = append(out, e)
		}
	}
	return out
}

func writePendingLaunchEntriesAtomic(queuePath string, entries []pendingLaunchEntry) error {
	data, err := json.Marshal(entries)
	if err != nil {
		return err
	}
	tmpPath := fmt.Sprintf("%s.tmp.%d.%d", queuePath, os.Getpid(), time.Now().UnixNano())
	if err := os.WriteFile(tmpPath, data, 0o600); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, queuePath); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	return nil
}
