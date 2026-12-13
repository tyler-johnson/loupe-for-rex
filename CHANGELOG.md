# Changelog

All notable changes to **Loupe for Rex** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.1] - 2026-12-13

### Added
- **Markdown Release Notes in Settings:** **Settings → Updates** now renders release notes as formatted GitHub-Flavored Markdown with scrollable tables and external links opening in your default browser.
- **Launch Checkbox on Windows Installer:** Added a **Launch Loupe for Rex** checkbox (checked by default) to the NSIS installer finish page, launching de-elevated under the interactive user token.

### Fixed
- **Windows In-App Update Installer Launch (UAC):** Switched the Windows updater from `CreateProcess` (`exec.Command`) to `ShellExecute` so launching the machine-scope NSIS installer properly triggers the Windows UAC elevation prompt instead of failing with `The requested operation requires elevation`.

## [0.2.0] - 2026-12-13

### Added
- **Signed & Notarized macOS Releases:** Universal (`arm64` + `x86_64`) `.dmg` and `.zip` builds are now signed with an Apple Developer ID Application certificate, notarized with Apple, and stapled in CI so they open directly without Gatekeeper warnings.
- **Persistent Explorer Tree State:** Loupe now remembers which local/remote folders are expanded and which Rex sessions are collapsed across restarts (stored alongside pinned folders in `state.json`), automatically reloading visible open directories on launch and preserving an intentionally all-collapsed state.

### Fixed
- **Windows `loupe://` Deep Links & CLI from Rex Terminals (Session 0 Isolation):** Added a token-authenticated `127.0.0.1` loopback IPC listener for the main Loupe instance so `Start-Process "loupe://..."` and `loupe <file>` invoked from shells/agents inside `rex-server`'s Windows Service (Session 0) forward cleanly to the running desktop Loupe window (Session 1).
- **Collapse Folders Button State:** Disabled the **Collapse Folders** button whenever no currently visible folders are expanded, and scoped two-step collapse (subfolders, then roots) to visible roots so collapsed/other-session state doesn't interfere.
- **macOS Empty-State Action Buttons:** Widened the empty-state layout container so **Quick Open**, **Open Folder**, and **Settings** stay on a single centered line without wrapping.

### Changed
- **Cleaner Explorer Sidebar:** Removed the redundant status dot next to **Explorer** (already shown in the bottom status bar), removed the icon from Rex session headers, and preserved Rex's original session-name casing instead of uppercasing it.

## [0.1.0] - 2026-12-12

### Added
- Initial cross-platform release of **Loupe for Rex** for Windows (`amd64` installer + portable, `arm64` portable), macOS (Universal `.dmg` + `.zip`), and Linux (`.deb`, `.AppImage`, `.tar.gz`).
- Live local and remote Rex workspace sync (`rex events --all --json`), pane titles, agent status, and `@file` context sending back to Rex panes.
- Tabbed previewer and editor for Markdown, HTML/SVG, PDF, images, video, audio, and CodeMirror 6 source code, plus Quick Open (`Ctrl/Cmd+P`) and pinned local folders.
- `loupe://` URL scheme registration, single-instance forwarding, isolated `--session` mode, and built-in AI agent skill & Claude Code `SessionStart` hook installer (`loupe skill setup`).
- Built-in GitHub Releases update checker and in-app updater.

[0.2.1]: https://github.com/tyler-johnson/loupe-for-rex/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/tyler-johnson/loupe-for-rex/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/tyler-johnson/loupe-for-rex/releases/tag/v0.1.0
