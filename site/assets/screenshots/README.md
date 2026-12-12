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

## Capture Tips

- Use a clean demo project / sanitized hostnames in the Rex sidebar before capturing.
- Keep window framing consistent with a subtle drop shadow or flush borderless crop (the site wraps screenshots in a crisp dark frame automatically).
- Optimize PNGs with `oxipng` / `pngquant` if files exceed ~1 MB for instant GitHub Pages loading.
