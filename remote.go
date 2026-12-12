package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

const remoteAssetPrefix = "/__remote__/"

func isASCIIAlpha(b byte) bool {
	return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z')
}

func isWindowsDrivePath(p string) bool {
	return len(p) >= 2 && isASCIIAlpha(p[0]) && p[1] == ':'
}

func isPosixPath(p string) bool {
	if !strings.HasPrefix(p, "/") {
		return false
	}
	if strings.HasPrefix(p, "//") {
		return false
	}
	if len(p) >= 3 && isASCIIAlpha(p[1]) && p[2] == ':' {
		return false
	}
	return true
}

// cleanRemotePath normalizes a remote POSIX or Windows path without consulting the local OS
// or calling local filepath.Abs / os.Stat.
func cleanRemotePath(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}

	if strings.HasPrefix(strings.ToLower(s), "file://") {
		if u, err := url.Parse(s); err == nil {
			p, unescErr := url.PathUnescape(u.Path)
			if unescErr != nil {
				p = u.Path
			}
			if p != "" {
				s = p
			}
		}
	}

	// Normalize /C:/foo -> C:/foo (common from OSC 7 file:// URLs on Windows remotes).
	if len(s) >= 3 && s[0] == '/' && isASCIIAlpha(s[1]) && s[2] == ':' {
		s = s[1:]
	}

	if isWindowsDrivePath(s) {
		drive := strings.ToUpper(s[:1]) + ":"
		rest := strings.ReplaceAll(s[2:], "\\", "/")
		if rest == "" {
			return drive + `\`
		}
		if !strings.HasPrefix(rest, "/") {
			rest = "/" + rest
		}
		cleaned := path.Clean(rest)
		if cleaned == "/" || cleaned == "." {
			return drive + `\`
		}
		return drive + strings.ReplaceAll(cleaned, "/", `\`)
	}

	// POSIX remote path.
	slashed := strings.ReplaceAll(s, "\\", "/")
	cleaned := path.Clean(slashed)
	if cleaned == "." {
		return ""
	}
	return cleaned
}

// joinRemotePath appends a child entry name to a cleaned remote directory path.
func joinRemotePath(dir string, name string) string {
	cleanDir := cleanRemotePath(dir)
	cleanName := strings.Trim(name, `/\`)
	if cleanDir == "" {
		return cleanName
	}
	if cleanName == "" {
		return cleanDir
	}
	if isWindowsDrivePath(cleanDir) {
		if strings.HasSuffix(cleanDir, `\`) {
			return cleanDir + cleanName
		}
		return cleanDir + `\` + cleanName
	}
	if cleanDir == "/" {
		return "/" + cleanName
	}
	return cleanDir + "/" + cleanName
}

// remoteDirName returns the parent directory of a remote POSIX or Windows path.
func remoteDirName(p string) string {
	cleaned := cleanRemotePath(p)
	if cleaned == "" {
		return ""
	}
	if isWindowsDrivePath(cleaned) {
		drive := cleaned[:2]
		rest := strings.ReplaceAll(cleaned[2:], "\\", "/")
		dir := path.Dir(rest)
		if dir == "/" || dir == "." {
			return drive + `\`
		}
		return drive + strings.ReplaceAll(dir, "/", `\`)
	}
	return path.Dir(cleaned)
}

// remoteBaseName returns the final path element of a remote POSIX or Windows path.
func remoteBaseName(p string) string {
	cleaned := cleanRemotePath(p)
	if cleaned == "" {
		return ""
	}
	if isWindowsDrivePath(cleaned) {
		if len(cleaned) <= 3 {
			return cleaned
		}
		rest := strings.TrimRight(strings.ReplaceAll(cleaned[2:], "\\", "/"), "/")
		if rest == "" {
			return cleaned
		}
		return path.Base(rest)
	}
	if cleaned == "/" {
		return "/"
	}
	base := path.Base(cleaned)
	if base == "" || base == "." {
		return cleaned
	}
	return base
}

func normalizeRemotePathForCompare(p string) string {
	cleaned := cleanRemotePath(p)
	if isWindowsDrivePath(cleaned) {
		return strings.ToLower(cleaned)
	}
	return cleaned
}

func remoteRootID(host string, cleanedPath string) string {
	norm := host + "\x00" + normalizeRemotePathForCompare(cleanedPath)
	sum := sha256.Sum256([]byte(norm))
	return hex.EncodeToString(sum[:6])
}

// formatRexCpSpec formats a remote path for `rex cp`:
//   - POSIX:   /a/b     -> :/a/b
//   - Windows: C:\a\b   -> :/C:/a/b
func formatRexCpSpec(remotePath string) string {
	cleaned := cleanRemotePath(remotePath)
	if cleaned == "" {
		return ":"
	}
	if isWindowsDrivePath(cleaned) {
		slashed := strings.ReplaceAll(cleaned, "\\", "/")
		return ":/" + slashed
	}
	if strings.HasPrefix(cleaned, "/") {
		return ":" + cleaned
	}
	return ":/" + strings.TrimPrefix(cleaned, "/")
}

// buildRemoteAssetURL builds `/__remote__/<host>/<encoded-remote-path>` for serving remote
// HTML, Markdown assets, PDFs, images, video, and audio via LocalAssetMiddleware.
func buildRemoteAssetURL(host string, remotePath string) string {
	cleaned := cleanRemotePath(remotePath)
	if host == "" || cleaned == "" {
		return ""
	}
	slashed := strings.ReplaceAll(cleaned, "\\", "/")
	trimmed := strings.TrimPrefix(slashed, "/")
	segments := strings.Split(trimmed, "/")
	encoded := make([]string, 0, len(segments))
	for _, seg := range segments {
		if seg == "" {
			continue
		}
		encoded = append(encoded, url.PathEscape(seg))
	}
	return remoteAssetPrefix + url.PathEscape(host) + "/" + strings.Join(encoded, "/")
}

// reconstructRemotePathFromURLRel converts the decoded path portion after `/__remote__/<host>/`
// back into a clean remote path (Windows drive path or POSIX absolute path).
func reconstructRemotePathFromURLRel(relSlash string) string {
	trimmed := strings.TrimPrefix(relSlash, "/")
	if trimmed == "" {
		return ""
	}
	if isWindowsDrivePath(trimmed) {
		return cleanRemotePath(trimmed)
	}
	return cleanRemotePath("/" + trimmed)
}

// relativeWithinRemoteRoot computes the forward-slash relative path of targetPath inside rootPath
// for either POSIX or Windows remote paths.
func relativeWithinRemoteRoot(rootPath string, targetPath string) (string, bool) {
	cleanRoot := cleanRemotePath(rootPath)
	cleanTarget := cleanRemotePath(targetPath)
	if cleanRoot == "" || cleanTarget == "" {
		return "", false
	}

	rootWin := isWindowsDrivePath(cleanRoot)
	targetWin := isWindowsDrivePath(cleanTarget)
	if rootWin != targetWin {
		return "", false
	}

	if rootWin {
		if !strings.EqualFold(cleanRoot[:2], cleanTarget[:2]) {
			return "", false
		}
		rSlash := strings.TrimRight(strings.ReplaceAll(cleanRoot[2:], "\\", "/"), "/")
		tSlash := strings.ReplaceAll(cleanTarget[2:], "\\", "/")
		if strings.EqualFold(rSlash, strings.TrimRight(tSlash, "/")) {
			return "", true
		}
		prefix := rSlash + "/"
		if len(tSlash) > len(prefix) && strings.EqualFold(tSlash[:len(prefix)], prefix) {
			return tSlash[len(prefix):], true
		}
		return "", false
	}

	// POSIX
	if cleanRoot == cleanTarget {
		return "", true
	}
	if cleanRoot == "/" {
		return strings.TrimPrefix(cleanTarget, "/"), true
	}
	prefix := cleanRoot + "/"
	if strings.HasPrefix(cleanTarget, prefix) {
		return strings.TrimPrefix(cleanTarget, prefix), true
	}
	return "", false
}

// resolveRemotePathFromDir resolves a relative or absolute remote path against a remote directory path.
func resolveRemotePathFromDir(baseRemoteDir string, targetPath string) string {
	cleanTarget := strings.TrimSpace(targetPath)
	if cleanTarget == "" {
		return ""
	}
	if isWindowsDrivePath(cleanTarget) || strings.HasPrefix(cleanTarget, "/") {
		return cleanRemotePath(cleanTarget)
	}

	cleanBase := cleanRemotePath(baseRemoteDir)
	if cleanBase == "" {
		return cleanRemotePath(cleanTarget)
	}

	relSlashed := strings.ReplaceAll(cleanTarget, "\\", "/")
	if isWindowsDrivePath(cleanBase) {
		drive := cleanBase[:2]
		baseRest := strings.ReplaceAll(cleanBase[2:], "\\", "/")
		if !strings.HasPrefix(baseRest, "/") {
			baseRest = "/" + baseRest
		}
		joined := path.Clean(path.Join(baseRest, relSlashed))
		if !strings.HasPrefix(joined, "/") {
			joined = "/" + joined
		}
		if joined == "/" {
			return drive + `\`
		}
		return drive + strings.ReplaceAll(joined, "/", `\`)
	}

	return path.Clean(path.Join(cleanBase, relSlashed))
}

// resolveRemoteRelativePath resolves a Markdown/HTML relative href against a remote file path.
func resolveRemoteRelativePath(baseRemotePath string, href string) string {
	if strings.TrimSpace(baseRemotePath) == "" || strings.TrimSpace(href) == "" {
		return ""
	}
	cleanHref := strings.TrimSpace(href)
	if idx := strings.IndexAny(cleanHref, "?#"); idx >= 0 {
		cleanHref = cleanHref[:idx]
	}
	if cleanHref == "" {
		return ""
	}
	if unesc, err := url.PathUnescape(cleanHref); err == nil {
		cleanHref = unesc
	}

	// Absolute remote link target.
	if isWindowsDrivePath(cleanHref) || strings.HasPrefix(cleanHref, "/") {
		return cleanRemotePath(cleanHref)
	}

	cleanBase := cleanRemotePath(baseRemotePath)
	if cleanBase == "" {
		return ""
	}
	hrefSlashed := strings.ReplaceAll(cleanHref, "\\", "/")

	if isWindowsDrivePath(cleanBase) {
		drive := cleanBase[:2]
		baseDir := path.Dir(strings.ReplaceAll(cleanBase[2:], "\\", "/"))
		joined := path.Clean(path.Join(baseDir, hrefSlashed))
		if !strings.HasPrefix(joined, "/") {
			joined = "/" + joined
		}
		if joined == "/" {
			return drive + `\`
		}
		return drive + strings.ReplaceAll(joined, "/", `\`)
	}

	baseDir := path.Dir(cleanBase)
	return path.Clean(path.Join(baseDir, hrefSlashed))
}

type rexListDirResponse struct {
	Path      string `json:"path"`
	Home      string `json:"home"`
	Status    string `json:"status"`
	Truncated bool   `json:"truncated"`
	Entries   []struct {
		Name    string `json:"name"`
		File    bool   `json:"file"`
		Symlink bool   `json:"symlink"`
	} `json:"entries"`
}

// parseRemoteListDir parses `rex block call ... list_dir` JSON output, filters out configured
// excluded system files (always hidden) and optionally dot-prefixed entries when hideDotfiles
// is enabled, and sorts directories first then case-insensitively by name.
func parseRemoteListDir(data []byte, fallbackDir string, _ bool, excludedFiles []string, hideDotfiles bool) ([]FileEntry, error) {
	var resp rexListDirResponse
	if err := json.Unmarshal(data, &resp); err != nil {
		return nil, fmt.Errorf("unable to parse remote directory listing: %w", err)
	}
	if resp.Status != "" && resp.Status != "ok" {
		return nil, fmt.Errorf("remote list_dir failed: %s", resp.Status)
	}

	baseDir := cleanRemotePath(resp.Path)
	if baseDir == "" {
		baseDir = cleanRemotePath(fallbackDir)
	}

	result := make([]FileEntry, 0, len(resp.Entries))
	for _, entry := range resp.Entries {
		name := entry.Name
		if name == "" || name == "." || name == ".." {
			continue
		}
		if isExcludedFileName(name, excludedFiles) {
			continue
		}
		if shouldHideDotfile(name, hideDotfiles) {
			continue
		}
		isDir := !entry.File
		ext := ""
		if !isDir {
			ext = strings.ToLower(path.Ext(name))
		}
		result = append(result, FileEntry{
			Name:      name,
			Path:      joinRemotePath(baseDir, name),
			IsDir:     isDir,
			Size:      0,
			ModTime:   0,
			Ext:       ext,
			IsHidden:  strings.HasPrefix(name, "."),
			IsIgnored: false,
		})
	}

	sort.Slice(result, func(i, j int) bool {
		if result[i].IsDir != result[j].IsDir {
			return result[i].IsDir
		}
		return strings.ToLower(result[i].Name) < strings.ToLower(result[j].Name)
	})

	return result, nil
}

type remoteCacheEntry struct {
	localPath string
	version   string
	fetchedAt time.Time
}

// RemoteCache manages local cached copies of remote files downloaded via `rex -S <host> cp`
// under `<TempDir>/loupe-remote` so remote previews, editing, and asset serving are fast and atomic.
type RemoteCache struct {
	baseDir string

	mu      sync.Mutex
	entries map[string]*remoteCacheEntry
	locks   map[string]*sync.Mutex
}

func NewRemoteCache() *RemoteCache {
	return NewRemoteCacheInDir(filepath.Join(os.TempDir(), "loupe-remote"))
}

func NewRemoteCacheInDir(baseDir string) *RemoteCache {
	return &RemoteCache{
		baseDir: baseDir,
		entries: make(map[string]*remoteCacheEntry),
		locks:   make(map[string]*sync.Mutex),
	}
}

func (rc *RemoteCache) keyFor(host, remotePath string) string {
	return host + "\x00" + normalizeRemotePathForCompare(remotePath)
}

func (rc *RemoteCache) lockForKey(key string) *sync.Mutex {
	rc.mu.Lock()
	defer rc.mu.Unlock()
	m, ok := rc.locks[key]
	if !ok {
		m = &sync.Mutex{}
		rc.locks[key] = m
	}
	return m
}

func sanitizeCacheHostSegment(host string) string {
	var b strings.Builder
	for i := 0; i < len(host); i++ {
		c := host[i]
		if (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.' {
			b.WriteByte(c)
		} else {
			b.WriteByte('_')
		}
	}
	s := b.String()
	if s == "" || s == "." || s == ".." {
		return "host"
	}
	return s
}

func sanitizeCacheExt(remotePath string) string {
	ext := strings.ToLower(path.Ext(remoteBaseName(remotePath)))
	if len(ext) == 0 || len(ext) > 16 || ext[0] != '.' {
		return ""
	}
	for i := 1; i < len(ext); i++ {
		c := ext[i]
		if !((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')) {
			return ""
		}
	}
	return ext
}

func (rc *RemoteCache) cacheFilePath(host, remotePath string) string {
	sum := sha256.Sum256([]byte(rc.keyFor(host, remotePath)))
	name := hex.EncodeToString(sum[:16]) + sanitizeCacheExt(remotePath)
	return filepath.Join(rc.baseDir, sanitizeCacheHostSegment(host), name)
}

// SeedEntry inserts an already-populated local file into the cache (useful for testing).
func (rc *RemoteCache) SeedEntry(host, remotePath, localPath, version string) {
	key := rc.keyFor(host, remotePath)
	rc.mu.Lock()
	rc.entries[key] = &remoteCacheEntry{
		localPath: localPath,
		version:   version,
		fetchedAt: time.Now(),
	}
	rc.mu.Unlock()
}

// EnsureFetched guarantees a local cached copy of `(host, remotePath)` exists, downloading via
// `rex --autostart=false -S <host> cp :<remotePath> <tmp>` if missing, forceRefresh is true,
// or the `?v=` cache-buster version changed.
func (rc *RemoteCache) EnsureFetched(ctx context.Context, rexBin, host, remotePath string, forceRefresh bool, version string) (string, error) {
	cleaned := cleanRemotePath(remotePath)
	if host == "" || cleaned == "" {
		return "", errors.New("invalid remote host or path")
	}

	key := rc.keyFor(host, cleaned)
	keyMu := rc.lockForKey(key)
	keyMu.Lock()
	defer keyMu.Unlock()

	if !forceRefresh {
		rc.mu.Lock()
		entry, ok := rc.entries[key]
		rc.mu.Unlock()
		if ok && entry != nil {
			if info, err := os.Stat(entry.localPath); err == nil && !info.IsDir() {
				if version == "" || entry.version == version {
					return entry.localPath, nil
				}
				// Avoid immediately re-downloading a file that was just fetched by ReadFileRemote
				// seconds ago before the viewer appended its initial `?v=0` query param.
				if entry.version == "" && time.Since(entry.fetchedAt) < 2*time.Second {
					rc.mu.Lock()
					entry.version = version
					rc.mu.Unlock()
					return entry.localPath, nil
				}
			}
		}
	}

	if rexBin == "" {
		return "", errors.New("rex CLI not found")
	}

	destPath := rc.cacheFilePath(host, cleaned)
	if err := os.MkdirAll(filepath.Dir(destPath), 0755); err != nil {
		return "", err
	}

	tmpFile, err := os.CreateTemp(filepath.Dir(destPath), "dl-*")
	if err != nil {
		return "", err
	}
	tmpPath := tmpFile.Name()
	_ = tmpFile.Close()
	defer func() {
		_ = os.Remove(tmpPath)
	}()

	if err := runRexCp(ctx, rexBin, host, formatRexCpSpec(cleaned), tmpPath); err != nil {
		return "", err
	}

	// Atomically replace cached file (remove first on Windows in case destination exists).
	_ = os.Remove(destPath)
	if err := os.Rename(tmpPath, destPath); err != nil {
		return "", err
	}

	rc.mu.Lock()
	rc.entries[key] = &remoteCacheEntry{
		localPath: destPath,
		version:   version,
		fetchedAt: time.Now(),
	}
	rc.mu.Unlock()

	return destPath, nil
}

// Upload writes content to a temporary local file and uploads it to the remote host via
// `rex --autostart=false -S <host> cp <localSrc> :<remotePath>`, updating the local cache on success.
func (rc *RemoteCache) Upload(ctx context.Context, rexBin, host, remotePath string, content []byte) error {
	cleaned := cleanRemotePath(remotePath)
	if host == "" || cleaned == "" {
		return errors.New("invalid remote host or path")
	}
	if rexBin == "" {
		return errors.New("rex CLI not found")
	}

	key := rc.keyFor(host, cleaned)
	keyMu := rc.lockForKey(key)
	keyMu.Lock()
	defer keyMu.Unlock()

	destPath := rc.cacheFilePath(host, cleaned)
	if err := os.MkdirAll(filepath.Dir(destPath), 0755); err != nil {
		return err
	}

	tmpFile, err := os.CreateTemp(filepath.Dir(destPath), "ul-*")
	if err != nil {
		return err
	}
	tmpPath := tmpFile.Name()
	if _, writeErr := tmpFile.Write(content); writeErr != nil {
		_ = tmpFile.Close()
		_ = os.Remove(tmpPath)
		return writeErr
	}
	if closeErr := tmpFile.Close(); closeErr != nil {
		_ = os.Remove(tmpPath)
		return closeErr
	}
	defer func() {
		_ = os.Remove(tmpPath)
	}()

	if err := runRexCp(ctx, rexBin, host, tmpPath, formatRexCpSpec(cleaned)); err != nil {
		return err
	}

	_ = os.Remove(destPath)
	if renameErr := os.Rename(tmpPath, destPath); renameErr == nil {
		rc.mu.Lock()
		rc.entries[key] = &remoteCacheEntry{
			localPath: destPath,
			version:   "",
			fetchedAt: time.Now(),
		}
		rc.mu.Unlock()
	}

	return nil
}

// DownloadTo copies a remote file directly to a user-chosen local destination path.
func (rc *RemoteCache) DownloadTo(ctx context.Context, rexBin, host, remotePath, localDest string) error {
	cleaned := cleanRemotePath(remotePath)
	if host == "" || cleaned == "" || strings.TrimSpace(localDest) == "" {
		return errors.New("invalid remote download arguments")
	}
	if rexBin == "" {
		return errors.New("rex CLI not found")
	}
	return runRexCp(ctx, rexBin, host, formatRexCpSpec(cleaned), localDest)
}

func runRexCp(ctx context.Context, rexBin, host, src, dst string) error {
	args := []string{"--autostart=false", "-S", host, "cp", src, dst}
	cmd := exec.CommandContext(ctx, rexBin, args...)
	hideCmdWindow(cmd)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg != "" {
			return fmt.Errorf("rex cp failed: %s", msg)
		}
		return fmt.Errorf("rex cp failed: %w", err)
	}
	return nil
}
