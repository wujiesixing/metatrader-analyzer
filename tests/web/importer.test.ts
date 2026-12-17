import test from 'node:test'
import assert from 'node:assert/strict'
import {
  parseRows,
  dateValue,
  importFile,
  resolveAnalyticsInitial,
} from '../../src/lib/reports/importer.ts'
import { parseSavedWorkspace } from '../../src/lib/workspaceValidation.ts'
test('MT5持仓双时间表头使用平仓时间', () => {
  const r = parseRows([
    ['持仓'],
    [
      '时间',
      '持仓',
      '品种',
      '类型',
      '交易量',
      '时间',
      '手续费',
      '库存费',
      '利润',
    ],
    [
      '2025.01.01 10:00:00',
      123,
      'EURUSD',
      'buy',
      0.1,
      '2025.01.02 12:00:00',
      -2,
      -1,
      100,
    ],
  ])
  assert.equal(r.trades[0].time, '2025-01-02T12:00:00')
  assert.equal(r.trades[0].net, 97)
})
test('同时含持仓与成交，不重复统计', () => {
  const r = parseRows([
    ['Time', 'Position', 'Symbol', 'Type', 'Profit'],
    ['2025.01.01', 1, 'XAUUSD', 'buy', 100],
    ['Time', 'Deal', 'Symbol', 'Type', 'Entry', 'Profit'],
    ['2025.01.01', 2, 'XAUUSD', 'sell', 'out', 100],
  ])
  assert.equal(r.trades.length, 1)
  assert.equal(r.dealMode, false)
})
test('有手数的开平仓成交合并为一笔，余额操作不计入', () => {
  const r = parseRows([
    ['Time', 'Deal', 'Symbol', 'Type', 'Entry', 'Volume', 'Profit'],
    ['2025.01.01', 1, 'XAUUSD', 'buy', 'in', 0.1, 0],
    ['2025.01.02', 2, 'XAUUSD', 'sell', 'out', 0.1, 50],
    ['2025.01.02', 3, '', 'balance', '', '', 1000],
  ])
  assert.equal(r.trades.length, 1)
  assert.equal(r.trades[0].direction, 'buy')
  assert.equal(r.trades[0].net, 50)
  assert.equal(r.dealMode, false)
  assert.equal(r.report.cashflows.length, 1)
})
test('只有退出成交时反推持仓方向，保留平仓价并留空开仓字段', () => {
  const r = parseRows([
    ['Time', 'Deal', 'Symbol', 'Type', 'Entry', 'Volume', 'Price', 'Profit', 'Magic', 'Comment'],
    ['2025.01.02', 2, 'XAUUSD', 'sell', 'out', 0.1, 3000, 50, '22', 'tp'],
    ['2025.01.03', 3, 'XAUUSD', 'buy', 'out by', 0.1, 3100, -30, '22', 'sl'],
  ])
  assert.equal(r.dealMode, true)
  assert.deepEqual(r.trades.map((trade) => [trade.direction, trade.net, trade.closePrice]), [
    ['buy', 50, 3000], ['sell', -30, 3100],
  ])
  for (const trade of r.trades) {
    assert.equal(trade.openTime, '')
    assert.equal(trade.openPrice, null)
    assert.equal(trade.magic, '')
    assert.equal(trade.strategy, '未分配')
  }
})
test('反手成交缺少开仓记录时，只保留已知的平仓结果', () => {
  const r = parseRows([
    ['Time', 'Deal', 'Symbol', 'Type', 'Entry', 'Volume', 'Profit', 'Commission'],
    ['2025.01.02', 2, 'XAUUSD', 'sell', 'in/out', 1.5, 50, -3],
  ])
  assert.equal(r.dealMode, true)
  assert.equal(r.trades[0].direction, 'buy')
  assert.equal(r.trades[0].volume, 0)
  assert.equal(r.trades[0].net, 47)
})
test('从明细导回缺少开仓时间的交易，保留有效的平仓时间', () => {
  const r = parseRows([
    ['Open Time', 'Close Time', 'Order', 'Symbol', 'Type', 'Profit', 'Price', 'Close Price'],
    ['', '2025.01.02', '2', 'XAUUSD', 'buy', 50, '', 3000],
  ])
  assert.equal(r.trades[0].time, '2025-01-02T00:00:00')
  assert.equal(r.trades[0].openTime, '')
  assert.equal(r.trades[0].closePrice, 3000)
})
test('无效数值和日期被识别', () => {
  assert.throws(() =>
    parseRows([
      ['Time', 'Symbol', 'Type', 'Profit'],
      ['2025.01.01', 'XAUUSD', 'buy', 'bad'],
    ]),
  )
  assert.equal(dateValue('bad'), null)
  assert.equal(dateValue(0), null)
  assert.equal(dateValue(60), null)
  assert.equal(dateValue(61), '1900-03-01T00:00:00')
})
test('可选价位及结余的占位符仍可导入并从浏览器存储恢复', () => {
  const result = parseRows([
    ['Time', 'Ticket', 'Symbol', 'Type', 'Profit', 'Price', 'Close Price'],
    ['2025.01.02', 1, 'EURUSD', 'buy', 8, '—', '1.085'],
    ['Time', 'Deal', 'Symbol', 'Type', 'Entry', 'Profit', 'Balance'],
    ['2025.01.01', 2, '', 'balance', '', 1000, '—'],
    ['Time', 'Position', 'Symbol', 'Type', 'Profit', 'Price', 'Market Price'],
    ['2025.01.03', 3, 'EURUSD', 'buy', 2, '1.08', ' '],
  ])
  assert.equal(result.skipped, 0)
  assert.equal(result.trades[0].openPrice, null)
  assert.equal(result.trades[0].closePrice, 1.085)
  assert.equal(result.report.cashflows[0].balance, null)
  assert.equal(result.report.openPositions[0].marketPrice, null)
  assert.ok(parseSavedWorkspace(structuredClone({
    trades: result.trades, report: result.report, initial: 1000, currency: 'USD',
    rules: [], account: '本地账户', sourceMode: 'positions',
  })))
})
test('Excel日期保持报告的本地时间', () => {
  assert.equal(
    dateValue(new Date(2025, 0, 2, 12, 30, 0)),
    '2025-01-02T12:30:00',
  )
})
test('UTF-16 HTML报告可以导入，并保持历史持仓优先口径', async () => {
  const html = `
    <!doctype html>
    <table>
      <tr><td>持仓</td></tr>
      <tr>
        <th>时间</th><th>持仓</th><th>交易品种</th><th>类型</th>
        <th>交易量</th><th>价位</th><th>止损</th><th>止盈</th>
        <th>时间</th><th>价位</th><th>手续费</th><th>库存费</th><th>盈利</th>
      </tr>
      <tr>
        <td>2025.01.01 10:00:00</td><td>1</td><td>EURUSD</td><td>buy</td>
        <td>0.1</td><td>1.1</td><td></td><td></td>
        <td>2025.01.01 11:00:00</td><td>1.2</td><td>-2</td><td>0</td><td>10</td>
      </tr>
      <tr><td>成交</td></tr>
      <tr>
        <th>时间</th><th>成交</th><th>交易品种</th><th>类型</th><th>趋势</th>
        <th>交易量</th><th>价位</th><th>订单</th><th>手续费</th><th>库存费</th>
        <th>盈利</th><th>结余</th><th>注释</th>
      </tr>
      <tr>
        <td>2025.01.01 10:00:00</td><td>2</td><td>EURUSD</td><td>buy</td><td>in</td>
        <td>0.1</td><td>1.1</td><td>1</td><td>-1</td><td>0</td><td>0</td><td>999</td><td>&nbsp;EA  1 </td>
      </tr>
    </table>
  `
  const bytes = new Uint8Array(new ArrayBuffer(2 + html.length * 2))
  bytes[0] = 0xff
  bytes[1] = 0xfe
  for (let i = 0; i < html.length; i++) {
    bytes[2 + i * 2] = html.charCodeAt(i) & 0xff
    bytes[3 + i * 2] = html.charCodeAt(i) >> 8
  }
  const result = await importFile(new Blob([bytes]))
  assert.equal(result.dealMode, false)
  assert.equal(result.trades.length, 1)
  assert.equal(result.trades[0].net, 8)
  assert.equal(result.trades[0].comment, ' EA  1 ')
  assert.equal(result.trades[0].strategy, 'EA  1')
})
test('无账本时用报告余额反推起始资金', () => {
  const r = parseRows([
    ['账户:', '1', '结余:', 1100],
    ['时间', '持仓', '品种', '类型', '利润'],
    ['2025.01.01 10:00:00', 1, 'EURUSD', 'buy', 100],
  ])
  assert.equal(r.report.balance, 1100)
  assert.equal(r.report.closedNet, 100)
  assert.equal(r.report.initial, 1000)
})
test('报告以入金开场时分析起始资金取首笔结余', () => {
  const r = parseRows([
    ['持仓'],
    ['时间', '持仓', '交易品种', '类型', '交易量', '盈利'],
    ['2026.04.27 18:01:38', 1, 'XAUUSD', 'sell', 0.01, 1.25],
    ['成交'],
    [
      '时间',
      '成交',
      '交易品种',
      '类型',
      '趋势',
      '交易量',
      '价位',
      '订单',
      '手续费',
      '费用',
      '库存费',
      '盈利',
      '结余',
    ],
    [
      '2026.04.27 13:07:02',
      1,
      '',
      'balance',
      '',
      '',
      '',
      '',
      0,
      0,
      0,
      1500,
      1500,
    ],
    [
      '2026.04.27 18:01:38',
      2,
      'XAUUSD',
      'sell',
      'in',
      0.01,
      1,
      1,
      -0.06,
      0,
      0,
      0,
      1499.94,
    ],
    [
      '2026.04.27 18:10:20',
      3,
      'XAUUSD',
      'buy',
      'out',
      0.01,
      1,
      1,
      0,
      0,
      0,
      1.25,
      1501.19,
    ],
    ['结余:', '', '', 1501.19],
  ])
  assert.equal(r.report.periodStart, 0)
  assert.equal(r.report.initial, 1500)
  assert.equal(r.report.reconciliationDifference, 0)
})
test('期初余额为零时用账本首笔入金后的结余作为分析起点', () => {
  const capital = resolveAnalyticsInitial({
    initial: 0,
    periodStart: 0,
    balanceCurve: [{ time: '2026-03-05T11:30:15', balance: 5500, drawdown: 0, cashFlow: 5500 }],
    cashflows: [
      {
        id: '1',
        orderId: '',
        time: '2026-03-05T11:30:15',
        openTime: '2026-03-05T11:30:15',
        symbol: '',
        direction: 'balance',
        volume: 0,
        profit: 5500,
        commission: 0,
        swap: 0,
        net: 5500,
        magic: '',
        strategy: '',
        comment: '',
        entry: '',
        balance: 5500,
      },
    ],
    cashflowNet: 5500,
    openPositions: [],
    openingCosts: 0,
    closedNet: 4441.39,
    closedProfit: 0,
    closedCommission: 0,
    closedSwap: 0,
    hasMagic: false,
    strategyMatched: 0,
  })
  assert.equal(capital, 5500)
})
