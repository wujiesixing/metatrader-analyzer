"""Register the bridge for the current user's desktop login."""

import os
import plistlib
import subprocess
import sys
from pathlib import Path

from bridge.branding import BRIDGE_NAME

RUN_KEY = r"Software\Microsoft\Windows\CurrentVersion\Run"
RUN_NAME = BRIDGE_NAME


def desktop_quote(value):
    for source, target in (("\\", "\\\\\\\\"), ('"', '\\\\"'), ("$", "\\\\$"), ("%", "%%")):
        value = value.replace(source, target)
    return '"' + value.replace(chr(96), "\\\\" + chr(96)) + '"'


def wine_startup(host, enabled):
    launcher = os.environ["METATRADER_ANALYZER_BRIDGE_HOST_LAUNCHER"]
    environment = {name: os.environ[name] for name in ("WINEPREFIX", "METATRADER_ANALYZER_BRIDGE_WINE")}
    if port := os.environ.get("METATRADER_ANALYZER_BRIDGE_HTTP01_PORT"):
        environment["METATRADER_ANALYZER_BRIDGE_HTTP01_PORT"] = port
    command = ["/bin/sh", launcher, "--background"]
    if host == "Darwin":
        home = os.environ["METATRADER_ANALYZER_BRIDGE_HOST_HOME"]
        label = "io.github.wujiesixing.metatrader-analyzer-bridge"
        path = f"{home}/Library/LaunchAgents/{label}.plist"
        data = plistlib.dumps({
            "Label": label, "ProgramArguments": command, "RunAtLoad": True,
            "EnvironmentVariables": environment,
        })
    else:
        config = os.environ["METATRADER_ANALYZER_BRIDGE_HOST_CONFIG"]
        path = f"{config}/autostart/metatrader-analyzer-bridge.desktop"
        arguments = ["/usr/bin/env", *(f"{key}={value}" for key, value in environment.items()), *command]
        entry = " ".join(desktop_quote(arg) for arg in arguments)
        data = f"[Desktop Entry]\nType=Application\nName={RUN_NAME}\nExec={entry}\n".encode()
    if not path.startswith("/") or not launcher.startswith("/"):
        raise OSError("The Wine launcher did not provide an absolute path.")
    entry_path = Path("Z:" + path.replace("/", "\\"))
    if enabled:
        entry_path.parent.mkdir(parents=True, exist_ok=True)
        temporary = entry_path.with_suffix(".tmp")
        temporary.write_bytes(data)
        temporary.replace(entry_path)
    else:
        entry_path.unlink(missing_ok=True)


def configure_startup(enabled):
    host = os.environ.get("METATRADER_ANALYZER_BRIDGE_HOST")
    if host in ("Darwin", "Linux"):
        wine_startup(host, enabled)
        return

    import winreg

    open_key = winreg.CreateKeyEx if enabled else winreg.OpenKey
    try:
        with open_key(winreg.HKEY_CURRENT_USER, RUN_KEY, access=winreg.KEY_SET_VALUE) as key:
            if enabled:
                command = [sys.executable]
                if not getattr(sys, "frozen", False):
                    command.append(str(Path(__file__).with_name("desktop.py")))
                command.append("--background")
                winreg.SetValueEx(key, RUN_NAME, 0, winreg.REG_SZ, subprocess.list2cmdline(command))
            else:
                winreg.DeleteValue(key, RUN_NAME)
    except FileNotFoundError:
        if enabled:
            raise
