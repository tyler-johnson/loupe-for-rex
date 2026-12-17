<div align="center">

<img src="build/appicon.png" width="96" alt="Loupe for Rex icon" />

# Loupe for Rex

**A fast, native visual workspace for the [Rex](https://www.superlogical.com/rex) terminal multiplexer. Zero Electron.**

Built for developers running **Claude Code**, **Codex**, **OpenCode**, **Pi**, **Antigravity**, **Gemini CLI**, and **Copilot CLI** inside Rex on **Windows** & **macOS**.

<p>
  <a href="https://github.com/tyler-johnson/loupe-for-rex/releases/latest">
    <img src="https://img.shields.io/github/v/release/tyler-johnson/loupe-for-rex?display_name=tag&sort=semver&style=flat-square&color=3b82f6" alt="Latest Release" />
  </a>
  <a href="https://github.com/tyler-johnson/loupe-for-rex/actions/workflows/ci.yml">
    <img src="https://img.shields.io/github/actions/workflow/status/tyler-johnson/loupe-for-rex/ci.yml?branch=main&style=flat-square&label=CI" alt="CI Status" />
  </a>
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/license-MIT-22d3ee?style=flat-square" alt="MIT License" />
  </a>
  <img src="https://img.shields.io/badge/platforms-Windows%20%7C%20macOS-7c3aed?style=flat-square" alt="Platforms: Windows and macOS" />
</p>

<p>
  <a href="https://tyler-johnson.github.io/loupe-for-rex/"><strong>Website</strong></a> ·
  <a href="https://github.com/tyler-johnson/loupe-for-rex/releases/latest"><strong>Download</strong></a> ·
  <a href="#opening-files-from-rex--ai-agents"><strong>Agent Deep Links</strong></a> ·
  <a href="#building-from-source"><strong>Build from Source</strong></a>
</p>

</div>

---

## Screenshots

<table>
  <tr>
    <td width="50%" align="center">
      <strong>Windows (WebView2)</strong><br />
      <img src="site/assets/screenshots/hero-windows.png" alt="Loupe for Rex running on Windows 11 with WebView2" />
    </td>
    <td width="50%" align="center">
      <strong>macOS (WKWebView)</strong><br />
      <img src="site/assets/screenshots/hero-macos.png" alt="Loupe for Rex running on macOS with WKWebView" />
    </td>
  </tr>
</table>

---

## Why Loupe for Rex?

AI coding agents live in the terminal, but the artifacts they produce — architecture docs, interactive HTML reports, diffs, PDFs, plots, and recordings — demand a fast visual companion. Opening a heavyweight Electron IDE or juggling twenty browser tabs breaks flow.

**Loupe for Rex** pairs a **~18 MB native Go + Wails v3** backend with your OS's native webview (**WebView2** on Windows, **WKWebView** on macOS) and binds directly to your live Rex sessions — local and remote.

## Highlights

- **Persistent Multi-Window Workspaces (`Ctrl+Shift+W` / `⌘⇧W`):** Spin out dedicated windows scoped to any folder (local or remote), remote Rex host, or Rex session via the Explorer sidebar **Workspace Switcher** or right-click → **Open in Workspace Window**. Each workspace remembers its accent dot, independent light/dark themes, pinned folders, tree state, and window position/size across restarts, with portal buttons in Main (`Ctrl+Shift+M` / `⌘⇧M`), specificity-based `loupe://` deep-link routing, and `--workspace` CLI targeting.
- **Live Local + Remote Rex Sync & First-Class Pins:** Automatically discovers active local and remote Rex sessions (`rex hosts`), merges shared working directories into a clean unified tree (with an optional **Group Folders by Rex Session** setting), lets you pin any folder (top-level or subfolder) right into the main tree so it stays even after sessions close, and lets you right-click any folder → **Open in Rex** to spawn a new pane or session with that folder as its CWD.
- **Open Files Straight from AI Agents (`loupe://` Deep Links & HTTPS Redirector):** Registers the `loupe://` URL scheme with an HTTPS redirector (`https://tyler-johnson.github.io/loupe-for-rex/open?...`) and automatic multi-device Rex client routing so shells or AI agents can open any local or remote Rex file (and jump to a line or view mode) right inside Loupe.
- **Send Context Back to Any Rex Session:** Right-click any file, folder, or tab → **Send to Rex** to pick from your open Rex sessions (with the bottom-right status-bar target highlighted) and inject paths in your preferred format **without** auto-submitting — or use **Copy Path** for `@relative/path`, `relative/path`, or absolute paths.
- **Unified Preview Browser & Dev Viewers:** Every preview tab shares a unified browser bar (Back/Forward history with scroll restoration, Reload, and an address bar accepting OS paths, `file://`, `rex://`, `http(s)://`, `localhost`, and bare domains) plus a `+` **New Tab** button (`Ctrl+T` / `⌘T`). Clicking links inside HTML or Markdown opens images, videos, PDFs, Markdown, and HTML right in-place using Loupe's full viewers (or right-click / middle-click to open links or images in a new tab):
  - **Markdown (`.md`, `.mdx`):** GitHub-Flavored Markdown (tables, task lists, callouts, sanitized GitHub-style HTML, syntax highlighting, clickable relative links) with **Preview | Split | Source** toggle.
  - **HTML & SVG Preview (`.html`, `.htm`, `.svg`):** Workspace-scoped Go middleware (`/__local__/<root-id>/...`) with live theme/scrollbar canvas matching, instant Back to heavy image pages, and **Preview | Source** toggle.
  - **Inline PDF (`.pdf`):** Bundled `pdfjs-dist` viewer with page navigation & zoom plus native fallback.
  - **Images, Video & Audio:** Magnifier click-to-zoom, `Ctrl`+click zoom out, `Space`+drag pan, fit-relative zoom steps, and transparency checkerboard for images; HTML5 `<video>` / `<audio>` streamed via Go `http.ServeContent()` with full HTTP `206 Partial Content` Range scrubbing and playback speed controls.
  - **CodeMirror 6 Source Editor:** 100+ languages, find & replace, line jump, word wrap, live `fsnotify` reload banners, and save (`Mod+S`).
- **VS Code-Style Tabs, Explorer & 24 Built-In Themes:** Preview vs. persistent tabs, drag-to-reorder, tear-off or Explorer **Open in New Window**, real `.gitignore` filtering with separate Hide Dotfiles and configurable Excluded System Files lists, Interface Size (`Small | Medium | Large`), and **24 themes (12 dark + 12 light)** with independent **Color Scheme (`System | Light | Dark`)**, **Dark Theme**, and **Light Theme** selection per workspace.
- **Instant Parallel Quick Open (`Ctrl+P` / `⌘P`) & Built-In Updater:** Multi-threaded cached fuzzy file search across every active Rex workspace root and pinned folder, plus optional daily update checks and SHA-256-verified in-app updates from GitHub Releases.

---

## Download

Grab the latest prebuilt release for **Windows** or **macOS** from [GitHub Releases](https://github.com/tyler-johnson/loupe-for-rex/releases/latest):

| Platform | Runtime | Release Artifact |
| --- | --- | --- |
| **Windows 10 / 11** (`amd64` & `arm64`) | Native WebView2 | NSIS installer (`amd64`) & portable `.zip` on [GitHub Releases](https://github.com/tyler-johnson/loupe-for-rex/releases/latest) |
| **macOS** (Apple Silicon & Intel) | Native WKWebView | Universal `.dmg` & `.zip` on [GitHub Releases](https://github.com/tyler-johnson/loupe-for-rex/releases/latest) |

---

## Opening Files from Rex / AI Agents

Loupe registers the `loupe://` URL scheme (user-level `HKCU` on Windows, `CFBundleURLTypes` on macOS) and runs as a single instance. Agents or shells inside Rex can open files directly via the OS URL handler (`open` on macOS, `Start-Process` on Windows, `xdg-open` on Linux) or print clickable `loupe://` links from **local or remote** Rex panes:

```bash
# macOS: open a file relative to the current Rex terminal block
open "loupe://open?block=$REX_BLOCK&path=report.html"

# macOS: jump straight to line 42 in source mode
open "loupe://open?block=$REX_BLOCK&path=src/app.ts&mode=source&line=42"

# Windows (PowerShell): open a file relative to the current Rex terminal block
Start-Process "loupe://open?block=$env:REX_BLOCK&path=report.html"

# Open an absolute path on an explicit remote Rex host in split Markdown view
open "loupe://open?host=workstation&path=/home/dev/project/README.md&mode=split"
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

Clicking any printed `loupe://...` URL inside a Rex terminal also opens it directly in Loupe for Rex.

### AI Agent Skill & Conditional Session Hook

Teach **Claude Code**, **Codex**, **OpenCode**, **Pi**, **Antigravity**, **Gemini CLI**, **Copilot CLI**, and other terminal coding agents to use Loupe for Rex automatically:

- **One-click GUI setup:** Open **Settings (`Ctrl+,` / `⌘,`) → Rex Integration → AI Agent Integration** to install or remove:
  - **Agent Skill** (`~/.agents/skills/loupe/SKILL.md`) — shared skill standard (Codex, OpenCode, Pi, Antigravity, Gemini CLI, Copilot CLI, & other agents)
  - **Claude Code Skill** (`~/.claude/skills/loupe/SKILL.md`, honors `CLAUDE_CONFIG_DIR`)
  - **Claude Code `SessionStart` Hook** (`~/.claude/settings.json`) — injects a tiny ~35-token `loupe://` reminder **only** when `$REX_BLOCK` is set (zero token overhead outside Rex), preserving all existing settings and hooks.
- **CLI setup:** Run `loupe skill setup` (or `--target claude|codex|opencode|pi|gemini|copilot|antigravity|agents|all`) to install the embedded `loupe` skill (`loupe skill status` to check, `loupe skill remove` to uninstall, `loupe skill print` to inspect it).

Once enabled, agents print clickable `loupe://` links when listing files or referencing lines, and launch `loupe://open?block=$REX_BLOCK&path=...` via the OS URL handler (`open` / `Start-Process` / `xdg-open`) directly when creating or previewing visual artifacts.

### Local CLI Usage

```bash
# Open a local file (relative or absolute)
loupe path/to/file.md

# Open a local file and jump straight to line 42
loupe src/app.ts:42

# Open via deep-link URL
loupe "loupe://open?path=docs/guide.md&mode=split"
```

---

## Keyboard Shortcuts

| Action | Windows | macOS |
| --- | --- | --- |
| New Tab | `Ctrl+T` | `⌘T` |
| Quick Open | `Ctrl+P` | `⌘P` |
| Workspace Switcher | `Ctrl+Shift+W` | `⌘⇧W` |
| Focus Main Window | `Ctrl+Shift+M` | `⌘⇧M` |
| Focus Address Bar | `Ctrl+L` | `⌘L` |
| Back / Forward | `Alt+←` / `Alt+→` | `⌘[` / `⌘]` |
| Toggle Sidebar | `Ctrl+B` | `⌘B` |
| Save File | `Ctrl+S` | `⌘S` |
| Close Tab | `Ctrl+W` | `⌘W` |
| Toggle Preview / Split / Source | `Ctrl+Shift+V` | `⌘⇧V` |
| Find in Editor | `Ctrl+F` | `⌘F` |
| Word Wrap | `Alt+Z` | `⌥Z` |
| Settings | `Ctrl+,` | `⌘,` |

---

## Building from Source

### Prerequisites

- **Go 1.26+**
- **Node.js 20+** and **npm**
- **Wails v3 CLI:**
  ```bash
  go install github.com/wailsapp/wails/v3/cmd/wails3@latest
  ```
- *(Optional)* **Rex CLI (`rex`)** installed and running for live session tracking.

### Windows

```powershell
# Run in development mode (hot reload)
wails3 dev

# Build production Windows binary (outputs bin/loupe.exe)
wails3 build

# Run Go tests
go test ./...
```

> **PowerShell note:** If PowerShell execution policy blocks `npm.ps1`, run frontend commands with `npm.cmd` (or let `wails3 build` invoke them via its built-in task runner).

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

### Cross-Compile Check from Windows (macOS `darwin`)

Platform-specific hooks are isolated behind Go build tags (`platform_windows.go`, `platform_darwin.go`). You can verify macOS compilation directly from Windows with Wails v3's CGO-free `purego` tag:

```powershell
$env:GOOS="darwin"; $env:GOARCH="arm64"; $env:CGO_ENABLED="0"
go build -tags purego -o bin/loupe-darwin-arm64 .
```

---

## Architecture

| Path | Responsibility |
| --- | --- |
| `main.go` | Wails v3 app bootstrap, single-instance & OS launch hooks, `loupe skill` CLI, service registration, window setup |
| `agent_integration.go` | Embedded `skills/loupe/SKILL.md` installer, safe Claude Code `SessionStart` hook management, manual snippets |
| `deeplink.go` / `session_ipc.go` | `loupe://` deep-link & CLI argument parsing, `$REX_BLOCK` resolution, startup queue, isolated `--session` IPC |
| `rex.go` / `remote.go` | Local & remote Rex host/session discovery, live titles & `program_status`, `rex events` stream, `rex send`, remote file access |
| `files.go` | Lazy directory listing, real `.gitignore` & excluded-file filtering, file read/write/CRUD, Quick Open search, manual roots |
| `watcher.go` | `fsnotify` directory & file watching with debounced Wails events |
| `middleware.go` | Workspace-scoped `/__local__/<root-id>/...` & `/__remote__/<host>/...` HTTP middleware using `http.ServeContent()` |
| `settings.go` | Persistent user settings (themes, interface size, editor preferences, `.gitignore`/dotfile/excluded-file rules, hidden Rex hosts) |
| `updater.go` / `version.go` | GitHub Releases version check, daily update polling, SHA-256 verification, in-app self-update |
| `windows.go` / `workspaces.go` | Secondary detached windows, persistent folder/host/session workspaces, window bounds persistence, and specificity routing |
| `platform_windows.go` / `platform_darwin.go` / `platform_linux.go` | Native Explorer/Finder reveal, URL-scheme hooks, macOS login-shell `rex` lookup & Edit menu, OS update installers |
| `frontend/src/` | React + TypeScript + Tailwind CSS carded UI, unified preview browser bar, CodeMirror 6, viewers, context menus, 24 themes |

---

## Contributing & Security

- Contributions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) for setup, guidelines, and test commands.
- Please report security vulnerabilities responsibly via [SECURITY.md](SECURITY.md).
- Community expectations are outlined in [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## License

MIT — see [LICENSE](LICENSE).
