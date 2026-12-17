import json
import secrets
import tempfile
import unittest
from base64 import b64encode
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path
from runpy import run_path
from unittest.mock import patch
from uuid import uuid4

from bridge.local import standalone
from bridge.remote.remote_reader import BRIDGE_PROTOCOL, BRIDGE_ROUTE, LocalReader, account_source_id, token_digest
from bridge.remote.terminal_reader import LocalSource, ReadOnlyTerminals, Source
from scripts.package_bridge import standalone_script
from tests.python.test_remote_reader import QueryAPI


class StandaloneSetupTests(unittest.TestCase):
    def test_generated_bridge_inlines_the_reader_and_uses_the_selected_profile(self):
        with tempfile.TemporaryDirectory() as directory:
            script = Path(directory) / "MetaTraderAnalyzerBridge.py"
            for profile, page in (("production", standalone.PRODUCTION_PAGE), ("development", standalone.DEVELOPMENT_PAGE)):
                with self.subTest(profile=profile):
                    source = standalone_script(profile)
                    self.assertNotIn("from bridge.", source)
                    script.write_text(source, encoding="utf-8")
                    module = run_path(str(script))
                    self.assertEqual(module["DEFAULT_PAGE"], page)
                    self.assertTrue(callable(module["read_symbol_specs"]))
                    self.assertTrue(module["MT4_READER_BASE64"])

    def test_mt4_reader_install_is_scoped_to_the_selected_terminal(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            mt4 = root / "MT4" / "terminal.exe"
            mt5 = root / "MT5" / "terminal64.exe"
            unknown = root / "Uninitialized MT4" / "terminal.exe"
            for path in (mt4, mt5, unknown):
                path.parent.mkdir()
                path.touch()
            for path in (mt4, mt5):
                (path.parent / "MQL4" / "Indicators").mkdir(parents=True)

            payload = b"test reader"
            stdout, stderr = StringIO(), StringIO()
            with (patch.object(standalone, "MT4_READER_BASE64", b64encode(payload).decode("ascii")),
                  patch.dict("os.environ", {"APPDATA": str(root / "data")}),
                  redirect_stdout(stdout), redirect_stderr(stderr)):
                standalone.prepare_mt4_readers([mt4, mt5, unknown])

            relative_reader = Path("MQL4/Indicators/MetaTraderAnalyzerReader.ex4")
            self.assertEqual((mt4.parent / relative_reader).read_bytes(), payload)
            self.assertFalse((mt5.parent / relative_reader).exists())
            self.assertFalse((unknown.parent / relative_reader).exists())
            self.assertIn("attach MetaTraderAnalyzerReader to one chart", stdout.getvalue())
            self.assertIn("Uninitialized MT4", stderr.getvalue())


class LocalReaderTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = Path(directory.name).resolve()
        self.first = Source("initial-a", "Terminal A", "123", "Broker A", str(root / "a" / "terminal64.exe"), str(root / "a-data"))
        self.second = Source("initial-b", "Terminal B", "123", "Broker B", str(root / "b" / "terminal64.exe"), str(root / "b-data"))
        self.paths = [Path(source.terminal) for source in (self.first, self.second)]
        self.sources = [LocalSource.from_path(path) for path in self.paths]
        self.running = {self.paths[0]: 1001, self.paths[1]: 1002}
        self.api = QueryAPI([self.first, self.second])
        self.token = secrets.token_urlsafe(32)
        self.bridge_id = str(uuid4())
        self.reader = LocalReader(bridge_id=self.bridge_id, origins=["https://analyzer.example"],
                                  access_digest=token_digest(self.token), sources=self.sources,
                                  terminals=ReadOnlyTerminals(self.api, lambda: self.running.copy()))

    async def request(self, path=BRIDGE_ROUTE, *, method="GET", host="127.0.0.1:8765",
                      origin="https://analyzer.example", token=True):
        headers = [(b"host", host.encode()), (b"origin", origin.encode())]
        if token:
            headers.append((b"authorization", f"Bearer {self.token}".encode()))
        if method == "OPTIONS":
            headers.extend([(b"access-control-request-method", b"GET"),
                            (b"access-control-request-headers", b"Authorization"),
                            (b"access-control-request-private-network", b"true")])
        output = []

        async def send(data):
            output.append(data)

        await self.reader({"type": "http", "scheme": "http", "method": method, "path": path,
                           "query_string": b"", "headers": headers}, None, send)
        body = output[1].get("body")
        return output[0]["status"], dict(output[0]["headers"]), json.loads(body) if body else None

    async def test_local_network_and_read_only_routes(self):
        status, headers, _ = await self.request(method="OPTIONS", token=False)
        self.assertEqual(status, 204)
        self.assertEqual(headers[b"access-control-allow-private-network"], b"true")
        self.assertEqual((await self.request(token=False))[0], 401)
        self.assertEqual((await self.request(host="other.example:8765"))[0], 403)
        self.assertEqual((await self.request(origin="https://other.example"))[0], 403)
        self.assertEqual((await self.request(method="POST"))[0], 405)
        self.assertEqual((await self.request("/v1/login-preview", method="POST"))[0], 404)
        self.assertEqual((await self.request("/v1/snapshot", method="POST"))[0], 404)
        self.assertEqual(self.api.connections, [])

    async def test_multiple_terminals_follow_manual_account_changes(self):
        status, _, roster = await self.request()
        self.assertEqual(status, 200)
        self.assertEqual(roster["protocol"], BRIDGE_PROTOCOL)
        self.assertEqual([(item["login"], item["server"]) for item in roster["accounts"]],
                         [("123", "Broker A"), ("123", "Broker B")])

        self.api.accounts[self.first.terminal].login = 345
        first = await self.request(f"/v2/accounts/{account_source_id(self.first)}/sync")
        self.assertEqual((first[0], first[2]["code"]), (409, "account_mismatch"))

        self.assertNotIn(self.paths[0], self.reader.terminals.health)
        _, _, after_change = await self.request()
        self.assertEqual(after_change["accounts"][0]["login"], "345")
        new_id = after_change["accounts"][0]["accountId"]
        self.assertNotEqual(new_id, account_source_id(self.first))
        self.assertEqual((await self.request(f"/v2/accounts/{account_source_id(self.first)}/sync"))[0], 404)
        self.assertEqual((await self.request(f"/v2/accounts/{new_id}/sync"))[2]["identity"]["login"], "345")
        self.assertEqual(after_change["accounts"][1]["login"], "123")
        second = await self.request(f"/v2/accounts/{account_source_id(self.second)}/sync")
        self.assertEqual(second[0], 200)
        self.assertEqual(second[2]["identity"]["server"], "Broker B")

    async def test_local_snapshot_rejects_account_changes_during_a_read(self):
        self.api.after_orders = lambda: setattr(self.api.accounts[self.first.terminal], "login", 987)
        status, _, body = await self.request(f"/v2/accounts/{account_source_id(self.first)}/sync")
        self.assertEqual(status, 409)
        self.assertEqual(body["code"], "account_mismatch")

    async def test_local_duplicate_survives_one_deselection_and_an_offline_peer(self):
        self.api.accounts[self.second.terminal].server = self.first.server
        _, _, roster = await self.request()
        self.assertEqual(len(roster["accounts"]), 1)
        self.reader.sources = {self.sources[1].id: self.sources[1]}
        self.running.pop(self.paths[1])
        _, _, after = await self.request()
        self.assertEqual(after["accounts"][0]["accountId"], roster["accounts"][0]["accountId"])
        self.assertEqual(after["accounts"][0]["health"][0]["status"], "offline")
        self.assertEqual(after["accounts"][0]["health"][0]["id"], self.sources[1].id)

    async def test_stopped_terminal_stays_listed_without_sdk_connection(self):
        await self.request()
        self.api.connections.clear()
        self.running.pop(self.paths[0])
        _, _, roster = await self.request()
        self.assertEqual((roster["accounts"][0]["health"][0]["status"], roster["accounts"][0]["login"]), ("offline", "123"))
        status, _, body = await self.request(f"/v2/accounts/{account_source_id(self.first)}/sync")
        self.assertEqual(status, 409)
        self.assertEqual(body["code"], "offline")
        self.assertTrue(all(path == self.second.terminal for path, _ in self.api.connections))
