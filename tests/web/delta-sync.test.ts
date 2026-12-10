import test from 'node:test'
import assert from 'node:assert/strict'
import { effectScope } from 'vue'
import { createTradeWorkspace } from '../../src/composables/useTradeWorkspace.ts'
import {
  extractRawSnapshot,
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
    version: 1,
    platform: 'mt5',
    mode,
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

  // 10 天后增量快照：只传今天平仓的这一条 deal + 空持仓列表（余额 998 + 80 = 1078）
  const closeDeal = ['3', '11', '10', '2026.12.10 10:00:00', 0, 'EURUSD', 'sell', 'out', 0.5, 1.26, 80, 0, 0, 0, '', '']
  const deltaIncoming = mt5Frame(1078, [closeDeal], [], 'delta', since)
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

test('增量对账发现余额期初偏移时自动无感回退全量同步，保证数据绝对准确', async (t) => {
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
        bridgeId, bridgeVersion: '1.5.0', protocol: 'metatrader-analyzer-bridge', version: 1,
        sources: [{ ...term, account: { login: term.login, server: term.server, company: 'Broker', currency: 'USD', balance: 1000, equity: 1000, profit: 0 } }],
      })
    }
    snapshotUrls.push(url.pathname + url.search)
    if (step === 1) {
      // 首次全量同步
      return Response.json({
        bridgeId, bridgeVersion: '1.5.0', sourceId: term.id, platform: 'mt5', captured: 200,
        snapshot: mt5Frame(1000, [deposit, openDeal], [], 'full'),
      })
    }
    if (url.search.startsWith('?since=')) {
      // 模拟增量包漏掉了 7 天前券商补录的 $50 入金，但 account.balance 已含 $50（1130），导致反推 periodStart 偏移！
      return Response.json({
        bridgeId, bridgeVersion: '1.5.0', sourceId: term.id, platform: 'mt5', captured: 300,
        snapshot: mt5Frame(1130, [closeDeal], [], 'delta', Number(url.searchParams.get('since'))),
      })
    }
    // 自动回退的全量请求：返回完整包含补录 $50 入金的全部成交
    return Response.json({
      bridgeId, bridgeVersion: '1.5.0', sourceId: term.id, platform: 'mt5', captured: 305,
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
  await w.refreshTerminal()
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
    format: 'metatrader-analyzer-snapshot', version: 1, platform: 'mt4', mode: 'full', historyTotal: 1,
    capturedAt: '2026.12.01 12:00:00',
    account: { login: '601', server: 'MT4-Broker', company: 'B', currency: 'USD', balance: 1010, equity: 1010, profit: 0 },
    orders: [baseOrder, openOrder],
  }
  const baseRaw = extractRawSnapshot(fullMt4, 1000)
  assert.ok(baseRaw)

  // 正常增量：11 号持仓已平仓，historyTotal 增长到 2
  const closedEleven = { ...openOrder, closeTime: '2026.12.05 10:00:00', closePrice: 1.12, profit: 20 }
  const deltaOk = {
    ...fullMt4, mode: 'delta', historyTotal: 2,
    account: { ...fullMt4.account, balance: 1030, equity: 1030 },
    orders: [closedEleven],
  }
  const merged = mergeDeltaSnapshot(baseRaw, deltaOk)
  assert.ok(merged)
  const parsed = importTerminalSnapshot(merged.merged)
  assert.equal(parsed.trades.length, 2)
  assert.equal(parsed.report.openPositions.length, 0)
  assert.equal(verifyDeltaReconciliation(baseRaw, parsed.report), true)

  // 异常场景：用户在 MT4 里把历史范围调小导致 historyTotal 缩减（2 -> 1），返回 null 触发回退全量！
  const deltaShrunk = { ...deltaOk, historyTotal: 1, orders: [closedEleven] }
  assert.equal(mergeDeltaSnapshot(merged.nextRaw, deltaShrunk), null)
})
