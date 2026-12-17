"""Read and serialize MT5 history for the bridge."""

from datetime import datetime, timedelta, timezone
from math import isfinite
from time import gmtime, strftime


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


def timestamp(value):
    return strftime("%Y.%m.%d %H:%M:%S", gmtime(value))


def report_table(columns, rows):
    return {"columns": columns.split("|"), "rows": rows}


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


def _positive_or_zero(value):
    return value if isinstance(value, (int, float)) and isfinite(value) and value > 0 else 0


def read_symbol_specs(mt5, orders):
    """Read each instrument once, without adding unavailable symbols to Market Watch."""
    specs = {}
    for symbol in {order.symbol for order in orders if order.symbol and order.state in (3, 4)}:
        try:
            info = mt5.symbol_info(symbol)
        except (OSError, SystemError, ValueError, OverflowError):
            continue
        if info is None:
            continue
        values = (info.point, info.trade_tick_size, info.trade_tick_value_profit, info.trade_tick_value_loss)
        specs[symbol] = (
            *map(_positive_or_zero, values),
            info.trade_exemode in (0, 1),  # Request and Instant require a requested price.
        )
    return specs


def execution_fields(order, specs):
    point, tick, profit, loss, requested = specs.get(order.symbol, (0, 0, 0, 0, False))
    reason = EXIT_REASONS.get(order.reason, "")
    # Only client, mobile, web or EA requests have a user-specified price.
    # Stop-outs and other server operations must not manufacture zero slippage.
    user_request = requested and order.type in (0, 1) and order.reason in (0, 1, 2, 3)
    request = _positive_or_zero(order.price_open) if user_request else 0
    return reason, _positive_or_zero(order.price_stoplimit), request, point, tick, profit, loss


def snapshot_payload(account, orders, deals, positions, captured_at, *, since=None, specs=None):
    specs = specs or {}
    order_types = ORDER_TYPES
    order_states = ORDER_STATES
    deal_types = DEAL_TYPES
    deal_entries = DEAL_ENTRIES
    trade_dirs = TRADE_DIRECTIONS
    n_order_types = len(order_types)
    n_order_states = len(order_states)
    n_deal_types = len(deal_types)
    n_deal_entries = len(deal_entries)
    n_trade_dirs = len(trade_dirs)
    fmt = timestamp
    payload = {
        "format": "metatrader-analyzer-snapshot",
        "version": 2,
        "platform": "mt5",
        "mode": "delta" if since is not None else "full",
        "capturedAt": fmt(captured_at),
        "account": account_payload(account),
        "tables": {
            "orders": report_table(
                "Ticket|Position ID|Time|Time MSC|Symbol|Type|Volume|Price|State|Magic|Comment|"
                "Reason|Stop Limit|Request Price|Point|Tick Size|Tick Value Profit|Tick Value Loss",
                [[
                    str(row.ticket) if row.ticket else "",
                    str(row.position_id) if row.position_id else "",
                    fmt(row.time_setup),
                    row.time_setup_msc, row.symbol,
                    order_types[row.type] if 0 <= row.type < n_order_types else str(row.type),
                    row.volume_initial, row.price_open,
                    order_states[row.state] if 0 <= row.state < n_order_states else str(row.state),
                    str(row.magic) if row.magic else "", row.comment, *execution_fields(row, specs),
                ] for row in orders],
            ),
            "deals": report_table(
                "Ticket|Order|Position ID|Time|Time MSC|Symbol|Type|Entry|Volume|Price|Profit|Commission|Swap|Fee|Magic|Comment",
                [[
                    str(row.ticket) if row.ticket else "",
                    str(row.order) if row.order else "",
                    str(row.position_id) if row.position_id else "",
                    fmt(row.time), row.time_msc, row.symbol,
                    deal_types[row.type] if 0 <= row.type < n_deal_types else str(row.type),
                    deal_entries[row.entry] if 0 <= row.entry < n_deal_entries else str(row.entry),
                    row.volume, row.price, row.profit, row.commission, row.swap, row.fee,
                    str(row.magic) if row.magic else "", row.comment,
                ] for row in deals],
            ),
            "positions": report_table(
                "Ticket|Position ID|Time|Time MSC|Symbol|Type|Volume|Price|Market Price|Profit|Swap|Magic|Comment",
                [[
                    str(row.ticket) if row.ticket else "",
                    str(row.identifier) if row.identifier else "",
                    fmt(row.time), row.time_msc, row.symbol,
                    trade_dirs[row.type] if 0 <= row.type < n_trade_dirs else str(row.type),
                    row.volume, row.price_open, row.price_current, row.profit, row.swap,
                    str(row.magic) if row.magic else "", row.comment,
                ] for row in positions],
            ),
        },
    }
    if since is not None:
        payload["since"] = since
    return payload


def account_identity(account):
    return (account.login, account.server.strip().lower()) if account else None


def current_account(account):
    if account and account.login and account.server.strip():
        return {"login": str(account.login), "server": account.server}
    return None


class HistoryReadError(Exception):
    """Only expose the failing operation and numeric diagnostics to the paired client."""

    def __init__(self, stage, **details):
        super().__init__(stage)
        self.details = {"stage": stage, **details}


def read_history(mt5, now, check=None, *, since=None):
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

    epoch = datetime(1970, 1, 1, tzinfo=timezone.utc)
    start = datetime.fromtimestamp(since, timezone.utc) if since is not None else epoch
    # Include the current trading day on terminals using a different server clock.
    until = now + timedelta(days=1)
    orders = query("orders", mt5.history_orders_get, start, until)
    deals = query("deals", mt5.history_deals_get, start, until)
    positions = query("positions", mt5.positions_get)
    # Count the entire available history even when only returning the overlap.
    order_count = query("orders_total", mt5.history_orders_total, epoch, until, count=True)
    deal_count = query("deals_total", mt5.history_deals_total, epoch, until, count=True)
    for stage, rows, total in (("orders", orders, order_count), ("deals", deals, deal_count)):
        if len(rows) > total or (since is None and len(rows) != total):
            raise HistoryReadError(stage, expected=total, received=len(rows))
    return (orders, deals, positions), {"ordersTotal": order_count, "dealsTotal": deal_count}
