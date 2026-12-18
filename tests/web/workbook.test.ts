import test from 'node:test'
import assert from 'node:assert/strict'
import { effectScope } from 'vue'
import * as XLSX from 'xlsx'
import { createTradeWorkspace } from '../../src/composables/useTradeWorkspace.ts'
import { language, setLanguage, translate } from '../../src/i18n.ts'
import { exportCashflowsExcel, exportDimensionStatsExcel, exportExcel, importFile, parseRows } from '../../src/lib/reports/importer.ts'
test('真实xlsx字节读取，跳过说明页并识别中文交易与费用', async () => {
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.aoa_to_sheet([['账户信息']]),
    '说明',
  )
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.aoa_to_sheet([
      [
        '时间',
        '订单',
        '品种',
        '类型',
        '手数',
        '利润',
        '手续费',
        '库存费',
        '费用',
        'Magic',
        '备注',
      ],
      [
        '2025.01.01 12:00:00',
        123,
        'XAUUSD',
        '买入',
        0.1,
        100,
        -2,
        -1,
        -0.5,
        123,
        '测试EA',
      ],
    ]),
    '交易',
  )
  const bytes = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })
  const result = await importFile(new Blob([bytes]))
  assert.equal(result.sheet, '交易')
  assert.equal(result.trades[0].net, 96.5)
  assert.equal(result.trades[0].magic, '123')
  assert.equal(result.trades[0].direction, 'buy')
})

test('Excel 导出分别保留开仓备注与策略，重新导入可再次匹配备注规则', async (t) => {
  const { trades } = parseRows([
    ['Open Time', 'Close Time', 'Order', 'Symbol', 'Type', 'Profit', 'Comment'],
    ['2025.01.01 10:00:00', '2025.01.02 11:00:00', '3', 'EURUSD', 'buy', 2, 'EA_ALPHA-1'],
  ])
  let exported: Uint8Array | undefined
  XLSX.set_fs({ writeFileSync: (_: string, bytes: Uint8Array) => { exported = bytes } })
  t.after(() => XLSX.set_fs(undefined))
  exportExcel([{ ...trades[0], strategy: 'Breakout' }], 'sample.xlsx')
  assert.ok(exported)
  const workbook = XLSX.read(exported)
  const [header, row] = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[workbook.SheetNames[0]], { header: 1 })
  const strategy = header.findIndex((value) => value === 'Strategy' || value === '策略')
  assert.equal(row[strategy], 'Breakout')
  const result = await importFile(new Blob([new Uint8Array(exported)]))
  assert.equal(result.trades[0].comment, 'EA_ALPHA-1')
  assert.equal(result.report.kind, undefined)
})

test('回测交易导出为醒目的工作表，且重新导入时保留 MT4 或 MT5 回测标识', async (t) => {
  const { trades } = parseRows([
    ['Open Time', 'Close Time', 'Order', 'Symbol', 'Type', 'Profit', 'Commission'],
    ['2025.01.01 10:00:00', '2025.01.02 11:00:00', '5', 'EURUSD', 'buy', 20, -2.5],
  ])
  let exported: Uint8Array | undefined
  const previousLanguage = language.value
  XLSX.set_fs({ writeFileSync: (_: string, bytes: Uint8Array) => { exported = bytes } })
  t.after(() => {
    XLSX.set_fs(undefined)
    setLanguage(previousLanguage)
  })

  for (const { platform, locale, sheet } of [
    { platform: 'mt4', locale: 'zh', sheet: '回测交易' },
    { platform: 'mt5', locale: 'en', sheet: 'Backtest trades' },
  ] as const) {
    setLanguage(locale)
    exported = undefined
    exportExcel(trades, 'sample.xlsx', platform)
    assert.ok(exported)

    const workbook = XLSX.read(exported)
    assert.deepEqual(workbook.SheetNames, [sheet])
    const result = await importFile(new Blob([new Uint8Array(exported)]))
    assert.equal(result.report.kind, 'backtest')
    assert.equal(result.report.platform, platform)
    assert.equal(result.trades[0].net, 17.5)

    workbook.Custprops = {
      ...workbook.Custprops,
      'MetaTraderAnalyzer.ReportPlatform': 'other',
    }
    const bytes = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' })
    const unmarked = await importFile(new Blob([bytes]))
    assert.equal(unmarked.report.kind, undefined)
    assert.equal(unmarked.trades[0].net, 17.5)
  }
})

test('Excel 导出清除浮点尾数并保留数值单元格和高精度报价', (t) => {
  const { trades: [trade] } = parseRows([
    ['Open Time', 'Close Time', 'Order', 'Symbol', 'Type', 'Profit'],
    ['2026.01.02 10:00:00', '2026.01.02 10:01:00', '123456789012345678', 'XAUUSD', 'buy', 20],
  ])
  let exported: Uint8Array | undefined
  XLSX.set_fs({ writeFileSync: (_: string, bytes: Uint8Array) => { exported = bytes } })
  t.after(() => XLSX.set_fs(undefined))

  exportExcel([
    { ...trade, volume: 0.30000000000000004, profit: 20.000000000000004,
      openPrice: 3747.8299999999995, closePrice: 25841.800000000003 },
    { ...trade, openPrice: 1.2345678901234567, closePrice: null },
  ], 'prices.xlsx')
  assert.ok(exported)
  const workbook = XLSX.read(exported)
  const sheet = workbook.Sheets[workbook.SheetNames[0]]
  for (const [cell, expected] of [
    ['F2', 0.3], ['G2', 20], ['M2', 3747.83], ['N2', 25841.8], ['M3', 1.2345678901234567],
  ] as const) {
    assert.equal(sheet[cell].v, expected)
    assert.equal(sheet[cell].t, 'n')
  }
  assert.equal(sheet.C2.v, trade.id)
  assert.equal(sheet.N3.v, '')
})

test('出入金记录导出保留数值单元格、账户列与类型标识', (t) => {
  let exported: Uint8Array | undefined
  XLSX.set_fs({ writeFileSync: (_: string, bytes: Uint8Array) => { exported = bytes } })
  t.after(() => XLSX.set_fs(undefined))

  const baseEntry = {
    symbol: '',
    volume: 0,
    profit: 0,
    commission: 0,
    swap: 0,
    magic: '',
    strategy: '未分配',
    entry: '',
    openTime: '',
    sourceAccountName: 'MT5 #55840605',
  }
  exportCashflowsExcel([
    {
      ...baseEntry,
      id: '101',
      orderId: '201',
      time: '2026-07-07T13:14:20',
      direction: 'balance',
      profit: 1733.0000000000002,
      net: 1733.0000000000002,
      balance: 1733,
      comment: 'Deposit',
    },
    {
      ...baseEntry,
      id: '102',
      orderId: '',
      time: '2026-08-04T04:59:12',
      direction: 'balance',
      profit: -1374.96,
      net: -1374.96,
      balance: 0,
      comment: 'Withdraw',
    },
    {
      ...baseEntry,
      id: '103',
      orderId: '',
      time: '2026-08-05T08:00:00',
      direction: 'credit',
      profit: 50,
      net: 50,
      balance: null,
      comment: 'Bonus',
    },
  ], 'cashflows.xlsx')
  assert.ok(exported)
  const workbook = XLSX.read(exported)
  assert.equal(workbook.SheetNames[0], '出入金记录')
  const sheet = workbook.Sheets[workbook.SheetNames[0]]
  assert.equal(sheet.A1.v, '账户')
  assert.equal(sheet.A2.v, 'MT5 #55840605')
  assert.equal(sheet.B2.v, '2026-07-07 13:14:20')
  assert.equal(sheet.C2.v, '入金')
  assert.equal(sheet.C3.v, '出金')
  assert.equal(sheet.C4.v, '账务调整')
  assert.equal(sheet.D2.v, '201')
  assert.equal(sheet.D3.v, '102')
  assert.equal(sheet.F2.v, 1733)
  assert.equal(sheet.F2.t, 'n')
  assert.equal(sheet.F3.v, -1374.96)
  assert.equal(sheet.F3.t, 'n')
  assert.equal(sheet.G4.v, '')
})

test('绩效页账户、策略、品种三维度表格均支持导出 Excel 并保留笔数占比与无限值', (t) => {
  let exported: Uint8Array | undefined
  XLSX.set_fs({ writeFileSync: (_: string, bytes: Uint8Array) => { exported = bytes } })
  t.after(() => XLSX.set_fs(undefined))

  exportDimensionStatsExcel([
    {
      name: 'Gold_EA',
      count: 25,
      net: 1234.5600000000002,
      winRate: 72,
      factor: Infinity,
      expectancy: 49.38,
      dd: 0,
      recovery: Infinity,
    },
    {
      name: '未分配',
      count: 75,
      net: -100,
      winRate: 40,
      factor: 0.85,
      expectancy: -1.33,
      dd: 200,
      recovery: -0.5,
    },
  ], { dimension: 'strategy', totalTrades: 100, columnLabel: '策略', filename: 'strategy-stats.xlsx' })
  assert.ok(exported)
  const wb = XLSX.read(exported)
  assert.equal(wb.SheetNames[0], '策略绩效明细')
  const sheet = wb.Sheets[wb.SheetNames[0]]
  assert.equal(sheet.A1.v, '策略')
  assert.equal(sheet.B2.v, 25)
  assert.equal(sheet.C2.v, 25)
  assert.equal(sheet.D2.v, 1234.56)
  assert.equal(sheet.D2.t, 'n')
  assert.equal(sheet.F2.v, '∞')
  assert.equal(sheet.I2.v, '∞')
  assert.equal(sheet.A3.v, '未分配')
  assert.equal(sheet.C3.v, 75)
  assert.equal(sheet.F3.v, 0.85)
})

test('绩效规则展开后 Excel 沿用原始名称、表头、排序和筛选后的总笔数', async (t) => {
  const scope = effectScope()
  const w = scope.run(() => createTradeWorkspace({ storage: null, confirm: () => true }))!
  const previousLanguage = language.value
  let exported: Uint8Array | undefined
  XLSX.set_fs({ writeFileSync: (_: string, bytes: Uint8Array) => { exported = bytes } })
  t.after(() => {
    XLSX.set_fs(undefined)
    setLanguage(previousLanguage)
    scope.stop()
  })
  w.trades.value = parseRows([
    ['时间', '品种', '类型', '利润', '备注'],
    ['2026.01.01', 'GOLD', 'buy', 10, 'EA_A'],
    ['2026.01.02', 'XAUUSD.m', 'sell', -20, 'EA_B'],
    ['2026.01.03', 'EURUSD', 'buy', 50, 'Other'],
  ]).trades
  w.rules.value = [
    { name: 'EA', prefixes: ['EA_'] },
    { kind: 'symbol', name: 'XAUUSD', exactMatches: ['GOLD', 'XAUUSD.m'] },
  ]
  w.navigateTo('analysis')
  w.filters.value = { ...w.filters.value, strategies: ['EA'], symbols: ['XAUUSD'] }
  for (const locale of ['zh', 'en'] as const) {
    setLanguage(locale)
    for (const dimension of ['strategy', 'symbol'] as const) {
      w.performanceSplit.value = dimension
      const strategy = dimension === 'strategy'
      const rows = strategy ? w.strategyStats.value : w.symbolStats.value
      const label = strategy ? '原始策略' : '原始品种'
      exported = undefined
      await w.exportDimensionStats([...rows].reverse(), dimension, w.stats.value.count, translate(label))
      assert.ok(exported)
      const wb = XLSX.read(exported)
      const sheet = wb.Sheets[wb.SheetNames[0]]
      assert.equal(sheet.A1.v, locale === 'zh' ? label : strategy ? 'Original strategy' : 'Original symbol')
      assert.deepEqual([sheet.A2.v, sheet.A3.v], strategy ? ['EA_B', 'EA_A'] : ['XAUUSD.m', 'GOLD'])
      assert.deepEqual([sheet.C2.v, sheet.D2.v, sheet.D3.v], [50, -20, 10])
    }
  }
})
