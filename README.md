# Loupe (`loupe-for-rex`)

A lightweight, cross-platform (Windows + macOS) desktop companion app for the [Rex](https://www.superlogical.com/rex) terminal multiplexer, built with **Wails v3** (Go) and **React + TypeScript + Vite + Tailwind CSS**.

## Features

- **Live Rex Workspace Tracking:** Automatically queries active Rex sessions, deduplicates terminal CWDs per session, and streams live updates via `rex events --all --json` (gracefully falls back to manual local folders when Rex is offline).
- **Send to Rex Agent:** Right-click any file or folder to insert `@relative/path`, `relative/path`, or `absolute/path` directly into a target Rex terminal block without pressing Enter.
- **Built-in Viewers & Source Editor:**
  - **Markdown (`.md`, `.mdx`):** GitHub-Flavored Markdown (tables, task lists, callouts, syntax highlighting, clickable relative links) with **Preview | Split | Source** toggle.
  - **HTML & SVG (`.html`, `.htm`, `.svg`):** Built-in `<iframe>` preview backed by Go's Wails v3 asset middleware (`/__local__/<root-id>/...`) with relative CSS/JS/image resolution and **Preview | Source** toggle.
  - **PDF (`.pdf`):** Inline viewer with bundled `pdfjs-dist` (page navigation + zoom) and native WebView fallback.
  - **Images, Video & Audio:** Zoom + checkerboard grid for images; HTML5 `<video>` / `<audio>` streamed via Go `http.ServeContent()` with full HTTP `206 Partial Content` Range scrubbing and playback speed controls.
  - **CodeMirror 6 Source Editor:** Syntax highlighting, search (`Mod+F`), line numbers, and save (`Mod+S`).
- **Live Disk Watching:** Uses `fsnotify` to update expanded file-tree directories and auto-reload open files (or show a non-intrusive reload banner when the editor has unsaved changes).
- **Quick Open (`Ctrl+P` / `⌘+P`):** Fast fuzzy file finder across all active Rex session roots and pinned folders.

## Architecture

| File | Responsibility |
| --- | --- |
| `main.go` | Wails v3 app bootstrap, single-instance & OS launch hooks, service registration, window setup |
| `deeplink.go` | `loupe://` deep-link & CLI argument parsing, `$REX_BLOCK` resolution, startup queue |
| `rex.go` | Rex session/block/CWD discovery, `rex events --all --json` stream (`url_clicked` hook), `rex send` |
| `files.go` | Lazy directory listing, file read/write/CRUD, Quick Open search, manual roots |
| `watcher.go` | `fsnotify` directory/file watching with debounced Wails events |
| `middleware.go` | Workspace-scoped `/__local__/<root-id>/...` HTTP middleware using `http.ServeContent()` |
| `platform_windows.go` | Windows Explorer reveal, default app launch, `HideWindow` subprocess suppression |
| `platform_darwin.go` | macOS Finder reveal, `open`, macOS `PATH`/login-shell `rex` discovery, Edit menu |
| `platform_linux.go` | Linux `xdg-open` reveal/launch and binary lookup |
| `frontend/src/` | React + TypeScript + Tailwind CSS UI, CodeMirror 6, viewers, context menus |

## Prerequisites

- **Go 1.26+**
- **Node.js 20+** and **npm**
- **Wails v3 CLI:**
  ```bash
  go install github.com/wailsapp/wails/v3/cmd/wails3@latest
  ```
- *(Optional)* **Rex CLI (`rex`)** installed and running for live session tracking.

## Development & Build

### Windows

```powershell
# Run in development mode (hot reload)
wails3 dev

# Build production Windows binary (outputs bin/loupe.exe)
wails3 build

# Run Go tests
go test ./...
```

> **PowerShell note:** If PowerShell script execution policy blocks `npm.ps1`, run frontend commands with `npm.cmd` (or let `wails3 build` invoke them via its built-in task runner).

### macOS

```bash
# Run in development mode on macOS
wails3 dev

# Build production macOS binary (outputs bin/loupe)
wails3 build

# Package macOS .app bundle (outputs bin/loupe.app)
wails3 package

# Build universal (arm64 + amd64) .app bundle
wails3 task darwin:package:universal
```

### Cross-Compile Verification from Windows (macOS `darwin`)

Platform-specific code is isolated via Go build tags (`platform_windows.go`, `platform_darwin.go`, `platform_linux.go`). You can verify macOS compilation directly from Windows using Wails v3's CGO-free `purego` tag:

```powershell
$env:GOOS="darwin"; $env:GOARCH="arm64"; $env:CGO_ENABLED="0"
go build -tags purego -o bin/loupe-darwin-arm64 .
```

## Opening Files from Rex / AI Agents

Loupe registers the `loupe://` URL scheme (user-level `HKCU` on Windows, `CFBundleURLTypes` on macOS) and runs as a single instance, so AI agents or shells inside **local or remote** Rex sessions can open files directly in Loupe via `rex open`:

```bash
# Open a file relative to the current Rex terminal block (works on local & remote sessions!)
rex open "loupe://open?block=$REX_BLOCK&path=report.html"

# Open a Markdown or source file in a specific view mode and jump to a 1-based line
rex open "loupe://open?block=$REX_BLOCK&path=src/app.ts&mode=source&line=42"

# Open an absolute path on an explicit remote Rex host
rex open "loupe://open?host=workstation&path=/home/dev/project/README.md&mode=split"
```

Supported `loupe://open` (or `loupe://file`) query parameters:

| Parameter | Description |
| --- | --- |
| `path` | File path to open (required; relative paths resolve against the matching `$REX_BLOCK` CWD). |
| `block` | Rex block ID (e.g. `$REX_BLOCK`) used to infer host, working directory, and workspace root. |
| `session` | Optional Rex session ID (e.g. `$REX_SESSION`). |
| `host` | Optional remote Rex host label (inferred automatically when `block` is provided). |
| `mode` | Optional view mode: `preview`, `split`, or `source`. |
| `line` | Optional 1-based line number to scroll to in the source editor. |

Clicking a printed `loupe://...` link inside a Rex terminal also opens it directly in Loupe.

### Local CLI Usage

```bash
# Open a local file (relative or absolute)
loupe path/to/file.md

# Open a local file and jump straight to line 42
loupe src/app.ts:42

# Open via deep-link URL
loupe "loupe://open?path=docs/guide.md&mode=split"
```

## Keyboard Shortcuts

| Action | Windows / Linux | macOS |
| --- | --- | --- |
| Quick Open | `Ctrl+P` | `⌘P` |
| Toggle Sidebar | `Ctrl+B` | `⌘B` |
| Save File | `Ctrl+S` | `⌘S` |
| Close Tab | `Ctrl+W` | `⌘W` |
| Toggle Preview / Split / Source | `Ctrl+Shift+V` | `⌘⇧V` |
| Find in Editor | `Ctrl+F` | `⌘F` |
| Word Wrap | `Alt+Z` | `⌥Z` |
| Settings | `Ctrl+,` | `⌘,` |

## Contributing

Contributions are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, cross-platform guidelines, and test commands.

## License

MIT — see [LICENSE](LICENSE).

