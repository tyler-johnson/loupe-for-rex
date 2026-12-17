<#
.SYNOPSIS
    Captures crisp, reproducible Windows screenshots of Loupe for Rex using --demo presets.

.DESCRIPTION
    Launches bin\loupe.exe in isolated --demo mode for each configured preset, waits for
    WebView2, fonts, and preset layouts (including the deterministic Send to Rex context menu)
    to settle, captures the exact visible window frame via DWM extended bounds (no invisible
    Windows 11 shadow borders), and saves PNGs into site\assets\screenshots\.

.PARAMETER ExePath
    Path to loupe.exe. Defaults to <repo>\bin\loupe.exe.

.PARAMETER OutDir
    Output directory for captured PNG files. Defaults to <repo>\site\assets\screenshots.

.PARAMETER WaitSeconds
    Seconds to wait after the window is visible and focused before capturing. Defaults to 3.2.

.PARAMETER Only
    Optional list of presets to capture (e.g. -Only hero,markdown or -Only diff).
    Valid preset names: hero, markdown, remote, diff, html, settings, workspaces.

.PARAMETER IncludeAll
    Also capture html (html-browser-windows.png), settings (themes-settings-windows.png),
    and workspaces (workspaces-windows.png) in addition to the 4 default Windows shots
    (hero, markdown, remote, diff).

.EXAMPLE
    .\scripts\capture-screenshots.ps1

.EXAMPLE
    .\scripts\capture-screenshots.ps1 -Only hero,remote -WaitSeconds 4.0

.EXAMPLE
    .\scripts\capture-screenshots.ps1 -IncludeAll
#>
[CmdletBinding()]
param(
    [string]$ExePath = "",
    [string]$OutDir = "",
    [double]$WaitSeconds = 3.2,
    [string[]]$Only = @(),
    [switch]$IncludeAll
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot

if ([string]::IsNullOrWhiteSpace($ExePath)) {
    $ExePath = Join-Path (Join-Path $RepoRoot "bin") "loupe.exe"
}
if ([string]::IsNullOrWhiteSpace($OutDir)) {
    $OutDir = Join-Path (Join-Path (Join-Path $RepoRoot "site") "assets") "screenshots"
}
if ($WaitSeconds -lt 0.5) {
    $WaitSeconds = 0.5
}

if (-not (Test-Path -LiteralPath $ExePath -PathType Leaf)) {
    Write-Error ("Loupe binary not found at '{0}'. Build it first (e.g. 'cd frontend; npm.cmd run build; cd ..; wails3 build' or 'task build')." -f $ExePath)
    exit 1
}
$ExePath = (Resolve-Path -LiteralPath $ExePath).Path

if (-not (Test-Path -LiteralPath $OutDir -PathType Container)) {
    New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
}
$OutDir = (Resolve-Path -LiteralPath $OutDir).Path

$AllShots = @(
    [PSCustomObject]@{ Preset = "hero";       Size = "1360x820"; Filename = "hero-windows.png";            Default = $true;  Crop = $null },
    [PSCustomObject]@{ Preset = "markdown";   Size = "1120x700"; Filename = "markdown-split-windows.png";  Default = $true;  Crop = $null },
    [PSCustomObject]@{ Preset = "remote";     Size = "1120x700"; Filename = "remote-rex-windows.png";      Default = $true;  Crop = @{ X = 0.0; Y = 0.28; W = 0.66; H = 0.66 } },
    [PSCustomObject]@{ Preset = "diff";       Size = "1120x700"; Filename = "diff-viewer-windows.png";     Default = $true;  Crop = $null },
    [PSCustomObject]@{ Preset = "html";       Size = "1120x700"; Filename = "html-browser-windows.png";    Default = $false; Crop = $null },
    [PSCustomObject]@{ Preset = "settings";   Size = "1120x700"; Filename = "themes-settings-windows.png"; Default = $false; Crop = $null },
    [PSCustomObject]@{ Preset = "workspaces"; Size = "1120x700"; Filename = "workspaces-windows.png";      Default = $false; Crop = @{ X = 0.0; Y = 0.0; W = 0.72; H = 0.72 } }
)

$SelectedShots = @()
if ($Only.Count -gt 0) {
    $Requested = @()
    foreach ($item in $Only) {
        if ([string]::IsNullOrWhiteSpace($item)) { continue }
        foreach ($part in ($item -split ",")) {
            $trimmed = $part.Trim().ToLowerInvariant()
            if ($trimmed.Length -gt 0) {
                $Requested += $trimmed
            }
        }
    }

    $ValidNames = $AllShots | ForEach-Object { $_.Preset }
    foreach ($name in $Requested) {
        if ($ValidNames -notcontains $name) {
            Write-Error ("Unknown preset '{0}'. Valid presets: {1}" -f $name, ($ValidNames -join ", "))
            exit 1
        }
    }

    foreach ($shot in $AllShots) {
        if ($Requested -contains $shot.Preset) {
            $SelectedShots += $shot
        }
    }
} elseif ($IncludeAll) {
    $SelectedShots = $AllShots
} else {
    $SelectedShots = @($AllShots | Where-Object { $_.Default })
}

if ($SelectedShots.Count -eq 0) {
    Write-Error "No screenshots selected to capture."
    exit 1
}

Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms

if ([System.Windows.Forms.Screen]::PrimaryScreen.DeviceName -eq "WinDisc") {
    Write-Error "This shell is running in a non-interactive Windows session (WinDisc, e.g. inside a Rex background shell), which cannot capture interactive desktop windows. Please run this script from a regular Windows Terminal or PowerShell window launched from the Start Menu."
    exit 1
}

if (-not ("LoupeScreenCapture.NativeCapture" -as [type])) {
    $csharpCode = @"
using System;
using System.Runtime.InteropServices;

namespace LoupeScreenCapture
{
    public static class NativeCapture
    {
        private const int SW_RESTORE = 9;
        private const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;
        private static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
        private static readonly IntPtr HWND_NOTOPMOST = new IntPtr(-2);
        private const uint SWP_NOSIZE = 0x0001;
        private const uint SWP_NOMOVE = 0x0002;
        private const uint SWP_SHOWWINDOW = 0x0040;

        [StructLayout(LayoutKind.Sequential)]
        public struct RECT
        {
            public int Left;
            public int Top;
            public int Right;
            public int Bottom;
        }

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool SetProcessDPIAware();

        [DllImport("user32.dll")]
        private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll")]
        private static extern bool SetForegroundWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern bool BringWindowToTop(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool SetWindowPos(
            IntPtr hWnd,
            IntPtr hWndInsertAfter,
            int X,
            int Y,
            int cx,
            int cy,
            uint uFlags
        );

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

        [DllImport("dwmapi.dll")]
        private static extern int DwmGetWindowAttribute(
            IntPtr hwnd,
            int dwAttribute,
            out RECT pvAttribute,
            int cbAttribute
        );

        public static void EnableDpiAwareness()
        {
            try
            {
                // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = (IntPtr)(-4)
                if (SetProcessDpiAwarenessContext(new IntPtr(-4)))
                {
                    return;
                }
            }
            catch
            {
                // Fall back on older Windows versions
            }

            try
            {
                SetProcessDPIAware();
            }
            catch
            {
                // Ignore if already set by host process
            }
        }

        public static bool TryGetVisibleRect(IntPtr hwnd, out RECT rect)
        {
            rect = new RECT();
            if (hwnd == IntPtr.Zero)
            {
                return false;
            }

            try
            {
                int hr = DwmGetWindowAttribute(
                    hwnd,
                    DWMWA_EXTENDED_FRAME_BOUNDS,
                    out rect,
                    Marshal.SizeOf(typeof(RECT))
                );
                if (hr == 0 && (rect.Right - rect.Left) > 0 && (rect.Bottom - rect.Top) > 0)
                {
                    return true;
                }
            }
            catch
            {
                // Fall through to GetWindowRect
            }

            if (GetWindowRect(hwnd, out rect) && (rect.Right - rect.Left) > 0 && (rect.Bottom - rect.Top) > 0)
            {
                return true;
            }

            return false;
        }

        public static bool IsWindowReady(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero || !IsWindowVisible(hwnd))
            {
                return false;
            }
            RECT rect;
            if (!TryGetVisibleRect(hwnd, out rect))
            {
                return false;
            }
            return (rect.Right - rect.Left) >= 200 && (rect.Bottom - rect.Top) >= 200;
        }

        public static void FocusWindow(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero)
            {
                return;
            }
            ShowWindow(hwnd, SW_RESTORE);
            SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);
            SetWindowPos(hwnd, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);
            BringWindowToTop(hwnd);
            SetForegroundWindow(hwnd);
        }

        public static int[] GetVisibleBounds(IntPtr hwnd)
        {
            RECT rect;
            if (!TryGetVisibleRect(hwnd, out rect))
            {
                throw new InvalidOperationException("Failed to read visible window bounds.");
            }

            int width = rect.Right - rect.Left;
            int height = rect.Bottom - rect.Top;
            if (width <= 0 || height <= 0)
            {
                throw new InvalidOperationException(
                    string.Format("Invalid window dimensions: {0}x{1}", width, height)
                );
            }

            return new int[] { rect.Left, rect.Top, width, height };
        }
    }
}
"@
    Add-Type -TypeDefinition $csharpCode
}

function Save-WindowCapturePng {
    param(
        [IntPtr]$Hwnd,
        [string]$OutputPath,
        [hashtable]$Crop = $null
    )

    $bounds = [LoupeScreenCapture.NativeCapture]::GetVisibleBounds($Hwnd)
    $left = [int]$bounds[0]
    $top = [int]$bounds[1]
    $width = [int]$bounds[2]
    $height = [int]$bounds[3]

    if ($null -ne $Crop) {
        $cropX = [int][Math]::Round($width * [double]$Crop.X)
        $cropY = [int][Math]::Round($height * [double]$Crop.Y)
        $cropW = [int][Math]::Round($width * [double]$Crop.W)
        $cropH = [int][Math]::Round($height * [double]$Crop.H)
        if ($cropX -lt 0) { $cropX = 0 }
        if ($cropY -lt 0) { $cropY = 0 }
        if ($cropX + $cropW -gt $width) { $cropW = $width - $cropX }
        if ($cropY + $cropH -gt $height) { $cropH = $height - $cropY }
        if ($cropW -gt 0 -and $cropH -gt 0) {
            $left += $cropX
            $top += $cropY
            $width = $cropW
            $height = $cropH
        }
    }

    $bmp = New-Object System.Drawing.Bitmap($width, $height, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    try {
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        try {
            $g.CopyFromScreen(
                $left,
                $top,
                0,
                0,
                (New-Object System.Drawing.Size($width, $height)),
                [System.Drawing.CopyPixelOperation]::SourceCopy
            )
        } finally {
            $g.Dispose()
        }
        $bmp.Save($OutputPath, [System.Drawing.Imaging.ImageFormat]::Png)
    } finally {
        $bmp.Dispose()
    }

    return @($width, $height)
}

[LoupeScreenCapture.NativeCapture]::EnableDpiAwareness()

function Stop-DemoProcess {
    param([System.Diagnostics.Process]$Process)

    if ($null -eq $Process) {
        return
    }
    try {
        $Process.Refresh()
        if (-not $Process.HasExited) {
            $null = $Process.CloseMainWindow()
            if (-not $Process.WaitForExit(4000)) {
                Stop-Process -Id $Process.Id -Force -ErrorAction SilentlyContinue
                $null = $Process.WaitForExit(2000)
            }
        }
    } catch {
        try {
            Stop-Process -Id $Process.Id -Force -ErrorAction SilentlyContinue
        } catch {
        }
    }
}

Write-Host ""
Write-Host ("Loupe for Rex - Windows Screenshot Capture ({0} shot(s))" -f $SelectedShots.Count) -ForegroundColor Cyan
Write-Host ("  Binary : {0}" -f $ExePath)
Write-Host ("  Output : {0}" -f $OutDir)
Write-Host ("  Wait   : {0:0.0}s per shot" -f $WaitSeconds)
Write-Host ""

$Results = @()
$WaitMs = [int]([Math]::Round($WaitSeconds * 1000))

foreach ($shot in $SelectedShots) {
    $outPath = Join-Path $OutDir $shot.Filename
    Write-Host ("[{0}] Launching --demo --size {1} --demo-preset {0}..." -f $shot.Preset, $shot.Size) -ForegroundColor Yellow

    $proc = $null
    try {
        $proc = Start-Process -FilePath $ExePath -ArgumentList @(
            "--demo",
            "--size", $shot.Size,
            "--demo-preset", $shot.Preset
        ) -PassThru

        $deadline = [DateTime]::UtcNow.AddSeconds(15)
        $hwnd = [IntPtr]::Zero

        while ([DateTime]::UtcNow -lt $deadline) {
            if ($proc.HasExited) {
                throw ("Loupe exited unexpectedly (exit code {0}) while waiting for window." -f $proc.ExitCode)
            }
            $proc.Refresh()
            $candidate = $proc.MainWindowHandle
            if ($candidate -ne [IntPtr]::Zero -and [LoupeScreenCapture.NativeCapture]::IsWindowReady($candidate)) {
                $hwnd = $candidate
                break
            }
            Start-Sleep -Milliseconds 100
        }

        if ($hwnd -eq [IntPtr]::Zero) {
            throw ("Timed out after 15s waiting for Loupe window (preset: {0})." -f $shot.Preset)
        }

        [LoupeScreenCapture.NativeCapture]::FocusWindow($hwnd)
        Start-Sleep -Milliseconds $WaitMs

        if ($proc.HasExited) {
            throw ("Loupe exited before capture completed (preset: {0})." -f $shot.Preset)
        }

        $dims = Save-WindowCapturePng -Hwnd $hwnd -OutputPath $outPath -Crop $shot.Crop
        $fileInfo = Get-Item -LiteralPath $outPath
        $sizeKB = [Math]::Round($fileInfo.Length / 1024.0, 1)

        $Results += [PSCustomObject]@{
            Preset     = $shot.Preset
            Dimensions = ("{0}x{1}" -f $dims[0], $dims[1])
            SizeKB     = ("{0:0.0} KB" -f $sizeKB)
            Path       = $outPath
        }

        Write-Host ("  Saved {0} ({1}x{2}, {3:0.0} KB)" -f $shot.Filename, $dims[0], $dims[1], $sizeKB) -ForegroundColor Green
    } finally {
        Stop-DemoProcess -Process $proc
        Start-Sleep -Milliseconds 350
    }
}

Write-Host ""
Write-Host "Capture Summary:" -ForegroundColor Cyan
$Results | Format-Table -Property Preset, Dimensions, SizeKB, Path -AutoSize
