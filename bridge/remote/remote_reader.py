"""Authenticated browser access to registered MetaTrader history."""

import asyncio
import gzip
import hashlib
import ipaddress
import math
import re
import secrets
import ssl
import time
import zlib
from collections import OrderedDict
from contextlib import closing
from pathlib import Path
from urllib.parse import urlsplit
from uuid import UUID

from bridge.branding import BRIDGE_VERSION
from bridge.mt5_history import HistoryReadError
from bridge.remote.account_sync import CursorCache, SyncBatch, encode_json
from bridge.remote.terminal_reader import Source, TerminalError


BRIDGE_PROTOCOL = 2
BRIDGE_ROUTE = "/v2/sources"
SYNC_ROUTE = re.compile(r"/v2/accounts/([a-f0-9]{32})/sync")
SYNC_TOKEN = re.compile(rb"[A-Za-z0-9_-]{1,128}")
MAX_PENDING_SYNCS = 8
QUEUE_TIMEOUT = 10
PROGRESS_TIMEOUT = 30
BATCH_TIMEOUT = 300
LOCAL_HOST, LOCAL_PORT = "127.0.0.1", 8765
ACCESS_TOKEN = re.compile(r"[A-Za-z0-9_-]{43}")
MAX_SOURCES = 100
GZIP_MIN_BYTES = 1024
AUTH_MAX_FAILURES = 5
AUTH_BASE_LOCKOUT = 5.0
AUTH_MAX_LOCKOUT = 300.0
AUTH_FAILURE_WINDOW = 300.0
AUTH_MAX_TRACKED_CLIENTS = 1024


class AuthRateLimiter:
    """Rate-limit repeated invalid pairing codes per client IP with exponential backoff."""

    def __init__(
        self,
        *,
        max_failures=AUTH_MAX_FAILURES,
        base_lockout=AUTH_BASE_LOCKOUT,
        max_lockout=AUTH_MAX_LOCKOUT,
        failure_window=AUTH_FAILURE_WINDOW,
        max_clients=AUTH_MAX_TRACKED_CLIENTS,
        clock=time.monotonic,
    ):
        self.max_failures = max_failures
        self.base_lockout = base_lockout
        self.max_lockout = max_lockout
        self.failure_window = failure_window
        self.max_clients = max_clients
        self.clock = clock
        self.entries = {}

    def _prune(self, now):
        expired = [
            key for key, (_, last_seen, locked_until) in self.entries.items()
            if locked_until <= now and now - last_seen > self.failure_window
        ]
        for key in expired:
            del self.entries[key]
        while len(self.entries) >= self.max_clients:
            oldest = min(self.entries, key=lambda key: self.entries[key][1])
            del self.entries[oldest]

    def retry_after(self, client_ip):
        now = self.clock()
        entry = self.entries.get(client_ip)
        if entry is None:
            return 0
        _, last_seen, locked_until = entry
        if locked_until > now:
            return max(1, math.ceil(locked_until - now))
        if now - last_seen > self.failure_window:
            del self.entries[client_ip]
        return 0

    def record_failure(self, client_ip):
        now = self.clock()
        entry = self.entries.get(client_ip)
        if entry is not None and now - entry[1] <= self.failure_window:
            failures = entry[0] + 1
        else:
            if client_ip not in self.entries and len(self.entries) >= self.max_clients:
                self._prune(now)
            failures = 1
        locked_until = 0.0
        retry = 0
        if failures >= self.max_failures:
            exponent = min(failures - self.max_failures, 10)
            delay = min(self.max_lockout, self.base_lockout * (2 ** exponent))
            locked_until = now + delay
            retry = max(1, math.ceil(delay))
        self.entries[client_ip] = (failures, now, locked_until)
        return retry

    def record_success(self, client_ip):
        self.entries.pop(client_ip, None)


def accepts_gzip(headers):
    encoding = headers.get(b"accept-encoding", b"").decode("ascii", errors="ignore").lower()
    return any(part.split(";", 1)[0].strip() == "gzip" for part in encoding.split(","))


def normalize_url(value, *, website=False):
    url = urlsplit(value.strip())
    port = url.port
    host = url.hostname
    local_development = website and host in ("127.0.0.1", "localhost", "::1") and url.scheme == "http"
    if (
        not host or url.username is not None or url.password is not None or url.query or url.fragment
        or (url.scheme != "https" and not local_development)
        or (not website and url.path not in ("", "/")) or port == 0
    ):
        raise ValueError("Enter a valid HTTPS address.")
    try:
        ip = ipaddress.ip_address(host)
        host = f"[{ip.compressed}]" if ip.version == 6 else str(ip)
    except ValueError:
        host = host.encode("idna").decode("ascii").lower()
        if len(host) > 253 or any(
            not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", part)
            for part in host.split(".")
        ):
            raise ValueError("Enter a valid DNS name or IP address.") from None
    default = 443 if url.scheme == "https" else 80
    return url.scheme + "://" + host + (f":{port}" if port and port != default else "")


def normalize_website_origins(values):
    addresses = [address.strip() for value in values for address in re.split("[,，]", value)]
    if addresses == ["*"]:
        return ("*",)
    if "*" in addresses:
        raise ValueError("Enter * by itself or list the allowed website addresses.")
    if not addresses or not all(addresses):
        raise ValueError("Enter one or more website addresses separated by commas.")
    return tuple(dict.fromkeys(normalize_url(address, website=True) for address in addresses))


def token_digest(token):
    if not ACCESS_TOKEN.fullmatch(token):
        raise ValueError("Enter a valid pairing code.")
    return hashlib.sha256(token.encode("ascii")).hexdigest()


def index_sources(sources):
    if len(sources) > MAX_SOURCES:
        raise ValueError("The bridge supports up to 100 shared terminals.")
    indexed = {source.id: source for source in sources}
    if len(indexed) != len(sources):
        raise ValueError("Each shared terminal must have a unique ID.")
    return indexed


class ReloadableCertificate:
    def __init__(self, certificate, key):
        self.certificate = Path(certificate)
        self.key = Path(key)
        self.fingerprint = None
        self.refresh()
        self.listener_context = self.active_context
        self.listener_context.sni_callback = self.select_context

    def refresh(self):
        stamps = [file.stat() for file in (self.certificate, self.key)]
        fingerprint = tuple((stamp.st_mtime_ns, stamp.st_size, stamp.st_ino) for stamp in stamps)
        if fingerprint == self.fingerprint:
            return
        replacement = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        replacement.minimum_version = ssl.TLSVersion.TLSv1_2
        replacement.load_cert_chain(self.certificate, self.key)
        self.active_context = replacement
        self.fingerprint = fingerprint

    def select_context(self, socket, _name, _context):
        socket.context = self.active_context


def account_source_id(source):
    """Stable across terminal moves. The bridge ID scopes each request separately."""
    key = (source.platform, source.server.strip().lower(), source.login.strip())
    return hashlib.sha256(encode_json(key)).hexdigest()[:32]


def terminal_order(label):
    return tuple(int(part) if index % 2 else part
                 for index, part in enumerate(re.split(r"([0-9]+)", label.casefold())))


def terminal_health(row):
    health = {k: row[k] for k in ("id", "platform", "status", "readerVersion", "readerOutdated") if k in row}
    health["checkedAtMs"] = int(row["checkedAt"] * 1000) if row.get("checkedAt") else None
    return health


def failure(code, **details):
    return {"code": code, "bridgeVersion": BRIDGE_VERSION, **details}


async def next_record(records, batch):
    # A timeout may cancel the caller but must not release the execution slot or
    # close the generator while a blocking SDK call is still running.
    task = asyncio.create_task(asyncio.to_thread(next, records, None))
    try:
        async with asyncio.timeout(PROGRESS_TIMEOUT):
            record = await asyncio.shield(task)
    except (asyncio.CancelledError, TimeoutError):
        batch.cancelled.set()
        joined = asyncio.gather(task, return_exceptions=True)
        while not joined.done():
            try:
                await asyncio.shield(joined)
            except asyncio.CancelledError:
                # A second cancellation (disconnect during shutdown) cannot
                # abandon the same SDK worker either.
                continue
        raise
    if record is None:
        raise HistoryReadError("history_incomplete")
    return record


async def watch_disconnect(receive, operation):
    while not operation.done():
        if (await receive())["type"] == "http.disconnect":
            operation.cancel()
            return


class RemoteReader:
    """Expose registered MetaTrader accounts and history behind an origin and key check."""

    def __init__(self, *, bridge_id, address, origin, access_digest, sources, terminals, pending_sources=()):
        self.bridge_id = str(UUID(bridge_id))
        self.authority = urlsplit(normalize_url(address)).netloc
        self.origins = {value.encode("ascii") for value in normalize_website_origins([origin])}
        self.scheme = "https"
        if not re.fullmatch(r"[0-9a-f]{64}", access_digest):
            raise ValueError("Generate a pairing code before starting the bridge.")
        self.access_digest = access_digest
        # The desktop replaces this mapping so a request can retain its original bindings.
        self.sources = index_sources(sources)
        self.pending_sources = index_sources(pending_sources)
        self.terminals = terminals
        self.read_slots = asyncio.Semaphore(1)
        self.waiting = 0
        self.flights = {}
        self.cursors = CursorCache()
        self.bindings = {}
        self.rosters = OrderedDict()
        self.local_accounts = {}
        self.terminal_status = {}
        self.failed_terminals = {}
        self.roster_lock = asyncio.Lock()
        self.auth_limiter = AuthRateLimiter()

    def authorized(self, headers):
        auth = headers.get(b"authorization", b"")
        if not auth.startswith(b"Bearer "):
            return False
        try:
            return secrets.compare_digest(token_digest(auth[7:].decode("ascii")), self.access_digest)
        except (ValueError, UnicodeError):
            return False

    def bound_source(self, selected):
        if isinstance(selected, Source):
            return selected
        original, confirmed = self.local_accounts.get(selected.id, (None, None))
        return confirmed if original is selected else None

    def revision(self, selected, source):
        previous = self.bindings.get(selected.id)
        if previous and previous[0] is selected and previous[1] == source:
            return previous[2]
        revision = secrets.token_hex(16)
        self.bindings[selected.id] = (selected, source, revision)
        return revision

    def account_roster(self, sources, listed, verified, base=None):
        # Preserve the last confirmed local login during an outage, never after a deselection.
        self.local_accounts = {
            key: (selected, verified.get(key) or self.bound_source(selected))
            for key, selected in sources.items() if not isinstance(selected, Source)
        }
        self.terminal_status = {row["id"]: row["status"] for row in listed}
        pending, groups = [], {}
        for row in sorted(listed, key=lambda item: terminal_order(item["label"])):
            selected = sources.get(row["id"])
            bound = self.bound_source(selected) if selected else None
            if not bound:
                pending.append(terminal_health(row))
                continue
            groups.setdefault(account_source_id(bound), []).append(
                {**row, "login": bound.login, "server": bound.server})
        accounts = []
        self.bindings = {k: v for k, v in self.bindings.items() if sources.get(k) is v[0]}
        self.failed_terminals = {
            pair: self.failed_terminals[pair] for key, rows in groups.items() for row in rows
            if (pair := (key, row["id"])) in self.failed_terminals
        }
        for key, rows in groups.items():
            best = min(rows, key=lambda row: (
                row["status"] != "ready", self.failed_terminals.get((key, row["id"]), 0)))
            selected = sources[best["id"]]
            account = best.get("account")
            live = None
            if best["status"] == "ready" and account and best.get("checkedAt"):
                live = {"balance": account["balance"], "equity": account["equity"], "floating": account["profit"],
                        "sampledAtMs": int(best["checkedAt"] * 1000)}
            accounts.append({
                "accountId": key, "platform": best["platform"], "login": best["login"], "server": best["server"],
                "bindingRevision": self.revision(selected, self.bound_source(selected)),
                "currency": account["currency"] if live else None,
                "health": [terminal_health(row) for row in rows], "live": live,
            })
        # A complete revision describes membership, not volatile sample data.
        membership = {key: [r["id"] for r in rows] for key, rows in groups.items()}
        revision = hashlib.sha256(encode_json(membership)).hexdigest()[:32]
        complete = not pending and len(listed) == len(sources)
        reply = {
            "protocol": BRIDGE_PROTOCOL, "bridgeVersion": BRIDGE_VERSION, "bridgeId": self.bridge_id,
            "rosterRevision": revision, "complete": complete, "accounts": accounts, "pending": pending,
        }
        if complete:
            self.rosters[revision] = membership
            self.rosters.move_to_end(revision)
            if len(self.rosters) > 32:
                self.rosters.popitem(last=False)
        elif base in self.rosters:
            # A missing row alone never proves removal. Check every previous reader
            # for an explicit switch or deselection against a known complete roster.
            confirmed = {k for ids in membership.values() for k in ids}
            unknown = (sources.keys() | self.pending_sources.keys()) - confirmed
            reply["baseRosterRevision"] = base
            reply["removedAccountIds"] = [
                key for key, readers in self.rosters[base].items()
                if key not in groups and unknown.isdisjoint(readers)
            ]
        return reply

    async def roster_response(self, base=None):
        async with self.roster_lock:
            for _ in range(2):
                sources, pending = self.sources, self.pending_sources
                selected = (*sources.values(), *pending.values())
                verified = {}
                listed = await asyncio.to_thread(
                    self.terminals.roster, selected, verified_local=verified) if selected else []
                if (sources.keys() != self.sources.keys() or pending != self.pending_sources
                        or any(self.sources.get(key) is not entry for key, entry in sources.items())):
                    continue
                return 200, self.account_roster(sources, listed, verified, base)
            return 503, {"code": "bridge_unavailable", "bridgeVersion": BRIDGE_VERSION}

    def candidates(self, account_id):
        result = []
        for selected in self.sources.values():
            source = self.bound_source(selected)
            if source and account_source_id(source) == account_id:
                result.append((selected, source))
        return sorted(result, key=lambda pair: (
            self.terminal_status.get(pair[0].id, "ready") != "ready",
            self.failed_terminals.get((account_id, pair[0].id), 0),
            terminal_order(pair[0].label),
        ))

    def still_selected(self, selected, source):
        return self.sources.get(selected.id) is selected and self.bound_source(selected) == source

    async def serve_sync(self, account_id, cursor, full, retry, headers, receive, send, compress):
        async def reject(status, data):
            if status == 503:
                headers.append((b"retry-after", b"3"))
            await self.respond(send, status, headers, encode_json(data))

        if self.waiting >= MAX_PENDING_SYNCS + 1:
            return await reject(503, failure("bridge_busy"))
        self.waiting += 1
        watcher = asyncio.create_task(watch_disconnect(receive, asyncio.current_task())) if receive else None
        try:
            candidates = self.candidates(account_id)
            if not candidates and self.scheme == "http" and any(not self.bound_source(s) for s in self.sources.values()):
                await self.roster_response()
                candidates = self.candidates(account_id)
            if not candidates:
                return await reject(404, failure("remote_source_not_found"))
            # Only small, identical, in-flight results are shared. Slow clients
            # cannot accumulate an independent queue of streamed pages.
            key = (account_id, tuple(id(item[0]) for item in candidates), cursor, full, retry)
            flight = self.flights.get(key)
            if flight is not None:
                try:
                    result = await asyncio.wait_for(asyncio.shield(flight), QUEUE_TIMEOUT)
                except TimeoutError:
                    return await reject(503, failure("bridge_busy"))
                if result and self.still_selected(*result[:2]):
                    return await self.respond(send, 200, headers, result[2], use_gzip=compress)
            flight = asyncio.get_running_loop().create_future()
            self.flights[key] = flight
            try:
                try:
                    await asyncio.wait_for(self.read_slots.acquire(), QUEUE_TIMEOUT)
                except TimeoutError:
                    return await reject(503, failure("bridge_busy"))
                try:
                    error = await self.read_candidates(candidates, account_id, cursor, full, retry,
                                                       flight, headers, send, compress)
                finally:
                    self.read_slots.release()
                if error:
                    return await reject(*error)
            finally:
                if not flight.done():
                    flight.set_result(None)
                if self.flights.get(key) is flight:
                    del self.flights[key]
        except asyncio.CancelledError:
            if not watcher or not watcher.done():
                raise
        finally:
            self.waiting -= 1
            if watcher:
                watcher.cancel()
                await asyncio.gather(watcher, return_exceptions=True)

    async def read_candidates(self, candidates, account_id, cursor, full, retry, flight, headers, send, compress):
        problem = 404, failure("remote_source_not_found")
        async with asyncio.timeout(BATCH_TIMEOUT):
            for index, (selected, source) in enumerate(candidates):
                if not self.still_selected(selected, source):
                    continue
                revision = self.revision(selected, source)
                prior = self.cursors.find(cursor, revision)
                alternate = any(self.still_selected(*pair) and self.terminal_status.get(pair[0].id, "ready") == "ready"
                                for pair in candidates[index + 1:])
                for attempt in range(1 if retry or alternate else 2):
                    if attempt:
                        await asyncio.sleep(0.25)
                    if not self.still_selected(selected, source):
                        break
                    header = {
                        "protocol": BRIDGE_PROTOCOL, "bridgeVersion": BRIDGE_VERSION, "bridgeId": self.bridge_id,
                        "accountId": account_id, "identity": {"platform": source.platform, "server": source.server,
                                                             "login": source.login},
                        "bindingRevision": revision, "batchId": secrets.token_hex(16), "baseCursor": cursor,
                    }
                    batch = SyncBatch(source, header, None if attempt or index else prior, full or attempt)
                    with closing(batch.records(self.terminals)) as records:
                        try:
                            first = await next_record(records, batch)
                        except TerminalError as error:
                            problem = 409, failure(error.code)
                            break
                        except HistoryReadError as error:
                            stage = error.details["stage"]
                            if stage in ("history_too_large", "account_mismatch"):
                                problem = (413 if stage == "history_too_large" else 409), failure(stage)
                                break
                            problem = 409, failure("history_unavailable", **error.details)
                            # Release SDK rows and exception frames before retrying.
                            continue
                        except TimeoutError:
                            return 503, failure("bridge_busy")
                        except (OSError, ValueError, TypeError, SystemError, OverflowError):
                            problem = 409, failure("history_unavailable")
                            break
                        if not self.still_selected(selected, source):
                            break
                        if batch.streamed:
                            await self.stream(selected, source, batch, records, first, headers, send, compress,
                                              can_retry=not (attempt or retry), alternate=alternate)
                        else:
                            self.cursors.remember(batch.token, batch.cursor)
                            self.failed_terminals.pop((account_id, selected.id), None)
                            flight.set_result((selected, source, first))
                            await self.respond(send, 200, headers, first, use_gzip=compress)
                        return None
                if self.still_selected(selected, source):
                    self.failed_terminals[account_id, selected.id] = time.monotonic()
                # Another terminal might expose a different local history range.
                full = True
        return problem

    async def stream(self, selected, source, batch, records, first, headers, send, compress, *, can_retry, alternate):
        headers.append((b"content-type", b"application/x-ndjson; charset=utf-8"))
        if compress:
            compressor = zlib.compressobj(5, wbits=31)
            headers.append((b"content-encoding", b"gzip"))
        await send({"type": "http.response.start", "status": 200, "headers": headers})

        async def write(data, final=False):
            if compress:
                data = compressor.compress(data) + compressor.flush(zlib.Z_FINISH if final else zlib.Z_SYNC_FLUSH)
            async with asyncio.timeout(PROGRESS_TIMEOUT):
                await send({"type": "http.response.body", "body": data, "more_body": not final})

        await write(first)
        failed = (batch.header["accountId"], selected.id)
        while True:
            try:
                if not self.still_selected(selected, source):
                    raise HistoryReadError("account_mismatch")
                line = await next_record(records, batch)
                if not self.still_selected(selected, source):
                    raise HistoryReadError("account_mismatch")
            except TerminalError as error:
                info = failure(error.code)
            except HistoryReadError as error:
                stage = error.details["stage"]
                code = stage if stage in ("history_too_large", "account_mismatch") else "history_unavailable"
                info = failure(code, **error.details)
            except (OSError, ValueError, TypeError, SystemError, OverflowError):
                info = failure("history_unavailable")
            else:
                if batch.cursor is not None:
                    self.cursors.remember(batch.token, batch.cursor)
                    self.failed_terminals.pop(failed, None)
                    await write(line, final=True)
                    return
                await write(line)
                continue
            self.failed_terminals[failed] = time.monotonic()
            # The client must discard every staged frame before trying another
            # reader. Never splice two terminals into a single response.
            if can_retry and (alternate or info["code"] == "history_unavailable"):
                info["retryFull"] = True
            await write(encode_json({"type": "error", "batchId": batch.batch, **info}) + b"\n", final=True)
            return

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return
        headers = dict(scope["headers"])
        request_origin = headers.get(b"origin")
        allowed_origin = request_origin if request_origin in self.origins else None
        if request_origin and b"*" in self.origins:
            allowed_origin = b"*"
        method = scope["method"]
        path = scope["path"]
        sync_match = SYNC_ROUTE.fullmatch(path)
        valid_path = path == BRIDGE_ROUTE or sync_match is not None
        response_headers = [
            (b"cache-control", b"no-store"), (b"vary", b"Origin, Accept-Encoding"),
            (b"x-content-type-options", b"nosniff"),
            (b"x-bridge-version", BRIDGE_VERSION.encode("ascii")),
        ]
        if allowed_origin:
            response_headers.append((b"access-control-allow-origin", allowed_origin))
            response_headers.append((b"access-control-expose-headers", b"X-Bridge-Version, Retry-After"))
        status, data = 200, None
        if (
            scope["scheme"] != self.scheme or not allowed_origin
            or headers.get(b"host", b"").lower() != self.authority.encode("ascii")
        ):
            status, data = 403, {"code": "remote_origin_forbidden", "bridgeVersion": BRIDGE_VERSION}
        elif not valid_path or scope["query_string"]:
            status, data = 404, {"code": "route_not_found", "bridgeVersion": BRIDGE_VERSION}
        elif method == "OPTIONS":
            requested_headers = set(headers.get(b"access-control-request-headers", b"").lower().replace(b" ", b"").split(b","))
            allowed = {b"authorization", b"", b"x-sync-cursor", b"x-sync-mode", b"x-sync-retry", b"x-roster-revision"}
            if headers.get(b"access-control-request-method") != b"GET" or requested_headers - allowed:
                status, data = 403, {"code": "remote_origin_forbidden", "bridgeVersion": BRIDGE_VERSION}
            else:
                status = 204
                allow_headers = b"Authorization, X-Sync-Cursor, X-Sync-Mode, X-Sync-Retry, X-Roster-Revision"
                response_headers.extend([
                    (b"access-control-allow-methods", b"GET"),
                    (b"access-control-allow-headers", allow_headers),
                    (b"access-control-max-age", b"300"),
                ])
                if self.scheme == "http" and headers.get(b"access-control-request-private-network") == b"true":
                    response_headers.append((b"access-control-allow-private-network", b"true"))
        elif method != "GET" or headers.get(b"content-length", b"0") != b"0" or b"transfer-encoding" in headers:
            status, data = 405, {"code": "remote_read_only", "bridgeVersion": BRIDGE_VERSION}
        else:
            client = scope.get("client")
            client_ip = str(client[0]) if isinstance(client, (list, tuple)) and client and client[0] else "unknown"
            retry_after = self.auth_limiter.retry_after(client_ip)
            if retry_after > 0:
                status, data = 429, {"code": "remote_rate_limited", "bridgeVersion": BRIDGE_VERSION}
                response_headers.append((b"retry-after", str(retry_after).encode("ascii")))
            elif not self.authorized(headers):
                lockout = self.auth_limiter.record_failure(client_ip)
                if lockout > 0:
                    status, data = 429, {"code": "remote_rate_limited", "bridgeVersion": BRIDGE_VERSION}
                    response_headers.append((b"retry-after", str(lockout).encode("ascii")))
                else:
                    status, data = 401, {"code": "remote_key_invalid", "bridgeVersion": BRIDGE_VERSION}
            else:
                self.auth_limiter.record_success(client_ip)
                revision = headers.get(b"x-roster-revision")
                cursor = headers.get(b"x-sync-cursor")
                mode = headers.get(b"x-sync-mode", b"auto")
                retry = headers.get(b"x-sync-retry")
                if (retry is not None and (retry != b"1" or mode != b"full" or cursor is not None)) or mode not in (b"full", b"auto") or any(
                    token is not None and not SYNC_TOKEN.fullmatch(token) for token in (cursor, revision)
                ):
                    status, data = 400, failure("invalid_request")
                elif path == BRIDGE_ROUTE:
                    status, data = await self.roster_response(revision.decode("ascii") if revision else None)
                else:
                    await self.serve_sync(sync_match.group(1), cursor.decode("ascii") if cursor else None,
                                          mode == b"full", retry is not None, response_headers, receive, send,
                                          accepts_gzip(headers))
                    return
        payload = encode_json(data) if data is not None else b""
        await self.respond(send, status, response_headers, payload, use_gzip=accepts_gzip(headers))

    @staticmethod
    async def respond(send, status, headers, payload, *, use_gzip=False):
        if payload:
            headers.append((b"content-type", b"application/json; charset=utf-8"))
            if use_gzip and len(payload) >= GZIP_MIN_BYTES:
                payload = await asyncio.to_thread(gzip.compress, payload, 5)
                headers.append((b"content-encoding", b"gzip"))
        if status != 204:
            headers.append((b"content-length", str(len(payload)).encode("ascii")))
        await send({"type": "http.response.start", "status": status, "headers": headers})
        await send({"type": "http.response.body", "body": payload})


class LocalReader(RemoteReader):
    """Read the current account of each explicitly enabled loopback terminal."""

    def __init__(self, *, bridge_id, origins, access_digest, sources, terminals, host=LOCAL_HOST, port=LOCAL_PORT):
        if not origins or not 1 <= port <= 65535:
            raise ValueError("Choose a valid local bridge port and allowed website address.")
        loopback = ipaddress.ip_address(host)
        if not loopback.is_loopback:
            raise ValueError("HTTP access is limited to loopback addresses.")
        authority = f"[{loopback}]" if loopback.version == 6 else str(loopback)
        super().__init__(bridge_id=bridge_id, address=f"https://{authority}:{port}", origin=",".join(origins),
                         access_digest=access_digest, sources=sources, terminals=terminals)
        self.authority = authority if port == 80 else f"{authority}:{port}"
        self.scheme = "http"
