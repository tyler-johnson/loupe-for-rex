# Changelog

All notable changes to **Loupe for Rex** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.5.0] - 2026-12-17

### Added
- **Built-In Diff Viewer & Git Worktree Review:** Added a worktree-aware Git backend and VS Code-style **Files** / **Changes** sidebar icon tabs with a live change counter, `M`/`A`/`D`/`R`/`?` badges, `+added / -removed` stats, linked `git worktree` detection (`WT`), and **Working vs `HEAD`**, **Staged vs `HEAD`**, and **Branch/Worktree vs merge-base** comparisons (auto-detecting `origin/HEAD` → `main` → `master` with a manual ref picker).
  - **Code & Patches:** CodeMirror 6 **Split** and **Unified** diff views across all 24 themes with collapsible unchanged context, Prev/Next Hunk navigation, live working-copy editing, `.diff`/`.patch` line highlighting, and arbitrary two-file **Select for Compare → Compare with…**.
  - **Markdown Rich Diff:** Rendered red/green **Rendered Diff** alongside **Source Diff** (`Rendered Diff | Source Diff | Preview | Split | Source`).
  - **Image Diffs:** **Side-by-Side** (synced zoom & pan), draggable **Wipe Slider**, **Onion-Skin** opacity, and **Difference** blend mode.
  - **HTML & SVG Diffs:** Side-by-Side, Wipe, and instant **A/B** iframe comparisons served straight from Git object storage via `/__git__/`.
- **Selection-Aware Send to Rex & Batched Inline Review Comments:** Unified pane-level **Send to Rex** across the Explorer, Tabs, and every viewer (1-click direct send when a single pane is active, or pick any open pane — never auto-submitting). Highlight text in Code, Diffs, rendered Markdown (mapped back to source lines & headings), HTML, or PDFs (with selectable text layer & page anchors) to send `@path:Lstart-Lend` quotes via the floating selection pill or `Ctrl/Cmd+Shift+L`, or click the gutter `+` button to queue multi-file inline review comments and dispatch them together from the **Review Queue Bar**.
- **Full Per-Workspace Session Persistence:** Every workspace (and Main) now remembers its open tabs (local, remote, web, New Tab, diff/compare, view modes, and scroll positions), active tab, Explorer/Git comparison mode and ref, target Rex pane, and queued review comments across restarts and window close/reopen cycles.
- **Diff & Changes Deep Links (`loupe://`):** Added `mode=diff|rich-diff` and `base=head|staged|branch|<ref>` query support to `loupe://open`, plus `loupe://changes?block=$REX_BLOCK&base=...` (including HTTPS redirector and embedded agent skill support).

### Changed
- **Refined VS Code-Style Sidebar & Consistent Hide Settings:** Connected icon tabs for **Files** and **Changes**, inline `Pin`/`Refresh`/`Collapse All` actions on the **Explorer** header, and renamed the git-ignore toggle to **Hide Git-Ignored Files** (matching **Hide Dotfiles**), showing git-ignored files grayed out by default and syncing changes live across all windows.

### Fixed
- **Rate-Limit-Resilient GitHub Releases Updater:** Added ETag/`If-None-Match` (`304 Not Modified`) caching and an automatic fallback on `HTTP 403`/`429` API rate limits via `releases/latest` redirect + `SHA256SUMS.txt` asset discovery.
- **Tab Bar Overflow Scrollbars:** Defined `.no-scrollbar`, added `overflow-y-hidden` and transparent scrollbar corners, and enabled mouse-wheel horizontal scrolling on overflowing tab strips.
- **Git Repo Root Matching Across Symlinks & Short Paths:** Resolved symlinks and Windows 8.3 short paths on the longest existing ancestor when matching files against `git rev-parse --show-toplevel` (including deleted files).

## [0.4.0] - 2026-12-16

### Added
- **Persistent Workspaces:** Open dedicated, isolated Loupe windows scoped to any folder (local or remote), remote Rex host, or Rex session via the new **Workspace Switcher** at the top of the Explorer sidebar (`Ctrl/Cmd+Shift+W`) or right-click → **Open in Workspace Window**. Workspaces persist their accent dot color, custom themes, pinned folders, tree expand/collapse state, and window position/size across restarts, with portal buttons in the Main window (`Ctrl/Cmd+Shift+M`), specificity-based `loupe://` deep-link routing, `--workspace` CLI targeting, and **Reopen Last Workspace Set**.
- **24 Themes with Separate Light/Dark & System Color Scheme:** Split color scheme (`System`, `Light`, `Dark`) from theme selection with independent **Light Theme** (12 themes) and **Dark Theme** (12 themes) pickers in **Settings → Workspace**, automatically switching between your chosen light and dark themes when your OS appearance changes. Both Main and scoped workspace windows configure their theme and workspace options in the dedicated **Workspace** settings section.
- **Unified Preview Browser Bar & New Tab (`+` / `Ctrl/Cmd+T`):** All preview tabs (HTML, SVG, Markdown, images, videos, audio, PDFs, and web pages) now share a unified browser navigation bar with Back (`Alt+←` / `⌘[`), Forward (`Alt+→` / `⌘]`), Reload, and an address bar (`Ctrl/Cmd+L`) supporting OS paths, `file://`, `rex://`, `http(s)://`, `localhost`, and bare web domains. Clicking `+` (or `Ctrl/Cmd+T`) opens a minimal New Tab with the address bar focused.
- **In-Tab Link Navigation & Scroll Restoration:** Clicking links inside HTML or Markdown to local/remote images, videos, audio, PDFs, Markdown, or HTML navigates in-place using Loupe's full viewers with per-tab history and scroll position restoration on Back, Forward, and Reload. Drilling from a heavy HTML page into media/PDF/Markdown keeps the underlying HTML iframe mounted so hitting Back is instant.
- **Explorer & Browser Context Menu Actions:** Added **Open in New Window** to the Explorer file tree context menu (matching detached tab windows and inheriting workspace scope) and added separate **Open Link in New Tab** / **Open Image in New Tab** sections to the browser context menu (plus `target="_blank"`, `Ctrl/Cmd`+click, and middle-click opening internal file links in a new Loupe tab).

### Fixed
- **Window Position & Bounds Restoration:** Saved window position, size, and maximized state now restore accurately on startup (clamping to connected monitors after launch) for both Main and workspace windows.
- **Instant Custom Context Menu on Heavy HTML Pages:** Attached browser context menu and navigation listeners as soon as the iframe document commits rather than waiting for all large images to finish loading, and disabled the native WebView default context menu globally so it never pops up over Loupe's menus.
- **Silent Folder Picker Cancel on Windows:** Cancelling the Windows folder picker dialog when adding a folder or creating a folder workspace no longer shows an error toast.

## [0.3.1] - 2026-12-15

### Added
- **VS Code-Style Parallel, Cached Quick Open (`Ctrl/Cmd+P`):** Rewrote workspace file search with optimal fuzzy alignment (camelCase, path/word separator, consecutive-run, and filename-start bonuses), space-separated multi-term queries, full/root-prefixed path matching, direct exact-path resolution (including pasted `\`, `@`, `./`, quoted, and `:line:col` paths), concurrent multi-threaded directory scanning with no file-count cap, and a lean in-memory session cache with 60s idle eviction.
- **Auto-Launch Loupe from Windows Session 0 Deep Links:** When a `loupe://` deep link or CLI call runs from a Windows Rex terminal (Session 0) while Loupe isn't running, Loupe now automatically launches in your active desktop session (Session 1) via a per-user interactive Scheduled Task (no browser tab) with a local Rex desktop client fallback.

### Fixed
- **Windows PowerShell 5.1 Claude `SessionStart` Hook Parse Error:** Replaced UTF-8 em-dashes in generated Windows `.ps1` hook templates with pure 7-bit ASCII so PowerShell 5.1 (which decodes BOM-less UTF-8 as Windows-1252) never misparses em-dash bytes as a closing quote.
- **macOS Window Close Lifecycle:** Closing the Loupe window on macOS now keeps the app running in the Dock (`Cmd+Q` quits as expected) and cleanly recreates/focuses the window on Dock icon click, **File → New Window (`Cmd+N`)**, or incoming `loupe://` deep links.

## [0.3.0] - 2026-12-14

### Added
- **Unified Explorer & First-Class Pinned Folders:** Active Rex workspaces are now deduplicated into a single clean tree by default, with an opt-in **Settings → Appearance → Group Folders by Rex Session** toggle when you prefer separate session sections. Pinned folders now live directly in the main Explorer tree (with a Pin icon in unified mode, or as a collapsible **Pinned Folders** group when grouped by session), deduplicate with matching active Rex roots, and stay accessible even after sessions close.
- **Pin / Unpin Any Folder & Open in Rex:** Right-click any local folder (top-level or nested subfolder) to **Pin Folder** / **Unpin Folder**, and right-click any local or remote folder → **Open in Rex** to split a new terminal pane inside any open session or launch a **New Session** with that folder as its working directory.
- **Session-Targeted Send to Rex & Copy Path Submenu:** **Send to Rex** in file and tab context menus now lists all open Rex sessions (highlighting the target selected in the bottom-right status bar) and injects paths using the format configured in Settings. Copy actions are consolidated into a **Copy Path** submenu with `@relative/path`, `relative/path`, and OS-aware `C:\absolute\path` / `/absolute/path`.
- **Magnifier & Panning Image Viewer:** Default magnifier cursor (`zoom-in`) clicks to zoom in around the cursor, `Ctrl`+click zooms out around the cursor (`Ctrl`+wheel / trackpad pinch also zoom around the cursor), `Space`+drag (or middle-mouse drag) pans smoothly with rAF-coalesced scrolling and compositor layer isolation, and `+`/`-` step to the next discrete zoom level relative to the current fit scale.
- **Multi-Device `loupe://` Routing & HTTPS Redirector:** Enabled the GitHub Pages HTTPS link redirector (`https://tyler-johnson.github.io/loupe-for-rex/open?...`) by default and added automatic routing of `loupe://` deep links to the active or targeted Rex client (`&client=...` / `$REX_BLOCK` owner), with synced agent skills and hooks.
- **Optional Windows Installer Shortcuts:** Added optional components to the Windows NSIS installer for Start Menu shortcuts (enabled by default) and Desktop shortcuts (disabled by default).

### Fixed
- **Zoomed Image Left/Top Clipping:** Moved flex centering off the image scroll container onto an inner wrapper so zoomed-in images never clip unreachable left or top edges.
- **Windows Fullscreen Snap Placement Loss:** Intercepted Win32 fullscreen style/position transitions so exiting HTML5 video fullscreen returns snapped windows (Aero Snap / Windows 11 Snap Layouts / FancyZones) to their exact snapped bounds instead of reverting to their original pre-snap rect, while leaving maximized restoration untouched.
- **Independent Per-Tree Folder Expand/Collapse:** Scoped folder expand/collapse state per tree/session (while keeping directory cache shared) so collapsing a shared folder in one session no longer collapses it in another.
- **HTML Preview Background & Scrollbar Matching:** Matched the HTML preview iframe background and scrollbar track to the rendered page or active app theme instead of defaulting to a light canvas.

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

[0.5.0]: https://github.com/tyler-johnson/loupe-for-rex/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/tyler-johnson/loupe-for-rex/compare/v0.3.1...v0.4.0
[0.3.1]: https://github.com/tyler-johnson/loupe-for-rex/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/tyler-johnson/loupe-for-rex/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/tyler-johnson/loupe-for-rex/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/tyler-johnson/loupe-for-rex/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/tyler-johnson/loupe-for-rex/releases/tag/v0.1.0
