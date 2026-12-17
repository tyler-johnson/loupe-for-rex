package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

const localAssetPrefix = "/__local__/"

// RootRegistry tracks approved workspace root directories mapped to stable short IDs.
type RootRegistry struct {
	mu      sync.RWMutex
	byID    map[string]string // rootID -> canonical absolute path
	byNorm  map[string]string // normalizePathForCompare(absPath) -> rootID
}

func NewRootRegistry() *RootRegistry {
	return &RootRegistry{
		byID:   make(map[string]string),
		byNorm: make(map[string]string),
	}
}

// RegisterRoot registers an absolute workspace directory and returns its stable root ID.
func (rr *RootRegistry) RegisterRoot(rawPath string) string {
	if rawPath == "" {
		return ""
	}
	absPath, err := filepath.Abs(filepath.Clean(rawPath))
	if err != nil {
		return ""
	}
	norm := normalizePathForCompare(absPath)

	rr.mu.Lock()
	defer rr.mu.Unlock()

	if existingID, ok := rr.byNorm[norm]; ok {
		return existingID
	}

	sum := sha256.Sum256([]byte(norm))
	rootID := hex.EncodeToString(sum[:6])
	rr.byID[rootID] = absPath
	rr.byNorm[norm] = rootID
	return rootID
}

// GetRootPath returns the registered absolute path for rootID.
func (rr *RootRegistry) GetRootPath(rootID string) (string, bool) {
	rr.mu.RLock()
	defer rr.mu.RUnlock()
	p, ok := rr.byID[rootID]
	return p, ok
}

// ResolveLocalURL converts an absolute file path inside any registered root
// into a safe `/__local__/<rootID>/<encoded-relative-path>` URL.
func (rr *RootRegistry) ResolveLocalURL(absFilePath string) (string, bool) {
	cleanFile, err := filepath.Abs(filepath.Clean(absFilePath))
	if err != nil {
		return "", false
	}

	rr.mu.RLock()
	defer rr.mu.RUnlock()

	var bestRootID string
	var bestRel string
	bestRootLen := -1

	for rootID, rootPath := range rr.byID {
		rel, ok := relativeWithinRoot(rootPath, cleanFile)
		if !ok {
			continue
		}
		if len(rootPath) > bestRootLen {
			bestRootLen = len(rootPath)
			bestRootID = rootID
			bestRel = rel
		}
	}

	if bestRootID == "" {
		return "", false
	}

	slashRel := filepath.ToSlash(bestRel)
	segments := strings.Split(slashRel, "/")
	for i, seg := range segments {
		segments[i] = url.PathEscape(seg)
	}
	return localAssetPrefix + bestRootID + "/" + strings.Join(segments, "/"), true
}

// isPathWithinRoot returns true iff target is equal to or inside root.
func isPathWithinRoot(rootPath, targetPath string) bool {
	_, ok := relativeWithinRoot(rootPath, targetPath)
	return ok
}

func relativeWithinRoot(rootPath, targetPath string) (string, bool) {
	cleanRoot := filepath.Clean(rootPath)
	cleanTarget := filepath.Clean(targetPath)

	// Compare volumes cleanly on Windows (case-insensitive drive letters).
	if !strings.EqualFold(filepath.VolumeName(cleanRoot), filepath.VolumeName(cleanTarget)) {
		return "", false
	}

	rel, err := filepath.Rel(cleanRoot, cleanTarget)
	if err != nil {
		return "", false
	}
	if rel == "." {
		return "", true
	}
	if rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
		return "", false
	}
	return rel, true
}

func (rr *RootRegistry) isWithinAnyRegisteredRoot(targetPath string) bool {
	rr.mu.RLock()
	defer rr.mu.RUnlock()
	for _, rootPath := range rr.byID {
		if isPathWithinRoot(rootPath, targetPath) {
			return true
		}
	}
	return false
}

// LocalAssetMiddleware serves local workspace files under `/__local__/<root-id>/<relative-path>`
// and remote Rex host files under `/__remote__/<host>/<encoded-remote-path>` using http.ServeContent
// so Range requests (206 Partial Content) work automatically for video/audio scrubbing on both
// WebView2 and WKWebView.
func LocalAssetMiddleware(registry *RootRegistry, rex *RexService, remoteCache *RemoteCache) application.Middleware {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if strings.HasPrefix(r.URL.Path, gitAssetPrefix) {
				serveGitAsset(w, r, registry)
				return
			}
			if strings.HasPrefix(r.URL.Path, remoteAssetPrefix) {
				serveRemoteAsset(w, r, rex, remoteCache)
				return
			}
			if !strings.HasPrefix(r.URL.Path, localAssetPrefix) {
				next.ServeHTTP(w, r)
				return
			}

			if r.Method != http.MethodGet && r.Method != http.MethodHead {
				http.Error(w, "Method Not Allowed", http.StatusMethodNotAllowed)
				return
			}

			trimmed := strings.TrimPrefix(r.URL.Path, localAssetPrefix)
			slashIdx := strings.IndexByte(trimmed, '/')
			if slashIdx <= 0 {
				http.NotFound(w, r)
				return
			}

			rootID := trimmed[:slashIdx]
			relSlash := trimmed[slashIdx+1:]
			if relSlash == "" || strings.ContainsRune(relSlash, '\x00') {
				http.NotFound(w, r)
				return
			}

			rootPath, ok := registry.GetRootPath(rootID)
			if !ok {
				http.NotFound(w, r)
				return
			}

			// Reject explicit parent-directory segments before joining.
			for _, seg := range strings.Split(relSlash, "/") {
				if seg == ".." {
					http.Error(w, "Forbidden", http.StatusForbidden)
					return
				}
			}

			relOS := filepath.FromSlash(relSlash)
			fullPath := filepath.Clean(filepath.Join(rootPath, relOS))
			if !isPathWithinRoot(rootPath, fullPath) {
				http.Error(w, "Forbidden", http.StatusForbidden)
				return
			}

			// Verify symlinks do not escape all registered workspace roots.
			if resolvedPath, err := filepath.EvalSymlinks(fullPath); err == nil {
				resolvedRoot, rootErr := filepath.EvalSymlinks(rootPath)
				if rootErr == nil {
					if !isPathWithinRoot(resolvedRoot, resolvedPath) && !registry.isWithinAnyRegisteredRoot(resolvedPath) {
						http.Error(w, "Forbidden", http.StatusForbidden)
						return
					}
				}
			}

			info, err := os.Stat(fullPath)
			if err != nil {
				http.NotFound(w, r)
				return
			}
			if info.IsDir() {
				indexPath := filepath.Join(fullPath, "index.html")
				if idxInfo, idxErr := os.Stat(indexPath); idxErr == nil && !idxInfo.IsDir() {
					fullPath = indexPath
					info = idxInfo
				} else {
					http.Error(w, "Forbidden", http.StatusForbidden)
					return
				}
			}

			file, err := os.Open(fullPath)
			if err != nil {
				http.Error(w, "Unable to open file", http.StatusInternalServerError)
				return
			}
			defer file.Close()

			contentType := detectLocalContentType(fullPath, file)
			if contentType != "" {
				w.Header().Set("Content-Type", contentType)
			}

			ext := strings.ToLower(filepath.Ext(fullPath))
			if isInlineAssetExt(ext) {
				w.Header().Set("Content-Disposition", "inline")
			}

			w.Header().Set("Cache-Control", "no-cache")
			w.Header().Set("X-Content-Type-Options", "nosniff")

			http.ServeContent(w, r, info.Name(), info.ModTime(), file)
		})
	}
}

func hasTraversalOrNull(raw string) (hasNull bool, hasTraversal bool) {
	if strings.ContainsRune(raw, '\x00') {
		return true, false
	}
	for _, part := range strings.FieldsFunc(raw, func(r rune) bool { return r == '/' || r == '\\' }) {
		if part == ".." {
			return false, true
		}
		if dec, err := url.PathUnescape(part); err == nil {
			if strings.ContainsRune(dec, '\x00') {
				return true, false
			}
			for _, sub := range strings.FieldsFunc(dec, func(r rune) bool { return r == '/' || r == '\\' }) {
				if sub == ".." {
					return false, true
				}
			}
		}
	}
	return false, false
}

func serveRemoteAsset(w http.ResponseWriter, r *http.Request, rex *RexService, remoteCache *RemoteCache) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "Method Not Allowed", http.StatusMethodNotAllowed)
		return
	}

	if rex == nil || (remoteCache == nil && rex.demo == nil) {
		http.NotFound(w, r)
		return
	}

	// Inspect raw path as well as decoded path for encoded traversal attempts (e.g. %2e%2e).
	rawToCheck := r.URL.Path
	if r.URL.RawPath != "" {
		rawToCheck = r.URL.RawPath
	}
	if nullByte, traversal := hasTraversalOrNull(rawToCheck); nullByte {
		http.NotFound(w, r)
		return
	} else if traversal {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}

	trimmed := strings.TrimPrefix(r.URL.Path, remoteAssetPrefix)
	slashIdx := strings.IndexByte(trimmed, '/')
	if slashIdx <= 0 {
		http.NotFound(w, r)
		return
	}

	host := trimmed[:slashIdx]
	relSlash := trimmed[slashIdx+1:]
	if relSlash == "" {
		http.NotFound(w, r)
		return
	}
	if nullByte, traversal := hasTraversalOrNull(relSlash); nullByte {
		http.NotFound(w, r)
		return
	} else if traversal {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}

	if !rex.IsRemoteHostAllowed(host) {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}

	remotePath := reconstructRemotePathFromURLRel(relSlash)
	if remotePath == "" {
		http.NotFound(w, r)
		return
	}
	if strings.HasSuffix(r.URL.Path, "/") {
		remotePath = joinRemotePath(remotePath, "index.html")
	}

	var cachedPath string
	if rex.demo != nil {
		localPath, ok := rex.demo.ResolveRemoteLocalPath(host, remotePath)
		if !ok {
			http.NotFound(w, r)
			return
		}
		if st, statErr := os.Stat(localPath); statErr == nil && st.IsDir() {
			indexPath := filepath.Join(localPath, "index.html")
			if idxInfo, idxErr := os.Stat(indexPath); idxErr == nil && !idxInfo.IsDir() {
				localPath = indexPath
			}
		}
		cachedPath = localPath
	} else {
		version := r.URL.Query().Get("v")
		var err error
		cachedPath, err = remoteCache.EnsureFetched(r.Context(), rex.GetRexBinary(), host, remotePath, false, version)
		if err != nil {
			http.NotFound(w, r)
			return
		}
	}

	info, err := os.Stat(cachedPath)
	if err != nil || info.IsDir() {
		http.NotFound(w, r)
		return
	}

	file, err := os.Open(cachedPath)
	if err != nil {
		http.Error(w, "Unable to open cached remote file", http.StatusInternalServerError)
		return
	}
	defer file.Close()

	contentType := detectLocalContentType(cachedPath, file)
	if contentType != "" {
		w.Header().Set("Content-Type", contentType)
	}

	ext := strings.ToLower(filepath.Ext(cachedPath))
	if isInlineAssetExt(ext) {
		w.Header().Set("Content-Disposition", "inline")
	}

	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("X-Content-Type-Options", "nosniff")

	http.ServeContent(w, r, remoteBaseName(remotePath), info.ModTime(), file)
}

func serveGitAsset(w http.ResponseWriter, r *http.Request, registry *RootRegistry) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "Method Not Allowed", http.StatusMethodNotAllowed)
		return
	}
	if registry == nil {
		http.NotFound(w, r)
		return
	}

	// Check raw/escaped URL path for encoded traversal or NUL bytes before segment parsing.
	escapedPath := r.URL.EscapedPath()
	rawToCheck := r.URL.RawPath
	if rawToCheck == "" {
		rawToCheck = escapedPath
	}
	if nullByte, traversal := hasTraversalOrNull(rawToCheck); nullByte {
		http.NotFound(w, r)
		return
	} else if traversal {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}
	if nullByte, traversal := hasTraversalOrNull(r.URL.Path); nullByte {
		http.NotFound(w, r)
		return
	} else if traversal {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}

	trimmed := strings.TrimPrefix(escapedPath, gitAssetPrefix)
	slash1 := strings.IndexByte(trimmed, '/')
	if slash1 <= 0 {
		http.NotFound(w, r)
		return
	}
	rootIDRaw := trimmed[:slash1]
	rest := trimmed[slash1+1:]
	slash2 := strings.IndexByte(rest, '/')
	if slash2 <= 0 {
		http.NotFound(w, r)
		return
	}
	refRaw := rest[:slash2]
	relRaw := rest[slash2+1:]

	rootID, err := url.PathUnescape(rootIDRaw)
	if err != nil || rootID == "" {
		http.NotFound(w, r)
		return
	}
	ref, err := url.PathUnescape(refRaw)
	if err != nil || !isSafeGitRef(ref) {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}

	trailingSlash := strings.HasSuffix(relRaw, "/")
	if relRaw == "" && !trailingSlash {
		http.NotFound(w, r)
		return
	}

	rawSegs := strings.Split(relRaw, "/")
	decodedSegs := make([]string, 0, len(rawSegs))
	for _, seg := range rawSegs {
		if seg == "" {
			continue
		}
		dec, decErr := url.PathUnescape(seg)
		if decErr != nil {
			http.NotFound(w, r)
			return
		}
		if strings.ContainsRune(dec, '\x00') {
			http.NotFound(w, r)
			return
		}
		if dec == ".." || strings.ContainsAny(dec, `/\`) {
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}
		if dec != "." {
			decodedSegs = append(decodedSegs, dec)
		}
	}
	if len(decodedSegs) == 0 {
		if trailingSlash {
			decodedSegs = []string{"index.html"}
			trailingSlash = false
		} else {
			http.NotFound(w, r)
			return
		}
	}

	relPath, validRel := validateGitRelPath(strings.Join(decodedSegs, "/"))
	if !validRel {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}

	rootPath, ok := registry.GetRootPath(rootID)
	if !ok {
		http.NotFound(w, r)
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), gitCmdTimeout)
	defer cancel()

	data, servedRel, found, err := loadGitBlobForMiddleware(ctx, rootPath, ref, relPath, trailingSlash)
	if err != nil || !found {
		http.NotFound(w, r)
		return
	}

	contentType := detectContentTypeByPathAndBytes(servedRel, data)
	if contentType != "" {
		w.Header().Set("Content-Type", contentType)
	}
	ext := strings.ToLower(path.Ext(servedRel))
	if isInlineAssetExt(ext) {
		w.Header().Set("Content-Disposition", "inline")
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")

	http.ServeContent(w, r, path.Base(servedRel), time.Time{}, bytes.NewReader(data))
}

func detectContentTypeByPathAndBytes(filePath string, data []byte) string {
	if ct := detectContentTypeByExt(filePath); ct != "" {
		return ct
	}
	if len(data) == 0 {
		return "application/octet-stream"
	}
	sample := data
	if len(sample) > 512 {
		sample = sample[:512]
	}
	return http.DetectContentType(sample)
}

func detectContentTypeByExt(filePath string) string {
	ext := strings.ToLower(filepath.Ext(filePath))
	switch ext {
	case ".html", ".htm":
		return "text/html; charset=utf-8"
	case ".css":
		return "text/css; charset=utf-8"
	case ".js", ".mjs", ".cjs":
		return "application/javascript; charset=utf-8"
	case ".json":
		return "application/json; charset=utf-8"
	case ".svg":
		return "image/svg+xml"
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".webp":
		return "image/webp"
	case ".gif":
		return "image/gif"
	case ".ico":
		return "image/x-icon"
	case ".avif":
		return "image/avif"
	case ".pdf":
		return "application/pdf"
	case ".mp4", ".m4v":
		return "video/mp4"
	case ".webm":
		return "video/webm"
	case ".mov":
		return "video/quicktime"
	case ".ogv":
		return "video/ogg"
	case ".ogg":
		return "audio/ogg"
	case ".mp3":
		return "audio/mpeg"
	case ".wav":
		return "audio/wav"
	case ".m4a":
		return "audio/mp4"
	case ".flac":
		return "audio/flac"
	case ".wasm":
		return "application/wasm"
	case ".woff":
		return "font/woff"
	case ".woff2":
		return "font/woff2"
	case ".ttf":
		return "font/ttf"
	case ".otf":
		return "font/otf"
	case ".xml":
		return "application/xml; charset=utf-8"
	case ".md", ".mdx", ".txt":
		return "text/plain; charset=utf-8"
	}
	if byExt := mime.TypeByExtension(ext); byExt != "" {
		return byExt
	}
	return ""
}

func detectLocalContentType(filePath string, file *os.File) string {
	if ct := detectContentTypeByExt(filePath); ct != "" {
		return ct
	}

	// Sniff first 512 bytes and rewind so http.ServeContent reads from byte 0.
	buf := make([]byte, 512)
	n, err := file.Read(buf)
	_, _ = file.Seek(0, io.SeekStart)
	if err != nil && err != io.EOF {
		return "application/octet-stream"
	}
	if n == 0 {
		return "application/octet-stream"
	}
	return http.DetectContentType(buf[:n])
}

func isInlineAssetExt(ext string) bool {
	switch ext {
	case ".pdf", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".ico", ".avif", ".svg",
		".mp4", ".webm", ".mov", ".m4v", ".ogg", ".ogv", ".mp3", ".wav", ".m4a", ".flac",
		".html", ".htm":
		return true
	default:
		return false
	}
}
