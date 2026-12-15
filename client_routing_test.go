package main

import (
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestRemoteRexClientRoutingAndMatching(t *testing.T) {
	localWin := rexClientEntry{
		ClientID:        "client:local-win",
		ConnectionState: "connected",
		Info: rexClientInfo{
			Kind:     "app",
			Platform: "windows",
			Label:    "DESKTOP-OHN5J6I",
			Name:     "rex-win32",
		},
		Principal: rexClientPrincipal{
			Kind:      "windows_peer",
			Transport: "named_pipe",
		},
	}
	remoteMac := rexClientEntry{
		ClientID:        "client:remote-mac",
		ConnectionState: "connected",
		Info: rexClientInfo{
			Kind:     "app",
			Platform: "macos",
			Label:    "MacBook-Pro",
			Name:     "Rex.app",
		},
		Principal: rexClientPrincipal{
			Kind:      "tailscale",
			Transport: "tailscale",
			Node:      "tylers-macbook-pro",
		},
	}
	lostLinux := rexClientEntry{
		ClientID:        "client:lost-linux",
		ConnectionState: "lost",
		Info: rexClientInfo{
			Kind:     "app",
			Platform: "linux",
			Label:    "devbox",
		},
		Principal: rexClientPrincipal{
			Kind: "tailscale",
		},
	}
	cliClient := rexClientEntry{
		ClientID:        "client:cli-1",
		ConnectionState: "connected",
		Info: rexClientInfo{
			Kind:     "cli",
			Platform: "macos",
			Label:    "MacBook-Pro",
		},
		Principal: rexClientPrincipal{
			Kind: "tailscale",
		},
	}

	clients := []rexClientEntry{cliClient, localWin, lostLinux, remoteMac}

	// 1. Local owner -> opens natively on this machine (no remote routing).
	reqAuto := OpenTargetRequest{BlockID: "block:1", Path: "README.md"}
	if cid, ok := resolveRemoteRexRouteClient(reqAuto, clients, "client:local-win"); ok || cid != "" {
		t.Fatalf("expected local owner not to route remotely, got cid=%q ok=%v", cid, ok)
	}

	// 2. Remote owner (switched to Mac) -> routes to Mac client automatically.
	if cid, ok := resolveRemoteRexRouteClient(reqAuto, clients, "client:remote-mac"); !ok || cid != "client:remote-mac" {
		t.Fatalf("expected remote Mac owner to route to client:remote-mac, got cid=%q ok=%v", cid, ok)
	}

	// 3. Explicit &client= targeting (label, Tailscale node, substring, platform alias, client_id).
	for _, selector := range []string{"MacBook-Pro", "macbook-pro", "tylers-macbook-pro", "macbook", "mac", "macos", "client:remote-mac"} {
		req := OpenTargetRequest{BlockID: "block:1", Path: "README.md", Client: selector}
		if cid, ok := resolveRemoteRexRouteClient(req, clients, "client:local-win"); !ok || cid != "client:remote-mac" {
			t.Fatalf("selector %q: expected client:remote-mac, got cid=%q ok=%v", selector, cid, ok)
		}
	}

	// 4. Explicit &client= targeting the local machine -> opens directly locally.
	for _, selector := range []string{"DESKTOP-OHN5J6I", "windows", "client:local-win"} {
		req := OpenTargetRequest{BlockID: "block:1", Path: "README.md", Client: selector}
		if cid, ok := resolveRemoteRexRouteClient(req, clients, "client:remote-mac"); ok || cid != "" {
			t.Fatalf("local selector %q: expected direct local open, got cid=%q ok=%v", selector, cid, ok)
		}
	}

	// 5. Disconnected ("lost") remote clients are ignored.
	reqLost := OpenTargetRequest{BlockID: "block:1", Path: "README.md", Client: "devbox"}
	if cid, ok := resolveRemoteRexRouteClient(reqLost, clients, ""); ok || cid != "" {
		t.Fatalf("expected lost client not to route, got cid=%q ok=%v", cid, ok)
	}

	// 6. Loop prevention: routed=true never re-routes.
	reqRouted := OpenTargetRequest{BlockID: "block:1", Path: "README.md", Client: "mac", Routed: true}
	if cid, ok := resolveRemoteRexRouteClient(reqRouted, clients, "client:remote-mac"); ok || cid != "" {
		t.Fatalf("expected routed=true never to re-route, got cid=%q ok=%v", cid, ok)
	}

	// 7. ParseLoupeURL parses &client= / &device= and &routed=1; buildWebRedirectURL strips client & adds routed=1.
	parsed, err := ParseLoupeURL("loupe://open?block=block:abc&path=src/app.ts&line=42&mode=source&client=MacBook-Pro")
	if err != nil {
		t.Fatalf("ParseLoupeURL failed: %v", err)
	}
	if parsed.Client != "MacBook-Pro" || parsed.Routed {
		t.Fatalf("unexpected parsed client/routed: %+v", parsed)
	}

	webURL, ok := buildWebRedirectURLFromLoupeURL("loupe://open?block=block:abc&path=src/app.ts&line=42&mode=source&client=MacBook-Pro")
	if !ok {
		t.Fatal("expected buildWebRedirectURLFromLoupeURL to succeed")
	}
	if !strings.HasPrefix(webURL, loupeWebRedirectBaseURL+"#") {
		t.Fatalf("expected # fragment redirect URL, got %q", webURL)
	}
	frag := strings.TrimPrefix(webURL, loupeWebRedirectBaseURL+"#")
	q, err := url.ParseQuery(frag)
	if err != nil {
		t.Fatalf("invalid fragment query %q: %v", frag, err)
	}
	if q.Get("client") != "" || q.Get("device") != "" {
		t.Fatalf("expected client/device stripped from redirected URL, got %q", frag)
	}
	if q.Get("routed") != "1" || q.Get("block") != "block:abc" || q.Get("path") != "src/app.ts" || q.Get("line") != "42" || q.Get("mode") != "source" {
		t.Fatalf("unexpected redirect params: %v", q)
	}
}

func TestSettingsUseWebLinkRedirectDefaultVsExplicitFalse(t *testing.T) {
	legacy, err := unmarshalSettingsJSON([]byte(`{"theme":"dark"}`))
	if err != nil {
		t.Fatalf("unmarshalSettingsJSON legacy failed: %v", err)
	}
	if !legacy.UseWebLinkRedirect {
		t.Fatal("expected UseWebLinkRedirect to default to true when omitted from legacy settings.json")
	}

	explicitFalse, err := unmarshalSettingsJSON([]byte(`{"theme":"dark","useWebLinkRedirect":false}`))
	if err != nil {
		t.Fatalf("unmarshalSettingsJSON explicit false failed: %v", err)
	}
	if explicitFalse.UseWebLinkRedirect {
		t.Fatal("expected explicit useWebLinkRedirect:false to be preserved")
	}
}


func TestResolveLocalRexRouteClientAndPendingLaunchQueue(t *testing.T) {
	clients := []rexClientEntry{
		{
			ClientID:        "client:remote-mac",
			ConnectionState: "connected",
			Info:            rexClientInfo{Kind: "app", Label: "MacBook-Pro", Platform: "macos"},
			Principal:       rexClientPrincipal{Kind: "tailscale", Transport: "tcp", Node: "macbook"},
		},
		{
			ClientID:        "client:local-win",
			ConnectionState: "connected",
			Info:            rexClientInfo{Kind: "app", Label: "Desktop-PC", Platform: "windows"},
			Principal:       rexClientPrincipal{Kind: "windows_peer", Transport: "named_pipe"},
		},
	}

	// 1. Matches local owner or falls back to connected local app client, never remote.
	if cid, ok := resolveLocalRexRouteClient(OpenTargetRequest{BlockID: "b1", Path: "a.md"}, clients, "client:local-win"); !ok || cid != "client:local-win" {
		t.Fatalf("expected local owner client:local-win, got cid=%q ok=%v", cid, ok)
	}
	if cid, ok := resolveLocalRexRouteClient(OpenTargetRequest{BlockID: "b1", Path: "a.md"}, clients, ""); !ok || cid != "client:local-win" {
		t.Fatalf("expected fallback to connected local client, got cid=%q ok=%v", cid, ok)
	}
	if cid, ok := resolveLocalRexRouteClient(OpenTargetRequest{BlockID: "b1", Path: "a.md", Routed: true}, clients, "client:local-win"); ok || cid != "" {
		t.Fatalf("expected routed=true not to re-route locally, got cid=%q ok=%v", cid, ok)
	}
	if cid, ok := resolveLocalRexRouteClient(OpenTargetRequest{Path: "a.md"}, clients[:1], ""); ok || cid != "" {
		t.Fatalf("expected no match when only remote clients connected, got cid=%q ok=%v", cid, ok)
	}

	// 2. Pending launch queue enqueue, remove, expiry, and atomic drain.
	qPath := t.TempDir() + "/pending-launch.json"
	t0 := time.Unix(1_700_000_000, 0)
	id1, err := enqueuePendingLaunchAt(qPath, []string{"loupe.exe", "loupe://open?path=a.md"}, `C:\repo`, t0)
	if err != nil || id1 == "" {
		t.Fatalf("enqueue 1 failed: id=%q err=%v", id1, err)
	}
	id2, err := enqueuePendingLaunchAt(qPath, []string{"loupe.exe", "loupe://open?path=b.md"}, `C:\repo`, t0.Add(10*time.Second))
	if err != nil || id2 == "" {
		t.Fatalf("enqueue 2 failed: id=%q err=%v", id2, err)
	}
	id3, err := enqueuePendingLaunchAt(qPath, []string{"loupe.exe", "loupe://open?path=c.md"}, `C:\repo`, t0.Add(20*time.Second))
	if err != nil || id3 == "" {
		t.Fatalf("enqueue 3 failed: id=%q err=%v", id3, err)
	}

	// Remove middle entry.
	removePendingLaunchAt(qPath, id2, t0.Add(25*time.Second))

	// Drain at t0 + 70s: id1 (age 70s > 60s) should expire, id3 (age 50s <= 60s) should remain.
	drained := drainPendingLaunchQueueAt(qPath, t0.Add(70*time.Second))
	if len(drained) != 1 || drained[0].ID != id3 || len(drained[0].Args) != 2 || drained[0].Args[1] != "loupe://open?path=c.md" {
		t.Fatalf("unexpected drained entries: %+v", drained)
	}

	// Second drain must be empty.
	if again := drainPendingLaunchQueueAt(qPath, t0.Add(71*time.Second)); len(again) != 0 {
		t.Fatalf("expected empty second drain, got %+v", again)
	}
}
