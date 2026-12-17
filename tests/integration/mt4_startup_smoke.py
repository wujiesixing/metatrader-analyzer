"""Verify that the release EX4 initializes in an isolated, accountless MT4."""

import argparse
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from time import monotonic, sleep


ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from bridge.branding import MT4_READER_VERSION

READER = ROOT / "bridge" / "mt4" / "MetaTraderAnalyzerReader.ex4"
# Only the standard price and symbol samples from the installation are copied.
SAMPLES = ("EURUSD240.hst", "symbols.raw", "symbols.sel", "symgroups.raw")
STARTUP = """Symbol=EURUSD
Period=H1
Template=ReaderSmoke.tpl
EnableDDE=false
EnableNews=false
ExpertsDllImport=false
ExpertsTrades=false
FTPEnable=false
"""
CHART = """<chart>
symbol=EURUSD
period=240
<window>
height=100
<indicator>
name=main
</indicator>
</window>
</chart>
"""
TEMPLATE = """<chart>
symbol=EURUSD
period=60
leftpos=0
scale=2
graph=1
scroll=1
<window>
height=100
<indicator>
name=main
</indicator>
<indicator>
name=Custom Indicator
<expert>
name=MetaTraderAnalyzerReader
flags=275
window_num=0
</expert>
period_flags=0
show_data=0
</indicator>
</window>
</chart>
"""


def prepare_terminal(installed, reader, root):
    samples = installed.parent / "history" / "default"
    destination = root / "history" / "default"
    destination.mkdir(parents=True)
    for name in SAMPLES:
        sample = samples / name
        if sample.resolve() != sample or not sample.is_file():
            raise ValueError(f"MT4 installation is missing the standard sample history/default/{name}.")
        shutil.copyfile(sample, destination / name)

    terminal = root / installed.name
    shutil.copyfile(installed, terminal)
    indicators = root / "MQL4" / "Indicators"
    indicators.mkdir(parents=True)
    shutil.copyfile(reader, indicators / READER.name)
    templates = root / "templates"
    templates.mkdir()
    (templates / "ReaderSmoke.tpl").write_text(TEMPLATE, encoding="ascii", newline="\r\n")
    profile = root / "profiles" / "default"
    profile.mkdir(parents=True)
    (profile / "chart01.chr").write_text(CHART, encoding="ascii", newline="\r\n")
    config = root / "config" / "reader-smoke.ini"
    config.parent.mkdir()
    config.write_text(STARTUP, encoding="ascii", newline="\r\n")
    return terminal, config


def reader_log_messages(root):
    for directory in (root / "logs", root / "MQL4" / "Logs"):
        for log in directory.glob("*.log"):
            data = log.read_bytes()
            if data.startswith((b"\xff\xfe", b"\xfe\xff")):
                encoding = "utf-16"
            else:
                encoding = "utf-16-le" if b"\x00" in data[:100] else "utf-8"
            for line in data.decode(encoding, errors="replace").splitlines():
                if READER.stem in line:
                    yield line.rstrip()


def verify_startup(terminal, config):
    root = terminal.parent
    exchange = root / "MQL4" / "Files" / "MetaTraderAnalyzerBridge"
    startup = subprocess.STARTUPINFO(dwFlags=subprocess.STARTF_USESHOWWINDOW, wShowWindow=subprocess.SW_HIDE)
    process = subprocess.Popen([str(terminal), "/portable", str(config)], cwd=root, startupinfo=startup)
    try:
        deadline = monotonic() + 25
        loaded = initialized = locked = False
        while monotonic() < deadline and process.poll() is None:
            locked = (exchange / "reader.lock").is_file()
            messages = list(reader_log_messages(root))
            loaded = any(line.endswith(": loaded successfully") for line in messages)
            initialized = any(line.endswith(": initialized") for line in messages)
            if loaded and initialized and locked:
                if any((exchange / name).exists() for name in ("snapshot.json", "snapshot.tmp")):
                    raise RuntimeError("The isolated MT4 unexpectedly exported a snapshot.")
                heartbeat = exchange / "account.json"
                if heartbeat.exists():
                    data = json.loads(heartbeat.read_text(encoding="utf-8-sig"))
                    if data.get("readerVersion") != MT4_READER_VERSION:
                        raise RuntimeError("The loaded MT4 reader version does not match the bridge.")
                    if data.get("connected") is not False or data.get("account") is not None:
                        raise RuntimeError("The isolated MT4 unexpectedly connected to an account.")
                    return
            sleep(0.25)
        messages = "\n".join(list(reader_log_messages(root))[-4:])
        raise RuntimeError(f"MT4 did not initialize the reader (loaded={loaded}, initialized={initialized}, "
                           f"lock={locked}, exit={process.poll()}).\n{messages}")
    finally:
        if process.poll() is None:
            process.terminate()
        process.wait(timeout=8)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--terminal", type=Path, action="append", required=True,
                        help="Path to an installed MT4 terminal.exe. Repeat for multiple installations.")
    parser.add_argument("--reader", type=Path, default=READER, help="EX4 to test. Defaults to the release reader.")
    args = parser.parse_args()
    if sys.platform != "win32":
        parser.error("This smoke test requires Windows and an installed MT4 terminal.")
    try:
        reader = args.reader.resolve(strict=True)
        if reader.suffix.casefold() != ".ex4" or not reader.is_file():
            raise ValueError("Choose the compiled MT4 reader EX4 file.")
        temporary_root = Path(tempfile.gettempdir()).resolve(strict=True)
        for path in args.terminal:
            installed = path.resolve(strict=True)
            if installed.name.casefold() != "terminal.exe" or not installed.is_file():
                raise ValueError("Choose the original MT4 terminal.exe installation file.")
            with tempfile.TemporaryDirectory(prefix="metatrader-analyzer-mt4-smoke-", dir=temporary_root) as directory:
                root = Path(directory)
                if root.resolve().parent != temporary_root:
                    raise ValueError("The isolated MT4 test directory is outside the intended temporary directory.")
                verify_startup(*prepare_terminal(installed, reader, root))
            print(f"{installed.parent.name}: loaded and initialized the EX4 in the isolated terminal.")
    except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired) as error:
        parser.exit(1, f"MT4 startup smoke failed. {error}\n")
    print("No account was connected.")


if __name__ == "__main__":
    main()
