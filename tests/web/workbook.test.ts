import test from 'node:test'
import assert from 'node:assert/strict'
import * as XLSX from 'xlsx'
import { language, setLanguage } from '../../src/i18n.ts'
import { exportExcel, importFile, parseRows } from '../../src/lib/reports/importer.ts'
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
