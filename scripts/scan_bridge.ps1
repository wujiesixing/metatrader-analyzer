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

$service = Get-Service -Name WinDefend -ErrorAction SilentlyContinue
if (!$service -or $service.Status -ne 'Running') {
    if (!$AllowLinuxScan -or !$env:GITHUB_OUTPUT) { throw 'Microsoft Defender is unavailable.' }
    Write-Warning 'Defender is unavailable on this runner. A Linux scan is required before publication.'
    'scanner=clamav' | Add-Content -LiteralPath $env:GITHUB_OUTPUT
    return
}

$scanner = Join-Path $env:ProgramData 'Microsoft\Windows Defender\Platform\CurrentVersion\MpCmdRun.exe'
if (!(Test-Path -LiteralPath $scanner)) {
    $scanner = Join-Path $env:ProgramFiles 'Windows Defender\MpCmdRun.exe'
}
$work = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ("bridge-scan-" + [guid]::NewGuid()))
$sample = Join-Path $work.FullName 'MetaTraderAnalyzerBridge.exe'
try {
    Copy-Item -LiteralPath $exe -Destination $sample
    $result = & $scanner -Scan -ScanType 3 -File $sample
    $code = $LASTEXITCODE
    $result | Write-Output
    # A skipped scan can also return zero. Fail closed on unrecognized results.
    if ($code -ne 0 -or !($result -match 'found no threats\.|未发现威胁|未发现任何威胁')) {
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
if ($env:GITHUB_OUTPUT) { 'scanner=defender' | Add-Content -LiteralPath $env:GITHUB_OUTPUT }
