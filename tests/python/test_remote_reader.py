import asyncio
import json
import secrets
import subprocess
import sys
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

from bridge.branding import BRIDGE_VERSION
from bridge.remote.remote_reader import (
    BRIDGE_ROUTE, LocalReader, RemoteReader, account_source_id, index_sources, normalize_website_origins,
    token_digest,
)
from bridge.remote.terminal_reader import HEALTH_IPC_TIMEOUT, IPC_TIMEOUT, LocalSource, ReadOnlyTerminals, Source


class QueryAPI:
    def __init__(self, sources):
        self.active = None
        self.connections = []
        self.history_calls = []
        self.after_orders = lambda: None
        self.terminals = {
            source.terminal: SimpleNamespace(path=str(Path(source.terminal).parent), data_path=source.data_path, connected=True)
            for source in sources
        }
        self.accounts = {
            source.terminal: SimpleNamespace(
                login=int(source.login), server=source.server, company="Fixture", currency="USD",
                balance=100 + index, credit=0, equity=100 + index, profit=0, margin=0, margin_free=100 + index,
                trade_allowed=True, trade_expert=True,
            )
            for index, source in enumerate(sources)
        }

    def initialize(self, path, *, timeout):
        if self.active is not None:
            raise AssertionError("A second SDK connection overlapped the first one.")
        self.connections.append((path, timeout))
        self.active = path
        return True

    def shutdown(self):
        self.active = None

    def terminal_info(self):
        return self.terminals[self.active]

    def account_info(self):
        return self.accounts[self.active]

    def last_error(self):
        return (-1, "Fixture error")

    def history_orders_total(self, start, end):
        return 0

    def history_deals_total(self, start, end):
        return 0

    def history_orders_get(self, start, end):
        self.history_calls.append((self.active, "orders"))
        self.after_orders()
        return ()

    def history_deals_get(self, start, end):
        self.history_calls.append((self.active, "deals"))
        return ()

    def positions_get(self):
        self.history_calls.append((self.active, "positions"))
        return ()


class RemoteReaderTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.origin = "https://analyzer.example"
        self.token = secrets.token_urlsafe(32)
        self.a = self.source("a", "Broker-A")
        self.b = self.source("b", "Broker-B")
        self.running = {Path(self.a.terminal): 1000, Path(self.b.terminal): 1001}
        self.api = QueryAPI([self.a, self.b])
        self.terminals = ReadOnlyTerminals(self.api, lambda: self.running.copy())
        self.app = RemoteReader(
            bridge_id=str(uuid4()), address="https://vps.example:8443", origin=self.origin,
            access_digest=token_digest(self.token), sources=[self.a, self.b], terminals=self.terminals,
        )

    def source(self, suffix, broker):
        return Source(f"account-{suffix}", f"Account {suffix}", "123", broker,
                      str(self.root / suffix / "terminal64.exe"), str(self.root / f"data-{suffix}"))

    async def request(self, path=BRIDGE_ROUTE, *, method="GET", origin=None, token=True, host="vps.example:8443", scheme="https", query=b"", extra_headers=(), client=("198.51.100.10", 54321)):
        headers = [(b"host", host.encode()), *extra_headers]
        if origin != "":
            headers.append((b"origin", (origin or self.origin).encode()))
        if token:
            headers.append((b"authorization", ("Bearer " + (self.token if token is True else token)).encode()))
        if method == "OPTIONS":
            headers.extend([
                (b"access-control-request-method", b"GET"),
                (b"access-control-request-headers", b"authorization"),
            ])
        sent = []

        async def send(message):
            sent.append(message)

        await self.app({
            "type": "http", "method": method, "path": path, "scheme": scheme,
            "query_string": query, "headers": headers, "client": client,
        }, None, send)
        response_headers = dict(sent[0]["headers"])
        raw_body = b"".join(msg["body"] for msg in sent[1:])
        if response_headers.get(b"content-encoding") == b"gzip":
            import gzip as _gzip
            raw_body = _gzip.decompress(raw_body)
        if b"ndjson" in response_headers.get(b"content-type", b""):
            return sent[0]["status"], response_headers, raw_body.splitlines(keepends=True)
        return sent[0]["status"], response_headers, json.loads(raw_body or b"null")

    async def test_preflight_auth_and_methods(self):
        status, headers, _ = await self.request(method="OPTIONS", token=False)
        self.assertEqual(status, 204)
        self.assertEqual(headers[b"access-control-allow-origin"], self.origin.encode())
        self.assertEqual(headers[b"access-control-allow-methods"], b"GET")
        self.assertEqual((await self.request(token=False))[0], 401)
        self.assertEqual((await self.request(token="x" * 43))[0], 401)
        self.assertEqual((await self.request(method="POST"))[0], 405)
        self.assertEqual((await self.request("/v1/snapshot"))[0], 404)
        self.assertEqual((await self.request(query=b"login=123"))[0], 404)
        self.assertEqual((await self.request(scheme="http"))[0], 403)
        self.assertEqual((await self.request(host="other.example"))[0], 403)
        status, headers, _ = await self.request(origin="https://other.example")
        self.assertEqual(status, 403)
        self.assertNotIn(b"access-control-allow-origin", headers)
        self.assertEqual((await self.request(f"/v2/accounts/{account_source_id(self.a)}/sync", method="POST"))[0], 405)
        self.assertEqual(self.api.connections, [])

    async def test_roster_and_snapshot_use_the_current_protocol(self):
        status, _, roster = await self.request(BRIDGE_ROUTE)
        self.assertEqual(status, 200)
        self.assertEqual(roster["protocol"], 2)
        self.assertEqual((await self.request(BRIDGE_ROUTE, token=False))[0], 401)
        self.assertEqual((await self.request(BRIDGE_ROUTE, method="POST"))[0], 405)
        status, _, snapshot = await self.request(f"/v2/accounts/{account_source_id(self.a)}/sync")
        self.assertEqual(status, 200, snapshot)
        self.assertEqual(snapshot["accountId"], account_source_id(self.a))
        self.assertEqual(snapshot["history"]["mode"], "replaceAll")

    def configure_websites(self, addresses, local):
        common = dict(bridge_id=self.app.bridge_id, access_digest=token_digest(self.token), terminals=self.terminals)
        if local:
            self.app = LocalReader(**common, origins=[addresses], sources=[LocalSource.from_path(Path(self.a.terminal))])
        else:
            self.app = RemoteReader(**common, address="https://vps.example:8443", origin=addresses, sources=[self.a])

    async def test_website_lists_allow_only_the_configured_origins(self):
        development = "http://127.0.0.1:5173"
        origins = f"{self.origin}/analyzer/， {development}/, {self.origin}"
        self.assertEqual(normalize_website_origins([origins]), (self.origin, development))
        for local in (False, True):
            with self.subTest(loopback=local):
                self.configure_websites(origins, local)
                transport = dict(host="127.0.0.1:8765", scheme="http") if local else {}
                for address in (self.origin, development):
                    status, headers, _ = await self.request(BRIDGE_ROUTE, origin=address, **transport)
                    self.assertEqual(status, 200)
                    self.assertEqual(headers[b"access-control-allow-origin"], address.encode())
                status, headers, _ = await self.request(BRIDGE_ROUTE, origin="http://127.0.0.1:5174", **transport)
                self.assertEqual(status, 403)
                self.assertNotIn(b"access-control-allow-origin", headers)

    async def test_wildcard_allows_any_website_with_a_pairing_code(self):
        for local in (False, True):
            with self.subTest(loopback=local):
                self.configure_websites(" * ", local)
                origin = "https://independent.example"
                transport = dict(host="127.0.0.1:8765", scheme="http") if local else {}
                status, headers, _ = await self.request(BRIDGE_ROUTE, method="OPTIONS", token=False, origin=origin, **transport)
                self.assertEqual(status, 204)
                self.assertEqual(headers[b"access-control-allow-origin"], b"*")
                self.assertEqual(headers[b"access-control-allow-headers"],
                                 b"Authorization, X-Sync-Cursor, X-Sync-Mode, X-Sync-Retry, X-Roster-Revision")
                self.assertNotIn(b"access-control-allow-credentials", headers)
                self.assertEqual((await self.request(BRIDGE_ROUTE, origin=origin, token=False, **transport))[0], 401)
                self.assertEqual((await self.request(BRIDGE_ROUTE, origin=origin, token="x" * 43, **transport))[0], 401)
                self.assertEqual((await self.request(BRIDGE_ROUTE, origin=origin, **transport))[0], 200)
                self.assertEqual((await self.request(BRIDGE_ROUTE, origin="", **transport))[0], 403)
                self.assertEqual((await self.request(BRIDGE_ROUTE, origin=origin, method="POST", **transport))[0], 405)
                self.assertEqual((await self.request(BRIDGE_ROUTE, origin=origin, host="wrong.example",
                                                     scheme=transport.get("scheme", "https")))[0], 403)

    def test_website_lists_reject_invalid_entries_or_a_mixed_wildcard(self):
        for addresses in ("", "*,https://analyzer.example", "https://analyzer.example,", "https://*",
                          "https://account:password@analyzer.example"):
            with self.subTest(addresses=addresses):
                with self.assertRaises(ValueError):
                    self.configure_websites(addresses, local=False)

    async def test_custom_loopback_port_and_host_check(self):
        self.app = LocalReader(
            bridge_id=str(uuid4()), origins=[self.origin], access_digest=token_digest(self.token),
            sources=[LocalSource.from_path(Path(self.a.terminal))], terminals=self.terminals,
            host="::1", port=9180,
        )
        status, _, roster = await self.request(BRIDGE_ROUTE, host="[::1]:9180", scheme="http")
        self.assertEqual(status, 200)
        self.assertEqual(roster["accounts"][0]["login"], "123")
        self.assertEqual((await self.request(BRIDGE_ROUTE, host="vps.example:9180", scheme="http"))[0], 403)

    async def test_independent_fixed_accounts(self):
        status, headers, data = await self.request()
        self.assertEqual(status, 200)
        self.assertEqual(headers[b"cache-control"], b"no-store")
        self.assertEqual([row["health"][0]["status"] for row in data["accounts"]], ["ready", "ready"])
        self.assertNotIn("terminal", data["accounts"][0])
        selected = (self.a, self.b)
        responses = await asyncio.gather(*(self.request(f"/v2/accounts/{account_source_id(source)}/sync") for source in selected))
        for index, (source, (status, _, data)) in enumerate(zip(selected, responses)):
            self.assertEqual(status, 200)
            self.assertEqual(data["accountId"], account_source_id(source))
            self.assertEqual(data["identity"]["server"], source.server)
            self.assertEqual(data["check"]["balance"], 100 + index)
        self.assertIsNone(self.api.active)

    async def test_roster_distinguishes_mt5_health_and_preserves_bound_identity(self):
        self.configure_websites(self.origin, local=False)
        account = self.api.accounts[self.a.terminal]
        terminal = self.api.terminals[self.a.terminal]
        for expected, connected, active_account in (
            ("disconnected", False, account),
            ("not_signed_in", True, None),
            ("account_mismatch", True, SimpleNamespace(login=456, server=self.a.server)),
            ("ready", True, account),
        ):
            with self.subTest(expected=expected):
                self.terminals.health.clear()
                terminal.connected = connected
                self.api.accounts[self.a.terminal] = active_account
                status, _, roster = await self.request()
                self.assertEqual(status, 200)
                row = roster["accounts"][0]
                self.assertEqual((row["health"][0]["status"], row["login"], row["server"]),
                                 (expected, self.a.login, self.a.server))
        with patch.object(self.api, "initialize", return_value=False):
            self.terminals.health.clear()
            _, _, roster = await self.request()
            self.assertEqual(roster["accounts"][0]["health"][0]["status"], "mt5_ipc_unavailable")
            status, _, error = await self.request(f"/v2/accounts/{account_source_id(self.a)}/sync")
            self.assertEqual((status, error["code"]), (409, "mt5_ipc_unavailable"))
        with patch.object(self.terminals, "processes", side_effect=OSError("Process scan failed")):
            _, _, roster = await self.request()
            self.assertEqual(roster["accounts"][0]["health"][0]["status"], "terminal_unavailable")
        self.assertEqual(self.api.history_calls, [])

    async def test_unbound_remote_terminal_reports_issues_without_exposing_account_or_history(self):
        pending = LocalSource.from_path(Path(self.a.terminal))
        self.app.sources = index_sources([self.b])
        self.app.pending_sources = index_sources([pending])
        self.running.pop(Path(self.b.terminal))
        with patch.object(self.api, "initialize", return_value=False):
            self.assertEqual((await self.request(token=False))[0], 401)
            status, _, roster = await self.request()
            self.assertEqual(status, 200)
            self.assertEqual([row["accountId"] for row in roster["accounts"]], [account_source_id(self.b)])
            self.assertEqual(roster["pending"], [{
                "id": pending.id, "platform": "mt5",
                "status": "mt5_ipc_unavailable", "checkedAtMs": roster["pending"][0]["checkedAtMs"],
            }])
            self.assertEqual((await self.request(f"/v2/accounts/{pending.id}/sync"))[0], 404)
        self.terminals.health.clear()
        self.assertEqual((await self.request())[2]["pending"][0]["status"], "ready")
        self.app.pending_sources = {}
        self.assertEqual((await self.request())[2]["pending"], [])
        self.assertEqual(self.api.history_calls, [])

    async def test_desktop_and_http_rosters_share_probe_and_never_cache_history_authority(self):
        self.configure_websites(self.origin, local=False)
        executable = Path(self.a.terminal)
        local = LocalSource.from_path(executable)
        desktop, (_, _, roster) = await asyncio.gather(
            asyncio.to_thread(self.terminals.roster, [local]), self.request(),
        )
        row = roster["accounts"][0]
        self.assertEqual((row["health"][0]["status"], row["health"][0]["checkedAtMs"]), ("ready", int(desktop[0]["checkedAt"] * 1000)))
        self.assertEqual(self.api.connections, [(self.a.terminal, HEALTH_IPC_TIMEOUT)])
        self.assertEqual(self.api.history_calls, [])

        self.api.accounts[self.a.terminal].login = 456
        _, _, roster = await self.request()
        self.assertEqual(roster["accounts"][0]["health"][0]["status"], "ready")
        status, _, rejected = await self.request(f"/v2/accounts/{account_source_id(self.a)}/sync")
        self.assertEqual((status, rejected["code"]), (409, "account_mismatch"))
        self.assertEqual(self.api.connections[-1], (self.a.terminal, IPC_TIMEOUT))
        self.assertEqual(self.api.history_calls, [])
        _, _, roster = await self.request()
        self.assertEqual(roster["accounts"][0]["health"][0]["status"], "account_mismatch")
        self.assertEqual(len(self.api.connections), 3)

        self.api.accounts[self.a.terminal].login = int(self.a.login)
        self.running[executable] += 1
        _, _, roster = await self.request()
        self.assertEqual(roster["accounts"][0]["health"][0]["status"], "ready")
        self.assertEqual(len(self.api.connections), 4)
        self.running.pop(executable)
        _, _, roster = await self.request()
        self.assertEqual(roster["accounts"][0]["health"][0]["status"], "offline")
        self.assertEqual(len(self.api.connections), 4)

    async def test_windows_roster_scans_process_list_twice_per_batch(self):
        images = {pid: path for path, pid in self.running.items()}
        with (patch("bridge.remote.terminal_reader.running_terminals", side_effect=self.running.copy) as scan,
              patch("bridge.remote.terminal_reader.process_image", side_effect=images.get) as image):
            terminals = ReadOnlyTerminals(self.api, scan)
            rows = terminals.roster([self.a, self.b])
            self.assertEqual([row["status"] for row in rows], ["ready", "ready"])
            self.assertEqual(scan.call_count, 2)
            self.assertEqual(image.call_count, 4)
            self.assertFalse(self.api.history_calls)

    async def test_busy_sdk_defers_checking_and_does_not_replay_an_expired_disconnect(self):
        self.configure_websites(self.origin, local=False)
        executable = Path(self.a.terminal)
        with self.terminals.lock:
            _, _, roster = await asyncio.wait_for(self.request(), timeout=2)
        row = roster["accounts"][0]
        self.assertEqual((row["health"][0]["status"], row["health"][0]["checkedAtMs"]), ("checking", None))
        self.assertEqual(self.api.connections, [])

        self.api.terminals[self.a.terminal].connected = False
        _, _, roster = await self.request()
        self.assertEqual(roster["accounts"][0]["health"][0]["status"], "disconnected")
        sample = self.terminals.health[executable]
        self.terminals.health[executable] = replace(sample, valid_until=0)
        self.api.terminals[self.a.terminal].connected = True
        with self.terminals.lock:
            _, _, roster = await asyncio.wait_for(self.request(), timeout=2)
        row = roster["accounts"][0]
        self.assertEqual((row["health"][0]["status"], row["health"][0]["checkedAtMs"]), ("checking", int(sample.checked_at * 1000)))
        self.assertEqual(len(self.api.connections), 1)
        _, _, roster = await self.request()
        self.assertEqual(roster["accounts"][0]["health"][0]["status"], "ready")

    async def test_roster_budget_defers_remaining_probes_until_next_pass(self):
        from bridge.remote import terminal_reader

        ticks = 100.0
        real_time = terminal_reader.time
        probe = self.terminals.probe_health

        def probe_past_budget(path, pid):
            nonlocal ticks
            ticks += terminal_reader.HEALTH_SCAN_BUDGET + 0.1
            return probe(path, pid)

        with (patch.object(terminal_reader, "time", SimpleNamespace(time=real_time.time, monotonic=lambda: ticks)),
              patch.object(self.terminals, "probe_health", side_effect=probe_past_budget)):
            _, _, roster = await self.request()
            self.assertEqual([row["health"][0]["status"] for row in roster["accounts"]], ["ready", "checking"])
            self.assertEqual(len(self.api.connections), 1)
            _, _, roster = await self.request()
            self.assertEqual([row["health"][0]["status"] for row in roster["accounts"]], ["ready", "ready"])
        self.assertEqual(len(self.api.connections), 2)
        self.assertEqual(self.api.history_calls, [])

    async def test_sharing_and_unsharing_apply_to_the_running_reader(self):
        for local in (False, True):
            with self.subTest(loopback=local):
                self.configure_websites(self.origin, local)
                transport = dict(host="127.0.0.1:8765", scheme="http") if local else {}
                source = next(iter(self.app.sources.values()))
                route = f"/v2/accounts/{account_source_id(self.a)}/sync"
                self.assertEqual((await self.request(route, **transport))[0], 200)

                self.app.sources = index_sources([])
                status, _, roster = await self.request(BRIDGE_ROUTE, **transport)
                self.assertEqual(status, 200)
                self.assertEqual(roster["accounts"], [])
                status, _, result = await self.request(route, **transport)
                self.assertEqual((status, result["code"]), (404, "remote_source_not_found"))

                self.app.sources = index_sources([replace(source)])
                status, _, roster = await self.request(BRIDGE_ROUTE, **transport)
                self.assertEqual(status, 200)
                self.assertEqual([item["accountId"] for item in roster["accounts"]], [account_source_id(self.a)])
                self.assertEqual((await self.request(route, **transport))[0], 200)

    async def test_duplicate_account_uses_one_stable_route_and_retries_a_second_terminal(self):
        first = replace(self.a, label="MT5-2")
        second = replace(self.b, label="MT5-10", server=first.server.lower())
        self.api.accounts[second.terminal].server = first.server
        self.app.sources = index_sources([second, first])
        _, _, roster = await self.request()
        self.assertEqual(len(roster["accounts"]), 1)
        row = roster["accounts"][0]
        self.assertEqual([r["id"] for r in row["health"]], [first.id, second.id])
        self.assertNotIn("MT5-", json.dumps(row))
        self.assertEqual(row["accountId"], account_source_id(second))
        self.assertEqual(row["live"]["balance"], 100)
        route = f"/v2/accounts/{row['accountId']}/sync"
        self.assertEqual((await self.request(f"/v2/accounts/{first.id}/sync"))[0], 404)
        self.api.terminals[first.terminal].connected = False
        status, _, result = await self.request(route)
        self.assertEqual((status, result["accountId"]), (200, row["accountId"]))
        self.assertEqual(result["check"]["balance"], 101)
        _, _, current = await self.request()
        self.assertEqual(current["accounts"][0]["live"]["balance"], 101)
        self.assertEqual([item["status"] for item in current["accounts"][0]["health"]], ["disconnected", "ready"])
        self.app.sources = index_sources([second])
        _, _, changed = await self.request()
        self.assertEqual(changed["accounts"][0]["accountId"], row["accountId"])
        self.assertEqual(changed["accounts"][0]["health"][0]["id"], second.id)
        self.assertEqual((await self.request(route))[0], 200)

    async def test_unshared_binding_is_omitted_from_an_in_progress_roster(self):
        def unshare():
            self.app.sources = index_sources([self.b])
            return self.running.copy()

        with patch.object(self.terminals, "processes", side_effect=unshare):
            status, _, roster = await self.request(BRIDGE_ROUTE)
        self.assertEqual(status, 200)
        self.assertEqual([item["accountId"] for item in roster["accounts"]], [account_source_id(self.b)])

    async def test_roster_retries_if_a_checked_account_changes_during_the_read(self):
        new = replace(self.a, id="replacement", login="456")

        def switch_account():
            self.app.sources = index_sources([new, self.b])
            return self.running.copy()

        with patch.object(self.terminals, "processes", side_effect=switch_account):
            status, _, roster = await self.request()
        self.assertEqual(status, 200)
        self.assertEqual([row["accountId"] for row in roster["accounts"]], [account_source_id(new), account_source_id(self.b)])
        self.assertEqual((await self.request(f"/v2/accounts/{account_source_id(self.a)}/sync"))[0], 404)

    async def test_sdk_is_free_during_history_conversion(self):
        from bridge.remote.account_sync import SyncBatch
        finish = SyncBatch.finish

        def convert(*args):
            self.assertFalse(self.terminals.lock.locked())
            self.assertIsNone(self.api.active)
            return finish(*args)

        with patch.object(SyncBatch, "finish", convert):
            self.assertEqual((await self.request(f"/v2/accounts/{account_source_id(self.a)}/sync"))[0], 200)

    async def test_concurrent_syncs_share_only_the_current_acquisition(self):
        path = f"/v2/accounts/{account_source_id(self.a)}/sync"
        first, second = await asyncio.gather(self.request(path), self.request(path))
        self.assertEqual((first[0], second[0]), (200, 200))
        self.assertEqual(first[2]["nextCursor"], second[2]["nextCursor"])
        self.assertEqual(self.api.history_calls.count((self.a.terminal, "positions")), 1)
        self.assertFalse(self.app.flights)
        self.api.accounts[self.a.terminal].login = 456
        self.assertEqual((await self.request(path))[0], 409)

    async def test_queued_snapshot_for_a_replaced_binding_does_not_read_history(self):
        self.app.read_slots = asyncio.Semaphore(0)
        pending = asyncio.create_task(self.request(f"/v2/accounts/{account_source_id(self.a)}/sync"))
        await asyncio.sleep(0)
        self.app.sources = index_sources([replace(self.a), self.b])
        self.app.read_slots.release()
        status, _, result = await pending
        self.assertEqual((status, result["code"]), (404, "remote_source_not_found"))
        self.assertEqual(self.api.history_calls, [])

    async def test_sync_discards_results_when_sharing_changes_during_the_read(self):
        self.api.after_orders = lambda: setattr(self.app, "sources", index_sources([replace(self.a), self.b]))
        status, _, result = await self.request(f"/v2/accounts/{account_source_id(self.a)}/sync")
        self.assertEqual((status, result["code"]), (404, "remote_source_not_found"))
        self.assertTrue(self.api.history_calls)
        self.assertIsNone(self.api.active)

    async def test_changed_account_is_rejected_before_querying_history(self):
        self.api.accounts[self.a.terminal].server = self.b.server
        status, _, data = await self.request(f"/v2/accounts/{account_source_id(self.a)}/sync")
        self.assertEqual((status, data["code"]), (409, "account_mismatch"))
        self.assertEqual(self.api.history_calls, [])
        self.assertEqual((await self.request(f"/v2/accounts/{account_source_id(self.b)}/sync"))[0], 200)

    async def test_account_change_during_read_discards_results(self):
        self.api.after_orders = lambda: setattr(self.api.accounts[self.a.terminal], "login", 456)
        status, _, data = await self.request(f"/v2/accounts/{account_source_id(self.a)}/sync")
        self.assertEqual((status, data["code"]), (409, "account_mismatch"))
        self.assertEqual(self.api.history_calls, [(self.a.terminal, "orders")])
        self.assertIsNone(self.api.active)

    async def test_stopped_terminal_never_initializes_and_restarted_terminal_discards_results(self):
        path = Path(self.a.terminal)
        self.running.pop(path)
        self.assertEqual((await self.request())[2]["accounts"][0]["health"][0]["status"], "offline")
        status, _, data = await self.request(f"/v2/accounts/{account_source_id(self.a)}/sync")
        self.assertEqual((status, data["code"]), (409, "offline"))
        self.assertNotIn(str(path), [terminal for terminal, _ in self.api.connections])
        self.running[path] = 1002
        self.api.after_orders = lambda: self.running.update({path: 1003})
        status, _, data = await self.request(f"/v2/accounts/{account_source_id(self.a)}/sync")
        self.assertEqual((status, data["code"]), (409, "offline"))

    async def test_wrong_data_folder_and_incomplete_history_are_rejected(self):
        self.api.terminals[self.a.terminal].data_path = self.b.data_path
        status, _, data = await self.request(f"/v2/accounts/{account_source_id(self.a)}/sync")
        self.assertEqual((status, data["code"]), (409, "terminal_mismatch"))
        self.assertEqual(self.api.history_calls, [])
        self.api.terminals[self.a.terminal].data_path = self.a.data_path
        with patch.object(self.api, "history_deals_get", return_value=None):
            status, _, data = await self.request(f"/v2/accounts/{account_source_id(self.a)}/sync")
        self.assertEqual((status, data["code"]), (409, "history_unavailable"))
        with patch.object(self.api, "history_orders_total", return_value=3000):
            status, _, data = await self.request(f"/v2/accounts/{account_source_id(self.a)}/sync")
        self.assertEqual((status, data["code"]), (413, "history_too_large"))

    async def test_sync_counts_cover_full_history_and_fail_closed_on_inconsistent_reads(self):
        route = f"/v2/accounts/{account_source_id(self.a)}/sync"
        with patch.object(self.api, "history_deals_total", return_value=7) as count:
            status, _, data = await self.request(route)
            self.assertEqual(count.call_args.args[0].timestamp(), 0)
            self.assertEqual((status, data["code"]), (409, "history_unavailable"))
        for bad_count in (None, -1):
            with patch.object(self.api, "history_orders_total", return_value=bad_count):
                status, _, data = await self.request(route)
                self.assertEqual((status, data["code"]), (409, "history_unavailable"))

    async def test_roster_ready_then_history_becomes_consistent_on_retry(self):
        path = f"/v2/accounts/{account_source_id(self.a)}/sync"
        self.assertEqual((await self.request())[2]["accounts"][0]["health"][0]["status"], "ready")
        with patch.object(self.api, "history_deals_total", side_effect=[1] + [0] * 128) as count:
            status, _, result = await self.request(path)
        self.assertEqual(status, 200)
        self.assertEqual(result["check"]["dealsTotal"], 0)
        self.assertEqual([call.args[0].timestamp() for call in count.call_args_list[:2]], [0, 0])
        self.assertEqual(self.api.history_calls[-1][1], "positions")

    async def test_failed_read_returns_only_safe_stage_and_numeric_diagnostics(self):
        path = f"/v2/accounts/{account_source_id(self.a)}/sync"
        with patch.object(self.api, "history_deals_total", return_value=7) as count:
            status, _, result = await self.request(path)
        self.assertEqual(count.call_count, 2)
        self.assertEqual(status, 409)
        self.assertEqual(result, {"code": "history_unavailable", "bridgeVersion": BRIDGE_VERSION,
                                  "stage": "deals", "expected": 7, "received": 0})
        with patch.object(self.api, "positions_get", return_value=None), \
                patch.object(self.api, "last_error", return_value=(-10005, "private terminal path")):
            status, _, result = await self.request(path)
        self.assertEqual(status, 409)
        self.assertEqual(result, {"code": "history_unavailable", "bridgeVersion": BRIDGE_VERSION,
                                  "stage": "positions", "sdkCode": -10005})

    async def test_retry_rejects_account_change(self):
        path = f"/v2/accounts/{account_source_id(self.a)}/sync"

        def change_account(_delay):
            self.api.accounts[self.a.terminal].login = 456
        with patch.object(self.api, "history_orders_get", return_value=None) as orders, \
                patch("bridge.remote.remote_reader.asyncio.sleep", side_effect=change_account):
            status, _, result = await self.request(path)
        self.assertEqual((status, result["code"]), (409, "account_mismatch"))
        self.assertEqual(orders.call_count, 1)
        self.assertIsNone(self.api.active)

    async def test_mt5_snapshot_does_not_follow_redirected_data_folder(self):
        registered = Path(self.a.data_path)
        replacement = Path(self.b.data_path)
        self.api.terminals[self.a.terminal].data_path = str(replacement)
        resolve = Path.resolve

        def resolve_with_redirect(path, *args, **kwargs):
            return replacement if path == registered else resolve(path, *args, **kwargs)

        with patch.object(Path, "resolve", resolve_with_redirect):
            status, _, data = await self.request(f"/v2/accounts/{account_source_id(self.a)}/sync")
        self.assertEqual((status, data["code"]), (409, "terminal_mismatch"))
        self.assertEqual(self.api.history_calls, [])

    async def test_remote_client_can_only_read_registered_sources(self):
        self.assertEqual((await self.request(f"/v2/accounts/unknown/snapshot"))[0], 404)
        self.assertEqual(self.api.connections, [])
        with self.assertRaises(ValueError):
            Source("../account-a", "Invalid", "123", self.a.server, self.a.terminal, self.a.data_path)

    async def test_unified_sources_endpoint_returns_bridge_version_and_live_balances(self):
        status, headers, roster = await self.request(BRIDGE_ROUTE)
        self.assertEqual(status, 200)
        self.assertEqual(headers[b"x-bridge-version"], BRIDGE_VERSION.encode("ascii"))
        self.assertEqual(roster["bridgeVersion"], BRIDGE_VERSION)
        self.assertEqual(
            [(row["accountId"], row["health"][0]["status"], row["live"]["balance"]) for row in roster["accounts"]],
            [
                (account_source_id(self.a), "ready", 100),
                (account_source_id(self.b), "ready", 101),
            ],
        )
        self.assertEqual(self.api.history_calls, [])

        # Mismatched accounts never leak live balances.
        self.terminals.health.clear()
        self.api.accounts[self.a.terminal].login = 999
        status, _, roster = await self.request(BRIDGE_ROUTE)
        self.assertEqual(status, 200)
        self.assertEqual(roster["accounts"][0]["health"][0]["status"], "account_mismatch")
        self.assertIsNone(roster["accounts"][0]["live"])
        self.assertEqual(roster["accounts"][1]["live"]["balance"], 101)

    async def test_sync_rejects_v1_paths_queries_and_bad_tokens(self):
        path = f"/v2/accounts/{account_source_id(self.a)}/sync"
        for query in (b"since=1765000000", b"account=1", b"token=secret"):
            self.assertEqual((await self.request(path, query=query))[0], 404)
        for removed in ("/v1/sources", path.replace("sync", "execution-quality"), path.replace("sync", "snapshot")):
            self.assertEqual((await self.request(removed))[0], 404)
        for header in ((b"x-sync-mode", b"bad"), (b"x-sync-cursor", b"not a token")):
            self.assertEqual((await self.request(path, extra_headers=[header]))[0], 400)
        self.assertFalse(self.api.connections)

    async def test_incomplete_roster_does_not_infer_removals_from_missing_rows(self):
        _, _, base = await self.request()
        previous = [(b"x-roster-revision", base["rosterRevision"].encode())]
        self.app.sources = index_sources([self.b])
        self.app.pending_sources = index_sources([LocalSource(self.a.id, self.a.label, self.a.terminal)])
        _, _, pending = await self.request(extra_headers=previous)
        self.assertFalse(pending["complete"])
        self.assertEqual(pending["removedAccountIds"], [])
        self.app.sources = {}
        _, _, removed = await self.request(extra_headers=previous)
        self.assertEqual(removed["baseRosterRevision"], base["rosterRevision"])
        self.assertEqual(removed["removedAccountIds"], [account_source_id(self.b)])
        _, _, unknown = await self.request(extra_headers=[(b"x-roster-revision", b"unknown")])
        self.assertNotIn("removedAccountIds", unknown)

    async def test_sync_round_trip_cursors_overlap_and_price_independent_digests(self):
        from tests.python.test_mt5_execution import order, specs
        stamp = 1700000000
        orders = [order(4), order(4), order(4)]
        for item, (ticket, elapsed) in zip(orders, enumerate((0, 85000, 87000), 1)):
            item.ticket = ticket
            item.time_done_msc = (stamp + elapsed) * 1000 + ticket
        deals = [SimpleNamespace(ticket=1, order=0, position_id=0, time=stamp, time_msc=stamp * 1000,
                                 symbol="", type=2, entry=0, volume=0, price=0, profit=100, commission=0, swap=0,
                                 fee=0, magic=0, comment="deposit")]
        positions = [SimpleNamespace(ticket=2, identifier=2, time_msc=stamp * 1000, symbol="XAUUSD",
                                     type=0, volume=1, price_open=2000, price_current=2010, profit=10,
                                     swap=0, magic=9, comment="long")]
        details = specs(2)
        self.api.symbol_info = lambda symbol: details

        def query(rows, field):
            def read(first, last):
                return tuple(r for r in rows if first.timestamp() <= getattr(r, field) // 1000 <= last.timestamp())
            return read

        self.api.history_orders_get = query(orders, "time_done_msc")
        self.api.history_orders_total = lambda a, b: len(self.api.history_orders_get(a, b))
        self.api.history_deals_get = query(deals, "time_msc")
        self.api.history_deals_total = lambda a, b: len(self.api.history_deals_get(a, b))
        self.api.positions_get = lambda: tuple(positions)
        path = f"/v2/accounts/{account_source_id(self.a)}/sync"

        async def sync(base=None, full=False, route=path):
            args = [(b"x-sync-mode", b"full" if full else b"auto")]
            if base:
                args.append((b"x-sync-cursor", base.encode()))
            status, _, data = await self.request(route, extra_headers=args)
            self.assertEqual(status, 200, data)
            self.assertEqual(data["baseCursor"], base)
            return data

        _, _, roster = await self.request()
        first = await sync()
        self.assertEqual(first["bindingRevision"], roster["accounts"][0]["bindingRevision"])
        self.assertEqual(first["verifiedScope"], "full")
        self.assertEqual(first["history"]["mode"], "replaceAll")
        self.assertEqual(len(first["history"]["orders"]["rows"]), 3)
        self.assertEqual(first["positions"]["rows"][0][0], "2")
        token = first["nextCursor"]
        details.trade_tick_value_profit = 5.25
        self.api.accounts[self.a.terminal].equity += 1
        positions.clear()
        second = await sync(token)
        self.assertEqual(second["verifiedScope"], "window")
        self.assertEqual(second["history"], {"mode": "unchanged"})
        self.assertEqual(second["positions"], {"mode": "replace", "schema": "positions.1", "rows": []})
        self.assertEqual(second["check"]["equity"], 101)
        unchanged = await sync(second["nextCursor"], full=True)
        self.assertEqual(unchanged["verifiedScope"], "full")
        self.assertEqual(unchanged["history"], {"mode": "unchanged"})
        self.assertEqual(unchanged["positions"], {"mode": "unchanged"})
        # Multiple tabs can reuse the same token. Include all records in the last second.
        late = order(4)
        late.ticket = 4
        late.time_done_msc = orders[-1].time_done_msc - 1
        orders.append(late)
        tail = await sync(token)
        self.assertEqual(tail["history"]["fromMs"], (stamp + 87000) * 1000)
        self.assertEqual(tail["history"]["toExclusiveMs"], orders[2].time_done_msc + 1)
        self.assertEqual([r[0] for r in tail["history"]["orders"]["rows"]], ["3", "4"])
        orders[1].comment = " older correction "
        overlap = await sync(tail["nextCursor"])
        self.assertEqual(overlap["history"]["fromMs"], (stamp + 600) * 1000)
        self.assertEqual(overlap["history"]["orders"]["rows"][0][13], " older correction ")
        self.assertEqual((await sync(overlap["nextCursor"], full=True))["history"]["mode"], "replaceAll")
        unknown = await sync("unknown")
        self.assertEqual(unknown["verifiedScope"], "full")
        other = await sync(token, route=f"/v2/accounts/{account_source_id(self.b)}/sync")
        self.assertEqual(other["verifiedScope"], "full")
        self.assertNotEqual(other["bindingRevision"], first["bindingRevision"])
        self.app.sources = index_sources([replace(self.a)])
        self.assertEqual((await sync(token))["verifiedScope"], "full")

    async def test_ndjson_backpressure_integrity_gzip_and_mid_stream_errors(self):
        import hashlib
        from bridge.mt5_history import HistoryReadError
        from bridge.remote.terminal_reader import TerminalError

        path = f"/v2/accounts/{account_source_id(self.a)}/sync"
        headers = [(b"accept-encoding", b"gzip")]
        fail = None

        def pages(source, since=None, cancelled=None):
            for first in (1, 2001):
                yield {"table": "mt5.orders.1", "rows": [
                    [str(i), "", 1700000000000, 1700000000123, "EURUSD", "buy", "filled",
                     1, 1.01234, None, None, "", "", "EA  备注", None] for i in range(first, first + 2000)
                ]}
            if fail:
                raise fail
            yield {"account": {"server": source.server, "login": source.login, "currency": "USD",
                                "balance": 100, "credit": 0, "profit": 1, "equity": 101},
                   "ordersTotal": 4000, "dealsTotal": 0, "captured": 1700000002}

        self.terminals.mt5_batches = pages
        status, response, lines = await self.request(path, extra_headers=headers)
        self.assertEqual(status, 200)
        self.assertEqual(response[b"content-encoding"], b"gzip")
        frames = list(map(json.loads, lines))
        self.assertEqual([f["type"] for f in frames], ["begin", "part", "part", "end"])
        self.assertEqual([f["seq"] for f in frames[1:-1]], [0, 1])
        self.assertEqual(len({f["batchId"] for f in frames}), 1)
        self.assertEqual(frames[-1]["parts"], 2)
        self.assertEqual(frames[-1]["rows"], {"orders": 4000, "deals": 0, "positions": 0})
        expected = hashlib.sha256(b"".join(hashlib.sha256(line).digest() for line in lines[1:-1])).hexdigest()
        self.assertEqual(frames[-1]["digest"], expected)
        for fail, code in ((HistoryReadError("history_changed"), "history_unavailable"),
                           (TerminalError("account_mismatch", "private"), "account_mismatch")):
            status, _, lines = await self.request(path, extra_headers=headers)
            self.assertEqual(status, 200)
            last = json.loads(lines[-1])
            self.assertEqual((last["type"], last["code"]), ("error", code))
            self.assertNotIn(b"private", lines[-1])
            self.assertNotIn("nextCursor", last)
        self.assertEqual(len(self.app.cursors.entries), 1)
        self.assertNotIn("retryFull", last)

        # A ledger change can request one new acquisition, but no further
        # retry is offered after the browser has exhausted its budget.
        fail = HistoryReadError("history_changed")
        again = [(b"x-sync-mode", b"full"), (b"x-sync-retry", b"1")]
        _, _, first = await self.request(path)
        self.assertTrue(json.loads(first[-1])["retryFull"])
        _, _, second = await self.request(path, extra_headers=again)
        self.assertNotIn("retryFull", json.loads(second[-1]))
        self.assertEqual((await self.request(path, extra_headers=[again[1]]))[0], 400)

        peer = replace(self.b, server=self.a.server)
        self.api.accounts[peer.terminal].server = peer.server
        self.app.sources = index_sources([self.a, peer])
        self.app.failed_terminals.clear()
        await self.request()
        visits = []

        def failover(source, **options):
            nonlocal fail
            visits.append(source.id)
            fail = TerminalError("offline", "gone") if source == self.a else None
            yield from pages(source, **options)

        self.terminals.mt5_batches = failover
        _, _, first = await self.request(path)
        self.assertTrue(json.loads(first[-1])["retryFull"])
        _, _, second = await self.request(path, extra_headers=again)
        self.assertEqual(visits, [self.a.id, peer.id])
        self.assertEqual(json.loads(second[-1])["type"], "end")
        self.assertNotEqual(json.loads(first[0])["bindingRevision"], json.loads(second[0])["bindingRevision"])

    async def test_cancel_waits_for_sdk_and_does_not_pull_another_page(self):
        from threading import Event
        path = f"/v2/accounts/{account_source_id(self.a)}/sync"
        started, release, stopped = Event(), Event(), Event()

        def block(source, *, since, cancelled):
            started.set()
            release.wait(3)
            if cancelled():
                stopped.set()
                return
            yield {}

        self.terminals.mt5_batches = block
        request = asyncio.create_task(self.request(path))
        self.assertTrue(await asyncio.to_thread(started.wait, 2))
        request.cancel()
        await asyncio.sleep(0.02)
        self.assertTrue(self.app.read_slots.locked())
        self.assertFalse(request.done())
        release.set()
        with self.assertRaises(asyncio.CancelledError):
            await request
        self.assertTrue(stopped.is_set())
        self.assertFalse(self.app.read_slots.locked())
        self.assertFalse(self.app.cursors.entries)
        self.assertFalse(self.app.flights)

    async def test_backpressure_is_bounded(self):
        path = f"/v2/accounts/{account_source_id(self.a)}/sync"
        self.app.read_slots = asyncio.Semaphore(0)
        with patch("bridge.remote.remote_reader.QUEUE_TIMEOUT", 0.01):
            status, headers, result = await self.request(path)
        self.assertEqual((status, result["code"]), (503, "bridge_busy"))
        self.assertIn(b"retry-after", headers)
        self.assertEqual(self.app.waiting, 0)
        self.assertFalse(self.app.flights)
        self.assertFalse(self.api.connections)

    async def test_auth_failure_rate_limit_and_exponential_backoff_per_client(self):
        from bridge.remote.remote_reader import AuthRateLimiter

        now = 1000.0
        self.app.auth_limiter = AuthRateLimiter(max_failures=3, base_lockout=5.0, max_lockout=20.0, clock=lambda: now)
        attacker = ("203.0.113.5", 10000)
        legit = ("203.0.113.6", 10001)

        # First 2 invalid attempts return 401; 3rd triggers 5s lockout (429).
        self.assertEqual((await self.request(token="x" * 43, client=attacker))[0], 401)
        self.assertEqual((await self.request(token="x" * 43, client=attacker))[0], 401)
        status, headers, body = await self.request(token="x" * 43, client=attacker)
        self.assertEqual((status, body["code"]), (429, "remote_rate_limited"))
        self.assertEqual(body["bridgeVersion"], BRIDGE_VERSION)
        self.assertEqual(headers[b"retry-after"], b"5")

        # Even valid token is blocked while locked out; other IPs are unaffected.
        status, _, body = await self.request(token=True, client=attacker)
        self.assertEqual((status, body["code"]), (429, "remote_rate_limited"))
        self.assertEqual((await self.request(token=True, client=legit))[0], 200)

        # After 5s, another failure escalates to 10s lockout (exponential backoff).
        now += 5.5
        status, headers, body = await self.request(token="x" * 43, client=attacker)
        self.assertEqual((status, body["code"]), (429, "remote_rate_limited"))
        self.assertEqual(headers[b"retry-after"], b"10")

        # After 10s, a valid token succeeds and resets the failure counter.
        now += 10.5
        self.assertEqual((await self.request(token=True, client=attacker))[0], 200)
        self.assertEqual((await self.request(token="x" * 43, client=attacker))[0], 401)

    @unittest.skipUnless(sys.platform == "win32", "Windows process restriction")
    async def test_windows_job_blocks_process_creation(self):
        script = """
import subprocess
import sys
from bridge.remote.windows_terminals import prevent_terminal_launch
prevent_terminal_launch()
try:
    subprocess.run([sys.executable, "-c", "pass"], check=True)
except OSError:
    sys.exit(0)
sys.exit(1)
"""
        result = await asyncio.to_thread(subprocess.run, [sys.executable, "-c", script], capture_output=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr.decode(errors="replace"))
