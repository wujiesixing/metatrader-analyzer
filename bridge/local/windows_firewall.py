"""Manage program-scoped Windows firewall rules for the remote bridge."""

from base64 import b64encode
import ctypes
from ctypes import wintypes
import os
from pathlib import Path
import subprocess
import sys


FIREWALL_ERROR = "Could not update the Windows Firewall rules for the bridge."
FIREWALL_CONFLICT = "An existing firewall rule for the bridge has conflicting settings. Review it in Windows Firewall."
NEEDS_ADMINISTRATOR = 10
RULE_CONFLICT = 11

POWERSHELL_SETUP = """
$ErrorActionPreference = 'Stop'
$env:PSModulePath = [IO.Path]::Combine($PSHOME, 'Modules')
"""

# Read the firewall rules before prompting for UAC.
ENSURE_RULES = r"""
$specs = @(@{
    Id = 'MetaTraderAnalyzerBridge.HTTPS'
    Name = 'MetaTrader Analyzer Bridge HTTPS'
    Description = 'Allow browser connections to the MetaTrader Analyzer Bridge HTTPS listener.'
    Port = [string]$bridgePort
})
if ($includeHttp01) {
    $specs += @{
        Id = 'MetaTraderAnalyzerBridge.HTTP-01'
        Name = 'MetaTrader Analyzer Bridge HTTP-01'
        Description = 'Allow MetaTrader Analyzer Bridge to answer HTTP-01 challenges on TCP 80.'
        Port = '80'
    }
}
$policy = New-Object -ComObject HNetCfg.FwPolicy2
$names = @($specs | ForEach-Object { $_.Name })
$existing = @($policy.Rules | Where-Object { $_.Name -in $names })
$conflict = $false
$changes = @(foreach ($spec in $specs) {
    $matching = @($existing | Where-Object { $_.Name -eq $spec.Name })
    if ($matching.Count -gt 1) { $conflict = $true; continue }
    $rule = $matching | Select-Object -First 1
    if ($rule) {
        $program = [string]$rule.ApplicationName
        $samePath = [string]::Equals($program, $bridgeExe, [StringComparison]::OrdinalIgnoreCase)
        $samePort = $rule.LocalPorts -eq $spec.Port
        $http01 = $spec.Id -eq 'MetaTraderAnalyzerBridge.HTTP-01'
        if ($rule.Direction -ne 1 -or $rule.Action -ne 1 -or $rule.Protocol -ne 6 -or -not $program -or
            $rule.LocalPorts -notmatch '^[0-9]{1,5}$' -or ($http01 -and -not $samePort)) {
            $conflict = $true
            continue
        }
        if ($rule.Enabled -and $samePath -and $samePort) { continue }
        if ($rule.Description -ne $spec.Description) {
            $conflict = $true
            continue
        }
    }
    @{ Spec = $spec; Rule = $rule }
})

if ($changes.Count) {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = [Security.Principal.WindowsPrincipal]::new($identity)
    if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { exit 10 }
}

foreach ($change in $changes) {
    $spec = $change.Spec
    $options = @{
        Name = $spec.Id
        PolicyStore = 'PersistentStore'
        Program = $bridgeExe
        LocalPort = $spec.Port
        Enabled = 'True'
    }
    if (-not $change.Rule) {
        NetSecurity\New-NetFirewallRule @options -DisplayName $spec.Name -Description $spec.Description -Direction Inbound -Action Allow -Protocol TCP -Profile Any | Out-Null
    } else {
        NetSecurity\Set-NetFirewallRule @options | Out-Null
    }
}
if ($conflict) { exit 11 }
exit 0
"""


def supports_windows_firewall():
    return sys.platform == "win32" and getattr(sys, "frozen", False) and not os.environ.get("METATRADER_ANALYZER_BRIDGE_HOST")


def windows_powershell():
    system_directory = ctypes.create_unicode_buffer(32768)
    get_directory = ctypes.WinDLL("kernel32", use_last_error=True).GetSystemDirectoryW
    get_directory.argtypes = (wintypes.LPWSTR, wintypes.UINT)
    get_directory.restype = wintypes.UINT
    length = get_directory(system_directory, len(system_directory))
    if not length or length >= len(system_directory):
        raise OSError(FIREWALL_ERROR)
    return Path(system_directory.value) / "WindowsPowerShell" / "v1.0" / "powershell.exe"


def encode_command(script):
    return b64encode(script.encode("utf-16-le")).decode("ascii")


def run_powershell(executable, script, timeout):
    try:
        result = subprocess.run(
            [str(executable), "-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encode_command(script)],
            cwd=executable.parent, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            creationflags=subprocess.CREATE_NO_WINDOW, timeout=timeout,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        raise OSError(FIREWALL_ERROR) from error
    return result.returncode


def configure_windows_firewall(bridge_port, include_http01):
    if type(bridge_port) is not int or not 1 <= bridge_port <= 65535 or type(include_http01) is not bool:
        raise ValueError("Invalid bridge firewall settings.")
    if not supports_windows_firewall():
        return
    executable = windows_powershell()
    # Only the validated listener port and this running package's path reach PowerShell.
    app_path = b64encode(str(Path(sys.executable).resolve()).encode("utf-8")).decode("ascii")
    command = POWERSHELL_SETUP + (
        f"\n$bridgeExe = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('{app_path}'))\n"
        f"$bridgePort = {bridge_port}\n$includeHttp01 = ${str(include_http01).lower()}\n"
    ) + ENSURE_RULES
    result = run_powershell(executable, command, timeout=20)
    if result == NEEDS_ADMINISTRATOR:
        elevation = POWERSHELL_SETUP + f"""
$command = @'
{command}
'@
$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
$options = @{{
    FilePath = [IO.Path]::Combine($PSHOME, 'powershell.exe')
    ArgumentList = @('-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', $encoded)
    WorkingDirectory = $PSHOME
    Verb = 'RunAs'
    WindowStyle = 'Hidden'
    Wait = $true
    PassThru = $true
}}
$process = Start-Process @options
exit $process.ExitCode
"""
        result = run_powershell(executable, elevation, timeout=180)
    if result:
        raise OSError(FIREWALL_CONFLICT if result == RULE_CONFLICT else FIREWALL_ERROR)
