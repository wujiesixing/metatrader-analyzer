param(
    [string]$Directory = (Join-Path $PSScriptRoot '..\public\bridge-downloads'),
    [switch]$AllowLinuxScan
)

$ErrorActionPreference = 'Stop'
$exe = (Resolve-Path -LiteralPath (Join-Path $Directory 'MetaTraderAnalyzerBridge.exe')).ProviderPath
$manifest = Get-Content -LiteralPath (Join-Path $Directory 'manifest.json') -Raw | ConvertFrom-Json
$hash = (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash
if ($hash -ne $manifest.windowsSha256) { throw 'Windows package checksum mismatch.' }
Write-Output "Bridge $($manifest.version) SHA-256 $hash"

function Request-LinuxScan([string]$Reason) {
    if (!$AllowLinuxScan -or !$env:GITHUB_OUTPUT) { throw $Reason }
    Write-Warning "$Reason A Linux scan is required before publication."
    'scanner=clamav' | Add-Content -LiteralPath $env:GITHUB_OUTPUT
}

$service = Get-Service -Name WinDefend -ErrorAction SilentlyContinue
if (!$service -or $service.Status -ne 'Running') {
    Request-LinuxScan 'Microsoft Defender is unavailable.'
    return
}

$scanner = Join-Path $env:ProgramData 'Microsoft\Windows Defender\Platform\CurrentVersion\MpCmdRun.exe'
if (!(Test-Path -LiteralPath $scanner)) {
    $scanner = Join-Path $env:ProgramFiles 'Windows Defender\MpCmdRun.exe'
}
# Defender can skip the hosted runner's entire user temp directory.
$base = if ($env:GITHUB_ACTIONS -eq 'true') { $env:ProgramData } else { $env:TEMP }
$work = New-Item -ItemType Directory -Path (Join-Path $base ("bridge-scan-" + [guid]::NewGuid()))
$sample = Join-Path $work.FullName 'MetaTraderAnalyzerBridge.exe'
try {
    Copy-Item -LiteralPath $exe -Destination $sample
    $result = & $scanner -Scan -ScanType 3 -File $sample
    $code = $LASTEXITCODE
    $result | Write-Output
    # Only a confirmed skip with exit zero may be handed off to the other scanner.
    $skipped = $result -contains "Scanning $sample was skipped."
    if ($code -ne 0 -or (!$skipped -and !($result -match 'found no threats\.|未发现威胁|未发现任何威胁'))) {
        throw "Defender did not confirm a clean scan (exit $code)."
    }
    if ((Get-FileHash -LiteralPath $sample -Algorithm SHA256).Hash -ne $hash) {
        throw 'The scanned copy did not match the release executable.'
    }
} finally {
    if (Test-Path -LiteralPath $sample) { Remove-Item -LiteralPath $sample }
    Remove-Item -LiteralPath $work.FullName
}
if ((Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash -ne $hash) {
    throw 'The executable changed during the scan.'
}
if ($skipped) {
    Request-LinuxScan 'Defender skipped the Windows executable.'
} elseif ($env:GITHUB_OUTPUT) {
    'scanner=defender' | Add-Content -LiteralPath $env:GITHUB_OUTPUT
}
