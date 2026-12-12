package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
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
	fsSvc := NewFileService(reg, nil, nil, nil)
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
	fsSvc := NewFileService(reg, nil, nil, nil)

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

	// Hidden entries excluded
	entries, err := parseRemoteListDir(raw, "/home/user/project", false)
	if err != nil {
		t.Fatalf("parseRemoteListDir failed: %v", err)
	}
	if len(entries) != 4 {
		t.Fatalf("expected 4 visible entries, got %d: %+v", len(entries), entries)
	}
	// Directories first, case-insensitive alphabetical
	wantOrder := []struct {
		name  string
		isDir bool
		path  string
	}{
		{"assets", true, "/home/user/project/assets"},
		{"src", true, "/home/user/project/src"},
		{"app.go", false, "/home/user/project/app.go"},
		{"README.md", false, "/home/user/project/README.md"},
	}
	for i, w := range wantOrder {
		if entries[i].Name != w.name || entries[i].IsDir != w.isDir || entries[i].Path != w.path {
			t.Fatalf("entry[%d] = %+v, want %+v", i, entries[i], w)
		}
	}

	// Hidden entries included
	allEntries, err := parseRemoteListDir(raw, "/home/user/project", true)
	if err != nil {
		t.Fatalf("parseRemoteListDir(showHidden=true) failed: %v", err)
	}
	if len(allEntries) != 7 {
		t.Fatalf("expected 7 entries with showHidden=true, got %d", len(allEntries))
	}
	if !allEntries[0].IsDir || allEntries[0].Name != ".git" || !allEntries[0].IsHidden {
		t.Fatalf("expected .git first when showHidden=true, got %+v", allEntries[0])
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
	fsSvc := NewFileService(reg, nil, rexSvc, cache)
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
