package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func TestLocalAssetMiddlewareRangeAndTraversal(t *testing.T) {
	tmpRoot := t.TempDir()
	outsideDir := t.TempDir()

	insideFile := filepath.Join(tmpRoot, "hello.txt")
	if err := os.WriteFile(insideFile, []byte("0123456789abcdef"), 0644); err != nil {
		t.Fatal(err)
	}
	pdfFile := filepath.Join(tmpRoot, "sample.pdf")
	if err := os.WriteFile(pdfFile, []byte("%PDF-1.4\n"), 0644); err != nil {
		t.Fatal(err)
	}
	outsideFile := filepath.Join(outsideDir, "secret.txt")
	if err := os.WriteFile(outsideFile, []byte("secret"), 0644); err != nil {
		t.Fatal(err)
	}

	reg := NewRootRegistry()
	rootID := reg.RegisterRoot(tmpRoot)
	if rootID == "" {
		t.Fatal("expected non-empty rootID")
	}

	urlPath, ok := reg.ResolveLocalURL(insideFile)
	if !ok || !strings.HasPrefix(urlPath, "/__local__/"+rootID+"/") {
		t.Fatalf("unexpected local URL: %q (ok=%v)", urlPath, ok)
	}

	mw := LocalAssetMiddleware(reg, nil, nil)
	handler := mw(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusTeapot)
	}))

	// 1. Range request returns 206 Partial Content
	req := httptest.NewRequest(http.MethodGet, urlPath, nil)
	req.Header.Set("Range", "bytes=2-5")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusPartialContent {
		t.Fatalf("expected 206 Partial Content, got %d", rec.Code)
	}
	if rec.Body.String() != "2345" {
		t.Fatalf("expected range body '2345', got %q", rec.Body.String())
	}

	// 2. PDF serves inline with application/pdf
	pdfURL, _ := reg.ResolveLocalURL(pdfFile)
	pdfReq := httptest.NewRequest(http.MethodGet, pdfURL, nil)
	pdfRec := httptest.NewRecorder()
	handler.ServeHTTP(pdfRec, pdfReq)
	if pdfRec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK for PDF, got %d", pdfRec.Code)
	}
	if ct := pdfRec.Header().Get("Content-Type"); !strings.Contains(ct, "application/pdf") {
		t.Fatalf("expected application/pdf, got %q", ct)
	}
	if cd := pdfRec.Header().Get("Content-Disposition"); cd != "inline" {
		t.Fatalf("expected inline Content-Disposition, got %q", cd)
	}

	// 3. Traversal blocked
	travReq := httptest.NewRequest(http.MethodGet, "/__local__/"+rootID+"/../secret.txt", nil)
	travRec := httptest.NewRecorder()
	handler.ServeHTTP(travRec, travReq)
	if travRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 Forbidden on path traversal, got %d", travRec.Code)
	}

	// 4. Non-local path falls through to next handler
	otherReq := httptest.NewRequest(http.MethodGet, "/index.html", nil)
	otherRec := httptest.NewRecorder()
	handler.ServeHTTP(otherRec, otherReq)
	if otherRec.Code != http.StatusTeapot {
		t.Fatalf("expected fallthrough 418, got %d", otherRec.Code)
	}
}

func TestFormatPathForRex(t *testing.T) {
	reg := NewRootRegistry()
	fsSvc := NewFileService(reg, nil, nil, nil, nil)
	tmpRoot := t.TempDir()
	subFile := filepath.Join(tmpRoot, "src", "app.tsx")
	spaceFile := filepath.Join(tmpRoot, "docs", "my spec.md")

	if got := fsSvc.FormatPathForRex(subFile, tmpRoot, "at"); got != "@src/app.tsx" {
		t.Fatalf("expected @src/app.tsx, got %q", got)
	}
	if got := fsSvc.FormatPathForRex(subFile, tmpRoot, "relative"); got != "src/app.tsx" {
		t.Fatalf("expected src/app.tsx, got %q", got)
	}
	if got := fsSvc.FormatPathForRex(spaceFile, tmpRoot, "at"); got != `@"docs/my spec.md"` {
		t.Fatalf("expected @\"docs/my spec.md\", got %q", got)
	}
	if got := fsSvc.FormatPathForRex(spaceFile, tmpRoot, "relative"); got != `"docs/my spec.md"` {
		t.Fatalf("expected \"docs/my spec.md\", got %q", got)
	}

	// POSIX remote paths must remain forward-slash clean even when Loupe runs on Windows.
	if got := fsSvc.FormatPathForRex("/home/user/repo/src/app.ts", "/home/user/repo", "at"); got != "@src/app.ts" {
		t.Fatalf("expected @src/app.ts, got %q", got)
	}
	if got := fsSvc.FormatPathForRex("/home/user/repo/src/app.ts", "/home/user/repo", "relative"); got != "src/app.ts" {
		t.Fatalf("expected src/app.ts, got %q", got)
	}
	if got := fsSvc.FormatPathForRex("/home/user/repo/src/app.ts", "/home/user/repo", "absolute"); got != "/home/user/repo/src/app.ts" {
		t.Fatalf("expected /home/user/repo/src/app.ts, got %q", got)
	}
	if got := fsSvc.FormatPathForRex("/home/user/repo/docs/my spec.md", "/home/user/repo", "at"); got != `@"docs/my spec.md"` {
		t.Fatalf("expected @\"docs/my spec.md\", got %q", got)
	}
	if got := fsSvc.FormatPathForRex("/home/user/repo/docs/my spec.md", "/home/user/repo", "absolute"); got != `"/home/user/repo/docs/my spec.md"` {
		t.Fatalf("expected \"/home/user/repo/docs/my spec.md\", got %q", got)
	}
}

func TestParseRexPWD(t *testing.T) {
	if runtime.GOOS == "windows" {
		got := parseRexPWD("file://localhost/C:/Users/Tyler/my%20repo")
		want := filepath.Clean(`C:\Users\Tyler\my repo`)
		if got != want {
			t.Fatalf("expected %q, got %q", want, got)
		}
	} else {
		got := parseRexPWD("file://myhost/Users/tyler/my%20repo")
		if got != "/Users/tyler/my repo" {
			t.Fatalf("expected /Users/tyler/my repo, got %q", got)
		}
	}
}

func TestFileURIRoundTrip(t *testing.T) {
	tmpRoot := t.TempDir()
	htmlFile := filepath.Join(tmpRoot, "demo page.html")
	if err := os.WriteFile(htmlFile, []byte("<h1>hi</h1>"), 0644); err != nil {
		t.Fatal(err)
	}

	reg := NewRootRegistry()
	reg.RegisterRoot(tmpRoot)
	fsSvc := NewFileService(reg, nil, nil, nil, nil)

	localURL, ok := reg.ResolveLocalURL(htmlFile)
	if !ok {
		t.Fatal("failed to resolve local URL")
	}

	display := fsSvc.ResolveLocalURLToFileURI(localURL + "?v=3#section")
	wantPrefix := "file:///"
	if !strings.HasPrefix(display, wantPrefix) || !strings.HasSuffix(display, "demo page.html#section") {
		t.Fatalf("unexpected file URI display: %q", display)
	}

	resolvedBack, err := fsSvc.ResolveNavigationTarget(display)
	if err != nil {
		t.Fatalf("ResolveNavigationTarget failed: %v", err)
	}
	if resolvedBack != localURL+"#section" {
		t.Fatalf("expected %q, got %q", localURL+"#section", resolvedBack)
	}
}

func TestParseRexHostsJSON(t *testing.T) {
	raw := []byte(`{
		"home": { "label": "", "endpoint": "unix:///tmp/rex.sock", "this_machine": true, "reached": true },
		"hosts": [
			{
				"host": { "id": "host:1", "label": "devbox", "endpoints": ["https://devbox.local", "ssh://devbox"] },
				"from": "home",
				"held": false
			},
			{
				"host": { "id": "host:2", "label": "staging", "endpoints": ["ssh://staging"] },
				"from": "home",
				"held": false
			}
		],
		"warnings": []
	}`)

	// By default (empty hidden set), all discovered hosts are enabled/shown.
	hosts, err := parseRexHostsJSON(raw, map[string]struct{}{})
	if err != nil {
		t.Fatalf("parseRexHostsJSON failed: %v", err)
	}
	if len(hosts) != 2 {
		t.Fatalf("expected 2 hosts, got %d", len(hosts))
	}
	if hosts[0].Label != "devbox" || !hosts[0].Enabled || len(hosts[0].Endpoints) != 2 {
		t.Fatalf("unexpected host[0]: %+v", hosts[0])
	}
	if hosts[1].Label != "staging" || !hosts[1].Enabled {
		t.Fatalf("unexpected host[1]: %+v", hosts[1])
	}

	// Hiding "staging" disables it while keeping "devbox" enabled.
	hostsHidden, err := parseRexHostsJSON(raw, map[string]struct{}{"staging": {}})
	if err != nil {
		t.Fatalf("parseRexHostsJSON with hidden failed: %v", err)
	}
	if !hostsHidden[0].Enabled {
		t.Fatalf("expected devbox enabled, got %+v", hostsHidden[0])
	}
	if hostsHidden[1].Enabled {
		t.Fatalf("expected staging disabled/hidden, got %+v", hostsHidden[1])
	}
}

func TestRemotePathHelpers(t *testing.T) {
	// Cleaning POSIX and Windows remote paths
	if got := cleanRemotePath("/home/user/repo//src/"); got != "/home/user/repo/src" {
		t.Fatalf("unexpected POSIX clean: %q", got)
	}
	if got := cleanRemotePath("file://devbox/home/user/my%20repo/"); got != "/home/user/my repo" {
		t.Fatalf("unexpected POSIX file:// clean: %q", got)
	}
	if got := cleanRemotePath(`C:\Users\Tyler\repo\`); got != `C:\Users\Tyler\repo` {
		t.Fatalf("unexpected Windows clean: %q", got)
	}
	if got := cleanRemotePath(`/C:/Users/Tyler/repo/`); got != `C:\Users\Tyler\repo` {
		t.Fatalf("unexpected /C:/ clean: %q", got)
	}
	if got := cleanRemotePath(`C:\`); got != `C:\` {
		t.Fatalf("unexpected drive root clean: %q", got)
	}

	// Joining
	if got := joinRemotePath("/home/user", "main.go"); got != "/home/user/main.go" {
		t.Fatalf("unexpected POSIX join: %q", got)
	}
	if got := joinRemotePath("/", "etc"); got != "/etc" {
		t.Fatalf("unexpected POSIX root join: %q", got)
	}
	if got := joinRemotePath(`C:\Users\Tyler`, "main.go"); got != `C:\Users\Tyler\main.go` {
		t.Fatalf("unexpected Windows join: %q", got)
	}
	if got := joinRemotePath(`C:\`, "Users"); got != `C:\Users` {
		t.Fatalf("unexpected Windows root join: %q", got)
	}

	// Base names
	if got := remoteBaseName("/home/user/repo"); got != "repo" {
		t.Fatalf("unexpected POSIX base: %q", got)
	}
	if got := remoteBaseName(`C:\Users\Tyler\repo`); got != "repo" {
		t.Fatalf("unexpected Windows base: %q", got)
	}

	// formatRexCpSpec
	if got := formatRexCpSpec("/home/user/file.txt"); got != ":/home/user/file.txt" {
		t.Fatalf("unexpected POSIX cp spec: %q", got)
	}
	if got := formatRexCpSpec(`C:\Users\Tyler\file.txt`); got != ":/C:/Users/Tyler/file.txt" {
		t.Fatalf("unexpected Windows cp spec: %q", got)
	}
	if got := formatRexCpSpec(`C:/Users/Tyler/file.txt`); got != ":/C:/Users/Tyler/file.txt" {
		t.Fatalf("unexpected Windows slash cp spec: %q", got)
	}

	// resolveRemoteRelativePath (Markdown links)
	if got := resolveRemoteRelativePath("/home/user/docs/guide.md", "./api/spec.md#intro"); got != "/home/user/docs/api/spec.md" {
		t.Fatalf("unexpected POSIX relative link: %q", got)
	}
	if got := resolveRemoteRelativePath("/home/user/docs/guide.md", "../README.md"); got != "/home/user/README.md" {
		t.Fatalf("unexpected POSIX parent link: %q", got)
	}
	if got := resolveRemoteRelativePath(`C:\repo\docs\guide.md`, "../README.md"); got != `C:\repo\README.md` {
		t.Fatalf("unexpected Windows parent link: %q", got)
	}
	if got := resolveRemoteRelativePath("/home/user/docs/guide.md", "#only-anchor"); got != "" {
		t.Fatalf("expected empty for anchor-only link, got %q", got)
	}
}

func TestParseRemoteListDir(t *testing.T) {
	raw := []byte(`{
		"path": "/home/user/project",
		"home": "/home/user",
		"status": "ok",
		"truncated": false,
		"entries": [
			{"name": "README.md", "file": true, "symlink": false},
			{"name": ".git", "file": false, "symlink": false},
			{"name": "node_modules", "file": false, "symlink": false},
			{"name": "src", "file": false, "symlink": false},
			{"name": "app.go", "file": true, "symlink": false},
			{"name": ".env", "file": true, "symlink": false},
			{"name": "assets", "file": false, "symlink": false}
		]
	}`)

	// Excluded system files (.git, .DS_Store) are always hidden; dotfiles (.env) stay visible when hideDotfiles=false
	entries, err := parseRemoteListDir(raw, "/home/user/project", false, defaultExcludedFiles(), false)
	if err != nil {
		t.Fatalf("parseRemoteListDir failed: %v", err)
	}
	if len(entries) != 6 {
		t.Fatalf("expected 6 visible entries (excluding .git), got %d: %+v", len(entries), entries)
	}
	// Directories first, case-insensitive alphabetical
	wantOrder := []struct {
		name  string
		isDir bool
		path  string
	}{
		{"assets", true, "/home/user/project/assets"},
		{"node_modules", true, "/home/user/project/node_modules"},
		{"src", true, "/home/user/project/src"},
		{".env", false, "/home/user/project/.env"},
		{"app.go", false, "/home/user/project/app.go"},
		{"README.md", false, "/home/user/project/README.md"},
	}
	for i, w := range wantOrder {
		if entries[i].Name != w.name || entries[i].IsDir != w.isDir || entries[i].Path != w.path || entries[i].IsIgnored {
			t.Fatalf("entry[%d] = %+v, want %+v (isIgnored=false)", i, entries[i], w)
		}
	}

	// Excluded files remain hidden even when showIgnored=true
	stillExcluded, err := parseRemoteListDir(raw, "/home/user/project", true, defaultExcludedFiles(), false)
	if err != nil {
		t.Fatalf("parseRemoteListDir(showIgnored=true) failed: %v", err)
	}
	if len(stillExcluded) != 6 {
		t.Fatalf("expected .git still excluded with showIgnored=true, got %d", len(stillExcluded))
	}

	// Clearing excludedFiles shows .git
	allEntries, err := parseRemoteListDir(raw, "/home/user/project", false, []string{}, false)
	if err != nil {
		t.Fatalf("parseRemoteListDir(empty excluded) failed: %v", err)
	}
	if len(allEntries) != 7 {
		t.Fatalf("expected 7 entries with empty excludedFiles, got %d", len(allEntries))
	}
	if !allEntries[0].IsDir || allEntries[0].Name != ".git" {
		t.Fatalf("expected .git first when excludedFiles is empty, got %+v", allEntries[0])
	}
}

func TestRemoteAssetMiddlewareSecurityAndServing(t *testing.T) {
	reg := NewRootRegistry()
	rexSvc := NewRexService(reg, nil, nil)
	cache := NewRemoteCacheInDir(t.TempDir())

	// Register one enabled host ("devbox") and one hidden/disabled host ("secretbox").
	rexSvc.mu.Lock()
	rexSvc.hiddenHosts = map[string]struct{}{"secretbox": {}}
	rexSvc.state.Hosts = []RexHost{
		{ID: "host:1", Label: "devbox", Enabled: true, Connected: true},
		{ID: "host:2", Label: "secretbox", Enabled: false, Connected: false},
	}
	rexSvc.mu.Unlock()

	// Seed a cached HTML file for devbox so middleware serves it without calling `rex cp`.
	cachedHTML := filepath.Join(t.TempDir(), "page.html")
	if err := os.WriteFile(cachedHTML, []byte("<h1>Hello Remote</h1>"), 0644); err != nil {
		t.Fatal(err)
	}
	cache.SeedEntry("devbox", "/home/user/site/page.html", cachedHTML, "1-0")

	mw := LocalAssetMiddleware(reg, rexSvc, cache)
	handler := mw(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusTeapot)
	}))

	// 1. Disabled/hidden host is rejected with 403 Forbidden
	disReq := httptest.NewRequest(http.MethodGet, "/__remote__/secretbox/home/user/a.txt", nil)
	disRec := httptest.NewRecorder()
	handler.ServeHTTP(disRec, disReq)
	if disRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for hidden host, got %d", disRec.Code)
	}

	// 2. Unknown host is rejected with 403 Forbidden
	unkReq := httptest.NewRequest(http.MethodGet, "/__remote__/unknownbox/home/user/a.txt", nil)
	unkRec := httptest.NewRecorder()
	handler.ServeHTTP(unkRec, unkReq)
	if unkRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for unknown host, got %d", unkRec.Code)
	}

	// 3. Traversal with `..` is rejected with 403 Forbidden
	travReq := httptest.NewRequest(http.MethodGet, "/__remote__/devbox/home/user/../../etc/passwd", nil)
	travRec := httptest.NewRecorder()
	handler.ServeHTTP(travRec, travReq)
	if travRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for traversal, got %d", travRec.Code)
	}

	// 4. Encoded traversal `%2e%2e` is also rejected with 403 Forbidden
	encTravReq := httptest.NewRequest(http.MethodGet, "/__remote__/devbox/home/%2e%2e/etc/passwd", nil)
	encTravRec := httptest.NewRecorder()
	handler.ServeHTTP(encTravRec, encTravReq)
	if encTravRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for encoded traversal, got %d", encTravRec.Code)
	}

	// 5. Allowed host serves cached HTML inline with text/html
	okURL := buildRemoteAssetURL("devbox", "/home/user/site/page.html") + "?v=1-0"
	okReq := httptest.NewRequest(http.MethodGet, okURL, nil)
	okRec := httptest.NewRecorder()
	handler.ServeHTTP(okRec, okReq)
	if okRec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK for allowed cached remote file, got %d", okRec.Code)
	}
	if ct := okRec.Header().Get("Content-Type"); !strings.Contains(ct, "text/html") {
		t.Fatalf("expected text/html, got %q", ct)
	}
	if cd := okRec.Header().Get("Content-Disposition"); cd != "inline" {
		t.Fatalf("expected inline Content-Disposition, got %q", cd)
	}
	if okRec.Body.String() != "<h1>Hello Remote</h1>" {
		t.Fatalf("unexpected body: %q", okRec.Body.String())
	}

	// 6. ResolveLocalURLToFileURI & ResolveNavigationTarget round-trip for rex://
	fsSvc := NewFileService(reg, nil, rexSvc, cache, nil)
	display := fsSvc.ResolveLocalURLToFileURI(okURL + "#top")
	if display != "rex://devbox/home/user/site/page.html#top" {
		t.Fatalf("unexpected rex:// display URI: %q", display)
	}
	navBack, err := fsSvc.ResolveNavigationTarget(display)
	if err != nil {
		t.Fatalf("ResolveNavigationTarget(rex://) failed: %v", err)
	}
	if navBack != "/__remote__/devbox/home/user/site/page.html#top" {
		t.Fatalf("unexpected resolved remote nav URL: %q", navBack)
	}
}

func TestDedupeRemoteSessionRoots(t *testing.T) {
	reg := NewRootRegistry()
	rs := NewRexService(reg, nil, nil)

	blocks := []RexBlock{
		{Host: "devbox", BlockID: "b1", CWD: "/home/dev/project/"},
		{Host: "devbox", BlockID: "b2", CWD: "/home/dev/project"},
		{Host: "devbox", BlockID: "b3", CWD: "/var/log"},
	}

	roots := rs.dedupeSessionRoots("devbox", "sess-1", blocks)
	if len(roots) != 2 {
		t.Fatalf("expected 2 deduped remote roots, got %d: %+v", len(roots), roots)
	}
	if roots[0].Host != "devbox" || roots[0].SessionID != "sess-1" || roots[0].BlockID != "b1" || roots[0].Path != "/home/dev/project" || roots[0].Name != "project" || len(roots[0].BlockIDs) != 2 {
		t.Fatalf("unexpected remote root[0]: %+v", roots[0])
	}
	if roots[1].Path != "/var/log" || roots[1].Name != "log" || roots[1].BlockID != "b3" {
		t.Fatalf("unexpected remote root[1]: %+v", roots[1])
	}
}

func TestSettingsSanitizeHiddenRemoteHosts(t *testing.T) {
	s := defaultAppSettings()
	s.HiddenRemoteHosts = nil
	cleaned := sanitizeSettings(s)
	if cleaned.HiddenRemoteHosts == nil || len(cleaned.HiddenRemoteHosts) != 0 {
		t.Fatalf("expected non-nil empty slice, got %#v", cleaned.HiddenRemoteHosts)
	}

	s.HiddenRemoteHosts = []string{" devbox ", "", "staging", "devbox"}
	cleaned = sanitizeSettings(s)
	if len(cleaned.HiddenRemoteHosts) != 2 || cleaned.HiddenRemoteHosts[0] != "devbox" || cleaned.HiddenRemoteHosts[1] != "staging" {
		t.Fatalf("unexpected deduplicated HiddenRemoteHosts: %#v", cleaned.HiddenRemoteHosts)
	}
}

func TestSettingsSanitizeUIScale(t *testing.T) {
	cases := []struct {
		in   int
		want int
	}{
		{-10, 100},
		{0, 100},
		{80, 92},
		{85, 92},
		{90, 92},
		{92, 92},
		{95, 92},
		{96, 100},
		{100, 100},
		{105, 100},
		{106, 110},
		{110, 110},
		{115, 110},
		{125, 110},
		{150, 110},
		{200, 110},
	}

	for _, tc := range cases {
		s := defaultAppSettings()
		s.UIScale = tc.in
		got := sanitizeSettings(s).UIScale
		if got != tc.want {
			t.Fatalf("sanitizeSettings(UIScale=%d) = %d, want %d", tc.in, got, tc.want)
		}
	}

	// Verify legacy settings.json values snap cleanly through unmarshalSettingsJSON.
	for _, tc := range []struct {
		raw  string
		want int
	}{
		{`{"uiScale": 85}`, 92},
		{`{"uiScale": 100}`, 100},
		{`{"uiScale": 125}`, 110},
		{`{}`, 100},
	} {
		loaded, err := unmarshalSettingsJSON([]byte(tc.raw))
		if err != nil {
			t.Fatalf("unmarshalSettingsJSON(%s) failed: %v", tc.raw, err)
		}
		if loaded.UIScale != tc.want {
			t.Fatalf("unmarshalSettingsJSON(%s).UIScale = %d, want %d", tc.raw, loaded.UIScale, tc.want)
		}
	}
}

func TestParseLoupeURL(t *testing.T) {
	// 1. Full query params (POSIX remote path)
	req, err := ParseLoupeURL("loupe://open?path=/home/dev/my%20report.html&host=workstation&mode=preview&line=42&block=blk_1&session=sess_1")
	if err != nil {
		t.Fatalf("ParseLoupeURL failed: %v", err)
	}
	if req.Host != "workstation" || req.Path != "/home/dev/my report.html" || req.Mode != "preview" || req.Line != 42 || req.BlockID != "blk_1" || req.SessionID != "sess_1" {
		t.Fatalf("unexpected parsed request: %+v", req)
	}

	// 2. Alias `loupe://file` with Windows path + encoded spaces + uppercase mode
	winReq, err := ParseLoupeURL(`loupe://file?path=C%3A%5CUsers%5CTyler%5Cmy%20spec.md&mode=SPLIT&line=12`)
	if err != nil {
		t.Fatalf("ParseLoupeURL(file alias) failed: %v", err)
	}
	if winReq.Path != `C:\Users\Tyler\my spec.md` || winReq.Mode != "split" || winReq.Line != 12 {
		t.Fatalf("unexpected Windows parsed request: %+v", winReq)
	}

	// 3. URL path fallback (POSIX)
	fallbackReq, err := ParseLoupeURL("loupe://open/home/dev/my%20file.ts?host=buildbox&line=7")
	if err != nil {
		t.Fatalf("ParseLoupeURL(path fallback) failed: %v", err)
	}
	if fallbackReq.Host != "buildbox" || fallbackReq.Path != "/home/dev/my file.ts" || fallbackReq.Line != 7 {
		t.Fatalf("unexpected fallback request: %+v", fallbackReq)
	}

	// 4. URL path fallback (Windows drive)
	winFallback, err := ParseLoupeURL("loupe://open/C:/Users/Tyler/notes.md?mode=source")
	if err != nil {
		t.Fatalf("ParseLoupeURL(Windows path fallback) failed: %v", err)
	}
	if winFallback.Path != "C:/Users/Tyler/notes.md" || winFallback.Mode != "source" {
		t.Fatalf("unexpected Windows fallback request: %+v", winFallback)
	}

	// 5. Trailing :line inside path when line param omitted + invalid mode/line ignored
	inlineLine, err := ParseLoupeURL("loupe://open?path=src/app.ts:88&mode=bogus&line=-3")
	if err != nil {
		t.Fatalf("ParseLoupeURL(:line) failed: %v", err)
	}
	if inlineLine.Path != "src/app.ts" || inlineLine.Line != 88 || inlineLine.Mode != "" {
		t.Fatalf("unexpected inline line request: %+v", inlineLine)
	}

	// 6. Invalid / empty URLs must fail
	for _, bad := range []string{
		"",
		"https://example.com/a.md",
		"loupe://unknown?path=a.md",
		"loupe://open",
		"loupe://open/",
		"loupe://open?host=workstation",
	} {
		if _, err := ParseLoupeURL(bad); err == nil {
			t.Fatalf("expected error for invalid URL %q", bad)
		}
	}
}

func TestResolveOpenTargetWithRexBlocks(t *testing.T) {
	localDir := t.TempDir()
	reg := NewRootRegistry()
	rs := NewRexService(reg, nil, nil)

	rs.mu.Lock()
	rs.state.Hosts = []RexHost{
		{ID: "h1", Label: "workstation", Enabled: true, Connected: true},
		{ID: "h2", Label: "buildbox", Enabled: true, Connected: true},
	}
	rs.state.Sessions = []RexSession{
		{
			Host:      "",
			SessionID: "sess-local",
			Blocks: []RexBlock{
				{Host: "", BlockID: "blk-local", CWD: localDir},
			},
			Roots: []RexRoot{
				{Host: "", SessionID: "sess-local", BlockID: "blk-local", Path: localDir},
			},
		},
		{
			Host:      "workstation",
			SessionID: "sess-rem-posix",
			Blocks: []RexBlock{
				{Host: "workstation", BlockID: "blk-rem-posix", CWD: "/home/dev/project"},
			},
			Roots: []RexRoot{
				{Host: "workstation", SessionID: "sess-rem-posix", BlockID: "blk-rem-posix", Path: "/home/dev/project"},
			},
		},
		{
			Host:      "buildbox",
			SessionID: "sess-rem-win",
			Blocks: []RexBlock{
				{Host: "buildbox", BlockID: "blk-rem-win", CWD: `C:\work\repo`},
			},
			Roots: []RexRoot{
				{Host: "buildbox", SessionID: "sess-rem-win", BlockID: "blk-rem-win", Path: `C:\work\repo`},
			},
		},
	}
	rs.mu.Unlock()

	// 1. Local block resolves relative path & sets RootPath
	localRes := ResolveOpenTarget(OpenTargetRequest{
		BlockID: "blk-local",
		Path:    "docs/plan.md",
		Mode:    "preview",
	}, rs)
	wantLocal := filepath.Join(localDir, "docs", "plan.md")
	if localRes.Host != "" || localRes.SessionID != "sess-local" || localRes.Path != wantLocal || localRes.RootPath != localDir {
		t.Fatalf("unexpected local block resolution: %+v (want path=%q root=%q)", localRes, wantLocal, localDir)
	}

	// 2. Remote POSIX block infers host & resolves relative path against remote CWD
	remPosixRes := ResolveOpenTarget(OpenTargetRequest{
		BlockID: "blk-rem-posix",
		Path:    "out/report.html",
	}, rs)
	if remPosixRes.Host != "workstation" || remPosixRes.SessionID != "sess-rem-posix" || remPosixRes.Path != "/home/dev/project/out/report.html" || remPosixRes.RootPath != "/home/dev/project" {
		t.Fatalf("unexpected remote POSIX block resolution: %+v", remPosixRes)
	}

	// 3. Remote POSIX block resolves `../` relative path cleanly
	remParentRes := ResolveOpenTarget(OpenTargetRequest{
		BlockID: "blk-rem-posix",
		Path:    "../shared/spec.md",
	}, rs)
	if remParentRes.Host != "workstation" || remParentRes.Path != "/home/dev/shared/spec.md" || remParentRes.RootPath != "/home/dev/project" {
		t.Fatalf("unexpected remote parent resolution: %+v", remParentRes)
	}

	// 4. Remote Windows block infers host & resolves relative path against Windows CWD
	remWinRes := ResolveOpenTarget(OpenTargetRequest{
		BlockID: "blk-rem-win",
		Path:    `src\main.go`,
		Line:    99,
	}, rs)
	if remWinRes.Host != "buildbox" || remWinRes.SessionID != "sess-rem-win" || remWinRes.Path != `C:\work\repo\src\main.go` || remWinRes.RootPath != `C:\work\repo` || remWinRes.Line != 99 {
		t.Fatalf("unexpected remote Windows block resolution: %+v", remWinRes)
	}

	// 5. Explicit remote host + absolute path without block matches known root
	absRemRes := ResolveOpenTarget(OpenTargetRequest{
		Host: "workstation",
		Path: "/home/dev/project/sub/index.html",
	}, rs)
	if absRemRes.Host != "workstation" || absRemRes.RootPath != "/home/dev/project" {
		t.Fatalf("unexpected absolute remote resolution: %+v", absRemRes)
	}
}

func TestCLIFlagValueSetIgnoresFlagValuesAsOpenedFiles(t *testing.T) {
	workDir := t.TempDir()
	args := []string{"--demo", "--size", "1360x820", "--demo-preset", "hero", "--session", "work", "notes.md", "--", "--size", "after.md"}
	set := newCLIFlagValueSet(args, workDir)

	for _, skip := range []string{"1360x820", " 1360x820 ", "hero", "work", filepath.Join(workDir, "1360x820")} {
		if !set.contains(skip) {
			t.Fatalf("expected %q to be treated as a CLI flag value", skip)
		}
	}
	for _, keep := range []string{"notes.md", filepath.Join(workDir, "notes.md"), "after.md", "--demo", ""} {
		if set.contains(keep) {
			t.Fatalf("expected %q to be opened normally, not skipped as a flag value", keep)
		}
	}
}

func TestParseCLIArgs(t *testing.T) {
	workDir := t.TempDir()
	args := []string{
		"-psn_0_12345",
		"--devtools",
		"src/app.ts:42",
		"src/other.ts:15:8",
		"loupe://open?host=workstation&path=/var/log/app.log&line=9",
	}

	reqs := ParseCLIArgs(args, workDir)
	if len(reqs) != 3 {
		t.Fatalf("expected 3 parsed CLI requests, got %d: %+v", len(reqs), reqs)
	}

	wantApp := filepath.Join(workDir, "src", "app.ts")
	if reqs[0].Host != "" || reqs[0].Path != wantApp || reqs[0].Line != 42 {
		t.Fatalf("unexpected reqs[0]: %+v (want %q:42)", reqs[0], wantApp)
	}

	wantOther := filepath.Join(workDir, "src", "other.ts")
	if reqs[1].Path != wantOther || reqs[1].Line != 15 {
		t.Fatalf("unexpected reqs[1]: %+v (want %q:15)", reqs[1], wantOther)
	}

	if reqs[2].Host != "workstation" || reqs[2].Path != "/var/log/app.log" || reqs[2].Line != 9 {
		t.Fatalf("unexpected reqs[2]: %+v", reqs[2])
	}

	// Test file:// URI parsing
	if runtime.GOOS == "windows" {
		req, ok := ParseCLIArg("file:///C:/Users/Tyler/my%20notes.md#L18", workDir)
		want := filepath.Clean(`C:\Users\Tyler\my notes.md`)
		if !ok || req.Path != want || req.Line != 18 {
			t.Fatalf("unexpected Windows file:// arg: ok=%v req=%+v (want %q:18)", ok, req, want)
		}
		// Ensure Windows drive colon without line suffix is never stripped
		winPlain, ok := ParseCLIArg(`C:\repo\main.go`, workDir)
		if !ok || winPlain.Path != filepath.Clean(`C:\repo\main.go`) || winPlain.Line != 0 {
			t.Fatalf("unexpected Windows plain path: ok=%v req=%+v", ok, winPlain)
		}
		winLine, ok := ParseCLIArg(`C:\repo\main.go:25`, workDir)
		if !ok || winLine.Path != filepath.Clean(`C:\repo\main.go`) || winLine.Line != 25 {
			t.Fatalf("unexpected Windows path:line: ok=%v req=%+v", ok, winLine)
		}
	} else {
		req, ok := ParseCLIArg("file:///Users/tyler/my%20notes.md#L18", workDir)
		if !ok || req.Path != "/Users/tyler/my notes.md" || req.Line != 18 {
			t.Fatalf("unexpected POSIX file:// arg: ok=%v req=%+v", ok, req)
		}
	}
}

func TestDeepLinkColdStartQueueAndDedup(t *testing.T) {
	rs := NewRexService(NewRootRegistry(), nil, nil)
	dl := NewDeepLinkService(rs)

	rawURL := "loupe://open?host=workstation&path=/home/dev/report.html&mode=preview"
	dl.enqueueColdStartArgs([]string{rawURL}, "")
	// Simulating Wails cold-start ApplicationLaunchedWithUrl firing for the same URL
	dl.handleURL(rawURL, "", "", "")

	got := dl.ConsumePendingOpenTargets()
	if len(got) != 1 {
		t.Fatalf("expected 1 deduplicated pending target, got %d: %+v", len(got), got)
	}
	if got[0].Host != "workstation" || got[0].Path != "/home/dev/report.html" || got[0].Mode != "preview" {
		t.Fatalf("unexpected pending target: %+v", got[0])
	}

	// Queue should now be empty
	if again := dl.ConsumePendingOpenTargets(); len(again) != 0 {
		t.Fatalf("expected empty queue after consume, got %+v", again)
	}

	// Simulate closing the main window on macOS (app stays alive without windows):
	// clearing the window resets frontendReady so incoming deep links queue cleanly
	// and trigger window recreation via the window factory.
	recreated := 0
	dl.setWindowFactory(func() *application.WebviewWindow {
		recreated++
		return nil
	})
	dl.clearMainWindow(nil)
	dl.handleURL("loupe://open?host=workstation&path=/home/dev/reopened.md&mode=split", "", "", "")
	if recreated != 1 {
		t.Fatalf("expected window factory to be invoked once when reopening after close, got %d", recreated)
	}
	reopened := dl.ConsumePendingOpenTargets()
	if len(reopened) != 1 || reopened[0].Path != "/home/dev/reopened.md" || reopened[0].Mode != "split" {
		t.Fatalf("expected queued target after window close/reopen, got %+v", reopened)
	}
}

func TestExtractLoupeURLClickedEvent(t *testing.T) {
	// 1. url_clicked with loupe:// URL
	ev1 := `{"type":"session_event","payload":{"session_id":"sess-42","event":{"type":"block_event","payload":{"block_id":"blk-9","creator_name":"com.superlogical.terminal","name":"url_clicked","payload":{"url":"loupe://open?path=report.html&mode=preview"}}}}}`
	u, sessID, blkID, ok := extractLoupeURLClickedEvent(ev1)
	if !ok || u != "loupe://open?path=report.html&mode=preview" || sessID != "sess-42" || blkID != "blk-9" {
		t.Fatalf("unexpected extraction for ev1: ok=%v u=%q sess=%q blk=%q", ok, u, sessID, blkID)
	}

	// 2. terminal.url_clicked with uri field
	ev2 := `{"type":"session_event","payload":{"session_id":"sess-7","event":{"type":"block_event","payload":{"block_id":"blk-3","creator_name":"com.superlogical.terminal","name":"terminal.url_clicked","payload":{"uri":"loupe://file?path=README.md"}}}}}`
	u2, sessID2, blkID2, ok2 := extractLoupeURLClickedEvent(ev2)
	if !ok2 || u2 != "loupe://file?path=README.md" || sessID2 != "sess-7" || blkID2 != "blk-3" {
		t.Fatalf("unexpected extraction for ev2: ok=%v u=%q sess=%q blk=%q", ok2, u2, sessID2, blkID2)
	}

	// 3. Non-loupe URL must be ignored
	evHTTP := `{"type":"session_event","payload":{"session_id":"sess-42","event":{"type":"block_event","payload":{"block_id":"blk-9","name":"url_clicked","payload":{"url":"https://example.com"}}}}}`
	if _, _, _, ok := extractLoupeURLClickedEvent(evHTTP); ok {
		t.Fatal("expected https URL to be ignored")
	}

	// 4. Other block_event names must be ignored
	evPwd := `{"type":"session_event","payload":{"session_id":"sess-42","event":{"type":"block_event","payload":{"block_id":"blk-9","name":"pwd_changed","payload":{"url":"loupe://open?path=a.md"}}}}}`
	if _, _, _, ok := extractLoupeURLClickedEvent(evPwd); ok {
		t.Fatal("expected pwd_changed event to be ignored")
	}
}

func TestShouldRegisterURLSchemeForExe(t *testing.T) {
	if !shouldRegisterURLSchemeForExe(`C:\Users\Tyler\Documents\loupe-for-rex\bin\loupe.exe`) {
		t.Fatal("expected built loupe.exe to be eligible for URL scheme registration")
	}
	for _, skip := range []string{
		"",
		`C:\Users\Tyler\AppData\Local\Temp\go-build123456\b001\loupe-for-rex.test.exe`,
		`C:\Temp\loupe.test.exe`,
		`C:\Program Files\OtherApp\app.exe`,
		filepath.Join(os.TempDir(), "loupe.exe"),
	} {
		if shouldRegisterURLSchemeForExe(skip) {
			t.Fatalf("expected %q to be skipped for URL scheme registration", skip)
		}
	}
}

func TestNewRexServiceInitialConnectingState(t *testing.T) {
	rs := NewRexService(NewRootRegistry(), nil, nil)
	st := rs.GetState()
	if !st.Connecting {
		t.Fatal("expected NewRexService initial state.Connecting to be true")
	}
	if st.Connected {
		t.Fatal("expected NewRexService initial state.Connected to be false")
	}
}

func TestApplyRemoteHostResult(t *testing.T) {
	rs := NewRexService(NewRootRegistry(), nil, nil)

	rs.mu.Lock()
	rs.refreshGen = 5
	rs.state.Connecting = false
	rs.state.Connected = true
	rs.state.RexFound = true
	rs.state.Hosts = []RexHost{
		{ID: "h1", Label: "workstation", Enabled: true, Connecting: true, Connected: false},
		{ID: "h2", Label: "buildbox", Enabled: true, Connecting: true, Connected: false},
	}
	rs.state.Sessions = []RexSession{
		{Host: "", SessionID: "sess-local", Label: "local"},
		{Host: "workstation", SessionID: "sess-ws-old", Label: "ws-old"},
		{Host: "buildbox", SessionID: "sess-build-old", Label: "build-old"},
	}
	rs.mu.Unlock()

	// 1. Stale refreshGen must be ignored cleanly.
	if _, ok := rs.applyRemoteHostResult(4, "workstation", true, "", []RexSession{
		{Host: "workstation", SessionID: "sess-stale", Label: "stale"},
	}); ok {
		t.Fatal("expected stale refreshGen result to be ignored")
	}
	if st := rs.GetState(); !st.Hosts[0].Connecting || st.Hosts[0].Connected {
		t.Fatalf("expected workstation host unchanged after stale gen, got %+v", st.Hosts[0])
	}

	// 2. Valid update for workstation preserves local & buildbox sessions, clears Connecting, sets Connected, and keeps order.
	snap, ok := rs.applyRemoteHostResult(5, "workstation", true, "", []RexSession{
		{Host: "workstation", SessionID: "sess-ws-new", Label: "ws-new"},
	})
	if !ok {
		t.Fatal("expected current refreshGen result for workstation to be applied")
	}
	if snap.Hosts[0].Connecting || !snap.Hosts[0].Connected || snap.Hosts[0].Error != "" {
		t.Fatalf("unexpected workstation host state: %+v", snap.Hosts[0])
	}
	if !snap.Hosts[1].Connecting || snap.Hosts[1].Connected {
		t.Fatalf("expected buildbox host still connecting, got %+v", snap.Hosts[1])
	}
	if len(snap.Sessions) != 3 ||
		snap.Sessions[0].SessionID != "sess-local" ||
		snap.Sessions[1].SessionID != "sess-ws-new" ||
		snap.Sessions[2].SessionID != "sess-build-old" {
		t.Fatalf("unexpected session ordering after workstation update: %+v", snap.Sessions)
	}

	// 3. Failure update for buildbox clears Connecting, records Error, drops buildbox sessions, and keeps local & workstation.
	snap2, ok := rs.applyRemoteHostResult(5, "buildbox", false, "Host unreachable", nil)
	if !ok {
		t.Fatal("expected failure update for buildbox to be applied")
	}
	if snap2.Hosts[1].Connecting || snap2.Hosts[1].Connected || snap2.Hosts[1].Error != "Host unreachable" {
		t.Fatalf("unexpected buildbox host state after error: %+v", snap2.Hosts[1])
	}
	if len(snap2.Sessions) != 2 ||
		snap2.Sessions[0].SessionID != "sess-local" ||
		snap2.Sessions[1].SessionID != "sess-ws-new" {
		t.Fatalf("unexpected sessions after buildbox failure: %+v", snap2.Sessions)
	}

	// 4. Newly hidden host must be ignored cleanly.
	rs.mu.Lock()
	rs.hiddenHosts["workstation"] = struct{}{}
	rs.mu.Unlock()
	if _, ok := rs.applyRemoteHostResult(5, "workstation", false, "should ignore", nil); ok {
		t.Fatal("expected result for newly hidden host to be ignored")
	}
	if st := rs.GetState(); !st.Hosts[0].Connected || st.Hosts[0].Error != "" {
		t.Fatalf("expected hidden workstation host not to be mutated, got %+v", st.Hosts[0])
	}
}

func TestIsExcludedFileName(t *testing.T) {
	defaults := defaultExcludedFiles()

	// Exact & case-insensitive matches
	for _, name := range []string{".git", ".GIT", ".DS_Store", ".ds_store", "Thumbs.db", "thumbs.db", "THUMBS.DB", "desktop.ini", "Desktop.ini"} {
		if !isExcludedFileName(name, defaults) {
			t.Fatalf("expected %q to match defaults %v", name, defaults)
		}
	}

	// Dotfiles NOT in defaults must not match
	for _, name := range []string{".gitignore", ".github", ".env", ".env.local", ".prettierrc", "main.go"} {
		if isExcludedFileName(name, defaults) {
			t.Fatalf("did not expect %q to match defaults %v", name, defaults)
		}
	}

	// Glob patterns (case-insensitive) and invalid pattern safety
	globs := []string{"*.pyc", "*.tmp", "[invalid-glob", "build_*"}
	for _, name := range []string{"module.pyc", "MODULE.PYC", "cache.tmp", "build_42"} {
		if !isExcludedFileName(name, globs) {
			t.Fatalf("expected %q to match globs %v", name, globs)
		}
	}
	for _, name := range []string{"module.py", "tmp", "my_build_42"} {
		if isExcludedFileName(name, globs) {
			t.Fatalf("did not expect %q to match globs %v", name, globs)
		}
	}

	// Empty pattern list excludes nothing
	if isExcludedFileName(".git", []string{}) {
		t.Fatal("expected empty pattern list not to exclude .git")
	}
}

func TestSettingsExcludedFilesDefaultVsExplicitEmpty(t *testing.T) {
	// 1. Legacy settings.json missing "excludedFiles" falls back to sensible defaults
	legacyJSON := []byte(`{"theme":"dark","wordWrap":false}`)
	loadedLegacy, err := unmarshalSettingsJSON(legacyJSON)
	if err != nil {
		t.Fatalf("unmarshalSettingsJSON(legacy) failed: %v", err)
	}
	wantDef := defaultExcludedFiles()
	if len(loadedLegacy.ExcludedFiles) != len(wantDef) {
		t.Fatalf("expected default ExcludedFiles %v, got %v", wantDef, loadedLegacy.ExcludedFiles)
	}
	for i := range wantDef {
		if loadedLegacy.ExcludedFiles[i] != wantDef[i] {
			t.Fatalf("ExcludedFiles[%d] = %q, want %q", i, loadedLegacy.ExcludedFiles[i], wantDef[i])
		}
	}

	// 2. Explicit empty array [] must stay empty
	emptyJSON := []byte(`{"theme":"dark","excludedFiles":[]}`)
	loadedEmpty, err := unmarshalSettingsJSON(emptyJSON)
	if err != nil {
		t.Fatalf("unmarshalSettingsJSON(empty) failed: %v", err)
	}
	if loadedEmpty.ExcludedFiles == nil || len(loadedEmpty.ExcludedFiles) != 0 {
		t.Fatalf("expected explicit empty ExcludedFiles [], got %#v", loadedEmpty.ExcludedFiles)
	}

	// 3. Trimming & case-insensitive deduplication
	customJSON := []byte(`{"excludedFiles":[" .git ", "", "*.pyc", ".GIT", "Thumbs.db", "thumbs.db"]}`)
	loadedCustom, err := unmarshalSettingsJSON(customJSON)
	if err != nil {
		t.Fatalf("unmarshalSettingsJSON(custom) failed: %v", err)
	}
	wantCustom := []string{".git", "*.pyc", "Thumbs.db"}
	if len(loadedCustom.ExcludedFiles) != len(wantCustom) {
		t.Fatalf("expected deduplicated ExcludedFiles %v, got %v", wantCustom, loadedCustom.ExcludedFiles)
	}
	for i := range wantCustom {
		if loadedCustom.ExcludedFiles[i] != wantCustom[i] {
			t.Fatalf("custom ExcludedFiles[%d] = %q, want %q", i, loadedCustom.ExcludedFiles[i], wantCustom[i])
		}
	}
}

func TestListDirGitIgnoreAndDotfiles(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git binary not available in PATH")
	}

	tmpDir := t.TempDir()
	cmd := exec.Command("git", "-C", tmpDir, "init", "-q")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git init failed: %v (%s)", err, string(out))
	}

	mustMkdir := func(rel string) {
		if err := os.MkdirAll(filepath.Join(tmpDir, rel), 0755); err != nil {
			t.Fatal(err)
		}
	}
	mustWrite := func(rel, content string) {
		full := filepath.Join(tmpDir, rel)
		if err := os.MkdirAll(filepath.Dir(full), 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(content), 0644); err != nil {
			t.Fatal(err)
		}
	}

	mustWrite(".gitignore", "game/_captures/\n*.log\n.env.local\n")
	mustMkdir(filepath.Join(".github", "workflows"))
	mustWrite(".env", "FOO=1\n")
	mustWrite(".env.local", "SECRET=1\n")
	mustWrite(".DS_Store", "junk")
	mustWrite(filepath.Join("game", "_captures", "shot.png"), "png")
	mustWrite(filepath.Join("game", "main.go"), "package main\n")
	mustWrite("debug.log", "trace\n")

	settingsSvc := NewSettingsService()
	fsSvc := NewFileService(NewRootRegistry(), nil, nil, nil, settingsSvc)

	byName := func(entries []FileEntry) map[string]FileEntry {
		m := make(map[string]FileEntry, len(entries))
		for _, e := range entries {
			m[e.Name] = e
		}
		return m
	}

	// 1. Root with showIgnored=false
	rootHidden, err := fsSvc.ListDir(tmpDir, false)
	if err != nil {
		t.Fatalf("ListDir(root, false) failed: %v", err)
	}
	rmFalse := byName(rootHidden)
	for _, wantVisible := range []string{".gitignore", ".github", ".env", "game"} {
		e, ok := rmFalse[wantVisible]
		if !ok {
			t.Fatalf("expected %q to be visible with showIgnored=false; got %+v", wantVisible, rootHidden)
		}
		if e.IsIgnored {
			t.Fatalf("expected %q to have IsIgnored=false, got %+v", wantVisible, e)
		}
	}
	for _, wantAbsent := range []string{".git", ".DS_Store", "debug.log", ".env.local"} {
		if _, ok := rmFalse[wantAbsent]; ok {
			t.Fatalf("did not expect %q with showIgnored=false", wantAbsent)
		}
	}

	// 2. Root with showIgnored=true
	rootShown, err := fsSvc.ListDir(tmpDir, true)
	if err != nil {
		t.Fatalf("ListDir(root, true) failed: %v", err)
	}
	rmTrue := byName(rootShown)
	// Excluded system files remain hidden even with showIgnored=true
	for _, wantAlwaysExcluded := range []string{".git", ".DS_Store"} {
		if _, ok := rmTrue[wantAlwaysExcluded]; ok {
			t.Fatalf("did not expect excluded file %q even with showIgnored=true", wantAlwaysExcluded)
		}
	}
	// Non-ignored dotfiles remain un-dimmed (IsIgnored == false)
	for _, wantNormal := range []string{".gitignore", ".github", ".env", "game"} {
		e, ok := rmTrue[wantNormal]
		if !ok {
			t.Fatalf("expected %q with showIgnored=true", wantNormal)
		}
		if e.IsIgnored {
			t.Fatalf("expected %q to have IsIgnored=false, got %+v", wantNormal, e)
		}
	}
	// Git-ignored files appear with IsIgnored == true
	for _, wantIgnored := range []string{"debug.log", ".env.local"} {
		e, ok := rmTrue[wantIgnored]
		if !ok {
			t.Fatalf("expected git-ignored %q to appear with showIgnored=true", wantIgnored)
		}
		if !e.IsIgnored {
			t.Fatalf("expected %q to have IsIgnored=true, got %+v", wantIgnored, e)
		}
	}

	// 3. Subdirectory `game` tests trailing-slash rule `game/_captures/`
	gameDir := filepath.Join(tmpDir, "game")
	gameFalse, err := fsSvc.ListDir(gameDir, false)
	if err != nil {
		t.Fatalf("ListDir(game, false) failed: %v", err)
	}
	gmFalse := byName(gameFalse)
	if _, ok := gmFalse["main.go"]; !ok {
		t.Fatalf("expected game/main.go visible, got %+v", gameFalse)
	}
	if _, ok := gmFalse["_captures"]; ok {
		t.Fatalf("expected game/_captures hidden with showIgnored=false, got %+v", gameFalse)
	}

	gameTrue, err := fsSvc.ListDir(gameDir, true)
	if err != nil {
		t.Fatalf("ListDir(game, true) failed: %v", err)
	}
	gmTrue := byName(gameTrue)
	capEntry, ok := gmTrue["_captures"]
	if !ok {
		t.Fatalf("expected game/_captures shown with showIgnored=true, got %+v", gameTrue)
	}
	if !capEntry.IsDir || !capEntry.IsIgnored {
		t.Fatalf("expected game/_captures to be IsDir=true, IsIgnored=true, got %+v", capEntry)
	}

	// 4. Quick Open SearchFiles respects .gitignore and ExcludedFiles
	searchFalse, err := fsSvc.SearchFiles([]string{tmpDir}, "", false, 60)
	if err != nil {
		t.Fatalf("SearchFiles(false) failed: %v", err)
	}
	sfMap := make(map[string]bool)
	for _, item := range searchFalse {
		sfMap[item.RelPath] = true
	}
	for _, want := range []string{".gitignore", ".env", "game/main.go"} {
		if !sfMap[want] {
			t.Fatalf("expected SearchFiles(false) to include %q, got %v", want, sfMap)
		}
	}
	for _, forbid := range []string{".DS_Store", "debug.log", ".env.local", "game/_captures/shot.png"} {
		if sfMap[forbid] {
			t.Fatalf("expected SearchFiles(false) to exclude %q, got %v", forbid, sfMap)
		}
	}

	searchTrue, err := fsSvc.SearchFiles([]string{tmpDir}, "", true, 60)
	if err != nil {
		t.Fatalf("SearchFiles(true) failed: %v", err)
	}
	stMap := make(map[string]bool)
	for _, item := range searchTrue {
		stMap[item.RelPath] = true
	}
	for _, want := range []string{"debug.log", ".env.local", "game/_captures/shot.png"} {
		if !stMap[want] {
			t.Fatalf("expected SearchFiles(true) to include git-ignored %q, got %v", want, stMap)
		}
	}
	if stMap[".DS_Store"] {
		t.Fatalf("expected SearchFiles(true) to still exclude .DS_Store, got %v", stMap)
	}

	// 5. Removing .DS_Store from ExcludedFiles makes .DS_Store appear
	settingsSvc.mu.Lock()
	settingsSvc.settings.ExcludedFiles = []string{".git", "Thumbs.db", "desktop.ini"}
	settingsSvc.mu.Unlock()

	rootAfterExcludeChange, err := fsSvc.ListDir(tmpDir, false)
	if err != nil {
		t.Fatalf("ListDir after removing .DS_Store failed: %v", err)
	}
	rmAfter := byName(rootAfterExcludeChange)
	dsEntry, ok := rmAfter[".DS_Store"]
	if !ok {
		t.Fatalf("expected .DS_Store to appear after removing it from ExcludedFiles, got %+v", rootAfterExcludeChange)
	}
	if dsEntry.IsIgnored {
		t.Fatalf("expected .DS_Store to have IsIgnored=false, got %+v", dsEntry)
	}
	if _, ok := rmAfter[".git"]; ok {
		t.Fatal("expected .git to remain excluded")
	}
}

func TestHideDotfilesSettingIndependentOfGitIgnore(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git binary not available in PATH")
	}

	// Verify default and JSON unmarshaling behavior for hideDotfiles.
	def := defaultAppSettings()
	if def.HideDotfiles {
		t.Fatal("expected default HideDotfiles to be false")
	}
	legacyLoaded, err := unmarshalSettingsJSON([]byte(`{"theme":"dark"}`))
	if err != nil {
		t.Fatalf("unmarshalSettingsJSON(legacy) failed: %v", err)
	}
	if legacyLoaded.HideDotfiles {
		t.Fatal("expected legacy settings.json missing hideDotfiles to default to false")
	}
	trueLoaded, err := unmarshalSettingsJSON([]byte(`{"hideDotfiles":true}`))
	if err != nil {
		t.Fatalf("unmarshalSettingsJSON(true) failed: %v", err)
	}
	if !trueLoaded.HideDotfiles {
		t.Fatal("expected explicit hideDotfiles:true to be preserved")
	}

	tmpDir := t.TempDir()
	cmd := exec.Command("git", "-C", tmpDir, "init", "-q")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git init failed: %v (%s)", err, string(out))
	}

	mustWrite := func(rel, content string) {
		full := filepath.Join(tmpDir, rel)
		if err := os.MkdirAll(filepath.Dir(full), 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(content), 0644); err != nil {
			t.Fatal(err)
		}
	}

	mustWrite(".gitignore", "game/_captures/\n*.log\n.env.local\n")
	mustWrite(filepath.Join(".github", "workflows", "ci.yml"), "name: ci\n")
	mustWrite(".env", "FOO=1\n")
	mustWrite(".env.local", "SECRET=1\n")
	mustWrite(filepath.Join("game", "_captures", "shot.png"), "png")
	mustWrite(filepath.Join("game", "main.go"), "package main\n")
	mustWrite("debug.log", "trace\n")

	settingsSvc := NewSettingsService()
	fsSvc := NewFileService(NewRootRegistry(), nil, nil, nil, settingsSvc)

	byName := func(entries []FileEntry) map[string]FileEntry {
		m := make(map[string]FileEntry, len(entries))
		for _, e := range entries {
			m[e.Name] = e
		}
		return m
	}

	relSet := func(items []QuickOpenItem) map[string]bool {
		m := make(map[string]bool, len(items))
		for _, item := range items {
			m[item.RelPath] = true
		}
		return m
	}

	// 1. HideDotfiles: false (default) -> .env, .github, .gitignore are visible & NOT dimmed;
	// git-ignored entries follow showIgnored.
	rootHideFalseShowFalse, err := fsSvc.ListDir(tmpDir, false)
	if err != nil {
		t.Fatalf("ListDir(hideDotfiles=false, showIgnored=false) failed: %v", err)
	}
	m0 := byName(rootHideFalseShowFalse)
	for _, dot := range []string{".env", ".github", ".gitignore"} {
		e, ok := m0[dot]
		if !ok {
			t.Fatalf("expected %q visible with HideDotfiles=false, got %+v", dot, rootHideFalseShowFalse)
		}
		if e.IsIgnored {
			t.Fatalf("expected %q NOT dimmed (IsIgnored=false) with HideDotfiles=false, got %+v", dot, e)
		}
	}
	for _, ign := range []string{"debug.log", ".env.local"} {
		if _, ok := m0[ign]; ok {
			t.Fatalf("expected git-ignored %q hidden when showIgnored=false", ign)
		}
	}

	rootHideFalseShowTrue, err := fsSvc.ListDir(tmpDir, true)
	if err != nil {
		t.Fatalf("ListDir(hideDotfiles=false, showIgnored=true) failed: %v", err)
	}
	m1 := byName(rootHideFalseShowTrue)
	for _, dot := range []string{".env", ".github", ".gitignore"} {
		e, ok := m1[dot]
		if !ok || e.IsIgnored {
			t.Fatalf("expected %q visible & un-dimmed with HideDotfiles=false, showIgnored=true, got ok=%v entry=%+v", dot, ok, e)
		}
	}
	for _, ign := range []string{"debug.log", ".env.local"} {
		e, ok := m1[ign]
		if !ok || !e.IsIgnored {
			t.Fatalf("expected git-ignored %q visible & dimmed with showIgnored=true, got ok=%v entry=%+v", ign, ok, e)
		}
	}

	// 2. Enable HideDotfiles: true (in memory, no real user config writes)
	settingsSvc.mu.Lock()
	settingsSvc.settings.HideDotfiles = true
	settingsSvc.mu.Unlock()

	// 2a. ListDir(tmpDir, false) hides dotfiles AND hides non-dot git-ignored files
	rootHideTrueShowFalse, err := fsSvc.ListDir(tmpDir, false)
	if err != nil {
		t.Fatalf("ListDir(hideDotfiles=true, showIgnored=false) failed: %v", err)
	}
	m2 := byName(rootHideTrueShowFalse)
	for _, absent := range []string{".env", ".github", ".gitignore", ".env.local", ".git", "debug.log"} {
		if _, ok := m2[absent]; ok {
			t.Fatalf("expected %q hidden when HideDotfiles=true, showIgnored=false; got %+v", absent, rootHideTrueShowFalse)
		}
	}
	if _, ok := m2["game"]; !ok {
		t.Fatalf("expected non-dot directory 'game' to remain visible, got %+v", rootHideTrueShowFalse)
	}

	// 2b. ListDir(tmpDir, true) STILL hides all dotfiles regardless of showIgnored,
	// while non-dot git-ignored files (`debug.log`, `game/_captures`) appear dimmed!
	rootHideTrueShowTrue, err := fsSvc.ListDir(tmpDir, true)
	if err != nil {
		t.Fatalf("ListDir(hideDotfiles=true, showIgnored=true) failed: %v", err)
	}
	m3 := byName(rootHideTrueShowTrue)
	for _, dot := range []string{".env", ".github", ".gitignore", ".env.local", ".git"} {
		if _, ok := m3[dot]; ok {
			t.Fatalf("expected dotfile %q hidden even when showIgnored=true with HideDotfiles=true; got %+v", dot, rootHideTrueShowTrue)
		}
	}
	debugEntry, ok := m3["debug.log"]
	if !ok || !debugEntry.IsIgnored {
		t.Fatalf("expected non-dot git-ignored debug.log to appear dimmed with showIgnored=true when HideDotfiles=true; got ok=%v entry=%+v", ok, debugEntry)
	}

	// Check subdirectory `game` with HideDotfiles=true
	gameDir := filepath.Join(tmpDir, "game")
	gameHideTrueShowFalse, err := fsSvc.ListDir(gameDir, false)
	if err != nil {
		t.Fatalf("ListDir(game, false) failed: %v", err)
	}
	gm0 := byName(gameHideTrueShowFalse)
	if _, ok := gm0["main.go"]; !ok {
		t.Fatalf("expected game/main.go visible, got %+v", gameHideTrueShowFalse)
	}
	if _, ok := gm0["_captures"]; ok {
		t.Fatalf("expected game/_captures hidden when showIgnored=false, got %+v", gameHideTrueShowFalse)
	}

	gameHideTrueShowTrue, err := fsSvc.ListDir(gameDir, true)
	if err != nil {
		t.Fatalf("ListDir(game, true) failed: %v", err)
	}
	gm1 := byName(gameHideTrueShowTrue)
	capEntry, ok := gm1["_captures"]
	if !ok || !capEntry.IsDir || !capEntry.IsIgnored {
		t.Fatalf("expected game/_captures visible & IsIgnored=true when showIgnored=true & HideDotfiles=true, got ok=%v entry=%+v", ok, capEntry)
	}

	// 2c. Quick Open SearchFiles omits all dotfiles & dot-directories in BOTH showIgnored=false (git ls-files)
	// and showIgnored=true (WalkDir), while non-dot git-ignored files follow showIgnored normally.
	searchFalse, err := fsSvc.SearchFiles([]string{tmpDir}, "", false, 60)
	if err != nil {
		t.Fatalf("SearchFiles(hideDotfiles=true, showIgnored=false) failed: %v", err)
	}
	sf := relSet(searchFalse)
	if !sf["game/main.go"] {
		t.Fatalf("expected game/main.go in SearchFiles(false), got %v", sf)
	}
	for _, forbid := range []string{".env", ".env.local", ".gitignore", ".github/workflows/ci.yml", "debug.log", "game/_captures/shot.png"} {
		if sf[forbid] {
			t.Fatalf("expected %q omitted from SearchFiles(hideDotfiles=true, showIgnored=false), got %v", forbid, sf)
		}
	}

	searchTrue, err := fsSvc.SearchFiles([]string{tmpDir}, "", true, 60)
	if err != nil {
		t.Fatalf("SearchFiles(hideDotfiles=true, showIgnored=true) failed: %v", err)
	}
	st := relSet(searchTrue)
	for _, want := range []string{"game/main.go", "debug.log", "game/_captures/shot.png"} {
		if !st[want] {
			t.Fatalf("expected %q in SearchFiles(hideDotfiles=true, showIgnored=true), got %v", want, st)
		}
	}
	for _, forbid := range []string{".env", ".env.local", ".gitignore", ".github/workflows/ci.yml"} {
		if st[forbid] {
			t.Fatalf("expected dotfile %q omitted from SearchFiles(hideDotfiles=true, showIgnored=true), got %v", forbid, st)
		}
	}

	// 2d. Remote directory listing (`parseRemoteListDir`) filters dot-prefixed entries when hideDotfiles=true
	remoteRaw := []byte(`{
		"path": "/home/user/project",
		"home": "/home/user",
		"status": "ok",
		"truncated": false,
		"entries": [
			{"name": "README.md", "file": true, "symlink": false},
			{"name": ".git", "file": false, "symlink": false},
			{"name": ".github", "file": false, "symlink": false},
			{"name": ".gitignore", "file": true, "symlink": false},
			{"name": ".env", "file": true, "symlink": false},
			{"name": "src", "file": false, "symlink": false}
		]
	}`)
	remoteShown, err := parseRemoteListDir(remoteRaw, "/home/user/project", false, defaultExcludedFiles(), false)
	if err != nil {
		t.Fatalf("parseRemoteListDir(hideDotfiles=false) failed: %v", err)
	}
	rShownMap := byName(remoteShown)
	for _, dot := range []string{".github", ".gitignore", ".env"} {
		if e, ok := rShownMap[dot]; !ok || e.IsIgnored {
			t.Fatalf("expected remote %q visible & un-dimmed when hideDotfiles=false, got ok=%v entry=%+v", dot, ok, e)
		}
	}

	remoteHidden, err := parseRemoteListDir(remoteRaw, "/home/user/project", true, defaultExcludedFiles(), true)
	if err != nil {
		t.Fatalf("parseRemoteListDir(hideDotfiles=true) failed: %v", err)
	}
	if len(remoteHidden) != 2 || remoteHidden[0].Name != "src" || remoteHidden[1].Name != "README.md" {
		t.Fatalf("expected only [src, README.md] when hideDotfiles=true, got %+v", remoteHidden)
	}
}

func TestAgentSkillInstallStatusRemove(t *testing.T) {
	tmpHome := t.TempDir()
	svc := newAgentIntegrationServiceWithHome(tmpHome)

	// 1. Initially neither skill nor hook is installed.
	initial := svc.GetStatus()
	if initial.AgentsSkillInstalled || initial.ClaudeSkillInstalled || initial.ClaudeHookInstalled {
		t.Fatalf("expected nothing installed initially, got %+v", initial)
	}
	wantAgentsPath := filepath.Join(tmpHome, ".agents", "skills", "loupe", "SKILL.md")
	wantClaudePath := filepath.Join(tmpHome, ".claude", "skills", "loupe", "SKILL.md")
	if initial.AgentsSkillPath != wantAgentsPath || initial.ClaudeSkillPath != wantClaudePath {
		t.Fatalf("unexpected skill paths: %+v", initial)
	}

	// 2. Install "agents" only.
	st, err := svc.InstallSkill("agents")
	if err != nil {
		t.Fatalf("InstallSkill(agents) failed: %v", err)
	}
	if !st.AgentsSkillInstalled || st.ClaudeSkillInstalled {
		t.Fatalf("expected only agents installed, got %+v", st)
	}
	gotAgentsBytes, err := os.ReadFile(wantAgentsPath)
	if err != nil {
		t.Fatalf("failed reading installed agents skill: %v", err)
	}
	if string(gotAgentsBytes) != skillMarkdownContent() {
		t.Fatalf("installed agents SKILL.md mismatch:\ngot:\n%s\nwant:\n%s", string(gotAgentsBytes), skillMarkdownContent())
	}

	// 3. Install "claude" only.
	st, err = svc.InstallSkill("claude")
	if err != nil {
		t.Fatalf("InstallSkill(claude) failed: %v", err)
	}
	if !st.AgentsSkillInstalled || !st.ClaudeSkillInstalled {
		t.Fatalf("expected both skills installed, got %+v", st)
	}
	gotClaudeBytes, err := os.ReadFile(wantClaudePath)
	if err != nil {
		t.Fatalf("failed reading installed claude skill: %v", err)
	}
	if string(gotClaudeBytes) != skillMarkdownContent() {
		t.Fatalf("installed claude SKILL.md mismatch")
	}

	// 4. Remove "agents" leaves "claude" intact.
	st, err = svc.RemoveSkill("agents")
	if err != nil {
		t.Fatalf("RemoveSkill(agents) failed: %v", err)
	}
	if st.AgentsSkillInstalled || !st.ClaudeSkillInstalled {
		t.Fatalf("expected only claude remaining after removing agents, got %+v", st)
	}

	// 5. Install "all" then remove "all".
	st, err = svc.InstallSkill("all")
	if err != nil {
		t.Fatalf("InstallSkill(all) failed: %v", err)
	}
	if !st.AgentsSkillInstalled || !st.ClaudeSkillInstalled {
		t.Fatalf("expected both installed after InstallSkill(all), got %+v", st)
	}
	st, err = svc.RemoveSkill("all")
	if err != nil {
		t.Fatalf("RemoveSkill(all) failed: %v", err)
	}
	if st.AgentsSkillInstalled || st.ClaudeSkillInstalled {
		t.Fatalf("expected neither installed after RemoveSkill(all), got %+v", st)
	}

	// 6. Invalid target returns an error.
	if _, err := svc.InstallSkill("invalid-target"); err == nil {
		t.Fatal("expected error for unsupported target")
	}

	// 7. CLI helper (`setup`, `print`, `remove`) strictly in temp home.
	cliHome := t.TempDir()
	if err := os.MkdirAll(filepath.Join(cliHome, ".claude"), 0755); err != nil {
		t.Fatal(err)
	}
	var outBuf, errBuf bytes.Buffer
	if code := runSkillCLICommand([]string{"setup"}, cliHome, &outBuf, &errBuf); code != 0 {
		t.Fatalf("runSkillCLICommand(setup) exited %d: stderr=%s", code, errBuf.String())
	}
	cliStatus := getAgentIntegrationStatusInHome(cliHome)
	if !cliStatus.AgentsSkillInstalled || !cliStatus.ClaudeSkillInstalled {
		t.Fatalf("expected CLI setup to install both skills when ~/.claude exists, got %+v", cliStatus)
	}

	outBuf.Reset()
	if code := runSkillCLICommand([]string{"print"}, cliHome, &outBuf, &errBuf); code != 0 {
		t.Fatalf("runSkillCLICommand(print) exited %d", code)
	}
	if outBuf.String() != skillMarkdownContent() {
		t.Fatalf("CLI print output did not match embedded SKILL.md")
	}

	outBuf.Reset()
	if code := runSkillCLICommand([]string{"remove"}, cliHome, &outBuf, &errBuf); code != 0 {
		t.Fatalf("runSkillCLICommand(remove) exited %d", code)
	}
	cliStatusAfter := getAgentIntegrationStatusInHome(cliHome)
	if cliStatusAfter.AgentsSkillInstalled || cliStatusAfter.ClaudeSkillInstalled {
		t.Fatalf("expected CLI remove to remove both skills, got %+v", cliStatusAfter)
	}
}

func TestClaudeSessionHookInstallPreservesExistingSettings(t *testing.T) {
	tmpHome := t.TempDir()
	svc := newAgentIntegrationServiceWithHome(tmpHome)
	settingsPath := filepath.Join(tmpHome, ".claude", "settings.json")

	if err := os.MkdirAll(filepath.Dir(settingsPath), 0755); err != nil {
		t.Fatal(err)
	}

	seed := `{
  "model": "claude-sonnet-4-6",
  "permissions": {
    "allow": ["Bash(git status)"]
  },
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          { "type": "command", "command": "echo pre-tool-check" }
        ]
      }
    ],
    "SessionStart": [
      {
        "matcher": "startup",
        "hooks": [
          { "type": "command", "command": "echo existing-session-hook" }
        ]
      }
    ]
  }
}`
	if err := os.WriteFile(settingsPath, []byte(seed), 0644); err != nil {
		t.Fatal(err)
	}

	// 1. Before install: ClaudeHookInstalled must be false.
	if st := svc.GetStatus(); st.ClaudeHookInstalled {
		t.Fatalf("expected ClaudeHookInstalled=false before install, got %+v", st)
	}

	// 2. First install adds Loupe's SessionStart hook & managed script without clobbering existing settings/hooks.
	st, err := svc.InstallClaudeSessionHook()
	if err != nil {
		t.Fatalf("InstallClaudeSessionHook failed: %v", err)
	}
	if !st.ClaudeHookInstalled || st.ClaudeHookOutdated {
		t.Fatalf("expected ClaudeHookInstalled=true, Outdated=false after install, got %+v", st)
	}

	scriptPath := claudeHookScriptPath(tmpHome)
	if !fileExists(scriptPath) {
		t.Fatalf("expected managed hook script to be created at %s", scriptPath)
	}
	scriptBytes, err := os.ReadFile(scriptPath)
	if err != nil {
		t.Fatalf("failed reading managed hook script: %v", err)
	}
	if string(scriptBytes) != loupeSessionHookScriptContent() {
		t.Fatalf("managed hook script content mismatch:\ngot:\n%s\nwant:\n%s", string(scriptBytes), loupeSessionHookScriptContent())
	}
	if runtime.GOOS != "windows" {
		info, err := os.Stat(scriptPath)
		if err != nil {
			t.Fatalf("stat managed hook script failed: %v", err)
		}
		if info.Mode().Perm()&0111 == 0 {
			t.Fatalf("expected Unix hook script to be executable, got mode %o", info.Mode().Perm())
		}
	}

	// 3. Second install must be idempotent (no duplicate Loupe entries).
	st2, err := svc.InstallClaudeSessionHook()
	if err != nil {
		t.Fatalf("second InstallClaudeSessionHook failed: %v", err)
	}
	if !st2.ClaudeHookInstalled || st2.ClaudeHookOutdated {
		t.Fatalf("expected ClaudeHookInstalled=true, Outdated=false after second install, got %+v", st2)
	}

	rawAfterInstall, err := os.ReadFile(settingsPath)
	if err != nil {
		t.Fatal(err)
	}
	var parsedAfterInstall map[string]any
	if err := json.Unmarshal(rawAfterInstall, &parsedAfterInstall); err != nil {
		t.Fatalf("settings.json invalid JSON after install: %v", err)
	}
	if parsedAfterInstall["model"] != "claude-sonnet-4-6" {
		t.Fatalf("top-level model key was altered: %v", parsedAfterInstall["model"])
	}
	if _, ok := parsedAfterInstall["permissions"].(map[string]any); !ok {
		t.Fatalf("top-level permissions key missing: %v", parsedAfterInstall["permissions"])
	}
	hooksMap := parsedAfterInstall["hooks"].(map[string]any)
	preTool := hooksMap["PreToolUse"].([]any)
	if len(preTool) != 1 {
		t.Fatalf("expected 1 PreToolUse entry preserved, got %d", len(preTool))
	}
	sessionStart := hooksMap["SessionStart"].([]any)
	if len(sessionStart) != 2 {
		t.Fatalf("expected exactly 2 SessionStart entries (existing + 1 Loupe), got %d: %s", len(sessionStart), string(rawAfterInstall))
	}
	wantCmd := loupeSessionHookCommandForHome(tmpHome)
	loupeEntry := sessionStart[1].(map[string]any)["hooks"].([]any)[0].(map[string]any)
	if loupeEntry["command"] != wantCmd {
		t.Fatalf("unexpected SessionStart hook command:\n got: %q\nwant: %q", loupeEntry["command"], wantCmd)
	}

	// 4. Remove Loupe hook: ONLY Loupe's entry and managed script are removed; settings.json, custom keys, PreToolUse & existing SessionStart remain intact.
	stRemoved, err := svc.RemoveClaudeSessionHook()
	if err != nil {
		t.Fatalf("RemoveClaudeSessionHook failed: %v", err)
	}
	if stRemoved.ClaudeHookInstalled || stRemoved.ClaudeHookOutdated {
		t.Fatalf("expected ClaudeHookInstalled=false, Outdated=false after remove, got %+v", stRemoved)
	}
	if fileExists(scriptPath) {
		t.Fatalf("expected managed hook script %s to be deleted on remove", scriptPath)
	}

	rawAfterRemove, err := os.ReadFile(settingsPath)
	if err != nil {
		t.Fatalf("settings.json should never be deleted on remove: %v", err)
	}
	var parsedAfterRemove map[string]any
	if err := json.Unmarshal(rawAfterRemove, &parsedAfterRemove); err != nil {
		t.Fatalf("settings.json invalid JSON after remove: %v", err)
	}
	if parsedAfterRemove["model"] != "claude-sonnet-4-6" {
		t.Fatalf("model key lost after remove: %v", parsedAfterRemove["model"])
	}
	hooksAfterRemove := parsedAfterRemove["hooks"].(map[string]any)
	if len(hooksAfterRemove["PreToolUse"].([]any)) != 1 {
		t.Fatalf("PreToolUse hook lost after remove")
	}
	ssAfterRemove := hooksAfterRemove["SessionStart"].([]any)
	if len(ssAfterRemove) != 1 {
		t.Fatalf("expected existing SessionStart entry preserved, got %d: %s", len(ssAfterRemove), string(rawAfterRemove))
	}
	if strings.Contains(string(rawAfterRemove), loupeSessionHookMarker) || strings.Contains(string(rawAfterRemove), loupeSessionHookScriptMarker) {
		t.Fatalf("expected Loupe hook markers to be removed, still found in:\n%s", string(rawAfterRemove))
	}
	if !strings.Contains(string(rawAfterRemove), "echo existing-session-hook") {
		t.Fatalf("expected existing SessionStart hook command preserved, got:\n%s", string(rawAfterRemove))
	}

	// 5. Fresh install when ~/.claude/settings.json does not exist creates it + script cleanly, and remove keeps settings.json while deleting script.
	freshHome := t.TempDir()
	freshSvc := newAgentIntegrationServiceWithHome(freshHome)
	if _, err := freshSvc.InstallClaudeSessionHook(); err != nil {
		t.Fatalf("fresh InstallClaudeSessionHook failed: %v", err)
	}
	if !freshSvc.GetStatus().ClaudeHookInstalled {
		t.Fatal("expected hook installed in fresh home")
	}
	if !fileExists(claudeHookScriptPath(freshHome)) {
		t.Fatal("expected managed hook script in fresh home")
	}
	if _, err := freshSvc.RemoveClaudeSessionHook(); err != nil {
		t.Fatalf("fresh RemoveClaudeSessionHook failed: %v", err)
	}
	if freshSvc.GetStatus().ClaudeHookInstalled {
		t.Fatal("expected hook uninstalled in fresh home")
	}
	if !fileExists(claudeSettingsPath(freshHome)) {
		t.Fatal("expected settings.json not to be deleted after removing hook")
	}
	if fileExists(claudeHookScriptPath(freshHome)) {
		t.Fatal("expected managed hook script to be deleted after removing hook")
	}
}

func TestAgentSnippetsNonEmpty(t *testing.T) {
	tmpHome := t.TempDir()
	svc := newAgentIntegrationServiceWithHome(tmpHome)
	snips := svc.GetSnippets()

	if strings.TrimSpace(snips.SkillMarkdown) == "" || !strings.Contains(snips.SkillMarkdown, "loupe://open") {
		t.Fatalf("unexpected SkillMarkdown snippet: %q", snips.SkillMarkdown)
	}
	if strings.TrimSpace(snips.SessionContextPrompt) == "" || !strings.Contains(snips.SessionContextPrompt, "loupe://open") {
		t.Fatalf("unexpected SessionContextPrompt snippet: %q", snips.SessionContextPrompt)
	}
	if strings.TrimSpace(snips.RexOpenExample) == "" || !strings.Contains(snips.RexOpenExample, "loupe://open") {
		t.Fatalf("unexpected RexOpenExample snippet: %q", snips.RexOpenExample)
	}
	if strings.Contains(snips.RexOpenExample, `rex open "loupe://`) {
		t.Fatalf("RexOpenExample must not use rex open for loupe:// URLs: %q", snips.RexOpenExample)
	}
	if got := loupeOpenExampleForOS("windows"); !strings.Contains(got, "Start-Process") || !strings.Contains(got, "loupe://open") {
		t.Fatalf("unexpected windows open example: %q", got)
	}
	if got := loupeOpenExampleForOS("darwin"); !strings.HasPrefix(got, `open "loupe://open`) {
		t.Fatalf("unexpected darwin open example: %q", got)
	}
	if got := loupeOpenExampleForOS("linux"); !strings.HasPrefix(got, `xdg-open "loupe://open`) {
		t.Fatalf("unexpected linux open example: %q", got)
	}
	if strings.TrimSpace(snips.ClaudeHookJson) == "" || !strings.Contains(snips.ClaudeHookJson, loupeSessionHookScriptMarker) {
		t.Fatalf("unexpected ClaudeHookJson snippet: %q", snips.ClaudeHookJson)
	}
	if runtime.GOOS == "windows" {
		if !strings.Contains(snips.ClaudeHookJson, "powershell") || !strings.Contains(snips.ClaudeHookJson, "loupe-session-start.ps1") {
			t.Fatalf("expected Windows PowerShell command in ClaudeHookJson:\n%s", snips.ClaudeHookJson)
		}
	} else {
		if !strings.Contains(snips.ClaudeHookJson, "sh ") || !strings.Contains(snips.ClaudeHookJson, "loupe-session-start.sh") {
			t.Fatalf("expected Unix sh command in ClaudeHookJson:\n%s", snips.ClaudeHookJson)
		}
	}

	var hookParsed map[string]any
	if err := json.Unmarshal([]byte(snips.ClaudeHookJson), &hookParsed); err != nil {
		t.Fatalf("ClaudeHookJson is not valid JSON: %v\n%s", err, snips.ClaudeHookJson)
	}
	if !hasLoupeSessionHook(hookParsed) {
		t.Fatalf("ClaudeHookJson did not satisfy hasLoupeSessionHook:\n%s", snips.ClaudeHookJson)
	}
}

func TestClaudeSessionHookScriptLifecycleAndExecution(t *testing.T) {
	// Use a temp home directory containing a space to verify path quoting works cleanly.
	tmpHome := filepath.Join(t.TempDir(), "user home")
	if err := os.MkdirAll(tmpHome, 0755); err != nil {
		t.Fatal(err)
	}
	svc := newAgentIntegrationServiceWithHome(tmpHome)
	settingsPath := claudeSettingsPath(tmpHome)
	scriptPath := claudeHookScriptPath(tmpHome)

	// 1. Existing legacy inline POSIX hook is detected as installed + outdated, and migrates cleanly in place.
	if err := os.MkdirAll(filepath.Dir(settingsPath), 0755); err != nil {
		t.Fatal(err)
	}
	legacySettings := map[string]any{
		"model": "claude-sonnet-4-6",
		"hooks": map[string]any{
			"SessionStart": []any{
				map[string]any{
					"matcher": "startup",
					"hooks": []any{
						map[string]any{"type": "command", "command": "echo keep-other-hook"},
					},
				},
				map[string]any{
					"hooks": []any{
						map[string]any{
							"type":    "command",
							"command": `if [ -n "$REX_BLOCK" ]; then printf 'Loupe for Rex (Rex block %s): loupe://open?block=%s&path=<rel-path>\n' "$REX_BLOCK" "$REX_BLOCK"; fi`,
						},
					},
				},
			},
		},
	}
	legacyBytes, err := marshalIndentedJSON(legacySettings)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(settingsPath, legacyBytes, 0644); err != nil {
		t.Fatal(err)
	}

	stLegacy := svc.GetStatus()
	if !stLegacy.ClaudeHookInstalled || !stLegacy.ClaudeHookOutdated {
		t.Fatalf("expected legacy inline hook to be detected as Installed=true, Outdated=true, got %+v", stLegacy)
	}

	stMigrated, err := svc.InstallClaudeSessionHook()
	if err != nil {
		t.Fatalf("InstallClaudeSessionHook(migrate) failed: %v", err)
	}
	if !stMigrated.ClaudeHookInstalled || stMigrated.ClaudeHookOutdated {
		t.Fatalf("expected migrated hook Installed=true, Outdated=false, got %+v", stMigrated)
	}
	if !fileExists(scriptPath) {
		t.Fatalf("expected managed script %s to exist after migration", scriptPath)
	}

	rawMigrated, err := os.ReadFile(settingsPath)
	if err != nil {
		t.Fatal(err)
	}
	var parsedMigrated map[string]any
	if err := json.Unmarshal(rawMigrated, &parsedMigrated); err != nil {
		t.Fatal(err)
	}
	ssEntries := parsedMigrated["hooks"].(map[string]any)["SessionStart"].([]any)
	if len(ssEntries) != 2 {
		t.Fatalf("expected 2 SessionStart entries after migration (zero duplicates), got %d:\n%s", len(ssEntries), string(rawMigrated))
	}
	migratedCmd := ssEntries[1].(map[string]any)["hooks"].([]any)[0].(map[string]any)["command"].(string)
	if migratedCmd != loupeSessionHookCommandForHome(tmpHome) {
		t.Fatalf("migrated command mismatch:\n got: %q\nwant: %q", migratedCmd, loupeSessionHookCommandForHome(tmpHome))
	}

	// 2. Modifying the managed script on disk marks ClaudeHookOutdated=true; reinstall restores it.
	if err := os.WriteFile(scriptPath, []byte("# modified stale hook script\n"), 0644); err != nil {
		t.Fatal(err)
	}
	stModified := svc.GetStatus()
	if !stModified.ClaudeHookInstalled || !stModified.ClaudeHookOutdated {
		t.Fatalf("expected modified script to trigger Installed=true, Outdated=true, got %+v", stModified)
	}
	stRestored, err := svc.InstallClaudeSessionHook()
	if err != nil {
		t.Fatalf("InstallClaudeSessionHook(restore modified) failed: %v", err)
	}
	if !stRestored.ClaudeHookInstalled || stRestored.ClaudeHookOutdated {
		t.Fatalf("expected restored script Installed=true, Outdated=false, got %+v", stRestored)
	}
	gotScript, err := os.ReadFile(scriptPath)
	if err != nil {
		t.Fatal(err)
	}
	if string(gotScript) != loupeSessionHookScriptContent() {
		t.Fatalf("expected script content restored cleanly, got:\n%s", string(gotScript))
	}

	// 3. Deleting the managed script while settings.json remains triggers ClaudeHookOutdated=true; reinstall recreates it.
	if err := os.Remove(scriptPath); err != nil {
		t.Fatal(err)
	}
	stMissingScript := svc.GetStatus()
	if !stMissingScript.ClaudeHookInstalled || !stMissingScript.ClaudeHookOutdated {
		t.Fatalf("expected missing script to trigger Installed=true, Outdated=true, got %+v", stMissingScript)
	}
	stRecreated, err := svc.InstallClaudeSessionHook()
	if err != nil {
		t.Fatalf("InstallClaudeSessionHook(recreate) failed: %v", err)
	}
	if !stRecreated.ClaudeHookInstalled || stRecreated.ClaudeHookOutdated {
		t.Fatalf("expected recreated script Installed=true, Outdated=false, got %+v", stRecreated)
	}

	// 4. Cross-OS command & script template sanity checks.
	if got := loupeSessionHookCommandForPath(`C:\Users\Alice\.claude\hooks\loupe-session-start.ps1`, "windows"); got != `powershell -NoProfile -ExecutionPolicy Bypass -File "C:\Users\Alice\.claude\hooks\loupe-session-start.ps1"` {
		t.Fatalf("unexpected Windows hook command: %q", got)
	}
	if got := loupeSessionHookCommandForPath("/Users/alice/.claude/hooks/loupe-session-start.sh", "darwin"); got != `sh "/Users/alice/.claude/hooks/loupe-session-start.sh"` {
		t.Fatalf("unexpected Unix hook command: %q", got)
	}
	if shScript := loupeSessionHookScriptContentForOS("darwin"); !strings.HasPrefix(shScript, "#!/bin/sh\n") ||
		!strings.Contains(shScript, `open "loupe://open?block=%s&path=<rel-path>"`) ||
		!strings.Contains(shScript, `xdg-open "loupe://open?block=%s&path=<rel-path>"`) ||
		strings.Contains(shScript, `rex open "loupe://`) {
		t.Fatalf("unexpected Unix hook script:\n%s", shScript)
	}
	if linuxScript := loupeSessionHookScriptContentForOS("linux"); !strings.Contains(linuxScript, `xdg-open "loupe://open?block=%s&path=<rel-path>"`) {
		t.Fatalf("unexpected Linux hook script:\n%s", linuxScript)
	}

	// Windows PowerShell 5.1 decodes BOM-less UTF-8 .ps1 files as Windows-1252,
	// so every Windows hook template MUST stay strictly 7-bit ASCII.
	for _, useWebRedirect := range []bool{false, true} {
		psScript := loupeSessionHookScriptContentForOSWithOptions("windows", useWebRedirect)
		for i := 0; i < len(psScript); i++ {
			if psScript[i] >= 0x80 {
				t.Fatalf("Windows hook script (useWebRedirect=%v) contains non-ASCII byte 0x%02x at offset %d:\n%s", useWebRedirect, psScript[i], i, psScript)
			}
		}
	}

	// 5. Execute the generated .ps1 scripts on Windows with powershell.exe and verify stdout.
	if runtime.GOOS == "windows" {
		runPSHookFile := func(pathToScript, rexBlockVal string) string {
			t.Helper()
			cmd := exec.Command("powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", pathToScript)
			env := make([]string, 0, len(os.Environ())+1)
			for _, kv := range os.Environ() {
				if strings.HasPrefix(strings.ToUpper(kv), "REX_BLOCK=") {
					continue
				}
				env = append(env, kv)
			}
			env = append(env, "REX_BLOCK="+rexBlockVal)
			cmd.Env = env
			out, err := cmd.CombinedOutput()
			if err != nil {
				t.Fatalf("powershell hook script failed (%s, REX_BLOCK=%q): %v\noutput:\n%s", pathToScript, rexBlockVal, err, string(out))
			}
			return string(out)
		}

		withBlock := runPSHookFile(scriptPath, "block:test-123")
		if !strings.Contains(withBlock, "loupe://open?block=block:test-123&path=") {
			t.Fatalf("expected stdout to contain loupe://open?block=block:test-123&path=, got:\n%s", withBlock)
		}
		if !strings.Contains(withBlock, `powershell -NoProfile -Command "Start-Process 'loupe://open?block=block:test-123&path=<rel-path>'"`) {
			t.Fatalf("expected stdout to contain Start-Process launch command, got:\n%s", withBlock)
		}
		if strings.Contains(withBlock, `rex open "loupe://`) {
			t.Fatalf("expected stdout NOT to mention rex open \"loupe://, got:\n%s", withBlock)
		}

		withoutBlock := runPSHookFile(scriptPath, "")
		if withoutBlock != "" {
			t.Fatalf("expected completely empty stdout when REX_BLOCK is empty, got: %q", withoutBlock)
		}

		// Also execute the default HTTPS-redirector variant (useWebRedirect=true).
		webRedirectScriptPath := filepath.Join(t.TempDir(), "loupe-session-start-web.ps1")
		if err := os.WriteFile(webRedirectScriptPath, []byte(loupeSessionHookScriptContentForOSWithOptions("windows", true)), 0o644); err != nil {
			t.Fatalf("write web-redirect ps1: %v", err)
		}
		withWebRedirect := runPSHookFile(webRedirectScriptPath, "block:test-123")
		if !strings.Contains(withWebRedirect, loupeWebRedirectBaseURL+"#block=block:test-123&path=") {
			t.Fatalf("expected web-redirect stdout to contain redirect URL, got:\n%s", withWebRedirect)
		}
		if !strings.Contains(withWebRedirect, `powershell -NoProfile -Command "Start-Process 'loupe://open?block=block:test-123&path=<rel-path>'"`) {
			t.Fatalf("expected web-redirect stdout to contain Start-Process launch command, got:\n%s", withWebRedirect)
		}
	}
}

func TestParseDemoFlags(t *testing.T) {
	noEnv := func(string) string { return "" }

	// 1. Space-separated flags: --demo --size 1600x920 --demo-preset settings --demo-theme tokyo-night
	f1 := ParseDemoFlags([]string{"--demo", "--size", "1600x920", "--demo-preset", "settings", "--demo-theme", "tokyo-night"}, noEnv)
	if !f1.Demo || f1.Width != 1600 || f1.Height != 920 || f1.DemoPreset != "settings" || f1.DemoTheme != "tokyo-night" {
		t.Fatalf("unexpected f1: %+v", f1)
	}

	// 2. Equals-form flags + clamping
	f2 := ParseDemoFlags([]string{"--demo", "--size=1600x1000", "--demo-preset=remote", "--demo-theme=catppuccin-mocha"}, noEnv)
	if !f2.Demo || f2.Width != 1600 || f2.Height != 1000 || f2.DemoPreset != "remote" || f2.DemoTheme != "catppuccin-mocha" {
		t.Fatalf("unexpected f2: %+v", f2)
	}

	fClampLow := ParseDemoFlags([]string{"--size", "320x200"}, noEnv)
	if fClampLow.Width != 800 || fClampLow.Height != 600 {
		t.Fatalf("expected low clamp 800x600, got %dx%d", fClampLow.Width, fClampLow.Height)
	}
	fClampHigh := ParseDemoFlags([]string{"--size=9999x9999"}, noEnv)
	if fClampHigh.Width != 3840 || fClampHigh.Height != 2160 {
		t.Fatalf("expected high clamp 3840x2160, got %dx%d", fClampHigh.Width, fClampHigh.Height)
	}

	// 3. Env var LOUPE_DEMO=1 enables demo with default "hero" preset
	fEnv := ParseDemoFlags(nil, func(k string) string {
		if k == "LOUPE_DEMO" {
			return "1"
		}
		return ""
	})
	if !fEnv.Demo || fEnv.DemoPreset != "hero" {
		t.Fatalf("expected Demo=true and default preset hero via LOUPE_DEMO=1, got %+v", fEnv)
	}

	// 4. ParseCLIArgs must skip --demo, --size, --demo-preset, --demo-theme AND their values cleanly
	tmpDir := t.TempDir()
	onlyFlags := ParseCLIArgs([]string{
		"--demo",
		"--size", "1600x920",
		"--demo-preset", "settings",
		"--demo-theme", "tokyo-night",
		"--size=1600x1000",
		"--demo-preset=html",
		"--demo-theme=light",
	}, tmpDir)
	if len(onlyFlags) != 0 {
		t.Fatalf("expected ParseCLIArgs to ignore all demo flags and values, got %+v", onlyFlags)
	}

	// Positional file argument alongside demo flags is still parsed cleanly
	withFile := ParseCLIArgs([]string{
		"--size", "1600x920",
		"--demo-preset", "hero",
		"--demo-theme", "dark",
		"README.md",
	}, tmpDir)
	if len(withFile) != 1 || filepath.Base(withFile[0].Path) != "README.md" {
		t.Fatalf("expected README.md parsed cleanly after demo flags, got %+v", withFile)
	}
}

func TestDemoBackendIsolationAndRemoteServing(t *testing.T) {
	demo, err := NewDemoBackend("hero", "")
	if err != nil {
		t.Fatalf("NewDemoBackend failed: %v", err)
	}
	baseDir := demo.baseDir
	defer demo.Cleanup()

	// Verify local & remote synthetic files exist on disk
	expectedFiles := []string{
		filepath.Join(demo.localRootDir, "ARCHITECTURE.md"),
		filepath.Join(demo.localRootDir, "benchmark-report.html"),
		filepath.Join(demo.localRootDir, "internal", "router.go"),
		filepath.Join(demo.localRootDir, "web", "middleware.ts"),
		filepath.Join(demo.localRootDir, "assets", "topology.svg"),
		filepath.Join(demo.localRootDir, ".gitignore"),
		filepath.Join(demo.localRootDir, ".github", "workflows", "ci.yml"),
		filepath.Join(demo.localRootDir, "dist", "bundle.min.js"),
		filepath.Join(demo.localRootDir, "debug.log"),
		filepath.Join(demo.remoteRootDir, "eval_metrics.py"),
		filepath.Join(demo.remoteRootDir, "training-report.md"),
		filepath.Join(demo.remoteRootDir, "loss-curve.svg"),
	}
	for _, p := range expectedFiles {
		if _, err := os.Stat(p); err != nil {
			t.Fatalf("expected demo file %s to exist: %v", p, err)
		}
	}

	reg := NewRootRegistry()
	settingsSvc := NewSettingsService()
	settingsSvc.setDemo(demo)
	rexSvc := NewRexService(reg, nil, settingsSvc)
	rexSvc.setDemo(demo)
	fileSvc := NewFileService(reg, nil, rexSvc, nil, settingsSvc)
	fileSvc.setDemo(demo)

	if err := settingsSvc.ServiceStartup(context.Background(), application.ServiceOptions{}); err != nil {
		t.Fatalf("settingsSvc.ServiceStartup failed: %v", err)
	}
	if err := rexSvc.ServiceStartup(context.Background(), application.ServiceOptions{}); err != nil {
		t.Fatalf("rexSvc.ServiceStartup failed: %v", err)
	}
	if err := fileSvc.ServiceStartup(context.Background(), application.ServiceOptions{}); err != nil {
		t.Fatalf("fileSvc.ServiceStartup failed: %v", err)
	}

	// Verify Settings isolation defaults
	stSettings := settingsSvc.GetSettings()
	if stSettings.Theme != "dark" || !stSettings.PinnedCollapsed || stSettings.SidebarWidth != 270 {
		t.Fatalf("unexpected demo settings: %+v", stSettings)
	}

	// Verify synthetic RexState
	state := rexSvc.GetState()
	if !state.Connected || state.Connecting || !state.RexFound {
		t.Fatalf("unexpected demo RexState connection flags: %+v", state)
	}
	if rexSvc.GetRexBinary() != "" {
		t.Fatalf("expected GetRexBinary() empty in demo mode, got %q", rexSvc.GetRexBinary())
	}
	if len(state.Hosts) != 1 || state.Hosts[0].Label != "build-box" || !state.Hosts[0].Enabled || !state.Hosts[0].Connected {
		t.Fatalf("unexpected demo hosts: %+v", state.Hosts)
	}
	if len(state.Sessions) != 2 {
		t.Fatalf("expected 2 synthetic sessions (local + remote), got %d", len(state.Sessions))
	}
	if state.Sessions[0].Label != "api-gateway" || len(state.Sessions[0].Roots) != 1 || len(state.Sessions[0].Roots[0].BlockIDs) != 2 {
		t.Fatalf("expected local api-gateway session with 2 deduplicated blocks, got %+v", state.Sessions[0])
	}
	if state.Sessions[1].Host != "build-box" || state.Sessions[1].Label != "gpu-train" {
		t.Fatalf("expected remote gpu-train session on build-box, got %+v", state.Sessions[1])
	}

	// Verify SendToBlock succeeds cleanly without touching rex CLI
	if err := rexSvc.SendToBlock("", demoLocalSessionID, demoLocalBlockMain, "@ARCHITECTURE.md "); err != nil {
		t.Fatalf("expected demo SendToBlock to succeed, got: %v", err)
	}

	// Verify GetDemoPreset returns hero tabs & expanded dirs
	preset := rexSvc.GetDemoPreset()
	if preset == nil || !preset.Active || preset.Preset != "hero" || len(preset.Tabs) != 4 || len(preset.ExpandedDirs) != 3 {
		t.Fatalf("unexpected hero demo preset: %+v", preset)
	}

	// Verify ListDirRemote on build-box /srv/gpu-train
	entries, err := fileSvc.ListDirRemote("build-box", demoRemoteSessionID, demoRemoteBlockMain, "/srv/gpu-train", false)
	if err != nil {
		t.Fatalf("ListDirRemote failed: %v", err)
	}
	if len(entries) != 3 {
		t.Fatalf("expected 3 remote entries, got %d: %+v", len(entries), entries)
	}
	if entries[0].Name != "eval_metrics.py" || entries[0].Path != "/srv/gpu-train/eval_metrics.py" {
		t.Fatalf("unexpected first remote entry: %+v", entries[0])
	}

	// Verify ReadFileRemote on build-box /srv/gpu-train/eval_metrics.py
	fc, err := fileSvc.ReadFileRemote("build-box", "/srv/gpu-train/eval_metrics.py")
	if err != nil {
		t.Fatalf("ReadFileRemote failed: %v", err)
	}
	if fc.Name != "eval_metrics.py" || !strings.Contains(fc.Content, "CheckpointResult") || fc.LocalURL != "/__remote__/build-box/srv/gpu-train/eval_metrics.py" {
		t.Fatalf("unexpected remote FileContent: %+v", fc)
	}

	// Verify LocalAssetMiddleware serves /__remote__/build-box/srv/gpu-train/loss-curve.svg with 200 OK
	mw := LocalAssetMiddleware(reg, rexSvc, nil)
	handler := mw(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusTeapot)
	}))

	svgReq := httptest.NewRequest(http.MethodGet, "/__remote__/build-box/srv/gpu-train/loss-curve.svg", nil)
	svgRec := httptest.NewRecorder()
	handler.ServeHTTP(svgRec, svgReq)
	if svgRec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK for remote demo SVG, got %d", svgRec.Code)
	}
	if ct := svgRec.Header().Get("Content-Type"); !strings.Contains(ct, "image/svg+xml") {
		t.Fatalf("expected image/svg+xml content type, got %q", ct)
	}
	if !strings.Contains(svgRec.Body.String(), "<svg") {
		t.Fatalf("expected SVG body, got %q", svgRec.Body.String())
	}

	// Verify sanitized local file URI hides temp dir
	localHTMLURL, ok := reg.ResolveLocalURL(filepath.Join(demo.localRootDir, "benchmark-report.html"))
	if !ok {
		t.Fatal("expected local benchmark-report.html URL to resolve")
	}
	prettyURI := fileSvc.ResolveLocalURLToFileURI(localHTMLURL)
	if strings.Contains(prettyURI, filepath.Base(baseDir)) || !strings.HasSuffix(prettyURI, "/api-gateway/benchmark-report.html") {
		t.Fatalf("expected sanitized demo file URI, got %q", prettyURI)
	}

	// Verify SetHiddenRemoteHosts hides build-box cleanly in memory and blocks middleware access
	hiddenState := rexSvc.SetHiddenRemoteHosts([]string{"build-box"})
	if len(hiddenState.Sessions) != 1 || hiddenState.Hosts[0].Enabled {
		t.Fatalf("expected build-box hidden in memory, got %+v", hiddenState)
	}
	blockedRec := httptest.NewRecorder()
	handler.ServeHTTP(blockedRec, httptest.NewRequest(http.MethodGet, "/__remote__/build-box/srv/gpu-train/loss-curve.svg", nil))
	if blockedRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 Forbidden for hidden demo host, got %d", blockedRec.Code)
	}

	// Verify ServiceShutdown cleans up temp dir
	if err := rexSvc.ServiceShutdown(); err != nil {
		t.Fatalf("rexSvc.ServiceShutdown failed: %v", err)
	}
	if _, err := os.Stat(baseDir); !os.IsNotExist(err) {
		t.Fatalf("expected demo temp dir %s to be removed on shutdown, err=%v", baseDir, err)
	}
}

func TestDemoRemotePresetContextMenu(t *testing.T) {
	remoteDemo, err := NewDemoBackend("remote", "")
	if err != nil {
		t.Fatalf("NewDemoBackend(remote) failed: %v", err)
	}
	defer remoteDemo.Cleanup()

	st := remoteDemo.PresetState()
	if st == nil || !st.Active || st.Preset != "remote" {
		t.Fatalf("unexpected remote preset state: %+v", st)
	}
	if st.OpenContextMenuHost != "build-box" ||
		st.OpenContextMenuPath != "/srv/gpu-train/eval_metrics.py" ||
		st.OpenContextMenuRootPath != "/srv/gpu-train" ||
		!st.OpenContextMenuSubmenu {
		t.Fatalf("expected remote preset to open Send to Rex context menu on eval_metrics.py, got: %+v", st)
	}

	for _, name := range []string{"hero", "markdown", "html", "settings"} {
		d, err := NewDemoBackend(name, "")
		if err != nil {
			t.Fatalf("NewDemoBackend(%s) failed: %v", name, err)
		}
		ps := d.PresetState()
		d.Cleanup()
		if ps.OpenContextMenuHost != "" || ps.OpenContextMenuPath != "" || ps.OpenContextMenuSubmenu {
			t.Fatalf("preset %q should not auto-open context menu, got: %+v", name, ps)
		}
	}
}

func TestAgentSkillAndHookOutdatedDetectionAndUpdate(t *testing.T) {
	tmpHome := t.TempDir()
	svc := newAgentIntegrationServiceWithHome(tmpHome)

	// 1. Fresh install of both skills and Claude hook -> Installed=true, Outdated=false.
	st, err := svc.InstallSkill("all")
	if err != nil {
		t.Fatalf("InstallSkill(all) failed: %v", err)
	}
	st, err = svc.InstallClaudeSessionHook()
	if err != nil {
		t.Fatalf("InstallClaudeSessionHook failed: %v", err)
	}
	if !st.AgentsSkillInstalled || st.AgentsSkillOutdated {
		t.Fatalf("expected agents skill installed & up to date, got %+v", st)
	}
	if !st.ClaudeSkillInstalled || st.ClaudeSkillOutdated {
		t.Fatalf("expected claude skill installed & up to date, got %+v", st)
	}
	if !st.ClaudeHookInstalled || st.ClaudeHookOutdated {
		t.Fatalf("expected claude hook installed & up to date, got %+v", st)
	}

	// 2. CRLF line endings on SKILL.md should NOT be flagged as outdated.
	crlfContent := strings.ReplaceAll(skillMarkdownContent(), "\n", "\r\n")
	if err := os.WriteFile(st.AgentsSkillPath, []byte(crlfContent), 0644); err != nil {
		t.Fatal(err)
	}
	if stCRLF := svc.GetStatus(); stCRLF.AgentsSkillOutdated {
		t.Fatalf("expected CRLF-only difference not to mark skill outdated, got %+v", stCRLF)
	}

	// 3. Simulate older skill files and older Claude SessionStart hook (retaining marker).
	if err := os.WriteFile(st.AgentsSkillPath, []byte("# Old Loupe Skill v0.0.1\n"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(st.ClaudeSkillPath, []byte("# Old Claude Skill v0.0.1\n"), 0644); err != nil {
		t.Fatal(err)
	}
	oldHookSettings := map[string]any{
		"model": "claude-sonnet-4-6",
		"hooks": map[string]any{
			"SessionStart": []any{
				map[string]any{
					"matcher": "startup",
					"hooks": []any{
						map[string]any{"type": "command", "command": "echo keep-existing"},
					},
				},
				map[string]any{
					"hooks": []any{
						map[string]any{
							"type":    "command",
							"command": `if [ -n "$REX_BLOCK" ]; then echo 'old loupe://open?block=$REX_BLOCK&path=foo'; fi`,
						},
					},
				},
			},
		},
	}
	oldBytes, err := marshalIndentedJSON(oldHookSettings)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(st.ClaudeSettingsPath, oldBytes, 0644); err != nil {
		t.Fatal(err)
	}

	stOutdated := svc.GetStatus()
	if !stOutdated.AgentsSkillInstalled || !stOutdated.AgentsSkillOutdated {
		t.Fatalf("expected agents skill installed & outdated, got %+v", stOutdated)
	}
	if !stOutdated.ClaudeSkillInstalled || !stOutdated.ClaudeSkillOutdated {
		t.Fatalf("expected claude skill installed & outdated, got %+v", stOutdated)
	}
	if !stOutdated.ClaudeHookInstalled || !stOutdated.ClaudeHookOutdated {
		t.Fatalf("expected claude hook installed & outdated, got %+v", stOutdated)
	}

	// 4. Verify `loupe skill status` CLI prints Update Available for all 3.
	var outBuf, errBuf bytes.Buffer
	if code := runSkillCLICommand([]string{"status"}, tmpHome, &outBuf, &errBuf); code != 0 {
		t.Fatalf("runSkillCLICommand(status) exited %d: %s", code, errBuf.String())
	}
	if got := strings.Count(outBuf.String(), "Update Available"); got != 3 {
		t.Fatalf("expected 3 'Update Available' lines in CLI status output, got %d:\n%s", got, outBuf.String())
	}

	// 5. Re-install/update in place -> Outdated becomes false and no duplicate hook is added.
	if _, err := svc.InstallSkill("all"); err != nil {
		t.Fatalf("update InstallSkill(all) failed: %v", err)
	}
	stUpdated, err := svc.InstallClaudeSessionHook()
	if err != nil {
		t.Fatalf("update InstallClaudeSessionHook failed: %v", err)
	}
	if stUpdated.AgentsSkillOutdated || stUpdated.ClaudeSkillOutdated || stUpdated.ClaudeHookOutdated {
		t.Fatalf("expected all targets up to date after update, got %+v", stUpdated)
	}

	rawSettings, err := os.ReadFile(st.ClaudeSettingsPath)
	if err != nil {
		t.Fatal(err)
	}
	var parsed map[string]any
	if err := json.Unmarshal(rawSettings, &parsed); err != nil {
		t.Fatal(err)
	}
	ssEntries := parsed["hooks"].(map[string]any)["SessionStart"].([]any)
	if len(ssEntries) != 2 {
		t.Fatalf("expected in-place hook update with 2 SessionStart entries (no duplicates), got %d:\n%s", len(ssEntries), string(rawSettings))
	}

	outBuf.Reset()
	if code := runSkillCLICommand([]string{"status"}, tmpHome, &outBuf, &errBuf); code != 0 {
		t.Fatalf("runSkillCLICommand(status) after update exited %d: %s", code, errBuf.String())
	}
	if strings.Contains(outBuf.String(), "Update Available") || strings.Count(outBuf.String(), ": Installed") != 3 {
		t.Fatalf("expected 3 ': Installed' lines after update, got:\n%s", outBuf.String())
	}
}

func TestCompareSemver(t *testing.T) {
	cases := []struct {
		a, b string
		want int
	}{
		{"v0.1.0", "0.1.0", 0},
		{"0.1.0", "0.2.0", -1},
		{"v0.2.0", "v0.1.9", 1},
		{"1.0.0-beta.1", "1.0.0", -1},
		{"0.1.0-rc.1", "0.1.0", -1},
		{"1.0.0", "1.0.0-beta.1", 1},
		{"1.0.0-alpha.1", "1.0.0-beta.1", -1},
		{"1.0.0-rc.2", "1.0.0-rc.10", -1},
		{"v1.2.3+build.42", "1.2.3", 0},
		{"dev", "0.1.0", -1},
		{"0.1.0", "dev", 1},
		{"dev", "dev", 0},
	}

	for _, tc := range cases {
		if got := compareSemver(tc.a, tc.b); got != tc.want {
			t.Errorf("compareSemver(%q, %q) = %d, want %d", tc.a, tc.b, got, tc.want)
		}
	}
}

func TestSelectReleaseAsset(t *testing.T) {
	assets := []githubReleaseAsset{
		{Name: "Loupe-for-Rex-0.2.0-windows-amd64-setup.exe", BrowserDownloadURL: "https://example.invalid/setup.exe", Size: 100},
		{Name: "Loupe-for-Rex-0.2.0-windows-amd64-portable.zip", BrowserDownloadURL: "https://example.invalid/win-amd64.zip", Size: 101},
		{Name: "Loupe-for-Rex-0.2.0-windows-arm64-portable.zip", BrowserDownloadURL: "https://example.invalid/win-arm64.zip", Size: 102},
		{Name: "Loupe-for-Rex-0.2.0-macos-universal.zip", BrowserDownloadURL: "https://example.invalid/macos.zip", Size: 103},
		{Name: "Loupe-for-Rex-0.2.0-macos-universal.dmg", BrowserDownloadURL: "https://example.invalid/macos.dmg", Size: 104},
		{Name: "Loupe-for-Rex-0.2.0-linux-amd64.deb", BrowserDownloadURL: "https://example.invalid/linux.deb", Size: 105},
		{Name: "Loupe-for-Rex-0.2.0-linux-amd64.AppImage", BrowserDownloadURL: "https://example.invalid/linux.AppImage", Size: 106},
		{Name: "Loupe-for-Rex-0.2.0-linux-amd64.tar.gz", BrowserDownloadURL: "https://example.invalid/linux.tar.gz", Size: 107},
		{Name: "SHA256SUMS.txt", BrowserDownloadURL: "https://example.invalid/SHA256SUMS.txt", Size: 50},
	}

	// 1. Windows installed copy (uninstall.exe next to loupe.exe) -> NSIS installer
	winInstalledDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(winInstalledDir, "uninstall.exe"), []byte("uninst"), 0644); err != nil {
		t.Fatal(err)
	}
	asset, sums, kind := selectReleaseAsset(assets, "windows", "amd64", filepath.Join(winInstalledDir, "loupe.exe"))
	if asset == nil || asset.Name != "Loupe-for-Rex-0.2.0-windows-amd64-setup.exe" || kind != "installer" || sums == "" {
		t.Fatalf("expected Windows NSIS installer, got asset=%+v kind=%q sums=%q", asset, kind, sums)
	}

	// 2. Windows Program Files path -> NSIS installer
	asset, _, kind = selectReleaseAsset(assets, "windows", "amd64", `C:\Program Files\Loupe\Loupe for Rex\loupe.exe`)
	if asset == nil || asset.Name != "Loupe-for-Rex-0.2.0-windows-amd64-setup.exe" || kind != "installer" {
		t.Fatalf("expected Windows Program Files installer, got asset=%+v kind=%q", asset, kind)
	}

	// 3. Windows portable amd64 -> portable zip
	portableDir := t.TempDir()
	asset, _, kind = selectReleaseAsset(assets, "windows", "amd64", filepath.Join(portableDir, "loupe.exe"))
	if asset == nil || asset.Name != "Loupe-for-Rex-0.2.0-windows-amd64-portable.zip" || kind != "portable" {
		t.Fatalf("expected Windows amd64 portable zip, got asset=%+v kind=%q", asset, kind)
	}

	// 4. Windows arm64 -> arm64 portable zip (even if uninstall.exe exists)
	asset, _, kind = selectReleaseAsset(assets, "windows", "arm64", filepath.Join(winInstalledDir, "loupe.exe"))
	if asset == nil || asset.Name != "Loupe-for-Rex-0.2.0-windows-arm64-portable.zip" || kind != "portable" {
		t.Fatalf("expected Windows arm64 portable zip, got asset=%+v kind=%q", asset, kind)
	}

	// 5. macOS writable .app bundle -> universal zip
	asset, _, kind = selectReleaseAssetWithEnv(
		assets,
		"darwin",
		"arm64",
		"/Applications/Loupe for Rex.app/Contents/MacOS/loupe",
		func(string) bool { return true },
		"",
	)
	if asset == nil || asset.Name != "Loupe-for-Rex-0.2.0-macos-universal.zip" || kind != "app-bundle" {
		t.Fatalf("expected macOS app-bundle zip, got asset=%+v kind=%q", asset, kind)
	}

	// 6. macOS read-only / non-bundle -> universal dmg manual
	asset, _, kind = selectReleaseAssetWithEnv(
		assets,
		"darwin",
		"arm64",
		"/Volumes/Loupe for Rex/Loupe for Rex.app/Contents/MacOS/loupe",
		isWritableMacAppBundle,
		"",
	)
	if asset == nil || asset.Name != "Loupe-for-Rex-0.2.0-macos-universal.dmg" || kind != "manual" {
		t.Fatalf("expected macOS dmg manual, got asset=%+v kind=%q", asset, kind)
	}

	// 7. Linux AppImage -> AppImage
	t.Setenv("APPIMAGE", "/home/user/Applications/Loupe.AppImage")
	asset, _, kind = selectReleaseAsset(assets, "linux", "amd64", "/tmp/.mount_loupe/usr/bin/loupe")
	if asset == nil || asset.Name != "Loupe-for-Rex-0.2.0-linux-amd64.AppImage" || kind != "appimage" {
		t.Fatalf("expected Linux AppImage, got asset=%+v kind=%q", asset, kind)
	}

	// 8. Linux without APPIMAGE -> .deb manual
	t.Setenv("APPIMAGE", "")
	asset, _, kind = selectReleaseAsset(assets, "linux", "amd64", "/usr/bin/loupe")
	if asset == nil || asset.Name != "Loupe-for-Rex-0.2.0-linux-amd64.deb" || kind != "manual" {
		t.Fatalf("expected Linux .deb manual, got asset=%+v kind=%q", asset, kind)
	}
}

func TestUpdateServiceCheckAndVerifySHA256(t *testing.T) {
	assetPayload := []byte("loupe-for-rex-fake-release-zip-payload-0123456789")
	sumBytes := sha256.Sum256(assetPayload)
	validHash := hex.EncodeToString(sumBytes[:])
	badHash := strings.Repeat("0", 64)

	assetName := "Loupe-for-Rex-0.2.0-windows-amd64-portable.zip"
	corruptChecksum := false
	serverHits := 0

	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		serverHits++
		switch r.URL.Path {
		case "/repos/" + GitHubRepo + "/releases/latest":
			if !strings.HasPrefix(r.Header.Get("User-Agent"), "Loupe-for-Rex/") {
				t.Errorf("unexpected User-Agent: %q", r.Header.Get("User-Agent"))
			}
			rel := githubRelease{
				TagName:     "v0.2.0",
				HTMLURL:     srv.URL + "/releases/tag/v0.2.0",
				Body:        "## What's New\n- Built-in updater",
				PublishedAt: "2026-06-01T12:00:00Z",
				Assets: []githubReleaseAsset{
					{
						Name:               assetName,
						BrowserDownloadURL: srv.URL + "/download/" + assetName,
						Size:               int64(len(assetPayload)),
					},
					{
						Name:               "SHA256SUMS.txt",
						BrowserDownloadURL: srv.URL + "/download/SHA256SUMS.txt",
						Size:               128,
					},
				},
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(rel)

		case "/download/" + assetName:
			w.Header().Set("Content-Length", fmt.Sprintf("%d", len(assetPayload)))
			_, _ = w.Write(assetPayload)

		case "/download/SHA256SUMS.txt":
			hash := validHash
			if corruptChecksum {
				hash = badHash
			}
			fmt.Fprintf(w, "%s  %s\n", hash, assetName)

		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	portableDir := t.TempDir()
	fakeExe := filepath.Join(portableDir, "loupe.exe")

	// 1. Version 0.1.0 -> detects v0.2.0 available.
	svc := NewUpdateService(NewSettingsService())
	svc.apiBaseURL = srv.URL
	svc.versionOverride = "0.1.0"
	svc.goos = "windows"
	svc.goarch = "amd64"
	svc.exePathFn = func() (string, error) { return fakeExe, nil }

	info := svc.CheckForUpdates(false)
	if info.Error != "" {
		t.Fatalf("unexpected CheckForUpdates error: %s", info.Error)
	}
	if !info.UpdateAvailable || info.IsDevBuild || info.LatestVersion != "0.2.0" {
		t.Fatalf("expected update 0.2.0 available, got %+v", info)
	}
	if info.AssetName != assetName || info.InstallKind != "portable" || info.ChecksumsURL == "" {
		t.Fatalf("unexpected selected asset info: %+v", info)
	}

	// 2. Valid SHA-256 download + verification succeeds and emits progress events.
	dlDir := t.TempDir()
	var stages []string
	downloadedPath, err := svc.downloadAndVerifyAsset(context.Background(), info, dlDir, func(ev UpdateProgressEvent) {
		stages = append(stages, ev.Stage)
	})
	if err != nil {
		t.Fatalf("downloadAndVerifyAsset(valid) failed: %v", err)
	}
	gotBytes, err := os.ReadFile(downloadedPath)
	if err != nil || !bytes.Equal(gotBytes, assetPayload) {
		t.Fatalf("downloaded file mismatch: err=%v len=%d", err, len(gotBytes))
	}
	if !strings.Contains(strings.Join(stages, ","), "downloading") || !strings.Contains(strings.Join(stages, ","), "verifying") {
		t.Fatalf("expected downloading & verifying progress stages, got %v", stages)
	}

	// 3. Corrupted SHA-256 MUST fail cleanly AND delete the downloaded temp file.
	corruptChecksum = true
	badDir := t.TempDir()
	_, err = svc.downloadAndVerifyAsset(context.Background(), info, badDir, nil)
	if err == nil || !strings.Contains(err.Error(), "SHA-256") {
		t.Fatalf("expected SHA-256 mismatch error, got: %v", err)
	}
	if fileExists(filepath.Join(badDir, assetName)) {
		t.Fatalf("expected corrupted temp download file to be deleted")
	}

	// 4. Dev build: passive check does not hit network & UpdateAvailable=false; manual check reports LatestVersion cleanly.
	hitsBeforeDev := serverHits
	devSvc := NewUpdateService(NewSettingsService())
	devSvc.apiBaseURL = srv.URL
	devSvc.versionOverride = "dev"
	devSvc.goos = "windows"
	devSvc.goarch = "amd64"
	devSvc.exePathFn = func() (string, error) { return fakeExe, nil }

	passiveDev := devSvc.CheckForUpdates(false)
	if !passiveDev.IsDevBuild || passiveDev.UpdateAvailable || serverHits != hitsBeforeDev {
		t.Fatalf("expected passive dev check to skip network & stay UpdateAvailable=false, got %+v (hits %d -> %d)", passiveDev, hitsBeforeDev, serverHits)
	}
	manualDev := devSvc.CheckForUpdates(true)
	if !manualDev.IsDevBuild || manualDev.UpdateAvailable || manualDev.LatestVersion != "0.2.0" || manualDev.AssetURL == "" {
		t.Fatalf("expected manual dev check to report LatestVersion=0.2.0 cleanly, got %+v", manualDev)
	}

	// 5. Demo mode never touches network.
	demo, err := NewDemoBackend("hero", "")
	if err != nil {
		t.Fatalf("NewDemoBackend failed: %v", err)
	}
	defer demo.Cleanup()
	hitsBeforeDemo := serverHits
	demoSvc := NewUpdateService(NewSettingsService())
	demoSvc.apiBaseURL = srv.URL
	demoSvc.versionOverride = "0.1.0"
	demoSvc.setDemo(demo)
	demoInfo := demoSvc.CheckForUpdates(true)
	if demoInfo.Error == "" || serverHits != hitsBeforeDemo {
		t.Fatalf("expected demo mode to block update checks without network calls, got %+v", demoInfo)
	}

	// 6. Settings backward compatibility for checkForUpdates.
	missingKeySettings, err := unmarshalSettingsJSON([]byte(`{"theme":"nord"}`))
	if err != nil {
		t.Fatalf("unmarshalSettingsJSON(missing key) failed: %v", err)
	}
	if !missingKeySettings.CheckForUpdates {
		t.Fatalf("expected missing checkForUpdates key to default to true")
	}
	explicitFalseSettings, err := unmarshalSettingsJSON([]byte(`{"theme":"nord","checkForUpdates":false}`))
	if err != nil {
		t.Fatalf("unmarshalSettingsJSON(false) failed: %v", err)
	}
	if explicitFalseSettings.CheckForUpdates {
		t.Fatalf("expected explicit checkForUpdates:false to remain false")
	}
}

func TestUpdateServicePeriodicCheckRespectsToggle(t *testing.T) {
	// Isolate persisted settings.json writes from the real user profile.
	cfgDir := t.TempDir()
	t.Setenv("APPDATA", cfgDir)
	t.Setenv("XDG_CONFIG_HOME", cfgDir)
	t.Setenv("HOME", cfgDir)

	var hits atomic.Int32
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/repos/"+GitHubRepo+"/releases/latest" {
			http.NotFound(w, r)
			return
		}
		hits.Add(1)
		rel := githubRelease{
			TagName:     "v0.2.0",
			HTMLURL:     srv.URL + "/releases/tag/v0.2.0",
			Body:        "Periodic test release",
			PublishedAt: "2026-06-01T12:00:00Z",
			Assets: []githubReleaseAsset{
				{
					Name:               "Loupe-for-Rex-0.2.0-windows-amd64-portable.zip",
					BrowserDownloadURL: srv.URL + "/download/Loupe-for-Rex-0.2.0-windows-amd64-portable.zip",
					Size:               42,
				},
			},
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(rel)
	}))
	defer srv.Close()

	settingsSvc := NewSettingsService()
	svc := NewUpdateService(settingsSvc)

	// Verify production defaults before injecting short test intervals.
	if svc.initialDelay != 4*time.Second || svc.checkInterval != 24*time.Hour {
		t.Fatalf("unexpected default update intervals: initialDelay=%v checkInterval=%v", svc.initialDelay, svc.checkInterval)
	}

	svc.apiBaseURL = srv.URL
	svc.versionOverride = "0.1.0"
	svc.initialDelay = 5 * time.Millisecond
	svc.checkInterval = 25 * time.Millisecond
	svc.goos = "windows"
	svc.goarch = "amd64"
	svc.exePathFn = func() (string, error) { return filepath.Join(t.TempDir(), "loupe.exe"), nil }

	if err := svc.ServiceStartup(context.Background(), application.ServiceOptions{}); err != nil {
		t.Fatalf("ServiceStartup failed: %v", err)
	}
	defer func() {
		_ = svc.ServiceShutdown()
	}()

	waitFor := func(desc string, timeout time.Duration, cond func() bool) {
		t.Helper()
		deadline := time.Now().Add(timeout)
		for time.Now().Before(deadline) {
			if cond() {
				return
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatalf("timed out waiting for %s (hits=%d)", desc, hits.Load())
	}

	// 1. Periodic checks fire repeatedly while CheckForUpdates == true.
	waitFor("at least 3 automatic update checks", 2*time.Second, func() bool {
		return hits.Load() >= 3
	})

	info := svc.GetLatestUpdateInfo()
	if info == nil || !info.UpdateAvailable || info.LatestVersion != "0.2.0" || info.CurrentVersion != "0.1.0" || info.Error != "" {
		t.Fatalf("unexpected UpdateInfo from periodic check: %+v", info)
	}

	// 2. Toggling CheckForUpdates = false stops further automatic requests cleanly.
	curSettings := settingsSvc.GetSettings()
	curSettings.CheckForUpdates = false
	if _, err := settingsSvc.SaveSettings(curSettings); err != nil {
		t.Fatalf("SaveSettings(CheckForUpdates=false) failed: %v", err)
	}

	// Allow any already-in-flight check to complete, then confirm no further hits occur across several ticks.
	time.Sleep(45 * time.Millisecond)
	hitsWhileDisabled := hits.Load()
	time.Sleep(120 * time.Millisecond)
	if got := hits.Load(); got != hitsWhileDisabled {
		t.Fatalf("expected no automatic update requests while CheckForUpdates=false, hits grew from %d to %d", hitsWhileDisabled, got)
	}

	// 3. Re-enabling CheckForUpdates = true resumes periodic checks without restarting.
	curSettings.CheckForUpdates = true
	if _, err := settingsSvc.SaveSettings(curSettings); err != nil {
		t.Fatalf("SaveSettings(CheckForUpdates=true) failed: %v", err)
	}
	waitFor("periodic checks to resume after re-enabling toggle", 2*time.Second, func() bool {
		return hits.Load() > hitsWhileDisabled
	})

	// 4. ServiceShutdown() cancels the background loop and exits the goroutine cleanly.
	svc.mu.Lock()
	doneCh := svc.loopDone
	svc.mu.Unlock()
	if doneCh == nil {
		t.Fatal("expected active background loop channel before ServiceShutdown")
	}

	if err := svc.ServiceShutdown(); err != nil {
		t.Fatalf("ServiceShutdown failed: %v", err)
	}
	select {
	case <-doneCh:
	default:
		t.Fatal("expected periodic update goroutine to exit cleanly before ServiceShutdown returns")
	}

	hitsAfterShutdown := hits.Load()
	time.Sleep(80 * time.Millisecond)
	if got := hits.Load(); got != hitsAfterShutdown {
		t.Fatalf("expected no requests after ServiceShutdown, hits grew from %d to %d", hitsAfterShutdown, got)
	}

	// 5. Demo mode never starts a background loop or hits the server.
	demo, err := NewDemoBackend("hero", "")
	if err != nil {
		t.Fatalf("NewDemoBackend failed: %v", err)
	}
	defer demo.Cleanup()

	demoSvc := NewUpdateService(settingsSvc)
	demoSvc.apiBaseURL = srv.URL
	demoSvc.versionOverride = "0.1.0"
	demoSvc.initialDelay = 5 * time.Millisecond
	demoSvc.checkInterval = 25 * time.Millisecond
	demoSvc.setDemo(demo)

	if err := demoSvc.ServiceStartup(context.Background(), application.ServiceOptions{}); err != nil {
		t.Fatalf("demoSvc.ServiceStartup failed: %v", err)
	}
	defer func() {
		_ = demoSvc.ServiceShutdown()
	}()
	time.Sleep(80 * time.Millisecond)
	if got := hits.Load(); got != hitsAfterShutdown {
		t.Fatalf("expected demo mode to make 0 background update requests, hits grew from %d to %d", hitsAfterShutdown, got)
	}
}

func TestUpdateServiceRateLimitFallbackAndETag(t *testing.T) {
	macZip := "Loupe-for-Rex-0.5.0-macos-universal.zip"
	fakeHash := strings.Repeat("a", 64)
	apiStatus := http.StatusForbidden
	webFail := false
	seenIfNoneMatch := ""

	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/" + GitHubRepo + "/releases/latest":
			seenIfNoneMatch = r.Header.Get("If-None-Match")
			if apiStatus == http.StatusForbidden {
				w.Header().Set("X-RateLimit-Remaining", "0")
				w.Header().Set("X-RateLimit-Reset", fmt.Sprintf("%d", time.Now().Add(30*time.Minute).Unix()))
				w.WriteHeader(http.StatusForbidden)
				return
			}
			if seenIfNoneMatch == `"v0.5.0-etag"` {
				w.WriteHeader(http.StatusNotModified)
				return
			}
			w.Header().Set("ETag", `"v0.5.0-etag"`)
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(githubRelease{
				TagName: "v0.5.0",
				HTMLURL: srv.URL + "/" + GitHubRepo + "/releases/tag/v0.5.0",
				Assets: []githubReleaseAsset{
					{Name: macZip, BrowserDownloadURL: srv.URL + "/" + GitHubRepo + "/releases/download/v0.5.0/" + macZip},
					{Name: "SHA256SUMS.txt", BrowserDownloadURL: srv.URL + "/" + GitHubRepo + "/releases/download/v0.5.0/SHA256SUMS.txt"},
				},
			})
		case "/" + GitHubRepo + "/releases/latest":
			if webFail {
				w.WriteHeader(http.StatusServiceUnavailable)
				return
			}
			w.Header().Set("Location", srv.URL+"/"+GitHubRepo+"/releases/tag/v0.5.0")
			w.WriteHeader(http.StatusFound)
		case "/" + GitHubRepo + "/releases/download/v0.5.0/SHA256SUMS.txt":
			_, _ = w.Write([]byte(fakeHash + "  " + macZip + "\n"))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	svc := NewUpdateService(nil)
	svc.apiBaseURL = srv.URL
	svc.webBaseURL = srv.URL
	svc.versionOverride = "0.4.0"
	svc.goos = "darwin"
	svc.goarch = "arm64"
	svc.exePathFn = func() (string, error) { return "/Applications/Loupe for Rex.app/Contents/MacOS/loupe", nil }

	// 1. API returns 403 rate-limit -> seamlessly falls back to github.com /releases/latest + SHA256SUMS.txt.
	info := svc.CheckForUpdates(true)
	if info.Error != "" {
		t.Fatalf("expected web fallback to succeed on API 403, got error: %s", info.Error)
	}
	if !info.UpdateAvailable || info.LatestVersion != "0.5.0" {
		t.Fatalf("expected 0.5.0 update available via fallback, got %+v", info)
	}
	if info.AssetName != macZip || info.InstallKind != "app-bundle" || info.ChecksumsURL == "" {
		t.Fatalf("unexpected fallback asset resolution: %+v", info)
	}

	// 2. When API returns 200 with ETag, subsequent check sends If-None-Match and handles 304 Not Modified.
	apiStatus = http.StatusOK
	info2 := svc.CheckForUpdates(true)
	if info2.Error != "" || info2.LatestVersion != "0.5.0" {
		t.Fatalf("expected 200 API check to succeed, got %+v", info2)
	}
	info3 := svc.CheckForUpdates(true)
	if seenIfNoneMatch != `"v0.5.0-etag"` {
		t.Fatalf("expected If-None-Match header to be sent, got %q", seenIfNoneMatch)
	}
	if info3.Error != "" || !info3.UpdateAvailable || info3.LatestVersion != "0.5.0" {
		t.Fatalf("expected 304 Not Modified to reuse cached release cleanly, got %+v", info3)
	}

	// 3. When both API (403 rate limit) and web fallback fail, report a clear rate-limit message.
	apiStatus = http.StatusForbidden
	webFail = true
	info4 := svc.CheckForUpdates(true)
	if !strings.Contains(info4.Error, "rate limit") {
		t.Fatalf("expected helpful rate limit error when both API and fallback fail, got %q", info4.Error)
	}
}

func TestWindowServiceConsumeInitTab(t *testing.T) {
	ws := NewWindowService()

	if got := ws.ConsumeWindowInitTab(""); got != nil {
		t.Fatalf("expected nil for empty windowId, got %+v", got)
	}
	if got := ws.ConsumeWindowInitTab("   "); got != nil {
		t.Fatalf("expected nil for whitespace windowId, got %+v", got)
	}
	if got := ws.ConsumeWindowInitTab("unknown-id"); got != nil {
		t.Fatalf("expected nil for unknown windowId, got %+v", got)
	}

	want := WindowInitTab{
		Host:     "workstation",
		Path:     "/home/dev/project/README.md",
		RootPath: "/home/dev/project",
		ViewMode: "split",
		Line:     42,
		Dirty:    true,
		Content:  "# Unsaved edit\n",
	}
	winID := ws.storePendingInit(want)
	if winID == "" {
		t.Fatal("expected non-empty generated windowId")
	}

	got := ws.ConsumeWindowInitTab(winID)
	if got == nil {
		t.Fatalf("expected stored WindowInitTab for %q, got nil", winID)
	}
	if *got != want {
		t.Fatalf("consumed tab mismatch:\n got: %+v\nwant: %+v", *got, want)
	}

	// Second consume must be atomic and return nil.
	if again := ws.ConsumeWindowInitTab(winID); again != nil {
		t.Fatalf("expected nil on second consume of %q, got %+v", winID, again)
	}
}

func TestDefaultWindowOptionsChrome(t *testing.T) {
	opts := defaultWindowOptions("loupe-win-1", "spec.md — Loupe for Rex", "/?windowId=1", 1120, 760)

	if opts.Name != "loupe-win-1" {
		t.Fatalf("expected Name=loupe-win-1, got %q", opts.Name)
	}
	if opts.Title != "spec.md — Loupe for Rex" {
		t.Fatalf("expected Title='spec.md — Loupe for Rex', got %q", opts.Title)
	}
	if opts.URL != "/?windowId=1" {
		t.Fatalf("expected URL='/?windowId=1', got %q", opts.URL)
	}
	if opts.Width != 1120 || opts.Height != 760 {
		t.Fatalf("expected 1120x760, got %dx%d", opts.Width, opts.Height)
	}
	if opts.MinWidth != 760 || opts.MinHeight != 500 {
		t.Fatalf("expected MinSize 760x500, got %dx%d", opts.MinWidth, opts.MinHeight)
	}
	wantFrameless := runtime.GOOS == "windows"
	if opts.Frameless != wantFrameless {
		t.Fatalf("expected Frameless=%v on %s, got %v", wantFrameless, runtime.GOOS, opts.Frameless)
	}
	if opts.Mac.TitleBar != macTitleBarHiddenCompact {
		t.Fatalf("expected macTitleBarHiddenCompact, got %+v", opts.Mac.TitleBar)
	}
	if opts.Mac.Backdrop != application.MacBackdropNormal {
		t.Fatalf("expected MacBackdropNormal, got %+v", opts.Mac.Backdrop)
	}
	if opts.Mac.InvisibleTitleBarHeight != 40 {
		t.Fatalf("expected InvisibleTitleBarHeight=40, got %d", opts.Mac.InvisibleTitleBarHeight)
	}
	if opts.Mac.Appearance != application.NSAppearanceNameDarkAqua {
		t.Fatalf("expected NSAppearanceNameDarkAqua, got %q", opts.Mac.Appearance)
	}
	if opts.BackgroundColour != application.NewRGB(15, 17, 21) {
		t.Fatalf("unexpected BackgroundColour: %+v", opts.BackgroundColour)
	}

	// Verify sensible fallbacks when title/URL/dimensions are omitted.
	fallback := defaultWindowOptions("main", "", "", 0, 0)
	if fallback.Title != "Loupe for Rex" || fallback.URL != "/" || fallback.Width != 1120 || fallback.Height != 760 {
		t.Fatalf("unexpected fallback options: %+v", fallback)
	}
}

func TestParseSessionFilterFlagsAndMatching(t *testing.T) {
	noEnv := func(string) string { return "" }

	// 1. Space-separated --session implies NoRemotes=true
	f1 := ParseDemoFlags([]string{"--session", "loupe-for-rex", "--size", "800x800"}, noEnv)
	if f1.SessionFilter != "loupe-for-rex" || !f1.NoRemotes || f1.Width != 800 || f1.Height != 800 || f1.Demo {
		t.Fatalf("unexpected f1: %+v", f1)
	}

	// 2. Equals-form --session=... also implies NoRemotes=true
	f2 := ParseDemoFlags([]string{"--session=sess:01abc999"}, noEnv)
	if f2.SessionFilter != "sess:01abc999" || !f2.NoRemotes {
		t.Fatalf("unexpected f2: %+v", f2)
	}

	// 3. Explicit --no-remotes without --session
	f3 := ParseDemoFlags([]string{"--no-remotes"}, noEnv)
	if f3.SessionFilter != "" || !f3.NoRemotes {
		t.Fatalf("unexpected f3: %+v", f3)
	}
	f4 := ParseDemoFlags([]string{"--no-remotes=false"}, noEnv)
	if f4.NoRemotes {
		t.Fatalf("expected --no-remotes=false to stay false, got %+v", f4)
	}

	// 4. ParseCLIArgs must skip --session <val>, --session=<val>, and --no-remotes cleanly
	tmpDir := t.TempDir()
	onlyFlags := ParseCLIArgs([]string{
		"--session", "sess:01abc999",
		"--no-remotes",
		"--size", "800x800",
		"--session=loupe-for-rex",
		"--no-remotes=true",
	}, tmpDir)
	if len(onlyFlags) != 0 {
		t.Fatalf("expected ParseCLIArgs to ignore session/no-remotes flags and values, got %+v", onlyFlags)
	}

	withTarget := ParseCLIArgs([]string{
		"--session", "loupe-for-rex",
		"--no-remotes",
		"README.md",
		"loupe://open?path=docs/guide.md&mode=preview",
	}, tmpDir)
	if len(withTarget) != 2 || filepath.Base(withTarget[0].Path) != "README.md" || withTarget[1].Path != "docs/guide.md" {
		t.Fatalf("expected positional targets parsed cleanly alongside session flags, got %+v", withTarget)
	}

	// 5. Session matching: exact ID, ID suffix, and case-insensitive label
	sessions := []RexSession{
		{Host: "", SessionID: "sess:01jabc111111", Label: "Loupe-For-Rex"},
		{Host: "", SessionID: "sess:01jdef222222", Label: "other-work"},
	}

	if !matchesSessionFilter("sess:01jabc111111", "sess:01jabc111111", "Loupe-For-Rex") {
		t.Fatal("expected exact SessionID match")
	}
	if !matchesSessionFilter("111111", "sess:01jabc111111", "Loupe-For-Rex") {
		t.Fatal("expected SessionID suffix match")
	}
	if !matchesSessionFilter("loupe-for-rex", "sess:01jabc111111", "Loupe-For-Rex") {
		t.Fatal("expected case-insensitive Label match")
	}
	if matchesSessionFilter("loupe-for-rex", "sess:01jdef222222", "other-work") {
		t.Fatal("expected non-matching session to return false")
	}
	if matchesSessionFilter("01jabc", "sess:01jabc111111", "Loupe-For-Rex") {
		t.Fatal("expected non-suffix middle substring not to match")
	}

	byExact := filterRexSessions(sessions, "sess:01jabc111111")
	if len(byExact) != 1 || byExact[0].SessionID != "sess:01jabc111111" {
		t.Fatalf("expected 1 session by exact ID, got %+v", byExact)
	}
	bySuffix := filterRexSessions(sessions, "222222")
	if len(bySuffix) != 1 || bySuffix[0].SessionID != "sess:01jdef222222" {
		t.Fatalf("expected 1 session by suffix, got %+v", bySuffix)
	}
	byLabel := filterRexSessions(sessions, "LOUPE-FOR-REX")
	if len(byLabel) != 1 || byLabel[0].SessionID != "sess:01jabc111111" {
		t.Fatalf("expected 1 session by case-insensitive label, got %+v", byLabel)
	}

	// 6. RexService session filter disables remote hosts and filters url_clicked events
	rs := NewRexService(NewRootRegistry(), nil, nil)
	rs.SetSessionFilter("loupe-for-rex", false)

	rs.mu.Lock()
	rs.state.Hosts = []RexHost{
		{ID: "h1", Label: "devbox", Enabled: true, Connected: true},
	}
	rs.state.Sessions = []RexSession{
		{Host: "", SessionID: "sess:01jabc111111", Label: "Loupe-For-Rex"},
	}
	rs.mu.Unlock()

	if rs.IsRemoteHostAllowed("devbox") {
		t.Fatal("expected IsRemoteHostAllowed to return false when sessionFilter is active")
	}

	received := make(chan string, 2)
	rs.setLoupeURLHandler(func(rawURL, host, sessionID, blockID string) {
		received <- sessionID + "|" + rawURL
	})

	// Non-matching session click must be ignored
	otherClick := `{"type":"session_event","payload":{"session_id":"sess:01jdef222222","event":{"type":"block_event","payload":{"block_id":"blk-2","name":"url_clicked","payload":{"url":"loupe://open?path=secret.md"}}}}}`
	rs.handleEventLine("", otherClick)

	// Matching session click must be delivered
	matchClick := `{"type":"session_event","payload":{"session_id":"sess:01jabc111111","event":{"type":"block_event","payload":{"block_id":"blk-1","name":"url_clicked","payload":{"url":"loupe://open?path=README.md"}}}}}`
	rs.handleEventLine("", matchClick)

	select {
	case got := <-received:
		if got != "sess:01jabc111111|loupe://open?path=README.md" {
			t.Fatalf("unexpected delivered url_clicked event: %q", got)
		}
	case <-time.After(1 * time.Second):
		t.Fatal("timed out waiting for matching session url_clicked event")
	}

	select {
	case extra := <-received:
		t.Fatalf("expected non-matching session url_clicked to be ignored, got %q", extra)
	case <-time.After(80 * time.Millisecond):
	}
}

func TestResolveTerminalTitleAndApp(t *testing.T) {
	// 1. Claude Code live title + program_status claude-code
	claudePS := &rexProgramStatusResponse{
		Records: []rexProgramStatusRecord{
			{
				State:        "working",
				App:          "claude-code",
				EffectiveApp: "claude-code",
				Title:        "Background summary",
				Msg:          "Running tests",
				UpdatedAt:    "2026-12-12T22:00:00Z",
				Owner:        &rexOwnerInfo{PID: 9996, Name: "claude.exe"},
			},
		},
	}
	title, app := resolveTerminalTitleAndApp("Fidelity work in old battle royale folder", "shell", "claude", claudePS)
	if title != "Fidelity work in old battle royale folder" || app != "claude-code" {
		t.Fatalf("claude-code case: got title=%q app=%q", title, app)
	}

	// 2. Antigravity with noisy Windows cmd.exe raw title -> selects primary program_status msg & antigravity
	agyPS := &rexProgramStatusResponse{
		Records: []rexProgramStatusRecord{
			{
				ID:           "subtask-1",
				State:        "working",
				App:          "antigravity",
				EffectiveApp: "antigravity",
				Msg:          "Subtask status",
				UpdatedAt:    "2026-12-12T22:05:00Z",
				Owner:        &rexOwnerInfo{PID: 32504, Name: "agy.exe"},
			},
			{
				ID:           "",
				State:        "working",
				App:          "antigravity",
				EffectiveApp: "antigravity",
				Msg:          "Godot Simultaneous Runs RAM Usage",
				UpdatedAt:    "2026-12-12T22:01:00Z",
				Owner:        &rexOwnerInfo{PID: 32504, Name: "agy.exe"},
			},
		},
	}
	title, app = resolveTerminalTitleAndApp(`C:\WINDOWS\system32\cmd.exe `, "shell", "cmd", agyPS)
	if title != "Godot Simultaneous Runs RAM Usage" || app != "antigravity" {
		t.Fatalf("antigravity case: got title=%q app=%q", title, app)
	}

	// 3. Codex live title with rotating spinner symbol preserved verbatim + codex detection
	title, app = resolveTerminalTitleAndApp("⠋ Eval metrics run #42", "shell", "codex", nil)
	if title != "⠋ Eval metrics run #42" || app != "codex" {
		t.Fatalf("codex spinner case: got title=%q app=%q", title, app)
	}

	// 4. Plain PowerShell fallback (raw WindowsApps pwsh.exe title + generic "shell" label -> "PowerShell")
	title, app = resolveTerminalTitleAndApp(
		`C:\Program Files\WindowsApps\Microsoft.PowerShell_7.4.6.0_x64__8wekyb3d8bbwe\pwsh.exe`,
		"shell",
		"pwsh",
		nil,
	)
	if title != "PowerShell" || app != "powershell" {
		t.Fatalf("powershell fallback: got title=%q app=%q", title, app)
	}

	// 5. Plain bash fallback (empty title + generic "shell" label -> "bash", never "shell")
	title, app = resolveTerminalTitleAndApp("", "shell", "bash", nil)
	if title != "bash" || app != "bash" {
		t.Fatalf("bash fallback: got title=%q app=%q", title, app)
	}

	// 6. Non-generic block label preserved when no live title or program_status exists
	title, app = resolveTerminalTitleAndApp("", "dev-server", "node", nil)
	if title != "dev-server" || app != "node" {
		t.Fatalf("custom block label fallback: got title=%q app=%q", title, app)
	}
}

func TestIsRelevantEventIncludesTitleAndProgramStatus(t *testing.T) {
	rs := NewRexService(NewRootRegistry(), nil, nil)

	relevant := []string{
		`{"type":"session_event","payload":{"session_id":"sess-1","event":{"type":"block_event","payload":{"block_id":"blk-1","name":"title_changed","payload":{"title":"New title"}}}}}`,
		`{"type":"session_event","payload":{"session_id":"sess-1","event":{"type":"block_event","payload":{"block_id":"blk-1","name":"program_status_changed","payload":{}}}}}`,
		`{"type":"session_event","payload":{"session_id":"sess-1","event":{"type":"block_event","payload":{"block_id":"blk-1","name":"focus_changed","payload":{}}}}}`,
		`{"type":"session_event","payload":{"session_id":"sess-1","event":{"type":"focus_changed","payload":{}}}}`,
	}
	for _, ev := range relevant {
		if !rs.isRelevantEvent(ev) {
			t.Fatalf("expected event to be relevant: %s", ev)
		}
	}

	irrelevant := `{"type":"session_event","payload":{"session_id":"sess-1","event":{"type":"block_event","payload":{"block_id":"blk-1","name":"bell","payload":{}}}}}`
	if rs.isRelevantEvent(irrelevant) {
		t.Fatalf("expected unrelated block_event not to be relevant: %s", irrelevant)
	}
}

func TestNormalizeAppKeyAndFriendlyDisplayNames(t *testing.T) {
	normCases := []struct {
		in   string
		want string
	}{
		{"claude", "claude-code"},
		{"claude-code", "claude-code"},
		{"claude_code", "claude-code"},
		{`C:\Users\Tyler\.local\bin\claude.exe`, "claude-code"},
		{"codex", "codex"},
		{"openai-codex", "codex"},
		{"openai_codex", "codex"},
		{"openai", "codex"},
		{"opencode", "opencode"},
		{"open-code", "opencode"},
		{"open_code", "opencode"},
		{"opencode-ai", "opencode"},
		{"pi", "pi"},
		{"pi-coding-agent", "pi"},
		{"pi_coding_agent", "pi"},
		{"pi-agent", "pi"},
		{"gemini", "gemini"},
		{"gemini-cli", "gemini"},
		{"gemini_cli", "gemini"},
		{"copilot", "copilot"},
		{"copilot-cli", "copilot"},
		{"copilot_cli", "copilot"},
		{"github-copilot", "copilot"},
		{"github_copilot", "copilot"},
		{"gh-copilot", "copilot"},
		{"antigravity", "antigravity"},
		{"agy", "antigravity"},
		{"antigravity-cli", "antigravity"},
		{"aider", "aider"},
		{"aider-chat", "aider"},
		{"amp", "amp"},
		{"amp-cli", "amp"},
		{"ampcode", "amp"},
		{"goose", "goose"},
		{"goose-cli", "goose"},
		{"cursor-agent", "cursor-agent"},
		{"cursor-cli", "cursor-agent"},
		{"cline", "cline"},
		{"cline-cli", "cline"},
		{"droid", "droid"},
		{"factory-droid", "droid"},
		{"kiro", "kiro"},
		{"kiro-cli", "kiro"},
		{"pwsh.exe", "powershell"},
		{"-zsh", "zsh"},
	}

	for _, tc := range normCases {
		if got := normalizeAppKey(tc.in); got != tc.want {
			t.Errorf("normalizeAppKey(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}

	displayCases := []struct {
		key  string
		want string
	}{
		{"claude-code", "Claude Code"},
		{"antigravity", "Antigravity"},
		{"codex", "Codex"},
		{"opencode", "OpenCode"},
		{"pi", "Pi"},
		{"gemini", "Gemini CLI"},
		{"copilot", "GitHub Copilot"},
		{"aider", "Aider"},
		{"amp", "Amp"},
		{"goose", "Goose"},
		{"cursor-agent", "Cursor Agent"},
		{"cline", "Cline"},
		{"droid", "Droid"},
		{"kiro", "Kiro"},
	}

	for _, tc := range displayCases {
		if got := friendlyAppDisplayName(tc.key, "node"); got != tc.want {
			t.Errorf("friendlyAppDisplayName(%q, \"node\") = %q, want %q", tc.key, got, tc.want)
		}
	}
}

func TestResolveTerminalRuntimeScriptFallbackAndPriority(t *testing.T) {
	cases := []struct {
		name      string
		rawTitle  string
		procName  string
		procResp  *rexProcessResponse
		ps        *rexProgramStatusResponse
		wantTitle string
		wantApp   string
	}{
		{
			name:     "node running opencode binary script",
			procName: "node",
			procResp: &rexProcessResponse{
				Foreground: &rexProcessInfo{
					Name:   "node",
					Argv0:  "node",
					Script: "/usr/local/bin/opencode",
				},
			},
			wantTitle: "OpenCode",
			wantApp:   "opencode",
		},
		{
			name:     "bun running opencode script",
			procName: "bun",
			procResp: &rexProcessResponse{
				Foreground: &rexProcessInfo{
					Name:   "bun",
					Argv0:  "bun",
					Script: "/home/dev/.bun/bin/opencode",
				},
			},
			wantTitle: "OpenCode",
			wantApp:   "opencode",
		},
		{
			name:     "node running scoped pi-coding-agent",
			procName: "node",
			procResp: &rexProcessResponse{
				Foreground: &rexProcessInfo{
					Name:   "node",
					Argv0:  "/usr/local/bin/node",
					Script: "/Users/me/.nvm/versions/node/v22/lib/node_modules/@mariozechner/pi-coding-agent/dist/cli.js",
				},
			},
			wantTitle: "Pi",
			wantApp:   "pi",
		},
		{
			name:     "node running Windows gemini-cli npm package",
			procName: "node",
			procResp: &rexProcessResponse{
				Foreground: &rexProcessInfo{
					Name:   "node.exe",
					Argv0:  `C:\Program Files\nodejs\node.exe`,
					Script: `C:\Users\Tyler\AppData\Roaming\npm\node_modules\@google\gemini-cli\dist\index.js`,
				},
			},
			wantTitle: "Gemini CLI",
			wantApp:   "gemini",
		},
		{
			name:     "node running scoped GitHub copilot package",
			procName: "node",
			procResp: &rexProcessResponse{
				Foreground: &rexProcessInfo{
					Name:   "node",
					Argv0:  "node",
					Script: "/opt/homebrew/lib/node_modules/@github/copilot/dist/index.js",
				},
			},
			wantTitle: "GitHub Copilot",
			wantApp:   "copilot",
		},
		{
			name:     "python running aider script",
			procName: "python3",
			procResp: &rexProcessResponse{
				Foreground: &rexProcessInfo{
					Name:   "python3",
					Argv0:  "python3",
					Script: "/Users/me/.local/bin/aider",
				},
			},
			wantTitle: "Aider",
			wantApp:   "aider",
		},
		{
			name:     "python3.12 running site-packages aider module",
			procName: "python3.12",
			procResp: &rexProcessResponse{
				Foreground: &rexProcessInfo{
					Name:   "python3.12",
					Argv0:  "python3.12",
					Script: "/home/dev/.local/share/uv/tools/aider-chat/lib/python3.12/site-packages/aider/main.py",
				},
			},
			wantTitle: "Aider",
			wantApp:   "aider",
		},
		{
			name:     "child script fallback when foreground is nil",
			procName: "node",
			procResp: &rexProcessResponse{
				Child: &rexProcessInfo{
					Name:   "node",
					Argv0:  "node",
					Script: "/usr/local/lib/node_modules/@mariozechner/pi-coding-agent/dist/cli.js",
				},
			},
			wantTitle: "Pi",
			wantApp:   "pi",
		},
		{
			name:     "plain user project named pi does not false-positive",
			procName: "node",
			procResp: &rexProcessResponse{
				Foreground: &rexProcessInfo{
					Name:   "node",
					Argv0:  "node",
					Script: "/home/dev/projects/pi/server.js",
				},
			},
			wantTitle: "node",
			wantApp:   "node",
		},
		{
			name:     "program_status effective_app takes priority over runtime script",
			rawTitle: "Refactor auth",
			procName: "node",
			procResp: &rexProcessResponse{
				Foreground: &rexProcessInfo{
					Name:   "node",
					Argv0:  "node",
					Script: "/usr/local/bin/opencode",
				},
			},
			ps: &rexProgramStatusResponse{
				Records: []rexProgramStatusRecord{
					{
						App:          "codex",
						EffectiveApp: "claude-code",
						UpdatedAt:    "2026-12-12T22:00:00Z",
					},
				},
			},
			wantTitle: "Refactor auth",
			wantApp:   "claude-code",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			gotTitle, gotApp := resolveTerminalTitleAndAppWithProcess(tc.rawTitle, "shell", tc.procName, tc.procResp, tc.ps)
			if gotTitle != tc.wantTitle || gotApp != tc.wantApp {
				t.Fatalf("got title=%q app=%q, want title=%q app=%q", gotTitle, gotApp, tc.wantTitle, tc.wantApp)
			}
		})
	}
}

func TestSkillTargetAliasesAndClaudeConfigDirOverride(t *testing.T) {
	// 1. All Rex shared-dir aliases resolve to ~/.agents/skills/loupe/SKILL.md and install/remove cleanly.
	tmpHome := t.TempDir()
	svc := newAgentIntegrationServiceWithHome(tmpHome)

	sharedAliases := []string{
		"agents", "codex", "opencode", "pi", "gemini", "copilot", "antigravity",
		"openai-codex", "open-code", "pi-coding-agent", "gemini-cli", "github-copilot", "agy",
	}
	for _, alias := range sharedAliases {
		st, err := svc.InstallSkill(alias)
		if err != nil {
			t.Fatalf("InstallSkill(%q) failed: %v", alias, err)
		}
		if !st.AgentsSkillInstalled || st.ClaudeSkillInstalled {
			t.Fatalf("InstallSkill(%q) unexpected status: %+v", alias, st)
		}
		st, err = svc.RemoveSkill(alias)
		if err != nil {
			t.Fatalf("RemoveSkill(%q) failed: %v", alias, err)
		}
		if st.AgentsSkillInstalled {
			t.Fatalf("RemoveSkill(%q) left agents skill installed: %+v", alias, st)
		}
	}

	// 2. Claude aliases resolve to ~/.claude/skills/loupe/SKILL.md.
	for _, alias := range []string{"claude", "claude-code", "claude_code"} {
		st, err := svc.InstallSkill(alias)
		if err != nil {
			t.Fatalf("InstallSkill(%q) failed: %v", alias, err)
		}
		if !st.ClaudeSkillInstalled || st.AgentsSkillInstalled {
			t.Fatalf("InstallSkill(%q) unexpected status: %+v", alias, st)
		}
		st, err = svc.RemoveSkill(alias)
		if err != nil {
			t.Fatalf("RemoveSkill(%q) failed: %v", alias, err)
		}
		if st.ClaudeSkillInstalled {
			t.Fatalf("RemoveSkill(%q) left claude skill installed: %+v", alias, st)
		}
	}

	// 3. CLI --target and --agent flags on setup and remove.
	cliHome := t.TempDir()
	var outBuf, errBuf bytes.Buffer
	if code := runSkillCLICommand([]string{"setup", "--target", "opencode"}, cliHome, &outBuf, &errBuf); code != 0 {
		t.Fatalf("CLI setup --target opencode failed (%d): %s", code, errBuf.String())
	}
	st := getAgentIntegrationStatusInHome(cliHome)
	if !st.AgentsSkillInstalled || st.ClaudeSkillInstalled {
		t.Fatalf("expected only agents skill after --target opencode, got %+v", st)
	}

	outBuf.Reset()
	errBuf.Reset()
	if code := runSkillCLICommand([]string{"setup", "--agent=claude-code"}, cliHome, &outBuf, &errBuf); code != 0 {
		t.Fatalf("CLI setup --agent=claude-code failed (%d): %s", code, errBuf.String())
	}
	st = getAgentIntegrationStatusInHome(cliHome)
	if !st.AgentsSkillInstalled || !st.ClaudeSkillInstalled {
		t.Fatalf("expected both skills installed after --agent=claude-code, got %+v", st)
	}

	outBuf.Reset()
	errBuf.Reset()
	if code := runSkillCLICommand([]string{"remove", "--target=pi"}, cliHome, &outBuf, &errBuf); code != 0 {
		t.Fatalf("CLI remove --target=pi failed (%d): %s", code, errBuf.String())
	}
	st = getAgentIntegrationStatusInHome(cliHome)
	if st.AgentsSkillInstalled || !st.ClaudeSkillInstalled {
		t.Fatalf("expected only claude skill remaining after remove --target=pi, got %+v", st)
	}

	outBuf.Reset()
	errBuf.Reset()
	if code := runSkillCLICommand([]string{"setup", "--target"}, cliHome, &outBuf, &errBuf); code != 2 {
		t.Fatalf("expected exit 2 for missing --target value, got %d", code)
	}
	if code := runSkillCLICommand([]string{"setup", "--target", "unknown-cli"}, cliHome, &outBuf, &errBuf); code != 1 {
		t.Fatalf("expected exit 1 for unknown target, got %d", code)
	}

	// 4. CLAUDE_CONFIG_DIR override redirects Claude skill, settings.json, hook script, and snippets.
	overrideHome := t.TempDir()
	customClaudeDir := filepath.Join(t.TempDir(), "custom-claude-cfg")
	svcOverride := newAgentIntegrationServiceWithHomeAndClaudeDir(overrideHome, customClaudeDir)

	stOver, err := svcOverride.InstallSkill("all")
	if err != nil {
		t.Fatalf("InstallSkill(all) with CLAUDE_CONFIG_DIR failed: %v", err)
	}
	wantCustomSkill := filepath.Join(customClaudeDir, "skills", "loupe", "SKILL.md")
	wantCustomSettings := filepath.Join(customClaudeDir, "settings.json")
	if stOver.ClaudeSkillPath != wantCustomSkill || stOver.ClaudeSettingsPath != wantCustomSettings {
		t.Fatalf("unexpected overridden paths: %+v", stOver)
	}
	if !fileExists(wantCustomSkill) {
		t.Fatalf("expected Claude skill written to %s", wantCustomSkill)
	}
	if fileExists(claudeSkillPath(overrideHome)) {
		t.Fatalf("default ~/.claude skill path must stay untouched when CLAUDE_CONFIG_DIR is set")
	}

	stHook, err := svcOverride.InstallClaudeSessionHook()
	if err != nil {
		t.Fatalf("InstallClaudeSessionHook with CLAUDE_CONFIG_DIR failed: %v", err)
	}
	if !stHook.ClaudeHookInstalled || stHook.ClaudeHookOutdated {
		t.Fatalf("expected Claude hook installed in custom dir, got %+v", stHook)
	}
	if !fileExists(wantCustomSettings) || !fileExists(claudeHookScriptPathInDir(customClaudeDir)) {
		t.Fatalf("expected hook settings & script under %s", customClaudeDir)
	}
	snips := svcOverride.GetSnippets()
	if !strings.Contains(snips.ClaudeHookJson, filepath.Base(customClaudeDir)) {
		t.Fatalf("expected GetSnippets ClaudeHookJson to reference custom dir %s, got:\n%s", customClaudeDir, snips.ClaudeHookJson)
	}

	// 5. CLI honors explicit CLAUDE_CONFIG_DIR when setup runs without --target (if custom dir exists).
	cliOverHome := t.TempDir()
	cliCustomClaude := filepath.Join(t.TempDir(), "cli-claude")
	if err := os.MkdirAll(cliCustomClaude, 0755); err != nil {
		t.Fatal(err)
	}
	outBuf.Reset()
	errBuf.Reset()
	if code := runSkillCLICommandWithClaudeDir([]string{"setup"}, cliOverHome, cliCustomClaude, &outBuf, &errBuf); code != 0 {
		t.Fatalf("runSkillCLICommandWithClaudeDir(setup) failed (%d): %s", code, errBuf.String())
	}
	if !fileExists(filepath.Join(cliCustomClaude, "skills", "loupe", "SKILL.md")) {
		t.Fatalf("expected CLI setup to install skill into CLAUDE_CONFIG_DIR %s", cliCustomClaude)
	}

	// 6. Tilde expansion in CLAUDE_CONFIG_DIR and env var pickup in NewAgentIntegrationService.
	if got := resolveClaudeConfigDir(overrideHome, "~/my-claude"); got != filepath.Join(overrideHome, "my-claude") {
		t.Fatalf("resolveClaudeConfigDir tilde expansion = %q", got)
	}
	envClaude := filepath.Join(t.TempDir(), "env-claude")
	t.Setenv("CLAUDE_CONFIG_DIR", envClaude)
	envSvc := NewAgentIntegrationService()
	envSvc.homeDirFn = func() (string, error) { return overrideHome, nil }
	if got := envSvc.GetStatus().ClaudeSkillPath; got != filepath.Join(envClaude, "skills", "loupe", "SKILL.md") {
		t.Fatalf("NewAgentIntegrationService did not honor CLAUDE_CONFIG_DIR: got %q", got)
	}
}

func TestIsolatedSessionLoopbackIPC(t *testing.T) {
	listenersDir := filepath.Join(t.TempDir(), "session-listeners")

	// Set up a RexService configured for an isolated session with a cached local session & block.
	rexSvc := NewRexService(NewRootRegistry(), nil, nil)
	rexSvc.SetSessionFilter("sess:promo-1", true)
	rexSvc.mu.Lock()
	rexSvc.state.Sessions = []RexSession{
		{
			Host:      "",
			SessionID: "sess:promo-1",
			Label:     "promo-demo",
			Blocks: []RexBlock{
				{BlockID: "block:promo-a", CWD: t.TempDir()},
			},
		},
	}
	rexSvc.mu.Unlock()

	if !rexSvc.MatchesIsolatedTarget("block:promo-a", "") {
		t.Fatal("expected MatchesIsolatedTarget to match tracked block in isolated session")
	}
	if !rexSvc.MatchesIsolatedTarget("", "sess:promo-1") {
		t.Fatal("expected MatchesIsolatedTarget to match isolated session ID")
	}
	if rexSvc.MatchesIsolatedTarget("block:other-99", "") {
		t.Fatal("expected MatchesIsolatedTarget not to match unrelated block")
	}
	if rexSvc.MatchesIsolatedTarget("", "") {
		t.Fatal("expected MatchesIsolatedTarget not to match empty block and session")
	}

	var received []string
	srv, err := startSessionIPCServerInDir(
		listenersDir,
		424242,
		"sess:promo-1",
		func(req OpenTargetRequest) bool {
			if req.Host != "" {
				return false
			}
			return rexSvc.MatchesIsolatedTarget(req.BlockID, req.SessionID)
		},
		func(rawURL string) {
			received = append(received, rawURL)
		},
	)
	if err != nil {
		t.Fatalf("startSessionIPCServerInDir failed: %v", err)
	}
	defer srv.Close()

	if !fileExists(srv.descPath) {
		t.Fatalf("expected descriptor file %s to exist", srv.descPath)
	}

	// 1. Matching URL forwards (200 OK), returns true, and triggers callback.
	matchURL := "loupe://open?block=block:promo-a&path=report.html&line=12"
	if !tryForwardURLToIsolatedSessionInDir(listenersDir, matchURL) {
		t.Fatalf("expected matching URL %q to forward to isolated listener", matchURL)
	}
	if len(received) != 1 || received[0] != matchURL {
		t.Fatalf("expected callback with %q, got %v", matchURL, received)
	}

	// 2. Non-matching URL returns false (204 No Content) and does NOT trigger callback.
	nonMatchURL := "loupe://open?block=block:other-session&path=README.md"
	if tryForwardURLToIsolatedSessionInDir(listenersDir, nonMatchURL) {
		t.Fatalf("expected non-matching URL %q not to be claimed", nonMatchURL)
	}
	if len(received) != 1 {
		t.Fatalf("expected callback not to run for non-matching URL, got %v", received)
	}

	// 3. Invalid token returns 403 Forbidden and does NOT trigger callback.
	badStatus, dialFailed, err := postToSessionIPCListener(sessionIPCDescriptor{
		PID:   424242,
		Port:  srv.port,
		Token: "wrong-token",
	}, matchURL)
	if err != nil || dialFailed {
		t.Fatalf("unexpected transport error on bad token request: err=%v dialFailed=%v", err, dialFailed)
	}
	if badStatus != http.StatusForbidden {
		t.Fatalf("expected 403 Forbidden for invalid token, got %d", badStatus)
	}
	if len(received) != 1 {
		t.Fatalf("expected callback not to run for invalid token, got %v", received)
	}

	// 4. Dead/unreachable stale descriptor file is cleaned up automatically.
	deadLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	deadPort := deadLn.Addr().(*net.TCPAddr).Port
	_ = deadLn.Close()

	stalePath := filepath.Join(listenersDir, "999999.json")
	staleBytes, err := json.Marshal(sessionIPCDescriptor{
		PID:           999999,
		Port:          deadPort,
		Token:         "dead-token",
		SessionFilter: "sess:dead",
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(stalePath, staleBytes, 0600); err != nil {
		t.Fatal(err)
	}

	if tryForwardURLToIsolatedSessionInDir(listenersDir, nonMatchURL) {
		t.Fatalf("expected non-matching URL still not to be claimed with stale descriptor present")
	}
	if fileExists(stalePath) {
		t.Fatalf("expected stale unreachable descriptor %s to be deleted automatically", stalePath)
	}
	if !fileExists(srv.descPath) {
		t.Fatalf("expected live descriptor %s to remain intact", srv.descPath)
	}

	// 5. Closing the server removes its descriptor cleanly.
	srv.Close()
	if fileExists(srv.descPath) {
		t.Fatalf("expected live descriptor %s to be removed on Close()", srv.descPath)
	}
}

func TestMainInstanceLoopbackIPC(t *testing.T) {
	descPath := filepath.Join(t.TempDir(), "main-listener.json")

	type launchCall struct {
		args       []string
		workingDir string
	}
	var received []launchCall

	srv, err := startMainIPCServerAt(descPath, 12345, func(args []string, workingDir string) {
		received = append(received, launchCall{args: args, workingDir: workingDir})
	})
	if err != nil {
		t.Fatalf("startMainIPCServerAt failed: %v", err)
	}
	defer srv.Close()

	if !fileExists(descPath) {
		t.Fatalf("expected main descriptor file %s to exist", descPath)
	}

	// 1. Forward a loupe:// deep link (as Windows Session 0 Start-Process does).
	wantArgs1 := []string{"loupe.exe", "loupe://open?block=block:abc&path=game/tools/hidden_desktop.py&line=103"}
	if !tryForwardToMainInstanceAt(descPath, wantArgs1, `D:\battle-royale`) {
		t.Fatal("expected loupe:// launch to forward to main IPC listener")
	}
	if len(received) != 1 || len(received[0].args) != 2 || received[0].args[1] != wantArgs1[1] || received[0].workingDir != `D:\battle-royale` {
		t.Fatalf("unexpected first launch payload: %+v", received)
	}

	// 2. Forward a local CLI path with workingDir, and a bare focus invocation.
	wantArgs2 := []string{"loupe.exe", "README.md:42"}
	if !tryForwardToMainInstanceAt(descPath, wantArgs2, `C:\repo`) {
		t.Fatal("expected CLI file launch to forward to main IPC listener")
	}
	if !tryForwardToMainInstanceAt(descPath, []string{"loupe.exe"}, "") {
		t.Fatal("expected bare focus launch to forward to main IPC listener")
	}
	if len(received) != 3 || received[1].args[1] != "README.md:42" || received[1].workingDir != `C:\repo` || len(received[2].args) != 1 {
		t.Fatalf("unexpected launch payloads: %+v", received)
	}

	// 3. Invalid token returns 403 Forbidden and does not invoke callback.
	badStatus, dialFailed, err := postToMainIPCListener(sessionIPCDescriptor{
		PID:   12345,
		Port:  srv.port,
		Token: "wrong-token",
	}, wantArgs1, "")
	if err != nil || dialFailed {
		t.Fatalf("unexpected transport error on bad token: err=%v dialFailed=%v", err, dialFailed)
	}
	if badStatus != http.StatusForbidden {
		t.Fatalf("expected 403 Forbidden for invalid token, got %d", badStatus)
	}
	if len(received) != 3 {
		t.Fatalf("expected callback not to run for invalid token, got %d calls", len(received))
	}

	// 4. Close() does not clobber a newer instance's descriptor.
	srv2, err := startMainIPCServerAt(descPath, 67890, func(args []string, workingDir string) {})
	if err != nil {
		t.Fatalf("second startMainIPCServerAt failed: %v", err)
	}
	defer srv2.Close()

	srv.Close()
	if !fileExists(descPath) {
		t.Fatal("closing older server must not delete newer instance descriptor")
	}
	if !tryForwardToMainInstanceAt(descPath, []string{"loupe.exe"}, "") {
		t.Fatal("expected newer server descriptor to remain reachable")
	}

	srv2.Close()
	if fileExists(descPath) {
		t.Fatalf("expected closing active server to remove descriptor %s", descPath)
	}

	// 5. Stale unreachable descriptor is cleaned up automatically.
	deadLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	deadPort := deadLn.Addr().(*net.TCPAddr).Port
	_ = deadLn.Close()

	staleBytes, err := json.Marshal(sessionIPCDescriptor{
		PID:   999999,
		Port:  deadPort,
		Token: "dead-token",
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(descPath, staleBytes, 0600); err != nil {
		t.Fatal(err)
	}
	if tryForwardToMainInstanceAt(descPath, wantArgs1, "") {
		t.Fatal("expected stale descriptor forwarding to fail")
	}
	if fileExists(descPath) {
		t.Fatalf("expected stale descriptor %s to be deleted automatically", descPath)
	}

	// 6. macOS bare launches stay on Wails SingleInstance so AppleEvent URLs aren't dropped.
	if shouldTryEarlyMainIPCForward("darwin", []string{"loupe"}) {
		t.Fatal("darwin bare launch should defer to Wails SingleInstance for AppleEvent URLs")
	}
	if !shouldTryEarlyMainIPCForward("darwin", []string{"loupe", "README.md"}) {
		t.Fatal("darwin CLI launch with args should allow early main IPC forward")
	}
	if !shouldTryEarlyMainIPCForward("windows", []string{"loupe.exe"}) {
		t.Fatal("windows bare launch should allow early main IPC forward")
	}
	if !shouldTryEarlyMainIPCForward("linux", []string{"loupe"}) {
		t.Fatal("linux bare launch should allow early main IPC forward")
	}
}

func TestExplorerTreeStatePersistence(t *testing.T) {
	tmpDir := t.TempDir()
	statePath := filepath.Join(tmpDir, "state.json")
	pinnedDir := filepath.Join(tmpDir, "pinned-project")
	if err := os.MkdirAll(pinnedDir, 0755); err != nil {
		t.Fatal(err)
	}

	// 1. Fresh FileService starts with HasSavedState=false and empty lists.
	svc1 := NewFileService(NewRootRegistry(), nil, nil, nil, nil)
	svc1.statePathOverride = statePath
	svc1.loadPersistedState()

	initial := svc1.GetExplorerTreeState()
	if initial.HasSavedState || len(initial.ExpandedDirs) != 0 || len(initial.CollapsedSessions) != 0 {
		t.Fatalf("expected empty initial tree state, got %+v", initial)
	}

	// 2. Add a manual root and save expanded dirs (local + remote, with duplicates) and collapsed sessions.
	if _, err := svc1.AddManualRoot(pinnedDir); err != nil {
		t.Fatalf("AddManualRoot failed: %v", err)
	}
	err := svc1.SaveExplorerTreeState(ExplorerTreeState{
		ExpandedDirs: []ExpandedDirEntry{
			{Host: "", Path: pinnedDir},
			{Host: "", Path: pinnedDir + string(filepath.Separator)}, // duplicate with trailing slash
			{Host: "devbox", Path: "/home/dev/app"},
			{Host: "devbox", Path: "/home/dev/app/"}, // duplicate remote with trailing slash
			{Host: "", Path: "   "},                  // empty ignored
		},
		CollapsedSessions: []string{"::session:1", "::session:1", "devbox::session:2", ""},
	})
	if err != nil {
		t.Fatalf("SaveExplorerTreeState failed: %v", err)
	}

	// 3. Reload into a brand-new FileService instance and confirm BOTH manual roots and tree state survive.
	svc2 := NewFileService(NewRootRegistry(), nil, nil, nil, nil)
	svc2.statePathOverride = statePath
	svc2.loadPersistedState()

	roots := svc2.GetManualRoots()
	if len(roots) != 1 || normalizePathForCompare(roots[0].Path) != normalizePathForCompare(pinnedDir) {
		t.Fatalf("expected manual root %q to persist alongside tree state, got %+v", pinnedDir, roots)
	}
	loaded := svc2.GetExplorerTreeState()
	if !loaded.HasSavedState {
		t.Fatal("expected HasSavedState=true after reload")
	}
	if len(loaded.ExpandedDirs) != 2 {
		t.Fatalf("expected 2 deduplicated expanded dirs, got %+v", loaded.ExpandedDirs)
	}
	if loaded.ExpandedDirs[0].Host != "" || loaded.ExpandedDirs[1].Host != "devbox" || loaded.ExpandedDirs[1].Path != "/home/dev/app" {
		t.Fatalf("unexpected expanded dirs after reload: %+v", loaded.ExpandedDirs)
	}
	if len(loaded.CollapsedSessions) != 2 || loaded.CollapsedSessions[0] != "::session:1" || loaded.CollapsedSessions[1] != "devbox::session:2" {
		t.Fatalf("unexpected collapsed sessions after reload: %+v", loaded.CollapsedSessions)
	}

	// 4. Saving an intentionally all-collapsed state preserves HasSavedState=true across restarts.
	if err := svc2.SaveExplorerTreeState(ExplorerTreeState{
		ExpandedDirs:      []ExpandedDirEntry{},
		CollapsedSessions: []string{},
	}); err != nil {
		t.Fatalf("SaveExplorerTreeState (empty) failed: %v", err)
	}
	// Adding/removing manual roots must not wipe HasTreeState.
	if err := svc2.RemoveManualRoot(pinnedDir); err != nil {
		t.Fatalf("RemoveManualRoot failed: %v", err)
	}

	svc3 := NewFileService(NewRootRegistry(), nil, nil, nil, nil)
	svc3.statePathOverride = statePath
	svc3.loadPersistedState()

	reloadedEmpty := svc3.GetExplorerTreeState()
	if !reloadedEmpty.HasSavedState || len(reloadedEmpty.ExpandedDirs) != 0 || len(reloadedEmpty.CollapsedSessions) != 0 {
		t.Fatalf("expected HasSavedState=true with empty lists after all-collapsed save, got %+v", reloadedEmpty)
	}

	// 5. Read-only mode (isolated --session) must not mutate state.json on disk.
	svc3.setReadOnly(true)
	if err := svc3.SaveExplorerTreeState(ExplorerTreeState{
		ExpandedDirs: []ExpandedDirEntry{{Host: "", Path: pinnedDir}},
	}); err != nil {
		t.Fatalf("SaveExplorerTreeState in readOnly mode failed: %v", err)
	}
	svc4 := NewFileService(NewRootRegistry(), nil, nil, nil, nil)
	svc4.statePathOverride = statePath
	svc4.loadPersistedState()
	if len(svc4.GetExplorerTreeState().ExpandedDirs) != 0 {
		t.Fatalf("expected readOnly FileService not to write state.json, got %+v", svc4.GetExplorerTreeState())
	}
}

func TestAgentIntegrationWebLinkRedirectSync(t *testing.T) {
	homeDir := t.TempDir()
	settingsSvc := NewSettingsService()
	settingsSvc.setReadOnly(true)

	agentSvc := newAgentIntegrationServiceWithHome(homeDir)
	agentSvc.setSettings(settingsSvc)

	// Default (UseWebLinkRedirect = true): installs skill & hook with HTTPS redirector & cross-machine guidance.
	st, err := agentSvc.InstallSkill("all")
	if err != nil {
		t.Fatalf("InstallSkill(all) failed: %v", err)
	}
	if !st.AgentsSkillInstalled || !st.ClaudeSkillInstalled || st.AgentsSkillOutdated || st.ClaudeSkillOutdated {
		t.Fatalf("unexpected initial skill status: %+v", st)
	}
	st, err = agentSvc.InstallClaudeSessionHook()
	if err != nil {
		t.Fatalf("InstallClaudeSessionHook failed: %v", err)
	}
	if !st.ClaudeHookInstalled || st.ClaudeHookOutdated {
		t.Fatalf("unexpected initial hook status: %+v", st)
	}

	rawSkillWeb, err := os.ReadFile(st.AgentsSkillPath)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(rawSkillWeb), loupeWebRedirectBaseURL) || !strings.Contains(string(rawSkillWeb), "&client=") {
		t.Fatalf("expected default skill to include web redirect URL and &client= guidance, got:\n%s", string(rawSkillWeb))
	}

	rawHookWeb, err := os.ReadFile(claudeHookScriptPath(homeDir))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(rawHookWeb), loupeWebRedirectBaseURL) || !strings.Contains(string(rawHookWeb), "&client=") {
		t.Fatalf("expected default hook script to include web redirect URL and &client= guidance, got:\n%s", string(rawHookWeb))
	}

	snips := agentSvc.GetSnippets()
	if !strings.Contains(snips.SkillMarkdown, loupeWebRedirectBaseURL) || !strings.Contains(snips.RexOpenExample, "rex open") {
		t.Fatalf("expected default snippets to include web redirect URL and rex open example, got %+v", snips)
	}

	// Disable UseWebLinkRedirect -> status reports outdated until SyncInstalled() switches to local-only loupe://.
	next := settingsSvc.GetSettings()
	next.UseWebLinkRedirect = false
	if _, err := settingsSvc.SaveSettings(next); err != nil {
		t.Fatalf("SaveSettings failed: %v", err)
	}

	stAfterToggle := agentSvc.GetStatus()
	if !stAfterToggle.AgentsSkillOutdated || !stAfterToggle.ClaudeSkillOutdated || !stAfterToggle.ClaudeHookOutdated {
		t.Fatalf("expected installed skills & hook to be marked outdated after disabling UseWebLinkRedirect, got %+v", stAfterToggle)
	}

	stSynced, err := agentSvc.SyncInstalled()
	if err != nil {
		t.Fatalf("SyncInstalled failed: %v", err)
	}
	if stSynced.AgentsSkillOutdated || stSynced.ClaudeSkillOutdated || stSynced.ClaudeHookOutdated {
		t.Fatalf("expected SyncInstalled to bring all installed integrations up to date, got %+v", stSynced)
	}

	rawSkillLocal, err := os.ReadFile(stSynced.AgentsSkillPath)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(rawSkillLocal), loupeWebRedirectBaseURL) {
		t.Fatal("local-only skill must not include web redirect URL when UseWebLinkRedirect is false")
	}

	rawHookLocal, err := os.ReadFile(claudeHookScriptPath(homeDir))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(rawHookLocal), loupeWebRedirectBaseURL) {
		t.Fatal("local-only hook must not include web redirect URL when UseWebLinkRedirect is false")
	}
}

func TestResolveAssetURLToTarget(t *testing.T) {
	rootDir := t.TempDir()
	imgPath := filepath.Join(rootDir, "crops", "hero shot.png")
	if err := os.MkdirAll(filepath.Dir(imgPath), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(imgPath, []byte("png"), 0o644); err != nil {
		t.Fatal(err)
	}
	subDir := filepath.Join(rootDir, "report")
	indexPath := filepath.Join(subDir, "index.html")
	if err := os.MkdirAll(subDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(indexPath, []byte("<h1>hi</h1>"), 0o644); err != nil {
		t.Fatal(err)
	}

	reg := NewRootRegistry()
	rootID := reg.RegisterRoot(rootDir)
	rs := NewRexService(reg, nil, nil)
	rs.mu.Lock()
	rs.state.Hosts = []RexHost{
		{ID: "h1", Label: "workstation", Enabled: true, Connected: true},
	}
	rs.mu.Unlock()

	fsSvc := &FileService{
		registry: reg,
		rex:      rs,
	}

	// 1. Local asset URL with origin, encoded spaces, cache-bust query, and hash
	localURL := "http://wails.localhost/__local__/" + rootID + "/crops/hero%20shot.png?v=123#zoom"
	gotLocal, err := fsSvc.ResolveAssetURLToTarget(localURL)
	if err != nil {
		t.Fatalf("ResolveAssetURLToTarget(local) failed: %v", err)
	}
	if gotLocal.Host != "" || gotLocal.Path != imgPath || gotLocal.RootPath != rootDir {
		t.Fatalf("unexpected local target: %+v (want path=%q root=%q)", gotLocal, imgPath, rootDir)
	}

	// 2. Local directory URL resolves to index.html
	dirURL := "/__local__/" + rootID + "/report/"
	gotDir, err := fsSvc.ResolveAssetURLToTarget(dirURL)
	if err != nil {
		t.Fatalf("ResolveAssetURLToTarget(dir) failed: %v", err)
	}
	if gotDir.Path != indexPath {
		t.Fatalf("expected dir target to resolve to %q, got %q", indexPath, gotDir.Path)
	}

	// 3. Traversal outside registered root must fail
	if _, err := fsSvc.ResolveAssetURLToTarget("/__local__/" + rootID + "/../outside.txt"); err == nil {
		t.Fatal("expected traversal outside registered root to fail")
	}

	// 4. Remote asset URL with spaces and cache-bust query
	remoteURL := "http://wails.localhost/__remote__/workstation/home/dev/my%20shots/frame.png?v=42"
	gotRemote, err := fsSvc.ResolveAssetURLToTarget(remoteURL)
	if err != nil {
		t.Fatalf("ResolveAssetURLToTarget(remote) failed: %v", err)
	}
	if gotRemote.Host != "workstation" || gotRemote.Path != "/home/dev/my shots/frame.png" {
		t.Fatalf("unexpected remote target: %+v", gotRemote)
	}

	// 5. Direct rex:// URI
	gotRex, err := fsSvc.ResolveAssetURLToTarget("rex://workstation/home/dev/report.html#top")
	if err != nil {
		t.Fatalf("ResolveAssetURLToTarget(rex) failed: %v", err)
	}
	if gotRex.Host != "workstation" || gotRex.Path != "/home/dev/report.html" {
		t.Fatalf("unexpected rex:// target: %+v", gotRex)
	}

	// 6. Direct file:// URI
	gotFile, err := fsSvc.ResolveAssetURLToTarget(pathToFileURI(imgPath) + "#top")
	if err != nil {
		t.Fatalf("ResolveAssetURLToTarget(file) failed: %v", err)
	}
	if gotFile.Host != "" || gotFile.Path != imgPath {
		t.Fatalf("unexpected file:// target: %+v (want %q)", gotFile, imgPath)
	}

	// 7. External HTTP/data URLs must be rejected
	for _, bad := range []string{"https://example.com/a.png", "mailto:test@example.com", "data:image/png;base64,AAA"} {
		if _, err := fsSvc.ResolveAssetURLToTarget(bad); err == nil {
			t.Fatalf("expected error for non-tab URL %q", bad)
		}
	}
}
