"""Read-only loopback bridge for one or more running MT4/MT5 terminals."""

import argparse
import os
import sys
from base64 import b64decode
from pathlib import Path
from uuid import uuid4

import uvicorn

# Shared bridge imports for the source checkout.
from bridge.branding import BRIDGE_FILE_STEM, BRIDGE_NAME, WEBSITE_URL
from bridge.mt4.reader_setup import install_mt4_reader_for_terminal, mt4_reader_payload
from bridge.remote.pairing_code import has_pairing_code, new_pairing_code, read_preferences, recover_code, save_preferences
from bridge.remote.remote_reader import LOCAL_HOST, LOCAL_PORT, LocalReader, normalize_website_origins
from bridge.remote.terminal_reader import LocalSource, open_windows_reader, terminal_path, terminal_platform
# End shared bridge imports.

DEVELOPMENT_PAGE = "http://127.0.0.1:5173/"
PRODUCTION_PAGE = WEBSITE_URL
DEFAULT_PAGE = DEVELOPMENT_PAGE
SETTINGS_ROOT = Path(os.environ.get("LOCALAPPDATA", Path.home()))
SETTINGS = SETTINGS_ROOT / BRIDGE_FILE_STEM / "standalone.json"
MT4_READER_BASE64 = ""


def prepare_mt4_readers(paths):
    mt4_paths = [path for path in paths if terminal_platform(path) == "mt4"]
    if not mt4_paths:
        return
    try:
        if MT4_READER_BASE64:
            payload = b64decode(MT4_READER_BASE64, validate=True)
        else:
            payload = mt4_reader_payload()
    except (OSError, ValueError) as error:
        print(f"Could not load the bundled MT4 reader. {error}", file=sys.stderr)
        return
    installed = False
    for path in mt4_paths:
        try:
            folder = install_mt4_reader_for_terminal(path, payload)
        except (OSError, ValueError) as error:
            print(f"Could not install the reader for {path.parent.name}. {error}", file=sys.stderr)
            continue
        if folder is None:
            print(f"Could not identify a single data folder for {path.parent.name}. "
                  "Open File > Open Data Folder in MT4 to locate its MQL4\\Indicators folder.", file=sys.stderr)
        else:
            installed = True
    if installed:
        print("In each MT4 terminal, attach MetaTraderAnalyzerReader to one chart if it is not already loaded. "
              "Select All History in Account History to read the full available history.", flush=True)


def main():
    parser = argparse.ArgumentParser(prog=BRIDGE_NAME, description=__doc__)
    parser.add_argument("--terminal", type=Path, action="append", required=True,
                        help="Path to terminal.exe (MT4) or terminal64.exe (MT5). Repeat for additional terminals.")
    parser.add_argument("--origin", action="append", help="Allowed website address. Repeat to allow more than one site.")
    parser.add_argument("--reset-pairing-code", action="store_true", help="Replace the saved pairing code.")
    args = parser.parse_args()
    paths = list(dict.fromkeys(terminal_path(file) for file in args.terminal))
    if None in paths:
        parser.error("--terminal must point to an existing terminal.exe or terminal64.exe.")
    try:
        origins = normalize_website_origins(args.origin or [DEFAULT_PAGE])
        terminals = open_windows_reader()
        settings = read_preferences(SETTINGS)
        identity = settings.get("bridgeId") or str(uuid4())
        if args.reset_pairing_code or not has_pairing_code(settings):
            code, credentials = new_pairing_code()
            settings.update(credentials)
            save_preferences(SETTINGS, {**credentials, "bridgeId": identity})
        else:
            code = recover_code(settings.get("protectedPairingCode"), settings["accessDigest"])
        reader = LocalReader(bridge_id=identity, origins=origins, access_digest=settings["accessDigest"],
                             sources=[LocalSource.from_path(path) for path in paths], terminals=terminals)
    except (OSError, ImportError, ValueError) as error:
        parser.exit(1, f"Could not start the read-only bridge. {error}\n")
    prepare_mt4_readers(paths)
    print(f"{BRIDGE_NAME} is listening at http://{LOCAL_HOST}:{LOCAL_PORT}", flush=True)
    print("Allowed website origins: " + ", ".join(origins), flush=True)
    print("Pairing code: " + code if code else "Use the saved pairing code, or run with --reset-pairing-code.", flush=True)
    uvicorn.run(reader, host=LOCAL_HOST, port=LOCAL_PORT, http="h11", ws="none", lifespan="off",
                proxy_headers=False, access_log=False, log_config=None, limit_concurrency=64,
                backlog=128, timeout_keep_alive=65)


if __name__ == "__main__":
    main()
