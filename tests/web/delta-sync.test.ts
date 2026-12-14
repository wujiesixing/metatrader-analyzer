import test from 'node:test'
import assert from 'node:assert/strict'
import { effectScope } from 'vue'
import { createTradeWorkspace } from '../../src/composables/useTradeWorkspace.ts'
import {
  extractRawSnapshot,
  fullSyncDue,
  historyNarrowed,
  mergeDeltaSnapshot,
  nextDeltaSince,
  verifyDeltaReconciliation,
} from '../../src/lib/reports/snapshotMerge.ts'
import { importTerminalSnapshot } from '../../src/lib/reports/importer.ts'

const orderCols = 'Ticket|Position ID|Time|Time MSC|Symbol|Type|Volume|Price|State|Magic|Comment'.split('|')
const dealCols = 'Ticket|Order|Position ID|Time|Time MSC|Symbol|Type|Entry|Volume|Price|Profit|Commission|Swap|Fee|Magic|Comment'.split('|')
const posCols = 'Ticket|Position ID|Time|Time MSC|Symbol|Type|Volume|Price|Market Price|Profit|Swap|Magic|Comment'.split('|')

function mt5Frame(balance: number, deals: unknown[][], positions: unknown[][], mode: 'full' | 'delta' = 'full', since?: number) {
  return {
    format: 'metatrader-analyzer-snapshot',
    version: 2,
    platform: 'mt5',
    mode, ordersTotal: 0, dealsTotal: deals.length,
    ...(since !== undefined ? { since } : {}),
    capturedAt: '2026.12.10 12:00:00',
    account: { login: '501', server: 'Broker-Delta', company: 'Broker', currency: 'USD', balance, equity: balance, profit: 0 },
    tables: {
      orders: { columns: orderCols, rows: [] },
      deals: { columns: dealCols, rows: deals },
      positions: { columns: posCols, rows: positions },
    },
  }
}

test('MT5 跨 10 天开平仓增量合并保留原开仓信息与策略备注，且账本与全量完全一致', () => {
  const deposit = ['1', '1', '', '2026.12.01 08:00:00', 0, '', 'balance', 'in', 0, 0, 1000, 0, 0, 0, '', 'Deposit']
  const openDeal = ['2', '10', '10', '2026.12.01 09:00:00', 0, 'EURUSD', 'buy', 'in', 0.5, 1.1, 0, -2, 0, 0, '777', 'EA_Breakout']
  const openPos = ['10', '10', '2026.12.01 09:00:00', 0, 'EURUSD', 'buy', 0.5, 1.1, 1.12, 10, 0, '777', 'EA_Breakout']

  // 首次全量快照：开仓尚未平仓（余额 1000 - 2 = 998）
  const initialFull = mt5Frame(998, [deposit, openDeal], [openPos], 'full')
  const parsedInitial = importTerminalSnapshot(initialFull)
  const rawBase = extractRawSnapshot(initialFull, parsedInitial.report.periodStart)
  assert.ok(rawBase)
  const since = nextDeltaSince(rawBase)
  assert.ok(since && since > 0)

  // 10 天后增量快照：返回重叠区间和今天平仓的 deal + 空持仓列表（余额 998 + 80 = 1078）
  const closeDeal = ['3', '11', '10', '2026.12.10 10:00:00', 0, 'EURUSD', 'sell', 'out', 0.5, 1.26, 80, 0, 0, 0, '', '']
  const deltaIncoming = mt5Frame(1078, [deposit, openDeal, closeDeal], [], 'delta', since)
  const merged = mergeDeltaSnapshot(rawBase, deltaIncoming)
  assert.ok(merged)

  const parsedMerged = importTerminalSnapshot(merged.merged)
  assert.equal(verifyDeltaReconciliation(rawBase, parsedMerged.report), true)

  // 与一次性全量拉取的结果严格对比：笔数、净盈亏、开仓时间、策略备注、期初余额全部逐字段一致！
  const directFull = importTerminalSnapshot(mt5Frame(1078, [deposit, openDeal, closeDeal], [], 'full'))
  assert.deepEqual(parsedMerged.trades, directFull.trades)
  assert.equal(parsedMerged.trades[0].openTime, '2026-12-01T09:00:00')
  assert.equal(parsedMerged.trades[0].comment, 'EA_Breakout')
  assert.equal(parsedMerged.trades[0].net, 78)
  assert.equal(parsedMerged.report.periodStart, directFull.report.periodStart)
  assert.equal(parsedMerged.report.openPositions.length, 0)
})

test('增量对账发现余额期初偏移时自动无感回退全量同步', async (t) => {
  const scope = effectScope()
  const fetchBefore = globalThis.fetch
  t.after(() => { scope.stop(); globalThis.fetch = fetchBefore })

  const bridgeId = '33333333-3333-4333-8333-333333333333'
  const term = { id: 't1', label: 'MT5-1', platform: 'mt5' as const, login: '501', server: 'Broker-Delta', status: 'ready', checkedAt: 100 }
  const deposit = ['1', '1', '', '2026.12.01 08:00:00', 0, '', 'balance', 'in', 0, 0, 1000, 0, 0, 0, '', 'Deposit']
  const openDeal = ['2', '10', '10', '2026.12.01 09:00:00', 0, 'EURUSD', 'buy', 'in', 0.5, 1.1, 0, 0, 0, 0, '', 'EA_1']
  const hiddenBonus = ['25', '25', '', '2026.12.03 08:00:00', 0, '', 'balance', 'in', 0, 0, 50, 0, 0, 0, '', 'Retroactive']
  const closeDeal = ['3', '11', '10', '2026.12.10 10:00:00', 0, 'EURUSD', 'sell', 'out', 0.5, 1.2, 80, 0, 0, 0, '', '']

  let step = 1
  const snapshotUrls: string[] = []
  globalThis.fetch = async (input) => {
    const url = new URL(String(input))
    if (url.pathname === '/v1/sources') {
      return Response.json({
        bridgeId, bridgeVersion: '1.7.0', protocol: 'metatrader-analyzer-bridge', version: 1,
        sources: [{ ...term, account: { login: term.login, server: term.server, company: 'Broker', currency: 'USD', balance: 1000, equity: 1000, profit: 0 } }],
      })
    }
    snapshotUrls.push(url.pathname + url.search)
    if (step === 1) {
      // 首次全量同步
      return Response.json({
        bridgeId, bridgeVersion: '1.7.0', sourceId: term.id, platform: 'mt5', captured: 200,
        snapshot: mt5Frame(1000, [deposit, openDeal], [], 'full'),
      })
    }
    if (url.search.startsWith('?since=')) {
      // 模拟增量包漏掉了 7 天前券商补录的 $50 入金，但 account.balance 已含 $50（1130），导致反推 periodStart 偏移！
      return Response.json({
        bridgeId, bridgeVersion: '1.7.0', sourceId: term.id, platform: 'mt5', captured: 300,
        snapshot: mt5Frame(1130, [deposit, openDeal, closeDeal], [], 'delta', Number(url.searchParams.get('since'))),
      })
    }
    // 自动回退的全量请求：返回完整包含补录 $50 入金的全部成交
    return Response.json({
      bridgeId, bridgeVersion: '1.7.0', sourceId: term.id, platform: 'mt5', captured: 305,
      snapshot: mt5Frame(1130, [deposit, openDeal, hiddenBonus, closeDeal], [], 'full'),
    })
  }

  const storage = new Map<string, string>()
  const w = scope.run(() => createTradeWorkspace({
    storage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => { storage.set(k, v) } },
  }))!
  await w.loadBridgeAccounts({ host: '127.0.0.1', port: '8765', pairingCode: 'a'.repeat(43), remember: true })
  await w.refreshTerminal()
  assert.equal(snapshotUrls.length, 1)
  assert.equal(snapshotUrls[0], '/v1/sources/t1/snapshot')

  // 第二次刷新：先尝试 ?since= 增量，检测到 periodStart 偏移后自动静默回退全量！
  step = 2
  await w.refreshTerminal(true)
  assert.equal(snapshotUrls.length, 3)
  assert.match(snapshotUrls[1], /^\/v1\/sources\/t1\/snapshot\?since=\d+$/)
  assert.equal(snapshotUrls[2], '/v1/sources/t1/snapshot')
  assert.equal(w.report.value?.balance, 1130)
  assert.equal(w.report.value?.cashflowNet, 1050)
  assert.equal(w.trades.value[0]?.net, 80)
})

test('MT4 增量合并正常更新已平仓与持仓，且在 historyTotal 缩减时触发全量回退', () => {
  const baseOrder = {
    ticket: '10', type: 0, openTime: '2026.12.01 09:00:00', closeTime: '2026.12.01 10:00:00',
    symbol: 'EURUSD', volume: 0.1, openPrice: 1.1, closePrice: 1.11,
    profit: 10, commission: 0, swap: 0, magic: '', comment: 'EA1',
  }
  const openOrder = { ...baseOrder, ticket: '11', closeTime: '', profit: 0 }
  const fullMt4 = {
    format: 'metatrader-analyzer-snapshot', version: 2, platform: 'mt4', mode: 'full', historyTotal: 1, closedTotal: 1,
    capturedAt: '2026.12.01 12:00:00',
    account: { login: '601', server: 'MT4-Broker', company: 'B', currency: 'USD', balance: 1010, equity: 1010, profit: 0 },
    orders: [baseOrder, openOrder],
  }
  const baseRaw = extractRawSnapshot(fullMt4, 1000)
  assert.ok(baseRaw)

  // 正常增量：11 号持仓已平仓，historyTotal 增长到 2
  const closedEleven = { ...openOrder, closeTime: '2026.12.05 10:00:00', closePrice: 1.12, profit: 20 }
  const deltaOk = {
    ...fullMt4, mode: 'delta', since: nextDeltaSince(baseRaw), historyTotal: 2, closedTotal: 2,
    account: { ...fullMt4.account, balance: 1030, equity: 1030 },
    orders: [baseOrder, closedEleven],
  }
  const merged = mergeDeltaSnapshot(baseRaw, deltaOk)
  assert.ok(merged)
  assert.equal(mergeDeltaSnapshot(baseRaw, { ...deltaOk, historyTotal: 5, closedTotal: 3 }), null)
  assert.ok(mergeDeltaSnapshot(baseRaw, { ...deltaOk, historyTotal: 5, closedTotal: 2 }))
  assert.equal(mergeDeltaSnapshot(baseRaw, { ...deltaOk, orders: [baseOrder, baseOrder] }), null)
  const parsed = importTerminalSnapshot(merged.merged)
  assert.equal(parsed.trades.length, 2)
  assert.equal(parsed.report.openPositions.length, 0)
  assert.equal(verifyDeltaReconciliation(baseRaw, parsed.report), true)

  // 异常场景：用户在 MT4 里把历史范围调小导致 historyTotal 缩减（2 -> 1），返回 null 触发回退全量！
  const deltaShrunk = { ...deltaOk, since: nextDeltaSince(merged.nextRaw), historyTotal: 1, closedTotal: 1, orders: [closedEleven] }
  assert.equal(mergeDeltaSnapshot(merged.nextRaw, deltaShrunk), null)
})

const funding = ['1', '1', '', '2026.12.01 08:00:00', 0, '', 'balance', 'in', 0, 0, 1000, 0, 0, 0, '', 'Deposit']
function pair(id: number, day: string, net = 0) {
  return [
    [String(id), String(id), String(id), '2026.12.' + day + ' 09:00:00', 0, 'EURUSD', 'buy', 'in', 1, 1, 0, 0, 0, 0, '1', 'EA'],
    [String(id + 1), String(id + 1), String(id), '2026.12.' + day + ' 10:00:00', 0, 'EURUSD', 'sell', 'out', 1, 1, net, 0, 0, 0, '1', ''],
  ]
}
const recent = pair(8, '10')
const late = [...pair(4, '02', 20), ...pair(6, '03', -20)]

test('按窗口替换已删除的平账交易，拒绝错位、重复和遗漏的记录', () => {
  const saved = mt5Frame(1000, [funding, ...pair(2, '10'), ...recent], [])
  const base = extractRawSnapshot(saved, 0)!
  const delta = { ...mt5Frame(1000, recent, [], 'delta', nextDeltaSince(base)), dealsTotal: 3 }
  const result = mergeDeltaSnapshot(base, delta)!
  const direct = mt5Frame(1000, [funding, ...recent], [])
  assert.deepEqual(importTerminalSnapshot(result.merged).trades, importTerminalSnapshot(direct).trades)
  assert.equal(mergeDeltaSnapshot(base, { ...delta, since: 1 }), null)
  assert.equal(mergeDeltaSnapshot(base, { ...delta, ordersTotal: 1 }), null)
  assert.equal(mergeDeltaSnapshot(base, { ...delta, dealsTotal: undefined }), null)
  assert.equal(mergeDeltaSnapshot(base, { ...delta, dealsTotal: 3 + late.length }), null)
  assert.equal(mergeDeltaSnapshot(base, { ...delta, tables: mt5Frame(1000, [...recent, recent[0]], []).tables }), null)
  assert.equal(extractRawSnapshot({ ...saved, dealsTotal: 4 }), null)
  assert.equal(extractRawSnapshot({ ...saved, ordersTotal: undefined, dealsTotal: undefined }), null)
  assert.ok(historyNarrowed(base, extractRawSnapshot(mt5Frame(1000, [...late, ...recent], []))!))
  assert.ok(fullSyncDue(100, 86_400_100))
  assert.ok(!fullSyncDue(100, 86_400_099))
})

test('自动刷新校验总数并回退，手动和每日同步全量，缩短历史或身份错误时保留旧数据', async (t) => {
  const scope = effectScope()
  const previousFetch = globalThis.fetch
  t.after(() => { scope.stop(); globalThis.fetch = previousFetch })
  const bridgeId = '33333333-3333-4333-8333-333333333333'
  const storage = new Map<string, string>()
  const w = scope.run(() => createTradeWorkspace({
    storage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => { storage.set(k, v) } },
    confirm: () => true,
  }))!
  const connect = () => w.loadBridgeAccounts({ host: '127.0.0.1', port: '8765', pairingCode: 'a'.repeat(43), remember: true })
  let id = 't1'
  let full = mt5Frame(1000, [funding, ...recent], [])
  const calls: string[] = []
  let pause: (() => Promise<void>) | undefined
  let captured = 200
  let wrongLogin = false
  let oldProtocol = false
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input))
    const account = full.account
    if (url.pathname === '/v1/sources') return Response.json({
      bridgeId, bridgeVersion: '1.7.0', protocol: 'metatrader-analyzer-bridge', version: 1,
      sources: [{ id, label: id, platform: 'mt5', login: account.login, server: account.server, status: 'ready', checkedAt: 100, account }],
    })
    const since = Number(url.searchParams.get('since'))
    const tag = new Headers(init?.headers).get('if-none-match')
    calls.push([id, since ? 'delta' : 'full', tag ?? '-'].join('/'))
    if (pause) await pause()
    const snapshot = since
      ? { ...mt5Frame(1000, recent, [], 'delta', since), dealsTotal: full.dealsTotal }
      : full
    return Response.json({
      bridgeId, bridgeVersion: '1.7.0', sourceId: id, platform: 'mt5', captured,
      snapshot: {
        ...snapshot,
        ...(oldProtocol ? { version: 1 } : {}),
        ...(wrongLogin ? { account: { ...account, login: '999' } } : {}),
      },
    }, { headers: { ETag: since ? '"delta"' : '"full"' } })
  }
  await connect()
  assert.deepEqual(calls, [])
  await w.refreshTerminal(true)
  full = mt5Frame(1000, [funding, ...late, ...recent], [])
  await w.refreshTerminal(true)
  assert.deepEqual(calls, ['t1/full/-', 't1/delta/-', 't1/full/-'])
  assert.equal(w.trades.value.length, 3)
  const lastFull = w.lastFullRefresh.value!.getTime()
  await w.refreshTerminal(true)
  assert.equal(w.lastFullRefresh.value!.getTime(), lastFull)
  assert.equal(calls.at(-1), 't1/delta/-')
  await w.refreshTerminal()
  assert.equal(calls.at(-1), 't1/full/-')
  const clock = t.mock.method(Date, 'now', () => lastFull + 86_500_000)
  await w.refreshTerminal(true)
  clock.mock.restore()
  assert.equal(calls.at(-1), 't1/full/"full"')
  await w.refreshTerminal()
  full = mt5Frame(1000, [funding, ...recent], [])
  await w.refreshTerminal()
  assert.match(w.activeRefreshError.value, /历史范围缩小/)
  assert.equal(w.trades.value.length, 3)
  full = mt5Frame(1000, [funding, ...late, ...recent], [])
  oldProtocol = true
  await w.refreshTerminal()
  assert.match(w.activeRefreshError.value, /请更新/)
  assert.equal(w.trades.value.length, 3)
  oldProtocol = false
  wrongLogin = true
  const beforeMismatch = calls.length
  await w.refreshTerminal(true)
  assert.equal(calls.length, beforeMismatch + 1)
  assert.match(w.activeRefreshError.value, /账户/)
  wrongLogin = false
  captured = 150
  await w.refreshTerminal(true)
  assert.match(w.activeRefreshError.value, /更早/)
  captured = 250
  id = 't2'
  await connect()
  assert.equal(w.lastFullRefresh.value, undefined)
  await w.refreshTerminal(true)
  assert.equal(calls.at(-1), 't2/full/-')
  assert.equal(w.trades.value.length, 3)

  const saved = JSON.parse(storage.get('metatrader-analyzer-accounts')!)
  const account = saved.accounts.find((item: { id: string }) => item.id === w.activeAccountId.value)
  const backup = JSON.stringify({ version: 3, accounts: [account], activeId: account.id })
  assert.equal(await w.restoreBackup({ text: async () => backup }), true)
  assert.equal(w.lastFullRefresh.value, undefined)
  assert.equal(w.activeBridgeSource.value?.snapshotEtag, undefined)
  await w.refreshTerminal(true)
  assert.equal(calls.at(-1), 't2/full/-')

  let release!: () => void
  let started!: () => void
  const waiting = new Promise<void>((resolve) => { started = resolve })
  pause = () => new Promise<void>((resolve) => { release = resolve; started() })
  const pending = w.refreshTerminal(true)
  await waiting
  await w.removeAccount(w.activeAccountId.value)
  release()
  await pending
  assert.equal(w.trades.value.length, 0)
  assert.equal(w.report.value, null)
  assert.equal(w.lastFullRefresh.value, undefined)
  pause = undefined
  await w.refreshTerminal(true)
  assert.equal(calls.at(-1), 't2/full/-')
  assert.equal(w.trades.value.length, 3)
})
