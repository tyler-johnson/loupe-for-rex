package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

const (
	gitAssetPrefix   = "/__git__/"
	gitEmptyTreeHash = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
	gitStagedRef     = ":staged"
	gitCmdTimeout    = 8 * time.Second
)

// GitChangedFile describes a single modified, added, deleted, renamed, or untracked file
// in a local git repository or worktree.
type GitChangedFile struct {
	Status     string `json:"status"` // "M" | "A" | "D" | "R" | "?"
	Path       string `json:"path"`
	RelPath    string `json:"relPath"`
	OldRelPath string `json:"oldRelPath,omitempty"`
	Name       string `json:"name"`
	Ext        string `json:"ext"`
	Kind       string `json:"kind"`
	Added      int    `json:"added"`
	Removed    int    `json:"removed"`
	IsBinary   bool   `json:"isBinary"`
	Staged     bool   `json:"staged"`
	Unstaged   bool   `json:"unstaged"`
}

// GitChangesResult summarizes the repository / worktree metadata and changed files
// for the requested comparison mode (`working`, `staged`, or `branch`).
type GitChangesResult struct {
	IsRepo           bool             `json:"isRepo"`
	RepoRoot         string           `json:"repoRoot"`
	GitCommonDir     string           `json:"gitCommonDir"`
	IsWorktree       bool             `json:"isWorktree"`
	Branch           string           `json:"branch"`
	HasHead          bool             `json:"hasHead"`
	Mode             string           `json:"mode"` // "working" | "staged" | "branch"
	DefaultBaseRef   string           `json:"defaultBaseRef"`
	ActiveBaseRef    string           `json:"activeBaseRef"`
	ActiveBaseCommit string           `json:"activeBaseCommit"`
	AvailableRefs    []string         `json:"availableRefs"`
	Files            []GitChangedFile `json:"files"`
	TotalAdded       int              `json:"totalAdded"`
	TotalRemoved     int              `json:"totalRemoved"`
	Error            string           `json:"error,omitempty"`
}

// GitFileDiffContent holds original/base and modified/working (or staged) contents
// plus virtual `/__git__/` and `/__local__/` asset URLs for visual diff viewers.
type GitFileDiffContent struct {
	RepoRoot         string `json:"repoRoot"`
	FilePath         string `json:"filePath"`
	RelPath          string `json:"relPath"`
	OldRelPath       string `json:"oldRelPath,omitempty"`
	Name             string `json:"name"`
	Ext              string `json:"ext"`
	Kind             string `json:"kind"`
	Mode             string `json:"mode"`
	BaseRef          string `json:"baseRef"`
	BaseRefResolved  string `json:"baseRefResolved"`
	BaseLabel        string `json:"baseLabel"`
	OriginalContent  string `json:"originalContent"`
	ModifiedContent  string `json:"modifiedContent"`
	OriginalExists   bool   `json:"originalExists"`
	ModifiedExists   bool   `json:"modifiedExists"`
	IsBinary         bool   `json:"isBinary"`
	IsTooLarge       bool   `json:"isTooLarge"`
	BaseAssetURL     string `json:"baseAssetUrl"`
	WorkingAssetURL  string `json:"workingAssetUrl"`
	ReadOnlyModified bool   `json:"readOnlyModified"`
}

type gitRepoInfo struct {
	repoRoot     string
	gitDir       string
	gitCommonDir string
	isWorktree   bool
	hasHead      bool
	branch       string
}

type gitNumstat struct {
	added    int
	removed  int
	isBinary bool
}

type gitPorcelainEntry struct {
	relPath    string
	oldRelPath string
	indexCode  byte
	workCode   byte
}

// GitService provides worktree-aware git inspection and diff content loading.
type GitService struct {
	app      *application.App
	registry *RootRegistry
	watcher  *WatcherService
	demo     *DemoBackend

	mu sync.RWMutex
}

func NewGitService(registry *RootRegistry, watcher *WatcherService) *GitService {
	return &GitService{
		registry: registry,
		watcher:  watcher,
	}
}

func (gs *GitService) setApp(app *application.App) {
	gs.mu.Lock()
	gs.app = app
	gs.mu.Unlock()
}

func (gs *GitService) setDemo(demo *DemoBackend) {
	gs.mu.Lock()
	gs.demo = demo
	gs.mu.Unlock()
}

func normalizeGitMode(mode string) string {
	switch strings.ToLower(strings.TrimSpace(mode)) {
	case "staged":
		return "staged"
	case "branch":
		return "branch"
	default:
		return "working"
	}
}

func runGit(ctx context.Context, dir string, args ...string) ([]byte, string, error) {
	if ctx == nil {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(context.Background(), gitCmdTimeout)
		defer cancel()
	}
	cmd := exec.CommandContext(ctx, "git", args...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "LC_ALL=C")
	hideCmdWindow(cmd)

	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	err := cmd.Run()
	return stdout.Bytes(), strings.TrimSpace(stderr.String()), err
}

func cleanGitResolvedPath(baseDir string, raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	native := filepath.FromSlash(trimmed)
	if !filepath.IsAbs(native) && baseDir != "" {
		native = filepath.Join(baseDir, native)
	}
	cleaned := filepath.Clean(native)
	if abs, err := filepath.Abs(cleaned); err == nil {
		cleaned = abs
	}
	return cleaned
}

func sameCanonicalPath(a, b string) bool {
	if a == "" || b == "" {
		return false
	}
	return normalizePathForCompare(resolveExistingSymlinks(a)) == normalizePathForCompare(resolveExistingSymlinks(b))
}

// resolveExistingSymlinks resolves symlinks and Windows 8.3 short paths on the
// longest existing ancestor of p, preserving any non-existent trailing segments
// (such as deleted working-tree files).
func resolveExistingSymlinks(p string) string {
	cleaned := filepath.Clean(p)
	if resolved, err := filepath.EvalSymlinks(cleaned); err == nil {
		return resolved
	}
	var tail []string
	cur := cleaned
	for {
		parent := filepath.Dir(cur)
		if parent == cur {
			return cleaned
		}
		tail = append(tail, filepath.Base(cur))
		cur = parent
		if resolved, err := filepath.EvalSymlinks(cur); err == nil {
			parts := make([]string, 0, len(tail)+1)
			parts = append(parts, resolved)
			for i := len(tail) - 1; i >= 0; i-- {
				parts = append(parts, tail[i])
			}
			return filepath.Join(parts...)
		}
	}
}

func relativeWithinGitRoot(repoRoot, filePath string) (string, bool) {
	if rel, ok := relativeWithinRoot(repoRoot, filePath); ok {
		return rel, true
	}
	return relativeWithinRoot(resolveExistingSymlinks(repoRoot), resolveExistingSymlinks(filePath))
}

func inspectGitRepo(ctx context.Context, dirPath string) (*gitRepoInfo, bool) {
	cleanDir := strings.TrimSpace(dirPath)
	if cleanDir == "" {
		return nil, false
	}
	absDir, err := filepath.Abs(filepath.Clean(cleanDir))
	if err != nil {
		return nil, false
	}
	st, err := os.Stat(absDir)
	if err != nil {
		return nil, false
	}
	if !st.IsDir() {
		absDir = filepath.Dir(absDir)
	}

	out, _, err := runGit(ctx, absDir, "rev-parse", "--show-toplevel", "--git-dir", "--git-common-dir", "--is-inside-work-tree")
	if err != nil {
		return nil, false
	}
	lines := strings.Split(strings.TrimSpace(strings.ReplaceAll(string(out), "\r\n", "\n")), "\n")
	if len(lines) < 4 || strings.TrimSpace(lines[3]) != "true" {
		return nil, false
	}

	repoRoot := cleanGitResolvedPath(absDir, lines[0])
	gitDir := cleanGitResolvedPath(absDir, lines[1])
	gitCommonDir := cleanGitResolvedPath(absDir, lines[2])
	isWorktree := !sameCanonicalPath(gitDir, gitCommonDir)

	hasHead := false
	if _, _, headErr := runGit(ctx, repoRoot, "rev-parse", "--verify", "--quiet", "HEAD^{commit}"); headErr == nil {
		hasHead = true
	}

	branch := ""
	if symOut, _, symErr := runGit(ctx, repoRoot, "symbolic-ref", "--short", "-q", "HEAD"); symErr == nil {
		branch = strings.TrimSpace(string(symOut))
	} else if hasHead {
		if shaOut, _, shaErr := runGit(ctx, repoRoot, "rev-parse", "--short", "HEAD"); shaErr == nil {
			branch = "@" + strings.TrimSpace(string(shaOut))
		}
	}
	if branch == "" {
		if !hasHead {
			branch = "(no commits)"
		} else {
			branch = "(detached)"
		}
	}

	return &gitRepoInfo{
		repoRoot:     repoRoot,
		gitDir:       gitDir,
		gitCommonDir: gitCommonDir,
		isWorktree:   isWorktree,
		hasHead:      hasHead,
		branch:       branch,
	}, true
}

func gitRefExists(ctx context.Context, repoRoot string, ref string) (string, bool) {
	trimmed := strings.TrimSpace(ref)
	if trimmed == "" || strings.HasPrefix(trimmed, "-") {
		return "", false
	}
	out, _, err := runGit(ctx, repoRoot, "rev-parse", "--verify", "--quiet", trimmed+"^{commit}")
	if err != nil {
		return "", false
	}
	sha := strings.TrimSpace(string(out))
	return sha, sha != ""
}

func detectDefaultBaseRef(ctx context.Context, repoRoot string, currentBranch string, hasHead bool) string {
	// 1. Check origin/HEAD symbolic ref (e.g. "origin/main")
	if out, _, err := runGit(ctx, repoRoot, "symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD"); err == nil {
		ref := strings.TrimSpace(string(out))
		if ref != "" {
			// If a local branch with the short name exists (e.g. "main") and we're on a different branch,
			// prefer the local branch when it exists, otherwise use origin/<name>.
			shortName := strings.TrimPrefix(ref, "origin/")
			if shortName != "" && shortName != currentBranch {
				if _, ok := gitRefExists(ctx, repoRoot, shortName); ok {
					return shortName
				}
			}
			if _, ok := gitRefExists(ctx, repoRoot, ref); ok {
				return ref
			}
		}
	}

	// 2. Fall back through standard default branch names
	for _, cand := range []string{"main", "master", "origin/main", "origin/master", "trunk", "develop"} {
		if _, ok := gitRefExists(ctx, repoRoot, cand); ok {
			return cand
		}
	}

	if hasHead {
		return "HEAD"
	}
	return ""
}

func listAvailableGitRefs(ctx context.Context, repoRoot string, defaultBase string, hasHead bool) []string {
	out, _, err := runGit(ctx, repoRoot, "for-each-ref", "--format=%(refname:short)", "refs/heads", "refs/remotes")
	seen := make(map[string]struct{})
	var rawRefs []string
	if err == nil {
		for _, line := range strings.Split(strings.ReplaceAll(string(out), "\r\n", "\n"), "\n") {
			ref := strings.TrimSpace(line)
			if ref == "" || strings.HasSuffix(ref, "/HEAD") || ref == "origin" {
				continue
			}
			if _, dup := seen[ref]; dup {
				continue
			}
			seen[ref] = struct{}{}
			rawRefs = append(rawRefs, ref)
		}
	}

	priorityOrder := []string{}
	if defaultBase != "" {
		priorityOrder = append(priorityOrder, defaultBase)
	}
	priorityOrder = append(priorityOrder, "main", "master", "origin/main", "origin/master")

	result := make([]string, 0, len(rawRefs)+1)
	emitted := make(map[string]struct{})
	for _, p := range priorityOrder {
		if _, exists := seen[p]; exists {
			if _, done := emitted[p]; !done {
				emitted[p] = struct{}{}
				result = append(result, p)
			}
		}
	}

	var rest []string
	for _, r := range rawRefs {
		if _, done := emitted[r]; !done {
			rest = append(rest, r)
		}
	}
	sort.Strings(rest)
	result = append(result, rest...)

	if hasHead {
		if _, done := emitted["HEAD"]; !done {
			result = append(result, "HEAD")
		}
	}
	return result
}

func resolveBaseCommit(ctx context.Context, repoRoot string, mode string, requestedBase string, defaultBase string, hasHead bool) (activeRef string, activeCommit string) {
	if !hasHead {
		return "HEAD", ""
	}
	switch mode {
	case "working", "staged":
		sha, _ := gitRefExists(ctx, repoRoot, "HEAD")
		return "HEAD", sha
	case "branch":
		target := strings.TrimSpace(requestedBase)
		if target == "" || strings.EqualFold(target, "branch") {
			target = defaultBase
		}
		if target == "" {
			target = "HEAD"
		}
		// Compute merge-base HEAD <target> so worktrees & feature branches show only their unmerged changes.
		if !strings.EqualFold(target, "HEAD") {
			if mbOut, _, mbErr := runGit(ctx, repoRoot, "merge-base", "HEAD", target); mbErr == nil {
				mb := strings.TrimSpace(string(mbOut))
				if mb != "" {
					return target, mb
				}
			}
		}
		// Fallback to resolving target directly (e.g. explicit commit SHA or unrelated history).
		if sha, ok := gitRefExists(ctx, repoRoot, target); ok {
			return target, sha
		}
		// Final fallback to HEAD if requested ref does not exist.
		sha, _ := gitRefExists(ctx, repoRoot, "HEAD")
		return "HEAD", sha
	default:
		sha, _ := gitRefExists(ctx, repoRoot, "HEAD")
		return "HEAD", sha
	}
}

// parseGitPorcelainZ parses output of `git status --porcelain=v1 -z`.
func parseGitPorcelainZ(data []byte) []gitPorcelainEntry {
	var out []gitPorcelainEntry
	parts := bytes.Split(data, []byte{0})
	for i := 0; i < len(parts); i++ {
		rec := parts[i]
		if len(rec) < 4 {
			continue
		}
		x := rec[0]
		y := rec[1]
		if rec[2] != ' ' {
			continue
		}
		pathA := string(rec[3:])
		if pathA == "" {
			continue
		}
		entry := gitPorcelainEntry{
			relPath:   pathA,
			indexCode: x,
			workCode:  y,
		}
		// In porcelain v1 -z, renames/copies (R/C in X or Y) are followed by the original path as the next NUL record.
		if x == 'R' || x == 'C' || y == 'R' || y == 'C' {
			if i+1 < len(parts) {
				entry.oldRelPath = string(parts[i+1])
				i++
			}
		}
		out = append(out, entry)
	}
	return out
}

// parseGitNumstatZ parses output of `git diff --numstat -z [-M] ...`.
// Format per entry:
//   - Normal: "<add>\t<del>\t<path>\0"
//   - Rename/Copy: "<add>\t<del>\t\0<oldPath>\0<newPath>\0"
func parseGitNumstatZ(data []byte) map[string]gitNumstat {
	stats := make(map[string]gitNumstat)
	parts := bytes.Split(data, []byte{0})
	for i := 0; i < len(parts); i++ {
		rec := parts[i]
		if len(rec) == 0 {
			continue
		}
		tab1 := bytes.IndexByte(rec, '\t')
		if tab1 < 0 {
			continue
		}
		tab2Rel := bytes.IndexByte(rec[tab1+1:], '\t')
		if tab2Rel < 0 {
			continue
		}
		tab2 := tab1 + 1 + tab2Rel

		addStr := string(rec[:tab1])
		delStr := string(rec[tab1+1 : tab2])
		pathPart := string(rec[tab2+1:])

		var st gitNumstat
		if addStr == "-" || delStr == "-" {
			st.isBinary = true
		} else {
			st.added, _ = strconv.Atoi(addStr)
			st.removed, _ = strconv.Atoi(delStr)
		}

		if pathPart == "" {
			// Rename record: next two NUL-terminated entries are oldPath, newPath.
			if i+2 < len(parts) {
				newPath := string(parts[i+2])
				if newPath != "" {
					stats[newPath] = st
				}
				i += 2
			}
		} else {
			stats[pathPart] = st
		}
	}
	return stats
}

type gitNameStatusEntry struct {
	status     string // "M" | "A" | "D" | "R"
	relPath    string
	oldRelPath string
}

// parseGitNameStatusZ parses output of `git diff --name-status -z [-M] ...`.
func parseGitNameStatusZ(data []byte) []gitNameStatusEntry {
	var out []gitNameStatusEntry
	parts := bytes.Split(data, []byte{0})
	for i := 0; i < len(parts); i++ {
		code := strings.TrimSpace(string(parts[i]))
		if code == "" {
			continue
		}
		c := code[0]
		if c == 'R' || c == 'C' {
			if i+2 < len(parts) {
				oldP := string(parts[i+1])
				newP := string(parts[i+2])
				status := "R"
				if c == 'C' {
					status = "A"
				}
				if newP != "" {
					out = append(out, gitNameStatusEntry{
						status:     status,
						relPath:    newP,
						oldRelPath: oldP,
					})
				}
				i += 2
			}
			continue
		}
		if i+1 < len(parts) {
			p := string(parts[i+1])
			i++
			if p == "" {
				continue
			}
			status := "M"
			switch c {
			case 'A':
				status = "A"
			case 'D':
				status = "D"
			case 'M', 'T', 'U':
				status = "M"
			}
			out = append(out, gitNameStatusEntry{
				status:  status,
				relPath: p,
			})
		}
	}
	return out
}

func countDiskFileLines(absPath string) (lines int, isBinary bool) {
	info, err := os.Stat(absPath)
	if err != nil || info.IsDir() {
		return 0, false
	}
	ext := strings.ToLower(filepath.Ext(absPath))
	kind := classifyFileKind(ext)
	if kind == "binary" || kind == "image" || kind == "video" || kind == "audio" || kind == "pdf" {
		return 0, true
	}
	if info.Size() > maxTextPreviewBytes {
		return 0, isBinaryFile(absPath)
	}
	data, err := os.ReadFile(absPath)
	if err != nil {
		return 0, false
	}
	if isBinaryData(data) {
		return 0, true
	}
	if len(data) == 0 {
		return 0, false
	}
	count := bytes.Count(data, []byte{'\n'})
	if data[len(data)-1] != '\n' {
		count++
	}
	return count, false
}

func makeChangedFile(repoRoot, relPath, oldRelPath, status string, st gitNumstat, staged, unstaged bool) GitChangedFile {
	absPath := filepath.Clean(filepath.Join(repoRoot, filepath.FromSlash(relPath)))
	name := path.Base(relPath)
	ext := strings.ToLower(path.Ext(name))
	kind := classifyFileKind(ext)
	isBin := st.isBinary || kind == "binary" || kind == "image" || kind == "video" || kind == "audio" || kind == "pdf"
	return GitChangedFile{
		Status:     status,
		Path:       absPath,
		RelPath:    relPath,
		OldRelPath: oldRelPath,
		Name:       name,
		Ext:        ext,
		Kind:       kind,
		Added:      st.added,
		Removed:    st.removed,
		IsBinary:   isBin,
		Staged:     staged,
		Unstaged:   unstaged,
	}
}

// GetGitChanges inspects rootPath and returns repo/worktree metadata and changed files
// for the requested mode ("working", "staged", or "branch") and optional baseRef.
func (gs *GitService) GetGitChanges(rootPath string, mode string, baseRef string) (*GitChangesResult, error) {
	normMode := normalizeGitMode(mode)
	empty := &GitChangesResult{
		IsRepo:        false,
		Mode:          normMode,
		AvailableRefs: []string{},
		Files:         []GitChangedFile{},
	}

	if strings.TrimSpace(rootPath) == "" {
		return empty, nil
	}

	ctx, cancel := context.WithTimeout(context.Background(), gitCmdTimeout)
	defer cancel()

	info, ok := inspectGitRepo(ctx, rootPath)
	if !ok {
		return empty, nil
	}

	// Register repoRoot so `/__git__/` and `/__local__/` asset URLs resolve cleanly.
	if gs.registry != nil {
		gs.registry.RegisterRoot(info.repoRoot)
	}

	defaultBase := detectDefaultBaseRef(ctx, info.repoRoot, info.branch, info.hasHead)
	availableRefs := listAvailableGitRefs(ctx, info.repoRoot, defaultBase, info.hasHead)
	activeBaseRef, activeBaseCommit := resolveBaseCommit(ctx, info.repoRoot, normMode, baseRef, defaultBase, info.hasHead)

	res := &GitChangesResult{
		IsRepo:           true,
		RepoRoot:         info.repoRoot,
		GitCommonDir:     info.gitCommonDir,
		IsWorktree:       info.isWorktree,
		Branch:           info.branch,
		HasHead:          info.hasHead,
		Mode:             normMode,
		DefaultBaseRef:   defaultBase,
		ActiveBaseRef:    activeBaseRef,
		ActiveBaseCommit: activeBaseCommit,
		AvailableRefs:    availableRefs,
		Files:            []GitChangedFile{},
	}

	// Always parse porcelain status so we know staged/unstaged flags and untracked files.
	porcelainOut, _, _ := runGit(ctx, info.repoRoot, "status", "--porcelain=v1", "-z", "--untracked-files=all")
	porcelainEntries := parseGitPorcelainZ(porcelainOut)
	porcelainByPath := make(map[string]gitPorcelainEntry, len(porcelainEntries))
	for _, pe := range porcelainEntries {
		porcelainByPath[pe.relPath] = pe
	}

	switch normMode {
	case "working":
		var numstats map[string]gitNumstat
		if info.hasHead {
			nsOut, _, _ := runGit(ctx, info.repoRoot, "diff", "--numstat", "-z", "-M", "HEAD")
			numstats = parseGitNumstatZ(nsOut)
		} else {
			nsOut, _, _ := runGit(ctx, info.repoRoot, "diff", "--cached", "--numstat", "-z", "-M", gitEmptyTreeHash)
			numstats = parseGitNumstatZ(nsOut)
		}

		for _, pe := range porcelainEntries {
			// Skip directories (e.g. untracked nested git repos ending with '/')
			if strings.HasSuffix(pe.relPath, "/") {
				continue
			}
			staged := pe.indexCode != ' ' && pe.indexCode != '?'
			unstaged := pe.workCode != ' ' && pe.workCode != '?'

			status := "M"
			switch {
			case pe.indexCode == '?' && pe.workCode == '?':
				status = "?"
			case pe.indexCode == 'R' || pe.workCode == 'R':
				status = "R"
			case pe.indexCode == 'A' || pe.workCode == 'A':
				status = "A"
			case pe.indexCode == 'D' || pe.workCode == 'D':
				status = "D"
			}

			st, hasStat := numstats[pe.relPath]
			if !hasStat && (status == "?" || (!info.hasHead && status == "A")) {
				absPath := filepath.Join(info.repoRoot, filepath.FromSlash(pe.relPath))
				addedLines, isBin := countDiskFileLines(absPath)
				st = gitNumstat{added: addedLines, isBinary: isBin}
			}

			res.Files = append(res.Files, makeChangedFile(info.repoRoot, pe.relPath, pe.oldRelPath, status, st, staged, unstaged))
		}

	case "staged":
		baseArg := "HEAD"
		if !info.hasHead {
			baseArg = gitEmptyTreeHash
		}
		nsOut, _, _ := runGit(ctx, info.repoRoot, "diff", "--cached", "--numstat", "-z", "-M", baseArg)
		numstats := parseGitNumstatZ(nsOut)
		nameOut, _, _ := runGit(ctx, info.repoRoot, "diff", "--cached", "--name-status", "-z", "-M", baseArg)
		entries := parseGitNameStatusZ(nameOut)

		for _, e := range entries {
			pe := porcelainByPath[e.relPath]
			unstaged := pe.workCode != ' ' && pe.workCode != '?'
			res.Files = append(res.Files, makeChangedFile(info.repoRoot, e.relPath, e.oldRelPath, e.status, numstats[e.relPath], true, unstaged))
		}

	case "branch":
		baseArg := activeBaseCommit
		if baseArg == "" {
			baseArg = gitEmptyTreeHash
		}
		nsOut, _, _ := runGit(ctx, info.repoRoot, "diff", "--numstat", "-z", "-M", baseArg)
		numstats := parseGitNumstatZ(nsOut)
		nameOut, _, _ := runGit(ctx, info.repoRoot, "diff", "--name-status", "-z", "-M", baseArg)
		entries := parseGitNameStatusZ(nameOut)

		seen := make(map[string]struct{}, len(entries))
		for _, e := range entries {
			seen[e.relPath] = struct{}{}
			pe := porcelainByPath[e.relPath]
			staged := pe.indexCode != ' ' && pe.indexCode != '?'
			unstaged := pe.workCode != ' ' && pe.workCode != '?'
			res.Files = append(res.Files, makeChangedFile(info.repoRoot, e.relPath, e.oldRelPath, e.status, numstats[e.relPath], staged, unstaged))
		}

		// Include untracked files in working tree as part of unmerged worktree changes.
		for _, pe := range porcelainEntries {
			if pe.indexCode != '?' || pe.workCode != '?' || strings.HasSuffix(pe.relPath, "/") {
				continue
			}
			if _, dup := seen[pe.relPath]; dup {
				continue
			}
			absPath := filepath.Join(info.repoRoot, filepath.FromSlash(pe.relPath))
			addedLines, isBin := countDiskFileLines(absPath)
			res.Files = append(res.Files, makeChangedFile(info.repoRoot, pe.relPath, "", "?", gitNumstat{added: addedLines, isBinary: isBin}, false, true))
		}
	}

	sort.Slice(res.Files, func(i, j int) bool {
		return strings.ToLower(res.Files[i].RelPath) < strings.ToLower(res.Files[j].RelPath)
	})
	for _, f := range res.Files {
		res.TotalAdded += f.Added
		res.TotalRemoved += f.Removed
	}

	return res, nil
}

// buildGitAssetURL constructs `/__git__/<rootID>/<encoded-ref>/<encoded-rel-path>`.
func (gs *GitService) buildGitAssetURL(repoRoot string, ref string, relPath string) string {
	if gs.registry == nil || repoRoot == "" || ref == "" || relPath == "" {
		return ""
	}
	rootID := gs.registry.RegisterRoot(repoRoot)
	if rootID == "" {
		return ""
	}
	return formatGitAssetURL(rootID, ref, relPath)
}

func formatGitAssetURL(rootID string, ref string, relPath string) string {
	slashRel := strings.TrimPrefix(filepath.ToSlash(relPath), "/")
	segments := strings.Split(slashRel, "/")
	for i, seg := range segments {
		segments[i] = url.PathEscape(seg)
	}
	return gitAssetPrefix + rootID + "/" + url.PathEscape(ref) + "/" + strings.Join(segments, "/")
}

func gitShowBlob(ctx context.Context, repoRoot string, objectSpec string) ([]byte, bool) {
	out, _, err := runGit(ctx, repoRoot, "show", objectSpec)
	if err != nil {
		return nil, false
	}
	return out, true
}

// GetGitFileDiffContent loads original (from git base ref/commit) and modified (working tree or staged index)
// content and virtual asset URLs for any file inside a git repository.
func (gs *GitService) GetGitFileDiffContent(rootPath string, filePath string, mode string, baseRef string) (*GitFileDiffContent, error) {
	if strings.TrimSpace(filePath) == "" {
		return nil, errors.New("file path is empty")
	}
	absFile, err := filepath.Abs(filepath.Clean(filePath))
	if err != nil {
		return nil, err
	}

	searchDir := strings.TrimSpace(rootPath)
	if searchDir == "" {
		searchDir = filepath.Dir(absFile)
	}

	ctx, cancel := context.WithTimeout(context.Background(), gitCmdTimeout)
	defer cancel()

	info, ok := inspectGitRepo(ctx, searchDir)
	if !ok {
		info, ok = inspectGitRepo(ctx, filepath.Dir(absFile))
	}
	if !ok {
		return nil, errors.New("file is not inside a git repository")
	}

	relOS, within := relativeWithinGitRoot(info.repoRoot, absFile)
	if !within || relOS == "" {
		// Re-try inspecting directly from file's directory in case rootPath pointed to another repo.
		if fileInfo, fileOK := inspectGitRepo(ctx, filepath.Dir(absFile)); fileOK {
			info = fileInfo
			relOS, within = relativeWithinGitRoot(info.repoRoot, absFile)
		}
		if !within || relOS == "" {
			return nil, errors.New("file is outside the git repository root")
		}
	}

	normMode := normalizeGitMode(mode)
	relSlash := filepath.ToSlash(relOS)
	name := filepath.Base(absFile)
	ext := strings.ToLower(filepath.Ext(name))
	kind := classifyFileKind(ext)

	defaultBase := detectDefaultBaseRef(ctx, info.repoRoot, info.branch, info.hasHead)
	activeBaseRef, activeBaseCommit := resolveBaseCommit(ctx, info.repoRoot, normMode, baseRef, defaultBase, info.hasHead)

	// Detect if this file was renamed relative to the base commit so we fetch the original blob from oldRelPath.
	baseRelPath := relSlash
	oldRelPath := ""
	if activeBaseCommit != "" {
		var nsArgs []string
		if normMode == "staged" {
			nsArgs = []string{"diff", "--cached", "--name-status", "-z", "-M", activeBaseCommit}
		} else {
			nsArgs = []string{"diff", "--name-status", "-z", "-M", activeBaseCommit}
		}
		if nameOut, _, nsErr := runGit(ctx, info.repoRoot, nsArgs...); nsErr == nil {
			for _, e := range parseGitNameStatusZ(nameOut) {
				if e.relPath == relSlash && e.oldRelPath != "" {
					oldRelPath = e.oldRelPath
					baseRelPath = e.oldRelPath
					break
				}
			}
		}
	}

	baseLabel := activeBaseRef
	if normMode == "branch" && activeBaseRef != "" && activeBaseRef != "HEAD" {
		baseLabel = activeBaseRef + " (merge-base)"
	}
	if baseLabel == "" {
		baseLabel = "HEAD"
	}

	result := &GitFileDiffContent{
		RepoRoot:         info.repoRoot,
		FilePath:         absFile,
		RelPath:          relSlash,
		OldRelPath:       oldRelPath,
		Name:             name,
		Ext:              ext,
		Kind:             kind,
		Mode:             normMode,
		BaseRef:          activeBaseRef,
		BaseRefResolved:  activeBaseCommit,
		BaseLabel:        baseLabel,
		ReadOnlyModified: normMode == "staged",
	}

	isMediaOrBinaryKind := kind == "binary" || kind == "image" || kind == "video" || kind == "audio" || kind == "pdf"

	// 1. Load Original (base) content or check existence
	if activeBaseCommit != "" {
		if origBytes, exists := gitShowBlob(ctx, info.repoRoot, activeBaseCommit+":"+baseRelPath); exists {
			result.OriginalExists = true
			result.BaseAssetURL = gs.buildGitAssetURL(info.repoRoot, activeBaseCommit, baseRelPath)
			if isMediaOrBinaryKind {
				result.IsBinary = true
			} else if len(origBytes) > maxTextPreviewBytes {
				result.IsTooLarge = true
			} else if isBinaryData(origBytes) {
				result.IsBinary = true
			} else {
				result.OriginalContent = string(origBytes)
			}
		}
	}

	// 2. Load Modified (working tree or staged index) content
	if normMode == "staged" {
		if modBytes, exists := gitShowBlob(ctx, info.repoRoot, ":"+relSlash); exists {
			result.ModifiedExists = true
			result.WorkingAssetURL = gs.buildGitAssetURL(info.repoRoot, gitStagedRef, relSlash)
			if isMediaOrBinaryKind {
				result.IsBinary = true
			} else if len(modBytes) > maxTextPreviewBytes {
				result.IsTooLarge = true
			} else if isBinaryData(modBytes) {
				result.IsBinary = true
			} else {
				result.ModifiedContent = string(modBytes)
			}
		}
	} else {
		if st, statErr := os.Stat(absFile); statErr == nil && !st.IsDir() {
			result.ModifiedExists = true
			if gs.registry != nil {
				gs.registry.RegisterRoot(info.repoRoot)
				if localURL, ok := gs.registry.ResolveLocalURL(absFile); ok {
					result.WorkingAssetURL = localURL
				} else if localURL, ok := gs.registry.ResolveLocalURL(filepath.Join(info.repoRoot, relOS)); ok {
					result.WorkingAssetURL = localURL
				}
			}
			if isMediaOrBinaryKind {
				result.IsBinary = true
			} else if st.Size() > maxTextPreviewBytes {
				result.IsTooLarge = true
				if kind == "text" && isBinaryFile(absFile) {
					result.IsBinary = true
				}
			} else if modBytes, readErr := os.ReadFile(absFile); readErr == nil {
				if isBinaryData(modBytes) {
					result.IsBinary = true
				} else {
					result.ModifiedContent = string(modBytes)
				}
			}
		} else {
			result.ModifiedExists = false
			result.ReadOnlyModified = true
		}
	}

	return result, nil
}

// isSafeGitRef validates a git ref passed via `/__git__/<rootID>/<encodedRef>/<relPath>`
// to block flag injection, whitespace, NUL bytes, and revision range traversal syntax.
func isSafeGitRef(ref string) bool {
	if ref == "" {
		return false
	}
	if ref == gitStagedRef {
		return true
	}
	if strings.HasPrefix(ref, "-") || strings.Contains(ref, "..") || strings.Contains(ref, ":") {
		return false
	}
	for _, r := range ref {
		if r <= 0x20 || r == 0x7f || r == '\\' {
			return false
		}
	}
	return true
}

func validateGitRelPath(rawRel string) (string, bool) {
	if rawRel == "" || strings.ContainsRune(rawRel, '\x00') || strings.ContainsRune(rawRel, '\\') {
		return "", false
	}
	segments := strings.Split(rawRel, "/")
	cleanSegs := make([]string, 0, len(segments))
	for _, seg := range segments {
		if seg == ".." {
			return "", false
		}
		if seg == "" || seg == "." {
			continue
		}
		cleanSegs = append(cleanSegs, seg)
	}
	if len(cleanSegs) == 0 {
		return "", false
	}
	return strings.Join(cleanSegs, "/"), true
}

func resolveGitRepoRootForMiddleware(ctx context.Context, rootPath string) (repoRoot string, relPrefix string, ok bool) {
	out, _, err := runGit(ctx, rootPath, "rev-parse", "--show-toplevel", "--show-prefix")
	if err != nil {
		return "", "", false
	}
	lines := strings.Split(strings.ReplaceAll(string(out), "\r\n", "\n"), "\n")
	if len(lines) == 0 || strings.TrimSpace(lines[0]) == "" {
		return "", "", false
	}
	repoRoot = cleanGitResolvedPath(rootPath, lines[0])
	if len(lines) >= 2 {
		relPrefix = strings.TrimSpace(lines[1])
	}
	return repoRoot, relPrefix, repoRoot != ""
}

// loadGitBlobForMiddleware reads a file blob from git object storage for `/__git__/...`.
// If relPath points to a tree (directory), it falls back to `<relPath>/index.html` cleanly.
func loadGitBlobForMiddleware(ctx context.Context, rootPath string, ref string, relPath string, trailingSlash bool) (data []byte, servedRelPath string, found bool, err error) {
	repoRoot, relPrefix, ok := resolveGitRepoRootForMiddleware(ctx, rootPath)
	if !ok {
		return nil, "", false, fmt.Errorf("not a git repository")
	}

	fullRel := relPath
	if relPrefix != "" {
		fullRel = strings.TrimSuffix(relPrefix, "/") + "/" + relPath
	}
	if trailingSlash {
		fullRel = strings.TrimSuffix(fullRel, "/") + "/index.html"
	}

	objectSpec := func(p string) string {
		if ref == gitStagedRef {
			return ":" + p
		}
		return ref + ":" + p
	}

	spec := objectSpec(fullRel)
	// Verify object type via cat-file -t so we never accidentally serve raw git tree listings as file bodies.
	if ref != gitStagedRef {
		typeOut, _, typeErr := runGit(ctx, repoRoot, "cat-file", "-t", spec)
		if typeErr != nil {
			return nil, "", false, nil
		}
		objType := strings.TrimSpace(string(typeOut))
		if objType == "tree" {
			fullRel = strings.TrimSuffix(fullRel, "/") + "/index.html"
			spec = objectSpec(fullRel)
			typeOut2, _, typeErr2 := runGit(ctx, repoRoot, "cat-file", "-t", spec)
			if typeErr2 != nil || strings.TrimSpace(string(typeOut2)) != "blob" {
				return nil, "", false, nil
			}
		} else if objType != "blob" {
			return nil, "", false, nil
		}
	}

	blob, exists := gitShowBlob(ctx, repoRoot, spec)
	if !exists {
		return nil, "", false, nil
	}
	return blob, fullRel, true, nil
}
