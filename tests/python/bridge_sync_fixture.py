"""Emit real v2 ASGI responses from an in-memory terminal for browser tests.

Run python -B -m tests.python.bridge_sync_fixture [--stream].
The fixture never opens a terminal or contacts a server.
"""
import argparse
import asyncio
import json
from types import SimpleNamespace

from tests.python.test_mt5_execution import order, specs
from tests.python.test_remote_reader import RemoteReaderTests


async def fixture(stream=False):
    client = RemoteReaderTests()
    client.setUp()
    try:
        client.configure_websites(client.origin, local=False)
        sdk = client.api
        stamp = 1700000000
        orders, deals = [], []

        def deal(i, position, side, at, price, profit):
            return SimpleNamespace(
                ticket=i, order=i if position else 0, position_id=position, time=at, time_msc=at * 1000,
                symbol="XAUUSD" if position else "", type=side, entry=int(side == 1),
                volume=1 if position else 0, price=price, profit=profit, commission=0, swap=0, fee=0,
                magic=9 if position else 0, comment="EA" if position else "deposit",
            )

        deals.append(deal(1, 0, 2, stamp, 0, 100))
        trades = 1001 if stream else 1
        for n in range(trades):
            position = n * 2 + 2
            for side in (0, 1):
                at = stamp + n * 120 + side * 60 + 10
                item = order(1 if side else 4)
                item.ticket, item.position_id = position + side, position
                item.time_setup, item.time_setup_msc = at - 1, (at - 1) * 1000
                item.time_done, item.time_done_msc = at, at * 1000
                item.price_open = 2000 + side * 10
                orders.append(item)
                deals.append(deal(item.ticket, position, side, at, item.price_open + 0.01, side * 10))

        def select(rows, field):
            def read(first, last):
                lo, hi = first.timestamp(), last.timestamp()
                return tuple(r for r in rows if lo <= getattr(r, field) <= hi)
            return read

        account = sdk.accounts[client.a.terminal]
        account.balance = account.equity = 100 + trades * 10
        sdk.symbol_info = lambda symbol: specs(2)
        sdk.history_orders_get = select(orders, "time_done")
        sdk.history_deals_get = select(deals, "time")
        sdk.history_orders_total = lambda a, b: len(sdk.history_orders_get(a, b))
        sdk.history_deals_total = lambda a, b: len(sdk.history_deals_get(a, b))
        status, _, sources = await client.request()
        if status != 200:
            raise RuntimeError(sources)
        account_id = sources["accounts"][0]["accountId"]
        status, _, sync = await client.request(f"/v2/accounts/{account_id}/sync")
        if status != 200:
            raise RuntimeError(sync)
        if stream:
            sync = b"".join(sync).decode("utf-8")
        return {"sources": sources, "sync": sync}
    finally:
        client.doCleanups()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--stream", action="store_true")
    print(json.dumps(asyncio.run(fixture(parser.parse_args().stream))))
