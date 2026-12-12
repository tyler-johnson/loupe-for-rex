# Loupe for Rex — Screenshot Checklist (Windows & macOS)

Drop captured PNGs directly into this folder (`site/assets/screenshots/`) using the exact filenames below.  
Both the **GitHub Pages landing site** (`site/index.html`) and **`README.md`** automatically pick up these files as soon as they exist — no HTML or Markdown edits required.

## Hero Showcase

| Filename | Platform | Recommended Size | What to Capture |
| --- | --- | --- | --- |
| `hero-windows.png` | Windows 11 | `1920×1100` (16:9 / wide) | Full Loupe window in **Obsidian Dark** showing the Rex sidebar with active local + remote sessions, multiple open tabs, and a rich Markdown Split Preview or HTML preview. |
| `hero-macos.png` | macOS | `1920×1100` (or `2880×1650` @2×) | Full Loupe window on macOS in **Obsidian Dark** with native traffic-light window controls, Rex workspace sidebar, and code/preview tabs. |

## Feature Gallery

| Filename | Platform | Recommended Size | What to Capture |
| --- | --- | --- | --- |
| `markdown-split-windows.png` | Windows | `1600×1000` | Markdown file open in **Split** mode (CodeMirror 6 source on the left, rendered GFM with tables/callouts/code blocks on the right). |
| `html-browser-macos.png` | macOS | `1600×1000` | Built-in **HTML / SVG Browser** preview showing an AI-generated interactive HTML report with the Back/Forward buttons and `file:///` location bar visible. |
| `remote-rex-windows.png` | Windows | `1600×1000` | Expanded **remote Rex host** in the sidebar with the right-click context menu open showing **Send to Rex** (`@relative/path`, `relative/path`, `absolute/path`). |
| `themes-settings-macos.png` | macOS | `1600×1000` | **Settings modal** open over a colorful theme (e.g., **Catppuccin Mocha** or **Tokyo Night**) showing the 9 built-in theme swatches and editor preferences. |

## Capturing with `--demo` Mode (Windows & macOS)

Loupe for Rex includes a self-contained **`--demo`** mode that creates an isolated temporary workspace with sanitized local (`api-gateway`) and remote (`build-box` / `/srv/gpu-train`) Rex sessions, rich sample files, and automatic preset layout — without running `rex`, modifying your settings/pinned folders, or colliding with an already-open Loupe window.

Supported flags:
- `--demo` (or `LOUPE_DEMO=1`): enables isolated demo mode and cleans up the temp workspace on exit.
- `--size <W>x<H>`: sets the exact initial window size (e.g. `1600x920` or `1600x1000`).
- `--demo-preset <hero|markdown|html|remote|settings>`: selects the pre-opened tabs, expanded tree, and modal state (default: `hero`).
- `--demo-theme <themeId>`: overrides the preset theme (`dark`, `tokyo-night`, `catppuccin-mocha`, `nord`, `gruvbox-dark`, `rose-pine`, `light`, `solarized-light`).

### Windows (PowerShell)

```powershell
# 1. hero-windows.png (Obsidian Dark · local + remote sessions · Markdown split + tabs)
.\bin\loupe.exe --demo --size 1600x920 --demo-preset hero

# 2. markdown-split-windows.png (Markdown Split view with GFM table, checklist, callout & code)
.\bin\loupe.exe --demo --size 1600x1000 --demo-preset markdown

# 3. remote-rex-windows.png (Expanded build-box remote host; right-click eval_metrics.py for Send to Rex menu)
.\bin\loupe.exe --demo --size 1600x1000 --demo-preset remote
```

### macOS (Terminal)

```bash
# 4. hero-macos.png (Obsidian Dark · native traffic lights · local + remote sessions)
open -n -a "Loupe for Rex" --args --demo --size 1600x920 --demo-preset hero

# 5. html-browser-macos.png (Interactive HTML benchmark dashboard + sanitized file:/// bar)
open -n -a "Loupe for Rex" --args --demo --size 1600x1000 --demo-preset html

# 6. themes-settings-macos.png (Settings → Appearance over Tokyo Night; swap --demo-theme to taste)
open -n -a "Loupe for Rex" --args --demo --size 1600x1000 --demo-preset settings --demo-theme tokyo-night
```

*(If running an unpacked macOS app bundle directly, replace `open -n -a "Loupe for Rex" --args` with `./bin/Loupe\ for\ Rex.app/Contents/MacOS/loupe`.)*

## Capture Tips

- `--demo` mode guarantees 100% sanitized hostnames, session names, and display paths with zero real user state touched.
- Keep window framing consistent with a subtle drop shadow or flush borderless crop (the site wraps screenshots in a crisp dark frame automatically).
- Optimize PNGs with `oxipng` / `pngquant` if files exceed ~1 MB for instant GitHub Pages loading.
