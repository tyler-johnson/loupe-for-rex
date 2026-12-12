<#
.SYNOPSIS
    Launches an isolated promo Rex window and an isolated promo Loupe for Rex window
    pre-seeded with Claude Haiku, snapped side-by-side at 1600x800 (800x800 + 800x800).

.DESCRIPTION
    Creates a brand-new Rex session, opens a separate Rex window, selects only the new
    session (collapsing the Rex sidebar unless -KeepSidebar is passed), optionally starts
    Claude with an initial prompt, launches an isolated Loupe for Rex instance filtered via
    --session <id> (with --no-remotes implied), and snaps only those two new windows via
    arrange-demo-windows.ps1 — leaving all existing Rex tabs, Rex windows, and Loupe windows
    untouched.

.EXAMPLE
    .\scripts\start-promo-session.ps1

.EXAMPLE
    .\scripts\start-promo-session.ps1 -SkipClaude -KeepSidebar
#>
[CmdletBinding()]
param(
    [string]$SessionLabel = "loupe-for-rex",
    [string]$WorkDir = "",
    [string]$Model = "haiku",
    [string]$Prompt = "Give a concise 3-bullet overview of how the Go backend works, referencing the key files.",
    [string]$ExePath = "",
    [switch]$SkipClaude,
    [switch]$KeepSidebar
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($WorkDir)) {
    $WorkDir = $RepoRoot
}
if ([string]::IsNullOrWhiteSpace($ExePath)) {
    $ExePath = Join-Path (Join-Path $RepoRoot "bin") "loupe.exe"
}

Add-Type -AssemblyName System.Windows.Forms

# 1. Interactive desktop guard
if ([System.Windows.Forms.Screen]::PrimaryScreen.DeviceName -eq "WinDisc") {
    Write-Error "This shell is running in a non-interactive Windows session (WinDisc, e.g. inside a Rex background shell), which cannot access desktop windows or monitor bounds. Please run this script from a regular Windows Terminal or PowerShell window launched from the Start Menu."
    exit 1
}

if (-not (Get-Command "rex" -ErrorAction SilentlyContinue)) {
    Write-Error "The 'rex' CLI was not found on PATH. Install Rex or add it to PATH before running this script."
    exit 1
}

if (-not (Test-Path -LiteralPath $WorkDir -PathType Container)) {
    Write-Error ("Working directory does not exist: '{0}'" -f $WorkDir)
    exit 1
}
$WorkDir = (Resolve-Path -LiteralPath $WorkDir).Path

if (-not (Test-Path -LiteralPath $ExePath -PathType Leaf)) {
    Write-Error ("Loupe binary not found at '{0}'. Build it first (e.g. 'task build' or 'wails3 build')." -f $ExePath)
    exit 1
}
$ExePath = (Resolve-Path -LiteralPath $ExePath).Path

if (-not ("LoupePromoWin.Native" -as [type])) {
    Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

namespace LoupePromoWin {
    public static class Native {
        public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [StructLayout(LayoutKind.Sequential)]
        public struct RECT {
            public int Left;
            public int Top;
            public int Right;
            public int Bottom;
        }

        [DllImport("user32.dll")]
        public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

        [DllImport("user32.dll")]
        public static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);

        [DllImport("user32.dll")]
        public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

        [DllImport("user32.dll")]
        public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

        [DllImport("user32.dll")]
        public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll")]
        public static extern bool BringWindowToTop(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool SetForegroundWindow(IntPtr hWnd);

        public static long[] GetVisibleTopLevelWindowsForPids(int[] pids) {
            var pidSet = new HashSet<uint>();
            if (pids != null) {
                foreach (int p in pids) {
                    if (p > 0) pidSet.Add((uint)p);
                }
            }
            var result = new List<long>();
            if (pidSet.Count == 0) return result.ToArray();

            EnumWindows((hWnd, lParam) => {
                if (!IsWindowVisible(hWnd)) return true;
                // Skip owned popup/tool windows (GW_OWNER = 4)
                if (GetWindow(hWnd, 4) != IntPtr.Zero) return true;
                uint pid = 0;
                GetWindowThreadProcessId(hWnd, out pid);
                if (!pidSet.Contains(pid)) return true;

                RECT rc;
                if (GetWindowRect(hWnd, out rc)) {
                    if ((rc.Right - rc.Left) < 100 || (rc.Bottom - rc.Top) < 100) {
                        return true;
                    }
                }
                result.Add(hWnd.ToInt64());
                return true;
            }, IntPtr.Zero);

            return result.ToArray();
        }
    }
}
"@
}

function Get-JsonProp {
    param(
        $Obj,
        [string]$Name
    )
    if ($null -eq $Obj) {
        return $null
    }
    $prop = $Obj.PSObject.Properties[$Name]
    if ($null -eq $prop) {
        return $null
    }
    return $prop.Value
}

function Get-LocalRexAppClientId {
    $raw = & rex client ls --json 2>$null
    if ($LASTEXITCODE -ne 0 -or -not $raw) {
        return ""
    }
    $joined = ($raw -join "`n").Trim()
    if ([string]::IsNullOrWhiteSpace($joined)) {
        return ""
    }
    try {
        $parsed = $joined | ConvertFrom-Json
    } catch {
        return ""
    }

    $clientsProp = Get-JsonProp -Obj $parsed -Name "clients"
    if ($null -ne $clientsProp) {
        $items = @($clientsProp)
    } else {
        $items = @($parsed)
    }

    $fallbackId = ""
    foreach ($c in $items) {
        if ($null -eq $c) { continue }
        $info = Get-JsonProp -Obj $c -Name "info"
        $kind = [string](Get-JsonProp -Obj $info -Name "kind")
        if ([string]::IsNullOrWhiteSpace($kind)) {
            $kind = [string](Get-JsonProp -Obj $c -Name "kind")
        }
        if ($kind -ne "app") { continue }

        $cid = [string](Get-JsonProp -Obj $c -Name "client_id")
        if ([string]::IsNullOrWhiteSpace($cid)) {
            $cid = [string](Get-JsonProp -Obj $c -Name "id")
        }
        if ([string]::IsNullOrWhiteSpace($cid)) { continue }

        $platform = [string](Get-JsonProp -Obj $info -Name "platform")
        if ($platform -eq "windows") {
            return $cid
        }
        if ([string]::IsNullOrWhiteSpace($fallbackId)) {
            $fallbackId = $cid
        }
    }

    return $fallbackId
}

function Get-LocalRexAppClientIds {
    $raw = & rex --autostart=false client ls --json 2>$null
    if ($LASTEXITCODE -ne 0 -or -not $raw) {
        return @()
    }
    try {
        $parsed = ($raw -join "`n") | ConvertFrom-Json
    } catch {
        return @()
    }
    $clients = Get-JsonProp -Obj $parsed -Name "clients"
    if ($null -eq $clients) { return @() }
    $out = @()
    foreach ($c in @($clients)) {
        if ($null -eq $c) { continue }
        $info = Get-JsonProp -Obj $c -Name "info"
        $kind = [string](Get-JsonProp -Obj $info -Name "kind")
        if ([string]::IsNullOrWhiteSpace($kind)) { $kind = [string](Get-JsonProp -Obj $c -Name "kind") }
        if ($kind -ne "app") { continue }
        $cid = [string](Get-JsonProp -Obj $c -Name "client_id")
        if ([string]::IsNullOrWhiteSpace($cid)) { $cid = [string](Get-JsonProp -Obj $c -Name "id") }
        if (-not [string]::IsNullOrWhiteSpace($cid)) { $out += $cid }
    }
    return @($out)
}

function Get-RexVisibleWindowHandles {
    $procs = @(Get-Process -Name "rexapp" -ErrorAction SilentlyContinue)
    if ($procs.Count -eq 0) {
        return @()
    }
    [int[]]$pids = @($procs | ForEach-Object { [int]$_.Id })
    $handles = [LoupePromoWin.Native]::GetVisibleTopLevelWindowsForPids($pids)
    if ($null -eq $handles) {
        return @()
    }
    return @($handles)
}

# 2. Find or start Rex client (rex-win32 / rexapp.exe)
$clientId = Get-LocalRexAppClientId
if ([string]::IsNullOrWhiteSpace($clientId)) {
    $rexAppExe = Join-Path $env:LOCALAPPDATA "Superlogical\Rex\rexapp.exe"
    if (-not (Test-Path -LiteralPath $rexAppExe -PathType Leaf)) {
        Write-Error ("No connected Rex app client found and '{0}' does not exist. Start Rex manually and retry." -f $rexAppExe)
        exit 1
    }

    Write-Host ("Starting Rex app ({0})..." -f $rexAppExe) -ForegroundColor Cyan
    Start-Process -FilePath $rexAppExe | Out-Null

    $clientDeadline = (Get-Date).AddSeconds(12)
    while ((Get-Date) -lt $clientDeadline) {
        Start-Sleep -Milliseconds 300
        $clientId = Get-LocalRexAppClientId
        if (-not [string]::IsNullOrWhiteSpace($clientId)) {
            break
        }
    }
    if ([string]::IsNullOrWhiteSpace($clientId)) {
        Write-Error "Timed out waiting for Rex app to register with the local Rex server."
        exit 1
    }

    # Wait briefly for the initial startup window so the snapshot below includes it.
    $initWinDeadline = (Get-Date).AddSeconds(4)
    while ((Get-Date) -lt $initWinDeadline) {
        if (@(Get-RexVisibleWindowHandles).Count -gt 0) {
            break
        }
        Start-Sleep -Milliseconds 150
    }
}

# 3. Snapshot existing rexapp top-level visible window HWNDs and client IDs
$beforeHwnds = @(Get-RexVisibleWindowHandles)
$beforeClientIds = @(Get-LocalRexAppClientIds)

# 4. Create isolated Rex session
Write-Host ("Creating isolated Rex session '{0}' in '{1}'..." -f $SessionLabel, $WorkDir) -ForegroundColor Cyan
$newJson = & rex new $SessionLabel --cwd $WorkDir --json
if ($LASTEXITCODE -ne 0) {
    Write-Error ("rex new failed with exit code {0}." -f $LASTEXITCODE)
    exit 1
}

$created = ($newJson -join "`n") | ConvertFrom-Json
$sessionId = [string](Get-JsonProp -Obj $created -Name "session_id")
if ([string]::IsNullOrWhiteSpace($sessionId)) {
    Write-Error "rex new did not return a session_id."
    exit 1
}

# 5. Open a brand-new Rex window and wait for the new HWND
Write-Host ("Opening new Rex window on client '{0}'..." -f $clientId) -ForegroundColor Cyan
& rex -C $clientId do client.window.new | Out-Null
if ($LASTEXITCODE -ne 0) {
    Write-Error ("rex -C {0} do client.window.new failed (exit {1}). Ensure Remote Control is enabled in Rex settings. Cleanup: rex kill {2}" -f $clientId, $LASTEXITCODE, $sessionId)
    exit 1
}

[long]$newRexHwnd = 0
$newWinDeadline = (Get-Date).AddSeconds(8)
while ((Get-Date) -lt $newWinDeadline) {
    Start-Sleep -Milliseconds 150
    $currentHwnds = @(Get-RexVisibleWindowHandles)
    foreach ($h in $currentHwnds) {
        if ($beforeHwnds -notcontains $h) {
            $newRexHwnd = [long]$h
            break
        }
    }
    if ($newRexHwnd -ne 0) {
        break
    }
}

if ($newRexHwnd -eq 0) {
    Write-Error ("Timed out waiting for the new Rex window to appear. Cleanup: rex kill {0}" -f $sessionId)
    exit 1
}

# 6. Focus the new Rex window, select the isolated session, and collapse sidebar
$SW_RESTORE = 9
$newRexPtr = New-Object System.IntPtr -ArgumentList ([int64]$newRexHwnd)
[LoupePromoWin.Native]::ShowWindow($newRexPtr, $SW_RESTORE) | Out-Null
[LoupePromoWin.Native]::BringWindowToTop($newRexPtr) | Out-Null
[LoupePromoWin.Native]::SetForegroundWindow($newRexPtr) | Out-Null
Start-Sleep -Milliseconds 300

# Poll briefly for the new Rex window to register its own client_id.
# Only send session.select / sidebar.toggle if a brand-new client_id appeared — NEVER mutate the original Rex window!
$newClientId = ""
$clientWaitDeadline = (Get-Date).AddSeconds(3)
while ((Get-Date) -lt $clientWaitDeadline) {
    $afterClientIds = @(Get-LocalRexAppClientIds)
    foreach ($cid in $afterClientIds) {
        if ($beforeClientIds -notcontains $cid) {
            $newClientId = $cid
            break
        }
    }
    if (-not [string]::IsNullOrWhiteSpace($newClientId)) { break }
    Start-Sleep -Milliseconds 150
}

if (-not [string]::IsNullOrWhiteSpace($newClientId)) {
    & rex -C $newClientId do session.select ("session_id=" + $sessionId) | Out-Null
    if ($LASTEXITCODE -ne 0) {
        Write-Warning ("rex -C {0} do session.select returned exit code {1}." -f $newClientId, $LASTEXITCODE)
    }

    if (-not $KeepSidebar) {
        Start-Sleep -Milliseconds 150
        & rex -C $newClientId do client.sidebar.toggle | Out-Null
        if ($LASTEXITCODE -ne 0) {
            Write-Warning ("rex -C {0} do client.sidebar.toggle returned exit code {1}." -f $newClientId, $LASTEXITCODE)
        }
    }
} else {
    Write-Warning ("New Rex window did not register a separate client_id; leaving your existing Rex window untouched. Select '{0}' in the new Rex window." -f $SessionLabel)
}

# 7. Start Claude with initial prompt unless -SkipClaude
if (-not $SkipClaude) {
    Start-Sleep -Milliseconds 600
    $safePrompt = $Prompt -replace '"', "'"
    $claudeCmd = 'claude --model {0} "{1}"' -f $Model, $safePrompt
    Write-Host ("Seeding Claude ({0}) in session {1}..." -f $Model, $sessionId) -ForegroundColor Cyan

    # Pipe via stdin so Windows PowerShell 5.1 preserves inner double quotes verbatim.
    $prevOutputEnc = $OutputEncoding
    try {
        $OutputEncoding = New-Object System.Text.UTF8Encoding($false)
        $claudeCmd | & rex send -s $sessionId --submit
        if ($LASTEXITCODE -ne 0) {
            Write-Warning ("rex send returned exit code {0}." -f $LASTEXITCODE)
        }
    } finally {
        $OutputEncoding = $prevOutputEnc
    }
}

# 8. Launch isolated Loupe for Rex filtered to this single session
Write-Host ("Launching isolated Loupe for Rex (--session {0} --size 800x800)..." -f $sessionId) -ForegroundColor Cyan
$loupeProc = Start-Process -FilePath $ExePath -ArgumentList @("--session", $sessionId, "--size", "800x800") -PassThru

$loupeDeadline = (Get-Date).AddSeconds(10)
while ((Get-Date) -lt $loupeDeadline) {
    if ($loupeProc.HasExited) {
        Write-Error ("Loupe exited unexpectedly with code {0}. Cleanup: rex kill {1}" -f $loupeProc.ExitCode, $sessionId)
        exit 1
    }
    $loupeProc.Refresh()
    if ($loupeProc.MainWindowHandle -ne [IntPtr]::Zero) {
        break
    }
    Start-Sleep -Milliseconds 150
}

if ($loupeProc.MainWindowHandle -eq [IntPtr]::Zero) {
    Write-Warning ("Timed out waiting for Loupe (PID {0}) window handle; attempting arrange anyway." -f $loupeProc.Id)
}

# 9. Snap ONLY the two new windows to 1600x800 (50/50 split)
$arrangeScript = Join-Path $PSScriptRoot "arrange-demo-windows.ps1"
& $arrangeScript -Preset 800p -RexHwnd $newRexHwnd -LoupePid $loupeProc.Id

# 10. Summary
Write-Host ""
Write-Host "Promo session ready!" -ForegroundColor Green
Write-Host ("  Session Label : {0}" -f $SessionLabel)
Write-Host ("  Session ID    : {0}" -f $sessionId)
Write-Host ("  Rex Window    : 0x{0:X}" -f $newRexHwnd)
Write-Host ("  Loupe PID     : {0}" -f $loupeProc.Id)
Write-Host ("  Cleanup       : rex kill {0}" -f $sessionId) -ForegroundColor Yellow
Write-Host ""
Write-Host "Tip: If another main Loupe for Rex window is already open, close it (or click loupe:// links directly inside Rex) so 'rex open' routes straight to this promo Loupe window." -ForegroundColor DarkGray
