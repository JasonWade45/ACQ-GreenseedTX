# Expose the local Acquisitions Assistant app on the internet through a free
# Cloudflare quick tunnel. No account, no card, no router port and no firewall rule:
# cloudflared dials outwards and Cloudflare gives back a public https address.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\start_online.ps1 -Port 8010
#
# The app keeps running on this computer. The public link is random and changes on
# every run, and it keeps working only while this window stays open.

[CmdletBinding()]
param(
    [int]$Port = 8010,
    [string]$CloudflaredPath = ""
)

$ErrorActionPreference = "Stop"

function Stop-WithMessage([string]$Message) {
    Write-Host ""
    Write-Host $Message -ForegroundColor Red
    Write-Host ""
    Read-Host "Press Enter to close" | Out-Null
    exit 1
}

$Root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
if (-not $Root) { $Root = (Get-Location).Path }
Set-Location $Root

if (-not (Test-Path (Join-Path $Root "frontend\dist\index.html"))) {
    Stop-WithMessage "The bundled interface (frontend\dist) is missing. Run this file from the folder that holds backend, frontend and scripts."
}

$Python = Join-Path $Root ".venv\Scripts\python.exe"
if (-not (Test-Path $Python)) {
    Stop-WithMessage "No .venv yet. Double-click START-ACQ.cmd once so it installs everything, then run START-ONLINE.cmd again."
}

$Logs = Join-Path $Root "logs"
if (-not (Test-Path $Logs)) { New-Item -ItemType Directory -Force -Path $Logs | Out-Null }

# When something fails, the reason is in a log file. Print it here so the person
# does not have to open the file themselves, and so the message can be sent along.
function Show-LogTail([string]$Path, [int]$Lines = 25) {
    if (-not (Test-Path $Path)) { return }
    $tail = @()
    try { $tail = Get-Content -Path $Path -Tail $Lines -ErrorAction SilentlyContinue } catch { return }
    if (-not $tail) { return }
    Write-Host ""
    Write-Host "--- $Path" -ForegroundColor Yellow
    foreach ($line in $tail) { Write-Host "  $line" }
}

# ---------------------------------------------------------------- password
# The tunnel makes the app reachable from the internet, so a password must exist.
# It is generated once into .env and reused on later runs.
$Password = ""
try {
    $Password = (& $Python "scripts\acq_desktop.py" --show-password 2>$null | Select-Object -First 1)
} catch { $Password = "" }
if (-not $Password -or $Password -match "No password") {
    $created = (& $Python "scripts\acq_desktop.py" --new-password 2>$null | Select-Object -First 1)
    $Password = ($created -split ":", 2)[1]
    if ($Password) { $Password = $Password.Trim() }
}
if (-not $Password) {
    Stop-WithMessage "Could not read or create the access password. Run .venv\Scripts\python.exe scripts\acq_desktop.py --show-password and keep the message."
}

function Test-Health([int]$P) {
    try {
        $response = Invoke-WebRequest -Uri "http://127.0.0.1:$P/api/health" -UseBasicParsing -TimeoutSec 3
        return ($response.StatusCode -eq 200)
    } catch { return $false }
}

# ---------------------------------------------------------------- the app
$AppProcess = $null
if (Test-Health $Port) {
    Write-Host "The app is already answering on port $Port; reusing it."
} else {
    Write-Host "Starting the app on port $Port ..."
    $AppOut = Join-Path $Logs "online-app.log"
    $AppErr = Join-Path $Logs "online-app.err.log"
    $AppProcess = Start-Process -FilePath $Python `
        -ArgumentList @("scripts\acq_desktop.py", "--port", "$Port", "--no-browser") `
        -PassThru -WindowStyle Hidden `
        -RedirectStandardOutput $AppOut -RedirectStandardError $AppErr

    $ready = $false
    for ($i = 0; $i -lt 60; $i++) {
        Start-Sleep -Seconds 1
        if ($AppProcess.HasExited) { break }
        if (Test-Health $Port) { $ready = $true; break }
    }
    if (-not $ready) {
        $code = "still running"
        if ($AppProcess -and $AppProcess.HasExited) { $code = "exit code $($AppProcess.ExitCode)" }
        if ($AppProcess -and -not $AppProcess.HasExited) { Stop-Process -Id $AppProcess.Id -Force -ErrorAction SilentlyContinue }
        Write-Host ""
        Write-Host "The app stopped before answering ($code)." -ForegroundColor Red
        Show-LogTail $AppErr
        Show-LogTail $AppOut
        Stop-WithMessage "The app did not answer on port $Port. The reason is printed above, or try another port: START-ONLINE.cmd 8011"
    }
}

# ---------------------------------------------------------------- cloudflared
if (-not $CloudflaredPath) { $CloudflaredPath = Join-Path $Root "tools\cloudflared.exe" }
if (-not (Test-Path $CloudflaredPath)) {
    Write-Host "First run only: downloading cloudflared (about 40 MB) ..."
    $toolsDir = Split-Path -Parent $CloudflaredPath
    if (-not (Test-Path $toolsDir)) { New-Item -ItemType Directory -Force -Path $toolsDir | Out-Null }
    $download = "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe"
    try {
        Invoke-WebRequest -Uri $download -OutFile $CloudflaredPath -UseBasicParsing
    } catch {
        if ($AppProcess -and -not $AppProcess.HasExited) { Stop-Process -Id $AppProcess.Id -Force -ErrorAction SilentlyContinue }
        Stop-WithMessage "Could not download cloudflared. Check the internet connection, or download it yourself from $download and save it as tools\cloudflared.exe"
    }
}

Write-Host "Opening the public tunnel ..."
$CfOut = Join-Path $Logs "cloudflared.out.log"
$CfErr = Join-Path $Logs "cloudflared.log"
Remove-Item $CfOut, $CfErr -ErrorAction SilentlyContinue

$Cf = Start-Process -FilePath $CloudflaredPath `
    -ArgumentList @("tunnel", "--url", "http://127.0.0.1:$Port", "--no-autoupdate", "--loglevel", "info") `
    -PassThru -WindowStyle Hidden `
    -RedirectStandardOutput $CfOut -RedirectStandardError $CfErr

$PublicUrl = ""
for ($i = 0; $i -lt 90; $i++) {
    Start-Sleep -Seconds 1
    foreach ($file in @($CfErr, $CfOut)) {
        if (-not (Test-Path $file)) { continue }
        $text = ""
        try { $text = Get-Content -Path $file -Raw -ErrorAction SilentlyContinue } catch { $text = "" }
        if (-not $text) { continue }
        $match = [regex]::Match($text, "https://[a-z0-9-]+\.trycloudflare\.com")
        if ($match.Success) { $PublicUrl = $match.Value; break }
    }
    if ($PublicUrl) { break }
    if ($Cf.HasExited) { break }
}

if (-not $PublicUrl) {
    if ($Cf -and -not $Cf.HasExited) { Stop-Process -Id $Cf.Id -Force -ErrorAction SilentlyContinue }
    if ($AppProcess -and -not $AppProcess.HasExited) { Stop-Process -Id $AppProcess.Id -Force -ErrorAction SilentlyContinue }
    Show-LogTail $CfErr
    Show-LogTail $CfOut
    Stop-WithMessage "cloudflared did not report a public link. The reason is printed above."
}

Write-Host ""
Write-Host "  Acquisitions Assistant is ONLINE" -ForegroundColor Green
Write-Host ""
Write-Host "  Public link : $PublicUrl"
Write-Host "  Password    : $Password"
Write-Host "  On this PC  : http://127.0.0.1:$Port"
Write-Host ""
Write-Host "  The link works from any phone or computer while this window stays open."
Write-Host "  It is a random address that changes on every run, and it still asks for the password."
Write-Host "  Your data stays on this computer in data\acquisitions.db."
Write-Host ""
Write-Host "  Press Ctrl+C to stop the tunnel and the app."
Write-Host ""

try {
    Wait-Process -Id $Cf.Id
} finally {
    if ($Cf -and -not $Cf.HasExited) { Stop-Process -Id $Cf.Id -Force -ErrorAction SilentlyContinue }
    if ($AppProcess -and -not $AppProcess.HasExited) { Stop-Process -Id $AppProcess.Id -Force -ErrorAction SilentlyContinue }
    Write-Host "Stopped. The public link no longer works."
}
