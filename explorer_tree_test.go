package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestGroupBySessionDefaultAndUnmarshal(t *testing.T) {
	def := defaultAppSettings()
	if def.GroupBySession {
		t.Fatal("expected GroupBySession default to be false")
	}

	legacy, err := unmarshalSettingsJSON([]byte(`{"theme":"dark"}`))
	if err != nil {
		t.Fatalf("unmarshalSettingsJSON(legacy) failed: %v", err)
	}
	if legacy.GroupBySession {
		t.Fatal("expected missing groupBySession to default to false")
	}

	enabled, err := unmarshalSettingsJSON([]byte(`{"groupBySession":true}`))
	if err != nil {
		t.Fatalf("unmarshalSettingsJSON(enabled) failed: %v", err)
	}
	if !enabled.GroupBySession {
		t.Fatal("expected explicit groupBySession=true to be preserved")
	}
}

func TestExplorerTreeStateScopedDeduplication(t *testing.T) {
	tmpDir := t.TempDir()
	statePath := filepath.Join(tmpDir, "state.json")
	repoDir := filepath.Join(tmpDir, "shared-repo")
	if err := os.MkdirAll(repoDir, 0755); err != nil {
		t.Fatal(err)
	}

	svc := NewFileService(NewRootRegistry(), nil, nil, nil, nil)
	svc.statePathOverride = statePath

	// Same path expanded in two different sessions and in pinned folders must remain distinct,
	// while duplicate entries inside the same scope are still deduplicated.
	err := svc.SaveExplorerTreeState(ExplorerTreeState{
		ExpandedDirs: []ExpandedDirEntry{
			{Scope: "session:::sess-1", Host: "", Path: repoDir},
			{Scope: "session:::sess-1", Host: "", Path: repoDir + string(filepath.Separator)},
			{Scope: "session:::sess-2", Host: "", Path: repoDir},
			{Scope: "pinned", Host: "", Path: repoDir},
			{Scope: "", Host: "", Path: repoDir},
		},
	})
	if err != nil {
		t.Fatalf("SaveExplorerTreeState failed: %v", err)
	}

	reloadedSvc := NewFileService(NewRootRegistry(), nil, nil, nil, nil)
	reloadedSvc.statePathOverride = statePath
	reloadedSvc.loadPersistedState()

	got := reloadedSvc.GetExplorerTreeState().ExpandedDirs
	if len(got) != 4 {
		t.Fatalf("expected 4 distinct scoped entries, got %d: %+v", len(got), got)
	}
	wantScopes := []string{"session:::sess-1", "session:::sess-2", "pinned", ""}
	for i, wantScope := range wantScopes {
		if got[i].Scope != wantScope {
			t.Fatalf("entry[%d].Scope = %q, want %q (all=%+v)", i, got[i].Scope, wantScope, got)
		}
	}
}

func TestParseNewRexSessionID(t *testing.T) {
	cases := []struct {
		name string
		raw  string
		want string
	}{
		{name: "top-level session_id", raw: `{"session_id":"session:abc-123"}`, want: "session:abc-123"},
		{name: "nested session object", raw: `{"session":{"session_id":"session:nested-1"}}`, want: "session:nested-1"},
		{name: "plain text line", raw: "session:plain-456\n", want: "session:plain-456"},
		{name: "empty", raw: "   ", want: ""},
	}
	for _, tc := range cases {
		if got := parseNewRexSessionID([]byte(tc.raw)); got != tc.want {
			t.Errorf("%s: parseNewRexSessionID(%q) = %q, want %q", tc.name, tc.raw, got, tc.want)
		}
	}
}
