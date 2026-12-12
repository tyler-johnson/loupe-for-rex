---
name: loupe
description: Open or link local and remote files in Loupe for Rex via clickable `loupe://` URLs and the OS URL handler. Use when creating or referencing visual artifacts (HTML, Markdown, PDF, images, video, audio) or pointing the user to source files and lines inside Rex.
---

# Loupe for Rex

Use Loupe for Rex when creating or referencing visual artifacts (HTML reports/demos, Markdown docs/plans, PDFs, images, videos, audio) or directing the user to specific source files and line numbers.

## Open a File Directly

When the user asks to preview/open a file—or you just generated a primary visual artifact—open it directly via the OS `loupe://` URL handler:

- **macOS:**
  ```bash
  open "loupe://open?block=$REX_BLOCK&path=<rel-path>"
  ```
- **Windows (Git Bash / Bash tool):**
  ```bash
  powershell -NoProfile -Command "Start-Process 'loupe://open?block=$REX_BLOCK&path=<rel-path>'"
  ```
- **Windows (PowerShell):**
  ```powershell
  Start-Process "loupe://open?block=$env:REX_BLOCK&path=<rel-path>"
  ```
- **Linux:**
  ```bash
  xdg-open "loupe://open?block=$REX_BLOCK&path=<rel-path>"
  ```
- **Direct CLI (if `loupe` is on `PATH`):**
  ```bash
  loupe path/to/file.md:42
  ```

> **Do not use `rex open` for `loupe://` URLs** — Rex only allows `http`, `https`, `mailto`, and `rex://` in `rex open`.

Optional query parameters:
- `&line=<1-based-line>` — jump to a line in the source editor
- `&mode=preview|split|source` — choose initial view mode
- `&host=<rex-host>` — explicit remote host (auto-inferred from `$REX_BLOCK` when omitted)

## Print Clickable `loupe://` Links

When listing multiple files, referencing code inline, or running inside a remote Rex host, print clickable `loupe://` URLs (Rex detects them and Loupe opens them on click):

```text
loupe://open?block=$REX_BLOCK&path=src/app.ts&line=42
```

## Local Fallback & Formatting

- Outside Rex (`$REX_BLOCK` unset), fall back to the local CLI: `loupe path/to/file.md` or `loupe src/app.ts:42`.
- Use forward slashes (`/`) for relative paths and URL-encode spaces as `%20`.
- Prefer clickable `loupe://` links for lists of files; launch the OS `loupe://` URL handler when opening a primary generated artifact or when the user asks to preview/open a file.
