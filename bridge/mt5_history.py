"""Read and serialize MT5 history for the bridge."""

import hashlib
import json
from datetime import datetime, timezone
from math import isfinite

TRADE_DIRECTIONS = ("buy", "sell")
ORDER_TYPES = (
    "buy", "sell", "buy_limit", "sell_limit", "buy_stop", "sell_stop",
    "buy_stop_limit", "sell_stop_limit", "close_by",
)
ORDER_STATES = (
    "started", "placed", "canceled", "partial", "filled", "rejected",
    "expired", "request_add", "request_modify", "request_cancel",
)
DEAL_TYPES = (
    "buy", "sell", "balance", "credit", "charge", "correction", "bonus",
    "commission", "commission_daily", "commission_monthly", "commission_agent_daily",
    "commission_agent_monthly", "interest", "buy_canceled", "sell_canceled",
    "dividend", "dividend_franked", "tax",
)
DEAL_ENTRIES = ("in", "out", "in/out", "out by")
EXIT_REASONS = {4: "sl", 5: "tp"}


def enum_value(values, value):
    return values[value] if 0 <= value < len(values) else str(value)


def ticket(value):
    return str(value) if value else ""


def account_payload(account):
    return {
        "login": ticket(account.login),
        "server": account.server,
        "company": account.company,
        "currency": account.currency,
        "balance": account.balance,
        "credit": account.credit,
        "equity": account.equity,
        "profit": account.profit,
        "margin": account.margin,
        "freeMargin": account.margin_free,
    }


def current_account(account):
    if account and account.login and account.server.strip():
        return {"login": str(account.login), "server": account.server}
    return None


class HistoryReadError(Exception):
    """Only expose the failing operation and numeric diagnostics to the paired client."""

    def __init__(self, stage, **details):
        super().__init__(stage)
        self.details = {"stage": stage, **details}



HISTORY_ROWS = 2000
DAY_SECONDS = 86400


def optional_price(value):
    return value if isinstance(value, (int, float)) and isfinite(value) and value > 0 else None


def read_symbol_specs(mt5, orders, known=None):
    """Inspect each traded symbol at most once per batch, without selecting hidden symbols."""
    specs = known if known is not None else {}
    for symbol in {o.symbol for o in orders if o.symbol and o.state in (3, 4)} - specs.keys():
        if len(specs) >= 4096:
            raise HistoryReadError("history_too_large")
        specs[symbol] = None
        try:
            info = mt5.symbol_info(symbol)
        except (OSError, SystemError, ValueError, OverflowError):
            continue
        if info is not None:
            values = [optional_price(v) for v in (
                info.point, info.trade_tick_size, info.trade_tick_value_profit, info.trade_tick_value_loss,
            )]
            explicit = info.trade_exemode in (0, 1)
            ref = hashlib.sha256(json.dumps([symbol, *values, explicit]).encode("utf-8")).hexdigest()[:24]
            specs[symbol] = (ref, values, explicit)
    return specs


def event_ms(row, table):
    # MT5 filters historical orders by completion, not placement.
    if table == "orders":
        return getattr(row, "time_done_msc", 0) or getattr(row, "time_done", 0) * 1000
    return getattr(row, "time_msc", 0) or row.time * 1000


def mt5_order(row, specs):
    spec = specs.get(row.symbol)
    # Request / Instant execution with a user-specified price. Server events
    # and market orders without an explicit request must not imply zero slippage.
    explicit = spec and spec[2] and row.type in (0, 1) and row.reason in (0, 1, 2, 3)
    return [
        ticket(row.ticket), ticket(row.position_id), row.time_setup_msc or row.time_setup * 1000,
        event_ms(row, "orders"), row.symbol, enum_value(ORDER_TYPES, row.type), enum_value(ORDER_STATES, row.state),
        row.volume_initial, row.price_open, optional_price(row.price_stoplimit),
        optional_price(row.price_open) if explicit else None, EXIT_REASONS.get(row.reason, ""),
        ticket(row.magic), row.comment, spec[0] if spec else None,
    ]


def mt5_deal(row):
    return [
        ticket(row.ticket), ticket(row.order), ticket(row.position_id), event_ms(row, "deals"), row.symbol,
        enum_value(DEAL_TYPES, row.type), enum_value(DEAL_ENTRIES, row.entry), row.volume, row.price,
        row.profit, row.commission, row.swap, row.fee, ticket(row.magic), row.comment,
    ]


def mt5_position(row):
    return [
        ticket(row.ticket), ticket(row.identifier), row.time_msc or row.time * 1000, row.symbol,
        enum_value(TRADE_DIRECTIONS, row.type), row.volume, row.price_open, row.price_current, row.profit,
        None, row.swap, ticket(row.magic), row.comment,
    ]


def _range_dates(lo, hi):
    # Internal intervals are half open. The SDK accepts inclusive whole seconds.
    return datetime.fromtimestamp(lo, timezone.utc), datetime.fromtimestamp(hi - 1, timezone.utc)


def _verify_zero_page(query, table, method, rows, lo, hi):
    """Re-query a contradictory zero count with independent, disjoint boundaries."""
    if hi <= lo + 1:
        raise HistoryReadError(table, expected=0, received=len(rows))
    remaining = {row.ticket: row for row in rows}
    split = max(lo + 1, min(hi - 1, event_ms(rows[len(rows) // 2], table) // 1000))
    for a, b in ((lo, split), (split, hi)):
        for other in query(table, method, *_range_dates(a, b)):
            if not a <= event_ms(other, table) // 1000 < b or remaining.pop(other.ticket, None) != other:
                raise HistoryReadError(table, expected=0, received=len(rows))
    if remaining:
        raise HistoryReadError(table, expected=0, received=len(rows))


def _history_pages(query, table, method, count_method, start, stop, total):
    """Use counts as a sizing hint only. Never assume a zero count means an empty interval."""
    # Some installations report zero for all history_orders_total calls. Avoid
    # a single epoch-to-now allocation even when no usable metadata exists.
    if not total:
        edges = [stop]
        width = 7 * DAY_SECONDS
        while edges[-1] > start:
            edges.append(max(start, edges[-1] - width))
            width *= 2
        pending = [(lo, hi, None) for hi, lo in zip(edges, edges[1:])]
    else:
        pending = [(start, stop, total if start == 0 else None)]
    while pending:
        lo, hi, hint = pending.pop()
        bounds = _range_dates(lo, hi)
        if hint is None:
            hint = query(table + "_total", count_method, *bounds, count=True)
        rows = None if hint > HISTORY_ROWS else query(table, method, *bounds)
        if rows is None or len(rows) > HISTORY_ROWS:
            del rows
            if hi <= lo + 1:
                raise HistoryReadError("history_too_large")
            middle = (lo + hi) // 2
            pending.extend(((middle, hi, None), (lo, middle, None)))
            continue
        if hint and hint != len(rows):
            raise HistoryReadError(table, expected=hint, received=len(rows))
        if rows:
            ids = {row.ticket for row in rows}
            if (len(ids) != len(rows) or not all(ids)
                    or any(not lo <= event_ms(row, table) // 1000 < hi for row in rows)):
                raise HistoryReadError(table)
            if not total or not hint:
                _verify_zero_page(query, table, method, rows, lo, hi)
            yield rows
            del rows


def read_history(mt5, now, check, *, since=None):
    """Yield bounded pages. The caller attaches to the same process for each next()."""
    def query(stage, method, *args, count=False):
        try:
            value = method(*args)
        except (OSError, ValueError, OverflowError, SystemError) as exc:
            raise HistoryReadError(stage) from exc
        failed = (type(value) is not int or value < 0) if count else value is None
        details = {}
        if failed:
            # account_info() and terminal_info() overwrite this thread's SDK error.
            try:
                code = mt5.last_error()[0]
                if type(code) is int and code < 0:
                    details["sdkCode"] = code
            except (AttributeError, IndexError, TypeError, OSError, ValueError, SystemError):
                pass
        if check:
            check()
        if failed:
            raise HistoryReadError(stage, **details)
        return value

    stop = int(now.timestamp()) + DAY_SECONDS + 1
    sides = (
        ("orders", mt5.history_orders_get, mt5.history_orders_total),
        ("deals", mt5.history_deals_get, mt5.history_deals_total),
    )

    def totals():
        return {name: query(name + "_total", count, *_range_dates(0, stop), count=True)
                for name, _, count in sides}

    before = totals()
    # A zero total cannot establish the size of a subrange. Cover the entire
    # history so an empty overlap cannot hide a contradictory terminal count.
    full = since is None or not all(before.values())
    counts, provenance = {}, {}
    specs = {}
    for table, method, count in sides:
        total = before[table]
        size = 0
        for rows in _history_pages(query, table, method, count, 0 if full else since, stop, total):
            size += len(rows)
            if table == "orders":
                read_symbol_specs(mt5, rows, specs)
                data = [mt5_order(row, specs) for row in rows]
            else:
                data = [mt5_deal(row) for row in rows]
            del rows
            yield {"table": f"mt5.{table}.1", "rows": data, "full": full}
            del data
        if total and (size > total or full and size != total):
            raise HistoryReadError(table, expected=total, received=size)
        counts[table + "Total"] = total or size
        provenance[table] = "verifiedRanges" if not total and size else "terminal"
    positions = query("positions", mt5.positions_get)
    for offset in range(0, len(positions), HISTORY_ROWS):
        yield {"table": "positions.1", "rows": [mt5_position(p) for p in positions[offset:offset + HISTORY_ROWS]],
               "full": full}
    del positions
    if totals() != before:
        raise HistoryReadError("history_changed")
    yield {"account": account_payload(check()), "specs": {s[0]: s[1] for s in specs.values() if s},
           "captured": int(now.timestamp()), "countSource": provenance, "full": full, **counts}
