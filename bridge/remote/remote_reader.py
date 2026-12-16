"""Authenticated browser access to registered MetaTrader history."""

import asyncio
import gzip
import hashlib
import ipaddress
import json
import math
import re
import secrets
import ssl
import time
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit
from uuid import UUID

from bridge.branding import BRIDGE_VERSION
from bridge.mt5_history import HistoryReadError
from bridge.remote.terminal_reader import SOURCE_ID, Source


BRIDGE_PROTOCOL = "metatrader-analyzer-bridge"
BRIDGE_ROUTE = "/v1/sources"
SNAPSHOT_ROUTE = re.compile(rf"{BRIDGE_ROUTE}/({SOURCE_ID.pattern})/snapshot")
LOCAL_HOST, LOCAL_PORT = "127.0.0.1", 8765
ACCESS_TOKEN = re.compile(r"[A-Za-z0-9_-]{43}")
MAX_SNAPSHOT_BYTES = 32 * 1024 * 1024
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


SINCE_QUERY = re.compile(rb"since=([1-9][0-9]{0,9})")
MAX_SINCE_TIMESTAMP = 4_102_444_800  # 2100-01-01T00:00:00Z


def parse_since_query(query_string):
    if not query_string:
        return None
    match = SINCE_QUERY.fullmatch(query_string)
    if match is None:
        raise ValueError("Invalid snapshot query.")
    value = int(match.group(1))
    if not 1 <= value <= MAX_SINCE_TIMESTAMP:
        raise ValueError("Invalid snapshot query.")
    return value


def encode_json(data):
    return json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")


def accepts_gzip(headers):
    encoding = headers.get(b"accept-encoding", b"").decode("ascii", errors="ignore").lower()
    return any(part.split(";", 1)[0].strip() == "gzip" for part in encoding.split(","))


def matches_etag(if_none_match, etag):
    if not if_none_match or not etag:
        return False
    header = if_none_match.decode("ascii", errors="ignore").strip()
    if header == "*":
        return True
    for candidate in header.split(","):
        cleaned = candidate.strip()
        if cleaned.startswith("W/"):
            cleaned = cleaned[2:].strip()
        if cleaned == etag:
            return True
    return False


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


@dataclass(frozen=True)
class SnapshotParts:
    etag: str
    prefix: bytes
    stable_json: bytes
    suffix: bytes

    def body(self):
        return b"".join((self.prefix, memoryview(self.stable_json)[:-1], self.suffix))


def account_source_id(source):
    """Stable across terminal moves. The bridge ID scopes each request separately."""
    key = (source.platform, source.server.strip().lower(), source.login.strip())
    return hashlib.sha256(encode_json(key)).hexdigest()[:32]


def terminal_order(label):
    return tuple(int(part) if index % 2 else part
                 for index, part in enumerate(re.split(r"([0-9]+)", label.casefold())))


def terminal_health(row):
    return {key: row[key] for key in ("id", "label", "platform", "status", "checkedAt",
                                     "readerVersion", "readerOutdated") if key in row}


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
        self.read_slots = asyncio.Semaphore(4)
        self.pending_snapshots = {}
        self.local_accounts = {}
        self.terminal_status = {}
        self.failed_terminals = set()
        self.last_reader = {}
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

    def account_roster(self, sources, listed, verified):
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
        for key, rows in groups.items():
            best = next((row for row in rows if row["status"] == "ready"), rows[0])
            account = {**best, "id": key, "label": ", ".join(row["label"] for row in rows)}
            if len(rows) > 1:
                # Individual warnings are transient. Only the account can be queried.
                account["terminals"] = [terminal_health(row) for row in rows]
            accounts.append(account)
        self.last_reader = {k: v for k, v in self.last_reader.items() if k in groups}
        self.failed_terminals.intersection_update(
            (key, row["id"]) for key, rows in groups.items() for row in rows)
        return {
            "protocol": BRIDGE_PROTOCOL, "version": 1,
            "bridgeVersion": BRIDGE_VERSION, "bridgeId": self.bridge_id,
            "sources": accounts, **({"pending": pending} if pending else {}),
        }

    async def roster_response(self):
        async with self.roster_lock:
            for _ in range(2):
                sources, pending = self.sources, self.pending_sources
                selected = (*sources.values(), *pending.values())
                verified = {}
                listed = await asyncio.to_thread(
                    self.terminals.roster, selected, verified_local=verified) if selected else []
                if sources != self.sources or pending != self.pending_sources:
                    continue
                return 200, self.account_roster(sources, listed, verified)
            return 503, {"code": "bridge_unavailable", "bridgeVersion": BRIDGE_VERSION}

    def candidates(self, account_id):
        result = []
        for selected in self.sources.values():
            source = self.bound_source(selected)
            if source and account_source_id(source) == account_id:
                result.append((selected, source))
        return sorted(result, key=lambda pair: (
            self.terminal_status.get(pair[0].id, "ready") != "ready",
            (account_id, pair[0].id) in self.failed_terminals,
            terminal_order(pair[0].label),
        ))

    def still_selected(self, selected, source):
        return self.sources.get(selected.id) is selected and self.bound_source(selected) == source

    async def snapshot_response(self, source_id, if_none_match=None, *, since=None):
        candidates = self.candidates(source_id)
        if not candidates and self.scheme == "http" and any(not self.bound_source(s) for s in self.sources.values()):
            await self.roster_response()
            candidates = self.candidates(source_id)
        missing = (404, encode_json({"code": "remote_source_not_found", "bridgeVersion": BRIDGE_VERSION}), [])
        failure = missing
        for selected, source in candidates:
            # A different terminal may have a shorter local history. Read it in full
            # so the browser can check coverage before replacing the saved history.
            previous = self.last_reader.get(source_id)
            cursor = since if previous == selected.id or (previous is None and len(candidates) == 1) else None
            status, payload, headers = await self.read_candidate(selected, source, source_id, cursor)
            if not self.still_selected(selected, source):
                continue
            if status != 200:
                failure = status, payload, headers
                self.failed_terminals.add((source_id, selected.id))
                since = None
                continue
            self.failed_terminals.discard((source_id, selected.id))
            self.last_reader[source_id] = selected.id
            if matches_etag(if_none_match, payload.etag):
                return 304, b"", headers
            body = await asyncio.to_thread(payload.body)
            if self.still_selected(selected, source):
                return 200, body, headers
        return failure

    async def read_candidate(self, selected, source, account_id, since):
        # Share only work in flight. Later reads must revalidate the running
        # terminal and account, even when balance and trade counts are unchanged.
        key = (id(selected), account_id, since)
        task = self.pending_snapshots.get(key)
        if task is None or task.done():
            task = asyncio.create_task(self._read_snapshot(selected, source, account_id, since))
            self.pending_snapshots[key] = task

            def discard(done):
                if self.pending_snapshots.get(key) is done:
                    del self.pending_snapshots[key]

            task.add_done_callback(discard)
        return await asyncio.shield(task)

    async def _read_snapshot(self, selected, source, account_id, since):
        async with self.read_slots:
            if not self.still_selected(selected, source):
                return 404, b"", []
            try:
                state, snapshot = await asyncio.to_thread(self.terminals.snapshot, source, since=since)
            except HistoryReadError as error:
                return 409, encode_json({
                    "code": "history_unavailable", "bridgeVersion": BRIDGE_VERSION, **error.details,
                }), []
            extra_headers = []
            if snapshot is None:
                status, data = 409, {"code": state, "bridgeVersion": BRIDGE_VERSION}
                try:
                    payload = await asyncio.to_thread(encode_json, data)
                except (ValueError, RecursionError):
                    status = 502
                    payload = encode_json({"code": "history_unavailable", "bridgeVersion": BRIDGE_VERSION})
            else:
                def build_snapshot_payload():
                    snap = snapshot["snapshot"]
                    captured_at = snap.get("capturedAt", "")
                    stable_items = {k: v for k, v in snap.items() if k != "capturedAt"}
                    # Encode the large history payload once and reuse those bytes for both ETag and response body.
                    stable_json = encode_json(stable_items)
                    digest = hashlib.sha256(f"{self.bridge_id}:{account_id}:{source.id}:{source.platform}:{since or 0}:".encode("ascii"))
                    digest.update(stable_json)
                    etag = '"' + digest.hexdigest()[:32] + '"'
                    suffix = b',"capturedAt":' + encode_json(captured_at) + b"}}"
                    prefix = encode_json({
                        "bridgeVersion": BRIDGE_VERSION,
                        "bridgeId": self.bridge_id,
                        "sourceId": account_id,
                        "platform": source.platform,
                        "captured": snapshot["captured"],
                    })
                    prefix = prefix[:-1] + b',"snapshot":'
                    if len(prefix) + len(stable_json) - 1 + len(suffix) > MAX_SNAPSHOT_BYTES:
                        raise ValueError("History exceeds the response size limit.")
                    return SnapshotParts(etag, prefix, stable_json, suffix)

                try:
                    payload = await asyncio.to_thread(build_snapshot_payload)
                except (ValueError, RecursionError):
                    status = 502
                    payload = encode_json({"code": "history_unavailable", "bridgeVersion": BRIDGE_VERSION})
                else:
                    captured_header = str(snapshot["captured"]).encode("ascii")
                    extra_headers.extend([
                        (b"etag", payload.etag.encode("ascii")),
                        (b"x-bridge-captured", captured_header),
                    ])
                    status = 200
            return status, payload, extra_headers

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
        snapshot_match = SNAPSHOT_ROUTE.fullmatch(path)
        valid_path = path == BRIDGE_ROUTE or snapshot_match is not None
        response_headers = [
            (b"cache-control", b"no-store"), (b"vary", b"Origin, Accept-Encoding"),
            (b"x-content-type-options", b"nosniff"),
            (b"x-bridge-version", BRIDGE_VERSION.encode("ascii")),
        ]
        if allowed_origin:
            response_headers.append((b"access-control-allow-origin", allowed_origin))
            response_headers.append((b"access-control-expose-headers", b"X-Bridge-Version, ETag, X-Bridge-Captured"))
        status, data = 200, None
        query_string = scope["query_string"]
        since = None
        query_valid = True
        if snapshot_match is not None and query_string:
            try:
                since = parse_since_query(query_string)
            except ValueError:
                query_valid = False
        elif query_string:
            query_valid = False

        if (
            scope["scheme"] != self.scheme or not allowed_origin
            or headers.get(b"host", b"").lower() != self.authority.encode("ascii")
        ):
            status, data = 403, {"code": "remote_origin_forbidden", "bridgeVersion": BRIDGE_VERSION}
        elif not valid_path or not query_valid:
            status, data = 404, {"code": "route_not_found", "bridgeVersion": BRIDGE_VERSION}
        elif method == "OPTIONS":
            requested_headers = set(headers.get(b"access-control-request-headers", b"").lower().replace(b" ", b"").split(b","))
            if headers.get(b"access-control-request-method") != b"GET" or requested_headers - {b"authorization", b"if-none-match", b""}:
                status, data = 403, {"code": "remote_origin_forbidden", "bridgeVersion": BRIDGE_VERSION}
            else:
                status = 204
                allow_headers = b"Authorization, If-None-Match" if b"if-none-match" in requested_headers else b"Authorization"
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
                if path == BRIDGE_ROUTE:
                    status, data = await self.roster_response()
                else:
                    status, payload, extra_headers = await self.snapshot_response(
                        snapshot_match.group(1), headers.get(b"if-none-match"), since=since,
                    )
                    response_headers.extend(extra_headers)
                    await self.respond(send, status, response_headers, payload, use_gzip=accepts_gzip(headers))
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
        if status not in (204, 304):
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
