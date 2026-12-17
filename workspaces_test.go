package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestCanonicalWorkspaceIDAndNormalization(t *testing.T) {
	tmp := t.TempDir()
	projDir := filepath.Join(tmp, "DeadDrop")
	if err := os.MkdirAll(projDir, 0755); err != nil {
		t.Fatal(err)
	}

	scope, err := NormalizeWorkspaceScope(WorkspaceScope{Kind: "folder", Path: projDir + string(filepath.Separator)})
	if err != nil {
		t.Fatalf("NormalizeWorkspaceScope local folder failed: %v", err)
	}
	id1 := CanonicalWorkspaceID(scope)
	id2 := CanonicalWorkspaceID(WorkspaceScope{Kind: "folder", Path: projDir})
	if id1 == "" || id1 != id2 {
		t.Fatalf("expected stable canonical folder ID, got %q vs %q", id1, id2)
	}

	remoteScope, err := NormalizeWorkspaceScope(WorkspaceScope{Kind: "folder", Host: "linux-devbox", Path: "/home/tyler/app/"})
	if err != nil {
		t.Fatalf("NormalizeWorkspaceScope remote folder failed: %v", err)
	}
	if got := CanonicalWorkspaceID(remoteScope); got != "folder:linux-devbox:/home/tyler/app" {
		t.Fatalf("unexpected remote folder ID: %q", got)
	}

	if got := CanonicalWorkspaceID(WorkspaceScope{Kind: "host", Host: "Linux-DevBox"}); got != "host:linux-devbox" {
		t.Fatalf("unexpected remote host ID: %q", got)
	}
	if got := CanonicalWorkspaceID(WorkspaceScope{Kind: "host", Host: ""}); got != "host:local" {
		t.Fatalf("unexpected local host ID: %q", got)
	}
	if got := CanonicalWorkspaceID(WorkspaceScope{Kind: "session", Host: "", SessionID: "abc123", SessionLabel: "Main Dev"}); got != "session:local:main dev" {
		t.Fatalf("unexpected session ID: %q", got)
	}
}

func TestWorkspacePersistenceAndPerWorkspaceState(t *testing.T) {
	tmp := t.TempDir()
	stateFile := filepath.Join(tmp, "state.json")
	mainDir := filepath.Join(tmp, "main-pin")
	projDir := filepath.Join(tmp, "proj-a")
	wsPinDir := filepath.Join(tmp, "proj-a-extra")
	for _, d := range []string{mainDir, projDir, wsPinDir} {
		if err := os.MkdirAll(d, 0755); err != nil {
			t.Fatal(err)
		}
	}

	makeServices := func() (*FileService, *WorkspaceService) {
		reg := NewRootRegistry()
		settings := NewSettingsService()
		rex := NewRexService(reg, nil, settings)
		files := NewFileService(reg, nil, rex, nil, settings)
		files.statePathOverride = stateFile
		ws := NewWorkspaceService(files, settings, rex)
		return files, ws
	}

	files1, ws1 := makeServices()
	if _, err := files1.AddManualRoot(mainDir); err != nil {
		t.Fatalf("AddManualRoot main failed: %v", err)
	}
	prof, err := ws1.CreateOrOpenWorkspace(CreateWorkspaceRequest{
		Scope:       WorkspaceScope{Kind: "folder", Path: projDir},
		Name:        "Project A",
		Color:       "amber",
		ColorScheme: "system",
		DarkTheme:   "gruvbox-dark",
		LightTheme:  "gruvbox-light",
	})
	if err != nil {
		t.Fatalf("CreateOrOpenWorkspace failed: %v", err)
	}
	if prof.Name != "Project A" || prof.Color != "amber" || prof.ColorScheme != "system" || prof.DarkTheme != "gruvbox-dark" || prof.LightTheme != "gruvbox-light" {
		t.Fatalf("unexpected profile: %+v", prof)
	}

	// Add a workspace-local pinned folder and ensure Main's manualRoots stays isolated.
	if _, err := files1.AddManualRootForWorkspace(prof.ID, wsPinDir); err != nil {
		t.Fatalf("AddManualRootForWorkspace failed: %v", err)
	}
	if len(files1.GetManualRoots()) != 1 {
		t.Fatalf("expected 1 main manual root, got %d", len(files1.GetManualRoots()))
	}
	if len(files1.GetManualRootsForWorkspace(prof.ID)) != 1 {
		t.Fatalf("expected 1 workspace pinned root, got %d", len(files1.GetManualRootsForWorkspace(prof.ID)))
	}

	// Save workspace-local tree state separately from Main.
	if err := files1.SaveExplorerTreeStateForWorkspace(prof.ID, ExplorerTreeState{
		HasSavedState: true,
		ExpandedDirs:  []ExpandedDirEntry{{Host: "", Path: projDir}},
	}); err != nil {
		t.Fatalf("SaveExplorerTreeStateForWorkspace failed: %v", err)
	}

	// Reload from state.json into fresh services.
	files2, ws2 := makeServices()
	files2.loadPersistedState()

	st := ws2.GetWorkspacesState()
	if len(st.Workspaces) != 1 {
		t.Fatalf("expected 1 reloaded workspace, got %d", len(st.Workspaces))
	}
	reloaded := st.Workspaces[0]
	if reloaded.ID != prof.ID || reloaded.Name != "Project A" || reloaded.Color != "amber" || reloaded.ColorScheme != "system" || reloaded.DarkTheme != "gruvbox-dark" || reloaded.LightTheme != "gruvbox-light" {
		t.Fatalf("reloaded workspace mismatch: %+v", reloaded)
	}
	if len(reloaded.PinnedFolders) != 1 {
		t.Fatalf("expected 1 reloaded workspace pinned folder, got %d", len(reloaded.PinnedFolders))
	}
	if len(files2.GetManualRoots()) != 1 {
		t.Fatalf("expected Main manual root preserved, got %d", len(files2.GetManualRoots()))
	}
	reloadedTree := files2.GetExplorerTreeStateForWorkspace(prof.ID)
	if !reloadedTree.HasSavedState || len(reloadedTree.ExpandedDirs) != 1 {
		t.Fatalf("expected reloaded workspace tree state, got %+v", reloadedTree)
	}

	// Customize workspace and verify update persists.
	updated, err := ws2.UpdateWorkspace(UpdateWorkspaceRequest{
		ID:          prof.ID,
		Name:        "Client Alpha",
		Color:       "rose",
		ColorScheme: "dark",
		DarkTheme:   "rose-pine",
		LightTheme:  "rose-pine-dawn",
	})
	if err != nil {
		t.Fatalf("UpdateWorkspace failed: %v", err)
	}
	if updated.Name != "Client Alpha" || updated.Color != "rose" || updated.ColorScheme != "dark" || updated.DarkTheme != "rose-pine" || updated.LightTheme != "rose-pine-dawn" {
		t.Fatalf("unexpected updated profile: %+v", updated)
	}

	// Remove workspace and verify it dissolves cleanly while Main's roots stay intact.
	if err := ws2.RemoveWorkspace(prof.ID); err != nil {
		t.Fatalf("RemoveWorkspace failed: %v", err)
	}
	if len(ws2.GetWorkspacesState().Workspaces) != 0 {
		t.Fatalf("expected 0 workspaces after removal")
	}
	if len(files2.GetManualRoots()) != 1 {
		t.Fatalf("expected Main manual roots untouched after workspace removal")
	}
}

func TestResolveTargetWorkspacePrecedence(t *testing.T) {
	tmp := t.TempDir()
	repoRoot := filepath.Join(tmp, "repo")
	worktreeDir := filepath.Join(repoRoot, "worktrees", "feat-x")
	otherDir := filepath.Join(tmp, "other")
	for _, d := range []string{repoRoot, worktreeDir, otherDir} {
		if err := os.MkdirAll(d, 0755); err != nil {
			t.Fatal(err)
		}
	}

	reg := NewRootRegistry()
	settings := NewSettingsService()
	rex := NewRexService(reg, nil, settings)
	files := NewFileService(reg, nil, rex, nil, settings)
	files.setReadOnly(true)
	ws := NewWorkspaceService(files, settings, rex)
	ws.setReadOnly(true)

	repoWS, err := ws.CreateOrOpenWorkspace(CreateWorkspaceRequest{
		Scope: WorkspaceScope{Kind: "folder", Path: repoRoot},
		Name:  "Repo",
	})
	if err != nil {
		t.Fatal(err)
	}
	worktreeWS, err := ws.CreateOrOpenWorkspace(CreateWorkspaceRequest{
		Scope: WorkspaceScope{Kind: "folder", Path: worktreeDir},
		Name:  "Feat X",
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionWS, err := ws.CreateOrOpenWorkspace(CreateWorkspaceRequest{
		Scope: WorkspaceScope{Kind: "session", Host: "", SessionID: "sess-1", SessionLabel: "Backend"},
		Name:  "Backend",
	})
	if err != nil {
		t.Fatal(err)
	}
	remoteHostWS, err := ws.CreateOrOpenWorkspace(CreateWorkspaceRequest{
		Scope: WorkspaceScope{Kind: "host", Host: "linux-devbox"},
		Name:  "Devbox",
	})
	if err != nil {
		t.Fatal(err)
	}
	remoteFolderWS, err := ws.CreateOrOpenWorkspace(CreateWorkspaceRequest{
		Scope: WorkspaceScope{Kind: "folder", Host: "linux-devbox", Path: "/srv/api"},
		Name:  "Remote API",
	})
	if err != nil {
		t.Fatal(err)
	}

	// 1. Deepest folder wins (separates nested git worktrees cleanly).
	gotID, _ := ws.ResolveTargetWorkspace(OpenTargetRequest{
		Host:      "",
		Path:      filepath.Join(worktreeDir, "main.go"),
		SessionID: "sess-1",
	}, "Backend")
	if gotID != worktreeWS.ID {
		t.Fatalf("expected deepest folder %q to win, got %q", worktreeWS.ID, gotID)
	}

	// 2. Parent folder wins for files outside nested worktree.
	gotID, _ = ws.ResolveTargetWorkspace(OpenTargetRequest{
		Host: "",
		Path: filepath.Join(repoRoot, "README.md"),
	}, "")
	if gotID != repoWS.ID {
		t.Fatalf("expected parent folder %q to win, got %q", repoWS.ID, gotID)
	}

	// 3. Session wins when no Folder workspace matches path.
	gotID, _ = ws.ResolveTargetWorkspace(OpenTargetRequest{
		Host:      "",
		Path:      filepath.Join(otherDir, "notes.md"),
		SessionID: "sess-1",
	}, "Backend")
	if gotID != sessionWS.ID {
		t.Fatalf("expected session workspace %q to win, got %q", sessionWS.ID, gotID)
	}

	// 4. Remote folder beats remote host; other remote paths fall back to remote host.
	gotID, _ = ws.ResolveTargetWorkspace(OpenTargetRequest{
		Host: "linux-devbox",
		Path: "/srv/api/handler.go",
	}, "")
	if gotID != remoteFolderWS.ID {
		t.Fatalf("expected remote folder %q to win, got %q", remoteFolderWS.ID, gotID)
	}
	gotID, _ = ws.ResolveTargetWorkspace(OpenTargetRequest{
		Host: "linux-devbox",
		Path: "/etc/hosts",
	}, "")
	if gotID != remoteHostWS.ID {
		t.Fatalf("expected remote host %q to win, got %q", remoteHostWS.ID, gotID)
	}

	// 5. Unclaimed local path falls back to Main.
	gotID, _ = ws.ResolveTargetWorkspace(OpenTargetRequest{
		Host: "",
		Path: filepath.Join(otherDir, "notes.md"),
	}, "")
	if gotID != mainWorkspaceID {
		t.Fatalf("expected Main fallback %q, got %q", mainWorkspaceID, gotID)
	}
}

func TestWorkspaceCLIFlagAndSettingsDefault(t *testing.T) {
	flags := ParseDemoFlags([]string{"--workspace", "Dead Drop", "README.md"}, nil)
	if flags.Workspace != "Dead Drop" {
		t.Fatalf("expected Workspace='Dead Drop', got %q", flags.Workspace)
	}
	if !isCLIFlagWithValue("--workspace") {
		t.Fatalf("expected --workspace to be recognized as a value-taking CLI flag")
	}

	// Legacy settings.json without restoreWorkspaceWindows should default to true.
	loaded, err := unmarshalSettingsJSON([]byte(`{"theme":"dark"}`))
	if err != nil {
		t.Fatalf("unmarshalSettingsJSON failed: %v", err)
	}
	if !loaded.RestoreWorkspaceWindows {
		t.Fatalf("expected restoreWorkspaceWindows to default true")
	}

	// Explicit false must be respected.
	loadedFalse, err := unmarshalSettingsJSON([]byte(`{"restoreWorkspaceWindows":false}`))
	if err != nil {
		t.Fatalf("unmarshalSettingsJSON failed: %v", err)
	}
	if loadedFalse.RestoreWorkspaceWindows {
		t.Fatalf("expected explicit restoreWorkspaceWindows=false to be preserved")
	}

	// Legacy settings.json migration: theme -> colorScheme + darkTheme/lightTheme.
	migratedDark, err := unmarshalSettingsJSON([]byte(`{"theme":"nord"}`))
	if err != nil {
		t.Fatalf("unmarshalSettingsJSON(nord) failed: %v", err)
	}
	if migratedDark.ColorScheme != "dark" || migratedDark.DarkTheme != "nord" || migratedDark.LightTheme != "light" {
		t.Fatalf("unexpected dark migration: %+v", migratedDark)
	}

	migratedLight, err := unmarshalSettingsJSON([]byte(`{"theme":"solarized-light"}`))
	if err != nil {
		t.Fatalf("unmarshalSettingsJSON(solarized-light) failed: %v", err)
	}
	if migratedLight.ColorScheme != "light" || migratedLight.LightTheme != "solarized-light" || migratedLight.DarkTheme != "dark" {
		t.Fatalf("unexpected light migration: %+v", migratedLight)
	}

	// Explicit dynamic system scheme with paired light & dark themes.
	dynamic, err := unmarshalSettingsJSON([]byte(`{"colorScheme":"system","lightTheme":"tokyo-night-day","darkTheme":"tokyo-night"}`))
	if err != nil {
		t.Fatalf("unmarshalSettingsJSON(dynamic) failed: %v", err)
	}
	if dynamic.ColorScheme != "system" || dynamic.LightTheme != "tokyo-night-day" || dynamic.DarkTheme != "tokyo-night" {
		t.Fatalf("unexpected dynamic settings: %+v", dynamic)
	}
}

func TestWorkspaceSessionStatePersistenceAndSanitization(t *testing.T) {
	tmp := t.TempDir()
	stateFile := filepath.Join(tmp, "state.json")
	projDir := filepath.Join(tmp, "proj-session")
	if err := os.MkdirAll(projDir, 0755); err != nil {
		t.Fatal(err)
	}

	makeServices := func() (*FileService, *WorkspaceService) {
		reg := NewRootRegistry()
		settings := NewSettingsService()
		rex := NewRexService(reg, nil, settings)
		files := NewFileService(reg, nil, rex, nil, settings)
		files.statePathOverride = stateFile
		ws := NewWorkspaceService(files, settings, rex)
		return files, ws
	}

	files1, ws1 := makeServices()
	files1.loadPersistedState()

	prof, err := ws1.CreateOrOpenWorkspace(CreateWorkspaceRequest{
		Scope: WorkspaceScope{Kind: "folder", Path: projDir},
		Name:  "Session Test",
		Color: "blue",
	})
	if err != nil {
		t.Fatalf("CreateOrOpenWorkspace failed: %v", err)
	}

	mainState := WorkspaceSessionState{
		Tabs: []PersistedTab{
			{
				Kind:        "file",
				Path:        filepath.Join(tmp, "readme.md"),
				RootPath:    tmp,
				ViewMode:    "rich-diff",
				DiffMode:    "branch",
				DiffBaseRef: "main",
				ScrollY:     240,
			},
			{
				Kind:   "web",
				WebURL: "https://example.com",
				Name:   "Example",
			},
			{
				// Invalid empty file tab should be dropped by sanitizer.
				Kind: "file",
				Path: "",
			},
		},
		ActiveTabIndex:   1,
		ExplorerViewMode: "changes",
		GitModeByRoot: map[string]string{
			"local::repo": "branch",
			"bad":         "invalid-mode",
		},
		GitBaseRefByRoot: map[string]string{
			"local::repo": "origin/main",
		},
		TargetBlockMode: "manual",
		ManualTargetKey: "::sess-1::blk-1",
		ReviewComments: []PersistedReviewComment{
			{
				ID:        "c-1",
				Path:      filepath.Join(tmp, "readme.md"),
				StartLine: 10,
				EndLine:   14,
				Body:      "Clarify this paragraph",
				CreatedAt: 1700000000,
			},
		},
	}
	if err := files1.SaveWorkspaceSessionState(mainWorkspaceID, mainState); err != nil {
		t.Fatalf("SaveWorkspaceSessionState(main) failed: %v", err)
	}

	wsState := WorkspaceSessionState{
		Tabs: []PersistedTab{
			{
				Kind:        "file",
				Path:        filepath.Join(projDir, "app.ts"),
				RootPath:    projDir,
				ViewMode:    "diff",
				DiffMode:    "working",
				Preview:     true,
				ScrollX:     -5, // clamped to 0
				ScrollY:     80,
			},
		},
		ActiveTabIndex:   0,
		ExplorerViewMode: "files",
		TargetBlockMode:  "auto",
		ManualTargetKey:  "should-be-cleared",
	}
	if err := files1.SaveWorkspaceSessionState(prof.ID, wsState); err != nil {
		t.Fatalf("SaveWorkspaceSessionState(ws) failed: %v", err)
	}

	// Reload from disk in fresh services to confirm full round-trip.
	files2, _ := makeServices()
	files2.loadPersistedState()

	gotMain := files2.GetWorkspaceSessionState(mainWorkspaceID)
	if !gotMain.HasSavedState {
		t.Fatalf("expected main HasSavedState=true")
	}
	if len(gotMain.Tabs) != 2 || gotMain.ActiveTabIndex != 1 {
		t.Fatalf("expected 2 sanitized tabs with activeTabIndex=1, got %d tabs (active=%d)", len(gotMain.Tabs), gotMain.ActiveTabIndex)
	}
	if gotMain.Tabs[0].ViewMode != "rich-diff" || gotMain.Tabs[0].DiffMode != "branch" || gotMain.Tabs[0].DiffBaseRef != "main" || gotMain.Tabs[0].ScrollY != 240 {
		t.Fatalf("unexpected main tab[0]: %+v", gotMain.Tabs[0])
	}
	if gotMain.ExplorerViewMode != "changes" || gotMain.GitModeByRoot["local::repo"] != "branch" || gotMain.GitModeByRoot["bad"] != "" {
		t.Fatalf("unexpected main git/explorer prefs: %+v", gotMain)
	}
	if gotMain.TargetBlockMode != "manual" || gotMain.ManualTargetKey != "::sess-1::blk-1" {
		t.Fatalf("unexpected main target block: %+v", gotMain)
	}
	if len(gotMain.ReviewComments) != 1 || gotMain.ReviewComments[0].Body != "Clarify this paragraph" {
		t.Fatalf("unexpected main review comments: %+v", gotMain.ReviewComments)
	}

	gotWS := files2.GetWorkspaceSessionState(prof.ID)
	if !gotWS.HasSavedState || len(gotWS.Tabs) != 1 || gotWS.ActiveTabIndex != 0 {
		t.Fatalf("unexpected workspace session state: %+v", gotWS)
	}
	if gotWS.Tabs[0].ScrollX != 0 || gotWS.Tabs[0].ScrollY != 80 || !gotWS.Tabs[0].Preview {
		t.Fatalf("unexpected workspace tab[0]: %+v", gotWS.Tabs[0])
	}
	if gotWS.TargetBlockMode != "auto" || gotWS.ManualTargetKey != "" {
		t.Fatalf("expected manual key cleared in auto mode, got %+v", gotWS)
	}
}
