import test from 'node:test'
import assert from 'node:assert/strict'
import { parseRows } from '../../src/lib/reports/importer.ts'
import { metrics } from '../../src/lib/analytics/statistics.ts'
import { balanceSeriesInRange, computeTimeWeightedReturn, equitySeriesFromBalanceCurve } from '../../src/lib/analytics/twr.ts'
// Synthetic complete MT5 report; no account holder or private transaction data.
const rows = [
  ['交易历史报告'],
  ['账户:', '', '', '123456 (USD, Broker-Live, real, Hedge)'],
  ['日期:', '', '', '2026.10.13 16:38'],
  ['持仓'],
  [
    '时间',
    '持仓',
    '交易品种',
    '类型',
    '交易量',
    '价位',
    '止损',
    '止盈',
    '时间',
    '价位',
    '手续费',
    '库存费',
    '盈利',
  ],
  [
    '2026.10.01 01:00:00',
    101,
    'XAUUSD',
    'buy',
    '0.01',
    4000,
    '',
    '',
    '2026.10.01 02:00:00',
    4010,
    -0.06,
    0,
    10,
  ],
  [
    '2026.10.02 01:00:00',
    102,
    'EURUSD',
    'sell',
    '0.01',
    1.1,
    '',
    '',
    '2026.10.02 02:00:00',
    1.2,
    -0.06,
    0,
    -5,
  ],
  ['订单'],
  [
    '开价时间',
    '订单',
    '交易品种',
    '类型',
    '交易量',
    '价位',
    '止损',
    '止盈',
    '时间',
    '状态',
    '',
    '注释',
  ],
  [
    '2026.10.01 01:00:00',
    101,
    'XAUUSD',
    'buy',
    '0.01 / 0.01',
    4000,
    '',
    '',
    '2026.10.01 01:00:00',
    'filled',
    '',
    'Fallback-A',
  ],
  [
    '2026.10.01 02:00:00',
    999,
    'XAUUSD',
    'buy stop',
    '1 / 0',
    4000,
    '',
    '',
    '2026.10.01 03:00:00',
    'canceled',
    '',
    'Pending',
  ],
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
    '注释',
  ],
  [
    '2026.10.01 01:00:00',
    201,
    'XAUUSD',
    'buy',
    'in',
    0.01,
    4000,
    101,
    -0.06,
    0,
    0,
    0,
    999.94,
    'EA-Gold',
  ],
  [
    '2026.10.01 02:00:00',
    202,
    'XAUUSD',
    'sell',
    'out',
    0.01,
    4010,
    900,
    0,
    0,
    0,
    10,
    1009.94,
    '[tp 4010]',
  ],
  [
    '2026.10.02 01:00:00',
    203,
    'EURUSD',
    'sell',
    'in',
    0.01,
    1.1,
    102,
    -0.06,
    0,
    0,
    0,
    1009.88,
    'EA-FX',
  ],
  [
    '2026.10.02 02:00:00',
    204,
    'EURUSD',
    'buy',
    'out',
    0.01,
    1.2,
    901,
    0,
    0,
    0,
    -5,
    1004.88,
    '[sl 1.2]',
  ],
  [
    '2026.10.03 00:00:00',
    205,
    '',
    'balance',
    '',
    '',
    '',
    '',
    0,
    0,
    0,
    3,
    1007.88,
    'adjustment',
  ],
  [
    '2026.10.03 01:00:00',
    206,
    'BTCUSD',
    'buy',
    'in',
    0.02,
    80000,
    103,
    -0.12,
    0,
    0,
    0,
    1007.76,
    'EA-BTC',
  ],
  ['持仓'],
  [
    '时间',
    '持仓',
    '交易品种',
    '类型',
    '交易量',
    '价位',
    '止损',
    '止盈',
    '市场价位',
    '库存费',
    '',
    '盈利',
    '注释',
  ],
  [
    '2026.10.03 01:00:00',
    103,
    'BTCUSD',
    'buy',
    0.02,
    80000,
    '',
    '',
    80100,
    0,
    '',
    2,
    'EA-BTC',
  ],
  ['工作订单'],
  [
    '开价时间',
    '订单',
    '交易品种',
    '类型',
    '交易量',
    '价位',
    '止损',
    '止盈',
    '市场价位',
    '状态',
    '',
    '注释',
  ],
  [
    '2026.10.03 02:00:00',
    9999,
    'XAUUSD',
    'buy stop',
    '0.01 / 0',
    4100,
    '',
    '',
    4000,
    'placed',
    '',
    'Pending',
  ],
  ['结余:', '', '', 1007.76],
  ['净值:', '', '', 1009.76],
  ['浮动 P/L:', '', '', 2],
  ['结果'],
  ['总净盈利:', '', '', 4.76],
  ['交易总计:', '', '', 2],
]
test('完整中文报告：分离持仓、订单、成交、未平仓和结果', () => {
  const r = parseRows(rows)
  assert.equal(r.trades.length, 2)
  assert.equal(r.dealMode, false)
  assert.equal(r.skipped, 0)
  assert.equal(r.report.openPositions.length, 1)
  assert.equal(r.report.cashflows.length, 1)
  assert.equal(r.report.count, 2)
  assert.equal(r.report.hasMagic, false)
  assert.equal(r.trades[0].magic, '')
})
test('通过持仓号关联开仓成交备注，保留真实持仓方向与价位', () => {
  const r = parseRows(rows)
  assert.equal(r.trades[0].strategy, 'EA-Gold')
  assert.equal(r.trades[1].strategy, 'EA-FX')
  assert.equal(r.trades[0].direction, 'buy')
  assert.equal(r.trades[0].openPrice, 4000)
  assert.equal(r.trades[0].closePrice, 4010)
  assert.equal(r.trades[0].durationMinutes, 60)
  assert.equal(r.report.strategyMatched, 2)
})
test('起始余额与结余核对，未平仓费用与余额调整不重复计入已平仓利润', () => {
  const r = parseRows(rows),
    m = metrics(r.trades, r.report.initial)
  assert.equal(r.report.initial, 1000)
  assert.equal(r.report.balance, 1007.76)
  assert.equal(r.report.equity, 1009.76)
  assert.equal(r.report.cashflowNet, 3)
  assert.equal(r.report.closedNet, 4.88)
  assert.equal(r.report.openingCosts, -0.12)
  assert.equal(r.report.net, 4.76)
  assert.equal(r.report.ledgerChange, 7.76)
  assert.equal(r.report.reconciliationDifference, 0)
  assert.ok(Math.abs(m.net - 4.88) < 1e-9)
  assert.equal(m.count, 2)
  assert.equal(r.report.balanceCurve?.at(-1)?.balance, 1007.76)
  assert.equal(r.report.accountId, '123456')
  assert.equal(r.report.currency, 'USD')
})
test('没有开仓成交时可使用已成交订单备注', () => {
  const reduced = rows.slice(0, 11)
  const r = parseRows(reduced)
  assert.equal(r.trades[0].strategy, 'Fallback-A')
  assert.equal(r.trades[1].strategy, '未分配')
})
test('仅未平仓报告不能当成已平仓交易导入', () => {
  assert.throws(() => parseRows(rows.slice(20, 24)), /未找到已平仓交易/)
})
test('中文趋势列把开平仓成交还原为持仓，并排除资金调整', () => {
  const r = parseRows(rows.slice(11, 20))
  assert.equal(r.dealMode, false)
  assert.equal(r.trades.length, 2)
  assert.equal(r.trades[0].direction, 'buy')
  assert.equal(r.trades[0].strategy, 'EA-Gold')
  assert.equal(r.trades[0].net, 9.94)
  assert.equal(r.trades[0].openPrice, 4000)
  assert.equal(r.trades[0].closePrice, 4010)
  assert.equal(r.trades[1].direction, 'sell')
  assert.equal(r.trades[1].strategy, 'EA-FX')
  assert.equal(r.trades[1].net, -5.06)
  assert.equal(r.report.closedNet, 4.88)
  assert.equal(r.report.openPositions.length, 1)
  assert.equal(r.report.openPositions[0].openingCost, -0.12)
  assert.equal(r.report.cashflows.length, 1)
})
test('策略测试报告按开仓成交还原方向、备注和手续费', () => {
  const r = parseRows([
    ['策略测试报告'],
    ['专家:', '', '', 'Breakout'],
    ['货币:', '', '', 'USD'],
    ['初始入金:', '', '', 100000],
    ['期间:', '', '', 'H1 (2026.01.01 - 2026.01.03)'],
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
      '库存费',
      '盈利',
      '结余',
      '注释',
    ],
    [
      '2026.01.02 10:28:52',
      8,
      'D30EUR',
      'buy',
      'out',
      0.06,
      24635.9,
      13,
      0,
      0,
      -96.73,
      99902.91,
      'sl 24635.2',
    ],
    [
      '2026.01.01 00:00:00',
      1,
      '',
      'balance',
      '',
      '',
      '',
      '',
      0,
      0,
      100000,
      100000,
      '',
    ],
    [
      '2026.01.02 10:01:44',
      7,
      'D30EUR',
      'sell',
      'in',
      0.06,
      24498.4,
      12,
      -0.36,
      0,
      0,
      99999.64,
      'DE40_E_FIXED',
    ],
  ])
  assert.equal(r.dealMode, false)
  assert.equal(r.trades.length, 1)
  assert.equal(r.trades[0].direction, 'sell')
  assert.equal(r.trades[0].strategy, 'DE40_E_FIXED')
  assert.equal(r.trades[0].id, '12')
  assert.equal(r.trades[0].net, -97.09)
  assert.equal(r.trades[0].openTime, '2026-01-02T10:01:44')
  assert.equal(r.trades[0].time, '2026-01-02T10:28:52')
  assert.equal(r.trades[0].openPrice, 24498.4)
  assert.equal(r.trades[0].closePrice, 24635.9)
  assert.equal(r.report.currency, 'USD')
  assert.equal(r.report.expert, 'Breakout')
  assert.equal(r.report.platform, 'mt5')
  assert.equal(r.report.kind, 'backtest')
  assert.equal(r.report.initial, 100000)
  assert.equal(r.report.date, 'H1 (2026.01.01 - 2026.01.03)')
  assert.equal(r.report.closedNet, -97.09)
})
test('同一持仓的多次部分平仓合并，一笔平仓可拆给多笔开仓', () => {
  const header = [
    '时间',
    '交易品种',
    '类型',
    '趋势',
    '交易量',
    '盈利',
    '手续费',
    '注释',
  ]
  const partial = parseRows([
    header,
    ['2026.01.02 10:00:00', 'XAUUSD', 'buy', 'in', 1, 0, -1, 'EA'],
    ['2026.01.02 11:00:00', 'XAUUSD', 'sell', 'out', 0.4, 10, 0, 'sl'],
    ['2026.01.02 12:00:00', 'XAUUSD', 'sell', 'out', 0.6, 20, 0, 'tp'],
  ])
  assert.equal(partial.trades.length, 1)
  assert.equal(partial.trades[0].volume, 1)
  assert.equal(partial.trades[0].direction, 'buy')
  assert.equal(partial.trades[0].strategy, 'EA')
  assert.equal(partial.trades[0].profit, 30)
  assert.equal(partial.trades[0].commission, -1)
  assert.equal(partial.trades[0].net, 29)
  assert.equal(partial.trades[0].time, '2026-01-02T12:00:00')
  const split = parseRows([
    header,
    ['2026.01.02 10:00:00', 'XAUUSD', 'buy', 'in', 0.4, 0, 0, 'A'],
    ['2026.01.02 10:05:00', 'XAUUSD', 'buy', 'in', 0.6, 0, 0, 'B'],
    ['2026.01.02 11:00:00', 'XAUUSD', 'sell', 'out', 1, 100, 0, 'tp'],
  ])
  assert.equal(split.trades.length, 2)
  assert.deepEqual(
    split.trades.map((t) => [t.strategy, t.net]),
    [
      ['A', 40],
      ['B', 60],
    ],
  )
})
test('桥接成交按持仓合并部分成交，并从当前余额反推账本', () => {
  const header = ['Ticket', 'Position ID', 'Time', 'Symbol', 'Type', 'Entry', 'Volume', 'Price', 'Profit', 'Commission', 'Swap', 'Fee']
  const result = parseRows([
    header,
    ['1', '', '2026.01.02 08:00:00', '', 'balance', '', 0, 0, 1000, 0, 0, 0],
    ['2', '42', '2026.01.02 10:00:00', 'XAUUSD', 'buy', 'in', 0.4, 100, 0, -.01, 0, 0],
    ['3', '42', '2026.01.02 10:01:00', 'XAUUSD', 'buy', 'in', 0.6, 110, 0, -.02, 0, 0],
    ['4', '42', '2026.01.02 12:00:00', 'XAUUSD', 'sell', 'out', 0.5, 120, 20, -.01, 0, 0],
    ['5', '42', '2026.02.02 12:00:00', 'XAUUSD', 'sell', 'out', 0.5, 115, 30, 0, -1, -.02],
    ['6', '', '2026.02.02 13:00:00', 'XAUUSD', 'tax', '', 0, 0, -2, 0, 0, 0],
    ['7', '', '2026.02.02 14:00:00', '', 'credit', '', 0, 0, 100, 0, 0, 0],
    ['8', '', '2026.02.02 15:00:00', '', 'balance', '', 0, 0, -200, 0, 0, 0],
  ], { balance: 846.94, equity: 946.94 })
  assert.equal(result.trades.length, 1)
  assert.equal(result.trades[0].net, 48.94)
  assert.equal(result.trades[0].openPrice, 106)
  assert.equal(result.trades[0].closePrice, 117.5)
  assert.equal(result.report.balanceSource, 'reconstructed')
  assert.equal(result.report.periodStart, 0)
  assert.equal(result.report.ledgerEndBalance, 846.94)
  assert.deepEqual(result.report.balanceCurve?.map((p) => p.cashFlow), [1000, 0, 0, 0, 0, 0, 0, -200])
  assert.equal(result.report.balanceCurve?.at(-2)?.balance, 1046.94)
})
test('根据成交重建持仓时，单笔及相同价格成交保留原始报价精度', () => {
  const header = ['Ticket', 'Position ID', 'Time', 'Symbol', 'Type', 'Entry', 'Volume', 'Price', 'Profit']
  for (const price of [3747.83, 174.29, 25841.8, 1.2345678901234567, 0.00000000123, 0]) {
    const { trades } = parseRows([
      header,
      ['1', '42', '2026.01.02 10:00:00', 'TEST', 'buy', 'in', 0.05, price, 0],
      ['2', '42', '2026.01.02 10:01:00', 'TEST', 'buy', 'in', 0.03, price, 0],
      ['3', '42', '2026.01.02 10:02:00', 'TEST', 'sell', 'out', 0.08, price, 0],
    ], { balance: 1000 })
    assert.deepEqual(trades.map(({ openPrice, closePrice, volume }) => [openPrice, closePrice, volume]),
      [[price, price, 0.08]])
  }
})

test('合并平仓均价时，只按已知价格对应的实际成交量加权', () => {
  const rows = [
    ['Ticket', 'Position ID', 'Time', 'Symbol', 'Type', 'Entry', 'Volume', 'Price', 'Profit'],
    ['1', '42', '2026.01.02 10:00:00', 'XAUUSD', 'buy', 'in', 0.6, 100, 0],
    ['2', '42', '2026.01.02 10:01:00', 'XAUUSD', 'buy', 'in', 0.4, 110, 0],
    ['3', '42', '2026.01.02 10:02:00', 'XAUUSD', 'sell', 'out', 0.2, 120, 10],
    ['4', '42', '2026.01.02 10:03:00', 'XAUUSD', 'sell', 'out', 0.4, '', 20],
  ]
  const cases = [
    { exitVolume: 0.4, closed: 1, remaining: [], openPrice: 104, closePrice: 76 / 0.6 },
    { exitVolume: 0.1, closed: 0.7, remaining: [0.3], openPrice: 71 / 0.7, closePrice: 37 / 0.3 },
  ]
  for (const { exitVolume, closed, remaining, openPrice, closePrice } of cases) {
    const result = parseRows([...rows, ['5', '42', '2026.01.02 10:04:00', 'XAUUSD', 'sell', 'out', exitVolume, 130, 30]])
    assert.equal(result.trades.length, 1)
    const [trade] = result.trades
    assert.equal(trade.volume, closed)
    assert.equal(trade.net, 60)
    assert.ok(Math.abs(trade.openPrice! - openPrice) < 1e-12)
    assert.ok(Math.abs(trade.closePrice! - closePrice) < 1e-12)
    assert.deepEqual(result.report.openPositions.map(({ volume }) => volume), remaining)
  }
})

test('混合策略的净额持仓保留完整盈亏，归类为未分配', () => {
  const result = parseRows([
    ['Orders'],
    ['Order', 'Time', 'Symbol', 'Type', 'Volume', 'Price', 'State', 'Magic', 'Comment'],
    ['21', '2026.01.02 10:00:00', 'XAUUSD', 'buy', 1, 100, 'filled', '101', 'Trend'],
    ['Deals'],
    ['Ticket', 'Order', 'Position ID', 'Time', 'Symbol', 'Type', 'Entry', 'Volume', 'Price', 'Profit', 'Magic', 'Comment'],
    ['1', '21', '42', '2026.01.02 10:00:00', 'XAUUSD', 'buy', 'in', 1, 100, 0, '', ''],
    ['2', '22', '42', '2026.01.02 10:01:00', 'XAUUSD', 'buy', 'in', 1, 110, 0, '202', 'Range'],
    ['3', '23', '42', '2026.01.02 12:00:00', 'XAUUSD', 'sell', 'out', 2, 120, 300, '202', 'tp'],
  ], { balance: 1300 })
  assert.equal(result.trades.length, 1)
  assert.equal(result.report.closedNet, 300)
  assert.equal(result.trades[0].volume, 2)
  assert.equal(result.trades[0].strategy, '未分配')
  assert.equal(result.trades[0].comment, '')
  assert.equal(result.trades[0].magic, '')
})

test('分币以下的已平仓盈亏同时进入账本、绩效和时间加权回报', () => {
  const { report, trades } = parseRows([
    ['Ticket', 'Position ID', 'Time', 'Symbol', 'Type', 'Entry', 'Volume', 'Price', 'Profit', 'Balance'],
    ['1', '', '2026.01.02 08:00:00', '', 'balance', '', 0, 0, 0.0025, 0.0025],
    ['2', '42', '2026.01.02 09:00:00', 'BTCUSD', 'buy', 'in', 1, 10, 0, 0.0025],
    ['3', '42', '2026.01.02 10:00:00', 'BTCUSD', 'sell', 'out', 1, 11, 0.0005, 0.003],
  ], { currency: 'BTC' })
  assert.equal(report.initial, 0.0025)
  assert.equal(report.ledgerEndBalance, 0.003)
  assert.deepEqual(report.balanceCurve?.map((p) => p.balance), [0.0025, 0.0025, 0.003])
  const stats = metrics(trades, report.initial)
  assert.equal(stats.net, 0.0005)
  assert.equal(stats.curve.at(-1)?.balance, 0.003)
  const points = equitySeriesFromBalanceCurve(report.balanceCurve ?? [])
  const returnRate = computeTimeWeightedReturn(balanceSeriesInRange(points, report.periodStart ?? 0)).totalReturn
  assert.ok(Math.abs(returnRate - 0.2) < 1e-12)
})

test('导出列结构再次导入保留开平仓时间和价位', () => {
  const r = parseRows([
    [
      '开仓时间',
      '平仓时间',
      '订单',
      '品种',
      '类型',
      '手数',
      '利润',
      '手续费',
      '开仓价',
      '平仓价',
    ],
    [
      '2026.10.01 01:00:00',
      '2026.10.01 02:00:00',
      1,
      'XAUUSD',
      'buy',
      0.01,
      10,
      -0.06,
      4000,
      4010,
    ],
  ])
  assert.equal(r.trades[0].time, '2026-10-01T02:00:00')
  assert.equal(r.trades[0].openTime, '2026-10-01T01:00:00')
  assert.equal(r.trades[0].closePrice, 4010)
})

test('MT5 部分平仓持仓的手数保留已平仓部分', () => {
  const result = parseRows([
    ['Trade History Report'],
    ['Positions'],
    ['Open Time', 'Position', 'Symbol', 'Type', 'Volume', 'Close Time', 'Profit', 'Commission'],
    ['2025.01.02 10:00:00', 10, 'EURUSD', 'buy', '0.25 / 1.00', '2025.01.02 11:00:00', 20, -1],
    ['2025.01.03 10:00:00', 11, 'EURUSD', 'sell', 0.5, '2025.01.03 11:00:00', -10, 0],
  ])
  assert.equal(result.skipped, 0)
  assert.deepEqual(result.trades.map(({ volume, net }) => [volume, net]), [[0.25, 19], [0.5, -10]])
  assert.equal(result.report.closedNet, 9)
})
