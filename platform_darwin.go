//go:build darwin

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
	// Not needed on macOS.
}

func revealInFileManager(targetPath string) error {
	cleanPath, err := filepath.Abs(filepath.Clean(targetPath))
	if err != nil {
		return err
	}
	return exec.Command("open", "-R", cleanPath).Start()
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
	return exec.Command("open", target).Start()
}

func findRexBinaryOS() string {
	if p, err := exec.LookPath("rex"); err == nil && p != "" {
		return p
	}

	homeDir, _ := os.UserHomeDir()
	candidates := []string{
		"/opt/homebrew/bin/rex",
		"/usr/local/bin/rex",
		filepath.Join(homeDir, ".local", "bin", "rex"),
		filepath.Join(homeDir, ".cargo", "bin", "rex"),
		"/Applications/Rex.app/Contents/MacOS/rex",
	}

	for _, c := range candidates {
		if c == "" {
			continue
		}
		if info, err := os.Stat(c); err == nil && !info.IsDir() {
			return c
		}
	}

	// Fallback: ask login shell for PATH resolution when launched from Finder.
	shells := []string{os.Getenv("SHELL"), "/bin/zsh", "/bin/bash"}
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
	return "darwin"
}

func fileManagerLabel() string {
	return "Reveal in Finder"
}

func configurePlatformMenu(app *application.App) {
	menu := app.Menu.New()
	menu.AddRole(application.AppMenu)

	emitCmd := func(cmd string) func(*application.Context) {
		return func(_ *application.Context) {
			app.Event.Emit("ui:app-command", AppCommandEvent{Command: cmd})
		}
	}

	fileMenu := menu.AddSubmenu("File")
	fileMenu.Add("Open Folder...").SetAccelerator("CmdOrCtrl+O").OnClick(emitCmd("file.open-folder"))
	fileMenu.Add("Quick Open...").SetAccelerator("CmdOrCtrl+P").OnClick(emitCmd("file.quick-open"))
	fileMenu.AddSeparator()
	fileMenu.Add("Save").SetAccelerator("CmdOrCtrl+S").OnClick(emitCmd("file.save"))
	fileMenu.Add("Close Tab").SetAccelerator("CmdOrCtrl+W").OnClick(emitCmd("file.close-tab"))
	fileMenu.Add("Close All Tabs").OnClick(emitCmd("file.close-all"))
	fileMenu.AddSeparator()
	fileMenu.Add("Settings...").SetAccelerator("CmdOrCtrl+,").OnClick(emitCmd("app.settings"))

	editMenu := menu.AddSubmenu("Edit")
	editMenu.AddRole(application.Undo)
	editMenu.AddRole(application.Redo)
	editMenu.AddSeparator()
	editMenu.AddRole(application.Cut)
	editMenu.AddRole(application.Copy)
	editMenu.AddRole(application.Paste)
	editMenu.AddSeparator()
	editMenu.AddRole(application.SelectAll)
	editMenu.AddSeparator()
	editMenu.Add("Find").SetAccelerator("CmdOrCtrl+F").OnClick(emitCmd("edit.find"))
	editMenu.Add("Find and Replace").SetAccelerator("Option+CmdOrCtrl+F").OnClick(emitCmd("edit.replace"))
	editMenu.AddSeparator()
	editMenu.Add("Toggle Line Comment").SetAccelerator("CmdOrCtrl+/").OnClick(emitCmd("edit.toggle-comment"))
	editMenu.Add("Word Wrap").SetAccelerator("Alt+Z").OnClick(emitCmd("edit.toggle-word-wrap"))
	editMenu.AddSeparator()
	editMenu.Add("Copy Relative Path").OnClick(emitCmd("edit.copy-relative"))
	editMenu.Add("Copy Absolute Path").OnClick(emitCmd("edit.copy-absolute"))
	editMenu.Add("Send Active File to Rex").OnClick(emitCmd("edit.send-rex"))
	editMenu.AddSeparator()
	editMenu.Add("Settings...").OnClick(emitCmd("app.settings"))

	viewMenu := menu.AddSubmenu("View")
	viewMenu.Add("Toggle Sidebar").SetAccelerator("CmdOrCtrl+B").OnClick(emitCmd("view.toggle-sidebar"))
	viewMenu.Add("Move Sidebar Left / Right").OnClick(emitCmd("view.toggle-sidebar-position"))
	viewMenu.Add("Show Git-Ignored Files").OnClick(emitCmd("view.toggle-hidden"))
	viewMenu.Add("Toggle Preview / Source").SetAccelerator("CmdOrCtrl+Shift+V").OnClick(emitCmd("view.toggle-preview"))
	viewMenu.AddSeparator()
	viewMenu.Add("Zoom In").SetAccelerator("CmdOrCtrl+=").OnClick(emitCmd("view.zoom-in"))
	viewMenu.Add("Zoom Out").SetAccelerator("CmdOrCtrl+-").OnClick(emitCmd("view.zoom-out"))
	viewMenu.Add("Reset Zoom").SetAccelerator("CmdOrCtrl+0").OnClick(emitCmd("view.zoom-reset"))
	viewMenu.AddSeparator()
	viewMenu.Add("Refresh Rex Sessions").OnClick(emitCmd("rex.refresh"))

	menu.AddRole(application.WindowMenu)
	app.Menu.SetApplicationMenu(menu)
}

func normalizePathForCompare(p string) string {
	return filepath.Clean(p)
}

func registerURLScheme() error {
	// URL scheme registration on macOS is declared via CFBundleURLTypes in Info.plist.
	return nil
}
