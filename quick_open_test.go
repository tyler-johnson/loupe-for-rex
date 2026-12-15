package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestSearchFilesVSCodePathAndFuzzyMatching(t *testing.T) {
	tmpDir := t.TempDir()
	repoRoot := filepath.Join(tmpDir, "deaddrop")
	gameDir := filepath.Join(repoRoot, "game")
	capturesDir := filepath.Join(gameDir, "_captures")
	heroDir := filepath.Join(capturesDir, "2026-12-14", "godot-devlog-hero")
	targetFile := filepath.Join(heroDir, "main_wood_it1.png")

	filesToCreate := []string{
		targetFile,
		filepath.Join(repoRoot, "frontend", "src", "QuickOpenModal.tsx"),
		filepath.Join(repoRoot, "frontend", "src", "quotes", "other.ts"),
		filepath.Join(repoRoot, "modules", "a", "in", "unrelated.txt"),
		filepath.Join(repoRoot, "docs", "my design doc.md"),
	}
	for _, f := range filesToCreate {
		if err := os.MkdirAll(filepath.Dir(f), 0o755); err != nil {
			t.Fatalf("mkdir %s: %v", f, err)
		}
		if err := os.WriteFile(f, []byte("test"), 0o644); err != nil {
			t.Fatalf("write %s: %v", f, err)
		}
	}

	fsSvc := NewFileService(NewRootRegistry(), nil, nil, nil, NewSettingsService())

	// 1. Exact path when root is repo root, game/, or game/_captures/
	const fullRelQuery = "game/_captures/2026-12-14/godot-devlog-hero/main_wood_it1.png"
	rootCases := []struct {
		name  string
		roots []string
	}{
		{"repo-root", []string{repoRoot}},
		{"game-subdir-root", []string{gameDir}},
		{"captures-subdir-root", []string{capturesDir}},
		{"overlapping-roots", []string{repoRoot, gameDir, capturesDir}},
	}
	for _, tc := range rootCases {
		t.Run(tc.name, func(t *testing.T) {
			res, err := fsSvc.SearchFiles(tc.roots, fullRelQuery, true, 60)
			if err != nil {
				t.Fatalf("SearchFiles failed: %v", err)
			}
			if len(res) == 0 {
				t.Fatalf("expected match for %q under %v, got none", fullRelQuery, tc.roots)
			}
			if normalizePathForCompare(res[0].Path) != normalizePathForCompare(targetFile) {
				t.Fatalf("expected top match %s, got %s", targetFile, res[0].Path)
			}
			// Overlapping roots must deduplicate identical files.
			if len(res) != 1 {
				t.Fatalf("expected deduplicated single match, got %d: %+v", len(res), res)
			}
		})
	}

	// 2. Query normalization: backslashes, @prefix, ./prefix, quotes, :line:col, absolute path, partial path, multi-term
	queryVariants := []string{
		`game\_captures\2026-12-14\godot-devlog-hero\main_wood_it1.png`,
		`@game/_captures/2026-12-14/godot-devlog-hero/main_wood_it1.png`,
		`./game/_captures/2026-12-14/godot-devlog-hero/main_wood_it1.png`,
		`"game/_captures/2026-12-14/godot-devlog-hero/main_wood_it1.png"`,
		`game/_captures/2026-12-14/godot-devlog-hero/main_wood_it1.png:12:4`,
		targetFile,
		`game/_captures/2026-12-14/wood`,
		`devlog main_wood`,
		`game captures hero png`,
	}
	for _, q := range queryVariants {
		res, err := fsSvc.SearchFiles([]string{gameDir}, q, true, 60)
		if err != nil {
			t.Fatalf("SearchFiles(%q) error: %v", q, err)
		}
		if len(res) == 0 || normalizePathForCompare(res[0].Path) != normalizePathForCompare(targetFile) {
			t.Fatalf("SearchFiles(%q) under gameDir: expected top match %s, got %+v", q, targetFile, res)
		}
	}

	// 3. CamelCase boundary ranking ("qo" prefers QuickOpenModal.tsx over quotes/other.ts)
	qoRes, err := fsSvc.SearchFiles([]string{repoRoot}, "qo", true, 60)
	if err != nil {
		t.Fatalf("SearchFiles(qo) error: %v", err)
	}
	if len(qoRes) < 2 || qoRes[0].Name != "QuickOpenModal.tsx" {
		t.Fatalf("expected QuickOpenModal.tsx ranked #1 for 'qo', got %+v", qoRes)
	}

	// 4. Filename boundary ranking ("main" prefers main_wood_it1.png over modules/a/in/unrelated.txt)
	mainRes, err := fsSvc.SearchFiles([]string{repoRoot}, "main", true, 60)
	if err != nil {
		t.Fatalf("SearchFiles(main) error: %v", err)
	}
	if len(mainRes) == 0 || mainRes[0].Name != "main_wood_it1.png" {
		t.Fatalf("expected main_wood_it1.png ranked #1 for 'main', got %+v", mainRes)
	}

	// 5. Files with literal spaces in filename still match.
	spaceRes, err := fsSvc.SearchFiles([]string{repoRoot}, "my design doc", true, 60)
	if err != nil {
		t.Fatalf("SearchFiles(my design doc) error: %v", err)
	}
	if len(spaceRes) == 0 || spaceRes[0].Name != "my design doc.md" {
		t.Fatalf("expected 'my design doc.md' to match, got %+v", spaceRes)
	}
}

func TestSearchFilesDirectExactPathInGitIgnoredDir(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}

	repoRoot := t.TempDir()
	cmd := exec.Command("git", "-C", repoRoot, "init")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git init failed: %v (%s)", err, string(out))
	}

	if err := os.WriteFile(filepath.Join(repoRoot, ".gitignore"), []byte("game/_captures/\n"), 0o644); err != nil {
		t.Fatalf("write .gitignore: %v", err)
	}
	trackedFile := filepath.Join(repoRoot, "game", "main.go")
	ignoredFile := filepath.Join(repoRoot, "game", "_captures", "2026-12-14", "godot-devlog-hero", "main_wood_it1.png")
	for _, f := range []string{trackedFile, ignoredFile} {
		if err := os.MkdirAll(filepath.Dir(f), 0o755); err != nil {
			t.Fatalf("mkdir: %v", err)
		}
		if err := os.WriteFile(f, []byte("ok"), 0o644); err != nil {
			t.Fatalf("write: %v", err)
		}
	}

	fsSvc := NewFileService(NewRootRegistry(), nil, nil, nil, NewSettingsService())

	// Empty query with showIgnored=false still hides gitignored files.
	emptyRes, err := fsSvc.SearchFiles([]string{repoRoot}, "", false, 60)
	if err != nil {
		t.Fatalf("SearchFiles empty: %v", err)
	}
	for _, item := range emptyRes {
		if item.Name == "main_wood_it1.png" {
			t.Fatalf("expected gitignored file hidden on empty query, got %+v", item)
		}
	}

	// Explicitly typing/pasting the exact path still resolves the file directly.
	exactRes, err := fsSvc.SearchFiles([]string{repoRoot}, "game/_captures/2026-12-14/godot-devlog-hero/main_wood_it1.png", false, 60)
	if err != nil {
		t.Fatalf("SearchFiles exact: %v", err)
	}
	if len(exactRes) == 0 || normalizePathForCompare(exactRes[0].Path) != normalizePathForCompare(ignoredFile) {
		t.Fatalf("expected explicit exact path to resolve %s, got %+v", ignoredFile, exactRes)
	}
}

func TestQuickOpenCacheInvalidationAndConcurrency(t *testing.T) {
	root := t.TempDir()
	for i := 0; i < 8; i++ {
		dir := filepath.Join(root, "dir"+string(rune('a'+i)), "nested")
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatalf("mkdir: %v", err)
		}
		for j := 0; j < 20; j++ {
			name := filepath.Join(dir, "file_"+string(rune('a'+i))+"_"+string(rune('a'+j))+".txt")
			if err := os.WriteFile(name, []byte("x"), 0o644); err != nil {
				t.Fatalf("write: %v", err)
			}
		}
	}

	fsSvc := NewFileService(NewRootRegistry(), nil, nil, nil, NewSettingsService())

	// Concurrent cold searches must all succeed and share the in-flight scan cleanly.
	errCh := make(chan error, 8)
	for g := 0; g < 8; g++ {
		go func() {
			res, err := fsSvc.SearchFiles([]string{root}, "file_h_t.txt", true, 60)
			if err != nil {
				errCh <- err
				return
			}
			if len(res) == 0 || res[0].Name != "file_h_t.txt" {
				errCh <- os.ErrNotExist
				return
			}
			errCh <- nil
		}()
	}
	for g := 0; g < 8; g++ {
		if err := <-errCh; err != nil {
			t.Fatalf("concurrent SearchFiles failed: %v", err)
		}
	}

	// CreateFile invalidates the cache so the new file is immediately searchable.
	if _, err := fsSvc.CreateFile(root, "freshly_created_note.md"); err != nil {
		t.Fatalf("CreateFile failed: %v", err)
	}
	res, err := fsSvc.SearchFiles([]string{root}, "freshly_created_note", true, 60)
	if err != nil {
		t.Fatalf("SearchFiles after CreateFile failed: %v", err)
	}
	if len(res) == 0 || res[0].Name != "freshly_created_note.md" {
		t.Fatalf("expected newly created file immediately searchable, got %+v", res)
	}

	// RenamePath invalidates the cache.
	oldPath := filepath.Join(root, "freshly_created_note.md")
	newPath, err := fsSvc.RenamePath(oldPath, "renamed_note.md")
	if err != nil {
		t.Fatalf("RenamePath failed: %v", err)
	}
	res, err = fsSvc.SearchFiles([]string{root}, "renamed_note", true, 60)
	if err != nil || len(res) == 0 || res[0].Name != "renamed_note.md" {
		t.Fatalf("expected renamed file immediately searchable, got %+v (err=%v)", res, err)
	}

	// DeletePath invalidates the cache.
	if err := fsSvc.DeletePath(newPath); err != nil {
		t.Fatalf("DeletePath failed: %v", err)
	}
	res, err = fsSvc.SearchFiles([]string{root}, "renamed_note", true, 60)
	if err != nil || len(res) != 0 {
		t.Fatalf("expected deleted file gone from search, got %+v (err=%v)", res, err)
	}
}
