"""Offline Windows benchmark for v2 streaming. No terminal, socket, or history files.

Run python -B -m tests.python.bridge_sync_benchmark [--rows 50000].
The fake SDK materializes only the rows for each requested range. The ASGI
sink consumes each compressed frame immediately without retaining the payload.
"""
import argparse
import asyncio
import ctypes
import gc
import json
import threading
import time
import zlib
from types import SimpleNamespace

from tests.python.test_mt5_execution import order, specs
from tests.python.test_remote_reader import RemoteReaderTests


class Counters(ctypes.Structure):
    _fields_ = [("size", ctypes.c_uint32), ("faults", ctypes.c_uint32)] + [
        (key, ctypes.c_size_t) for key in (
            "peak_rss", "rss", "peak_paged", "paged", "peak_nonpaged",
            "nonpaged", "pagefile", "peak_pagefile", "private"
        )
    ]


def process_usage():
    memory = ctypes.WinDLL("psapi").GetProcessMemoryInfo
    memory.argtypes = [ctypes.c_void_p, ctypes.POINTER(Counters), ctypes.c_uint32]
    counters = Counters()
    counters.size = ctypes.sizeof(counters)

    def sample():
        if not memory(ctypes.c_void_p(-1), ctypes.byref(counters), counters.size):
            raise ctypes.WinError()
        return counters.rss, counters.private, counters.peak_rss

    return sample


def synthetic_history(api, rows):
    epoch = 1700000000

    def indices(first, last):
        return range(max(0, int(first.timestamp()) - epoch), min(rows, int(last.timestamp()) - epoch + 1))

    def make_order(i):
        result = order(4 if i % 2 == 0 else 1)
        result.ticket, result.position_id = i + 1, i // 2 * 2 + 1
        result.time_setup, result.time_setup_msc = epoch + i - 1, (epoch + i - 1) * 1000
        result.time_done, result.time_done_msc = epoch + i, (epoch + i) * 1000 + 300
        return result

    def make_deal(i):
        return SimpleNamespace(
            ticket=i + 1, order=i + 1, position_id=i // 2 * 2 + 1,
            time=epoch + i, time_msc=(epoch + i) * 1000 + 300,
            symbol="XAUUSD", type=i % 2, entry=i % 2, volume=1, price=2000.01, profit=0,
            commission=0, swap=0, fee=0, magic=9, comment="EA",
        )

    api.history_orders_get = lambda a, b: tuple(make_order(i) for i in indices(a, b))
    api.history_deals_get = lambda a, b: tuple(make_deal(i) for i in indices(a, b))
    api.history_orders_total = api.history_deals_total = lambda a, b: len(indices(a, b))
    api.symbol_info = lambda symbol: specs(2)


async def run(rows):
    client = RemoteReaderTests()
    client.setUp()
    stop = threading.Event()
    try:
        client.configure_websites(client.origin, local=False)
        synthetic_history(client.api, rows)
        status, _, sources = await client.request()
        if status != 200:
            raise RuntimeError("Roster failed")
        key = sources["accounts"][0]["accountId"]
        scope = {
            "type": "http", "scheme": "https", "method": "GET", "path": f"/v2/accounts/{key}/sync",
            "headers": [(b"host", b"vps.example:8443"), (b"origin", client.origin.encode()),
                        (b"authorization", b"Bearer " + client.token.encode()), (b"accept-encoding", b"gzip"),
                        (b"x-sync-mode", b"full")], "query_string": b"",
        }
        sample = process_usage()
        gc.collect()
        idle_rss, idle_private, _ = sample()
        private_peak = idle_private

        def measure():
            nonlocal private_peak
            while not stop.wait(0.005):
                private_peak = max(private_peak, sample()[1])

        monitor = threading.Thread(target=measure, daemon=True)
        monitor.start()
        decoder = zlib.decompressobj(31)
        raw = compressed = parts = 0
        final = None

        async def consume(message):
            nonlocal raw, compressed, parts, final
            if message["type"] == "http.response.start":
                if message["status"] != 200 or dict(message["headers"]).get(b"content-encoding") != b"gzip":
                    raise RuntimeError("Expected a compressed sync")
                return
            compressed += len(message["body"])
            line = decoder.decompress(message["body"])
            raw += len(line)
            if line.startswith(b'{"type":"part"'):
                parts += 1
            elif line.startswith(b'{"type":"end"'):
                final = json.loads(line)

        started = time.perf_counter()
        await client.app(scope, None, consume)
        elapsed = time.perf_counter() - started
        stop.set()
        monitor.join()
        rss, private, peak_rss = sample()
        if not decoder.eof or not final or final["parts"] != parts or final["rows"] != {
            "orders": rows, "deals": rows, "positions": 0
        }:
            raise RuntimeError("Expected a complete NDJSON sync")
        return {
            "rows": final["rows"], "parts": parts, "seconds": round(elapsed, 3),
            "rowsPerSecond": round(2 * rows / elapsed), "gzipBytes": compressed, "uncompressedBytes": raw,
            "rssIdle": idle_rss, "rssPeak": peak_rss, "rssDelta": peak_rss - idle_rss,
            "privateIdle": idle_private, "privatePeak": max(private, private_peak),
            "privateDelta": max(private, private_peak) - idle_private, "rssAfter": rss, "privateAfter": private,
        }
    finally:
        stop.set()
        client.doCleanups()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rows", type=int, default=50000)
    print(json.dumps(asyncio.run(run(parser.parse_args().rows))))
