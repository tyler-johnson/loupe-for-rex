package main

import (
	"os"
	"path"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	quickOpenRefreshAge = 2 * time.Second
	quickOpenMaxAge     = 60 * time.Second
	quickOpenIdleEvict  = 60 * time.Second
)

type quickOpenCacheKey struct {
	normRoot     string
	showIgnored  bool
	hideDotfiles bool
	excludedSig  string
}

// quickOpenIndexedFile uses a lean memory layout (~100-115 bytes/file including string data):
// lowerRel shares relSlash's backing bytes whenever relSlash is already lowercase ASCII,
// and full paths are only constructed for the top displayed results.
type quickOpenIndexedFile struct {
	relSlash string
	lowerRel string
	nameOff  uint16
	depth    uint8
	fromGit  bool
}

func makeQuickOpenIndexedFile(relSlash string, fromGit bool) quickOpenIndexedFile {
	needsLower := false
	lastSlash := -1
	slashes := 0
	for i := 0; i < len(relSlash); i++ {
		c := relSlash[i]
		if c == '/' {
			lastSlash = i
			slashes++
		} else if (c >= 'A' && c <= 'Z') || c >= 0x80 {
			needsLower = true
		}
	}
	lowerRel := relSlash
	if needsLower {
		lowerRel = strings.ToLower(relSlash)
	}
	nameOff := uint16(0xFFFF)
	if off := lastSlash + 1; off < 0xFFFF {
		nameOff = uint16(off)
	}
	depth := uint8(255)
	if slashes < 255 {
		depth = uint8(slashes)
	}
	return quickOpenIndexedFile{
		relSlash: relSlash,
		lowerRel: lowerRel,
		nameOff:  nameOff,
		depth:    depth,
		fromGit:  fromGit,
	}
}

func (f *quickOpenIndexedFile) name() string {
	if f.nameOff != 0xFFFF && int(f.nameOff) <= len(f.relSlash) {
		return f.relSlash[f.nameOff:]
	}
	return f.relSlash[strings.LastIndexByte(f.relSlash, '/')+1:]
}

func (f *quickOpenIndexedFile) lowerName() string {
	if f.nameOff != 0xFFFF && len(f.lowerRel) == len(f.relSlash) && int(f.nameOff) <= len(f.lowerRel) {
		return f.lowerRel[f.nameOff:]
	}
	return f.lowerRel[strings.LastIndexByte(f.lowerRel, '/')+1:]
}

type quickOpenRootIndex struct {
	rootPath      string
	rootName      string
	rootNameLower string
	rootSlash     string
	rootSlashLow  string
	builtAt       time.Time
	files         []quickOpenIndexedFile
}

type quickOpenInFlight struct {
	done chan struct{}
	idx  *quickOpenRootIndex
}

type quickOpenCache struct {
	mu         sync.Mutex
	generation uint64
	lastUsed   time.Time
	entries    map[quickOpenCacheKey]*quickOpenRootIndex
	inFlight   map[quickOpenCacheKey]*quickOpenInFlight
	idleTimer  *time.Timer
}

func (c *quickOpenCache) invalidateAll() {
	c.mu.Lock()
	c.generation++
	c.entries = nil
	c.mu.Unlock()
}

func (c *quickOpenCache) touchLocked(now time.Time) {
	c.lastUsed = now
	if c.idleTimer != nil {
		c.idleTimer.Reset(quickOpenIdleEvict)
		return
	}
	c.idleTimer = time.AfterFunc(quickOpenIdleEvict, c.evictIfIdle)
}

func (c *quickOpenCache) evictIfIdle() {
	c.mu.Lock()
	defer c.mu.Unlock()
	if time.Since(c.lastUsed) >= quickOpenIdleEvict {
		c.entries = nil
		c.idleTimer = nil
		return
	}
	remaining := quickOpenIdleEvict - time.Since(c.lastUsed)
	if remaining < time.Second {
		remaining = time.Second
	}
	if c.idleTimer != nil {
		c.idleTimer.Reset(remaining)
	}
}

func (c *quickOpenCache) getOrBuild(rootPath string, showIgnored, hideDotfiles bool, excluded []string, refreshIfStale bool) *quickOpenRootIndex {
	key := quickOpenCacheKey{
		normRoot:     normalizePathForCompare(rootPath),
		showIgnored:  showIgnored,
		hideDotfiles: hideDotfiles,
		excludedSig:  strings.Join(excluded, "\x00"),
	}
	maxAge := quickOpenMaxAge
	if refreshIfStale {
		maxAge = quickOpenRefreshAge
	}

	now := time.Now()
	c.mu.Lock()
	c.touchLocked(now)
	if c.entries != nil {
		if entry, ok := c.entries[key]; ok && now.Sub(entry.builtAt) <= maxAge {
			c.mu.Unlock()
			return entry
		}
	}
	if flight, ok := c.inFlight[key]; ok {
		c.mu.Unlock()
		<-flight.done
		return flight.idx
	}
	if c.inFlight == nil {
		c.inFlight = make(map[quickOpenCacheKey]*quickOpenInFlight)
	}
	flight := &quickOpenInFlight{done: make(chan struct{})}
	c.inFlight[key] = flight
	startGen := c.generation
	c.mu.Unlock()

	idx := buildQuickOpenRootIndex(rootPath, showIgnored, hideDotfiles, excluded)

	c.mu.Lock()
	if c.generation == startGen {
		if c.entries == nil {
			c.entries = make(map[quickOpenCacheKey]*quickOpenRootIndex)
		}
		c.entries[key] = idx
	}
	delete(c.inFlight, key)
	flight.idx = idx
	close(flight.done)
	c.mu.Unlock()
	return idx
}

func buildQuickOpenRootIndex(rootPath string, showIgnored, hideDotfiles bool, excluded []string) *quickOpenRootIndex {
	rootName := filepath.Base(rootPath)
	rootSlash := strings.TrimSuffix(filepath.ToSlash(rootPath), "/")
	idx := &quickOpenRootIndex{
		rootPath:      rootPath,
		rootName:      rootName,
		rootNameLower: strings.ToLower(rootName),
		rootSlash:     rootSlash,
		rootSlashLow:  strings.ToLower(rootSlash),
		builtAt:       time.Now(),
	}

	// Fast path: when git-ignored files are hidden and rootPath is inside a git repository,
	// `git ls-files --cached --others --exclude-standard -z` returns every non-ignored file
	// in a single native C call while pruning ignored directories automatically.
	if !showIgnored && (os.Getenv("GIT_DIR") != "" || findGitRoot(rootPath) != "") {
		if relFiles, ok := gitListNonIgnoredFiles(rootPath); ok {
			files := make([]quickOpenIndexedFile, 0, len(relFiles))
			for _, relSlash := range relFiles {
				if relSlash == "" || hasExcludedPathSegment(relSlash, excluded) || hasDotfilePathSegment(relSlash, hideDotfiles) {
					continue
				}
				files = append(files, makeQuickOpenIndexedFile(relSlash, true))
			}
			idx.files = files
			idx.builtAt = time.Now()
			return idx
		}
	}

	idx.files = walkDirParallel(rootPath, showIgnored, hideDotfiles, excluded)
	idx.builtAt = time.Now()
	return idx
}

// walkDirParallel walks rootPath concurrently using a worker pool with no arbitrary file-count cap.
// os.ReadDir does not follow directory symlinks (d.IsDir() is false for symlinks), preventing symlink cycles.
func walkDirParallel(rootPath string, showIgnored, hideDotfiles bool, excluded []string) []quickOpenIndexedFile {
	type dirWork struct {
		absDir   string
		relSlash string
	}

	workers := runtime.NumCPU()
	if workers < 4 {
		workers = 4
	} else if workers > 16 {
		workers = 16
	}

	var mu sync.Mutex
	cond := sync.NewCond(&mu)
	stack := []dirWork{{absDir: rootPath, relSlash: ""}}
	active := 0

	buckets := make([][]quickOpenIndexedFile, workers)
	var wg sync.WaitGroup
	wg.Add(workers)

	for w := 0; w < workers; w++ {
		go func(workerID int) {
			defer wg.Done()
			localFiles := make([]quickOpenIndexedFile, 0, 256)
			subDirs := make([]dirWork, 0, 32)

			for {
				mu.Lock()
				for len(stack) == 0 && active > 0 {
					cond.Wait()
				}
				if len(stack) == 0 && active == 0 {
					mu.Unlock()
					buckets[workerID] = localFiles
					return
				}
				last := len(stack) - 1
				item := stack[last]
				stack[last] = dirWork{}
				stack = stack[:last]
				active++
				mu.Unlock()

				subDirs = subDirs[:0]

				// If rootPath itself wasn't a git repo (e.g. parent workspace containing repos),
				// use git ls-files for any nested git repo when hiding git-ignored files.
				usedGit := false
				if !showIgnored && item.relSlash != "" {
					if _, err := os.Stat(filepath.Join(item.absDir, ".git")); err == nil {
						if relFiles, ok := gitListNonIgnoredFiles(item.absDir); ok {
							for _, subFile := range relFiles {
								if subFile == "" || hasExcludedPathSegment(subFile, excluded) || hasDotfilePathSegment(subFile, hideDotfiles) {
									continue
								}
								localFiles = append(localFiles, makeQuickOpenIndexedFile(item.relSlash+"/"+subFile, true))
							}
							usedGit = true
						}
					}
				}

				if !usedGit {
					if entries, err := os.ReadDir(item.absDir); err == nil {
						for _, d := range entries {
							name := d.Name()
							if isExcludedFileName(name, excluded) || shouldHideDotfile(name, hideDotfiles) {
								continue
							}
							var childRel string
							if item.relSlash == "" {
								childRel = name
							} else {
								childRel = item.relSlash + "/" + name
							}
							if d.IsDir() {
								subDirs = append(subDirs, dirWork{
									absDir:   filepath.Join(item.absDir, name),
									relSlash: childRel,
								})
							} else {
								localFiles = append(localFiles, makeQuickOpenIndexedFile(childRel, false))
							}
						}
					}
				}

				mu.Lock()
				if len(subDirs) > 0 {
					stack = append(stack, subDirs...)
				}
				active--
				if len(subDirs) > 0 || (len(stack) == 0 && active == 0) {
					cond.Broadcast()
				}
				mu.Unlock()
			}
		}(w)
	}

	wg.Wait()

	total := 0
	for _, b := range buckets {
		total += len(b)
	}
	files := make([]quickOpenIndexedFile, 0, total)
	for _, b := range buckets {
		files = append(files, b...)
	}
	return files
}

func (fsSvc *FileService) SearchFiles(rootPaths []string, query string, showIgnored bool, limit int) ([]QuickOpenItem, error) {
	if limit <= 0 || limit > 200 {
		limit = 60
	}
	q := parseQuickOpenQuery(query)
	excluded := fsSvc.excludedFiles()
	hideDotfiles := fsSvc.hideDotfilesSetting()

	// Deduplicate roots first.
	seenRoots := make(map[string]struct{})
	uniqueRoots := make([]string, 0, len(rootPaths))
	for _, rp := range rootPaths {
		if rp == "" {
			continue
		}
		abs, err := filepath.Abs(filepath.Clean(rp))
		if err != nil {
			continue
		}
		norm := normalizePathForCompare(abs)
		if _, dup := seenRoots[norm]; dup {
			continue
		}
		seenRoots[norm] = struct{}{}
		uniqueRoots = append(uniqueRoots, abs)
	}
	if len(uniqueRoots) == 0 {
		return []QuickOpenItem{}, nil
	}

	// Build/fetch root indices in parallel. A fresh empty query (opening Ctrl+P) refreshes
	// entries older than quickOpenRefreshAge so newly created files appear right away.
	refreshIfStale := q.lower == ""
	indices := make([]*quickOpenRootIndex, len(uniqueRoots))
	if len(uniqueRoots) == 1 {
		indices[0] = fsSvc.quickOpen.getOrBuild(uniqueRoots[0], showIgnored, hideDotfiles, excluded, refreshIfStale)
	} else {
		var wg sync.WaitGroup
		wg.Add(len(uniqueRoots))
		for i, rp := range uniqueRoots {
			go func(idxPos int, rootPath string) {
				defer wg.Done()
				indices[idxPos] = fsSvc.quickOpen.getOrBuild(rootPath, showIgnored, hideDotfiles, excluded, refreshIfStale)
			}(i, rp)
		}
		wg.Wait()
	}

	type scoredRef struct {
		root  *quickOpenRootIndex
		file  *quickOpenIndexedFile
		score int
	}

	var candidates []scoredRef
	type directMatch struct {
		root *quickOpenRootIndex
		file quickOpenIndexedFile
	}
	var directMatches []directMatch

	if q.lower == "" {
		// Fast path for empty query: gather top shallowest files without sorting the entire repo.
		// Collect by increasing depth until we have plenty of candidates (at least limit*2 for dedup/stat).
		targetCount := limit * 2
		for depth := 0; depth <= 255 && len(candidates) < targetCount; depth++ {
			score := 100 - depth*10
			if score < 1 {
				score = 1
			}
			for _, idx := range indices {
				for i := range idx.files {
					if int(idx.files[i].depth) == depth {
						candidates = append(candidates, scoredRef{
							root:  idx,
							file:  &idx.files[i],
							score: score,
						})
					}
				}
			}
		}
	} else {
		// Direct exact-path lookup for pasted paths (works even for gitignored files).
		if q.hasSlash && len(q.tokens) == 1 {
			for _, idx := range indices {
				exactRels := resolveDirectQuickOpenFiles(idx.rootPath, q)
				for _, relSlash := range exactRels {
					if relSlash == "" || hasExcludedPathSegment(relSlash, excluded) {
						continue
					}
					directMatches = append(directMatches, directMatch{
						root: idx,
						file: makeQuickOpenIndexedFile(relSlash, false),
					})
				}
			}
			for i := range directMatches {
				dm := &directMatches[i]
				if s := scoreQuickOpenIndexed(q, dm.root, &dm.file); s >= 0 {
					candidates = append(candidates, scoredRef{root: dm.root, file: &dm.file, score: s})
				}
			}
		}

		// Score all indexed files in memory with zero-allocation rejection on non-matches.
		for _, idx := range indices {
			files := idx.files
			for i := range files {
				f := &files[i]
				if !quickOpenPreFilter(q, idx, f) {
					continue
				}
				if s := scoreQuickOpenIndexed(q, idx, f); s >= 0 {
					candidates = append(candidates, scoredRef{root: idx, file: f, score: s})
				}
			}
		}
	}

	sort.Slice(candidates, func(i, j int) bool {
		if candidates[i].score != candidates[j].score {
			return candidates[i].score > candidates[j].score
		}
		if len(candidates[i].file.relSlash) != len(candidates[j].file.relSlash) {
			return len(candidates[i].file.relSlash) < len(candidates[j].file.relSlash)
		}
		return candidates[i].file.lowerRel < candidates[j].file.lowerRel
	})

	results := make([]QuickOpenItem, 0, limit)
	seenFiles := make(map[string]struct{}, limit*2)
	for _, c := range candidates {
		if len(results) >= limit {
			break
		}
		fullPath := filepath.Join(c.root.rootPath, filepath.FromSlash(c.file.relSlash))
		normFull := normalizePathForCompare(fullPath)
		if _, dup := seenFiles[normFull]; dup {
			continue
		}
		if c.file.fromGit {
			// Skip deleted-but-still-indexed files or gitlink submodule directories.
			info, statErr := os.Stat(fullPath)
			if statErr != nil || info.IsDir() {
				continue
			}
		}
		seenFiles[normFull] = struct{}{}
		name := c.file.name()
		results = append(results, QuickOpenItem{
			Name:     name,
			Path:     fullPath,
			RelPath:  c.file.relSlash,
			RootPath: c.root.rootPath,
			RootName: c.root.rootName,
			Ext:      strings.ToLower(filepath.Ext(name)),
			Score:    c.score,
		})
	}
	return results, nil
}

type quickOpenQuery struct {
	raw       string
	lower     string
	tokens    []string
	lowerToks []string
	hasSlash  bool
}

func parseQuickOpenQuery(raw string) quickOpenQuery {
	s := strings.TrimSpace(raw)
	if len(s) >= 2 && ((s[0] == '"' && s[len(s)-1] == '"') || (s[0] == '\'' && s[len(s)-1] == '\'')) {
		s = strings.TrimSpace(s[1 : len(s)-1])
	}
	s = strings.ReplaceAll(s, "\\", "/")
	s = strings.TrimPrefix(s, "@")
	for strings.HasPrefix(s, "./") {
		s = strings.TrimPrefix(s, "./")
	}
	s = stripQuickOpenLineColSuffix(s)
	// Collapse repeated slashes (preserving leading // for UNC paths if any).
	if strings.HasPrefix(s, "//") {
		rest := s[2:]
		for strings.Contains(rest, "//") {
			rest = strings.ReplaceAll(rest, "//", "/")
		}
		s = "//" + rest
	} else {
		for strings.Contains(s, "//") {
			s = strings.ReplaceAll(s, "//", "/")
		}
	}
	s = strings.TrimSpace(s)
	lower := strings.ToLower(s)
	toks := strings.Fields(s)
	lowerToks := make([]string, len(toks))
	for i, t := range toks {
		lowerToks[i] = strings.ToLower(t)
	}
	return quickOpenQuery{
		raw:       s,
		lower:     lower,
		tokens:    toks,
		lowerToks: lowerToks,
		hasSlash:  strings.Contains(s, "/"),
	}
}

// stripQuickOpenLineColSuffix strips a trailing :line or :line:col (e.g. "app.go:42:10")
// without disturbing Windows drive prefixes like "C:/...".
func stripQuickOpenLineColSuffix(s string) string {
	cur := s
	for strip := 0; strip < 2; strip++ {
		idx := strings.LastIndexByte(cur, ':')
		if idx <= 1 || idx == len(cur)-1 {
			break
		}
		allDigits := true
		for i := idx + 1; i < len(cur); i++ {
			if cur[i] < '0' || cur[i] > '9' {
				allDigits = false
				break
			}
		}
		if !allDigits {
			break
		}
		cur = cur[:idx]
	}
	return cur
}

func resolveDirectQuickOpenFiles(rootPath string, q quickOpenQuery) []string {
	if !q.hasSlash || len(q.tokens) != 1 {
		return nil
	}
	cleanQ := q.raw
	rootSlash := strings.TrimSuffix(filepath.ToSlash(rootPath), "/")
	rootSegs := splitNonEmpty(rootSlash, "/")
	qSegs := splitNonEmpty(cleanQ, "/")
	if len(qSegs) == 0 {
		return nil
	}

	var relCandidates []string
	seenRel := make(map[string]struct{})
	addRel := func(rel string) {
		rel = strings.Trim(path.Clean(strings.TrimPrefix(rel, "/")), "/")
		if rel == "" || rel == "." || strings.HasPrefix(rel, "..") {
			return
		}
		key := strings.ToLower(rel)
		if _, dup := seenRel[key]; dup {
			return
		}
		seenRel[key] = struct{}{}
		relCandidates = append(relCandidates, rel)
	}

	// 1. Absolute path inside rootPath.
	if filepath.IsAbs(filepath.FromSlash(cleanQ)) {
		cleanAbs := filepath.Clean(filepath.FromSlash(cleanQ))
		if rel, err := filepath.Rel(rootPath, cleanAbs); err == nil {
			relSlash := filepath.ToSlash(rel)
			if relSlash != "." && !strings.HasPrefix(relSlash, "..") {
				addRel(relSlash)
			}
		}
	} else {
		// 2. Directly relative to rootPath.
		addRel(cleanQ)
	}

	// 3. Overlapping suffix of rootPath with leading segments of query
	// (e.g. rootPath=".../deaddrop/game" + query="game/_captures/..." or
	// rootPath=".../deaddrop/game/_captures" + query="game/_captures/...").
	maxOverlap := len(rootSegs)
	if len(qSegs)-1 < maxOverlap {
		maxOverlap = len(qSegs) - 1
	}
	for k := maxOverlap; k >= 1; k-- {
		match := true
		for i := 0; i < k; i++ {
			if !strings.EqualFold(rootSegs[len(rootSegs)-k+i], qSegs[i]) {
				match = false
				break
			}
		}
		if match {
			addRel(strings.Join(qSegs[k:], "/"))
		}
	}

	var exactFiles []string
	for _, rel := range relCandidates {
		abs := filepath.Join(rootPath, filepath.FromSlash(rel))
		if info, err := os.Stat(abs); err == nil && !info.IsDir() {
			exactFiles = append(exactFiles, rel)
		}
	}
	return exactFiles
}

func splitNonEmpty(s, sep string) []string {
	raw := strings.Split(s, sep)
	out := make([]string, 0, len(raw))
	for _, part := range raw {
		if part != "" {
			out = append(out, part)
		}
	}
	return out
}

// quickOpenPreFilter performs zero-allocation subsequence rejection against pre-lowercased
// path components so non-matching files are discarded in nanoseconds.
func quickOpenPreFilter(q quickOpenQuery, idx *quickOpenRootIndex, f *quickOpenIndexedFile) bool {
	if len(q.tokens) <= 1 {
		return quickOpenTokenPreFilter(q.lower, q.hasSlash, idx, f)
	}
	// Multi-token query matches if either the literal whole string matches OR every token matches.
	if quickOpenTokenPreFilter(q.lower, q.hasSlash, idx, f) {
		return true
	}
	for _, tok := range q.lowerToks {
		if !quickOpenTokenPreFilter(tok, strings.Contains(tok, "/"), idx, f) {
			return false
		}
	}
	return true
}

func quickOpenTokenPreFilter(lowerTok string, hasSlash bool, idx *quickOpenRootIndex, f *quickOpenIndexedFile) bool {
	if isSubseqLower(lowerTok, f.lowerRel) {
		return true
	}
	if idx.rootNameLower != "" && isSubseqSplitLower(lowerTok, idx.rootNameLower, f.lowerRel) {
		return true
	}
	if hasSlash && idx.rootSlashLow != "" && isSubseqSplitLower(lowerTok, idx.rootSlashLow, f.lowerRel) {
		return true
	}
	return false
}

func isSubseqLower(needle, hay string) bool {
	nLen := len(needle)
	if nLen == 0 {
		return true
	}
	if nLen > len(hay) {
		return false
	}
	ni := 0
	for hi := 0; hi < len(hay); hi++ {
		if hay[hi] == needle[ni] {
			ni++
			if ni == nLen {
				return true
			}
		}
	}
	return false
}

// isSubseqSplitLower checks whether needle is a subsequence of (prefix + "/" + suffix)
// without allocating a concatenated string.
func isSubseqSplitLower(needle, prefix, suffix string) bool {
	nLen := len(needle)
	if nLen == 0 {
		return true
	}
	if nLen > len(prefix)+1+len(suffix) {
		return false
	}
	ni := 0
	for i := 0; i < len(prefix); i++ {
		if prefix[i] == needle[ni] {
			ni++
			if ni == nLen {
				return true
			}
		}
	}
	if '/' == needle[ni] {
		ni++
		if ni == nLen {
			return true
		}
	}
	for i := 0; i < len(suffix); i++ {
		if suffix[i] == needle[ni] {
			ni++
			if ni == nLen {
				return true
			}
		}
	}
	return false
}

func scoreQuickOpenIndexed(q quickOpenQuery, idx *quickOpenRootIndex, f *quickOpenIndexedFile) int {
	if q.lower == "" {
		score := 100 - int(f.depth)*10
		if score < 1 {
			score = 1
		}
		return score
	}

	name := f.name()
	lowerName := f.lowerName()
	relPath := f.relSlash
	lowerRel := f.lowerRel

	best := scoreQuickOpenTokenIndexed(q.raw, q.lower, name, lowerName, relPath, lowerRel, idx)

	// VS Code-style space-separated multi-term matching (e.g. "devlog main_wood").
	if len(q.tokens) > 1 {
		total := 0
		allMatched := true
		for i, tok := range q.tokens {
			s := scoreQuickOpenTokenIndexed(tok, q.lowerToks[i], name, lowerName, relPath, lowerRel, idx)
			if s < 0 {
				allMatched = false
				break
			}
			total += s
		}
		if allMatched {
			avg := total / len(q.tokens)
			if avg < 1 {
				avg = 1
			}
			// Slightly prefer a literal whole-query match over a split match on ties.
			multiScore := avg - 50
			if multiScore < 1 {
				multiScore = 1
			}
			if multiScore > best {
				best = multiScore
			}
		}
	}

	return best
}

func scoreQuickOpenTokenIndexed(rawTok, lowerTok, name, lowerName, relPath, lowerRel string, idx *quickOpenRootIndex) int {
	if lowerTok == "" {
		return 1
	}

	hasSlash := strings.Contains(lowerTok, "/")
	best := -1
	consider := func(s int) {
		if s < 1 {
			s = 1
		}
		if s > best {
			best = s
		}
	}

	if !hasSlash {
		pathPenalty := minInt(len(relPath), 400)
		if lowerName == lowerTok {
			consider(10000 - pathPenalty)
		} else if strings.HasPrefix(lowerName, lowerTok) {
			consider(8500 - minInt(len(name)*2+pathPenalty, 1000))
		} else if s, ok := fuzzyMatchScore(rawTok, lowerTok, name, 0); ok {
			consider(4000 + s - pathPenalty/4)
		}

		// Also match against relative path and rootName/relPath so directory terms work.
		relFileStart := strings.LastIndexByte(relPath, '/') + 1
		if s, ok := fuzzyMatchScore(rawTok, lowerTok, relPath, relFileStart); ok {
			consider(1200 + s)
		} else if idx.rootName != "" && isSubseqSplitLower(lowerTok, idx.rootNameLower, lowerRel) {
			rootRel := idx.rootName + "/" + relPath
			rootFileStart := strings.LastIndexByte(rootRel, '/') + 1
			if s, ok := fuzzyMatchScore(rawTok, lowerTok, rootRel, rootFileStart); ok {
				consider(900 + s)
			}
		}
		return best
	}

	// Path-containing query: check relPath, rootName/relPath, and fullPath.
	scorePathTarget := func(target, lowerTarget string, baseOffset int) int {
		trimmed := strings.TrimPrefix(lowerTok, "/")
		lenPen := minInt(len(target), 400)

		if lowerTarget == lowerTok || lowerTarget == trimmed {
			return baseOffset + 10000 - lenPen
		}
		if trimmed != "" && strings.HasSuffix(lowerTarget, "/"+trimmed) {
			return baseOffset + 9200 - lenPen
		}
		if strings.HasPrefix(lowerTarget, lowerTok) || (trimmed != "" && strings.HasPrefix(lowerTarget, trimmed)) {
			return baseOffset + 8800 - lenPen
		}
		if trimmed != "" {
			if pos := strings.Index(lowerTarget, "/"+trimmed); pos >= 0 {
				return baseOffset + 8000 - minInt(pos, 500) - lenPen
			}
		}
		if pos := strings.Index(lowerTarget, lowerTok); pos >= 0 {
			return baseOffset + 7200 - minInt(pos, 500) - lenPen
		}
		fileStart := strings.LastIndexByte(target, '/') + 1
		if s, ok := fuzzyMatchScore(rawTok, lowerTok, target, fileStart); ok {
			return baseOffset + 2500 + s
		}
		return -1
	}

	if isSubseqLower(lowerTok, lowerRel) {
		if s := scorePathTarget(relPath, lowerRel, 400); s >= 0 {
			consider(s)
		}
	}
	if idx.rootName != "" && isSubseqSplitLower(lowerTok, idx.rootNameLower, lowerRel) {
		rootRel := idx.rootName + "/" + relPath
		lowerRootRel := idx.rootNameLower + "/" + lowerRel
		if s := scorePathTarget(rootRel, lowerRootRel, 200); s >= 0 {
			consider(s)
		}
	}
	if idx.rootSlash != "" && isSubseqSplitLower(lowerTok, idx.rootSlashLow, lowerRel) {
		fullSlash := idx.rootSlash + "/" + relPath
		lowerFull := idx.rootSlashLow + "/" + lowerRel
		if best < 0 || strings.HasPrefix(lowerTok, "/") || (len(lowerTok) >= 2 && lowerTok[1] == ':') {
			if s := scorePathTarget(fullSlash, lowerFull, 0); s >= 0 {
				consider(s)
			}
		} else {
			trimmed := strings.TrimPrefix(lowerTok, "/")
			if lowerFull == lowerTok || (trimmed != "" && strings.HasSuffix(lowerFull, "/"+trimmed)) {
				consider(9000 - minInt(len(fullSlash), 400))
			}
		}
	}

	return best
}

func toLowerASCII(b byte) byte {
	if b >= 'A' && b <= 'Z' {
		return b + ('a' - 'A')
	}
	return b
}

func isASCIIString(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] >= 0x80 {
			return false
		}
	}
	return true
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

// fuzzyMatchScore computes a VS Code-style optimal subsequence alignment score with
// bonuses for consecutive runs, path/word separators, filename start, and camelCase boundaries.
// Returns (score >= 1, true) on match, or (0, false) if lowerQuery is not a subsequence of target.
func fuzzyMatchScore(rawQuery, lowerQuery, target string, filenameStart int) (int, bool) {
	if len(lowerQuery) == 0 {
		return 1, true
	}
	if !isASCIIString(lowerQuery) || !isASCIIString(target) {
		return fuzzyMatchScoreUnicode(rawQuery, lowerQuery, target, filenameStart)
	}

	qLen := len(lowerQuery)
	tLen := len(target)
	if qLen > tLen {
		return 0, false
	}

	// Fast zero-allocation subsequence rejection.
	qi := 0
	for ti := 0; ti < tLen && qi < qLen; ti++ {
		if toLowerASCII(target[ti]) == lowerQuery[qi] {
			qi++
		}
	}
	if qi < qLen {
		return 0, false
	}

	// Guard against huge DP matrices on unusually long paths.
	if qLen*tLen > 32768 {
		return fuzzyMatchScoreGreedy(rawQuery, lowerQuery, target, filenameStart), true
	}

	const negInf = -1 << 29
	prevMatch := make([]int, tLen)
	currMatch := make([]int, tLen)
	prevRun := make([]int, tLen)
	currRun := make([]int, tLen)

	// Row 0.
	q0 := lowerQuery[0]
	raw0 := byte(0)
	if len(rawQuery) > 0 {
		raw0 = rawQuery[0]
	}
	for j := 0; j < tLen; j++ {
		if toLowerASCII(target[j]) == q0 {
			prevMatch[j] = fuzzyCharBonus(target, raw0, j, filenameStart) - minInt(j, 32)
			prevRun[j] = 1
		} else {
			prevMatch[j] = negInf
		}
	}

	// Rows 1..qLen-1.
	for i := 1; i < qLen; i++ {
		qiChar := lowerQuery[i]
		rawChar := byte(0)
		if i < len(rawQuery) {
			rawChar = rawQuery[i]
		}
		bestNonConsec := negInf
		for j := 0; j < tLen; j++ {
			currMatch[j] = negInf
			currRun[j] = 0
			if toLowerASCII(target[j]) == qiChar {
				b := fuzzyCharBonus(target, rawChar, j, filenameStart)
				bestVal := negInf
				bestRun := 0

				if j > 0 && prevMatch[j-1] > negInf {
					run := prevRun[j-1] + 1
					consec := 24 + minInt(run, 6)*4
					val := prevMatch[j-1] + b + consec
					bestVal = val
					bestRun = run
				}
				if bestNonConsec > negInf {
					val := bestNonConsec + b
					if val > bestVal {
						bestVal = val
						bestRun = 1
					}
				}
				currMatch[j] = bestVal
				currRun[j] = bestRun
			}

			// Update bestNonConsec for j+1: max_{k <= j-1} (prevMatch[k] - ((j+1) - k - 1)).
			if bestNonConsec > negInf {
				bestNonConsec--
			}
			if j >= 1 && prevMatch[j-1] > negInf {
				cand := prevMatch[j-1] - 1
				if cand > bestNonConsec {
					bestNonConsec = cand
				}
			}
		}
		prevMatch, currMatch = currMatch, prevMatch
		prevRun, currRun = currRun, prevRun
	}

	best := negInf
	for j := 0; j < tLen; j++ {
		if prevMatch[j] > best {
			best = prevMatch[j]
		}
	}
	if best <= negInf/2 {
		return 0, false
	}
	best -= minInt(tLen/2, 200)
	if best < 1 {
		best = 1
	}
	return best, true
}

func fuzzyCharBonus(target string, rawQ byte, j, filenameStart int) int {
	bonus := 16
	if j >= filenameStart {
		bonus += 8
	}
	if j == filenameStart {
		bonus += 24
	}
	if j == 0 {
		bonus += 24
	} else {
		prev := target[j-1]
		cur := target[j]
		if prev == '/' {
			bonus += 28
		} else if prev == '_' || prev == '-' || prev == '.' || prev == ' ' {
			bonus += 20
		} else if cur >= 'A' && cur <= 'Z' && prev >= 'a' && prev <= 'z' {
			bonus += 20
		}
	}
	if rawQ != 0 && target[j] == rawQ {
		bonus += 2
	}
	return bonus
}

func fuzzyMatchScoreGreedy(rawQuery, lowerQuery, target string, filenameStart int) int {
	qi := 0
	run := 0
	score := 200
	for j := 0; j < len(target) && qi < len(lowerQuery); j++ {
		if toLowerASCII(target[j]) == lowerQuery[qi] {
			rawChar := byte(0)
			if qi < len(rawQuery) {
				rawChar = rawQuery[qi]
			}
			run++
			score += fuzzyCharBonus(target, rawChar, j, filenameStart) + minInt(run, 6)*4
			qi++
		} else {
			run = 0
		}
	}
	score -= minInt(len(target)/2, 200)
	if score < 1 {
		score = 1
	}
	return score
}

func fuzzyMatchScoreUnicode(rawQuery, lowerQuery, target string, filenameStart int) (int, bool) {
	qRunes := []rune(lowerQuery)
	tRunes := []rune(strings.ToLower(target))
	if len(qRunes) > len(tRunes) {
		return 0, false
	}
	qi := 0
	run := 0
	score := 200
	for j, r := range tRunes {
		if qi >= len(qRunes) {
			break
		}
		if r == qRunes[qi] {
			qi++
			run++
			score += 16 + minInt(run, 6)*4
			if j == 0 || tRunes[j-1] == '/' || tRunes[j-1] == '_' || tRunes[j-1] == '-' || tRunes[j-1] == '.' || tRunes[j-1] == ' ' {
				score += 24
			}
		} else {
			run = 0
		}
	}
	if qi < len(qRunes) {
		return 0, false
	}
	score -= minInt(len(tRunes)/2, 200)
	if score < 1 {
		score = 1
	}
	return score, true
}
