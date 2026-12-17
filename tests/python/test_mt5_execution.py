"""Optional MT5 execution metadata must never place an order or select hidden symbols."""
import unittest
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from bridge.mt5_history import HistoryReadError, read_history, read_symbol_specs, mt5_order
from bridge.remote import terminal_reader


def order(kind, *, reason=3, symbol="XAUUSD"):
    return SimpleNamespace(
        ticket=101, position_id=77, time_done=1700000000, time_done_msc=0, time_setup=1700000000, time_setup_msc=1700000000000,
        symbol=symbol, type=kind, volume_initial=1, price_open=2000, state=4,
        magic=9, comment="EA", price_stoplimit=1999 if kind == 6 else 0, reason=reason,
    )


def specs(mode):
    return SimpleNamespace(
        point=0.01, trade_tick_size=0.05, trade_tick_value_profit=5,
        trade_tick_value_loss=5.1, trade_exemode=mode,
    )


def sample_account():
    return SimpleNamespace(
        login=1, server="Demo", company="", currency="USD", balance=1000, credit=0,
        equity=1000, profit=0, margin=0, margin_free=1000,
    )


def serialized(orders, lookup):
    columns = ("Ticket", "Position", "Opened", "Done", "Symbol", "Type", "State", "Volume",
               "Price", "Stop Limit", "Request Price", "Reason", "Magic", "Comment", "Spec")
    rows = [dict(zip(columns, mt5_order(row, lookup), strict=True)) for row in orders]
    for row in rows:
        spec = lookup.get(row["Symbol"])
        values = spec[1] if spec else [None] * 4
        row.update(zip(("Point", "Tick Size", "Tick Value Profit", "Tick Value Loss"), values, strict=True))
    return rows


class TestExecution(unittest.TestCase):
    def test_zero_total_requires_matching_tickets_across_independent_windows(self):
        now = datetime(2026, 12, 17, tzinfo=timezone.utc)
        start = 1700000000
        rows = [order(4) for _ in range(12769)]
        for i, row in enumerate(rows):
            row.ticket, row.time_done = i + 1, start + i
        sdk = Mock()
        sdk.symbol_info.return_value = specs(2)
        sdk.history_orders_total.return_value = sdk.history_deals_total.return_value = 0
        sdk.history_deals_get.return_value = sdk.positions_get.return_value = ()

        def select(first, last):
            lo, hi = int(first.timestamp()) - start, int(last.timestamp()) - start
            return tuple(rows[max(0, lo):max(0, hi + 1)])

        sdk.history_orders_get.side_effect = select
        for since in (None, start + 12000):
            check = Mock(side_effect=sample_account)
            pages = list(read_history(sdk, now, check, since=since))
            self.assertEqual(pages[-1]["ordersTotal"], 12769)
            self.assertEqual(pages[-1]["countSource"]["orders"], "verifiedRanges")
            self.assertTrue(pages[-1]["full"])
            self.assertTrue(all(len(page["rows"]) <= 2000 for page in pages[:-1]))
            self.assertEqual([r[0] for page in pages[:-1] for r in page["rows"]], [str(r.ticket) for r in rows])
            self.assertGreaterEqual(check.call_count, 7)

        def dropped_record(first, last):
            selected = select(first, last)
            if 0 < len(selected) < 1000:
                return selected[:-1]
            return selected

        sdk.history_orders_get.side_effect = dropped_record
        with self.assertRaises(HistoryReadError):
            list(read_history(sdk, now, sample_account))
        sdk.history_orders_total.side_effect = lambda a, b: max(0, len(select(a, b)) - 1)
        sdk.history_orders_get.side_effect = select
        with self.assertRaises(HistoryReadError):
            list(read_history(sdk, now, sample_account))

    def test_zero_counts_disagreeing_on_content_or_missing_tickets_fail_closed(self):
        now = datetime(2026, 12, 17, tzinfo=timezone.utc)
        sdk = Mock()
        sdk.history_orders_total.return_value = sdk.history_deals_total.return_value = 0
        orders = (order(4), order(5))
        orders[1].ticket = 102
        orders[1].time_done += 1
        sdk.history_deals_get.return_value = sdk.positions_get.return_value = ()
        sdk.symbol_info.return_value = None
        for replacement in ((), (order(5),), orders[1:]):
            def inconsistent(first, last):
                selected = tuple(r for r in orders if first.timestamp() <= r.time_done <= last.timestamp())
                return replacement if selected == orders[:1] else selected

            sdk.history_orders_get.side_effect = inconsistent
            with self.assertRaises(HistoryReadError) as error:
                list(read_history(sdk, now, sample_account))
            self.assertEqual(error.exception.details, {"stage": "orders", "expected": 0, "received": 2})

    def test_windows_reader_exposes_read_only_symbol_details_inside_session(self):
        sdk = Mock()
        terminal = Path.cwd() / "terminal64.exe"
        source = terminal_reader.Source("test", "Test", "1", "Demo", str(terminal), str(terminal.parent))
        sdk.terminal_info.return_value = SimpleNamespace(
            path=str(terminal.parent), data_path=str(terminal.parent), connected=True,
        )
        sdk.account_info.return_value = sample_account()
        sdk.history_orders_total.return_value = 1
        sdk.history_orders_get.return_value = (order(4),)
        sdk.history_deals_total.return_value = 0
        sdk.history_deals_get.return_value = sdk.positions_get.return_value = ()
        sdk.symbol_info.return_value = specs(2)
        with (patch.dict("sys.modules", {"MetaTrader5": sdk}),
              patch.object(terminal_reader, "prevent_terminal_launch"),
              patch.object(terminal_reader, "running_terminals", return_value={terminal: 123})):
            reader = terminal_reader.open_windows_reader()
            page, summary = reader.mt5_batches(source)
        self.assertFalse(hasattr(reader.api, "order_send"))
        sdk.symbol_info.assert_called_once_with("XAUUSD")
        calls = [call[0] for call in sdk.method_calls]
        self.assertLess(calls.index("symbol_info"), calls.index("shutdown"))
        self.assertEqual(page["table"], "mt5.orders.1")
        self.assertEqual(summary["specs"], {page["rows"][0][-1]: [0.01, 0.05, 5, 5.1]})

    def test_optional_symbol_details_and_exit_causes(self):
        orders = [order(4), order(1, reason=4), order(1, reason=5), order(6), order(0)]
        api = Mock(spec=["symbol_info"])
        api.symbol_info.return_value = specs(2)
        rows = serialized(orders, read_symbol_specs(api, orders))
        api.symbol_info.assert_called_once_with("XAUUSD")
        self.assertEqual([r["Reason"] for r in rows], ["", "sl", "tp", "", ""])
        self.assertEqual([r["Request Price"] for r in rows], [None] * 5)
        self.assertEqual(rows[0]["Type"], "buy_stop")
        self.assertEqual(rows[3]["Stop Limit"], 1999)
        self.assertEqual(rows[0]["Point"], 0.01)
        self.assertEqual(rows[0]["Tick Size"], 0.05)
        self.assertEqual(rows[0]["Tick Value Profit"], 5)
        self.assertEqual(rows[0]["Tick Value Loss"], 5.1)

    def test_request_price_only_for_explicit_price_modes(self):
        orders = [order(0), order(1, reason=4), order(2)]
        api = Mock(spec=["symbol_info"])
        for mode in (0, 1, 2, 3):
            api.symbol_info.return_value = specs(mode)
            rows = serialized(orders, read_symbol_specs(api, orders))
            self.assertEqual([r["Request Price"] for r in rows], [2000 if mode in (0, 1) else None, None, None])

    def test_unavailable_instruments_do_not_block_other_history(self):
        orders = [order(4, symbol=s) for s in ("A", "B", "C")]
        info = specs(2)
        info.trade_tick_value_loss = float("nan")

        def lookup(symbol):
            if symbol == "A":
                raise ValueError("symbol unavailable")
            return None if symbol == "B" else info

        api = Mock(spec=["symbol_info"])
        api.symbol_info.side_effect = lookup
        rows = serialized(orders, read_symbol_specs(api, orders))
        self.assertEqual([r["Point"] for r in rows], [None, None, 0.01])
        self.assertEqual([r["Tick Value Loss"] for r in rows], [None, None, None])
        self.assertEqual([r["Price"] for r in rows], [2000] * 3)

    def test_server_orders_and_missing_metadata_do_not_create_reference_prices(self):
        orders = [order(0, reason=reason) for reason in (0, 1, 2, 3, 6, 7)]
        orders[-1].price_stoplimit = float("nan")
        api = Mock(spec=["symbol_info"])
        info = specs(1)
        info.trade_tick_value_profit = None
        api.symbol_info.return_value = info
        rows = serialized(orders, read_symbol_specs(api, orders))
        self.assertEqual([r["Request Price"] for r in rows], [2000] * 4 + [None, None])
        self.assertEqual(rows[-1]["Stop Limit"], None)
        self.assertEqual(rows[-1]["Tick Value Profit"], None)
        self.assertEqual(rows[-1]["Tick Value Loss"], 5.1)
