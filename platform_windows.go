//go:build windows

package main

import (
	"archive/zip"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"github.com/wailsapp/wails/v3/pkg/application"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

const (
	wmWindowPosChanging    = 0x0046
	wmStyleChanging        = 0x007C
	wmNcDestroy            = 0x0082
	wmEndFullscreenRestore = 0x8000 + 0x2100 // WM_APP + 0x2100

	gwlStyle int32 = -16

	wsPopup    uint32 = 0x80000000
	wsMaximize uint32 = 0x01000000
	wsMinimize uint32 = 0x20000000

	swpNoSize       uint32 = 0x0001
	swpNoMove       uint32 = 0x0002
	swpNoZOrder     uint32 = 0x0004
	swpNoActivate   uint32 = 0x0010
	swpFrameChanged uint32 = 0x0020
)

var (
	user32DLL         = windows.NewLazySystemDLL("user32.dll")
	procGetWindowRect = user32DLL.NewProc("GetWindowRect")
	procIsZoomed      = user32DLL.NewProc("IsZoomed")
	procSetWindowPos  = user32DLL.NewProc("SetWindowPos")
	procPostMessageW  = user32DLL.NewProc("PostMessageW")
)

type winRect struct {
	Left   int32
	Top    int32
	Right  int32
	Bottom int32
}

type winStyleStruct struct {
	StyleOld uint32
	StyleNew uint32
}

// winWindowPos matches Win32's tagWINDOWPOS layout (including the leading HWND field).
type winWindowPos struct {
	HWND            uintptr
	HWNDInsertAfter uintptr
	X               int32
	Y               int32
	CX              int32
	CY              int32
	Flags           uint32
}

type fullscreenWindowState struct {
	rect      winRect
	restoring bool
}

// fullscreenPlacementTracker preserves Windows Snap / Snap Layout window bounds across
// HTML5/WebView2 fullscreen transitions. Wails v3 saves and restores GetWindowPlacement /
// SetWindowPlacement on fullscreen, whose RcNormalPosition still holds the pre-snap rect
// for snapped (non-maximized) windows. Capturing GetWindowRect right before WS_POPUP is
// applied and rewriting the unfullscreen WINDOWPOS restores the exact snapped layout.
type fullscreenPlacementTracker struct {
	mu       sync.Mutex
	states   map[uintptr]*fullscreenWindowState
	getRect  func(hwnd uintptr) (winRect, bool)
	isZoomed func(hwnd uintptr) bool
	setRect  func(hwnd uintptr, r winRect)
	postMsg  func(hwnd uintptr, msg uint32)
}

func newFullscreenPlacementTracker() *fullscreenPlacementTracker {
	return &fullscreenPlacementTracker{
		states:   make(map[uintptr]*fullscreenWindowState),
		getRect:  win32GetWindowRect,
		isZoomed: win32IsZoomed,
		setRect:  win32SetWindowPosRect,
		postMsg:  win32PostMessage,
	}
}

func win32GetWindowRect(hwnd uintptr) (winRect, bool) {
	var rc winRect
	r1, _, _ := procGetWindowRect.Call(hwnd, uintptr(unsafe.Pointer(&rc)))
	return rc, r1 != 0
}

func win32IsZoomed(hwnd uintptr) bool {
	r1, _, _ := procIsZoomed.Call(hwnd)
	return r1 != 0
}

func win32SetWindowPosRect(hwnd uintptr, rc winRect) {
	procSetWindowPos.Call(
		hwnd,
		0,
		uintptr(int(rc.Left)),
		uintptr(int(rc.Top)),
		uintptr(int(rc.Right-rc.Left)),
		uintptr(int(rc.Bottom-rc.Top)),
		uintptr(swpNoZOrder|swpNoActivate|swpFrameChanged),
	)
}

func win32PostMessage(hwnd uintptr, msg uint32) {
	procPostMessageW.Call(hwnd, uintptr(msg), 0, 0)
}

func ptrFromLParam[T any](lParam uintptr) *T {
	return *(**T)(unsafe.Pointer(&lParam))
}

func (t *fullscreenPlacementTracker) intercept(hwnd uintptr, msg uint32, wParam, lParam uintptr) (uintptr, bool) {
	switch msg {
	case wmStyleChanging:
		if int32(wParam) != gwlStyle || lParam == 0 {
			return 0, false
		}
		ss := ptrFromLParam[winStyleStruct](lParam)
		enteringFullscreen := (ss.StyleOld&wsPopup) == 0 && (ss.StyleNew&wsPopup) != 0
		leavingFullscreen := (ss.StyleOld&wsPopup) != 0 && (ss.StyleNew&wsPopup) == 0

		if enteringFullscreen {
			if (ss.StyleOld&(wsMaximize|wsMinimize)) != 0 || t.isZoomed(hwnd) {
				t.mu.Lock()
				delete(t.states, hwnd)
				t.mu.Unlock()
				return 0, false
			}
			if rc, ok := t.getRect(hwnd); ok && rc.Right > rc.Left && rc.Bottom > rc.Top {
				t.mu.Lock()
				t.states[hwnd] = &fullscreenWindowState{rect: rc}
				t.mu.Unlock()
			}
		} else if leavingFullscreen {
			t.mu.Lock()
			state, ok := t.states[hwnd]
			if ok {
				state.restoring = true
			}
			t.mu.Unlock()
			if ok {
				t.postMsg(hwnd, wmEndFullscreenRestore)
			}
		}

	case wmWindowPosChanging:
		if lParam == 0 {
			return 0, false
		}
		t.mu.Lock()
		state, ok := t.states[hwnd]
		restoring := ok && state.restoring
		var target winRect
		if restoring {
			target = state.rect
		}
		t.mu.Unlock()

		if restoring {
			wp := ptrFromLParam[winWindowPos](lParam)
			if wp.HWND == hwnd {
				wp.X = target.Left
				wp.Y = target.Top
				wp.CX = target.Right - target.Left
				wp.CY = target.Bottom - target.Top
				wp.Flags &^= swpNoMove | swpNoSize
			}
		}

	case wmEndFullscreenRestore:
		t.mu.Lock()
		state, ok := t.states[hwnd]
		var target winRect
		shouldApply := ok && state.restoring
		if shouldApply {
			target = state.rect
			delete(t.states, hwnd)
		}
		t.mu.Unlock()

		if shouldApply {
			if cur, rectOK := t.getRect(hwnd); !rectOK || cur != target {
				t.setRect(hwnd, target)
			}
		}
		return 0, true

	case wmNcDestroy:
		t.mu.Lock()
		delete(t.states, hwnd)
		t.mu.Unlock()
	}

	return 0, false
}

func platformWindowsOptions() application.WindowsOptions {
	tracker := newFullscreenPlacementTracker()
	return application.WindowsOptions{
		WndProcInterceptor: tracker.intercept,
	}
}

func hideCmdWindow(cmd *exec.Cmd) {
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.HideWindow = true
}

func revealInFileManager(targetPath string) error {
	cleanPath, err := filepath.Abs(filepath.Clean(targetPath))
	if err != nil {
		return err
	}
	safePath := strings.ReplaceAll(cleanPath, `"`, "")
	cmd := exec.Command("explorer.exe")
	cmd.SysProcAttr = &syscall.SysProcAttr{
		CmdLine: fmt.Sprintf(`explorer.exe /select,"%s"`, safePath),
	}
	return cmd.Start()
}

func openWithDefaultApp(targetPath string) error {
	target := strings.TrimSpace(targetPath)
	lower := strings.ToLower(target)
	if !strings.HasPrefix(lower, "http://") && !strings.HasPrefix(lower, "https://") && !strings.HasPrefix(lower, "mailto:") && !strings.HasPrefix(lower, "file://") {
		absPath, err := filepath.Abs(filepath.Clean(target))
		if err != nil {
			return err
		}
		target = absPath
	}
	safeTarget := strings.ReplaceAll(target, `"`, "")
	cmd := exec.Command("cmd.exe")
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow: true,
		CmdLine:    fmt.Sprintf(`cmd.exe /c start "" "%s"`, safeTarget),
	}
	return cmd.Start()
}

func findRexBinaryOS() string {
	if p, err := exec.LookPath("rex"); err == nil && p != "" {
		return p
	}

	localAppData := os.Getenv("LOCALAPPDATA")
	homeDir, _ := os.UserHomeDir()
	candidates := []string{
		filepath.Join(localAppData, "Superlogical", "Rex", "bin", "rex.exe"),
		filepath.Join(localAppData, "Superlogical", "Rex", "rex.exe"),
		filepath.Join(homeDir, ".local", "bin", "rex.exe"),
		filepath.Join(homeDir, ".cargo", "bin", "rex.exe"),
	}

	for _, c := range candidates {
		if c == "" {
			continue
		}
		if info, err := os.Stat(c); err == nil && !info.IsDir() {
			return c
		}
	}
	return ""
}

func osName() string {
	return "windows"
}

// isRunningInSession0 reports whether the current process is executing in Windows Session 0
// (non-interactive service session, e.g. shells spawned by a Windows service such as rex-server).
func isRunningInSession0() bool {
	var sessionID uint32
	if err := windows.ProcessIdToSessionId(uint32(os.Getpid()), &sessionID); err != nil {
		return false
	}
	return sessionID == 0
}

func fileManagerLabel() string {
	return "Reveal in Explorer"
}

func configurePlatformMenu(_ *application.App) {
	// Keep Windows window chrome clean without a classic Win32 menu bar.
}

func normalizePathForCompare(p string) string {
	return strings.ToLower(filepath.Clean(p))
}

// registerURLScheme registers the user-level `loupe://` protocol handler in HKCU (no admin required).
func registerURLScheme() error {
	exePath, err := os.Executable()
	if err != nil {
		return err
	}
	if resolved, evalErr := filepath.EvalSymlinks(exePath); evalErr == nil && resolved != "" {
		exePath = resolved
	}
	if abs, absErr := filepath.Abs(filepath.Clean(exePath)); absErr == nil {
		exePath = abs
	}
	if !shouldRegisterURLSchemeForExe(exePath) {
		return nil
	}

	rootKey, _, err := registry.CreateKey(registry.CURRENT_USER, `Software\Classes\loupe`, registry.SET_VALUE)
	if err != nil {
		return err
	}
	defer rootKey.Close()
	if err := rootKey.SetStringValue("", "URL:Loupe for Rex Protocol"); err != nil {
		return err
	}
	if err := rootKey.SetStringValue("URL Protocol", ""); err != nil {
		return err
	}

	iconKey, _, err := registry.CreateKey(registry.CURRENT_USER, `Software\Classes\loupe\DefaultIcon`, registry.SET_VALUE)
	if err != nil {
		return err
	}
	defer iconKey.Close()
	if err := iconKey.SetStringValue("", fmt.Sprintf("%s,0", exePath)); err != nil {
		return err
	}

	cmdKey, _, err := registry.CreateKey(registry.CURRENT_USER, `Software\Classes\loupe\shell\open\command`, registry.SET_VALUE)
	if err != nil {
		return err
	}
	defer cmdKey.Close()
	return cmdKey.SetStringValue("", fmt.Sprintf(`"%s" "%%1"`, exePath))
}

func psSingleQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", "''") + "'"
}

func extractWindowsPortableExe(zipPath, destPath string) error {
	zr, err := zip.OpenReader(zipPath)
	if err != nil {
		return fmt.Errorf("open portable zip: %w", err)
	}
	defer zr.Close()

	for _, f := range zr.File {
		if f.FileInfo().IsDir() {
			continue
		}
		if !strings.EqualFold(filepath.Base(f.Name), "loupe.exe") {
			continue
		}
		rc, err := f.Open()
		if err != nil {
			return fmt.Errorf("open loupe.exe in archive: %w", err)
		}
		out, err := os.OpenFile(destPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0755)
		if err != nil {
			_ = rc.Close()
			return fmt.Errorf("create extracted loupe.exe: %w", err)
		}
		_, copyErr := io.Copy(out, rc)
		closeRcErr := rc.Close()
		closeOutErr := out.Close()
		if copyErr != nil {
			_ = os.Remove(destPath)
			return fmt.Errorf("extract loupe.exe: %w", copyErr)
		}
		if closeRcErr != nil {
			_ = os.Remove(destPath)
			return closeRcErr
		}
		if closeOutErr != nil {
			_ = os.Remove(destPath)
			return closeOutErr
		}
		return nil
	}

	return fmt.Errorf("loupe.exe not found inside %s", filepath.Base(zipPath))
}

func launchWindowsInstaller(installerPath string) error {
	absPath, err := filepath.Abs(filepath.Clean(installerPath))
	if err != nil {
		return err
	}
	verbPtr, err := windows.UTF16PtrFromString("open")
	if err != nil {
		return err
	}
	filePtr, err := windows.UTF16PtrFromString(absPath)
	if err != nil {
		return err
	}
	dirPtr, err := windows.UTF16PtrFromString(filepath.Dir(absPath))
	if err != nil {
		return err
	}
	// Use ShellExecute instead of CreateProcess (exec.Command) so Windows triggers
	// the UAC elevation prompt for machine-scope NSIS installers instead of failing
	// with ERROR_ELEVATION_REQUIRED (740).
	return windows.ShellExecute(0, verbPtr, filePtr, nil, dirPtr, windows.SW_SHOWNORMAL)
}

func applyDownloadedUpdate(
	info UpdateInfo,
	downloadedPath string,
	exePath string,
	emit func(UpdateProgressEvent),
	quit func(),
) error {
	if emit == nil {
		emit = func(UpdateProgressEvent) {}
	}

	switch info.InstallKind {
	case "installer":
		emit(UpdateProgressEvent{
			Stage:   "installing",
			Percent: 100,
			Message: "Launching installer...",
		})
		if err := launchWindowsInstaller(downloadedPath); err != nil {
			return fmt.Errorf("launch installer: %w", err)
		}
		emit(UpdateProgressEvent{
			Stage:   "ready",
			Percent: 100,
			Message: "Installer launched. Closing Loupe for Rex...",
		})
		if quit != nil {
			time.AfterFunc(300*time.Millisecond, quit)
		}
		return nil

	case "portable":
		if strings.TrimSpace(exePath) == "" {
			return fmt.Errorf("unable to determine current executable path for portable swap")
		}
		tempDir := filepath.Dir(downloadedPath)
		emit(UpdateProgressEvent{
			Stage:   "extracting",
			Percent: 100,
			Message: "Extracting updated loupe.exe...",
		})
		newExePath := filepath.Join(tempDir, "loupe-new.exe")
		if err := extractWindowsPortableExe(downloadedPath, newExePath); err != nil {
			return err
		}

		emit(UpdateProgressEvent{
			Stage:   "installing",
			Percent: 100,
			Message: "Applying update and restarting...",
		})

		scriptPath := filepath.Join(tempDir, "apply-update.ps1")
		script := fmt.Sprintf(`$ErrorActionPreference = 'Stop'
$targetPid = %d
$newExe = %s
$targetExe = %s
$tempDir = %s

$deadline = (Get-Date).AddSeconds(15)
while ((Get-Date) -lt $deadline) {
    if (-not (Get-Process -Id $targetPid -ErrorAction SilentlyContinue)) { break }
    Start-Sleep -Milliseconds 250
}

$moved = $false
for ($i = 0; $i -lt 20; $i++) {
    try {
        Move-Item -LiteralPath $newExe -Destination $targetExe -Force
        $moved = $true
        break
    } catch {
        Start-Sleep -Milliseconds 250
    }
}

if ($moved) {
    Start-Process -FilePath $targetExe
}

Start-Sleep -Milliseconds 500
Remove-Item -LiteralPath $tempDir -Recurse -Force -ErrorAction SilentlyContinue
`, os.Getpid(), psSingleQuote(newExePath), psSingleQuote(exePath), psSingleQuote(tempDir))

		if err := os.WriteFile(scriptPath, []byte(script), 0600); err != nil {
			return fmt.Errorf("write portable update script: %w", err)
		}

		cmd := exec.Command(
			"powershell.exe",
			"-NoProfile",
			"-NonInteractive",
			"-ExecutionPolicy", "Bypass",
			"-WindowStyle", "Hidden",
			"-File", scriptPath,
		)
		hideCmdWindow(cmd)
		if err := cmd.Start(); err != nil {
			return fmt.Errorf("start portable update helper: %w", err)
		}
		emit(UpdateProgressEvent{
			Stage:   "ready",
			Percent: 100,
			Message: "Restarting Loupe for Rex...",
		})
		if quit != nil {
			time.AfterFunc(300*time.Millisecond, quit)
		}
		return nil

	default:
		target := info.ReleaseURL
		if target == "" {
			target = defaultGitHubReleasesPageURL
		}
		if err := openWithDefaultApp(target); err != nil {
			return err
		}
		emit(UpdateProgressEvent{
			Stage:   "ready",
			Percent: 100,
			Message: "Opened release page.",
		})
		return nil
	}
}
