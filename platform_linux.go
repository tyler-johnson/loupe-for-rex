//go:build linux

package main

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func hideCmdWindow(_ *exec.Cmd) {
	// Not needed on Linux.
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

func configurePlatformMenu(_ *application.App) {
	// No macOS menu needed on Linux.
}

func normalizePathForCompare(p string) string {
	return filepath.Clean(p)
}

func registerURLScheme() error {
	// URL scheme registration on Linux is handled via desktop entries.
	return nil
}
