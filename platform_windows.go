//go:build windows

package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"

	"github.com/wailsapp/wails/v3/pkg/application"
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
