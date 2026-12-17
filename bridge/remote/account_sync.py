"""Read-only v2 history framing and short-lived verification cursors.

All ordering and hashing is limited to one bounded window. Large exports stream
through unchanged. A cursor contains no history and is scoped to one reader.
"""
import hashlib
import json
import secrets
import time
from collections import OrderedDict
from contextlib import closing
from dataclasses import dataclass
from threading import Event

from bridge.mt5_history import DAY_SECONDS, HISTORY_ROWS, HistoryReadError

MAX_FRAME_BYTES = 1024 * 1024
MAX_SYNC_BYTES = 256 * MAX_FRAME_BYTES
MAX_PARTS = 4094
MAX_CURSORS = 2048
TABLE_SCHEMAS = {"orders": "mt5.orders.1", "deals": "mt5.deals.1", "closed": "mt4.closed.1", "positions": "positions.1"}
SCHEMA_NAMES = {value: key for key, value in TABLE_SCHEMAS.items()}


def encode_json(data):
    return json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")


@dataclass(frozen=True, slots=True)
class SyncCursor:
    binding: str
    full_at: float
    high: int
    balance: float
    credit: float
    currency: str
    totals: tuple
    history: bytes | None
    overlap: bytes | None
    prefix: bytes | None
    positions: bytes | None

    @property
    def cut(self):
        return self.high // 1000 * 1000

    @property
    def start(self):
        return max(0, self.cut - DAY_SECONDS * 1000)


class CursorCache:
    """Bounded per-bridge metadata. Never consume another tab's baseline."""
    def __init__(self):
        self.entries = OrderedDict()

    def find(self, token, binding):
        entry = self.entries.get(token)
        if entry and entry.binding == binding and time.monotonic() - entry.full_at < DAY_SECONDS:
            self.entries.move_to_end(token)
            return entry
        return None

    def remember(self, token, entry):
        self.entries[token] = entry
        while len(self.entries) > MAX_CURSORS:
            self.entries.popitem(last=False)


def _history_time(table, row):
    # A cash movement may only have its posting time (MT4 openTime).
    return (row[3] or row[2]) if table == "closed" else row[3]


def _history_digest(tables, specs, start=0, until=None):
    digest = hashlib.sha256()
    for table, rows in tables.items():
        if table == "positions":
            continue
        digest.update(table.encode("ascii"))
        selected = []
        for row in rows:
            stamp = _history_time(table, row)
            if stamp >= start and (until is None or stamp < until):
                # A changing current tick valuation cannot rewrite an old trade.
                if table == "orders" and row[-1]:
                    row = [*row[:-1], specs[row[-1]][:2]]
                selected.append(row)
        selected.sort(key=lambda item: (_history_time(table, item), item[0]))
        digest.update(encode_json(selected))
    return digest.digest()


def _wire_table(table, rows):
    return {"schema": TABLE_SCHEMAS[table], "rows": rows}


def _split_lines(batch, seq, table, rows):
    frame = {"type": "part", "batchId": batch, "seq": seq, "table": table, **_wire_table(table, rows)}
    data = encode_json(frame) + b"\n"
    if len(data) <= MAX_FRAME_BYTES and len(rows) <= HISTORY_ROWS:
        yield data
        return
    if len(rows) <= 1:
        raise HistoryReadError("history_too_large")
    cut = len(rows) // 2
    for line in _split_lines(batch, seq, table, rows[:cut]):
        yield line
        seq += 1
    yield from _split_lines(batch, seq, table, rows[cut:])


class SyncBatch:
    """A producer yields one compact response or begin/part/end NDJSON frames."""
    def __init__(self, source, header, prior, full):
        self.source = source
        self.header = header
        self.prior = prior
        self.full = full or prior is None or not prior.start
        self.since = None if self.full else prior.start // 1000
        self.batch = header["batchId"]
        self.streamed = False
        self.seq = self.size = 0
        self.transport = hashlib.sha256()
        self.high = 0
        names = ("orders", "deals") if source.platform == "mt5" else ("closed",)
        self.tables = {key: [] for key in (*names, "positions")}
        self.counts = dict.fromkeys(self.tables, 0)
        self.cursor = None
        self.cancelled = Event()
        self.token = secrets.token_urlsafe(24)

    def records(self, terminals):
        reader = terminals.mt5_batches if self.source.platform == "mt5" else terminals.mt4_batches
        buffered = 0
        with closing(reader(self.source, since=self.since, cancelled=self.cancelled.is_set)) as pages:
            for page in pages:
                if page.get("full"):
                    self.full = True
                self.header["verifiedScope"] = "full" if self.full else "window"
                if "account" in page:
                    yield self.finish(page)
                    return
                table = SCHEMA_NAMES[page["table"]]
                rows = page["rows"]
                if not rows:
                    continue
                self.counts[table] += len(rows)
                if table != "positions":
                    for row in rows:
                        stamp = _history_time(table, row)
                        if not isinstance(stamp, int) or stamp <= 0 or not self.full and stamp < self.prior.start:
                            raise HistoryReadError("history_range")
                        self.high = max(self.high, stamp)
                if not self.streamed:
                    buffered += len(encode_json(rows))
                    if buffered <= MAX_FRAME_BYTES and max(self.counts.values()) <= HISTORY_ROWS:
                        self.tables[table].extend(rows)
                        continue
                    self.streamed = True
                    yield encode_json({"type": "begin", **self.header}) + b"\n"
                    for key, cached in self.tables.items():
                        if cached:
                            yield from self.lines(key, cached)
                            cached.clear()
                yield from self.lines(table, rows)
                del rows
        raise HistoryReadError("history_incomplete")

    def lines(self, table, rows):
        for data in _split_lines(self.batch, self.seq, table, rows):
            self.seq += 1
            self.size += len(data)
            if self.seq > MAX_PARTS or self.size > MAX_SYNC_BYTES - 2 * MAX_FRAME_BYTES:
                raise HistoryReadError("history_too_large")
            self.transport.update(hashlib.sha256(data).digest())
            yield data

    def finish(self, summary):
        account = summary["account"]
        if not self.source.matches(account):
            raise HistoryReadError("account_mismatch")
        check = {key: account[key] for key in ("currency", "balance", "credit", "equity")}
        check["floating"] = account["profit"]
        fields = ("ordersTotal", "dealsTotal") if self.source.platform == "mt5" else ("closedTotal", "historyTotal")
        check.update({field: summary[field] for field in fields})
        if "countSource" in summary:
            check["countSource"] = summary["countSource"]
        previous = self.prior
        baseline = (check["balance"], check["credit"], check["currency"], tuple(check[field] for field in fields))
        history, positions = {"mode": "replaceAll"}, {"mode": "replace"}
        high = self.high
        specs = summary.get("specs", {})
        if not self.full:
            high = max(high, previous.high)
            history = {"mode": "replaceWindow", "fromMs": previous.start, "toExclusiveMs": high + 1}
        history_hash = overlap = prefix = position_hash = None
        if not self.streamed:
            for rows in self.tables.values():
                if len({r[0] for r in rows if r[0]}) != len(rows):
                    raise HistoryReadError("duplicate_ticket")
            position_rows = self.tables["positions"]
            position_hash = hashlib.sha256(encode_json(sorted(position_rows, key=lambda r: r[0]))).digest()
            if previous and previous.positions == position_hash:
                positions = {"mode": "unchanged"}
            else:
                positions.update(_wire_table("positions", position_rows))
            digest = _history_digest(self.tables, specs)
            if self.full:
                history_hash = digest
            cut = high // 1000 * 1000
            start = max(0, cut - DAY_SECONDS * 1000)
            overlap = _history_digest(self.tables, specs, start)
            prefix = _history_digest(self.tables, specs, start, cut)
            expected = None if not previous else previous.history if self.full else previous.overlap
            if previous and digest == expected:
                if baseline != (previous.balance, previous.credit, previous.currency, previous.totals):
                    if not self.full:
                        raise HistoryReadError("history_changed")
                else:
                    history = {"mode": "unchanged"}
                    history_hash = previous.history
            if self.source.platform == "mt5" and history["mode"] == "replaceWindow" and previous.prefix is not None:
                if _history_digest(self.tables, specs, previous.start, previous.cut) == previous.prefix:
                    history["fromMs"] = previous.cut
            if history["mode"] != "unchanged":
                for table, rows in self.tables.items():
                    if table != "positions":
                        if history["mode"] == "replaceWindow":
                            rows = [r for r in rows if _history_time(table, r) >= history["fromMs"]]
                        history[table] = _wire_table(table, rows)
        self.cursor = SyncCursor(self.header["bindingRevision"],
                                 time.monotonic() if self.full else previous.full_at, high, *baseline,
                                 history_hash, overlap, prefix, position_hash)
        if not self.streamed:
            refs = {r[-1] for r in history.get("orders", {}).get("rows", []) if r[-1]}
            specs = {key: value for key, value in specs.items() if key in refs}
        tail = {"nextCursor": self.token, "capturedAtMs": int(summary["captured"] * 1000),
                "history": history, "positions": positions, "specs": {"mode": "replace", "values": specs}, "check": check}
        if self.streamed:
            line = encode_json({"type": "end", "batchId": self.batch, "parts": self.seq, "rows": self.counts,
                                "digest": self.transport.hexdigest(), **tail}) + b"\n"
            if len(line) > MAX_FRAME_BYTES:
                raise HistoryReadError("history_too_large")
            return line
        return encode_json({**self.header, **tail})
