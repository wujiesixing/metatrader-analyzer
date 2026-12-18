import test from 'node:test'
import assert from 'node:assert/strict'
import * as XLSX from 'xlsx'
import { effectScope, nextTick } from 'vue'
import { language, setLanguage } from '../../src/i18n.ts'
import { emptyWorkspace } from '../../src/composables/useAccountLibrary.ts'
import { createTradeWorkspace } from '../../src/composables/useTradeWorkspace.ts'
import { selectSlippageRows } from '../../src/composables/slippageTable.ts'
import type { Execution } from '../../src/types/trading.ts'
import { summarizeSlippage, measured } from '../../src/lib/analytics/slippage.ts'
import { slipText } from '../../src/lib/formatSlippage.ts'
import { readBridgeSnapshot } from '../../src/lib/metatrader/bridgeClient.ts'
import { wireRoster, wireSync } from './bridgeFixtures.ts'
import { terminalAccountId } from '../../src/lib/metatrader/localAccounts.ts'
import { exportExcel, importFile, importTerminalSnapshot, parseRows } from '../../src/lib/reports/importer.ts'
import { extractRawSnapshot, mergeDeltaSnapshot, nextDeltaSince } from '../../src/lib/reports/snapshotMerge.ts'
import { parseSavedWorkspace } from '../../src/lib/workspaceValidation.ts'

function slipValue(leg?: Execution) {
  return measured(leg) ? leg.delta / (leg.point ?? 1) : undefined
}

const open = '2026.12.01 10:00:00'
const close = '2026.12.05 17:00:00'
const orders = ['Ticket', 'Position ID', 'Time', 'Time MSC', 'Symbol', 'Type', 'Volume', 'Price', 'State',
  'Magic', 'Comment', 'Reason', 'Stop Limit', 'Request Price', 'Point', 'Tick Size', 'Tick Value Profit', 'Tick Value Loss']
const deals = ['Ticket', 'Order', 'Position ID', 'Time', 'Time MSC', 'Symbol', 'Type', 'Entry', 'Volume',
  'Price', 'Profit', 'Commission', 'Swap', 'Fee', 'Magic', 'Comment']

function order(id: string, type: string, price: number, reason = '', limit = 0, request = 0) {
  return [id, '42', id === '1' ? open : close, 0, 'XAUUSD', type, 1, price, 'filled',
    '', id === '1' ? 'EA_1' : '', reason, limit, request, 0.01, 0.05, 5, 5.5]
}
function deal(id: string, orderId: string, type: string, entry: string, volume: number, price: number) {
  return [id, orderId, '42', entry === 'in' ? open : close, 0, 'XAUUSD', type, entry, volume, price,
    entry === 'in' ? 0 : 10, -0.5, 0, 0, '', '']
}
function snapshot() {
  return {
    format: 'metatrader-analyzer-snapshot', version: 2, platform: 'mt5', mode: 'full', capturedAt: close,
    account: { login: '123', server: 'Broker', company: '', currency: 'USD', balance: 1009, equity: 1009, profit: 0 },
    ordersTotal: 2, dealsTotal: 2,
    tables: {
      orders: { columns: orders, rows: [order('1', 'buy_stop', 4000), order('2', 'sell', 4010, 'tp')] },
      deals: { columns: deals, rows: [deal('101', '1', 'buy', 'in', 0.1, 4000.35), deal('102', '2', 'sell', 'out', 0.1, 4010.12)] },
      positions: { columns: ['Ticket', 'Position ID', 'Time', 'Time MSC', 'Symbol', 'Type', 'Volume', 'Price', 'Market Price', 'Profit', 'Swap', 'Magic', 'Comment'], rows: [] },
    },
  }
}
function paired(orderRows: unknown[][], dealRows: unknown[][]) {
  return parseRows([orders, ...orderRows, deals, ...dealRows], { platform: 'mt5', currency: 'USD' }).trades
}

function compactSnapshot(price = 4000) {
  const frame = snapshot()
  const table = frame.tables.orders
  table.columns = table.columns.slice(0, -4)
  table.rows = table.rows.map(row => row.slice(0, -4))
  table.rows[0][7] = price
  return { ...frame, symbolSpecs: { XAUUSD: [0.01, 0.05, 5, 5.5] } }
}

test('MT5 同品种参数引用可复用，参数无效或引用缺失时不接受同步结果', async (t) => {
  const profile = { address: 'https://vps.example:8443', bridgeId: '03fd3881-7622-4f84-878c-6a5ebfad3510' }
  const payload = wireSync({ ...profile, platform: 'mt5', sourceId: 'a', captured: 500, snapshot: compactSnapshot() })
  t.mock.method(globalThis, 'fetch', async () => Response.json(payload))
  const read = () => readBridgeSnapshot(profile, 'a', 'a'.repeat(43))
  const [trade] = importTerminalSnapshot((await read()).snapshot).trades
  assert.equal(slipValue(trade.openExecution), -35)
  assert.equal(slipValue(trade.closeExecution), 12)
  payload.specs.values.XAUUSD = [0.01, 0.05, 5]
  await assert.rejects(read())
  payload.specs.values.XAUUSD = [0.01, -1, 5, 5]
  await assert.rejects(read())
  delete payload.specs.values.XAUUSD
  await assert.rejects(read())
})

test('滑点统计随交易历史同步，打开、切换和重载无额外请求，失败保留原值，清除立即生效', async (t) => {
  const scope = effectScope()
  t.after(() => scope.stop())
  const values = new Map<string, string>()
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
    removeItem: (key: string) => { values.delete(key) },
  }
  const reopen = () => scope.run(() => createTradeWorkspace({ storage, confirm: () => true }))!
  const bridgeId = '03fd3881-7622-4f84-878c-6a5ebfad3510'
  const source = { id: 'a', platform: 'mt5' as const, login: '123', server: 'Broker', status: 'ready', checkedAt: 10 }
  const other = { ...source, id: 'b', login: '456' }
  const id = terminalAccountId(source)
  const requests: [string, string | null][] = []
  let mode = 'ok'
  t.mock.method(globalThis, 'fetch', async (input: string, options?: RequestInit) => {
    const url = new URL(input)
    const cursor = new Headers(options?.headers).get('X-Sync-Cursor')
    requests.push([url.pathname + url.search, cursor])
    if (url.pathname === '/v2/sources') {
      return Response.json(wireRoster({ bridgeId, sources: [source, other] }))
    }
    if (mode === 'error') return Response.json({
      code: 'history_unavailable', details: { stage: 'orders', expected: 0, received: 12769 },
    }, { status: 409 })
    const response = wireSync({
      bridgeId, sourceId: source.id, platform: 'mt5', captured: 499 + requests.length,
      snapshot: compactSnapshot(requests.length === 2 ? 4000 : 3999),
    }, { cursor: cursor ?? undefined })
    return Response.json(mode === 'cached' ? { ...response,
      history: { mode: 'unchanged' }, positions: { mode: 'unchanged' } } : response)
  })
  async function showSlippage(w: ReturnType<typeof reopen>) {
    w.navigateTo('slippage')
    await nextTick()
    await new Promise(resolve => setImmediate(resolve))
  }
  const w = reopen()
  assert.ok(await w.loadBridgeAccounts({ host: 'vps.example', port: '8443', pairingCode: 'a'.repeat(43), remember: true }))
  const group = w.activeAccountId.value
  await showSlippage(w)
  assert.equal(w.filtered.value.length, 0)
  await w.switchAccount(id)
  assert.deepEqual(requests, [['/v2/sources', null]])
  await w.refreshTerminal()
  assert.equal(w.activeRefreshError.value, '')
  assert.deepEqual(requests.at(-1), ['/v2/accounts/a/sync', null])
  assert.equal(w.trades.value.length, 1)
  assert.equal(slipValue(w.filtered.value[0].openExecution), -35)
  assert.equal(w.savedAccounts.value.find(row => row.id === id)?.action, 'clear')
  await w.switchAccount(terminalAccountId(other))
  assert.equal(w.filtered.value.length, 0)
  await w.switchAccount(group)
  assert.deepEqual(w.filtered.value.map(trade => trade.sourceAccountId), [id])
  assert.equal(summarizeSlippage(w.filtered.value, 'account').summary.samples, 2)
  await w.switchAccount(id)
  const restored = reopen()
  assert.equal(restored.savedAccounts.value.find(row => row.id === id)?.action, 'clear')
  await showSlippage(restored)
  assert.equal(requests.length, 2)
  assert.equal(slipValue(restored.filtered.value[0].openExecution), -35)
  restored.navigateTo('trades')
  await restored.refreshTerminal()
  assert.deepEqual(requests.at(-1), ['/v2/accounts/a/sync', null])
  assert.equal(slipValue(restored.trades.value[0].openExecution), -135)
  await showSlippage(restored)
  assert.equal(requests.length, 3)
  assert.equal(slipValue(restored.filtered.value[0].openExecution), -135)
  mode = 'cached'
  await restored.refreshTerminal()
  assert.deepEqual(requests.at(-1), ['/v2/accounts/a/sync', 'c502'])
  assert.equal(restored.activeRefreshError.value, '')
  assert.equal(slipValue(restored.filtered.value[0].openExecution), -135)
  mode = 'error'
  await restored.refreshTerminal()
  assert.match(restored.activeRefreshError.value, /12769/)
  assert.equal(slipValue(restored.filtered.value[0].openExecution), -135)
  await restored.removeAccount(id)
  assert.equal(restored.filtered.value.length, 0)
  assert.equal(requests.length, 5)
  assert.equal(restored.savedAccounts.value.find(row => row.id === id)?.action, 'forget')
})

test('MT5 挂单按实际买卖侧计算，点大小和最小跳动分开，滑点不重复计入盈亏', () => {
  const { trades: [t], report } = importTerminalSnapshot(snapshot())
  assert.equal(t.strategy, 'EA_1')
  assert.equal(t.openExecution?.kind, 'stop')
  assert.equal(t.openExecution?.reference, 4000)
  assert.equal(t.openExecution?.delta, -0.35)
  assert.equal(slipValue(t.openExecution), -35)
  assert.equal(slipText(t.openExecution?.delta, t.openExecution?.point), '-35 点')
  assert.equal(t.closeExecution?.kind, 'tp')
  assert.equal(t.closeExecution?.delta, 0.12)
  assert.equal(slipValue(t.closeExecution), 12)
  assert.equal(t.openExecution?.amount, -3.85)
  assert.equal(t.closeExecution?.amount, 1.2)
  assert.equal(report.closedNet, 9)
  assert.equal(t.net, 9)
  assert.equal(report.ledgerEndBalance, 1009)
})

test('空单限价、止损和止损限价单以可成交的限价作基准，触发价不能代替缺失限价', () => {
  const fills = [deal('1', '1', 'sell', 'in', 1, 100.05), deal('2', '2', 'buy', 'out', 1, 103.2)]
  const exit = order('2', 'buy', 103, 'sl')
  const [t] = paired([order('1', 'sell limit', 100), exit], fills)
  assert.equal(slipValue(t.openExecution), 5)
  assert.equal(slipValue(t.closeExecution), -20)
  const [limit] = paired([order('1', 'sell_stop_limit', 101, '', 100), exit], fills)
  assert.equal(limit.openExecution?.reference, 100)
  assert.equal(limit.openExecution?.trigger, 101)
  assert.equal(slipValue(limit.openExecution), 5)
  const [missing] = paired([order('1', 'sell stop limit', 101), exit], fills)
  assert.equal(slipValue(missing.openExecution), undefined)
})

test('不可计算与零滑点互斥，普通市价成交、无效订单和错误关联不会制造零样本', () => {
  const fills = [deal('1', '1', 'buy', 'in', 1, 100), deal('2', '2', 'sell', 'out', 1, 101)]
  const noReference = order('2', 'sell', 101)
  function invalid(index: number, value: string) {
    const row = order('1', 'buy_stop', 99)
    row[index] = value
    return row
  }
  for (const row of [order('1', 'buy', 100), order('1', 'buy_stop', 0), order('1', 'sell_stop', 99),
    invalid(8, 'canceled'), invalid(4, 'EURUSD'), invalid(1, '43')]) {
    const [t] = paired([row, noReference], fills)
    assert.equal(slipValue(t.openExecution), undefined)
    assert.equal(slipValue(t.closeExecution), undefined)
    assert.equal(summarizeSlippage([t], 'symbol').summary.samples, 0)
  }
  const [t] = paired([order('1', 'buy', 100, '', 0, 100), noReference], fills)
  assert.equal(slipValue(t.openExecution), 0)
  assert.equal(slipText(0, 0.01), '0 点')
  assert.equal(t.openExecution?.kind, 'market')
  assert.equal(summarizeSlippage([t], 'symbol').summary.flat, 1)
})

test('止损止盈只使用可核对的直接平仓订单价，拒绝反手、对冲平仓和矛盾的持仓或手数', () => {
  const opening = order('1', 'buy_stop', 100)
  const entry = deal('1', '1', 'buy', 'in', 1, 100.1)
  const exit = deal('2', '2', 'sell', 'out', 1, 99.9)
  const stop = order('2', 'sell', 100, 'sl')
  const [valid] = paired([opening, stop], [entry, exit])
  assert.equal(valid.closeExecution?.delta, -0.1)
  const withoutPosition = [...stop]
  withoutPosition[1] = ''
  // Reports can omit position IDs on both sides while preserving the order ticket.
  const noPositionExit = [...exit]
  noPositionExit[2] = ''
  const [byTicket] = paired([opening, withoutPosition], [entry, noPositionExit])
  assert.equal(byTicket.closeExecution?.delta, -0.1)
  const small = [...stop]
  small[6] = 0.5
  for (const [closingOrder, fill] of [
    [withoutPosition, exit], [small, exit], [order('2', 'sell', 0, 'sl'), exit],
    [stop, deal('2', '2', 'sell', 'out by', 1, 99.9)],
    [stop, deal('2', '2', 'sell', 'in/out', 1, 99.9)],
  ]) {
    const [trade] = paired([opening, closingOrder], [entry, fill])
    assert.equal(trade.net, valid.net)
    assert.equal(trade.openExecution?.delta, -0.1)
    assert.equal(trade.closeExecution?.delta, undefined)
    assert.equal(summarizeSlippage([trade], 'symbol').summary.samples, 1)
  }
})

test('同一订单多次成交按原始合计手数校验，超额时只排除该侧的滑点', () => {
  const opening = order('1', 'buy_stop', 100)
  const fills = [deal('1', '1', 'buy', 'in', 1, 100.1),
    deal('2', '2', 'sell', 'out', 0.6, 104.9), deal('3', '2', 'sell', 'out', 0.4, 104.8)]
  for (const reason of ['sl', 'tp']) {
    const exit = order('2', 'sell', 105, reason)
    const [valid] = paired([opening, exit], fills)
    assert.equal(valid.closeExecution?.delta, -0.14)
    assert.equal(valid.closeExecution?.amount, -15.4)
    exit[6] = 0.6
    const [invalid] = paired([opening, exit], fills)
    assert.equal(invalid.closeExecution?.delta, undefined)
    assert.deepEqual(invalid.openExecution, valid.openExecution)
    assert.equal(invalid.net, valid.net)
    assert.equal(summarizeSlippage([invalid], 'symbol').summary.samples, 1)
  }
})

test('多次成交按实际手数加权，只要一部分缺参考价就排除该侧，保留另一侧', () => {
  const orders = [order('1', 'buy_stop', 100), order('2', 'buy_limit', 101),
    order('3', 'sell', 105, 'tp'), order('4', 'sell', 106, 'tp')]
  const fills = [deal('1', '1', 'buy', 'in', 0.25, 100.4), deal('2', '2', 'buy', 'in', 0.75, 100.8),
    deal('3', '3', 'sell', 'out', 0.5, 104.8), deal('4', '4', 'sell', 'out', 0.5, 106.4)]
  const [t] = paired(orders, fills)
  assert.equal(t.openExecution?.kind, 'mixed')
  assert.equal(t.openExecution?.reference, 100.75)
  assert.equal(t.openExecution?.delta, 0.05)
  assert.equal(t.closeExecution?.delta, 0.1)
  assert.equal(t.openExecution?.amount, 4)
  assert.equal(t.closeExecution?.amount, 9)
  const [missing] = paired(orders.slice(0, 3), fills)
  assert.equal(missing.closeExecution?.delta, undefined)
  const result = summarizeSlippage([missing], 'symbol')
  assert.equal(result.rows[0].avgClose, undefined)
  assert.equal(result.summary.samples, 1)
  assert.equal(result.summary.amount, 4)
})

test('部分平仓与反手只计已平部分的金额，不重复计整笔委托量', () => {
  const [part] = paired([order('1', 'buy_stop', 100), order('2', 'sell', 105, 'tp')],
    [deal('1', '1', 'buy', 'in', 1, 100.1), deal('2', '2', 'sell', 'out', 0.2, 105.1)])
  assert.equal(part.openExecution?.amount, -2.2)
  assert.equal(part.closeExecution?.amount, 2)
  const trades = paired([order('1', 'buy_stop', 100), order('2', 'sell_stop', 98), order('3', 'buy', 97, 'tp')],
    [deal('1', '1', 'buy', 'in', 0.25, 100.1), deal('2', '2', 'sell', 'in/out', 1, 97.9),
      deal('3', '3', 'buy', 'out', 0.75, 96.8)])
  assert.equal(trades.length, 2)
  assert.equal(trades[0].closeExecution?.amount, -2.75)
  assert.equal(trades[1].openExecution?.amount, -8.25)
})

test('多次成交抵消不产生虚假滑点，金额可估算样本独立计数', () => {
  const [t] = paired([order('1', 'buy_stop', 100), order('2', 'sell', 101, 'tp')],
    [deal('1', '1', 'buy', 'in', 0.1, 100.3), deal('2', '1', 'buy', 'in', 0.3, 99.9),
      deal('3', '2', 'sell', 'out', 0.4, 101)])
  assert.equal(t.openExecution?.delta, 0)
  assert.equal(t.closeExecution?.delta, 0)
  const missing = { ...t, openExecution: { ...t.openExecution!, point: undefined, amount: undefined, currency: undefined } }
  const { summary } = summarizeSlippage([missing], 'symbol')
  assert.equal(summary.flat, 2)
  assert.equal(summary.priced, 1)
  assert.equal(summary.amount, 0)
  const noMoney = summarizeSlippage([{ ...missing, closeExecution: undefined }], 'symbol')
  assert.equal(noMoney.summary.amount, undefined)
  assert.equal(noMoney.summary.priced, 0)
})

test('MT4 回测跟随挂单和止损修改，普通历史报告不从开平仓差或止损列推测滑点', () => {
  const { trades: [t] } = parseRows([
    ['Symbol:', 'GBPUSD'], ['#', 'Time', 'Type', 'Order', 'Size', 'Price', 'S/L', 'T/P', 'Profit', 'Balance'],
    [1, open, 'buy stop', 42, 1, 1.19, 0, 0],
    [2, open, 'modify', 42, 1, 1.2, 0, 0],
    [3, open, 'buy', 42, 1, 1.20003, 1.188, 0],
    [4, open, 'modify', 42, 1, 1.20003, 1.19, 0],
    [5, close, 's/l', 42, 1, 1.18999, 0, 0, -10, 990],
  ])
  assert.equal(t.openExecution?.reference, 1.2)
  assert.equal(t.openExecution?.delta, -0.00003)
  assert.equal(t.closeExecution?.delta, -0.00001)
  assert.equal(t.openExecution?.point, undefined)
  assert.equal(t.openExecution?.amount, undefined)
  const regular = parseRows([['Closed Transactions:'],
    ['Ticket', 'Open Time', 'Type', 'Size', 'Item', 'Price', 'S/L', 'Close Time', 'Close Price', 'Profit'],
    [42, open, 'buy', 1, 'GBPUSD', 1.2, 1.19, close, 1.18999, -10]])
  assert.equal(summarizeSlippage(regular.trades, 'symbol').summary.trades, 0)
})

test('MT5 持仓表只引用同订单的开仓参考价，不按平仓时间猜测平仓单', () => {
  const trades = parseRows([
    ['Time', 'Position', 'Symbol', 'Type', 'Volume', 'Price', 'Time', 'Price', 'Profit'],
    [open, '1', 'XAUUSD', 'buy', 1, 4000.23, close, 4010.15, 992],
    ['Time', 'Order', 'Symbol', 'Type', 'Volume', 'Price', 'State'],
    [open, '1', 'XAUUSD', 'buy stop', '1 / 1', 4000, 'filled'],
    [close, '2', 'XAUUSD', 'sell', '1 / 1', 4010, 'filled'],
  ]).trades
  assert.equal(trades[0].openExecution?.delta, -0.23)
  assert.equal(trades[0].closeExecution, undefined)
  assert.equal(slipText(trades[0].openExecution?.delta), '-0.23 价差')
})

test('MT5 持仓表有明确持仓编号时核对平仓单，报告盈亏和成交手续费不重复入账', () => {
  const snap = snapshot()
  const result = parseRows([
    ['Time', 'Position', 'Symbol', 'Type', 'Volume', 'Price', 'Time', 'Price', 'Profit'],
    [open, '42', 'XAUUSD', 'buy', 0.1, 4000.35, close, 4010.12, 10],
    orders, ...snap.tables.orders.rows, deals, ...snap.tables.deals.rows,
  ])
  assert.equal(result.trades.length, 1)
  assert.equal(result.trades[0].net, 10)
  assert.equal(slipValue(result.trades[0].openExecution), -35)
  assert.equal(slipValue(result.trades[0].closeExecution), 12)
})

test('滑点统计按侧计数，空值不占分母，零值参与，品种、单位和币种不会混算', () => {
  const t = importTerminalSnapshot(snapshot()).trades[0]
  const zero = { ...t, openExecution: { ...t.openExecution!, delta: 0, point: undefined, amount: 0 }, closeExecution: undefined }
  const unknown = { ...t, openExecution: undefined, closeExecution: undefined }
  const other = { ...t, symbol: 'EURUSD', openExecution: undefined, closeExecution: { ...t.closeExecution!, currency: 'EUR' } }
  const { summary, rows } = summarizeSlippage([t, zero, unknown, other], 'symbol')
  assert.deepEqual([summary.trades, summary.samples, summary.flat, summary.favorable, summary.adverse], [3, 4, 1, 2, 1])
  assert.equal(summary.currency, null)
  assert.equal(summary.amount, undefined)
  const accounts = summarizeSlippage([{ ...t, sourceAccountId: '1', sourceAccountName: 'Shared name' },
    { ...t, sourceAccountId: '2', sourceAccountName: 'Shared name' }], 'account')
  assert.equal(accounts.rows.length, 2)
  assert.equal(rows.length, 2)
  assert.equal(rows[1].point, undefined)
  assert.equal(rows[1].avgOpen, -0.175)
  assert.equal(rows[1].avgClose, 0.12)
  assert.equal(rows[1].worst, -0.35)
  assert.equal(rows[0].avgOpen, undefined)
  assert.equal(rows[0].worst, undefined)
  assert.deepEqual(summarizeSlippage([unknown], 'month').rows, [])
  assert.equal(summarizeSlippage([t, other], 'strategy').rows.length, 2)
  assert.equal(summarizeSlippage([t], 'hour').rows[0].label, '17:00')
  const entries = summarizeSlippage([t, zero, unknown, other], 'symbol', 'open')
  assert.deepEqual([entries.summary.trades, entries.summary.samples, entries.summary.flat], [2, 2, 1])
  assert.equal(entries.rows.length, 1)
  assert.equal(entries.rows[0].avgClose, undefined)
  assert.equal(entries.summary.currency, t.openExecution!.currency)
  const exits = summarizeSlippage([t, zero, unknown, other], 'symbol', 'close')
  assert.deepEqual([exits.summary.trades, exits.summary.samples, exits.summary.favorable], [2, 2, 2])
  assert.ok(exits.rows.every(r => !r.openings && r.avgOpen === undefined && r.worst === undefined))
  assert.equal(exits.summary.currency, null)
})

test('覆盖率按选定开平仓样本计，金额覆盖率只使用已知滑点，平均值按实际样本数计算', () => {
  const trade = importTerminalSnapshot(snapshot()).trades[0]
  const trades = Array.from({ length: 100 }, (_, i) => ({
    ...trade, id: String(i),
    openExecution: i < 60 ? trade.openExecution : undefined,
    closeExecution: i < 40 ? trade.closeExecution : i < 60 || i >= 90 ? undefined
      : { ...trade.closeExecution!, amount: undefined, currency: undefined },
  }))
  const { summary: both, rows: [row] } = summarizeSlippage(trades, 'symbol')
  assert.deepEqual([both.trades, both.samples, both.possibleSamples, both.priced], [90, 130, 200, 100])
  assert.equal(both.samples / both.possibleSamples, 0.65)
  assert.equal((both.priced / both.samples * 100).toFixed(2), '76.92')
  assert.equal(both.adversePriced, 60)
  assert.equal(both.favorablePriced, 40)
  assert.ok(Math.abs(both.favorableAmount! - 48) < 1e-9)
  assert.ok(Math.abs(both.adverseAmount! + 231) < 1e-9)
  assert.ok(Math.abs(both.amount! + 183) < 1e-9)
  assert.ok(Math.abs(row.avg - (-0.35 * 60 + 0.12 * 70) / 130) < 1e-12)
  const entry = summarizeSlippage(trades, 'symbol', 'open').summary
  assert.deepEqual([entry.samples, entry.possibleSamples, entry.priced, entry.favorableAmount], [60, 100, 60, 0])
  const exit = summarizeSlippage(trades, 'symbol', 'close').summary
  assert.deepEqual([exit.samples, exit.possibleSamples, exit.priced, exit.adverseAmount], [70, 100, 40, 0])
  const empty = summarizeSlippage([], 'symbol').summary
  assert.deepEqual([empty.possibleSamples, empty.samples, empty.priced, empty.amount], [0, 0, 0, undefined])
})

test('大量正负滑点相抵时均值与净额为零，并保留真实的微小滑点', () => {
  const t = importTerminalSnapshot(snapshot()).trades[0]
  const trades = Array.from({ length: 1000 }, (_, i) => ({
    ...t,
    openExecution: { ...t.openExecution!, delta: 0.01, amount: 0.1 },
    closeExecution: { ...t.closeExecution!, delta: i % 2 ? -0.02 : 0, amount: i % 2 ? -0.2 : 0 },
  }))
  const { summary, rows: [row] } = summarizeSlippage(trades, 'symbol')
  assert.deepEqual([summary.favorableAmount, summary.adverseAmount, summary.amount], [100, -100, 0])
  assert.deepEqual([row.avg, row.amount], [0, 0])
  trades[0].closeExecution.delta = 1e-10
  trades[0].closeExecution.amount = 1e-9
  const residual = summarizeSlippage(trades, 'symbol')
  assert.ok(Math.abs(residual.summary.amount! - 1e-9) < 1e-13)
  assert.ok(Math.abs(residual.rows[0].avg - 5e-14) < 1e-17)
})

test('金额、平均滑点和金额覆盖率按显示口径排序，跨币种不合计，无金额与零金额分开', () => {
  const trade = importTerminalSnapshot(snapshot()).trades[0]
  const result = summarizeSlippage([
    { ...trade, symbol: 'A', closeExecution: { ...trade.closeExecution!, amount: undefined } },
    { ...trade, symbol: 'B', openExecution: undefined, closeExecution: { ...trade.closeExecution!, currency: 'EUR' } },
    { ...trade, symbol: 'C', openExecution: undefined, closeExecution: { ...trade.closeExecution!, amount: undefined } },
    { ...trade, symbol: 'D', openExecution: undefined, closeExecution: { ...trade.closeExecution!, delta: 0, amount: 0 } },
  ], 'symbol')
  const s = result.summary
  assert.deepEqual([s.samples, s.priced, s.currency, s.amount, s.favorableAmount, s.adverseAmount],
    [5, 3, null, undefined, undefined, undefined])
  const cols = (key: 'avg' | 'priced' | 'amountCoverage' | 'favorableAmount' | 'adverseAmount') =>
    selectSlippageRows(result.rows, '', key, 'asc').map(row => row.symbol).join('')
  assert.equal(cols('avg'), 'ADBC')
  assert.equal(cols('priced'), 'CABD')
  assert.equal(cols('amountCoverage'), 'CABD')
  assert.equal(cols('favorableAmount'), 'BADC')
  assert.equal(cols('adverseAmount'), 'BADC')
})

test('滑点表按占比和显示单位排序，缺失值置底，搜索维度或品种不改变原始顺序', () => {
  const trade = importTerminalSnapshot(snapshot()).trades[0]
  const base = summarizeSlippage([trade], 'symbol').rows[0]
  const rows = [
    { ...base, label: 'EA 10', symbol: 'A', avgOpen: 0.2, point: 0.1, amount: 5, currency: 'USD', favorable: 2, samples: 5 },
    { ...base, label: 'EA 2', symbol: 'B', avgOpen: 0.05, point: 0.01, amount: 4, currency: 'EUR', favorable: 1, samples: 1 },
    { ...base, label: 'Other', symbol: 'FX', avgOpen: undefined, amount: undefined, favorable: 0, samples: 1 },
    { ...base, label: 'Other', symbol: 'X', avgOpen: -1, point: undefined, amount: 2, currency: 'EUR', favorable: 1, samples: 2 },
  ]
  const symbols = (items: { symbol: string }[]) => items.map(r => r.symbol)
  assert.deepEqual(symbols(selectSlippageRows(rows, '  ea ', 'label', 'asc')), ['B', 'A'])
  assert.deepEqual(symbols(selectSlippageRows(rows, 'x', null, null)), ['FX', 'X'])
  assert.deepEqual(symbols(selectSlippageRows(rows, '', 'avgOpen', 'asc')), ['A', 'B', 'X', 'FX'])
  assert.deepEqual(symbols(selectSlippageRows(rows, '', 'avgOpen', 'desc')), ['B', 'A', 'X', 'FX'])
  assert.deepEqual(symbols(selectSlippageRows(rows, '', 'favorable', 'desc')), ['B', 'X', 'A', 'FX'])
  assert.deepEqual(symbols(selectSlippageRows(rows, '', 'amount', 'desc')), ['B', 'X', 'A', 'FX'])
  assert.deepEqual(symbols(rows), ['A', 'B', 'FX', 'X'])
})

test('净盈亏按交易净额筛选，交易搜索支持 Magic，滑点侧别与交易记录独立保存和重置', async (t) => {
  const scope = effectScope()
  t.after(() => scope.stop())
  const w = scope.run(() => createTradeWorkspace({ storage: null }))!
  const base = importTerminalSnapshot(snapshot()).trades[0]
  w.navigateTo('trades')
  w.trades.value = [
    { ...base, id: '1', net: 1, magic: '732456' },
    { ...base, id: '2', net: -3, profit: 2, commission: -5, magic: '' },
    { ...base, id: '3', net: 0, magic: '' },
  ]
  await nextTick()
  w.search.value = ' 732456 '
  assert.deepEqual(w.tableTrades.value.map(t => t.id), ['1'])
  w.search.value = ''
  for (const [result, net] of [['win', 1], ['flat', 0], ['loss', -3]] as const) {
    w.filters.value.outcome = result
    assert.deepEqual(w.tableTrades.value.map(t => t.net), [net])
  }
  w.navigateTo('slippage')
  w.filters.value.slippageSide = 'open'
  assert.equal(w.filtered.value.length, 3)
  w.navigateTo('trades')
  assert.equal(w.filters.value.outcome, 'loss')
  w.resetFilters()
  assert.equal(w.filtered.value.length, 3)
  w.navigateTo('slippage')
  assert.equal(w.filters.value.slippageSide, 'open')
  w.resetFilters()
  assert.equal(w.filters.value.slippageSide, 'both')
})

test('增量跨日合并保留旧挂单，用最新成交重算，备份恢复拒绝无效值', () => {
  const base = extractRawSnapshot(snapshot())!
  const next = snapshot()
  next.tables.orders.rows.shift()
  next.tables.deals.rows.shift()
  next.tables.deals.rows[0][9] = 4009.99
  const result = mergeDeltaSnapshot(base, { ...next, mode: 'delta', since: nextDeltaSince(base) })
  assert.ok(result)
  const { trades, report } = importTerminalSnapshot(result.merged)
  assert.equal(slipValue(trades[0].openExecution), -35)
  assert.equal(slipValue(trades[0].closeExecution), -1)
  const saved = { ...emptyWorkspace(), trades, report }
  assert.deepEqual(parseSavedWorkspace(JSON.parse(JSON.stringify(saved)))?.trades[0].openExecution, trades[0].openExecution)
  trades[0].openExecution!.delta = NaN
  assert.equal(parseSavedWorkspace(saved), null)
})

test('交易记录忽略已移除的旧滑点与开仓类型筛选，保留普通筛选', async (t) => {
  const scope = effectScope()
  t.after(() => scope.stop())
  const stored = JSON.stringify({
    local: { trades: { filters: { from: '2026-01-01', orderKind: 'limit', slippage: 'unknown' } } },
  })
  const storage = {
    getItem: (key: string) => key === 'metatrader-analyzer-view-preferences' ? stored : null,
    setItem() {},
    removeItem() {},
  }
  const w = scope.run(() => createTradeWorkspace({ storage }))!
  w.navigateTo('trades')
  w.trades.value = importTerminalSnapshot(snapshot()).trades
  await nextTick()
  assert.equal(w.filters.value.from, '2026-01-01')
  assert.ok(!('orderKind' in w.filters.value) && !('slippage' in w.filters.value))
  assert.equal(w.tableTrades.value.length, 1)
})

test('本地报告直接显示滑点统计，品种重命名不覆盖原始数据或改变滑点，三个页面独立筛选', async (t) => {
  const scope = effectScope()
  t.after(() => scope.stop())
  const w = scope.run(() => createTradeWorkspace({ storage: null }))!
  const base = importTerminalSnapshot(snapshot()).trades[0]
  w.page.value = 'trades'
  w.trades.value = [base, ...Array.from({ length: 20 }, (_, i) => ({
    ...base, id: String(i), symbol: 'GBPUSD', direction: base.direction === 'buy' ? 'sell' as const : 'buy' as const,
    openExecution: undefined, closeExecution: undefined,
  }))]
  await nextTick()
  assert.equal(w.pageCount.value, 2)
  w.currentPage.value = 2
  w.filters.value.direction = base.direction
  await nextTick()
  assert.equal(w.currentPage.value, 1)
  assert.equal(w.tableTrades.value.length, 1)
  w.search.value = 'GBPUSD'
  assert.equal(w.tableTrades.value.length, 0)
  w.search.value = ''
  w.page.value = 'analysis'
  assert.equal(w.filtered.value.length, 21)
  w.filters.value.symbols = ['GBPUSD']
  assert.equal(summarizeSlippage(w.filtered.value, 'symbol').summary.samples, 0)
  w.navigateTo('slippage')
  await nextTick()
  assert.equal(w.filtered.value.length, 21)
  assert.equal(summarizeSlippage(w.filtered.value, 'symbol').summary.samples, 2)
  w.navigateTo('symbols')
  w.rulePrefixes.value = ['XAU']
  w.ruleName.value = 'GOLD'
  await w.addRule(['global'])
  w.navigateTo('slippage')
  await nextTick()
  w.filters.value.symbols = ['GOLD']
  assert.equal(w.filtered.value.length, 1)
  assert.equal(w.filtered.value[0].originalSymbol, 'XAUUSD')
  assert.equal(slipValue(w.filtered.value[0].openExecution), -35)
  assert.equal(w.trades.value[0].symbol, 'XAUUSD')
  w.navigateTo('analysis')
  assert.deepEqual(w.filters.value.symbols, ['GBPUSD'])
  w.page.value = 'trades'
  await nextTick()
  assert.equal(w.filters.value.direction, base.direction)
  assert.equal(w.tableTrades.value.length, 1)
  w.resetFilters()
  assert.equal(w.tableTrades.value.length, 21)
})

test('交易记录导出只包含交易字段，重新导入保留原品种和成交价，不推测滑点', async (t) => {
  const first = importTerminalSnapshot(snapshot()).trades[0]
  const second = { ...first, id: '9', openPrice: 4000, openExecution: { ...first.openExecution!, delta: 0, amount: 0 }, closeExecution: undefined }
  let exported: Uint8Array | undefined
  const previous = language.value
  XLSX.set_fs({ writeFileSync: (_: string, bytes: Uint8Array) => { exported = bytes } })
  t.after(() => { XLSX.set_fs(undefined); setLanguage(previous) })
  for (const lang of ['zh', 'en'] as const) {
    setLanguage(lang)
    exportExcel([{ ...first, originalSymbol: 'GOLD' }, second], 'trades.xlsx')
    assert.ok(exported)
    const workbook = XLSX.read(exported)
    const [header, row] = XLSX.utils.sheet_to_json<string[]>(workbook.Sheets[workbook.SheetNames[0]], { header: 1 })
    assert.equal(row[header.indexOf(lang === 'zh' ? '统一品种' : 'Mapped Symbol')], first.symbol)
    assert.doesNotMatch(header.join('|'), /订单类型|滑点|点大小|参考价|触发价|order type|slippage|point|reference|trigger|impact/i)
    assert.equal(header.length, row.length)
    const { trades } = await importFile(new Blob([new Uint8Array(exported)]))
    const reimported = trades.find((trade) => trade.id === first.id)!
    assert.equal(reimported.symbol, 'GOLD')
    assert.equal(reimported.openPrice, first.openPrice)
    assert.equal(reimported.closePrice, first.closePrice)
    assert.equal(trades.find((trade) => trade.id === second.id)?.symbol, second.symbol)
    assert.equal(summarizeSlippage(trades, 'symbol').summary.samples, 0)
    assert.equal(summarizeSlippage([first, second], 'symbol').summary.samples, 3)
    const currencyLabel = lang === 'zh' ? '币种' : 'Currency'
    assert.ok(!header.includes(currencyLabel))
    exportExcel([{ ...first, sourceAccountId: 'a' }, { ...second, sourceAccountId: 'b' }],
      'mixed.xlsx', undefined, new Map([['a', 'EUR'], ['b', 'USD']]))
    const mixed = XLSX.read(exported)
    const [columns, a, b] = XLSX.utils.sheet_to_json<string[]>(mixed.Sheets[mixed.SheetNames[0]], { header: 1 })
    const index = columns.indexOf(currencyLabel)
    assert.deepEqual([a[index], b[index]], ['EUR', 'USD'])
  }
})
