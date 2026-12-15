//go:build linux

package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func hideCmdWindow(_ *exec.Cmd) {
	// Not needed on Linux.
}

func isRunningInSession0() bool {
	return false
}

func ensureInteractiveLauncherTaskForCurrentExe() {
	// Windows Session 0 -> Session 1 launcher only.
}

func tryLaunchMainInstanceFromSession0(_ []string, _ string) bool {
	return false
}

func revealInFileManager(targetPath string) error {
	cleanPath, err := filepath.Abs(filepath.Clean(targetPath))
	if err != nil {
		return err
	}
	dir := cleanPath
	if info, statErr := os.Stat(cleanPath); statErr == nil && !info.IsDir() {
		dir = filepath.Dir(cleanPath)
	}
	return exec.Command("xdg-open", dir).Start()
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
	return exec.Command("xdg-open", target).Start()
}

func findRexBinaryOS() string {
	if p, err := exec.LookPath("rex"); err == nil && p != "" {
		return p
	}

	homeDir, _ := os.UserHomeDir()
	candidates := []string{
		"/usr/local/bin/rex",
		"/usr/bin/rex",
		filepath.Join(homeDir, ".local", "bin", "rex"),
		filepath.Join(homeDir, ".cargo", "bin", "rex"),
	}

	for _, c := range candidates {
		if c == "" {
			continue
		}
		if info, err := os.Stat(c); err == nil && !info.IsDir() {
			return c
		}
	}

	shells := []string{os.Getenv("SHELL"), "/bin/bash", "/bin/sh"}
	for _, sh := range shells {
		if sh == "" {
			continue
		}
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		out, err := exec.CommandContext(ctx, sh, "-lc", "command -v rex").Output()
		cancel()
		if err == nil {
			found := strings.TrimSpace(string(out))
			if found != "" {
				if info, statErr := os.Stat(found); statErr == nil && !info.IsDir() {
					return found
				}
			}
		}
	}

	return ""
}

func osName() string {
	return "linux"
}

func fileManagerLabel() string {
	return "Reveal in File Manager"
}

func platformWindowsOptions() application.WindowsOptions {
	return application.WindowsOptions{}
}

func configurePlatformMenu(_ *application.App, _ func() *application.WebviewWindow) {
	// No macOS menu needed on Linux.
}

func normalizePathForCompare(p string) string {
	return filepath.Clean(p)
}

func registerURLScheme() error {
	// URL scheme registration on Linux is handled via desktop entries.
	return nil
}

func shSingleQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'"'"'`) + "'"
}

func applyDownloadedUpdate(
	info UpdateInfo,
	downloadedPath string,
	_ string,
	emit func(UpdateProgressEvent),
	quit func(),
) error {
	if emit == nil {
		emit = func(UpdateProgressEvent) {}
	}

	switch info.InstallKind {
	case "appimage":
		targetAppImage := strings.TrimSpace(os.Getenv("APPIMAGE"))
		if targetAppImage == "" {
			target := info.ReleaseURL
			if target == "" {
				target = defaultGitHubReleasesPageURL
			}
			return openWithDefaultApp(target)
		}

		if err := os.Chmod(downloadedPath, 0755); err != nil {
			return fmt.Errorf("chmod downloaded AppImage: %w", err)
		}

		emit(UpdateProgressEvent{
			Stage:   "installing",
			Percent: 100,
			Message: "Applying AppImage update and restarting...",
		})

		tempDir := filepath.Dir(downloadedPath)
		scriptPath := filepath.Join(tempDir, "apply-update.sh")
		script := fmt.Sprintf(`#!/bin/sh
TARGET_PID=%d
NEW_APPIMAGE=%s
TARGET_APPIMAGE=%s
TEMP_DIR=%s

i=0
while [ "$i" -lt 60 ]; do
  if ! kill -0 "$TARGET_PID" 2>/dev/null; then
    break
  fi
  sleep 0.25
  i=$((i + 1))
done

if mv -f "$NEW_APPIMAGE" "$TARGET_APPIMAGE" 2>/dev/null || cp -f "$NEW_APPIMAGE" "$TARGET_APPIMAGE"; then
  chmod +x "$TARGET_APPIMAGE"
  nohup "$TARGET_APPIMAGE" >/dev/null 2>&1 &
fi

rm -rf "$TEMP_DIR"
`, os.Getpid(), shSingleQuote(downloadedPath), shSingleQuote(targetAppImage), shSingleQuote(tempDir))

		if err := os.WriteFile(scriptPath, []byte(script), 0700); err != nil {
			return fmt.Errorf("write Linux AppImage update script: %w", err)
		}

		cmd := exec.Command("/bin/sh", scriptPath)
		cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
		if err := cmd.Start(); err != nil {
			return fmt.Errorf("start Linux update helper: %w", err)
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
