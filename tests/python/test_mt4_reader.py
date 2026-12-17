import asyncio
import json
import os
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from bridge.branding import MT4_READER_VERSION
from bridge.remote.remote_reader import LocalReader, RemoteReader, account_source_id, token_digest
from bridge.remote.terminal_reader import (
    LocalSource, ReadOnlyTerminals, Source, TerminalError, mt4_data_folders, mt4_page_rows,
)


class MT4RowsTests(unittest.TestCase):
    def test_validate_numeric_fields_and_window(self):
        row = ["123", 0, 1700000000000, 1700000001000, "XAUUSD", 1, 10, 15, 5, 0, 0, "", " note "]
        closed, positions = mt4_page_rows([row], 1700000001000)
        self.assertEqual((closed, positions), ([row], []))
        with self.assertRaises(ValueError):
            mt4_page_rows([row], 1700000002000)
        for column, value in ((0, "0"), (1, True), (1, 3), (2, None), (3, "2026.12.17"),
                              (4, " "), (5, -1), (6, float("nan")), (12, "a" * 1025)):
            edited = row.copy()
            edited[column] = value
            with self.subTest(column=column, value=value), self.assertRaises(ValueError):
                mt4_page_rows([edited], 0)
        for invalid in ([row, row], [row] * 2001, [row[:-1]], {}, None):
            with self.assertRaises(ValueError):
                mt4_page_rows(invalid, 0)


@unittest.skipUnless(os.name == "nt", "MT4 reader uses Windows file locking")
class MT4ReaderTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        appdata = root / "appdata"
        self.enterContext(patch.dict(os.environ, {"APPDATA": str(appdata)}))
        self.executable = root / "MT4 test terminal" / "terminal.exe"
        self.executable.parent.mkdir()
        self.executable.touch()
        self.data_path = appdata / "MetaQuotes" / "Terminal" / "mt4-instance"
        self.directory = self.data_path / "MQL4" / "Files" / "MetaTraderAnalyzerBridge"
        self.directory.mkdir(parents=True)
        (self.data_path / "origin.txt").write_text(str(self.executable.parent), encoding="utf-16")
        self.running = {self.executable: 108}
        self.started = self.enterContext(patch("bridge.remote.terminal_reader.terminal_started_at", return_value=time.time() - 60))
        self.terminals = ReadOnlyTerminals(None, self.running.copy)
        self.source = LocalSource.from_path(self.executable)
        self.origin = "https://analyzer.example"
        self.token = "k" * 43
        self.common = dict(bridge_id=str(uuid4()), access_digest=token_digest(self.token), terminals=self.terminals)
        self.app = LocalReader(**self.common, origins=[self.origin], sources=[self.source])
        self.scheme, self.host = "http", "127.0.0.1:8765"
        self.account = dict(login="926", server="Fixture-Demo", company="Fixture", currency="USD",
                            balance=920.25, credit=0, equity=931.70, profit=11.45)
        self.envelope = dict(format="metatrader-analyzer-mt4", version=1, terminal=str(self.executable.parent),
                             connected=True, dataPath=str(self.data_path), account=self.account, readerVersion=MT4_READER_VERSION,
                             historyCount=3, openCount=1)
        self.trade = ["200", 1, 1796200000000, 1796210000000, "XAUUSD", 0.1, 4030.2, 4031.8,
                      -16, -1.25, 0, "618", ' 利润："EA" ']
        self.cashflow = ["201", 6, 1796000000000, None, "", 0, 0, 0, 1000, 0, 0, "", "deposit"]
        self.position = ["202", 1, 1795900000000, None, "XAUUSD", 0.1, 4120, 4100, 200, -0.2, 0, "", "Sell"]
        self.publish("account.json", self.envelope)
        self.fixed = Source(id=self.source.id, label=self.source.label, **self.terminals.identify(self.executable))
        self.account_id = account_source_id(self.fixed)

    def publish(self, filename, value):
        draft = self.directory / (filename + ".tmp")
        draft.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")
        draft.replace(self.directory / filename)

    def page(self, nonce, **options):
        data = dict(self.envelope, nonce=nonce, seq=0, since=0, scanned=4, closedTotal=2, closedSent=2,
                    positionsSent=1, last=True, rows=[self.trade, self.cashflow, self.position])
        self.publish("snapshot.json", {**data, **options})

    def assert_clean(self):
        for name in ("request.txt", "snapshot.json"):
            self.assertFalse((self.directory / name).exists(), name)
        self.assertFalse(list(self.directory.glob("request-*.tmp")))
        self.assertFalse(self.terminals.mt4_lock.locked())

    async def observe_request(self, pending, index=0, since=0):
        async with asyncio.timeout(3):
            while True:
                try:
                    text = (self.directory / "request.txt").read_text(encoding="ascii")
                except (FileNotFoundError, PermissionError):
                    pass
                else:
                    nonce, start, seq = text.split(":")
                    self.assertEqual(int(start), since)
                    self.assertEqual(len(nonce), 32)
                    if int(seq) == index:
                        return nonce
                if pending.done():
                    self.fail(f"Reader exited before page request {index}: {pending.result()}")
                await asyncio.sleep(0.01)

    async def pending_read(self, since=None):
        pending = asyncio.create_task(asyncio.to_thread(list, self.terminals.mt4_batches(self.fixed, since=since)))
        return pending, await self.observe_request(pending, since=since or 0)

    async def assert_failed(self, pending, code):
        with self.assertRaises(TerminalError) as raised:
            await asyncio.wait_for(pending, timeout=3)
        self.assertEqual(raised.exception.code, code)
        self.assert_clean()

    async def test_multi_page_exchange_waits_for_consumption_before_next_request(self):
        self.assertEqual(mt4_data_folders(self.executable), [self.data_path])
        pages = self.terminals.mt4_batches(self.fixed)
        first = asyncio.create_task(asyncio.to_thread(next, pages))
        nonce = await self.observe_request(first)
        self.page("0" * 32)
        await asyncio.sleep(0.13)
        self.assertFalse(first.done())
        self.page(nonce, scanned=2, closedTotal=1, closedSent=1, positionsSent=0, rows=[self.trade], last=False)
        self.assertEqual(await first, {"table": "mt4.closed.1", "rows": [self.trade]})
        self.assertEqual((self.directory / "request.txt").read_text(), f"{nonce}:0:0")
        second = asyncio.create_task(asyncio.to_thread(list, pages))
        self.assertEqual(await self.observe_request(second, 1), nonce)
        self.page(nonce, seq=1, rows=[self.cashflow, self.position])
        closed, opened, final = await second
        self.assertEqual(closed, {"table": "mt4.closed.1", "rows": [self.cashflow]})
        self.assertEqual(opened, {"table": "positions.1", "rows": [
            ["202", "202", 1795900000000, "XAUUSD", "sell", 0.1, 4120, 4100, 200, -0.2, 0, "", "Sell"]]})
        self.assertEqual((final["historyTotal"], final["closedTotal"], final["account"]), (3, 2, self.account))
        self.assert_clean()

    async def test_close_after_first_page_stops_export_and_unlocks_files(self):
        pages = self.terminals.mt4_batches(self.fixed)
        first = asyncio.create_task(asyncio.to_thread(next, pages))
        nonce = await self.observe_request(first)
        self.page(nonce, scanned=2, closedTotal=1, closedSent=1, positionsSent=0, rows=[self.trade], last=False)
        await first
        await asyncio.to_thread(pages.close)
        self.assert_clean()

    async def test_delta_filters_by_settlement_and_keeps_old_positions_and_pool_totals(self):
        since = 1796210000
        pending, nonce = await self.pending_read(since=since)
        self.page(nonce, since=since, closedSent=1, rows=[self.trade, self.position])
        closed, opened, final = await pending
        self.assertEqual(closed["rows"], [self.trade])
        self.assertEqual(opened["rows"][0][0], "202")
        self.assertEqual((final["historyTotal"], final["closedTotal"]), (3, 2))
        self.assert_clean()

    async def test_valid_empty_pool_has_a_final_page(self):
        self.envelope.update(historyCount=0, openCount=0)
        self.publish("account.json", self.envelope)
        pending, nonce = await self.pending_read()
        self.page(nonce, scanned=0, closedTotal=0, closedSent=0, positionsSent=0, rows=[])
        (final,) = await pending
        self.assertEqual((final["historyTotal"], final["closedTotal"]), (0, 0))
        self.assert_clean()

    async def test_rejects_incomplete_pages_wrong_cursor_invalid_progress_and_oversized_reply(self):
        for invalid in (dict(since=123), dict(seq=1), dict(scanned=3), dict(closedTotal=3), dict(last=False),
                        dict(positionsSent=0), dict(rows=[self.trade]), dict(rows=[self.trade, self.trade]),
                        dict(ignored="a" * (1024*1024)), dict(positionsSent=True)):
            pending, nonce = await self.pending_read()
            self.page(nonce, **invalid)
            await self.assert_failed(pending, "history_unavailable")

    async def test_changed_ledger_during_export_does_not_produce_end_record(self):
        pending, nonce = await self.pending_read()
        self.page(nonce, scanned=2, closedTotal=1, closedSent=1, positionsSent=0, rows=[self.trade], last=False)
        self.assertEqual(await self.observe_request(pending, 1), nonce)
        self.page(nonce, seq=1, account=dict(self.account, balance=922.34), rows=[self.cashflow, self.position])
        await self.assert_failed(pending, "history_unavailable")

    async def test_wait_timeout_stops_incomplete_export(self):
        with patch("bridge.remote.terminal_reader.MT4_HISTORY_TIMEOUT", 0.25):
            pending, _ = await self.pending_read()
            await self.assert_failed(pending, "history_unavailable")

    async def test_disconnection_without_snapshot_reports_broker_status(self):
        with patch("bridge.remote.terminal_reader.MT4_HISTORY_TIMEOUT", 0.4):
            pending, _ = await self.pending_read()
            self.publish("account.json", dict(self.envelope, connected=False, account=None))
            await self.assert_failed(pending, "disconnected")

    async def test_current_disconnection_discards_a_valid_nonce_reply(self):
        pending, nonce = await self.pending_read()
        self.publish("account.json", dict(self.envelope, connected=False, account=None))
        self.page(nonce)
        await self.assert_failed(pending, "disconnected")

    async def test_account_change_and_process_restart_discard_a_valid_nonce_reply(self):
        pending, nonce = await self.pending_read()
        self.account["login"] = "933"
        self.publish("account.json", self.envelope)
        self.page(nonce)
        await self.assert_failed(pending, "account_mismatch")
        self.account["login"] = "926"
        self.publish("account.json", self.envelope)
        pending, nonce = await self.pending_read()
        self.running[self.executable] = 109
        self.page(nonce)
        await self.assert_failed(pending, "offline")
        pending, nonce = await self.pending_read()
        self.started.return_value += 1
        self.page(nonce)
        await self.assert_failed(pending, "offline")

    def test_selected_executable_redirect_is_rejected_before_request(self):
        resolve = Path.resolve
        replacement = self.executable.parent.with_name("Another MT4") / "terminal.exe"

        def resolve_with_redirect(path, *args, **kwargs):
            return replacement if path == self.executable else resolve(path, *args, **kwargs)

        with patch.object(Path, "resolve", resolve_with_redirect), self.assertRaises(TerminalError) as raised:
            list(self.terminals.mt4_batches(self.fixed))
        self.assertEqual(raised.exception.code, "terminal_mismatch")
        self.assert_clean()

    def test_fixed_remote_does_not_follow_redirected_data_folder(self):
        registered = self.data_path
        replacement = registered.with_name("different-mt4-instance")
        self.directory = replacement / "MQL4" / "Files" / "MetaTraderAnalyzerBridge"
        self.directory.mkdir(parents=True)
        self.envelope["dataPath"] = str(replacement)
        self.publish("account.json", self.envelope)
        resolve = Path.resolve

        def resolve_with_redirect(path, *args, **kwargs):
            return replacement if path == registered else resolve(path, *args, **kwargs)

        with (patch.object(Path, "resolve", resolve_with_redirect),
              patch("bridge.remote.terminal_reader.mt4_data_folders", return_value=[replacement]),
              self.assertRaises(TerminalError) as raised):
            list(self.terminals.mt4_batches(self.fixed))
        self.assertEqual(raised.exception.code, "terminal_mismatch")
        self.assert_clean()

    async def request(self, path="/v2/sources"):
        sent = []

        async def send(message):
            sent.append(message)

        await self.app({"type": "http", "scheme": self.scheme, "method": "GET", "path": path,
                        "query_string": b"", "headers": [(b"host", self.host.encode()),
                        (b"origin", self.origin.encode()), (b"authorization", f"Bearer {self.token}".encode())]}, None, send)
        body = b"".join(m["body"] for m in sent[1:])
        if dict(sent[0]["headers"])[b"content-type"].startswith(b"application/x-ndjson"):
            return sent[0]["status"], [json.loads(line) for line in body.splitlines()]
        return sent[0]["status"], json.loads(body)

    async def test_full_ipc_page_and_tail_stream_as_one_verified_batch(self):
        self.envelope.update(historyCount=2001, openCount=0)
        self.publish("account.json", self.envelope)
        await self.request()
        pending = asyncio.create_task(self.request(f"/v2/accounts/{self.account_id}/sync"))
        nonce = await self.observe_request(pending)
        rows = [[str(i + 1000), *self.trade[1:]] for i in range(2000)]
        self.page(nonce, scanned=2000, closedTotal=2000, closedSent=2000, positionsSent=0, rows=rows, last=False)
        self.assertEqual(await self.observe_request(pending, 1), nonce)
        self.page(nonce, seq=1, scanned=2001, closedTotal=2001, closedSent=2001, positionsSent=0, rows=[self.cashflow])
        status, frames = await pending
        self.assertEqual(status, 200)
        self.assertEqual([frame["type"] for frame in frames], ["begin", "part", "part", "end"])
        self.assertEqual(len({frame["batchId"] for frame in frames}), 1)
        self.assertEqual([frame["seq"] for frame in frames[1:-1]], [0, 1])
        self.assertEqual(frames[1]["schema"], "mt4.closed.1")
        self.assertEqual(frames[1]["rows"], rows)
        self.assertEqual(frames[2]["rows"], [self.cashflow])
        self.assertEqual(frames[-1]["rows"], {"closed": 2001, "positions": 0})
        self.assertEqual(frames[-1]["check"]["closedTotal"], 2001)
        self.assert_clean()

    async def test_sources_reads_heartbeat_only_then_sync_returns_typed_history(self):
        status, roster = await self.request()
        self.assertEqual((status, roster["protocol"]), (200, 2))
        (row,) = roster["accounts"]
        self.assertEqual((row["accountId"], row["platform"], row["login"]), (self.account_id, "mt4", "926"))
        self.assertEqual(row["health"][0]["status"], "ready")
        self.assertEqual(row["health"][0]["readerVersion"], MT4_READER_VERSION)
        self.assertEqual(row["live"]["balance"], self.account["balance"])
        self.assertEqual(row["live"]["floating"], self.account["profit"])
        self.assert_clean()
        pending = asyncio.create_task(self.request(f"/v2/accounts/{self.account_id}/sync"))
        self.page(await self.observe_request(pending))
        status, reply = await pending
        self.assertEqual((status, reply["identity"]["platform"]), (200, "mt4"))
        self.assertEqual(reply["history"]["closed"], {"schema": "mt4.closed.1", "rows": [self.trade, self.cashflow]})
        self.assertEqual(reply["positions"]["rows"][0][0], "202")
        self.assertEqual((reply["check"]["historyTotal"], reply["check"]["closedTotal"]), (3, 2))
        for private in ("nonce", "dataPath", "terminal.exe"):
            self.assertNotIn(private, json.dumps(reply))
        self.assert_clean()

    def test_heartbeat_from_before_terminal_launch_or_expired_heartbeat_is_ignored(self):
        heartbeat = self.directory / "account.json"
        for elapsed, start in ((0, 1), (13, -60)):
            self.started.return_value = time.time() + start
            os.utime(heartbeat, (time.time(), time.time() - elapsed))
            with self.assertRaises(TerminalError) as raised:
                list(self.terminals.mt4_batches(self.fixed))
            self.assertEqual(raised.exception.code, "mt4_indicator_required")
            self.assert_clean()

    async def test_live_mt4_heartbeat_distinguishes_connection_and_sign_in(self):
        await self.request()
        for connected, expected in ((False, "disconnected"), (True, "not_signed_in")):
            with self.subTest(connected=connected):
                self.terminals.health.clear()
                self.publish("account.json", dict(self.envelope, connected=connected, account=None))
                _, roster = await self.request()
                row = roster["accounts"][0]
                self.assertEqual((row["health"][0]["status"], row["login"], row["server"]),
                                 (expected, self.account["login"], self.account["server"]))
                self.assertIsNone(row["live"])
                self.assert_clean()
        self.running.clear()
        _, roster = await self.request()
        self.assertEqual(roster["accounts"][0]["health"][0]["status"], "offline")

    async def test_outdated_reader_is_identified_but_not_used_for_history(self):
        self.publish("account.json", dict(self.envelope, readerVersion="1.00"))
        _, roster = await self.request()
        health = roster["accounts"][0]["health"][0]
        self.assertEqual(health["readerVersion"], "1.00")
        self.assertTrue(health["readerOutdated"])
        with self.assertRaises(TerminalError) as raised:
            list(self.terminals.mt4_batches(self.fixed))
        self.assertEqual(raised.exception.code, "mt4_reader_outdated")
        self.assert_clean()

    async def test_fixed_remote_account_is_checked_before_history_request(self):
        self.scheme, self.host = "https", "reader.example:8443"
        self.app = RemoteReader(**self.common, address=f"https://{self.host}", origin=self.origin, sources=[self.fixed])
        self.account["server"] = "Another-Demo"
        self.publish("account.json", self.envelope)
        _, roster = await self.request()
        self.assertEqual(roster["accounts"][0]["health"][0]["status"], "account_mismatch")
        self.assertEqual(roster["accounts"][0]["server"], "Fixture-Demo")
        status, reply = await self.request(f"/v2/accounts/{self.account_id}/sync")
        self.assertEqual((status, reply["code"]), (409, "account_mismatch"))
        self.assert_clean()
