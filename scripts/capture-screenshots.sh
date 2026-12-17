#!/usr/bin/env bash
# Captures crisp, reproducible macOS screenshots of Loupe for Rex using --demo presets.
#
# Usage:
#   ./scripts/capture-screenshots.sh [--app <path>] [--out <dir>] [--wait <seconds>] [--only <presets>] [--include-all]
#
# Examples:
#   ./scripts/capture-screenshots.sh
#   ./scripts/capture-screenshots.sh --only hero,html
#   ./scripts/capture-screenshots.sh --app "/Applications/Loupe for Rex.app" --wait 4.0

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

APP_ARG=""
OUT_DIR="$REPO_ROOT/site/assets/screenshots"
WAIT_SECONDS="3.5"
INCLUDE_ALL=0
ONLY_LIST=()

usage() {
    cat <<'EOF'
Usage: ./scripts/capture-screenshots.sh [options]

Options:
  --app <path>       Path to Loupe .app bundle or binary (auto-discovered if omitted)
  --out <dir>        Output directory (default: site/assets/screenshots)
  --wait <seconds>   Seconds to wait for WKWebView & fonts to settle (default: 3.5)
  --only <presets>   Comma-separated or repeated preset filter (hero, html, settings, workspaces, markdown, remote, diff)
  --include-all      Also capture markdown, remote & diff shots on macOS
  -h, --help         Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --app)
            [[ $# -ge 2 ]] || { echo "Error: --app requires a value" >&2; exit 1; }
            APP_ARG="$2"
            shift 2
            ;;
        --app=*)
            APP_ARG="${1#--app=}"
            shift
            ;;
        --out)
            [[ $# -ge 2 ]] || { echo "Error: --out requires a value" >&2; exit 1; }
            OUT_DIR="$2"
            shift 2
            ;;
        --out=*)
            OUT_DIR="${1#--out=}"
            shift
            ;;
        --wait)
            [[ $# -ge 2 ]] || { echo "Error: --wait requires a value" >&2; exit 1; }
            WAIT_SECONDS="$2"
            shift 2
            ;;
        --wait=*)
            WAIT_SECONDS="${1#--wait=}"
            shift
            ;;
        --only)
            [[ $# -ge 2 ]] || { echo "Error: --only requires a value" >&2; exit 1; }
            IFS=',' read -r -a _parts <<< "$2"
            for _p in "${_parts[@]}"; do
                _trimmed="$(printf '%s' "$_p" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
                [[ -n "$_trimmed" ]] && ONLY_LIST+=("$_trimmed")
            done
            shift 2
            ;;
        --only=*)
            IFS=',' read -r -a _parts <<< "${1#--only=}"
            for _p in "${_parts[@]}"; do
                _trimmed="$(printf '%s' "$_p" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
                [[ -n "$_trimmed" ]] && ONLY_LIST+=("$_trimmed")
            done
            shift
            ;;
        --include-all)
            INCLUDE_ALL=1
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            echo "Error: Unknown option '$1'" >&2
            usage >&2
            exit 1
            ;;
    esac
done

if [[ "$(uname -s)" != "Darwin" ]]; then
    echo "Error: capture-screenshots.sh is intended for macOS (Darwin)." >&2
    exit 1
fi

for req_cmd in swift screencapture osascript sips; do
    if ! command -v "$req_cmd" >/dev/null 2>&1; then
        echo "Error: Required macOS tool '$req_cmd' was not found on PATH." >&2
        exit 1
    fi
done

resolve_app_binary() {
    local input="$1"
    if [[ -n "$input" ]]; then
        if [[ -d "$input" && "$input" == *.app ]]; then
            local candidate="$input/Contents/MacOS/loupe"
            if [[ -x "$candidate" ]]; then
                printf '%s\n' "$candidate"
                return 0
            fi
            local exec_name=""
            if [[ -f "$input/Contents/Info.plist" ]]; then
                exec_name="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$input/Contents/Info.plist" 2>/dev/null || true)"
            fi
            if [[ -n "$exec_name" && -x "$input/Contents/MacOS/$exec_name" ]]; then
                printf '%s\n' "$input/Contents/MacOS/$exec_name"
                return 0
            fi
            echo "Error: No executable found inside app bundle '$input'." >&2
            return 1
        elif [[ -x "$input" && ! -d "$input" ]]; then
            printf '%s\n' "$input"
            return 0
        else
            echo "Error: Specified --app path '$input' does not exist or is not executable." >&2
            return 1
        fi
    fi

    local candidates=(
        "$REPO_ROOT/bin/Loupe for Rex.app/Contents/MacOS/loupe"
        "$REPO_ROOT/bin/loupe.app/Contents/MacOS/loupe"
        "/Applications/Loupe for Rex.app/Contents/MacOS/loupe"
        "$REPO_ROOT/bin/loupe"
    )
    local c
    for c in "${candidates[@]}"; do
        if [[ -x "$c" && ! -d "$c" ]]; then
            printf '%s\n' "$c"
            return 0
        fi
    done

    cat >&2 <<EOF
Error: Could not find a built Loupe for Rex macOS binary.
Checked:
  - $REPO_ROOT/bin/Loupe for Rex.app/Contents/MacOS/loupe
  - $REPO_ROOT/bin/loupe.app/Contents/MacOS/loupe
  - /Applications/Loupe for Rex.app/Contents/MacOS/loupe
  - $REPO_ROOT/bin/loupe

Build it first with:
  wails3 task darwin:package   # or: (cd frontend && npm run build) && go build -tags purego -o bin/loupe .
Or pass an explicit path via --app <path>.
EOF
    return 1
}

APP_BIN="$(resolve_app_binary "$APP_ARG")"
mkdir -p "$OUT_DIR"
OUT_DIR="$(cd "$OUT_DIR" && pwd)"

# Shot catalog: preset|size|filename|is_default|crop(x,y,w,h)
ALL_SHOTS=(
    "hero|1360x820|hero-macos.png|1|"
    "html|1120x700|html-browser-macos.png|1|"
    "settings|1120x700|themes-settings-macos.png|1|"
    "workspaces|1120x700|workspaces-macos.png|1|0.0,0.0,0.72,0.72"
    "markdown|1120x700|markdown-split-macos.png|0|"
    "remote|1120x700|remote-rex-macos.png|0|0.0,0.28,0.66,0.66"
    "diff|1120x700|diff-viewer-macos.png|0|"
)

is_valid_preset() {
    local name="$1"
    local entry p
    for entry in "${ALL_SHOTS[@]}"; do
        p="${entry%%|*}"
        if [[ "$p" == "$name" ]]; then
            return 0
        fi
    done
    return 1
}

SELECTED_SHOTS=()
if [[ ${#ONLY_LIST[@]} -gt 0 ]]; then
    for req in "${ONLY_LIST[@]}"; do
        if ! is_valid_preset "$req"; then
            echo "Error: Unknown preset '$req'. Valid presets: hero, html, settings, workspaces, markdown, remote, diff" >&2
            exit 1
        fi
    done
    for entry in "${ALL_SHOTS[@]}"; do
        p="${entry%%|*}"
        for req in "${ONLY_LIST[@]}"; do
            if [[ "$p" == "$req" ]]; then
                SELECTED_SHOTS+=("$entry")
                break
            fi
        done
    done
elif [[ "$INCLUDE_ALL" -eq 1 ]]; then
    SELECTED_SHOTS=("${ALL_SHOTS[@]}")
else
    for entry in "${ALL_SHOTS[@]}"; do
        IFS='|' read -r _p _s _f is_def _crop <<< "$entry"
        if [[ "$is_def" == "1" ]]; then
            SELECTED_SHOTS+=("$entry")
        fi
    done
fi

CURRENT_PID=""

stop_demo_pid() {
    local pid="$1"
    if [[ -z "$pid" ]]; then
        return 0
    fi
    if kill -0 "$pid" 2>/dev/null; then
        kill "$pid" 2>/dev/null || true
        local tries=0
        while kill -0 "$pid" 2>/dev/null && [[ $tries -lt 30 ]]; do
            sleep 0.1
            tries=$((tries + 1))
        done
        if kill -0 "$pid" 2>/dev/null; then
            kill -9 "$pid" 2>/dev/null || true
        fi
    fi
    wait "$pid" 2>/dev/null || true
}

cleanup() {
    if [[ -n "$CURRENT_PID" ]]; then
        stop_demo_pid "$CURRENT_PID"
        CURRENT_PID=""
    fi
}
trap cleanup EXIT INT TERM

find_window_id_for_pid() {
    local target_pid="$1"
    swift - "$target_pid" <<'SWIFT'
import Foundation
import CoreGraphics

guard CommandLine.arguments.count > 1, let targetPID = Int32(CommandLine.arguments[1]) else {
    exit(1)
}

let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
guard let infoList = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else {
    exit(1)
}

var bestID: Int = 0
var bestArea: Double = 0

for info in infoList {
    guard let ownerPID = (info[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value,
          ownerPID == targetPID else {
        continue
    }
    let layer = (info[kCGWindowLayer as String] as? NSNumber)?.intValue ?? 0
    if layer != 0 {
        continue
    }
    guard let bounds = info[kCGWindowBounds as String] as? [String: Any],
          let w = (bounds["Width"] as? NSNumber)?.doubleValue,
          let h = (bounds["Height"] as? NSNumber)?.doubleValue,
          w >= 200, h >= 200 else {
        continue
    }
    let area = w * h
    if area > bestArea, let num = (info[kCGWindowNumber as String] as? NSNumber)?.intValue {
        bestArea = area
        bestID = num
    }
}

if bestID > 0 {
    print(bestID)
    exit(0)
}
exit(1)
SWIFT
}

# Crops a PNG in place to the pixel rect (x, y, w, h). Not sips: it treats `--cropOffset 0 0`
# as no offset and silently crops from the center instead of the top-left corner.
crop_png() {
    swift - "$@" <<'SWIFT'
import Foundation
import ImageIO

let args = CommandLine.arguments
guard args.count == 6,
      let x = Int(args[2]), let y = Int(args[3]), let w = Int(args[4]), let h = Int(args[5]) else {
    exit(1)
}
let url = URL(fileURLWithPath: args[1]) as CFURL
guard let source = CGImageSourceCreateWithURL(url, nil),
      let image = CGImageSourceCreateImageAtIndex(source, 0, nil),
      let cropped = image.cropping(to: CGRect(x: x, y: y, width: w, height: h)),
      let dest = CGImageDestinationCreateWithURL(url, "public.png" as CFString, 1, nil) else {
    exit(1)
}
// Keep the capture's metadata (e.g. its 144 DPI Retina density).
let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil)
CGImageDestinationAddImage(dest, cropped, properties)
exit(CGImageDestinationFinalize(dest) ? 0 : 1)
SWIFT
}

echo ""
echo "Loupe for Rex - macOS Screenshot Capture (${#SELECTED_SHOTS[@]} shot(s))"
echo "  Binary : $APP_BIN"
echo "  Output : $OUT_DIR"
echo "  Wait   : ${WAIT_SECONDS}s per shot"
echo ""

SUMMARY_ROWS=()

for entry in "${SELECTED_SHOTS[@]}"; do
    IFS='|' read -r preset size filename _is_def crop_spec <<< "$entry"
    out_file="$OUT_DIR/$filename"

    echo "[$preset] Launching --demo --size $size --demo-preset $preset..."
    "$APP_BIN" --demo --size "$size" --demo-preset "$preset" >/dev/null 2>&1 &
    CURRENT_PID=$!

    sleep 0.6

    win_id=""
    for _attempt in $(seq 1 40); do
        if ! kill -0 "$CURRENT_PID" 2>/dev/null; then
            echo "Error: Loupe exited unexpectedly while waiting for window (preset: $preset)." >&2
            exit 1
        fi
        win_id="$(find_window_id_for_pid "$CURRENT_PID" 2>/dev/null || true)"
        if [[ -n "$win_id" ]]; then
            break
        fi
        sleep 0.25
    done

    if [[ -z "$win_id" ]]; then
        echo "Error: Timed out waiting for macOS window ID for PID $CURRENT_PID (preset: $preset)." >&2
        exit 1
    fi

    # Bring the demo window to front cleanly by PID
    osascript -e "tell application \"System Events\" to set frontmost of (first process whose unix id is $CURRENT_PID) to true" >/dev/null 2>&1 || true

    sleep "$WAIT_SECONDS"

    if ! kill -0 "$CURRENT_PID" 2>/dev/null; then
        echo "Error: Loupe exited before screenshot capture completed (preset: $preset)." >&2
        exit 1
    fi

    # Re-assert focus right before capture: on the first (cold) launch the activation
    # above can land before the app is ready, leaving the window inactive (grey traffic lights).
    osascript -e "tell application \"System Events\" to set frontmost of (first process whose unix id is $CURRENT_PID) to true" >/dev/null 2>&1 || true
    sleep 0.4

    # Refresh window ID in case window recreated, falling back to previously found ID
    refreshed_id="$(find_window_id_for_pid "$CURRENT_PID" 2>/dev/null || true)"
    if [[ -n "$refreshed_id" ]]; then
        win_id="$refreshed_id"
    fi

    rm -f "$out_file"
    if ! screencapture -l "$win_id" -o -x "$out_file" || [[ ! -s "$out_file" ]]; then
        cat >&2 <<EOF
Error: screencapture failed for window ID $win_id (preset: $preset).
Make sure your terminal app has Screen Recording permission enabled in:
  System Settings -> Privacy & Security -> Screen & System Audio Recording
EOF
        exit 1
    fi

    stop_demo_pid "$CURRENT_PID"
    CURRENT_PID=""
    sleep 0.35

    px_w="$(sips -g pixelWidth "$out_file" 2>/dev/null | awk '/pixelWidth:/{print $2}')"
    px_h="$(sips -g pixelHeight "$out_file" 2>/dev/null | awk '/pixelHeight:/{print $2}')"

    if [[ -n "$crop_spec" && -n "$px_w" && -n "$px_h" ]]; then
        IFS=',' read -r cx cy cw ch <<< "$crop_spec"
        crop_x="$(awk -v w="$px_w" -v f="$cx" 'BEGIN { v = int(w * f + 0.5); if (v < 0) v = 0; print v }')"
        crop_y="$(awk -v h="$px_h" -v f="$cy" 'BEGIN { v = int(h * f + 0.5); if (v < 0) v = 0; print v }')"
        crop_w="$(awk -v w="$px_w" -v f="$cw" -v x="$crop_x" 'BEGIN { v = int(w * f + 0.5); if (x + v > w) v = w - x; print v }')"
        crop_h="$(awk -v h="$px_h" -v f="$ch" -v y="$crop_y" 'BEGIN { v = int(h * f + 0.5); if (y + v > h) v = h - y; print v }')"
        if [[ "$crop_w" -gt 0 && "$crop_h" -gt 0 ]]; then
            if ! crop_png "$out_file" "$crop_x" "$crop_y" "$crop_w" "$crop_h"; then
                echo "Error: Failed to crop $filename to ${crop_w}x${crop_h}+${crop_x}+${crop_y}." >&2
                exit 1
            fi
            px_w="$(sips -g pixelWidth "$out_file" 2>/dev/null | awk '/pixelWidth:/{print $2}')"
            px_h="$(sips -g pixelHeight "$out_file" 2>/dev/null | awk '/pixelHeight:/{print $2}')"
        fi
    fi

    bytes="$(stat -f%z "$out_file" 2>/dev/null || wc -c < "$out_file" | tr -d '[:space:]')"
    size_kb="$(awk -v b="$bytes" 'BEGIN { printf "%.1f KB", b / 1024.0 }')"
    dims="${px_w:-?}x${px_h:-?}"

    echo "  Saved $filename ($dims, $size_kb)"
    SUMMARY_ROWS+=("$preset|$dims|$size_kb|$out_file")
done

echo ""
echo "Capture Summary:"
printf "%-10s  %-12s  %-10s  %s\n" "Preset" "Dimensions" "Size" "Path"
printf "%-10s  %-12s  %-10s  %s\n" "----------" "------------" "----------" "----------------------------------------"
for row in "${SUMMARY_ROWS[@]}"; do
    IFS='|' read -r r_preset r_dims r_size r_path <<< "$row"
    printf "%-10s  %-12s  %-10s  %s\n" "$r_preset" "$r_dims" "$r_size" "$r_path"
done
