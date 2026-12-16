import asyncio
from bridge.remote.remote_reader import account_source_id
import json
import os
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from bridge.branding import MT4_READER_VERSION
from bridge.remote.remote_reader import BRIDGE_ROUTE, LocalReader, RemoteReader, token_digest
from bridge.remote.terminal_reader import LocalSource, ReadOnlyTerminals, Source, mt4_data_folders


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
                            balance=920.25, equity=931.70, profit=11.45)
        self.envelope = dict(format="metatrader-analyzer-mt4", version=1, terminal=str(self.executable.parent),
                             dataPath=str(self.data_path), account=self.account, readerVersion=MT4_READER_VERSION)
        self.trade = dict(ticket="200", type=1, openTime="2026.12.02 11:30:45", closeTime="2026.12.02 13:01:02",
                          symbol="XAUUSD", volume=0.1, openPrice=4030.2, closePrice=4031.8,
                          profit=-16, commission=-1.25, swap=0, magic="618", comment="利润：\"EA\"")
        self.cashflow = dict(self.trade, ticket="201", type=6, closeTime="", symbol="", volume=0,
                             openPrice=0, closePrice=0, profit=1000, commission=0, magic="", comment="deposit")
        self.publish("account.json", self.envelope)
        self.account_id = account_source_id(Source(id=self.source.id, label=self.source.label,
                                                   **self.terminals.identify(self.executable)))

    def publish(self, filename, value):
        draft = self.directory / (filename + ".tmp")
        draft.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")
        draft.replace(self.directory / filename)

    async def request(self, path=BRIDGE_ROUTE, query=b""):
        sent = []

        async def send(message):
            sent.append(message)

        await self.app({"type": "http", "scheme": self.scheme, "method": "GET", "path": path,
                        "query_string": query, "headers": [(b"host", self.host.encode()),
                        (b"origin", self.origin.encode()), (b"authorization", f"Bearer {self.token}".encode())]}, None, send)
        return sent[0]["status"], json.loads(sent[1]["body"])

    async def pending_snapshot(self, source=None, query=b""):
        source = source or self.source
        pending = asyncio.create_task(self.request(f"{BRIDGE_ROUTE}/{self.account_id}/snapshot", query=query))
        try:
            async with asyncio.timeout(2):
                request_file = self.directory / "request.txt"
                while True:
                    try:
                        return pending, request_file.read_text(encoding="ascii")
                    except (FileNotFoundError, PermissionError):
                        # Windows can briefly lock the request during atomic publication.
                        pass
                    if pending.done():
                        self.fail(f"Snapshot ended before publishing a request: {pending.result()}")
                    await asyncio.sleep(0.01)
        except BaseException:
            pending.cancel()
            raise

    async def test_terminal_file_exchange_returns_read_only_history_and_removes_request_and_reply(self):
        self.assertEqual(mt4_data_folders(self.executable), [self.data_path])
        status, roster = await self.request()
        self.assertEqual(status, 200)
        self.assertEqual([(row["platform"], row["login"], row["status"]) for row in roster["sources"]],
                         [("mt4", "926", "ready")])
        pending, nonce = await self.pending_snapshot()
        self.publish("snapshot.json", dict(self.envelope, nonce="0" * 32, orders=[]))
        await asyncio.sleep(0.13)
        self.assertFalse(pending.done())
        self.publish("snapshot.json", dict(self.envelope, nonce=nonce, mode="full", historyTotal=3, closedTotal=2,
                                           orders=[self.trade, self.cashflow]))
        status, reply = await pending
        self.assertEqual(status, 200)
        self.assertEqual(reply["platform"], "mt4")
        self.assertEqual(reply["snapshot"]["platform"], "mt4")
        self.assertEqual(reply["snapshot"]["orders"], [self.trade, self.cashflow])
        self.assertEqual(reply["snapshot"]["account"], self.account)
        self.assertNotIn("nonce", reply["snapshot"])
        self.assertNotIn("dataPath", reply["snapshot"])
        self.assertFalse((self.directory / "request.txt").exists())
        self.assertFalse((self.directory / "snapshot.json").exists())

    async def test_heartbeat_from_before_terminal_launch_cannot_register_an_account(self):
        self.started.return_value = time.time() + 1
        _, roster = await self.request()
        self.assertEqual(roster["sources"], [])
        self.assertEqual(roster["pending"][0]["status"], "mt4_indicator_required")
        status, reply = await self.request(f"{BRIDGE_ROUTE}/{self.account_id}/snapshot")
        self.assertEqual((status, reply["code"]), (404, "remote_source_not_found"))
        self.assertFalse((self.directory / "request.txt").exists())

    async def test_disconnection_without_snapshot_reports_broker_status(self):
        with patch("bridge.remote.terminal_reader.MT4_HISTORY_TIMEOUT", 0.4):
            pending, _ = await self.pending_snapshot()
            self.publish("account.json", dict(self.envelope, connected=False, account=None))
            status, reply = await asyncio.wait_for(pending, timeout=2)
        self.assertEqual((status, reply["code"]), (409, "disconnected"))
        self.assertFalse((self.directory / "request.txt").exists())

    async def test_live_mt4_heartbeat_distinguishes_connection_and_sign_in(self):
        await self.request()
        for connected, expected in ((False, "disconnected"), (True, "not_signed_in")):
            with self.subTest(connected=connected):
                self.terminals.health.clear()
                self.publish("account.json", dict(self.envelope, connected=connected, account=None))
                _, roster = await self.request()
                row = roster["sources"][0]
                self.assertEqual((row["status"], row["login"], row["server"]), (expected, self.account["login"], self.account["server"]))
                status, reply = await self.request(f"{BRIDGE_ROUTE}/{self.account_id}/snapshot")
                self.assertEqual((status, reply["code"]), (409, expected))
                self.assertFalse((self.directory / "request.txt").exists())

        self.running.clear()
        _, roster = await self.request()
        self.assertEqual(roster["sources"][0]["status"], "offline")

    async def test_current_disconnection_discards_a_valid_nonce_reply(self):
        pending, nonce = await self.pending_snapshot()
        self.publish("account.json", dict(self.envelope, connected=False, account=None))
        self.publish("snapshot.json", dict(self.envelope, connected=True, nonce=nonce, orders=[self.trade]))
        status, reply = await pending
        self.assertEqual((status, reply["code"]), (409, "disconnected"))
        self.assertFalse((self.directory / "request.txt").exists())
        self.assertFalse((self.directory / "snapshot.json").exists())

    async def test_fixed_remote_account_is_checked_before_history_request(self):
        identity = self.terminals.identify(self.executable)
        fixed = Source(id=self.source.id, label=self.source.label, **identity)
        self.scheme, self.host = "https", "reader.example:8443"
        self.app = RemoteReader(**self.common, address=f"https://{self.host}", origin=self.origin, sources=[fixed])
        self.account["server"] = "Another-Demo"
        self.publish("account.json", self.envelope)
        _, roster = await self.request()
        self.assertEqual(roster["sources"][0]["status"], "account_mismatch")
        self.assertEqual(roster["sources"][0]["server"], "Fixture-Demo")
        status, reply = await self.request(f"{BRIDGE_ROUTE}/{self.account_id}/snapshot")
        self.assertEqual((status, reply["code"]), (409, "account_mismatch"))
        self.assertFalse((self.directory / "request.txt").exists())

    async def test_fixed_remote_does_not_follow_redirected_data_folder(self):
        identity = self.terminals.identify(self.executable)
        fixed = Source(id=self.source.id, label=self.source.label, **identity)
        self.scheme, self.host = "https", "reader.example:8443"
        self.app = RemoteReader(**self.common, address=f"https://{self.host}", origin=self.origin, sources=[fixed])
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
              patch("bridge.remote.terminal_reader.MT4_HISTORY_TIMEOUT", 0)):
            _, roster = await self.request()
            self.assertEqual(roster["sources"][0]["status"], "terminal_mismatch")
            status, reply = await self.request(f"{BRIDGE_ROUTE}/{self.account_id}/snapshot")
        self.assertEqual((status, reply["code"]), (409, "terminal_mismatch"))

    def test_selected_executable_redirect_is_rejected_before_request(self):
        resolve = Path.resolve
        replacement = self.executable.parent.with_name("Another MT4") / "terminal.exe"

        def resolve_with_redirect(path, *args, **kwargs):
            return replacement if path == self.executable else resolve(path, *args, **kwargs)

        with (patch.object(Path, "resolve", resolve_with_redirect),
              patch.object(self.terminals, "mt4_snapshot", return_value=("ready", {})) as read):
            self.assertEqual(self.terminals.snapshot(self.source), ("terminal_mismatch", None))
        read.assert_not_called()

    async def test_unified_sources_exposes_mt4_live_account_watermark_and_reader_version(self):
        # Old reader without readerVersion (or older version) flags readerOutdated=True.
        self.publish("account.json", dict(self.envelope, historyCount=17, openCount=2, readerVersion="1.00"))
        status, roster = await self.request()
        self.assertEqual(status, 200)
        row = roster["sources"][0]
        self.assertEqual(row["account"], self.account)
        self.assertEqual(row["watermark"], {"historyCount": 17, "openCount": 2})
        self.assertEqual(row["readerVersion"], "1.00")
        self.assertTrue(row["readerOutdated"])
        self.assertFalse((self.directory / "request.txt").exists())

        # Current reader version clears readerOutdated.
        self.terminals.health.clear()
        self.publish("account.json", dict(self.envelope, historyCount=17, openCount=2, readerVersion=MT4_READER_VERSION))
        _, roster = await self.request()
        row = roster["sources"][0]
        self.assertEqual(row["readerVersion"], MT4_READER_VERSION)
        self.assertNotIn("readerOutdated", row)

    async def test_mt4_delta_snapshot_passes_since_cursor_and_returns_history_total(self):
        since_ts = 1_765_000_000
        self.publish("account.json", dict(self.envelope, readerVersion="1.30"))
        status, reply = await self.request(f"{BRIDGE_ROUTE}/{self.account_id}/snapshot", query=f"since={since_ts}".encode("ascii"))
        self.assertEqual((status, reply["code"]), (409, "mt4_reader_outdated"))
        self.assertFalse((self.directory / "request.txt").exists())

        # Current indicator receives nonce:since and returns delta payload.
        self.publish("account.json", dict(self.envelope, readerVersion=MT4_READER_VERSION))
        pending, raw_request = await self.pending_snapshot(query=f"since={since_ts}".encode("ascii"))
        nonce, _, since_str = raw_request.partition(":")
        self.assertEqual(len(nonce), 32)
        self.assertEqual(since_str, str(since_ts))
        self.publish("snapshot.json", dict(
            self.envelope, nonce=nonce, mode="delta", since=since_ts, historyTotal=25, closedTotal=20, orders=[self.trade],
        ))
        status, reply = await pending
        self.assertEqual(status, 200)
        self.assertEqual(reply["snapshot"]["mode"], "delta")
        self.assertEqual(reply["snapshot"]["since"], since_ts)
        self.assertEqual(reply["snapshot"]["historyTotal"], 25)
        self.assertEqual(reply["snapshot"]["closedTotal"], 20)
        self.assertEqual(reply["snapshot"]["orders"], [self.trade])

    async def test_mt4_rejects_incomplete_full_and_wrong_delta_boundary(self):
        pending, nonce = await self.pending_snapshot()
        self.publish("snapshot.json", dict(self.envelope, nonce=nonce, mode="full", historyTotal=4,
                                           closedTotal=2, orders=[self.trade]))
        self.assertEqual((await pending)[1]["code"], "history_unavailable")
        pending, token = await self.pending_snapshot(query=b"since=1765000000")
        self.publish("snapshot.json", dict(self.envelope, nonce=token.split(":")[0], mode="delta", since=123,
                                           historyTotal=4, closedTotal=2, orders=[self.trade]))
        self.assertEqual((await pending)[1]["code"], "history_unavailable")

    async def test_account_change_and_process_restart_discard_a_valid_nonce_reply(self):
        pending, nonce = await self.pending_snapshot()
        self.account["login"] = "933"
        self.publish("account.json", self.envelope)
        self.publish("snapshot.json", dict(self.envelope, nonce=nonce, orders=[self.trade]))
        self.assertEqual((await pending)[1]["code"], "account_mismatch")
        _, roster = await self.request()
        self.assertEqual(roster["sources"][0]["login"], "933")
        self.account_id = roster["sources"][0]["id"]
        pending, nonce = await self.pending_snapshot()
        self.running[self.executable] = 109
        self.publish("snapshot.json", dict(self.envelope, nonce=nonce, orders=[self.trade]))
        self.assertEqual((await pending)[1]["code"], "offline")
        pending, nonce = await self.pending_snapshot()
        self.started.return_value += 1
        self.publish("snapshot.json", dict(self.envelope, nonce=nonce, orders=[self.trade]))
        self.assertEqual((await pending)[1]["code"], "offline")
        self.assertFalse((self.directory / "snapshot.json").exists())
