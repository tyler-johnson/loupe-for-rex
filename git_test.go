package main

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func runTestGit(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(),
		"GIT_AUTHOR_NAME=Loupe Test",
		"GIT_AUTHOR_EMAIL=test@loupe.dev",
		"GIT_COMMITTER_NAME=Loupe Test",
		"GIT_COMMITTER_EMAIL=test@loupe.dev",
		"GIT_TERMINAL_PROMPT=0",
	)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v failed in %s: %v\n%s", args, dir, err, string(out))
	}
	return strings.TrimSpace(string(out))
}

func writeTestFile(t *testing.T, path string, data []byte) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, data, 0644); err != nil {
		t.Fatal(err)
	}
}

func TestGitServiceEmptyRepoAndModes(t *testing.T) {
	repoDir := t.TempDir()
	runTestGit(t, repoDir, "init", "-b", "main")

	reg := NewRootRegistry()
	gs := NewGitService(reg, nil)

	// 1. Initial empty repo (no HEAD) with one staged and one untracked file.
	writeTestFile(t, filepath.Join(repoDir, "README.md"), []byte("# Hello\nLine 2\n"))
	runTestGit(t, repoDir, "add", "README.md")
	writeTestFile(t, filepath.Join(repoDir, "notes.txt"), []byte("untracked\n"))

	initial, err := gs.GetGitChanges(repoDir, "working", "")
	if err != nil {
		t.Fatalf("GetGitChanges(empty repo) failed: %v", err)
	}
	if !initial.IsRepo || initial.HasHead || initial.IsWorktree {
		t.Fatalf("unexpected empty repo metadata: %+v", initial)
	}
	if len(initial.Files) != 2 {
		t.Fatalf("expected 2 files in empty repo, got %d: %+v", len(initial.Files), initial.Files)
	}

	stagedInitial, err := gs.GetGitChanges(repoDir, "staged", "")
	if err != nil {
		t.Fatalf("GetGitChanges(empty staged) failed: %v", err)
	}
	if len(stagedInitial.Files) != 1 || stagedInitial.Files[0].RelPath != "README.md" || stagedInitial.Files[0].Status != "A" {
		t.Fatalf("expected only staged README.md, got %+v", stagedInitial.Files)
	}

	// 2. Make initial commit with HTML, CSS, rename target, delete target, and text file.
	writeTestFile(t, filepath.Join(repoDir, "site", "index.html"), []byte("<html><link rel=\"stylesheet\" href=\"style.css\"><h1>Old</h1></html>"))
	writeTestFile(t, filepath.Join(repoDir, "site", "style.css"), []byte("body { color: red; }\n"))
	writeTestFile(t, filepath.Join(repoDir, "old_name.txt"), []byte("line 1\nline 2\nline 3\n"))
	writeTestFile(t, filepath.Join(repoDir, "delete_me.txt"), []byte("goodbye\n"))
	writeTestFile(t, filepath.Join(repoDir, "app.go"), []byte("package app\n\nfunc Hello() string { return \"old\" }\n"))
	runTestGit(t, repoDir, "add", ".")
	runTestGit(t, repoDir, "commit", "-m", "initial commit")

	// Modify working tree:
	// - Stage a rename (old_name.txt -> new_name.txt) + modify content
	// - Stage a change to app.go, then make an additional unstaged change to app.go
	// - Delete delete_me.txt (unstaged)
	// - Modify site/index.html (unstaged)
	// - Add untracked file fresh.md
	runTestGit(t, repoDir, "mv", "old_name.txt", "new_name.txt")
	writeTestFile(t, filepath.Join(repoDir, "app.go"), []byte("package app\n\nfunc Hello() string { return \"staged\" }\n"))
	runTestGit(t, repoDir, "add", "app.go")
	writeTestFile(t, filepath.Join(repoDir, "app.go"), []byte("package app\n\nfunc Hello() string { return \"working\" }\n"))
	if err := os.Remove(filepath.Join(repoDir, "delete_me.txt")); err != nil {
		t.Fatal(err)
	}
	writeTestFile(t, filepath.Join(repoDir, "site", "index.html"), []byte("<html><link rel=\"stylesheet\" href=\"style.css\"><h1>New</h1></html>"))
	writeTestFile(t, filepath.Join(repoDir, "fresh.md"), []byte("# Fresh\n"))

	// Working mode vs HEAD
	working, err := gs.GetGitChanges(repoDir, "working", "")
	if err != nil {
		t.Fatalf("GetGitChanges(working) failed: %v", err)
	}
	if !working.IsRepo || !working.HasHead || working.Branch != "main" {
		t.Fatalf("unexpected working metadata: %+v", working)
	}
	byRel := make(map[string]GitChangedFile, len(working.Files))
	for _, f := range working.Files {
		byRel[f.RelPath] = f
	}
	if f, ok := byRel["new_name.txt"]; !ok || f.Status != "R" || f.OldRelPath != "old_name.txt" {
		t.Fatalf("expected rename new_name.txt <- old_name.txt, got %+v", f)
	}
	if f, ok := byRel["delete_me.txt"]; !ok || f.Status != "D" {
		t.Fatalf("expected deleted delete_me.txt, got %+v", f)
	}
	if f, ok := byRel["fresh.md"]; !ok || f.Status != "?" || f.Added != 1 {
		t.Fatalf("expected untracked fresh.md (+1), got %+v", f)
	}
	if f, ok := byRel["app.go"]; !ok || f.Status != "M" || !f.Staged || !f.Unstaged {
		t.Fatalf("expected app.go staged+unstaged, got %+v", f)
	}

	// Staged mode vs HEAD
	staged, err := gs.GetGitChanges(repoDir, "staged", "")
	if err != nil {
		t.Fatalf("GetGitChanges(staged) failed: %v", err)
	}
	stagedByRel := make(map[string]GitChangedFile, len(staged.Files))
	for _, f := range staged.Files {
		stagedByRel[f.RelPath] = f
	}
	if len(staged.Files) != 2 || stagedByRel["app.go"].Status != "M" || stagedByRel["new_name.txt"].Status != "R" {
		t.Fatalf("expected 2 staged files (app.go, new_name.txt), got %+v", staged.Files)
	}

	// Diff content for app.go in working vs staged modes
	workDiff, err := gs.GetGitFileDiffContent(repoDir, filepath.Join(repoDir, "app.go"), "working", "")
	if err != nil {
		t.Fatalf("GetGitFileDiffContent(working) failed: %v", err)
	}
	if !strings.Contains(workDiff.OriginalContent, `"old"`) || !strings.Contains(workDiff.ModifiedContent, `"working"`) || workDiff.ReadOnlyModified {
		t.Fatalf("unexpected working diff content: %+v", workDiff)
	}

	stagedDiff, err := gs.GetGitFileDiffContent(repoDir, filepath.Join(repoDir, "app.go"), "staged", "")
	if err != nil {
		t.Fatalf("GetGitFileDiffContent(staged) failed: %v", err)
	}
	if !strings.Contains(stagedDiff.OriginalContent, `"old"`) || !strings.Contains(stagedDiff.ModifiedContent, `"staged"`) || !stagedDiff.ReadOnlyModified {
		t.Fatalf("unexpected staged diff content: %+v", stagedDiff)
	}

	// Diff content for renamed file resolves original content from old_name.txt
	renameDiff, err := gs.GetGitFileDiffContent(repoDir, filepath.Join(repoDir, "new_name.txt"), "working", "")
	if err != nil {
		t.Fatalf("GetGitFileDiffContent(rename) failed: %v", err)
	}
	if renameDiff.OldRelPath != "old_name.txt" || !renameDiff.OriginalExists || !strings.Contains(renameDiff.OriginalContent, "line 2") {
		t.Fatalf("expected renamed file to load original blob from old_name.txt, got %+v", renameDiff)
	}

	// Diff content for deleted file marks ModifiedExists=false and ReadOnlyModified=true
	delDiff, err := gs.GetGitFileDiffContent(repoDir, filepath.Join(repoDir, "delete_me.txt"), "working", "")
	if err != nil {
		t.Fatalf("GetGitFileDiffContent(deleted) failed: %v", err)
	}
	if !delDiff.OriginalExists || delDiff.ModifiedExists || !delDiff.ReadOnlyModified || !strings.Contains(delDiff.OriginalContent, "goodbye") {
		t.Fatalf("unexpected deleted diff content: %+v", delDiff)
	}
}

func TestGitServiceWorktreeBranchMergeBase(t *testing.T) {
	parentDir := t.TempDir()
	mainRepo := filepath.Join(parentDir, "main-repo")
	wtDir := filepath.Join(parentDir, "feature-wt")
	if err := os.MkdirAll(mainRepo, 0755); err != nil {
		t.Fatal(err)
	}

	runTestGit(t, mainRepo, "init", "-b", "main")
	writeTestFile(t, filepath.Join(mainRepo, "shared.txt"), []byte("base\n"))
	writeTestFile(t, filepath.Join(mainRepo, "main_only.txt"), []byte("v1\n"))
	runTestGit(t, mainRepo, "add", ".")
	runTestGit(t, mainRepo, "commit", "-m", "base commit")

	// Create a linked git worktree on branch feature/review
	runTestGit(t, mainRepo, "worktree", "add", "-b", "feature/review", wtDir, "main")

	// Advance `main` with an unrelated commit AFTER the worktree branched off.
	writeTestFile(t, filepath.Join(mainRepo, "main_only.txt"), []byte("v2 on main\n"))
	runTestGit(t, mainRepo, "add", "main_only.txt")
	runTestGit(t, mainRepo, "commit", "-m", "unrelated commit on main")

	// Inside the worktree: make a committed edit, an uncommitted edit, and an untracked file.
	writeTestFile(t, filepath.Join(wtDir, "shared.txt"), []byte("base\ncommitted in worktree\n"))
	runTestGit(t, wtDir, "add", "shared.txt")
	runTestGit(t, wtDir, "commit", "-m", "worktree commit")

	writeTestFile(t, filepath.Join(wtDir, "shared.txt"), []byte("base\ncommitted in worktree\nunstaged line\n"))
	writeTestFile(t, filepath.Join(wtDir, "draft.md"), []byte("# Worktree Draft\n"))

	reg := NewRootRegistry()
	gs := NewGitService(reg, nil)

	res, err := gs.GetGitChanges(wtDir, "branch", "")
	if err != nil {
		t.Fatalf("GetGitChanges(worktree branch) failed: %v", err)
	}
	if !res.IsRepo || !res.IsWorktree {
		t.Fatalf("expected IsRepo=true and IsWorktree=true, got %+v", res)
	}
	if res.Branch != "feature/review" {
		t.Fatalf("expected branch feature/review, got %q", res.Branch)
	}
	if res.DefaultBaseRef != "main" || res.ActiveBaseRef != "main" {
		t.Fatalf("expected base ref main, got default=%q active=%q", res.DefaultBaseRef, res.ActiveBaseRef)
	}

	byRel := make(map[string]GitChangedFile, len(res.Files))
	for _, f := range res.Files {
		byRel[f.RelPath] = f
	}
	if _, hasMainOnly := byRel["main_only.txt"]; hasMainOnly {
		t.Fatalf("unrelated commit from main leaked into worktree merge-base diff: %+v", res.Files)
	}
	if f, ok := byRel["shared.txt"]; !ok || f.Status != "M" || f.Added != 2 {
		t.Fatalf("expected shared.txt (+2 lines across committed+unstaged), got %+v", f)
	}
	if f, ok := byRel["draft.md"]; !ok || f.Status != "?" {
		t.Fatalf("expected untracked draft.md, got %+v", f)
	}

	// Verify file diff content compares against merge-base ("base\n") and working tree (3 lines).
	diffContent, err := gs.GetGitFileDiffContent(wtDir, filepath.Join(wtDir, "shared.txt"), "branch", "main")
	if err != nil {
		t.Fatalf("GetGitFileDiffContent(worktree branch) failed: %v", err)
	}
	if diffContent.OriginalContent != "base\n" {
		t.Fatalf("expected merge-base original 'base\\n', got %q", diffContent.OriginalContent)
	}
	if !strings.Contains(diffContent.ModifiedContent, "committed in worktree") || !strings.Contains(diffContent.ModifiedContent, "unstaged line") {
		t.Fatalf("unexpected worktree modified content: %q", diffContent.ModifiedContent)
	}
}

func TestGitAssetMiddlewareServingAndSecurity(t *testing.T) {
	repoDir := t.TempDir()
	runTestGit(t, repoDir, "init", "-b", "feature/ui")

	// Minimal 1x1 PNG header bytes
	pngBytes := []byte{0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00}
	writeTestFile(t, filepath.Join(repoDir, "site", "index.html"), []byte("<!doctype html><link rel=\"stylesheet\" href=\"assets/app.css\"><img src=\"assets/logo.png\"><h1>V1</h1>"))
	writeTestFile(t, filepath.Join(repoDir, "site", "assets", "app.css"), []byte("h1 { color: green; }"))
	writeTestFile(t, filepath.Join(repoDir, "site", "assets", "logo.png"), pngBytes)
	runTestGit(t, repoDir, "add", ".")
	runTestGit(t, repoDir, "commit", "-m", "v1 site")

	// Overwrite working files and stage a different CSS version.
	writeTestFile(t, filepath.Join(repoDir, "site", "index.html"), []byte("<h1>V2 Working</h1>"))
	writeTestFile(t, filepath.Join(repoDir, "site", "assets", "app.css"), []byte("h1 { color: purple; }"))
	runTestGit(t, repoDir, "add", "site/assets/app.css")
	writeTestFile(t, filepath.Join(repoDir, "site", "assets", "app.css"), []byte("h1 { color: blue; }"))

	reg := NewRootRegistry()
	gs := NewGitService(reg, nil)
	diffInfo, err := gs.GetGitFileDiffContent(repoDir, filepath.Join(repoDir, "site", "index.html"), "working", "")
	if err != nil {
		t.Fatalf("GetGitFileDiffContent failed: %v", err)
	}
	if !strings.HasPrefix(diffInfo.BaseAssetURL, "/__git__/") {
		t.Fatalf("expected /__git__/ BaseAssetURL, got %q", diffInfo.BaseAssetURL)
	}

	mw := LocalAssetMiddleware(reg, nil, nil)
	handler := mw(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusTeapot)
	}))

	// 1. Serves historical HTML from commit SHA with Cache-Control: no-store
	req := httptest.NewRequest(http.MethodGet, diffInfo.BaseAssetURL, nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for historical HTML, got %d (%s)", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "<h1>V1</h1>") {
		t.Fatalf("expected historical V1 HTML, got %q", rec.Body.String())
	}
	if ct := rec.Header().Get("Content-Type"); !strings.Contains(ct, "text/html") {
		t.Fatalf("expected text/html Content-Type, got %q", ct)
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("expected Cache-Control: no-store, got %q", cc)
	}

	// 2. Serves relative CSS & PNG assets resolved against BaseAssetURL
	baseParsed, _ := url.Parse(diffInfo.BaseAssetURL)
	cssURL := baseParsed.ResolveReference(&url.URL{Path: "assets/app.css"}).String()
	cssRec := httptest.NewRecorder()
	handler.ServeHTTP(cssRec, httptest.NewRequest(http.MethodGet, cssURL, nil))
	if cssRec.Code != http.StatusOK || !strings.Contains(cssRec.Body.String(), "color: green") {
		t.Fatalf("expected historical CSS (green), got %d %q", cssRec.Code, cssRec.Body.String())
	}
	if ct := cssRec.Header().Get("Content-Type"); !strings.Contains(ct, "text/css") {
		t.Fatalf("expected text/css, got %q", ct)
	}

	pngURL := baseParsed.ResolveReference(&url.URL{Path: "assets/logo.png"}).String()
	pngRec := httptest.NewRecorder()
	handler.ServeHTTP(pngRec, httptest.NewRequest(http.MethodGet, pngURL, nil))
	if pngRec.Code != http.StatusOK || pngRec.Header().Get("Content-Type") != "image/png" {
		t.Fatalf("expected historical PNG 200 image/png, got %d %q", pngRec.Code, pngRec.Header().Get("Content-Type"))
	}

	// 3. Serves ref containing a slash (`feature/ui` encoded as `feature%2Fui`)
	rootID := reg.RegisterRoot(repoDir)
	slashRefURL := formatGitAssetURL(rootID, "feature/ui", "site/assets/app.css")
	slashRec := httptest.NewRecorder()
	handler.ServeHTTP(slashRec, httptest.NewRequest(http.MethodGet, slashRefURL, nil))
	if slashRec.Code != http.StatusOK || !strings.Contains(slashRec.Body.String(), "color: green") {
		t.Fatalf("expected slash-ref CSS 200, got %d %q (url=%s)", slashRec.Code, slashRec.Body.String(), slashRefURL)
	}

	// 4. Serves `:staged` index version (purple, not green or blue)
	stagedURL := formatGitAssetURL(rootID, gitStagedRef, "site/assets/app.css")
	stagedRec := httptest.NewRecorder()
	handler.ServeHTTP(stagedRec, httptest.NewRequest(http.MethodGet, stagedURL, nil))
	if stagedRec.Code != http.StatusOK || !strings.Contains(stagedRec.Body.String(), "color: purple") {
		t.Fatalf("expected staged CSS (purple), got %d %q", stagedRec.Code, stagedRec.Body.String())
	}

	// 5. Blocks traversal, encoded traversal, flag-injection refs, and unknown roots
	blockedCases := []struct {
		rawURL   string
		wantCode int
	}{
		{"/__git__/" + rootID + "/HEAD/../secret.txt", http.StatusForbidden},
		{"/__git__/" + rootID + "/HEAD/%2e%2e/secret.txt", http.StatusForbidden},
		{"/__git__/" + rootID + "/--help/site/index.html", http.StatusForbidden},
		{"/__git__/unknownroot/HEAD/site/index.html", http.StatusNotFound},
	}
	for _, tc := range blockedCases {
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, tc.rawURL, nil))
		if rec.Code != tc.wantCode {
			t.Fatalf("for %q expected %d, got %d", tc.rawURL, tc.wantCode, rec.Code)
		}
	}
}

func TestParseAndResolveDiffAndChangesDeepLinks(t *testing.T) {
	// 1. Open file in diff mode with explicit base ref
	req, err := ParseLoupeURL("loupe://open?block=blk-wt&path=src/app.ts&mode=diff&base=main")
	if err != nil {
		t.Fatalf("ParseLoupeURL(diff) failed: %v", err)
	}
	if req.Action != "" || req.Mode != "diff" || req.Base != "main" || req.Path != "src/app.ts" || req.BlockID != "blk-wt" {
		t.Fatalf("unexpected parsed diff request: %+v", req)
	}

	// 2. Open file with &base=origin/main and omitted mode auto-defaults to mode=diff
	autoDiff, err := ParseLoupeURL("loupe://open?path=docs/plan.md&base=origin/main")
	if err != nil {
		t.Fatalf("ParseLoupeURL(base only) failed: %v", err)
	}
	if autoDiff.Mode != "diff" || autoDiff.Base != "origin/main" {
		t.Fatalf("expected auto mode=diff with base=origin/main, got %+v", autoDiff)
	}

	// 3. Open Markdown file in rich-diff mode
	richDiff, err := ParseLoupeURL("loupe://open?path=docs/spec.md&mode=rich-diff&base=staged")
	if err != nil {
		t.Fatalf("ParseLoupeURL(rich-diff) failed: %v", err)
	}
	if richDiff.Mode != "rich-diff" || richDiff.Base != "staged" {
		t.Fatalf("unexpected rich-diff request: %+v", richDiff)
	}

	// 4. Open changes view without path, resolved via Rex block CWD
	changesReq, err := ParseLoupeURL("loupe://changes?block=blk-wt&base=main")
	if err != nil {
		t.Fatalf("ParseLoupeURL(changes) failed: %v", err)
	}
	if changesReq.Action != "changes" || changesReq.Base != "main" || changesReq.Path != "" || changesReq.BlockID != "blk-wt" {
		t.Fatalf("unexpected changes request: %+v", changesReq)
	}

	wtDir := t.TempDir()
	reg := NewRootRegistry()
	rs := NewRexService(reg, nil, nil)
	rs.mu.Lock()
	rs.state.Sessions = []RexSession{
		{
			Host:      "",
			SessionID: "sess-1",
			Blocks: []RexBlock{
				{Host: "", BlockID: "blk-wt", CWD: wtDir},
			},
			Roots: []RexRoot{
				{Host: "", SessionID: "sess-1", BlockID: "blk-wt", Path: wtDir},
			},
		},
	}
	rs.mu.Unlock()

	resolved := ResolveOpenTarget(changesReq, rs)
	if resolved.Action != "changes" || resolved.Base != "main" || resolved.RootPath != wtDir || resolved.Path != wtDir {
		t.Fatalf("unexpected resolved changes target: %+v", resolved)
	}

	// 5. Web redirector URL preserves action=changes and base=main
	webURL, ok := buildWebRedirectURLFromLoupeURL("loupe://changes?block=blk-wt&base=main")
	if !ok || !strings.Contains(webURL, "action=changes") || !strings.Contains(webURL, "base=main") {
		t.Fatalf("unexpected web redirect URL for changes: ok=%v url=%q", ok, webURL)
	}
}
