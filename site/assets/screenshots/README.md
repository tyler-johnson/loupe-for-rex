# Loupe for Rex — Screenshot Checklist (Windows & macOS)

Drop captured PNGs directly into this folder (`site/assets/screenshots/`) using the exact filenames below.  
Both the **GitHub Pages landing site** (`site/index.html`) and **`README.md`** automatically pick up these files as soon as they exist — no HTML or Markdown edits required.

## One-Command Automated Capture

Loupe for Rex ships with automated screenshot capture scripts backed by **`--demo`** mode. Each script launches an isolated demo workspace (zero real user settings, hostnames, or Rex sessions touched), waits for the UI, fonts, and preset state (including the **Send to Rex** submenu on `--demo-preset remote`) to settle, crops flush to the window bounds without drop shadows, and writes all PNGs directly into `site/assets/screenshots/`.

### Windows (PowerShell)

```powershell
# Capture all 4 Windows screenshots (hero-windows.png, markdown-split-windows.png, remote-rex-windows.png, diff-viewer-windows.png)
.\scripts\capture-screenshots.ps1

# Optional: capture a subset, adjust settle delay, or capture all 7 presets
.\scripts\capture-screenshots.ps1 -Only hero,diff
.\scripts\capture-screenshots.ps1 -WaitSeconds 4.0
.\scripts\capture-screenshots.ps1 -IncludeAll
```

- Automatically enables Per-Monitor V2 DPI awareness and reads `DWMWA_EXTENDED_FRAME_BOUNDS` so captures have exact pixel dimensions with no invisible Windows 11 shadow borders.
- Uses `bin\loupe.exe` by default (override with `-ExePath`).

### macOS (Terminal)

```bash
# Capture all 4 macOS screenshots (hero-macos.png, html-browser-macos.png, themes-settings-macos.png, workspaces-macos.png)
./scripts/capture-screenshots.sh

# Optional: capture a subset, adjust settle delay, or point at a specific .app bundle
./scripts/capture-screenshots.sh --only hero,workspaces
./scripts/capture-screenshots.sh --wait 4.0
./scripts/capture-screenshots.sh --app "/Applications/Loupe for Rex.app"
```

- Auto-discovers the built binary from `bin/Loupe for Rex.app`, `bin/loupe.app`, `/Applications/Loupe for Rex.app`, or `bin/loupe`.
- Captures flush borderless windows via `screencapture -l <CGWindowID> -o -x` (ensure your terminal has **Screen Recording** permission in **System Settings → Privacy & Security → Screen & System Audio Recording**).

## Hero Showcase

| Filename | Platform | Default Size | What to Capture |
| --- | --- | --- | --- |
| `hero-windows.png` | Windows 11 | `1600×920` (scaled by DPI) | Full Loupe window in **Obsidian Dark** showing the Rex sidebar with active local + remote sessions, multiple open tabs, and a rich Markdown Split Preview. |
| `hero-macos.png` | macOS | `1600×920` (`3200×1840` @2×) | Full Loupe window on macOS in **Obsidian Dark** with native traffic-light window controls, Rex workspace sidebar, and code/preview tabs. |

## Feature Gallery

| Filename | Platform | Default Size | What to Capture |
| --- | --- | --- | --- |
| `markdown-split-windows.png` | Windows | `1600×1000` | Markdown file open in **Split** mode (CodeMirror 6 source on the left, rendered GFM with tables/callouts/code blocks on the right). |
| `html-browser-macos.png` | macOS | `1600×1000` | Built-in **HTML / SVG Browser** preview showing an AI-generated interactive HTML report with the Back/Forward buttons and sanitized `file:///` location bar visible. |
| `remote-rex-windows.png` | Windows | `1120×700` (zoomed crop) | Expanded **remote Rex host** (`build-box`) in the sidebar with the right-click context menu automatically open on `eval_metrics.py` showing **Send to Rex**. |
| `themes-settings-macos.png` | macOS | `1120×700` | **Settings modal** open over **Tokyo Night** showing the 24 built-in themes and editor preferences. |
| `diff-viewer-windows.png` | Windows | `1120×700` | Explorer **Changes** tab active with modified/added files and `internal/router.go` open in **Split Diff** mode. |
| `workspaces-macos.png` | macOS | `1120×700` (zoomed crop) | Open **Workspace Switcher** popover showing color-coded folder, remote host, and Rex session workspaces. |

## Manual Per-Preset Reference (`--demo` Flags)

If you want to launch a single preset interactively (for tweaking or manual captures):

- `--demo` (or `LOUPE_DEMO=1`): enables isolated demo mode and cleans up the temp workspace on exit.
- `--size <W>x<H>`: sets the exact initial window size (e.g. `1600x920` or `1600x1000`).
- `--demo-preset <hero|markdown|html|remote|settings|diff|workspaces>`: selects the pre-opened tabs, expanded tree, diff view, workspace switcher, context menu, and modal state (default: `hero`).
- `--demo-theme <themeId>`: overrides the preset theme (`dark`, `tokyo-night`, `catppuccin-mocha`, `nord`, `gruvbox-dark`, `rose-pine`, `light`, `solarized-light`).

### Windows (Manual)

```powershell
# 1. hero-windows.png (Obsidian Dark · local + remote sessions · Markdown split + tabs)
.\bin\loupe.exe --demo --size 1600x920 --demo-preset hero

# 2. markdown-split-windows.png (Markdown Split view with GFM table, checklist, callout & code)
.\bin\loupe.exe --demo --size 1600x1000 --demo-preset markdown

# 3. remote-rex-windows.png (Expanded build-box remote host + Send to Rex submenu on eval_metrics.py)
.\bin\loupe.exe --demo --size 1120x700 --demo-preset remote

# 4. diff-viewer-windows.png (Explorer Changes tab + Split Diff viewer on internal/router.go)
.\bin\loupe.exe --demo --size 1120x700 --demo-preset diff
```

### macOS (Manual)

```bash
# 5. hero-macos.png (Obsidian Dark · native traffic lights · local + remote sessions)
open -n -a "Loupe for Rex" --args --demo --size 1360x820 --demo-preset hero

# 6. html-browser-macos.png (Interactive HTML benchmark dashboard + sanitized file:/// bar)
open -n -a "Loupe for Rex" --args --demo --size 1120x700 --demo-preset html

# 7. themes-settings-macos.png (Settings → Appearance over Tokyo Night; swap --demo-theme to taste)
open -n -a "Loupe for Rex" --args --demo --size 1120x700 --demo-preset settings --demo-theme tokyo-night

# 8. workspaces-macos.png (Open Workspace Switcher popover with scoped folder, host & session workspaces)
open -n -a "Loupe for Rex" --args --demo --size 1120x700 --demo-preset workspaces
```

*(If running an unpacked macOS app bundle directly, replace `open -n -a "Loupe for Rex" --args` with `./bin/Loupe\ for\ Rex.app/Contents/MacOS/loupe`.)*

## Capture Tips

- `--demo` mode guarantees 100% sanitized hostnames, session names, and display paths with zero real user state touched.
- Keep window framing consistent with a flush borderless crop (the site wraps screenshots in a crisp dark frame automatically).
- Optimize PNGs with `oxipng` / `pngquant` if files exceed ~1 MB for instant GitHub Pages loading.
