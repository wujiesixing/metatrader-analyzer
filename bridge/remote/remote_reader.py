"""Authenticated browser access to registered MetaTrader history."""

import asyncio
import gzip
import hashlib
import ipaddress
import json
import re
import secrets
import ssl
from pathlib import Path
from urllib.parse import urlsplit
from uuid import UUID

from bridge.remote.terminal_reader import SOURCE_ID


BRIDGE_PROTOCOL = "metatrader-analyzer-bridge"
BRIDGE_ROUTE = "/v1/sources"
ACCOUNTS_ROUTE = "/v1/accounts"
ACCOUNT_ROUTE = re.compile(rf"{BRIDGE_ROUTE}/({SOURCE_ID.pattern})/account")
SNAPSHOT_ROUTE = re.compile(rf"{BRIDGE_ROUTE}/({SOURCE_ID.pattern})/snapshot")
LOCAL_HOST, LOCAL_PORT = "127.0.0.1", 8765
ACCESS_TOKEN = re.compile(r"[A-Za-z0-9_-]{43}")
MAX_SNAPSHOT_BYTES = 32 * 1024 * 1024
MAX_SOURCES = 100
GZIP_MIN_BYTES = 1024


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
        self.read_slots = asyncio.Semaphore(2)
        self.roster_slot = asyncio.Semaphore(1)

    def authorized(self, headers):
        auth = headers.get(b"authorization", b"")
        if not auth.startswith(b"Bearer "):
            return False
        try:
            return secrets.compare_digest(token_digest(auth[7:].decode("ascii")), self.access_digest)
        except (ValueError, UnicodeError):
            return False

    def roster(self, sources):
        return self.terminals.roster(sources)

    def batch_accounts(self, sources):
        return self.terminals.accounts(sources)

    async def account_response(self, source_id):
        missing_source = (404, b'{"code":"remote_source_not_found"}')
        source = self.sources.get(source_id)
        if source is None:
            return missing_source
        async with self.read_slots:
            if self.sources.get(source_id) is not source:
                return missing_source
            state, info = await asyncio.to_thread(self.terminals.account, source)
            status, data = (409, {"code": state}) if info is None else (
                200, {"bridgeId": self.bridge_id, "sourceId": source_id, "platform": source.platform, **info},
            )
            try:
                payload = await asyncio.to_thread(encode_json, data)
            except (ValueError, RecursionError):
                status, payload = 502, b'{"code":"terminal_unavailable"}'
            if self.sources.get(source_id) is not source:
                return missing_source
            return status, payload

    async def snapshot_response(self, source_id, if_none_match=None):
        missing_source = (404, b'{"code":"remote_source_not_found"}', [])
        source = self.sources.get(source_id)
        if source is None:
            return missing_source
        async with self.read_slots:
            if self.sources.get(source_id) is not source:
                return missing_source
            state, snapshot = await asyncio.to_thread(self.terminals.snapshot, source)
            extra_headers = []
            if snapshot is None:
                status, data = 409, {"code": state}
                try:
                    payload = await asyncio.to_thread(encode_json, data)
                except (ValueError, RecursionError):
                    status, payload = 502, b'{"code":"history_unavailable"}'
            else:
                def build_snapshot_payload():
                    body = {"bridgeId": self.bridge_id, "sourceId": source_id, "platform": source.platform, **snapshot}
                    encoded = encode_json(body)
                    if len(encoded) > MAX_SNAPSHOT_BYTES:
                        raise ValueError("History exceeds the response size limit.")
                    snap = snapshot.get("snapshot", {})
                    fingerprint = encode_json({
                        "bridgeId": self.bridge_id, "sourceId": source_id, "platform": source.platform,
                        **{k: v for k, v in snap.items() if k != "capturedAt"},
                    })
                    etag = '"' + hashlib.sha256(fingerprint).hexdigest()[:32] + '"'
                    return encoded, etag

                try:
                    payload, etag = await asyncio.to_thread(build_snapshot_payload)
                except (ValueError, RecursionError):
                    status, payload = 502, b'{"code":"history_unavailable"}'
                else:
                    captured_header = str(snapshot["captured"]).encode("ascii")
                    extra_headers.extend([
                        (b"etag", etag.encode("ascii")),
                        (b"x-bridge-captured", captured_header),
                        (b"access-control-expose-headers", b"ETag, X-Bridge-Captured"),
                    ])
                    if matches_etag(if_none_match, etag):
                        status, payload = 304, b""
                    else:
                        status = 200
            if self.sources.get(source_id) is not source:
                return missing_source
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
        account_match = ACCOUNT_ROUTE.fullmatch(path)
        snapshot_match = SNAPSHOT_ROUTE.fullmatch(path)
        valid_path = path in (BRIDGE_ROUTE, ACCOUNTS_ROUTE) or account_match is not None or snapshot_match is not None
        response_headers = [
            (b"cache-control", b"no-store"), (b"vary", b"Origin, Accept-Encoding"),
            (b"x-content-type-options", b"nosniff"),
        ]
        if allowed_origin:
            response_headers.append((b"access-control-allow-origin", allowed_origin))
        status, data = 200, None
        if (
            scope["scheme"] != self.scheme or not allowed_origin
            or headers.get(b"host", b"").lower() != self.authority.encode("ascii")
        ):
            status, data = 403, {"code": "remote_origin_forbidden"}
        elif not valid_path or scope["query_string"]:
            status, data = 404, {"code": "route_not_found"}
        elif method == "OPTIONS":
            requested_headers = set(headers.get(b"access-control-request-headers", b"").lower().replace(b" ", b"").split(b","))
            if headers.get(b"access-control-request-method") != b"GET" or requested_headers - {b"authorization", b"if-none-match", b""}:
                status, data = 403, {"code": "remote_origin_forbidden"}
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
            status, data = 405, {"code": "remote_read_only"}
        elif not self.authorized(headers):
            status, data = 401, {"code": "remote_key_invalid"}
        elif path == BRIDGE_ROUTE:
            async with self.roster_slot:
                sources = self.sources
                pending = self.pending_sources
                selected = (*sources.values(), *pending.values())
                listed = await asyncio.to_thread(self.roster, selected) if selected else []
                current = self.sources
                data = {
                    "protocol": BRIDGE_PROTOCOL,
                    "version": 1,
                    "bridgeId": self.bridge_id,
                    "sources": [item for item in listed if item["id"] in sources
                                and current.get(item["id"]) is sources[item["id"]]],
                }
                if pending:
                    current_pending = self.pending_sources
                    # A selected terminal can report problems before a remote account is bound.
                    data["pending"] = [
                        {key: item[key] for key in ("id", "label", "platform", "status", "checkedAt")}
                        for item in listed
                        if item["id"] in pending and current_pending.get(item["id"]) == pending[item["id"]]
                    ]
        elif path == ACCOUNTS_ROUTE:
            async with self.roster_slot:
                sources = self.sources
                selected = tuple(sources.values())
                listed = await asyncio.to_thread(self.batch_accounts, selected) if selected else []
                current = self.sources
                data = {
                    "protocol": BRIDGE_PROTOCOL,
                    "version": 1,
                    "bridgeId": self.bridge_id,
                    "accounts": [item for item in listed if item["id"] in sources
                                 and current.get(item["id"]) is sources[item["id"]]],
                }
        elif account_match is not None:
            status, payload = await self.account_response(account_match.group(1))
            await self.respond(send, status, response_headers, payload, use_gzip=accepts_gzip(headers))
            return
        else:
            status, payload, extra_headers = await self.snapshot_response(
                snapshot_match.group(1), headers.get(b"if-none-match"),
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
