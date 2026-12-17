import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { listBridgeTerminals, readBridgeSnapshot } from '../../src/lib/metatrader/bridgeClient.ts'
import { readBridgeSnapshot as importTables } from '../../src/lib/reports/bridgeSnapshot.ts'
import { extractRawSnapshot } from '../../src/lib/reports/snapshotMerge.ts'

const profile = { address: 'https://host.example:8443', bridgeId: '03fd3881-7622-4f84-878c-6a5ebfad3510' }
const token = 'x'.repeat(43)
const identity = { platform: 'mt5', login: '3001', server: 'Broker' }
const begin = {
  protocol: 2, bridgeVersion: '2.0.0', bridgeId: profile.bridgeId, accountId: 'abc', batchId: 'job',
  identity, baseCursor: null, bindingRevision: 'r1', verifiedScope: 'full',
}
const now = Date.UTC(2026, 11, 17, 8)
const check = { balance: 100, equity: 102, floating: 2, credit: 0, currency: 'USD', ordersTotal: 1, dealsTotal: 1 }
const ticket = '9007199254740993'
const order = [ticket, '100', now - 1000, now, 'XAUUSD', 'buy_stop', 'filled', 1, 123, null, null, '', '4', '黄金', 'spec']
const deal = ['2', ticket, '100', now, 'XAUUSD', 'buy', 'in', 1, 124, 0, 0, 0, 0, '4', '黄金']
const history = {
  mode: 'replaceAll', orders: { schema: 'mt5.orders.1', rows: [order] }, deals: { schema: 'mt5.deals.1', rows: [deal] },
}
const positions = { mode: 'replace', schema: 'positions.1', rows: [] }
const tail = { check, nextCursor: 'c2', capturedAtMs: now + 3000, specs: { mode: 'replace', values: { spec: [1, 2, 3, null] } } }
const full = { ...begin, history, positions, ...tail }
const read = (options = {}) => readBridgeSnapshot(profile, 'abc', token, options)

test('名册按账户聚合并保留独立健康状态，增量移除以显式基线为准', async t => {
  const status = { platform: 'mt5', checkedAtMs: now }
  const payload = {
    protocol: 2, bridgeVersion: '2.0.0', bridgeId: profile.bridgeId, complete: false, rosterRevision: 'v3',
    baseRosterRevision: 'v2', removedAccountIds: ['old'], pending: [{ ...status, id: 'x', status: 'checking' }],
    accounts: [{ ...identity, accountId: 'abc', bindingRevision: 'r1', currency: 'USD',
      health: [{ ...status, id: 'a', status: 'disconnected' }, { ...status, id: 'b', status: 'ready' }],
      live: { sampledAtMs: now, balance: 1, equity: 0, floating: -1 } }],
  }
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(url, profile.address + '/v2/sources')
    assert.equal(new Headers(options.headers).get('x-roster-revision'), 'v2')
    return Response.json(payload)
  })
  const result = await listBridgeTerminals(profile.address, token, 'v2')
  assert.equal(result.sources.length, 1)
  assert.equal(result.sources[0].id, 'abc')
  assert.equal(result.sources[0].status, 'ready')
  assert.equal(result.sources[0].terminals?.[0].status, 'disconnected')
  assert.equal(result.sources[0].account?.equity, 0)
  assert.equal(result.sources[0].account?.captured, now / 1000)
  assert.equal(result.complete, false)
  assert.equal(result.baseRosterRevision, 'v2')
  assert.deepEqual(result.removedAccountIds, ['old'])
  payload.removedAccountIds[0] = 'abc'
  await assert.rejects(listBridgeTerminals(profile.address, token, 'v2'), { code: 'bridge_response_invalid' })
})

test('增量按订单完成时间校验半开窗口，空持仓代表清仓，unchanged 必须有匹配游标', async t => {
  const window = { ...history, mode: 'replaceWindow', fromMs: now, toExclusiveMs: now + 1 }
  const delta = { ...full, history: window, baseCursor: 'c1', verifiedScope: 'window' }
  let value: unknown = delta
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(url, profile.address + '/v2/accounts/abc/sync')
    const headers = new Headers(options.headers)
    assert.equal(headers.get('x-sync-cursor'), 'c1')
    assert.equal(headers.get('x-sync-mode'), 'auto')
    return Response.json(value)
  })
  const sync = () => read({ cursor: 'c1' })
  const result = await sync()
  assert.equal(result.snapshot.mode, 'delta')
  assert.equal(result.snapshot.fromMs, now)
  assert.equal(result.snapshot.positionsUnchanged, false)
  assert.equal(result.nextCursor, 'c2')
  assert.equal(result.binding.captured, (now + 3000) / 1000)
  value = { ...delta, history: { mode: 'unchanged' }, positions: { mode: 'unchanged' } }
  assert.equal((await sync()).snapshot.positionsUnchanged, true)
  for (const bad of [
    { baseCursor: 'wrong' }, { history: { ...window, fromMs: now - 1, toExclusiveMs: now } },
    { history: { ...window, mode: 'unchanged' } }, { positions: { mode: 'replace' } },
    { check: { ...check, balance: null } }, { positions: { ...positions, mode: 'unchanged' } },
  ]) {
    value = { ...delta, ...bad }
    await assert.rejects(sync(), { code: 'history_unavailable' })
  }
})

test('首次同步不能提交 unchanged、未知结构或缺列，资源忙和用户取消分别处理', async t => {
  let value: unknown
  t.mock.method(globalThis, 'fetch', async () => value instanceof Response ? value : Response.json(value))
  for (const bad of [
    { history: { mode: 'unchanged' } }, { history: { ...history, orders: { schema: 'old', rows: [order] } } },
    { positions: { ...positions, rows: [[]] } }, { check: { ...check, ordersTotal: 0 } },
    { history: { ...history, deals: { ...history.deals, rows: [deal.slice(0, -1)] } } },
  ]) {
    value = { ...full, ...bad }
    await assert.rejects(read(), { code: 'history_unavailable' })
  }
  value = { ...full, protocol: 1 }
  await assert.rejects(read(), { code: 'bridge_protocol_mismatch' })
  value = Response.json({ code: 'bridge_busy' }, { status: 503, headers: { 'Retry-After': '4' } })
  await assert.rejects(read(), { code: 'bridge_busy', retryAfter: 4 })
  await assert.rejects(read({ signal: AbortSignal.abort() }), { code: 'bridge_cancelled' })
})

const line = (value: unknown) => JSON.stringify(value) + '\n'
function frames(parts: Record<string, unknown>[], head = begin, end: Record<string, unknown> = {}) {
  const start = line({ type: 'begin', ...head })
  const hash = createHash('sha256')
  const records = parts.map((part, seq) => {
    const raw = line({ type: 'part', batchId: head.batchId, seq, ...part })
    hash.update(createHash('sha256').update(raw).digest())
    return raw
  })
  const finish = line({ type: 'end', batchId: head.batchId, digest: hash.digest('hex'), parts: parts.length,
    rows: { orders: 1, deals: 1, positions: 0 }, history: { mode: 'replaceAll' }, positions: { mode: 'replace' }, ...tail, ...end })
  return [start, ...records, finish]
}

const parts = [{ table: 'orders', ...history.orders }, { table: 'deals', ...history.deals }]
function stream(text: string) {
  const bytes = new TextEncoder().encode(text)
  const split = bytes.indexOf(0xe9) + 1 // deliberately split a UTF-8 comment inside a frame
  return new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.slice(0, split))
      controller.enqueue(bytes.slice(split))
      controller.close()
    },
  }), { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' } })
}

test('NDJSON 和 JSON 解码结果一致，保留毫秒、中文备注和 64 位票号', async t => {
  let response = stream(frames(parts).join(''))
  t.mock.method(globalThis, 'fetch', async () => response)
  const streamed = await read()
  response = Response.json(full)
  assert.deepEqual(streamed, await read())
  const raw = extractRawSnapshot(streamed.snapshot)
  assert.ok(raw?.platform === 'mt5')
  assert.equal(raw.orders[0][0], ticket)
  assert.equal(raw.orders[0][raw.ordersColumns.indexOf('Comment')], '黄金')
  assert.equal(raw.orders[0][raw.ordersColumns.indexOf('Time Done MSC')], now)
  assert.equal(raw.orders[0][raw.ordersColumns.indexOf('Tick Value Loss')], null)
})

test('断流、行缺失、篡改、重复票号、跨批、片序或数量错误均不得提交游标', async t => {
  let body: string
  t.mock.method(globalThis, 'fetch', async () => stream(body))
  const [first, a, b, last] = frames(parts)
  for (const raw of [
    first + a + b, first + b + last, first + a + b + last.trimEnd(), first + a + b + last + last,
    first + a.replace('黄金', '白银') + b + last, first + a.replace('"job"', '"other"') + b + last,
    first + b + a + last, first + a + b + last.replace('"orders":1', '"orders":2'),
    frames([...parts, parts[0]], begin, {
      rows: { orders: 2, deals: 1, positions: 0 }, check: { ...check, ordersTotal: 2 },
    }).join(''),
  ]) {
    body = raw
    await assert.rejects(read(), { code: 'history_unavailable' })
  }
  body = first + a + line({ type: 'error', batchId: 'job', code: 'account_mismatch' })
  await assert.rejects(read(), { code: 'account_mismatch' })
  body = first + 'x'.repeat(1 << 20) + '\n'
  await assert.rejects(read(), { code: 'history_too_large' })
})

test('只将明确的失败帧标记为可重试，重试时强制全量且不沿用游标', async t => {
  const requests: Headers[] = []
  const [first, part] = frames(parts)
  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    requests.push(new Headers(options.headers))
    if (requests.length > 1) return Response.json(full)
    return stream(first + part + line({
      type: 'error', batchId: 'job', code: 'history_unavailable', retryFull: true,
    }))
  })
  await assert.rejects(read(), { code: 'history_unavailable', retryFull: true })
  const result = await read({ cursor: 'old', retry: true })
  assert.equal(result.verifiedScope, 'full')
  assert.equal(requests[0].get('X-Sync-Retry'), null)
  assert.equal(requests[1].get('X-Sync-Retry'), '1')
  assert.equal(requests[1].get('X-Sync-Mode'), 'full')
  assert.equal(requests[1].get('X-Sync-Cursor'), null)
})

test('接收中断与取消关闭流，暂存失败不能返回成功结果', async t => {
  const [first, part] = frames(parts)
  let cancelled = false
  let response = new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode(first + part)) },
    cancel() { cancelled = true },
  }), { headers: { 'Content-Type': 'application/x-ndjson' } })
  t.mock.method(globalThis, 'fetch', async () => response)
  const controller = new AbortController()
  const pending = read({ signal: controller.signal })
  await new Promise(resolve => setImmediate(resolve))
  controller.abort()
  await assert.rejects(pending, { code: 'bridge_cancelled' })
  assert.ok(cancelled)

  const original = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB')
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'indexedDB', original)
    else Reflect.deleteProperty(globalThis, 'indexedDB')
  })
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true, value: { open() { throw new DOMException('Unavailable', 'QuotaExceededError') } },
  })
  response = stream(frames(parts).join(''))
  await assert.rejects(read(), { code: 'sync_storage_failed' })
})

test('MT4 结算和持仓跨片票号必须唯一，现金记录允许无平仓时间', async t => {
  const closed = ['1', 6, now, null, '', 0, 0, 0, 100, 0, 0, '', 'Deposit']
  const open = ['2', '2', now, 'XAUUSD', 'buy', 0.1, 100, 101, 2, 0, 0, '', 'EA']
  const batch = () => frames([
    { table: 'closed', schema: 'mt4.closed.1', rows: [closed] },
    { table: 'positions', schema: 'positions.1', rows: [open] },
  ], { ...begin, identity: { ...identity, platform: 'mt4' } }, {
    check: { balance: 100, equity: 102, floating: 2, credit: 0, currency: 'USD', historyTotal: 2, closedTotal: 1 },
    rows: { closed: 1, positions: 1 }, specs: { mode: 'replace', values: {} },
  })
  t.mock.method(globalThis, 'fetch', async () => stream(batch().join('')))
  const { snapshot } = await read()
  const raw = extractRawSnapshot(snapshot)
  assert.ok(raw?.platform === 'mt4')
  assert.equal(raw.openOrders.length, 1)
  assert.equal(raw.closedOrders.length, 1)
  assert.equal(importTables(snapshot).metadata.platform, 'mt4')
  open[0] = open[1] = '1'
  await assert.rejects(read(), { code: 'history_unavailable' })
})
