"""Read MT4 accounts through the chart indicator and MT5 through the query API."""

import json
import math
import os
import re
import time
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from threading import Lock
from types import SimpleNamespace
from uuid import NAMESPACE_URL, uuid4, uuid5

from bridge.branding import BRIDGE_FILE_STEM, MT4_READER_VERSION
from bridge.mt5_history import HistoryReadError, account_payload, current_account, read_history
from bridge.remote.windows_terminals import prevent_terminal_launch, running_terminals, terminal_started_at
from bridge.windows_processes import process_image


SOURCE_ID = re.compile(r"[a-z0-9][a-z0-9_-]{0,31}")
IPC_TIMEOUT = 4000
HEALTH_PROBE_INTERVAL = 25
HEALTH_STALE_WINDOW = 120
HEALTH_IPC_TIMEOUT = 800
HEALTH_SCAN_BUDGET = 1.5
MT4_ACCOUNT_MAX_AGE = 12
MT4_HISTORY_TIMEOUT = 30
MT4_EXPORT_TIMEOUT = 300
MT4_PAGE_BYTES = 1024 * 1024
MT4_PAGE_ROWS = 2000
TERMINAL_PLATFORMS = {"terminal.exe": "mt4", "terminal64.exe": "mt5"}


def terminal_platform(executable):
    return TERMINAL_PLATFORMS.get(Path(executable).name.casefold())


def terminal_path(value):
    if not isinstance(value, (Path, str)) or not str(value).strip():
        return None
    try:
        path = Path(value).resolve()
        if terminal_platform(path) and path.is_file():
            return path
    except (OSError, ValueError):
        pass
    return None


def terminal_origins():
    if appdata := os.environ.get("APPDATA"):
        for origin in (Path(appdata) / "MetaQuotes" / "Terminal").glob("*/origin.txt"):
            try:
                with origin.open("rb") as input_file:
                    raw = input_file.read(4096)
                encoding = "utf-16" if raw.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8"
                folder = Path(raw.decode(encoding).strip().rstrip("\0"))
                if folder.is_absolute():
                    yield folder.resolve(), origin.parent.resolve()
            except (OSError, ValueError):
                continue


def mt4_data_folders(executable):
    executable = Path(executable).resolve()
    if terminal_platform(executable) != "mt4":
        return []
    install = executable.parent
    candidates = {data for folder, data in terminal_origins() if folder == install and (data / "MQL4").is_dir()}
    if (install / "MQL4").is_dir():
        candidates.add(install)
    return sorted(candidates, key=str)


def installed_terminals():
    paths = {path for folder, _ in terminal_origins()
             for name in TERMINAL_PLATFORMS if (path := terminal_path(folder / name))}
    for name in ("ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"):
        if base := os.environ.get(name):
            for executable in TERMINAL_PLATFORMS:
                paths.update(path for file in Path(base).glob("*/" + executable) if (path := terminal_path(file)))
    return paths


@dataclass(frozen=True)
class LocalSource:
    id: str
    label: str
    terminal: str

    def __post_init__(self):
        if (not SOURCE_ID.fullmatch(self.id) or not self.label.strip() or len(self.label) > 80
                or not self.platform or not Path(self.terminal).is_absolute()):
            raise ValueError("Select a valid MetaTrader terminal.")

    @property
    def platform(self):
        return terminal_platform(self.terminal)

    @classmethod
    def from_path(cls, path):
        return cls(uuid5(NAMESPACE_URL, os.path.normcase(str(path))).hex,
                   (path.parent.name or str(path.parent))[:80], str(path))


@dataclass(frozen=True)
class Source:
    id: str
    label: str
    login: str
    server: str
    terminal: str
    data_path: str

    def __post_init__(self):
        executable = Path(self.terminal)
        if (not SOURCE_ID.fullmatch(self.id) or not self.label.strip() or len(self.label) > 80
                or not re.fullmatch(r"[1-9][0-9]{0,18}", self.login) or int(self.login) >= 2**63
                or not self.server.strip() or len(self.server) > 255
                or not executable.is_absolute() or not self.platform
                or not Path(self.data_path).is_absolute()):
            raise ValueError("Select a running MetaTrader terminal and enter a display label.")

    @property
    def platform(self):
        return terminal_platform(self.terminal)

    def matches(self, account):
        return (account is not None and account["login"] == self.login
                and account["server"].strip().lower() == self.server.strip().lower())


class TerminalError(ValueError):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


@dataclass(frozen=True)
class TerminalHealth:
    pid: int
    valid_until: float
    checked_at: int
    status: str
    identity: dict | None
    account: dict | None = None
    watermark: dict | None = None
    reader_version: str | None = None


def safe_account_payload(account):
    try:
        payload = account_payload(account)
    except AttributeError:
        return None
    if not payload["login"] or not isinstance(payload["server"], str) or not payload["server"].strip():
        return None
    if not isinstance(payload["currency"], str) or not payload["currency"].strip():
        return None
    if any(type(payload[field]) not in (int, float) or not math.isfinite(payload[field])
           for field in ("balance", "equity", "profit")):
        return None
    return payload


def mt4_watermark(value):
    if not isinstance(value, dict):
        return None
    watermark = {}
    for field in ("historyCount", "openCount"):
        count = value.get(field)
        if type(count) is int and 0 <= count < 2**31:
            watermark[field] = count
    return watermark or None


def registered_executable(value):
    # Compare to the original canonical selection, even if the path now redirects.
    executable = Path(value)
    if executable.resolve() != executable:
        raise TerminalError("terminal_mismatch", "The registered terminal executable is redirected.")
    return executable


def mt4_ipc_directory(data_path):
    directory = data_path / "MQL4" / "Files" / BRIDGE_FILE_STEM
    if directory.resolve() != directory:
        raise TerminalError("terminal_mismatch", "The MT4 indicator directory is redirected.")
    return directory


def read_mt4_file(path, limit, *, earliest=None):
    if path.resolve() != path:
        raise TerminalError("terminal_mismatch", "An MT4 indicator file is redirected.")
    with path.open("rb") as input_file:
        if earliest is not None:
            modified = os.fstat(input_file.fileno()).st_mtime
            now = time.time()
            if not max(earliest, now - MT4_ACCOUNT_MAX_AGE) <= modified <= now + 1:
                raise ValueError("No current MT4 account heartbeat.")
        raw = input_file.read(limit + 1)
    if len(raw) > limit:
        raise ValueError("MT4 response exceeds the size limit.")
    return json.loads(raw.decode("utf-8-sig"))


def mt4_account(value, executable, data_path):
    if (not isinstance(value, dict) or value.get("format") != "metatrader-analyzer-mt4"
            or type(value.get("version")) is not int or value["version"] != 1):
        raise ValueError("Invalid MT4 indicator response.")
    for field, expected in (("terminal", executable.parent), ("dataPath", data_path)):
        received = value.get(field)
        if not isinstance(received, str) or os.path.normcase(os.path.normpath(received)) != os.path.normcase(str(expected)):
            raise TerminalError("terminal_mismatch", "The MT4 response came from another terminal or data folder.")
    connected = value.get("connected", True)
    if type(connected) is not bool:
        raise ValueError("Invalid MT4 connection status.")
    if not connected:
        raise TerminalError("disconnected", "The selected MT4 terminal is disconnected from its broker.")
    account = value.get("account")
    if value.get("connected") is True and account is None:
        raise TerminalError("not_signed_in", "Sign in to the selected MT4 terminal.")
    if not isinstance(account, dict) or not isinstance(account.get("login"), str) or not re.fullmatch(r"[1-9][0-9]{0,18}", account["login"]):
        raise ValueError("Invalid MT4 account number.")
    for field, limit in (("server", 255), ("company", 255), ("currency", 16)):
        if not isinstance(account.get(field), str) or len(account[field]) > limit:
            raise ValueError("Invalid MT4 account details.")
    if not account["server"].strip() or not account["currency"].strip():
        raise ValueError("Missing MT4 account details.")
    amounts = ("balance", "equity", "profit")
    if value.get("readerVersion") == MT4_READER_VERSION:
        amounts += ("credit",)
    if any(type(account.get(field)) not in (int, float) or not math.isfinite(account[field]) for field in amounts):
        raise ValueError("Invalid MT4 account balances.")
    return {field: account[field] for field in ("login", "server", "company", "currency", *amounts)}


def mt4_identity(account):
    return account["login"], account["server"].strip().lower()


def mt4_page_rows(rows, since_ms):
    """Validate one bounded IPC page. Cross-page identity checks happen at client commit."""
    if not isinstance(rows, list) or len(rows) > MT4_PAGE_ROWS:
        raise ValueError("Invalid MT4 history page.")
    closed, positions = [], []
    tickets = set()
    for row in rows:
        if not isinstance(row, list) or len(row) != 13:
            raise ValueError("Invalid MT4 row layout.")
        ticket, kind, opened, settled, symbol, volume, price, market, profit, commission, swap, magic, note = row
        if type(kind) is not int or kind not in (0, 1, 6, 7):
            raise ValueError("Invalid MT4 order type.")
        if any(not isinstance(field, str) or len(field) > 1024 for field in (ticket, symbol, magic, note)):
            raise ValueError("Invalid MT4 order details.")
        if not re.fullmatch(r"[1-9][0-9]{0,18}", ticket) or ticket in tickets:
            raise ValueError("Invalid or duplicate MT4 ticket.")
        tickets.add(ticket)
        for stamp in (opened,) if settled is None else (opened, settled):
            if type(stamp) is not int or not 0 < stamp < 253402300800000 or stamp % 1000:
                raise ValueError("Invalid MT4 order time.")
        if any(type(x) not in (int, float) or not math.isfinite(x)
               for x in (volume, price, market, profit, commission, swap)):
            raise ValueError("Invalid MT4 order values.")
        if kind in (0, 1) and (not symbol.strip() or volume <= 0):
            raise ValueError("Invalid MT4 trade symbol or volume.")
        if settled is not None or kind in (6, 7):
            if (settled or opened) < since_ms:
                raise ValueError("MT4 history row outside the requested window.")
            closed.append(row)
        else:
            positions.append([ticket, ticket, opened, symbol, "sell" if kind else "buy",
                              volume, price, market, profit, commission, swap, magic, note])
    return closed, positions


def mt4_page_count(reply, field):
    count = reply.get(field)
    if type(count) is not int or not 0 <= count < 2**31:
        raise ValueError("Invalid MT4 history count.")
    return count


def mt4_request_page(temporary, destination, nonce, since, seq):
    with temporary.open("x", encoding="ascii") as request:
        request.write(f"{nonce}:{since}:{seq}")
    for attempt in range(4):
        try:
            temporary.replace(destination)
            return
        except PermissionError:
            if attempt == 3:
                raise
            time.sleep(0.05)


def mt4_wait_page(path, nonce, seq, deadline, check_current):
    next_check = time.monotonic() + 1
    last_stamp = None
    while time.monotonic() < deadline:
        if time.monotonic() >= next_check:
            check_current()
            next_check = time.monotonic() + 1
        try:
            stat = path.stat()
            stamp = (stat.st_mtime_ns, stat.st_size)
            if stamp != last_stamp:
                reply = read_mt4_file(path, MT4_PAGE_BYTES)
                if isinstance(reply, dict) and reply.get("nonce") == nonce:
                    check_current()
                    if mt4_page_count(reply, "seq") != seq:
                        raise ValueError("Unexpected MT4 page sequence.")
                    return reply
                last_stamp = stamp
        except (FileNotFoundError, PermissionError):
            pass
        time.sleep(0.05)
    check_current()
    raise TerminalError("history_unavailable", "The MT4 indicator did not return the next page in time.")


@contextmanager
def mt4_export_lock(directory):
    # In addition to the desktop, the standalone bridge may read this terminal.
    import msvcrt

    lock_path = directory / "bridge-request.lock"
    if lock_path.resolve() != lock_path:
        raise TerminalError("terminal_mismatch", "The MT4 reader lock is redirected.")
    with lock_path.open("a+b") as lock:
        lock.seek(0)
        try:
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError as error:
            raise TerminalError("history_unavailable", "The MT4 indicator is serving another history request.") from error
        yield


def discard_mt4_file(path):
    try:
        path.unlink(missing_ok=True)
    except OSError:
        # The next request uses a fresh nonce even after a sharing violation.
        pass


class ReadOnlyTerminals:
    def __init__(self, api, processes):
        self.api = api
        self.processes = processes
        # The SDK stores a single IPC connection per process.
        self.lock = Lock()
        self.mt4_lock = Lock()
        self.health_lock = Lock()
        self.probe_lock = Lock()
        self.health = {}

    @contextmanager
    def connection(self, executable, expected_pid=None, *, monitoring=False):
        if not self.lock.acquire(blocking=not monitoring):
            raise TerminalError("checking", "The MT5 reader is busy.")
        try:
            if monitoring and expected_pid is not None:
                self.check_process(executable, expected_pid, monitoring=True)
                pid = expected_pid
            else:
                pid = self.processes().get(executable)
            if not pid or expected_pid is not None and pid != expected_pid:
                raise TerminalError("offline", "Open the selected MT5 terminal under this Windows session.")
            try:
                timeout = HEALTH_IPC_TIMEOUT if monitoring else IPC_TIMEOUT
                try:
                    initialized = self.api.initialize(str(executable), timeout=timeout)
                except UnicodeError:
                    initialized = False
                if not initialized:
                    self.check_process(executable, pid)
                    raise TerminalError("mt5_ipc_unavailable", "Could not connect to the running MT5 terminal in this session.")
                yield pid
            finally:
                self.api.shutdown()
        finally:
            self.lock.release()

    def active(self, executable, expected_data_path=None):
        terminal = self.api.terminal_info()
        if terminal is None:
            raise TerminalError("terminal_unavailable", "Could not inspect the running MT5 terminal.")
        data_path = Path(terminal.data_path).resolve()
        if (Path(terminal.path).resolve() != executable.parent
                or (expected_data_path is not None and data_path != expected_data_path)):
            raise TerminalError("terminal_mismatch", "MT5 returned a different terminal or data folder.")
        if not terminal.connected:
            raise TerminalError("disconnected", "The selected MT5 terminal is disconnected from its broker.")
        account = self.api.account_info()
        if not current_account(account):
            raise TerminalError("not_signed_in", "Sign in to the selected MT5 terminal.")
        return account, data_path

    def check_process(self, executable, pid, *, monitoring=False):
        # Roster scans already enumerate unique same-session terminals as a batch.
        # Check just this PID around each probe. History uses full checks throughout.
        if monitoring and self.processes is running_terminals:
            image = process_image(pid)
            valid = image is not None and image.resolve() == executable
        else:
            valid = self.processes().get(executable) == pid
        if not valid:
            raise TerminalError("offline", "The selected MetaTrader process closed or restarted during the read.")

    def mt4_active(self, executable, pid, expected_data_path=None):
        try:
            started = terminal_started_at(pid)
        except OSError as error:
            raise TerminalError("offline", "The selected MT4 terminal is no longer running.") from error
        paths = mt4_data_folders(executable)
        if expected_data_path is not None and expected_data_path not in paths:
            raise TerminalError("terminal_mismatch", "The registered MT4 data folder is no longer available.")
        active = []
        for path in paths:
            heartbeat = mt4_ipc_directory(path) / "account.json"
            watermark = None
            reader_version = ""
            try:
                value = read_mt4_file(heartbeat, 16_384, earliest=started)
                if isinstance(value, dict) and isinstance(value.get("readerVersion"), str):
                    reader_version = value["readerVersion"].strip()[:32]
                account = mt4_account(value, executable, path)
                watermark = mt4_watermark(value)
            except TerminalError as error:
                if error.code not in ("disconnected", "not_signed_in"):
                    raise
                account = error
            except (OSError, ValueError, OverflowError, RecursionError):
                continue
            active.append((account, path, watermark, reader_version))
        self.check_process(executable, pid)
        if not active:
            raise TerminalError("mt4_indicator_required", "Attach the read-only indicator to the signed-in MT4 terminal.")
        if len(active) != 1 or expected_data_path is not None and active[0][1] != expected_data_path:
            raise TerminalError("terminal_mismatch", "The running MT4 data folder could not be determined uniquely.")
        account, path, watermark, reader_version = active[0]
        if isinstance(account, TerminalError):
            raise account
        return account, path, started, watermark, reader_version

    def mt4_pid(self, executable):
        if not (pid := self.processes().get(executable)):
            raise TerminalError("offline", "Open the selected MT4 terminal under this Windows session.")
        return pid

    def mt4_batches(self, source, *, since=None, cancelled=None):
        """Accept one page at a time and acknowledge only after its rows have been consumed."""
        executable = registered_executable(source.terminal)
        try:
            with self.mt4_lock:
                yield from self._mt4_export(executable, source, since or 0, cancelled)
        except TerminalError:
            with self.health_lock:
                self.health.pop(executable, None)
            raise
        except (OSError, ValueError, OverflowError, RecursionError) as error:
            raise TerminalError("history_unavailable", "Invalid or incomplete MT4 history.") from error

    def _mt4_export(self, executable, source, since, cancelled):
        pid = self.mt4_pid(executable)
        fixed = isinstance(source, Source)
        expected_path = Path(source.data_path) if fixed else None
        account, data_path, started, _, version = self.mt4_active(executable, pid, expected_path)
        if fixed and not source.matches(account):
            raise TerminalError("account_mismatch", "The current MT4 account differs from this terminal's binding.")
        if version != MT4_READER_VERSION:
            raise TerminalError("mt4_reader_outdated", "Update and reattach the MT4 reader.")
        identity = mt4_identity(account)
        baseline = None

        def signature(value, counts):
            return (value["currency"], value["balance"], value["credit"], counts.get("historyCount"), counts.get("openCount"))

        def check_cancelled():
            if cancelled and cancelled():
                raise TerminalError("bridge_cancelled", "MT4 history read cancelled.")

        def check_current():
            check_cancelled()
            current, _, current_started, counts, current_version = self.mt4_active(executable, pid, data_path)
            if current_started != started:
                raise TerminalError("offline", "The selected MT4 process restarted during the read.")
            if mt4_identity(current) != identity:
                raise TerminalError("account_mismatch", "The MT4 account changed during this read.")
            if current_version != version:
                raise TerminalError("mt4_reader_outdated", "Update and reattach the MT4 reader.")
            if baseline is not None and signature(current, counts or {}) != baseline:
                raise TerminalError("history_unavailable", "The MT4 ledger changed during this read.")

        directory = mt4_ipc_directory(data_path)
        request = directory / "request.txt"
        response = directory / "snapshot.json"
        nonce = uuid4().hex
        draft = directory / ("request-" + nonce + ".tmp")
        with mt4_export_lock(directory):
            try:
                deadline = time.monotonic() + MT4_EXPORT_TIMEOUT
                closed_seen = positions_seen = scanned = closed_total = 0
                for seq in range(4096):
                    check_cancelled()
                    if time.monotonic() >= deadline:
                        raise TerminalError("history_unavailable", "The MT4 export timed out.")
                    discard_mt4_file(response)
                    mt4_request_page(draft, request, nonce, since, seq)
                    reply = mt4_wait_page(response, nonce, seq,
                                          min(deadline, time.monotonic() + MT4_HISTORY_TIMEOUT), check_current)
                    check_cancelled()
                    if reply.get("readerVersion") != version:
                        raise TerminalError("mt4_reader_outdated", "Update and reattach the MT4 reader.")
                    current = mt4_account(reply, executable, data_path)
                    if mt4_identity(current) != identity:
                        raise TerminalError("account_mismatch", "The MT4 account changed during this read.")
                    if type(reply.get("since")) is not int or reply["since"] != since or type(reply.get("last")) is not bool:
                        raise ValueError("Unexpected MT4 window or completion marker.")
                    if baseline is None:
                        baseline = signature(current, reply)
                    elif signature(current, reply) != baseline:
                        raise ValueError("MT4 page belongs to a different ledger.")

                    history_count = mt4_page_count(reply, "historyCount")
                    open_count = mt4_page_count(reply, "openCount")
                    pool_count = history_count + open_count
                    progress = mt4_page_count(reply, "scanned")
                    total = mt4_page_count(reply, "closedTotal")
                    closed, positions = mt4_page_rows(reply.get("rows"), since * 1000)
                    closed_seen += len(closed)
                    positions_seen += len(positions)
                    if (not scanned <= progress <= pool_count or (progress == scanned and (seq or pool_count))
                            or progress - scanned < len(closed) + len(positions)
                            or reply["last"] != (progress == pool_count)
                            or not closed_total <= total <= min(progress, history_count)
                            or total < closed_seen or (not since and total != closed_seen)
                            or positions_seen > max(0, progress - history_count)
                            or mt4_page_count(reply, "closedSent") != closed_seen
                            or mt4_page_count(reply, "positionsSent") != positions_seen):
                        raise ValueError("Incomplete MT4 history.")
                    scanned, closed_total = progress, total
                    last = reply["last"]
                    del reply
                    if closed:
                        yield {"table": "mt4.closed.1", "rows": closed}
                    if positions:
                        yield {"table": "positions.1", "rows": positions}
                    del closed, positions
                    if last:
                        check_current()
                        break
                else:
                    raise TerminalError("history_too_large", "The MT4 export exceeded the page limit.")
            finally:
                discard_mt4_file(draft)
                discard_mt4_file(request)
                discard_mt4_file(response)
        yield {"account": current, "historyTotal": history_count, "closedTotal": closed_total,
               "captured": int(time.time())}

    def _inspect_live(self, executable, *, expected_pid=None, monitoring=False):
        executable = registered_executable(executable)
        if terminal_platform(executable) == "mt4":
            pid = expected_pid if expected_pid is not None else self.mt4_pid(executable)
            account, data_path, _, watermark, reader_version = self.mt4_active(executable, pid)
            identity = {"login": account["login"], "server": account["server"],
                        "terminal": str(executable), "data_path": str(data_path)}
            return identity, account, watermark, reader_version
        with self.connection(executable, expected_pid, monitoring=monitoring) as pid:
            try:
                account, data_path = self.active(executable)
                payload = safe_account_payload(account)
            finally:
                self.check_process(executable, pid, monitoring=monitoring)
            identity = {**current_account(account), "terminal": str(executable), "data_path": str(data_path)}
            return identity, payload, None, None

    def identify(self, executable, *, expected_pid=None, monitoring=False):
        identity, _, _, _ = self._inspect_live(executable, expected_pid=expected_pid, monitoring=monitoring)
        return identity

    def probe_health(self, executable, pid):
        identity = None
        account = None
        watermark = None
        reader_version = None
        try:
            identity, account, watermark, reader_version = self._inspect_live(executable, expected_pid=pid, monitoring=True)
            status = "ready"
        except TerminalError as error:
            if error.code == "checking":
                return None
            status = error.code
        except (OSError, ValueError, OverflowError, RecursionError):
            status = "terminal_unavailable"
        return TerminalHealth(
            pid, time.monotonic() + HEALTH_PROBE_INTERVAL, int(time.time()),
            status, identity, account, watermark, reader_version,
        )

    def _source_health_status(self, source, sample):
        status = sample.status
        identity = sample.identity
        if isinstance(source, Source):
            if identity and Path(identity["data_path"]) != Path(source.data_path):
                status = "terminal_mismatch"
            elif identity and not source.matches(identity):
                status = "account_mismatch"
        return status

    def roster(self, sources, *, allow_stale=True, changed_accounts=None, verified_local=None):
        """Inspect terminal/account health and lightweight live balance without blocking concurrent readers."""
        sources = tuple(sources)
        try:
            running = self.processes()
        except OSError:
            running = None

        probing_elsewhere = False
        if running is not None:
            now = time.monotonic()
            with self.health_lock:
                self.health = {path: sample for path, sample in self.health.items() if running.get(path) == sample.pid}
                pending = {}
                has_unprobed = False
                for source in sources:
                    path = Path(source.terminal)
                    sample = self.health.get(path)
                    if path in running and (sample is None or sample.valid_until <= now):
                        pending[path] = sample.valid_until if sample else 0
                        if sample is None:
                            has_unprobed = True
            if pending:
                acquired = self.probe_lock.acquire(blocking=False)
                if not acquired and has_unprobed:
                    # Wait briefly only on cold start so concurrent callers share the first probe.
                    acquired = self.probe_lock.acquire(timeout=HEALTH_SCAN_BUDGET + 0.5)
                if acquired:
                    try:
                        # Re-check under health_lock after acquiring probe_lock in case another thread just refreshed.
                        started = time.monotonic()
                        with self.health_lock:
                            to_probe = {}
                            for path in pending:
                                sample = self.health.get(path)
                                if path in running and (sample is None or sample.valid_until <= started):
                                    to_probe[path] = sample.valid_until if sample else 0
                        probed = {}
                        for path in sorted(to_probe, key=to_probe.get):
                            if time.monotonic() >= started + HEALTH_SCAN_BUDGET:
                                break
                            if sample := self.probe_health(path, running[path]):
                                probed[path] = sample
                        if probed:
                            # Detect restarts and duplicate executables before publishing samples.
                            try:
                                running = self.processes()
                            except OSError:
                                running = None
                            with self.health_lock:
                                for path, sample in probed.items():
                                    if running is not None and running.get(path) == sample.pid:
                                        self.health[path] = sample
                    finally:
                        self.probe_lock.release()
                else:
                    probing_elsewhere = True

        now = time.monotonic()
        with self.health_lock:
            samples = {Path(source.terminal): self.health.get(Path(source.terminal)) for source in sources}
        result = []
        for source in sources:
            executable = Path(source.terminal)
            identity = None
            account = None
            watermark = None
            reader_version = None
            checked_at = int(time.time())
            if running is None:
                status = "terminal_unavailable"
            elif executable in running:
                sample = samples.get(executable)
                fresh = sample is not None and sample.pid == running[executable] and (
                    sample.valid_until > now
                    or (allow_stale and probing_elsewhere and sample.status == "ready" and now - sample.valid_until <= HEALTH_STALE_WINDOW)
                )
                if fresh:
                    status = self._source_health_status(source, sample)
                    # Only the desktop can replace a binding. Keep the new identity and
                    # local paths out of the old account's public roster entry.
                    if (changed_accounts is not None and status == "account_mismatch"
                            and sample.status == "ready" and sample.valid_until > now):
                        changed_accounts[source.id] = sample
                    identity = sample.identity
                    checked_at = sample.checked_at
                    if status == "ready":
                        if verified_local is not None and isinstance(source, LocalSource) and identity:
                            verified_local[source.id] = Source(id=source.id, label=source.label, **identity)
                        account = sample.account
                        watermark = sample.watermark
                    reader_version = sample.reader_version
                else:
                    status, checked_at = "checking", sample.checked_at if sample else 0
            else:
                status = "offline"
            if isinstance(source, Source):
                login, server = source.login, source.server
            elif identity:
                login, server = identity["login"], identity["server"]
            else:
                login = server = ""
            entry = {
                "id": source.id,
                "label": source.label,
                "platform": source.platform,
                "login": login,
                "server": server,
                "status": status,
                "checkedAt": checked_at,
            }
            if account is not None:
                entry["account"] = account
            if watermark:
                entry["watermark"] = watermark
            if source.platform == "mt4" and reader_version is not None:
                entry["readerVersion"] = reader_version
                if reader_version != MT4_READER_VERSION:
                    entry["readerOutdated"] = True
            result.append(entry)
        return result

    def mt5_batches(self, source, *, since=None, cancelled=None):
        """Each SDK visit is pinned to the original PID, folder, login and ledger."""
        executable = registered_executable(source.terminal)
        data_path = Path(source.data_path)
        original_pid = None
        anchor = None

        def check_account():
            if cancelled and cancelled():
                raise TerminalError("bridge_cancelled", "MT5 history read cancelled.")
            account, _ = self.active(executable, data_path)
            if not source.matches(current_account(account)):
                raise TerminalError("account_mismatch", "The current account differs from the selected account.")
            # Floating P/L changes on every tick. Only settled values must remain stable.
            if anchor is not None and anchor != (account.balance, account.credit, account.currency):
                raise HistoryReadError("history_changed")
            return account

        pages = read_history(self.api, datetime.now(timezone.utc), check_account, since=since)
        try:
            while True:
                with self.connection(executable, original_pid) as pid:
                    original_pid = pid
                    account = check_account()
                    anchor = account.balance, account.credit, account.currency
                    self.check_process(executable, pid)
                    batch = next(pages)
                    check_account()
                    self.check_process(executable, pid)
                # Never keep the SDK lock while encoding, sending, or waiting for a client.
                yield batch
                if "account" in batch:
                    return
                del batch
        except TerminalError:
            with self.health_lock:
                self.health.pop(executable, None)
            raise
        finally:
            pages.close()


def open_windows_reader():
    prevent_terminal_launch()
    import MetaTrader5

    api = SimpleNamespace(
        initialize=MetaTrader5.initialize,
        shutdown=MetaTrader5.shutdown,
        terminal_info=MetaTrader5.terminal_info,
        account_info=MetaTrader5.account_info,
        symbol_info=MetaTrader5.symbol_info,
        last_error=MetaTrader5.last_error,
        history_orders_total=MetaTrader5.history_orders_total,
        history_deals_total=MetaTrader5.history_deals_total,
        history_orders_get=MetaTrader5.history_orders_get,
        history_deals_get=MetaTrader5.history_deals_get,
        positions_get=MetaTrader5.positions_get,
    )
    return ReadOnlyTerminals(api, running_terminals)
