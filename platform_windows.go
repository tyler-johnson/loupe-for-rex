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
	"syscall"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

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
