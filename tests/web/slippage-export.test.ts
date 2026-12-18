import assert from 'node:assert/strict'
import test from 'node:test'
import { effectScope } from 'vue'
import * as XLSX from 'xlsx'
import { selectSlippageRows } from '../../src/composables/slippageTable.ts'
import { createTradeWorkspace } from '../../src/composables/useTradeWorkspace.ts'
import { language, setLanguage } from '../../src/i18n.ts'
import { summarizeSlippage } from '../../src/lib/analytics/slippage.ts'
import { exportSlippageExcel } from '../../src/lib/reports/importer.ts'
import type { Trade } from '../../src/types/trading.ts'

const trade: Trade = {
  id: '1', time: '2026-12-11T17:15:30', sourceAccountName: 'A', sourceAccountId: '1',
  symbol: 'XAUUSD', strategy: 'Breakout', direction: 'buy', volume: 1, magic: '', comment: '',
  profit: 5, commission: 0, swap: 0, net: 5,
  openExecution: { kind: 'stop', reference: 4000, point: 0.01, delta: -0.35, amount: -35, currency: 'USD' },
  closeExecution: { kind: 'tp', reference: 4010, point: 0.01, delta: 0.12, amount: 12, currency: 'USD' },
}

async function readExport(write: () => void | Promise<void>) {
  let file: Uint8Array | undefined
  XLSX.set_fs({ writeFileSync: (_: string, bytes: Uint8Array) => { file = bytes } })
  try {
    await write()
    assert.ok(file)
    const book = XLSX.read(file)
    const title = book.SheetNames[0]
    const sheet = book.Sheets[title]
    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: null })
    return { title, sheet, rows }
  } finally {
    XLSX.set_fs(undefined)
  }
}

test('滑点明细导出全部搜索结果并保持排序，百分比和点数为 Excel 数值', async t => {
  const scope = effectScope()
  t.after(() => scope.stop())
  const workspace = scope.run(() => createTradeWorkspace({ storage: null }))!
  const trades = Array.from({ length: 30 }, (_, i) => ({ ...trade, symbol: (i < 3 ? 'T' : 'S') + i }))
  const rows = selectSlippageRows(summarizeSlippage(trades, 'symbol').rows, ' s ', 'symbol', 'desc')
  const result = await readExport(() => workspace.exportSlippage(rows, 'symbol'))
  assert.equal(result.title, '滑点明细')
  assert.deepEqual(result.rows.slice(1).map(row => row[0]), Array.from({ length: 27 }, (_, i) => 'S' + (29 - i)))
  assert.deepEqual(result.rows[0], [
    '品种', '开仓样本', '平仓样本', '平均滑点', '平均开仓滑点', '平均平仓滑点', '最大不利滑点', '单位',
    '有利占比', '零滑点占比', '不利占比', '可估算样本', '金额覆盖率', '估算有利金额', '估算不利金额', '估算净影响', '币种',
  ])
  assert.deepEqual(result.rows[1], ['S29', 1, 1, -11.5, -35, 12, -35, '点', 0.5, 0, 0.5, 2, 1, 12, -35, -23, 'USD'])
  assert.equal(result.sheet.I2.t, 'n')
  assert.equal(result.sheet.I2.w, '50.00%')
  assert.equal(result.sheet.J2.w, '0.00%')
  assert.equal(result.sheet.M2.w, '100.00%')
})

test('开平仓样本数不同时按有效样本求平均，金额覆盖率不包含无法测量滑点的一侧', async () => {
  const { rows } = summarizeSlippage([
    trade,
    { ...trade, id: '2', openExecution: { ...trade.openExecution!, delta: 0.05, amount: undefined }, closeExecution: undefined },
  ], 'symbol')
  const result = await readExport(() => exportSlippageExcel(rows, 'symbol'))
  assert.deepEqual(result.rows[1], [
    'XAUUSD', 2, 1, -6, -15, 12, -35, '点', 2 / 3, 0, 1 / 3, 2, 2 / 3, 12, -35, -23, 'USD',
  ])
  assert.equal(result.sheet.M2.t, 'n')
  assert.equal(result.sheet.M2.w, '66.67%')
})

test('各维度按开平仓范围导出，单侧只保留所选侧的样本与平均值', async () => {
  for (const [dimension, header, value] of [
    ['strategy', '策略', 'Breakout'], ['account', '账户', 'A'],
    ['month', '平仓月份', '2026-12'], ['hour', '平仓时段', '17:00'],
  ] as const) {
    for (const side of ['open', 'close'] as const) {
      const open = side === 'open'
      const { rows } = summarizeSlippage([trade], dimension, side)
      const result = await readExport(() => exportSlippageExcel(rows, dimension, side))
      assert.deepEqual(result.rows[0], [
        header, '品种', open ? '开仓样本' : '平仓样本', open ? '平均开仓滑点' : '平均平仓滑点',
        '最大不利滑点', '单位', '有利占比', '零滑点占比', '不利占比', '可估算样本', '金额覆盖率',
        '估算有利金额', '估算不利金额', '估算净影响', '币种',
      ])
      assert.deepEqual(result.rows[1], [
        value, trade.symbol, 1, open ? -35 : 12, open ? -35 : null, '点',
        open ? 0 : 1, 0, open ? 1 : 0, 1, 1, open ? 0 : 12, open ? -35 : 0, open ? -35 : 12, 'USD',
      ])
    }
  }
})

test('英文导出区分缺失数据、真实零值、价差和多币种，策略名称按界面显示', async t => {
  const previous = language.value
  t.after(() => setLanguage(previous))
  setLanguage('en')
  const { rows } = summarizeSlippage([
    { ...trade, symbol: 'AAA', strategy: '未分配', closeExecution: undefined,
      openExecution: { kind: 'limit', reference: 1, delta: 0, amount: 0, currency: 'USD' } },
    { ...trade, strategy: '未分配', closeExecution: { ...trade.closeExecution!, currency: 'EUR' } },
    { ...trade, symbol: 'BBB', strategy: '未分配', openExecution: undefined,
      closeExecution: { kind: 'sl', reference: 1, delta: -0.000023 } },
  ], 'strategy')
  const result = await readExport(() => exportSlippageExcel(rows, 'strategy'))
  assert.doesNotMatch([result.title, ...result.rows[0]].join('|'), /[\u4e00-\u9fff]/)
  assert.deepEqual(result.rows[1], ['Unassigned', 'AAA', 1, 0, 0, 0, null, null, 'price', 0, 1, 0, 1, 1, 0, 0, 0, 'USD'])
  assert.deepEqual(result.rows[2], [
    'Unassigned', 'BBB', 0, 1, -0.000023, null, -0.000023, -0.000023, 'price', 0, 0, 1, 0, 0, null, null, null, null,
  ])
  assert.equal(result.sheet.N3.w, '0.00%')
  assert.deepEqual(result.rows[3].slice(-6), [2, 1, null, null, null, 'Mixed currency'])
})
