package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

const (
	defaultGitHubAPIBaseURL      = "https://api.github.com"
	defaultGitHubWebBaseURL      = "https://github.com"
	defaultGitHubReleasesPageURL = "https://github.com/" + GitHubRepo + "/releases"
	updateCheckTimeout           = 10 * time.Second
	updateDownloadTimeout        = 10 * time.Minute
	startupUpdateCheckDelay      = 4 * time.Second
	defaultUpdateCheckInterval   = 24 * time.Hour
)

// UpdateInfo describes the latest GitHub Release check result for Loupe for Rex.
type UpdateInfo struct {
	CurrentVersion  string `json:"currentVersion"`
	LatestVersion   string `json:"latestVersion"`
	UpdateAvailable bool   `json:"updateAvailable"`
	IsDevBuild      bool   `json:"isDevBuild"`
	ReleaseURL      string `json:"releaseUrl"`
	ReleaseNotes    string `json:"releaseNotes"`
	PublishedAt     string `json:"publishedAt"`
	AssetName       string `json:"assetName"`
	AssetURL        string `json:"assetUrl"`
	AssetSize       int64  `json:"assetSize"`
	ChecksumsURL    string `json:"checksumsUrl"`
	InstallKind     string `json:"installKind"` // "installer" | "portable" | "app-bundle" | "appimage" | "manual"
	CheckedAt       string `json:"checkedAt"`
	Error           string `json:"error"`
}

// UpdateProgressEvent streams download, verification, extraction, and install progress to the frontend.
type UpdateProgressEvent struct {
	Stage      string `json:"stage"` // "downloading" | "verifying" | "extracting" | "installing" | "ready" | "error"
	Downloaded int64  `json:"downloaded"`
	Total      int64  `json:"total"`
	Percent    int    `json:"percent"`
	Message    string `json:"message"`
}

type githubRelease struct {
	TagName     string               `json:"tag_name"`
	HTMLURL     string               `json:"html_url"`
	Body        string               `json:"body"`
	PublishedAt string               `json:"published_at"`
	Assets      []githubReleaseAsset `json:"assets"`
}

type githubReleaseAsset struct {
	Name               string `json:"name"`
	BrowserDownloadURL string `json:"browser_download_url"`
	Size               int64  `json:"size"`
}

type parsedSemver struct {
	major      int
	minor      int
	patch      int
	prerelease []string
}

func parseSemver(raw string) (parsedSemver, bool) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return parsedSemver{}, false
	}
	if s[0] == 'v' || s[0] == 'V' {
		s = s[1:]
	}
	if plusIdx := strings.IndexByte(s, '+'); plusIdx >= 0 {
		s = s[:plusIdx]
	}

	var preParts []string
	if dashIdx := strings.IndexByte(s, '-'); dashIdx >= 0 {
		preStr := s[dashIdx+1:]
		s = s[:dashIdx]
		if preStr == "" {
			return parsedSemver{}, false
		}
		preParts = strings.Split(preStr, ".")
		for _, part := range preParts {
			if part == "" {
				return parsedSemver{}, false
			}
		}
	}

	coreParts := strings.Split(s, ".")
	if len(coreParts) < 2 || len(coreParts) > 3 {
		return parsedSemver{}, false
	}

	nums := [3]int{}
	for i, part := range coreParts {
		if part == "" {
			return parsedSemver{}, false
		}
		for j := 0; j < len(part); j++ {
			if part[j] < '0' || part[j] > '9' {
				return parsedSemver{}, false
			}
		}
		n, err := strconv.Atoi(part)
		if err != nil || n < 0 {
			return parsedSemver{}, false
		}
		nums[i] = n
	}

	return parsedSemver{
		major:      nums[0],
		minor:      nums[1],
		patch:      nums[2],
		prerelease: preParts,
	}, true
}

func isDevVersion(v string) bool {
	trimmed := strings.TrimSpace(v)
	if trimmed == "" || strings.EqualFold(trimmed, "dev") {
		return true
	}
	_, ok := parseSemver(trimmed)
	return !ok
}

func isAllDigits(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

// compareSemver compares two semantic versions (ignoring optional leading "v").
// Returns -1 if a < b, 0 if a == b, and 1 if a > b.
// Non-semver strings (such as "dev") sort below any valid semver.
func compareSemver(a, b string) int {
	pa, okA := parseSemver(a)
	pb, okB := parseSemver(b)
	if !okA && !okB {
		return 0
	}
	if !okA {
		return -1
	}
	if !okB {
		return 1
	}

	if pa.major != pb.major {
		if pa.major < pb.major {
			return -1
		}
		return 1
	}
	if pa.minor != pb.minor {
		if pa.minor < pb.minor {
			return -1
		}
		return 1
	}
	if pa.patch != pb.patch {
		if pa.patch < pb.patch {
			return -1
		}
		return 1
	}

	// Prerelease versions have lower precedence than the associated normal release.
	if len(pa.prerelease) == 0 && len(pb.prerelease) == 0 {
		return 0
	}
	if len(pa.prerelease) == 0 {
		return 1
	}
	if len(pb.prerelease) == 0 {
		return -1
	}

	minLen := len(pa.prerelease)
	if len(pb.prerelease) < minLen {
		minLen = len(pb.prerelease)
	}
	for i := 0; i < minLen; i++ {
		ai := pa.prerelease[i]
		bi := pb.prerelease[i]
		if ai == bi {
			continue
		}
		aNum := isAllDigits(ai)
		bNum := isAllDigits(bi)
		switch {
		case aNum && bNum:
			an, _ := strconv.Atoi(ai)
			bn, _ := strconv.Atoi(bi)
			if an < bn {
				return -1
			}
			if an > bn {
				return 1
			}
		case aNum && !bNum:
			return -1
		case !aNum && bNum:
			return 1
		default:
			if ai < bi {
				return -1
			}
			return 1
		}
	}

	if len(pa.prerelease) < len(pb.prerelease) {
		return -1
	}
	if len(pa.prerelease) > len(pb.prerelease) {
		return 1
	}
	return 0
}

func isWindowsInstalledCopy(exePath string) bool {
	trimmed := strings.TrimSpace(exePath)
	if trimmed == "" {
		return false
	}

	dir := filepath.Dir(trimmed)
	if fileExists(filepath.Join(dir, "uninstall.exe")) || fileExists(filepath.Join(dir, "Uninstall.exe")) {
		return true
	}

	norm := strings.ToLower(strings.ReplaceAll(trimmed, `\`, "/"))
	if strings.Contains(norm, "/program files/") ||
		strings.Contains(norm, "/program files (x86)/") ||
		strings.Contains(norm, "/appdata/local/programs/loupe for rex/") {
		return true
	}

	if localAppData := strings.TrimSpace(os.Getenv("LOCALAPPDATA")); localAppData != "" {
		installPrefix := strings.ToLower(strings.ReplaceAll(filepath.Join(localAppData, "Programs", "Loupe for Rex"), `\`, "/"))
		if strings.HasPrefix(norm, installPrefix+"/") {
			return true
		}
	}

	return false
}

func macAppBundlePath(exePath string) string {
	norm := strings.ReplaceAll(strings.TrimSpace(exePath), `\`, "/")
	if norm == "" {
		return ""
	}
	lower := strings.ToLower(norm)
	const marker = ".app/contents/macos/"
	idx := strings.Index(lower, marker)
	if idx < 0 {
		return ""
	}
	return norm[:idx+len(".app")]
}

func isDirWritable(dir string) bool {
	tmp, err := os.CreateTemp(dir, ".loupe-write-test-*")
	if err != nil {
		return false
	}
	name := tmp.Name()
	_ = tmp.Close()
	_ = os.Remove(name)
	return true
}

func isWritableMacAppBundle(exePath string) bool {
	bundle := macAppBundlePath(exePath)
	if bundle == "" {
		return false
	}
	lower := strings.ToLower(bundle)
	if strings.Contains(lower, "/apptranslocation/") || strings.HasPrefix(lower, "/volumes/") {
		return false
	}

	parentDir := filepath.Dir(filepath.FromSlash(bundle))
	if dirExists(parentDir) {
		return isDirWritable(parentDir)
	}
	// When running unit tests on a non-macOS host with synthetic POSIX bundle paths
	// like "/Applications/Loupe for Rex.app/Contents/MacOS/loupe", treat them as writable bundles.
	return runtime.GOOS != "darwin"
}

func findAssetBySuffix(assets []githubReleaseAsset, suffix string) *githubReleaseAsset {
	want := strings.ToLower(suffix)
	for i := range assets {
		if strings.HasSuffix(strings.ToLower(assets[i].Name), want) {
			return &assets[i]
		}
	}
	return nil
}

func selectReleaseAsset(assets []githubReleaseAsset, goos, goarch, exePath string) (*githubReleaseAsset, string, string) {
	return selectReleaseAssetWithEnv(assets, goos, goarch, exePath, isWritableMacAppBundle, os.Getenv("APPIMAGE"))
}

func selectReleaseAssetWithEnv(
	assets []githubReleaseAsset,
	goos, goarch, exePath string,
	writableMacBundleFn func(string) bool,
	appImageEnv string,
) (*githubReleaseAsset, string, string) {
	checksumsURL := ""
	for i := range assets {
		if strings.EqualFold(assets[i].Name, "SHA256SUMS.txt") {
			checksumsURL = assets[i].BrowserDownloadURL
			break
		}
	}

	arch := strings.ToLower(strings.TrimSpace(goarch))
	if arch == "" {
		arch = runtime.GOARCH
	}

	switch strings.ToLower(strings.TrimSpace(goos)) {
	case "windows":
		if arch == "amd64" && isWindowsInstalledCopy(exePath) {
			if a := findAssetBySuffix(assets, "-windows-amd64-setup.exe"); a != nil {
				return a, checksumsURL, "installer"
			}
		}
		if a := findAssetBySuffix(assets, fmt.Sprintf("-windows-%s-portable.zip", arch)); a != nil {
			return a, checksumsURL, "portable"
		}
		return nil, checksumsURL, "manual"

	case "darwin":
		if writableMacBundleFn != nil && writableMacBundleFn(exePath) {
			if a := findAssetBySuffix(assets, "-macos-universal.zip"); a != nil {
				return a, checksumsURL, "app-bundle"
			}
		}
		if a := findAssetBySuffix(assets, "-macos-universal.dmg"); a != nil {
			return a, checksumsURL, "manual"
		}
		return nil, checksumsURL, "manual"

	case "linux":
		if strings.TrimSpace(appImageEnv) != "" {
			if a := findAssetBySuffix(assets, fmt.Sprintf("-linux-%s.AppImage", arch)); a != nil {
				return a, checksumsURL, "appimage"
			}
		}
		if a := findAssetBySuffix(assets, fmt.Sprintf("-linux-%s.deb", arch)); a != nil {
			return a, checksumsURL, "manual"
		}
		if a := findAssetBySuffix(assets, fmt.Sprintf("-linux-%s.tar.gz", arch)); a != nil {
			return a, checksumsURL, "manual"
		}
		return nil, checksumsURL, "manual"

	default:
		return nil, checksumsURL, "manual"
	}
}

func parseSHA256Sums(content string) map[string]string {
	out := make(map[string]string)
	for _, rawLine := range strings.Split(content, "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		hash := strings.ToLower(strings.TrimSpace(fields[0]))
		if len(hash) != 64 {
			continue
		}
		name := strings.TrimSpace(strings.Join(fields[1:], " "))
		name = strings.TrimPrefix(name, "*")
		name = strings.TrimPrefix(name, "./")
		name = filepath.Base(name)
		if name != "" {
			out[name] = hash
		}
	}
	return out
}

func verifyFileSHA256(filePath, expectedHex string) error {
	f, err := os.Open(filePath)
	if err != nil {
		return err
	}
	defer f.Close()

	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return err
	}
	actual := strings.ToLower(hex.EncodeToString(h.Sum(nil)))
	expected := strings.ToLower(strings.TrimSpace(expectedHex))
	if actual != expected {
		return fmt.Errorf("SHA-256 checksum mismatch (expected %s, got %s)", expected, actual)
	}
	return nil
}

// UpdateService manages GitHub Releases update checks, verified downloads, and cross-platform install/swap.
type UpdateService struct {
	app               *application.App
	settings          *SettingsService
	demo              *DemoBackend
	disableAutoChecks bool
	apiBaseURL        string
	webBaseURL        string
	versionOverride   string
	httpClient        *http.Client
	exePathFn         func() (string, error)
	goos              string
	goarch            string
	checkInterval     time.Duration
	initialDelay      time.Duration

	mu          sync.Mutex
	lastInfo    *UpdateInfo
	lastETag    string
	lastRelease *githubRelease
	updating    bool
	runCtx      context.Context
	runCancel   context.CancelFunc
	loopDone    chan struct{}
}

func NewUpdateService(settings *SettingsService) *UpdateService {
	return &UpdateService{
		settings:      settings,
		apiBaseURL:    defaultGitHubAPIBaseURL,
		webBaseURL:    defaultGitHubWebBaseURL,
		exePathFn:     os.Executable,
		goos:          runtime.GOOS,
		goarch:        runtime.GOARCH,
		checkInterval: defaultUpdateCheckInterval,
		initialDelay:  startupUpdateCheckDelay,
	}
}

func (u *UpdateService) setApp(app *application.App) {
	u.mu.Lock()
	u.app = app
	u.mu.Unlock()
}

func (u *UpdateService) setDemo(demo *DemoBackend) {
	u.mu.Lock()
	u.demo = demo
	u.mu.Unlock()
}

func (u *UpdateService) setDisableAutoChecks(disabled bool) {
	u.mu.Lock()
	u.disableAutoChecks = disabled
	u.mu.Unlock()
}

func (u *UpdateService) currentVersion() string {
	if strings.TrimSpace(u.versionOverride) != "" {
		return strings.TrimSpace(u.versionOverride)
	}
	return strings.TrimSpace(AppVersion)
}

func (u *UpdateService) GetCurrentVersion() string {
	return u.currentVersion()
}

func (u *UpdateService) GetLatestUpdateInfo() *UpdateInfo {
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.lastInfo == nil {
		return nil
	}
	cp := *u.lastInfo
	return &cp
}

func (u *UpdateService) ServiceStartup(ctx context.Context, _ application.ServiceOptions) error {
	u.mu.Lock()
	demo := u.demo
	disableAuto := u.disableAutoChecks
	alreadyRunning := u.loopDone != nil
	u.mu.Unlock()
	if demo != nil || disableAuto {
		// Never run passive background update checks in --demo or isolated --session windows.
		return nil
	}

	if isDevVersion(u.currentVersion()) {
		return nil
	}

	if alreadyRunning {
		return nil
	}

	if ctx == nil {
		ctx = context.Background()
	}

	delay := u.initialDelay
	if delay < 0 {
		delay = startupUpdateCheckDelay
	}
	interval := u.checkInterval
	if interval <= 0 {
		interval = defaultUpdateCheckInterval
	}

	runCtx, runCancel := context.WithCancel(ctx)
	done := make(chan struct{})

	u.mu.Lock()
	u.runCtx = runCtx
	u.runCancel = runCancel
	u.loopDone = done
	u.mu.Unlock()

	go func() {
		defer close(done)

		if delay > 0 {
			timer := time.NewTimer(delay)
			select {
			case <-runCtx.Done():
				timer.Stop()
				return
			case <-timer.C:
			}
		}

		u.runAutomaticCheck(runCtx)

		ticker := time.NewTicker(interval)
		defer ticker.Stop()

		for {
			select {
			case <-runCtx.Done():
				return
			case <-ticker.C:
				u.runAutomaticCheck(runCtx)
			}
		}
	}()

	return nil
}

func (u *UpdateService) runAutomaticCheck(ctx context.Context) {
	if ctx.Err() != nil {
		return
	}

	u.mu.Lock()
	if u.demo != nil || u.disableAutoChecks || u.updating {
		u.mu.Unlock()
		return
	}
	app := u.app
	u.mu.Unlock()

	// Re-read setting dynamically on each startup/periodic tick so toggling takes effect immediately.
	if u.settings != nil && !u.settings.GetSettings().CheckForUpdates {
		return
	}

	info := u.checkForUpdates(ctx, false)
	if ctx.Err() != nil {
		return
	}
	if info.UpdateAvailable && info.Error == "" && app != nil {
		app.Event.Emit("update:available", info)
	}
}

func (u *UpdateService) ServiceShutdown() error {
	u.mu.Lock()
	cancel := u.runCancel
	done := u.loopDone
	u.runCancel = nil
	u.runCtx = nil
	u.loopDone = nil
	u.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	if done != nil {
		<-done
	}
	return nil
}

func (u *UpdateService) userAgent() string {
	return "Loupe-for-Rex/" + u.currentVersion()
}

func (u *UpdateService) clientFor(timeout time.Duration) *http.Client {
	if u.httpClient != nil {
		return u.httpClient
	}
	return &http.Client{Timeout: timeout}
}

func (u *UpdateService) resolveExePath() string {
	fn := u.exePathFn
	if fn == nil {
		fn = os.Executable
	}
	p, err := fn()
	if err != nil {
		return ""
	}
	if resolved, evalErr := filepath.EvalSymlinks(p); evalErr == nil && resolved != "" {
		p = resolved
	}
	return p
}

// CheckForUpdates queries GitHub Releases for the latest release of Loupe for Rex.
func (u *UpdateService) CheckForUpdates(manual bool) UpdateInfo {
	return u.checkForUpdates(context.Background(), manual)
}

func (u *UpdateService) checkForUpdates(parentCtx context.Context, manual bool) UpdateInfo {
	curVer := u.currentVersion()
	isDev := isDevVersion(curVer)
	now := time.Now().UTC().Format(time.RFC3339)

	info := UpdateInfo{
		CurrentVersion: curVer,
		IsDevBuild:     isDev,
		ReleaseURL:     defaultGitHubReleasesPageURL,
		InstallKind:    "manual",
		CheckedAt:      now,
	}

	u.mu.Lock()
	demo := u.demo
	u.mu.Unlock()
	if demo != nil {
		info.Error = "Update checks are disabled in demo mode."
		return info
	}

	if isDev && !manual {
		return info
	}

	baseURL := strings.TrimRight(strings.TrimSpace(u.apiBaseURL), "/")
	if baseURL == "" {
		baseURL = defaultGitHubAPIBaseURL
	}
	endpoint := fmt.Sprintf("%s/repos/%s/releases/latest", baseURL, GitHubRepo)

	if parentCtx == nil {
		parentCtx = context.Background()
	}
	ctx, cancel := context.WithTimeout(parentCtx, updateCheckTimeout)
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		info.Error = fmt.Sprintf("Failed to create update request: %v", err)
		return info
	}
	req.Header.Set("User-Agent", u.userAgent())
	req.Header.Set("Accept", "application/vnd.github+json")

	u.mu.Lock()
	cachedETag := u.lastETag
	var cachedRel *githubRelease
	if u.lastRelease != nil {
		cp := *u.lastRelease
		cp.Assets = append([]githubReleaseAsset(nil), u.lastRelease.Assets...)
		cachedRel = &cp
	}
	u.mu.Unlock()
	if cachedETag != "" && cachedRel != nil {
		req.Header.Set("If-None-Match", cachedETag)
	}

	resp, err := u.clientFor(updateCheckTimeout).Do(req)
	if err != nil {
		info.Error = fmt.Sprintf("Unable to reach GitHub Releases: %v", err)
		return info
	}
	defer resp.Body.Close()

	var rel githubRelease
	switch {
	case resp.StatusCode == http.StatusNotModified && cachedRel != nil:
		rel = *cachedRel
	case resp.StatusCode == http.StatusNotFound:
		info.Error = "No published releases found yet."
		u.storeLastInfo(info)
		return info
	case resp.StatusCode == http.StatusForbidden || resp.StatusCode == http.StatusTooManyRequests:
		// Unauthenticated api.github.com requests share a 60 req/hr per-IP limit.
		// Fall back to github.com's unthrottled /releases/latest redirect + SHA256SUMS.txt.
		fallbackRel, fbErr := u.fetchLatestReleaseViaWebFallback(ctx)
		if fbErr != nil {
			info.Error = formatGitHubAPIError(resp)
			return info
		}
		rel = fallbackRel
	case resp.StatusCode != http.StatusOK:
		info.Error = fmt.Sprintf("GitHub Releases returned HTTP %d.", resp.StatusCode)
		return info
	default:
		if err := json.NewDecoder(io.LimitReader(resp.Body, 2<<20)).Decode(&rel); err != nil {
			info.Error = fmt.Sprintf("Failed to parse release metadata: %v", err)
			return info
		}
		if etag := strings.TrimSpace(resp.Header.Get("ETag")); etag != "" {
			cp := rel
			cp.Assets = append([]githubReleaseAsset(nil), rel.Assets...)
			u.mu.Lock()
			u.lastETag = etag
			u.lastRelease = &cp
			u.mu.Unlock()
		}
	}

	latestVer := strings.TrimPrefix(strings.TrimPrefix(strings.TrimSpace(rel.TagName), "v"), "V")
	info.LatestVersion = latestVer
	if strings.TrimSpace(rel.HTMLURL) != "" {
		info.ReleaseURL = strings.TrimSpace(rel.HTMLURL)
	}
	info.ReleaseNotes = strings.TrimSpace(rel.Body)
	info.PublishedAt = strings.TrimSpace(rel.PublishedAt)

	if !isDev && latestVer != "" && compareSemver(curVer, latestVer) < 0 {
		info.UpdateAvailable = true
	}

	exePath := u.resolveExePath()
	goos := u.goos
	if goos == "" {
		goos = runtime.GOOS
	}
	goarch := u.goarch
	if goarch == "" {
		goarch = runtime.GOARCH
	}

	asset, checksumsURL, installKind := selectReleaseAsset(rel.Assets, goos, goarch, exePath)
	info.ChecksumsURL = checksumsURL
	info.InstallKind = installKind
	if asset != nil {
		info.AssetName = asset.Name
		info.AssetURL = asset.BrowserDownloadURL
		info.AssetSize = asset.Size
	}

	u.storeLastInfo(info)
	return info
}

func formatGitHubAPIError(resp *http.Response) string {
	if resp == nil {
		return "GitHub Releases request failed."
	}
	if strings.TrimSpace(resp.Header.Get("X-RateLimit-Remaining")) == "0" {
		if resetRaw := strings.TrimSpace(resp.Header.Get("X-RateLimit-Reset")); resetRaw != "" {
			if unixSec, err := strconv.ParseInt(resetRaw, 10, 64); err == nil && unixSec > 0 {
				resetAt := time.Unix(unixSec, 0).Local().Format("3:04 PM")
				return fmt.Sprintf("GitHub API rate limit reached (HTTP %d); resets around %s. Check GitHub Releases directly or try again later.", resp.StatusCode, resetAt)
			}
		}
		return fmt.Sprintf("GitHub API rate limit reached (HTTP %d). Check GitHub Releases directly or try again later.", resp.StatusCode)
	}
	return fmt.Sprintf("GitHub Releases returned HTTP %d.", resp.StatusCode)
}

func extractReleaseTagFromLocation(loc string) string {
	trimmed := strings.TrimSpace(loc)
	if trimmed == "" {
		return ""
	}
	if qIdx := strings.IndexAny(trimmed, "?#"); qIdx >= 0 {
		trimmed = trimmed[:qIdx]
	}
	const marker = "/releases/tag/"
	idx := strings.Index(trimmed, marker)
	if idx < 0 {
		return ""
	}
	tag := strings.Trim(trimmed[idx+len(marker):], "/")
	if tag == "" || strings.Contains(tag, "/") {
		return ""
	}
	return tag
}

// fetchLatestReleaseViaWebFallback resolves the latest release tag via github.com's
// /releases/latest 302 redirect and discovers release assets via SHA256SUMS.txt,
// avoiding api.github.com's 60 req/hr unauthenticated IP rate limit.
func (u *UpdateService) fetchLatestReleaseViaWebFallback(ctx context.Context) (githubRelease, error) {
	webBase := strings.TrimRight(strings.TrimSpace(u.webBaseURL), "/")
	if webBase == "" {
		webBase = defaultGitHubWebBaseURL
	}
	latestURL := fmt.Sprintf("%s/%s/releases/latest", webBase, GitHubRepo)

	baseClient := u.clientFor(updateCheckTimeout)
	noRedirectClient := *baseClient
	noRedirectClient.CheckRedirect = func(_ *http.Request, _ []*http.Request) error {
		return http.ErrUseLastResponse
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, latestURL, nil)
	if err != nil {
		return githubRelease{}, err
	}
	req.Header.Set("User-Agent", u.userAgent())

	resp, err := noRedirectClient.Do(req)
	if err != nil {
		return githubRelease{}, err
	}
	defer resp.Body.Close()

	if resp.StatusCode < 300 || resp.StatusCode >= 400 {
		return githubRelease{}, fmt.Errorf("releases/latest web fallback returned HTTP %d", resp.StatusCode)
	}
	loc := strings.TrimSpace(resp.Header.Get("Location"))
	tag := extractReleaseTagFromLocation(loc)
	if tag == "" {
		return githubRelease{}, fmt.Errorf("could not extract release tag from redirect %q", loc)
	}

	releasePageURL := fmt.Sprintf("%s/%s/releases/tag/%s", webBase, GitHubRepo, tag)
	downloadBase := fmt.Sprintf("%s/%s/releases/download/%s", webBase, GitHubRepo, tag)
	checksumsURL := downloadBase + "/SHA256SUMS.txt"

	rel := githubRelease{
		TagName: tag,
		HTMLURL: releasePageURL,
		Assets:  []githubReleaseAsset{},
	}

	// Fetch SHA256SUMS.txt to populate all platform assets and keep SHA-256 verification working.
	sumReq, err := http.NewRequestWithContext(ctx, http.MethodGet, checksumsURL, nil)
	if err == nil {
		sumReq.Header.Set("User-Agent", u.userAgent())
		if sumResp, sumErr := baseClient.Do(sumReq); sumErr == nil {
			defer sumResp.Body.Close()
			if sumResp.StatusCode == http.StatusOK {
				if body, readErr := io.ReadAll(io.LimitReader(sumResp.Body, 512<<10)); readErr == nil {
					manifest := parseSHA256Sums(string(body))
					if len(manifest) > 0 {
						rel.Assets = append(rel.Assets, githubReleaseAsset{
							Name:               "SHA256SUMS.txt",
							BrowserDownloadURL: checksumsURL,
						})
						for name := range manifest {
							rel.Assets = append(rel.Assets, githubReleaseAsset{
								Name:               name,
								BrowserDownloadURL: downloadBase + "/" + name,
							})
						}
					}
				}
			}
		}
	}

	return rel, nil
}

func (u *UpdateService) storeLastInfo(info UpdateInfo) {
	u.mu.Lock()
	cp := info
	u.lastInfo = &cp
	u.mu.Unlock()
}

func (u *UpdateService) emitProgress(ev UpdateProgressEvent) {
	if u.app != nil {
		u.app.Event.Emit("update:progress", ev)
	}
}

func (u *UpdateService) downloadAndVerifyAsset(
	ctx context.Context,
	info UpdateInfo,
	destDir string,
	emit func(UpdateProgressEvent),
) (string, error) {
	if strings.TrimSpace(info.AssetURL) == "" || strings.TrimSpace(info.AssetName) == "" {
		return "", errors.New("no downloadable release asset found for this platform")
	}
	if emit == nil {
		emit = func(UpdateProgressEvent) {}
	}

	safeName := filepath.Base(info.AssetName)
	destPath := filepath.Join(destDir, safeName)

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, info.AssetURL, nil)
	if err != nil {
		return "", fmt.Errorf("create download request: %w", err)
	}
	req.Header.Set("User-Agent", u.userAgent())

	resp, err := u.clientFor(updateDownloadTimeout).Do(req)
	if err != nil {
		return "", fmt.Errorf("download failed: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("download failed with HTTP %d", resp.StatusCode)
	}

	total := resp.ContentLength
	if total <= 0 {
		total = info.AssetSize
	}

	outFile, err := os.Create(destPath)
	if err != nil {
		return "", fmt.Errorf("create temp download file: %w", err)
	}

	cleanupOnErr := true
	defer func() {
		if cleanupOnErr {
			_ = outFile.Close()
			_ = os.Remove(destPath)
		}
	}()

	emit(UpdateProgressEvent{
		Stage:      "downloading",
		Downloaded: 0,
		Total:      total,
		Percent:    0,
		Message:    fmt.Sprintf("Downloading %s...", safeName),
	})

	buf := make([]byte, 32*1024)
	var downloaded int64
	lastEmit := time.Now()
	lastPct := -1

	for {
		n, readErr := resp.Body.Read(buf)
		if n > 0 {
			if _, writeErr := outFile.Write(buf[:n]); writeErr != nil {
				return "", fmt.Errorf("write download file: %w", writeErr)
			}
			downloaded += int64(n)
			pct := 0
			if total > 0 {
				pct = int((downloaded * 100) / total)
				if pct > 100 {
					pct = 100
				}
			}
			now := time.Now()
			if pct != lastPct && (now.Sub(lastEmit) >= 100*time.Millisecond || pct == 100) {
				emit(UpdateProgressEvent{
					Stage:      "downloading",
					Downloaded: downloaded,
					Total:      total,
					Percent:    pct,
					Message:    fmt.Sprintf("Downloading %s...", safeName),
				})
				lastEmit = now
				lastPct = pct
			}
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			return "", fmt.Errorf("read download stream: %w", readErr)
		}
	}

	if err := outFile.Close(); err != nil {
		return "", fmt.Errorf("close download file: %w", err)
	}

	if total <= 0 {
		total = downloaded
	}

	// Mandatory SHA-256 verification when SHA256SUMS.txt is published with the release.
	if strings.TrimSpace(info.ChecksumsURL) != "" {
		emit(UpdateProgressEvent{
			Stage:      "verifying",
			Downloaded: downloaded,
			Total:      total,
			Percent:    100,
			Message:    "Verifying SHA-256 checksum...",
		})

		csReq, err := http.NewRequestWithContext(ctx, http.MethodGet, info.ChecksumsURL, nil)
		if err != nil {
			return "", fmt.Errorf("create checksums request: %w", err)
		}
		csReq.Header.Set("User-Agent", u.userAgent())

		csResp, err := u.clientFor(updateCheckTimeout).Do(csReq)
		if err != nil {
			return "", fmt.Errorf("failed to download SHA256SUMS.txt: %w", err)
		}
		csBody, readErr := io.ReadAll(io.LimitReader(csResp.Body, 1<<20))
		_ = csResp.Body.Close()
		if readErr != nil {
			return "", fmt.Errorf("failed to read SHA256SUMS.txt: %w", readErr)
		}
		if csResp.StatusCode != http.StatusOK {
			return "", fmt.Errorf("failed to download SHA256SUMS.txt (HTTP %d)", csResp.StatusCode)
		}

		sums := parseSHA256Sums(string(csBody))
		expectedHash, ok := sums[safeName]
		if !ok {
			return "", fmt.Errorf("checksum entry for %q not found in SHA256SUMS.txt", safeName)
		}
		if err := verifyFileSHA256(destPath, expectedHash); err != nil {
			return "", err
		}
	}

	cleanupOnErr = false
	return destPath, nil
}

// DownloadAndInstallUpdate downloads, verifies, and applies the latest available release.
func (u *UpdateService) DownloadAndInstallUpdate() error {
	u.mu.Lock()
	if u.demo != nil {
		u.mu.Unlock()
		return errors.New("updates are disabled in demo mode")
	}
	if u.updating {
		u.mu.Unlock()
		return errors.New("an update is already in progress")
	}
	u.updating = true
	cached := u.lastInfo
	u.mu.Unlock()

	defer func() {
		u.mu.Lock()
		u.updating = false
		u.mu.Unlock()
	}()

	var info UpdateInfo
	if cached != nil && cached.Error == "" && cached.LatestVersion != "" {
		info = *cached
	} else {
		info = u.CheckForUpdates(true)
	}
	if info.Error != "" {
		u.emitProgress(UpdateProgressEvent{Stage: "error", Message: info.Error})
		return errors.New(info.Error)
	}

	// For manual installs without a direct DMG download (e.g., Linux .deb/.tar.gz), open the release page cleanly.
	if info.InstallKind == "manual" && !strings.HasSuffix(strings.ToLower(info.AssetName), ".dmg") {
		targetURL := info.ReleaseURL
		if targetURL == "" {
			targetURL = defaultGitHubReleasesPageURL
		}
		if err := openWithDefaultApp(targetURL); err != nil {
			u.emitProgress(UpdateProgressEvent{Stage: "error", Message: err.Error()})
			return err
		}
		u.emitProgress(UpdateProgressEvent{Stage: "ready", Percent: 100, Message: "Opened GitHub Releases page."})
		return nil
	}

	tmpDir, err := os.MkdirTemp("", "loupe-update-*")
	if err != nil {
		u.emitProgress(UpdateProgressEvent{Stage: "error", Message: err.Error()})
		return fmt.Errorf("create update temp dir: %w", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), updateDownloadTimeout)
	defer cancel()

	downloadedPath, err := u.downloadAndVerifyAsset(ctx, info, tmpDir, u.emitProgress)
	if err != nil {
		_ = os.RemoveAll(tmpDir)
		u.emitProgress(UpdateProgressEvent{Stage: "error", Message: err.Error()})
		return err
	}

	exePath := u.resolveExePath()
	quitFn := func() {
		if u.app != nil {
			u.app.Quit()
		}
	}

	if err := applyDownloadedUpdate(info, downloadedPath, exePath, u.emitProgress, quitFn); err != nil {
		_ = os.RemoveAll(tmpDir)
		u.emitProgress(UpdateProgressEvent{Stage: "error", Message: err.Error()})
		return err
	}

	return nil
}

// OpenReleasePage opens the latest GitHub Release URL (or the releases index) in the user's browser.
func (u *UpdateService) OpenReleasePage() error {
	targetURL := defaultGitHubReleasesPageURL
	u.mu.Lock()
	if u.lastInfo != nil && strings.TrimSpace(u.lastInfo.ReleaseURL) != "" {
		targetURL = strings.TrimSpace(u.lastInfo.ReleaseURL)
	}
	u.mu.Unlock()
	return openWithDefaultApp(targetURL)
}
