# Contributing to Loupe for Rex

Thanks for taking the time to contribute to **Loupe for Rex**!

## Development Prerequisites

- **Go** `1.26+`
- **Node.js** `20+` and `npm`
- **Wails v3 CLI**:
  ```bash
  go install github.com/wailsapp/wails/v3/cmd/wails3@latest
  ```
- **Rex** (optional—Loupe degrades gracefully when Rex is not installed or running, and supports manually pinned folders)
- **Windows:** WebView2 Runtime (preinstalled on Windows 11)
- **macOS:** Xcode Command Line Tools (`xcode-select --install`)

## Getting Started

1. Fork and clone the repository:
   ```bash
   git clone https://github.com/tyler-johnson/loupe-for-rex.git
   cd loupe-for-rex
   ```
2. Install frontend dependencies:
   ```bash
   cd frontend && npm install && cd ..
   ```
3. Run in development mode with live reload:
   ```bash
   wails3 dev
   ```

## Project Layout

- **Go Backend (root directory):**
  - `main.go` — Wails v3 application entry point, window config, single-instance & URL scheme hooks
  - `rex.go`, `remote.go` — Local & remote Rex session discovery, event streaming, file transfers
  - `files.go`, `middleware.go`, `watcher.go` — Workspace file APIs, `/__local__/` & `/__remote__/` asset middleware, `fsnotify` watcher
  - `settings.go`, `deeplink.go` — Persisted settings and `loupe://` deep-link / CLI target resolution
  - `platform_windows.go`, `platform_darwin.go`, `platform_linux.go` — OS-specific integrations isolated via Go build tags
- **Frontend (`frontend/src/`):**
  - React + TypeScript + Vite + Tailwind CSS + CodeMirror 6
  - `frontend/bindings/` — Auto-generated Wails v3 TypeScript bindings (`wails3 generate bindings -ts -i -clean=true`)

## Cross-Platform Guidelines

Loupe targets **Windows (WebView2)** and **macOS (WKWebView)** equally:

- Always use Go's `path/filepath` for local paths (and helpers in `remote.go` for remote paths).
- Isolate OS-specific syscalls, menus, and subprocess attributes in `platform_windows.go`, `platform_darwin.go`, and `platform_linux.go`.
- When modifying exported Go service methods or structs, regenerate bindings:
  ```bash
  wails3 generate bindings -ts -i -clean=true
  ```
- Keep UI styling theme-driven via CSS custom properties in `frontend/src/index.css` so all built-in dark and light themes stay consistent.

## Running Checks Before Opening a PR

```bash
# Go unit tests
go test -v ./...

# Static analysis
go vet ./...

# Cross-platform macOS compile check (can be run from Windows or Linux)
GOOS=darwin GOARCH=arm64 CGO_ENABLED=0 go build -tags purego .

# Frontend type-check & production bundle
cd frontend && npm run build && cd ..

# Full native desktop build
wails3 build
```

## Pull Requests

- Keep PRs focused and scoped to a single bug fix or feature.
- Add or update unit tests in `loupe_test.go` for backend logic changes.
- Include screenshots or short recordings for UI changes.
- By contributing, you agree that your contributions will be licensed under the [MIT License](LICENSE).
