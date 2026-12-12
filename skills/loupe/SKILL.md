---
name: loupe
description: Open or link local and remote files in Loupe for Rex via `rex open` and clickable `loupe://` URLs. Use when creating or referencing visual artifacts (HTML, Markdown, PDF, images, video, audio) or pointing the user to source files and lines inside Rex.
---

# Loupe for Rex

Use Loupe for Rex when creating or referencing visual artifacts (HTML reports/demos, Markdown docs/plans, PDFs, images, videos, audio) or directing the user to specific source files and line numbers.

## Open a File Directly (Local or Remote Rex)

When the user asks to preview/open a file—or you just generated a primary visual artifact—open it directly via `rex open` (works from both local and remote Rex sessions with zero remote software required):

```bash
rex open "loupe://open?block=$REX_BLOCK&path=<rel-or-abs-path>"
```

Optional query parameters:
- `&line=<1-based-line>` — jump to a line in the source editor
- `&mode=preview|split|source` — choose initial view mode
- `&host=<rex-host>` — explicit remote host (auto-inferred from `$REX_BLOCK` when omitted)

## Print Clickable `loupe://` Links

When listing multiple files or referencing code inline, print clickable `loupe://` URLs (Rex detects them and Loupe opens them on click):

```text
loupe://open?block=$REX_BLOCK&path=src/app.ts&line=42
```

## Local Fallback & Formatting

- Outside Rex (`$REX_BLOCK` unset), fall back to the local CLI: `loupe path/to/file.md` or `loupe src/app.ts:42`.
- Use forward slashes (`/`) for relative paths and URL-encode spaces as `%20`.
- Prefer clickable `loupe://` links for lists of files; call `rex open` when opening a primary generated artifact or when the user asks to preview/open a file.
