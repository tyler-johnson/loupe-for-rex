package main

import (
	"net/url"
	"strings"
	"testing"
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
