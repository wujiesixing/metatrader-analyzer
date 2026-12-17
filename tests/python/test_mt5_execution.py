"""Optional MT5 execution metadata must never place an order or select hidden symbols."""
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from bridge.mt5_history import read_symbol_specs, snapshot_payload
from bridge.remote import terminal_reader


def order(kind, *, reason=3, symbol="XAUUSD"):
    return SimpleNamespace(
        ticket=101, position_id=77, time_setup=1700000000, time_setup_msc=1700000000000,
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
    snapshot = snapshot_payload(sample_account(), orders, [], [], 1700000100, specs=lookup)
    table = snapshot["tables"]["orders"]
    return [dict(zip(table["columns"], row, strict=True)) for row in table["rows"]]


class TestExecution(unittest.TestCase):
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
            status, frame = reader.snapshot(source)
        self.assertEqual(status, "ready")
        self.assertFalse(hasattr(reader.api, "order_send"))
        sdk.symbol_info.assert_called_once_with("XAUUSD")
        calls = [call[0] for call in sdk.method_calls]
        self.assertLess(calls.index("symbol_info"), calls.index("shutdown"))
        table = frame["snapshot"]["tables"]["orders"]
        self.assertEqual(table["rows"][0][table["columns"].index("Point")], 0.01)

    def test_optional_symbol_details_and_exit_causes(self):
        orders = [order(4), order(1, reason=4), order(1, reason=5), order(6), order(0)]
        api = Mock(spec=["symbol_info"])
        api.symbol_info.return_value = specs(2)
        rows = serialized(orders, read_symbol_specs(api, orders))
        api.symbol_info.assert_called_once_with("XAUUSD")
        self.assertEqual([r["Reason"] for r in rows], ["", "sl", "tp", "", ""])
        self.assertEqual([r["Request Price"] for r in rows], [0] * 5)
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
            self.assertEqual([r["Request Price"] for r in rows], [2000 if mode in (0, 1) else 0, 0, 0])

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
        self.assertEqual([r["Point"] for r in rows], [0, 0, 0.01])
        self.assertEqual([r["Tick Value Loss"] for r in rows], [0, 0, 0])
        self.assertEqual([r["Price"] for r in rows], [2000] * 3)

    def test_server_orders_and_missing_metadata_do_not_create_reference_prices(self):
        orders = [order(0, reason=reason) for reason in (0, 1, 2, 3, 6, 7)]
        orders[-1].price_stoplimit = float("nan")
        api = Mock(spec=["symbol_info"])
        info = specs(1)
        info.trade_tick_value_profit = None
        api.symbol_info.return_value = info
        rows = serialized(orders, read_symbol_specs(api, orders))
        self.assertEqual([r["Request Price"] for r in rows], [2000] * 4 + [0, 0])
        self.assertEqual(rows[-1]["Stop Limit"], 0)
        self.assertEqual(rows[-1]["Tick Value Profit"], 0)
        self.assertEqual(rows[-1]["Tick Value Loss"], 5.1)
