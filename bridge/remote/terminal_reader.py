"""Read MT4 accounts through the chart indicator and MT5 through the query API."""

import json
import math
import os
import re
import time
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from threading import Lock
from types import SimpleNamespace
from uuid import NAMESPACE_URL, uuid4, uuid5

from bridge.branding import BRIDGE_FILE_STEM
from bridge.mt5_history import account_payload, current_account, read_history, snapshot_payload, timestamp
from bridge.remote.windows_terminals import prevent_terminal_launch, running_terminals, terminal_started_at


SOURCE_ID = re.compile(r"[a-z0-9][a-z0-9_-]{0,31}")
IPC_TIMEOUT = 4000
HEALTH_PROBE_INTERVAL = 12
ACCOUNT_CACHE_AGE = 4
HEALTH_IPC_TIMEOUT = 800
HEALTH_SCAN_BUDGET = 0.75
MT4_ACCOUNT_MAX_AGE = 8
MT4_HISTORY_TIMEOUT = 10
MT4_MAX_SNAPSHOT_BYTES = 32 * 1024 * 1024
MT4_DATETIME = re.compile(r"\d{4}\.\d{2}\.\d{2} \d{2}:\d{2}:\d{2}")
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
                and account["server"].strip().casefold() == self.server.strip().casefold())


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


def mt5_watermark(api, now):
    total_fn = getattr(api, "history_deals_total", None)
    if not callable(total_fn):
        return None
    try:
        start = datetime(1970, 1, 1, tzinfo=timezone.utc)
        count = total_fn(start, now + timedelta(days=1))
        if type(count) is int and count >= 0:
            return {"historyCount": count}
    except (OSError, ValueError, TypeError):
        pass
    return None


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
    if any(type(account.get(field)) not in (int, float) or not math.isfinite(account[field]) for field in amounts):
        raise ValueError("Invalid MT4 account balances.")
    return {field: account[field] for field in ("login", "server", "company", "currency", *amounts)}


def mt4_identity(account):
    return account["login"], account["server"].strip().casefold()


def mt4_orders(value):
    if not isinstance(value, list):
        raise ValueError("Invalid MT4 order history.")
    text_fields = ("ticket", "openTime", "closeTime", "symbol", "magic", "comment")
    number_fields = ("volume", "openPrice", "closePrice", "profit", "commission", "swap")
    tickets = set()
    result = []
    for order in value:
        if not isinstance(order, dict) or type(order.get("type")) is not int or order["type"] not in (0, 1, 6, 7):
            raise ValueError("Invalid MT4 order type.")
        if any(not isinstance(order.get(field), str) or len(order[field]) > 1024 for field in text_fields):
            raise ValueError("Invalid MT4 order details.")
        if (not re.fullmatch(r"[1-9][0-9]{0,18}", order["ticket"]) or order["ticket"] in tickets
                or not MT4_DATETIME.fullmatch(order["openTime"])
                or (order["closeTime"] and not MT4_DATETIME.fullmatch(order["closeTime"]))):
            raise ValueError("Invalid or duplicate MT4 order.")
        if any(type(order.get(field)) not in (int, float) or not math.isfinite(order[field]) for field in number_fields):
            raise ValueError("Invalid MT4 order values.")
        if order["type"] in (0, 1) and (not order["symbol"].strip() or order["volume"] <= 0):
            raise ValueError("Invalid MT4 trade symbol or volume.")
        tickets.add(order["ticket"])
        result.append({field: order[field] for field in ("type", *text_fields, *number_fields)})
    return result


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
        self.health = {}

    @contextmanager
    def connection(self, executable, expected_pid=None, *, monitoring=False):
        if not self.lock.acquire(blocking=not monitoring):
            raise TerminalError("checking", "The MT5 reader is busy.")
        try:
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

    def check_process(self, executable, pid):
        if self.processes().get(executable) != pid:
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
            try:
                value = read_mt4_file(heartbeat, 16_384, earliest=started)
                account = mt4_account(value, executable, path)
                watermark = mt4_watermark(value)
            except TerminalError as error:
                if error.code not in ("disconnected", "not_signed_in"):
                    raise
                account = error
            except (OSError, ValueError, OverflowError, RecursionError):
                continue
            active.append((account, path, watermark))
        self.check_process(executable, pid)
        if not active:
            raise TerminalError("mt4_indicator_required", "Attach the read-only indicator to the signed-in MT4 terminal.")
        if len(active) != 1 or expected_data_path is not None and active[0][1] != expected_data_path:
            raise TerminalError("terminal_mismatch", "The running MT4 data folder could not be determined uniquely.")
        account, path, watermark = active[0]
        if isinstance(account, TerminalError):
            raise account
        return account, path, started, watermark

    def mt4_pid(self, executable):
        if not (pid := self.processes().get(executable)):
            raise TerminalError("offline", "Open the selected MT4 terminal under this Windows session.")
        return pid

    def mt4_snapshot(self, executable, source):
        with self.mt4_lock:
            pid = self.mt4_pid(executable)
            fixed = isinstance(source, Source)
            expected_path = Path(source.data_path) if fixed else None
            account, data_path, started, _ = self.mt4_active(executable, pid, expected_path)
            if fixed and not source.matches(account):
                raise TerminalError("account_mismatch", "The current MT4 account differs from this terminal's binding.")
            identity = mt4_identity(account)

            def check_current_account():
                current, _, current_started, _ = self.mt4_active(executable, pid, data_path)
                if current_started != started:
                    raise TerminalError("offline", "The selected MT4 process restarted during the read.")
                if mt4_identity(current) != identity:
                    raise TerminalError("account_mismatch", "The MT4 account changed while reading history.")

            directory = mt4_ipc_directory(data_path)
            request_file = directory / "request.txt"
            response_file = directory / "snapshot.json"
            nonce = uuid4().hex
            temporary = directory / ("request-" + nonce + ".tmp")
            with mt4_export_lock(directory):
                try:
                    discard_mt4_file(response_file)
                    with temporary.open("x", encoding="ascii") as request:
                        request.write(nonce)
                    for attempt in range(4):
                        try:
                            temporary.replace(request_file)
                            break
                        except PermissionError:
                            if attempt == 3:
                                raise
                            time.sleep(0.05)
                    waiting_since = time.monotonic()
                    next_account_check = waiting_since + 1
                    deadline = waiting_since + MT4_HISTORY_TIMEOUT
                    last_stat = None
                    while time.monotonic() < deadline:
                        if time.monotonic() >= next_account_check:
                            check_current_account()
                            next_account_check = time.monotonic() + 1
                        reply = None
                        try:
                            stat = response_file.stat()
                            stamp = (stat.st_mtime_ns, stat.st_size)
                            if stamp != last_stat:
                                reply = read_mt4_file(response_file, MT4_MAX_SNAPSHOT_BYTES)
                                last_stat = stamp
                        except (FileNotFoundError, PermissionError):
                            reply = None
                        if isinstance(reply, dict) and reply.get("nonce") == nonce:
                            break
                        time.sleep(0.05)
                    else:
                        check_current_account()
                        raise TerminalError("history_unavailable", "The MT4 indicator did not finish returning history.")
                    reply_account = mt4_account(reply, executable, data_path)
                    orders = mt4_orders(reply.get("orders"))
                    check_current_account()
                    if mt4_identity(reply_account) != identity:
                        raise TerminalError("account_mismatch", "The MT4 account changed while reading history.")
                    captured = time.time()
                    return "ready", {"captured": int(captured), "snapshot": {
                        "format": "metatrader-analyzer-snapshot", "version": 1, "platform": "mt4",
                        "capturedAt": timestamp(captured), "account": reply_account, "orders": orders,
                    }}
                finally:
                    discard_mt4_file(temporary)
                    discard_mt4_file(request_file)
                    discard_mt4_file(response_file)

    def _inspect_live(self, executable, *, expected_pid=None, monitoring=False):
        executable = registered_executable(executable)
        if terminal_platform(executable) == "mt4":
            pid = expected_pid if expected_pid is not None else self.mt4_pid(executable)
            account, data_path, _, watermark = self.mt4_active(executable, pid)
            identity = {"login": account["login"], "server": account["server"],
                        "terminal": str(executable), "data_path": str(data_path)}
            return identity, account, watermark
        with self.connection(executable, expected_pid, monitoring=monitoring) as pid:
            try:
                account, data_path = self.active(executable)
                payload = safe_account_payload(account)
                watermark = mt5_watermark(self.api, datetime.now(timezone.utc)) if payload is not None else None
            finally:
                self.check_process(executable, pid)
            identity = {**current_account(account), "terminal": str(executable), "data_path": str(data_path)}
            return identity, payload, watermark

    def identify(self, executable, *, expected_pid=None, monitoring=False):
        identity, _, _ = self._inspect_live(executable, expected_pid=expected_pid, monitoring=monitoring)
        return identity

    def probe_health(self, executable, pid):
        identity = None
        account = None
        watermark = None
        try:
            identity, account, watermark = self._inspect_live(executable, expected_pid=pid, monitoring=True)
            status = "ready"
        except TerminalError as error:
            if error.code == "checking":
                return None
            status = error.code
        except (OSError, ValueError, OverflowError, RecursionError):
            status = "terminal_unavailable"
        return TerminalHealth(
            pid, time.monotonic() + HEALTH_PROBE_INTERVAL, int(time.time()),
            status, identity, account, watermark,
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

    def account(self, source):
        """Read lightweight live account metrics without history or open positions."""
        try:
            executable = registered_executable(source.terminal)
            running = self.processes()
            pid = running.get(executable)
            if not pid:
                return "offline", None
            now_mono = time.monotonic()
            with self.health_lock:
                sample = self.health.get(executable)
                if (sample is not None and sample.pid == pid and sample.status == "ready"
                        and sample.account is not None
                        and sample.valid_until - now_mono >= HEALTH_PROBE_INTERVAL - ACCOUNT_CACHE_AGE):
                    status = self._source_health_status(source, sample)
                    if status != "ready":
                        return status, None
                    return "ready", {
                        "captured": sample.checked_at,
                        "account": sample.account,
                        **({"watermark": sample.watermark} if sample.watermark else {}),
                    }
            identity, payload, watermark = self._inspect_live(executable, expected_pid=pid, monitoring=False)
            captured = int(time.time())
            sample = TerminalHealth(
                pid, time.monotonic() + HEALTH_PROBE_INTERVAL, captured, "ready", identity, payload, watermark,
            )
            with self.health_lock:
                self.health[executable] = sample
            status = self._source_health_status(source, sample)
            if status != "ready":
                return status, None
            if payload is None:
                return "terminal_unavailable", None
            return "ready", {
                "captured": captured,
                "account": payload,
                **({"watermark": watermark} if watermark else {}),
            }
        except TerminalError as error:
            with self.health_lock:
                self.health.pop(Path(source.terminal), None)
            return error.code, None
        except (OSError, ValueError, OverflowError, RecursionError):
            return "terminal_unavailable", None

    def accounts(self, sources):
        """Batch-read lightweight live account metrics for multiple sources in one call."""
        sources = tuple(sources)
        with self.health_lock:
            try:
                running = self.processes()
            except OSError:
                running = None
            if running is not None:
                self.health = {path: sample for path, sample in self.health.items() if running.get(path) == sample.pid}
                now = time.monotonic()
                pending = {}
                for source in sources:
                    path = Path(source.terminal)
                    sample = self.health.get(path)
                    stale = sample is None or sample.valid_until <= now or (
                        sample.status == "ready" and sample.account is None
                    )
                    if path in running and stale:
                        pending[path] = sample.valid_until if sample else 0
                for path in sorted(pending, key=pending.get):
                    if time.monotonic() >= now + HEALTH_SCAN_BUDGET:
                        break
                    if sample := self.probe_health(path, running[path]):
                        self.health[path] = sample
            now = time.monotonic()
            items = []
            for source in sources:
                executable = Path(source.terminal)
                if running is None:
                    status, captured, account, watermark = "terminal_unavailable", int(time.time()), None, None
                elif executable in running:
                    sample = self.health.get(executable)
                    if sample and sample.valid_until > now:
                        status = self._source_health_status(source, sample)
                        captured = sample.checked_at
                        account = sample.account if status == "ready" else None
                        watermark = sample.watermark if status == "ready" else None
                    else:
                        status, captured, account, watermark = "checking", sample.checked_at if sample else 0, None, None
                else:
                    status, captured, account, watermark = "offline", int(time.time()), None, None
                entry = {
                    "id": source.id,
                    "platform": source.platform,
                    "status": status,
                    "captured": captured,
                    "account": account,
                }
                if watermark:
                    entry["watermark"] = watermark
                items.append(entry)
        return items

    def roster(self, sources):
        """Inspect terminal/account identity without requesting any trading history."""
        sources = tuple(sources)
        with self.health_lock:
            try:
                running = self.processes()
            except OSError:
                running = None
            if running is not None:
                self.health = {path: sample for path, sample in self.health.items() if running.get(path) == sample.pid}
                now = time.monotonic()
                pending = {}
                for source in sources:
                    path = Path(source.terminal)
                    sample = self.health.get(path)
                    if path in running and (sample is None or sample.valid_until <= now):
                        pending[path] = sample.valid_until if sample else 0
                # Refresh untested and oldest terminals first. One slow IPC call
                # can extend this budget only by the short health probe timeout.
                for path in sorted(pending, key=pending.get):
                    if time.monotonic() >= now + HEALTH_SCAN_BUDGET:
                        break
                    if sample := self.probe_health(path, running[path]):
                        self.health[path] = sample
            now = time.monotonic()
            result = []
            for source in sources:
                executable = Path(source.terminal)
                identity = None
                checked_at = int(time.time())
                if running is None:
                    status = "terminal_unavailable"
                elif executable in running:
                    sample = self.health.get(executable)
                    if sample and sample.valid_until > now:
                        status, identity, checked_at = sample.status, sample.identity, sample.checked_at
                    else:
                        status, checked_at = "checking", sample.checked_at if sample else 0
                else:
                    status = "offline"
                if isinstance(source, Source):
                    login, server = source.login, source.server
                    if identity and Path(identity["data_path"]) != Path(source.data_path):
                        status = "terminal_mismatch"
                    elif identity and not source.matches(identity):
                        status = "account_mismatch"
                elif identity:
                    login, server = identity["login"], identity["server"]
                else:
                    login = server = ""
                result.append({"id": source.id, "label": source.label, "platform": source.platform,
                               "login": login, "server": server, "status": status, "checkedAt": checked_at})
        return result

    def snapshot(self, source):
        try:
            executable = registered_executable(source.terminal)
            if source.platform == "mt4":
                return self.mt4_snapshot(executable, source)
            fixed = isinstance(source, Source)
            expected_path = Path(source.data_path) if fixed else None

            with self.connection(executable) as pid:
                account, data_path = self.active(executable, expected_path)
                identity = current_account(account)
                if fixed and not source.matches(identity):
                    raise TerminalError("account_mismatch", "The current MT5 account differs from this terminal's binding.")

                def check_account():
                    account, _ = self.active(executable, data_path)
                    if current_account(account) != identity:
                        raise TerminalError("account_mismatch", "The MT5 account changed during this read.")
                    return account

                self.check_process(executable, pid)
                now = datetime.now(timezone.utc)
                rows = read_history(self.api, now, check_account)
                account = check_account()
                self.check_process(executable, pid)
                if rows is None:
                    return "history_unavailable", None
                captured = now.timestamp()
                return "ready", {
                    "captured": int(captured), "snapshot": snapshot_payload(account, *rows, captured),
                }
        except TerminalError as error:
            if error.code != "history_unavailable":
                with self.health_lock:
                    self.health.pop(Path(source.terminal), None)
            return error.code, None
        except (OSError, ValueError, OverflowError, RecursionError):
            return "history_unavailable", None


def open_windows_reader():
    prevent_terminal_launch()
    import MetaTrader5

    api = SimpleNamespace(
        initialize=MetaTrader5.initialize,
        shutdown=MetaTrader5.shutdown,
        terminal_info=MetaTrader5.terminal_info,
        account_info=MetaTrader5.account_info,
        history_orders_get=MetaTrader5.history_orders_get,
        history_deals_get=MetaTrader5.history_deals_get,
        history_deals_total=getattr(MetaTrader5, "history_deals_total", None),
        positions_get=MetaTrader5.positions_get,
    )
    return ReadOnlyTerminals(api, running_terminals)
