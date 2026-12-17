package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/url"
	"os/exec"
	"strings"
	"time"
)

type rexClientInfo struct {
	Kind     string `json:"kind"`
	Label    string `json:"label"`
	Name     string `json:"name"`
	Platform string `json:"platform"`
	Version  string `json:"version"`
}

type rexClientPrincipal struct {
	Kind      string `json:"kind"`
	Transport string `json:"transport"`
	Node      string `json:"node"`
	Display   string `json:"display"`
}

type rexClientEntry struct {
	ClientID        string             `json:"client_id"`
	ConnectionState string             `json:"connection_state"`
	Info            rexClientInfo      `json:"info"`
	Principal       rexClientPrincipal `json:"principal"`
}

type rexClientListResponse struct {
	Clients []rexClientEntry `json:"clients"`
}

type rexBlockInspectResponse struct {
	SessionID string `json:"session_id"`
	Block     struct {
		BlockID string `json:"block_id"`
		Owner   string `json:"owner"`
	} `json:"block"`
}

func isLocalRexClient(c rexClientEntry) bool {
	switch strings.ToLower(strings.TrimSpace(c.Principal.Kind)) {
	case "peer", "windows_peer":
		return true
	}
	switch strings.ToLower(strings.TrimSpace(c.Principal.Transport)) {
	case "named_pipe", "pipe", "unix", "unix_socket", "unixpacket":
		return true
	}
	return false
}

func isConnectedRexAppClient(c rexClientEntry) bool {
	if strings.TrimSpace(c.ClientID) == "" {
		return false
	}
	if !strings.EqualFold(strings.TrimSpace(c.Info.Kind), "app") {
		return false
	}
	if strings.EqualFold(strings.TrimSpace(c.ConnectionState), "lost") {
		return false
	}
	return true
}

func normalizeRexPlatformAlias(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "mac", "macos", "osx", "darwin", "macbook", "imac":
		return "macos"
	case "win", "windows", "win32", "pc":
		return "windows"
	case "linux":
		return "linux"
	case "ios", "iphone", "ipad":
		return "ios"
	case "freebsd":
		return "freebsd"
	case "web", "browser":
		return "web"
	default:
		return strings.ToLower(strings.TrimSpace(raw))
	}
}

// matchRexAppClient resolves a user-specified client selector (client ID, label,
// Tailscale node name, substring, or platform alias like "mac" / "windows")
// against connected Rex app clients.
func matchRexAppClient(clients []rexClientEntry, query string) (rexClientEntry, bool) {
	q := strings.TrimSpace(query)
	if q == "" {
		return rexClientEntry{}, false
	}
	qLower := strings.ToLower(q)

	apps := make([]rexClientEntry, 0, len(clients))
	for _, c := range clients {
		if isConnectedRexAppClient(c) {
			apps = append(apps, c)
		}
	}
	if len(apps) == 0 {
		return rexClientEntry{}, false
	}

	// 1. Exact client_id match.
	for _, c := range apps {
		if strings.EqualFold(strings.TrimSpace(c.ClientID), q) {
			return c, true
		}
	}
	// 2. Exact label match.
	for _, c := range apps {
		if lbl := strings.TrimSpace(c.Info.Label); lbl != "" && strings.EqualFold(lbl, q) {
			return c, true
		}
	}
	// 3. Exact Tailscale node name match.
	for _, c := range apps {
		if node := strings.TrimSpace(c.Principal.Node); node != "" && strings.EqualFold(node, q) {
			return c, true
		}
	}
	// 4. Case-insensitive substring match on label or Tailscale node name.
	for _, c := range apps {
		lbl := strings.ToLower(strings.TrimSpace(c.Info.Label))
		node := strings.ToLower(strings.TrimSpace(c.Principal.Node))
		if (lbl != "" && strings.Contains(lbl, qLower)) || (node != "" && strings.Contains(node, qLower)) {
			return c, true
		}
	}
	// 5. Platform match ("mac", "macos", "windows", "linux", "ios", etc.).
	wantPlatform := normalizeRexPlatformAlias(q)
	if wantPlatform != "" {
		for _, c := range apps {
			if normalizeRexPlatformAlias(c.Info.Platform) == wantPlatform {
				return c, true
			}
		}
	}
	return rexClientEntry{}, false
}

// resolveRemoteRexRouteClient decides whether req should be routed to a remote Rex client
// via `rex open --client <client_id> <webRedirectURL>`.
// Returns ("", false) when the request should open locally on this machine.
func resolveRemoteRexRouteClient(req OpenTargetRequest, clients []rexClientEntry, blockOwnerID string) (string, bool) {
	if req.Routed {
		return "", false
	}

	if strings.TrimSpace(req.Client) != "" {
		matched, ok := matchRexAppClient(clients, req.Client)
		if !ok || isLocalRexClient(matched) {
			return "", false
		}
		return matched.ClientID, true
	}

	owner := strings.TrimSpace(blockOwnerID)
	if strings.TrimSpace(req.BlockID) == "" || owner == "" {
		return "", false
	}
	for _, c := range clients {
		if !isConnectedRexAppClient(c) {
			continue
		}
		if strings.EqualFold(strings.TrimSpace(c.ClientID), owner) {
			if isLocalRexClient(c) {
				return "", false
			}
			return c.ClientID, true
		}
	}
	return "", false
}

// buildWebRedirectURLFromLoupeURL converts a `loupe://open?...` URL into the static
// GitHub Pages HTTPS redirector URL using `#` fragment parameters (never sent over
// the network), stripping `client`/`device` and adding `routed=1` to prevent loops.
func buildWebRedirectURLFromLoupeURL(rawURL string) (string, bool) {
	req, err := ParseLoupeURL(rawURL)
	if err != nil || (strings.TrimSpace(req.Path) == "" && req.Action != "changes") {
		return "", false
	}

	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return "", false
	}
	inQ := u.Query()
	outQ := url.Values{}

	copyKey := func(k string) {
		if v := strings.TrimSpace(inQ.Get(k)); v != "" {
			outQ.Set(k, v)
		}
	}
	if req.Action == "changes" {
		outQ.Set("action", "changes")
	}
	copyKey("block")
	copyKey("session")
	copyKey("host")
	if req.Path != "" {
		outQ.Set("path", req.Path)
	}
	if req.Line > 0 {
		outQ.Set("line", inQ.Get("line"))
		if outQ.Get("line") == "" {
			outQ.Set("line", strconvItoaPositive(req.Line))
		}
	}
	if req.Mode != "" {
		outQ.Set("mode", req.Mode)
	}
	copyKey("base")
	outQ.Set("routed", "1")

	return loupeWebRedirectBaseURL + "#" + outQ.Encode(), true
}

func strconvItoaPositive(n int) string {
	if n <= 0 {
		return ""
	}
	// Small allocation-free conversion via standard digits.
	var buf [20]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + (n % 10))
		n /= 10
	}
	return string(buf[i:])
}

func runLocalRexJSON(rexBin string, timeout time.Duration, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	fullArgs := append([]string{"--autostart=false"}, args...)
	cmd := exec.CommandContext(ctx, rexBin, fullArgs...)
	hideCmdWindow(cmd)
	var stdout bytes.Buffer
	cmd.Stdout = &stdout
	if err := cmd.Run(); err != nil {
		return nil, err
	}
	return stdout.Bytes(), nil
}

func queryLocalRexClients(rexBin string) ([]rexClientEntry, error) {
	out, err := runLocalRexJSON(rexBin, 1500*time.Millisecond, "client", "ls", "--json")
	if err != nil {
		return nil, err
	}
	var resp rexClientListResponse
	if err := json.Unmarshal(out, &resp); err != nil {
		return nil, err
	}
	return resp.Clients, nil
}

func queryLocalRexBlockOwner(rexBin, blockID string) string {
	id := strings.TrimSpace(blockID)
	if id == "" {
		return ""
	}
	out, err := runLocalRexJSON(rexBin, 1500*time.Millisecond, "block", "inspect", id, "--json")
	if err != nil {
		return ""
	}
	var resp rexBlockInspectResponse
	if err := json.Unmarshal(out, &resp); err != nil {
		return ""
	}
	return strings.TrimSpace(resp.Block.Owner)
}

func runRexOpenForClient(rexBin, clientID, webURL string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, rexBin, "--autostart=false", "open", "--client", clientID, webURL)
	hideCmdWindow(cmd)
	return cmd.Run()
}

// tryRouteURLToRemoteRexClient checks if a `loupe://` URL targets a remote Rex client
// (either explicitly via `&client=...` or implicitly because `$REX_BLOCK`'s owner is a
// remote client such as a Mac connected over Tailscale) and, when `useWebRedirect` is
// enabled, forwards it via `rex open --client <id> <https-redirect-url>`.
func tryRouteURLToRemoteRexClient(rawURL string, useWebRedirect bool) bool {
	if !useWebRedirect {
		return false
	}
	req, err := ParseLoupeURL(rawURL)
	if err != nil || req.Routed {
		return false
	}
	if req.Client == "" && req.BlockID == "" {
		return false
	}

	rexBin := findRexBinaryOS()
	if rexBin == "" {
		return false
	}

	clients, err := queryLocalRexClients(rexBin)
	if err != nil || len(clients) == 0 {
		return false
	}

	var blockOwner string
	if req.Client == "" && req.BlockID != "" {
		blockOwner = queryLocalRexBlockOwner(rexBin, req.BlockID)
	}

	targetClientID, shouldRoute := resolveRemoteRexRouteClient(req, clients, blockOwner)
	if !shouldRoute || targetClientID == "" {
		return false
	}

	webURL, ok := buildWebRedirectURLFromLoupeURL(rawURL)
	if !ok {
		return false
	}
	return runRexOpenForClient(rexBin, targetClientID, webURL) == nil
}

func tryRouteCLIArgsToRemoteRexClient(args []string) bool {
	urls, hasOther := extractLoupeURLArgs(args)
	if len(urls) == 0 || hasOther {
		return false
	}
	if !loadSavedUseWebLinkRedirect() {
		return false
	}
	routedAll := true
	for _, u := range urls {
		if !tryRouteURLToRemoteRexClient(u, true) {
			routedAll = false
		}
	}
	return routedAll
}

// resolveLocalRexRouteClient finds a connected local Rex desktop app client
// (used as a Windows Session 0 -> Session 1 fallback when Loupe is not running
// and the interactive launcher task is unavailable).
func resolveLocalRexRouteClient(req OpenTargetRequest, clients []rexClientEntry, blockOwnerID string) (string, bool) {
	if req.Routed {
		return "", false
	}

	if strings.TrimSpace(req.Client) != "" {
		matched, ok := matchRexAppClient(clients, req.Client)
		if ok && isLocalRexClient(matched) {
			return matched.ClientID, true
		}
	}

	owner := strings.TrimSpace(blockOwnerID)
	if owner != "" {
		for _, c := range clients {
			if isConnectedRexAppClient(c) && isLocalRexClient(c) && strings.EqualFold(strings.TrimSpace(c.ClientID), owner) {
				return c.ClientID, true
			}
		}
	}

	for _, c := range clients {
		if isConnectedRexAppClient(c) && isLocalRexClient(c) {
			return c.ClientID, true
		}
	}
	return "", false
}

func tryRouteURLToLocalRexClient(rawURL string, useWebRedirect bool) bool {
	if !useWebRedirect {
		return false
	}
	req, err := ParseLoupeURL(rawURL)
	if err != nil || req.Routed {
		return false
	}

	rexBin := findRexBinaryOS()
	if rexBin == "" {
		return false
	}

	clients, err := queryLocalRexClients(rexBin)
	if err != nil || len(clients) == 0 {
		return false
	}

	var blockOwner string
	if req.BlockID != "" {
		blockOwner = queryLocalRexBlockOwner(rexBin, req.BlockID)
	}

	targetClientID, ok := resolveLocalRexRouteClient(req, clients, blockOwner)
	if !ok || targetClientID == "" {
		return false
	}

	webURL, ok := buildWebRedirectURLFromLoupeURL(rawURL)
	if !ok {
		return false
	}
	return runRexOpenForClient(rexBin, targetClientID, webURL) == nil
}

func tryRouteCLIArgsToLocalRexClient(args []string) bool {
	urls, hasOther := extractLoupeURLArgs(args)
	if len(urls) == 0 || hasOther {
		return false
	}
	if !loadSavedUseWebLinkRedirect() {
		return false
	}
	routedAll := true
	for _, u := range urls {
		if !tryRouteURLToLocalRexClient(u, true) {
			routedAll = false
		}
	}
	return routedAll
}
