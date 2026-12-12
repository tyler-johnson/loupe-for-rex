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

.EXAMPLE
    .\scripts\arrange-demo-windows.ps1 -Preset 800p -RexHwnd 123456 -LoupePid 4321
    Snaps a specific Rex window HWND and a specific Loupe process PID.
#>
[CmdletBinding()]
param(
    [ValidateSet("800p", "900p", "1080p", "720p")]
    [string]$Preset = "1080p",

    [int]$Width = 0,
    [int]$Height = 0,

    [ValidateRange(0.25, 0.75)]
    [double]$LeftRatio = 0.50,

    [ValidateRange(0, 64)]
    [int]$Gap = 0,

    [long]$RexHwnd = 0,
    [int]$LoupePid = 0
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.Windows.Forms

if (-not ("LoupeWinArrange.Native2" -as [type])) {
    Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

namespace LoupeWinArrange {
    public static class Native2 {
        [DllImport("user32.dll")]
        public static extern bool SetProcessDpiAwarenessContext(IntPtr value);

        [DllImport("user32.dll")]
        public static extern bool SetProcessDPIAware();

        [DllImport("user32.dll")]
        public static extern bool IsWindow(IntPtr hWnd);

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

[LoupeWinArrange.Native2]::EnableDpiAwareness()

if ([System.Windows.Forms.Screen]::PrimaryScreen.DeviceName -eq "WinDisc") {
    Write-Error "This shell is running in a non-interactive Windows session (WinDisc, e.g. inside a Rex background shell), which cannot access desktop windows or monitor bounds. Please run this script from a regular Windows Terminal or PowerShell window launched from the Start Menu."
    exit 1
}

if ($Width -le 0 -or $Height -le 0) {
    switch ($Preset) {
        "800p"  { $Width = 1600; $Height = 800 }
        "900p"  { $Width = 1600; $Height = 900 }
        "1080p" { $Width = 1920; $Height = 1080 }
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

$rexTargetHwnd = [IntPtr]::Zero
$rexLabel = ""

if ($RexHwnd -ne 0) {
    $candidateHwnd = New-Object System.IntPtr -ArgumentList ([int64]$RexHwnd)
    if ([LoupeWinArrange.Native2]::IsWindow($candidateHwnd)) {
        $rexTargetHwnd = $candidateHwnd
        $rexLabel = "hwnd 0x{0:X}" -f $RexHwnd
    } else {
        Write-Warning ("Specified -RexHwnd {0} is not a valid window handle." -f $RexHwnd)
    }
} else {
    $rexProc = Get-Process |
        Where-Object {
            $_.MainWindowHandle -ne [IntPtr]::Zero -and
            $_.ProcessName -match '^(rexapp|rex)(\.|$|-)'
        } |
        Select-Object -First 1

    if (-not $rexProc) {
        $rexProc = Get-Process |
            Where-Object {
                $_.MainWindowHandle -ne [IntPtr]::Zero -and
                $_.ProcessName -notmatch '^(firefox|chrome|msedge|brave|opera|loupe|code)$' -and
                $_.MainWindowTitle -match '(^|\s)Rex(\s|$)'
            } |
            Select-Object -First 1
    }

    if ($rexProc) {
        $rexTargetHwnd = $rexProc.MainWindowHandle
        $rexLabel = $rexProc.ProcessName
    }
}

$loupeTargetHwnd = [IntPtr]::Zero
$loupeLabel = ""

if ($LoupePid -gt 0) {
    $loupeProc = Get-Process -Id $LoupePid -ErrorAction SilentlyContinue
    if ($loupeProc -and $loupeProc.MainWindowHandle -ne [IntPtr]::Zero) {
        $loupeTargetHwnd = $loupeProc.MainWindowHandle
        $loupeLabel = "{0} pid {1}" -f $loupeProc.ProcessName, $LoupePid
    } else {
        Write-Warning ("Specified -LoupePid {0} has no visible main window." -f $LoupePid)
    }
} else {
    $loupeProc = Get-Process |
        Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero -and ($_.ProcessName -match '^loupe' -or $_.MainWindowTitle -like '*Loupe for Rex*') } |
        Select-Object -First 1

    if ($loupeProc) {
        $loupeTargetHwnd = $loupeProc.MainWindowHandle
        $loupeLabel = $loupeProc.ProcessName
    }
}

$SW_RESTORE = 9
$SWP_SHOWWINDOW = 0x0040

if ($rexTargetHwnd -ne [IntPtr]::Zero) {
    [LoupeWinArrange.Native2]::ShowWindow($rexTargetHwnd, $SW_RESTORE) | Out-Null
    [LoupeWinArrange.Native2]::SetWindowPos($rexTargetHwnd, [IntPtr]::Zero, $originX, $originY, $leftW, $totalH, $SWP_SHOWWINDOW) | Out-Null
    Write-Host ("Snapped Rex   ({0}): {1}x{2} at ({3}, {4})" -f $rexLabel, $leftW, $totalH, $originX, $originY) -ForegroundColor Green
} else {
    Write-Warning "No running Rex window found."
}

if ($loupeTargetHwnd -ne [IntPtr]::Zero) {
    [LoupeWinArrange.Native2]::ShowWindow($loupeTargetHwnd, $SW_RESTORE) | Out-Null
    [LoupeWinArrange.Native2]::SetWindowPos($loupeTargetHwnd, [IntPtr]::Zero, $rightX, $originY, $rightW, $totalH, $SWP_SHOWWINDOW) | Out-Null
    [LoupeWinArrange.Native2]::SetForegroundWindow($loupeTargetHwnd) | Out-Null
    Write-Host ("Snapped Loupe ({0}): {1}x{2} at ({3}, {4})" -f $loupeLabel, $rightW, $totalH, $rightX, $originY) -ForegroundColor Green
} else {
    Write-Warning "No running Loupe for Rex window found."
}

Write-Host ("Capture region: {0}x{1} at ({2}, {3}) — press Win+Shift+R to record." -f $totalW, $totalH, $originX, $originY) -ForegroundColor Cyan
