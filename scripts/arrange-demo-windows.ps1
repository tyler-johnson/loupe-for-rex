<#
.SYNOPSIS
    Snaps Rex (left) and Loupe for Rex (right) side-by-side into an exact 16:9
    recording region centered on the primary monitor.

.EXAMPLE
    .\scripts\arrange-demo-windows.ps1
    Snaps Rex + Loupe into an exact 1920x1080 region centered on screen.

.EXAMPLE
    .\scripts\arrange-demo-windows.ps1 -Preset 900p -Gap 8
    Snaps Rex + Loupe into an exact 1600x900 region with an 8px gap.
#>
[CmdletBinding()]
param(
    [ValidateSet("1080p", "900p", "720p")]
    [string]$Preset = "1080p",

    [int]$Width = 0,
    [int]$Height = 0,

    [ValidateRange(0.25, 0.75)]
    [double]$LeftRatio = 0.45,

    [ValidateRange(0, 64)]
    [int]$Gap = 0
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.Windows.Forms

if (-not ("LoupeWinArrange.Native" -as [type])) {
    Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

namespace LoupeWinArrange {
    public static class Native {
        [DllImport("user32.dll")]
        public static extern bool SetProcessDpiAwarenessContext(IntPtr value);

        [DllImport("user32.dll")]
        public static extern bool SetProcessDPIAware();

        [DllImport("user32.dll")]
        public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll")]
        public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

        [DllImport("user32.dll")]
        public static extern bool SetForegroundWindow(IntPtr hWnd);

        public static void EnableDpiAwareness() {
            try {
                // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4
                if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) {
                    SetProcessDPIAware();
                }
            } catch {
                try { SetProcessDPIAware(); } catch { }
            }
        }
    }
}
"@
}

[LoupeWinArrange.Native]::EnableDpiAwareness()

if ([System.Windows.Forms.Screen]::PrimaryScreen.DeviceName -eq "WinDisc") {
    Write-Error "This shell is running in a non-interactive Windows session (WinDisc, e.g. inside a Rex background shell), which cannot access desktop windows or monitor bounds. Please run this script from a regular Windows Terminal or PowerShell window launched from the Start Menu."
    exit 1
}

if ($Width -le 0 -or $Height -le 0) {
    switch ($Preset) {
        "1080p" { $Width = 1920; $Height = 1080 }
        "900p"  { $Width = 1600; $Height = 900 }
        "720p"  { $Width = 1280; $Height = 720 }
    }
}

$work = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$totalW = [Math]::Min($Width, $work.Width)
$totalH = [Math]::Min($Height, $work.Height)
$originX = $work.X + [int][Math]::Floor(($work.Width - $totalW) / 2.0)
$originY = $work.Y + [int][Math]::Floor(($work.Height - $totalH) / 2.0)

$leftW = [int][Math]::Round(($totalW - $Gap) * $LeftRatio)
$rightW = $totalW - $Gap - $leftW
$rightX = $originX + $leftW + $Gap

$rexProc = Get-Process |
    Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero -and ($_.ProcessName -match '^rex' -or $_.MainWindowTitle -match '(^|\s)Rex(\s|$)') } |
    Select-Object -First 1

$loupeProc = Get-Process |
    Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero -and ($_.ProcessName -match '^loupe' -or $_.MainWindowTitle -like '*Loupe for Rex*') } |
    Select-Object -First 1

$SW_RESTORE = 9
$SWP_SHOWWINDOW = 0x0040

if ($rexProc) {
    [LoupeWinArrange.Native]::ShowWindow($rexProc.MainWindowHandle, $SW_RESTORE) | Out-Null
    [LoupeWinArrange.Native]::SetWindowPos($rexProc.MainWindowHandle, [IntPtr]::Zero, $originX, $originY, $leftW, $totalH, $SWP_SHOWWINDOW) | Out-Null
    Write-Host ("Snapped Rex   ({0}): {1}x{2} at ({3}, {4})" -f $rexProc.ProcessName, $leftW, $totalH, $originX, $originY) -ForegroundColor Green
} else {
    Write-Warning "No running Rex window found."
}

if ($loupeProc) {
    [LoupeWinArrange.Native]::ShowWindow($loupeProc.MainWindowHandle, $SW_RESTORE) | Out-Null
    [LoupeWinArrange.Native]::SetWindowPos($loupeProc.MainWindowHandle, [IntPtr]::Zero, $rightX, $originY, $rightW, $totalH, $SWP_SHOWWINDOW) | Out-Null
    [LoupeWinArrange.Native]::SetForegroundWindow($loupeProc.MainWindowHandle) | Out-Null
    Write-Host ("Snapped Loupe ({0}): {1}x{2} at ({3}, {4})" -f $loupeProc.ProcessName, $rightW, $totalH, $rightX, $originY) -ForegroundColor Green
} else {
    Write-Warning "No running Loupe for Rex window found."
}

Write-Host ("Capture region: {0}x{1} at ({2}, {3}) — press Win+Shift+R to record." -f $totalW, $totalH, $originX, $originY) -ForegroundColor Cyan
