"""Install the bundled read-only reader in an identified MT4 data folder."""

from pathlib import Path
import sys
from tempfile import NamedTemporaryFile

from bridge.branding import MT4_READER_VERSION
from bridge.remote.terminal_reader import mt4_data_folders, terminal_path, terminal_platform


MT4_READER_NAME = "MetaTraderAnalyzerReader.ex4"


def mt4_reader_payload():
    assets = Path(sys._MEIPASS) if getattr(sys, "frozen", False) else Path(__file__).parent
    return (assets / MT4_READER_NAME).read_bytes()


def is_mt4_reader_file_current(terminal, payload):
    folders = mt4_data_folders(terminal)
    if not folders:
        return True
    for folder in folders:
        indicator = folder / "MQL4" / "Indicators" / MT4_READER_NAME
        if indicator.is_file() and indicator.stat().st_size == len(payload) and indicator.read_bytes() == payload:
            return True
    return False


def install_mt4_reader(terminal, data_folder, payload):
    terminal = terminal_path(terminal)
    data_folder = data_folder.resolve(strict=True)
    if terminal is None or terminal_platform(terminal) != "mt4" or data_folder not in mt4_data_folders(terminal):
        raise ValueError("Select the data folder for the highlighted MT4 terminal.")
    indicators = data_folder / "MQL4" / "Indicators"
    destination = indicators / MT4_READER_NAME
    if destination.resolve() != destination:
        raise ValueError("The MT4 indicator path points outside its data folder.")
    indicators.mkdir(exist_ok=True)
    if destination.is_file() and destination.stat().st_size == len(payload) and destination.read_bytes() == payload:
        return
    pending = None
    try:
        with NamedTemporaryFile(dir=indicators, prefix=".metatrader-analyzer-", delete=False) as staged:
            pending = Path(staged.name)
            staged.write(payload)
        pending.replace(destination)
    finally:
        if pending is not None:
            pending.unlink(missing_ok=True)


def install_mt4_reader_for_terminal(terminal, payload):
    folders = mt4_data_folders(terminal)
    if len(folders) != 1:
        return None
    folder, = folders
    install_mt4_reader(terminal, folder, payload)
    return folder
