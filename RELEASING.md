# Releasing Loupe for Rex

Releases of **Loupe for Rex** are built and published automatically by GitHub Actions ([.github/workflows/release.yml](.github/workflows/release.yml)) across Windows, macOS, and Linux.

## Cutting a Release

1. Make sure `main` is green in [CI](.github/workflows/ci.yml) and your working tree is clean.
2. Create and push an annotated or lightweight semver tag (`vMAJOR.MINOR.PATCH` or prerelease like `v0.1.0-rc.1`):

   ```bash
   git tag v0.1.0
   git push origin v0.1.0
   ```

3. Pushing a `v*.*.*` tag automatically triggers the **Release** workflow, which:
   - Injects the tag version (without the leading `v`) into Windows PE/NSIS metadata, macOS `Info.plist`, and Linux `.deb` metadata.
   - Builds all platform binaries and installers using Wails `v3.1.0`.
   - Generates `SHA256SUMS.txt` covering every downloadable file.
   - Publishes a GitHub Release named `Loupe for Rex v<version>` with auto-generated release notes and all attached files.
   - Automatically marks tags containing `-` (such as `v0.1.0-beta.1` or `v0.1.0-rc.1`) as GitHub **Pre-releases**.

## Downloadable Artifacts Matrix

Every release produces the following files (where `<version>` is the semver version without the leading `v`, e.g. `0.1.0`):

| Platform | Architecture | Artifact | Format / Contents |
| --- | --- | --- | --- |
| **Windows** | `amd64` (x64) | `Loupe-for-Rex-<version>-windows-amd64-setup.exe` | NSIS installer (Start Menu & Desktop shortcuts, WebView2 check, `loupe://` URL handler, uninstaller) |
| **Windows** | `amd64` (x64) | `Loupe-for-Rex-<version>-windows-amd64-portable.zip` | Portable ZIP (`loupe.exe`, `LICENSE`, `README.md`) |
| **Windows** | `arm64` | `Loupe-for-Rex-<version>-windows-arm64-portable.zip` | Portable ARM64 ZIP (`loupe.exe`, `LICENSE`, `README.md`) |
| **macOS** | Universal (`arm64` + `amd64`) | `Loupe-for-Rex-<version>-macos-universal.dmg` | Disk image containing `Loupe for Rex.app` and an `Applications` symlink |
| **macOS** | Universal (`arm64` + `amd64`) | `Loupe-for-Rex-<version>-macos-universal.zip` | Zipped `Loupe for Rex.app` bundle (via `ditto`) |
| **Linux** | `amd64` (x64) | `Loupe-for-Rex-<version>-linux-amd64.deb` | Debian/Ubuntu 24.04+ package (GTK4 + WebKitGTK 6.0, `.desktop` + `loupe://` MIME handler) |
| **Linux** | `amd64` (x64) | `Loupe-for-Rex-<version>-linux-amd64.AppImage` | Portable headless-built AppImage |
| **Linux** | `amd64` (x64) | `Loupe-for-Rex-<version>-linux-amd64.tar.gz` | Portable tarball (`loupe`, `loupe.png`, `loupe.desktop`, `LICENSE`, `README.md`) |
| **All** | All | `SHA256SUMS.txt` | SHA-256 checksums for every artifact above |

## Dry-Run Builds & Manual Releases (`workflow_dispatch`)

You can run the full cross-platform build pipeline on any branch without creating a tag or publishing a GitHub Release:

1. Open **Actions → Release → Run workflow** in GitHub (or use `gh workflow run release.yml`).
2. Leave the **`tag`** input **empty** for a **dry-run build**:
   - All Windows, macOS, and Linux packages plus `SHA256SUMS.txt` are built using version `0.0.0-dev.<short-sha>`.
   - No GitHub Release is created; download the combined bundle from the workflow run's **`Loupe-for-Rex-<version>-all-platforms`** artifact to test locally.
3. To manually publish a release from the UI instead of pushing a tag, fill in **`tag`** (e.g. `v0.1.0`) and optionally check **`prerelease`**.

## Optional macOS Code Signing & Notarization

By default, macOS builds are **ad-hoc signed** (`codesign --force --deep --sign -`), which lets Apple Silicon and Intel Macs launch the app after approving Gatekeeper (Right-click **Loupe for Rex.app → Open**, or `xattr -dr com.apple.quarantine "/Applications/Loupe for Rex.app"`).

To enable automatic Apple Developer ID signing and notarization, add the following **Repository Secrets** in **Settings → Secrets and variables → Actions**:

| Secret | Required For | Description |
| --- | --- | --- |
| `APPLE_CERTIFICATE_P12` | Code signing | Base64-encoded `.p12` export of your **Developer ID Application** certificate (`base64 -i cert.p12 \| pbcopy`) |
| `APPLE_CERTIFICATE_PASSWORD` | Code signing | Password protecting the `.p12` file |
| `APPLE_ID` | Notarization | Apple ID email address associated with your Apple Developer account |
| `APPLE_APP_PASSWORD` | Notarization | App-specific password generated at [appleid.apple.com](https://appleid.apple.com) |
| `APPLE_TEAM_ID` | Notarization | 10-character Apple Developer Team ID |

- Setting `APPLE_CERTIFICATE_P12` + `APPLE_CERTIFICATE_PASSWORD` switches macOS builds from ad-hoc signing to Developer ID signing with Hardened Runtime (`--options runtime --timestamp`).
- Additionally setting `APPLE_ID` + `APPLE_APP_PASSWORD` + `APPLE_TEAM_ID` submits both `Loupe for Rex.app` and the `.dmg` to `xcrun notarytool` and staples the notarization tickets automatically.
