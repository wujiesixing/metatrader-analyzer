import test from 'node:test'
import assert from 'node:assert/strict'
import { confirmedOpeningTime, defaultOpeningOverlapOptions, openingOverlap, type OpeningTrade } from '../../src/lib/analytics/openingOverlap.ts'
import { parseRows } from '../../src/lib/reports/importer.ts'

function entry(strategy: string, day: number, clock: string, direction: OpeningTrade['direction'] = 'buy'): OpeningTrade {
  const date = new Date(Date.UTC(2025, 0, day)).toISOString().slice(0, 10)
  return { strategy, symbol: 'EURUSD', time: `${date}T23:00:00`, openTime: `${date}T${clock}`, openingTimeKnown: true, direction }
}

const options = { ...defaultOpeningOverlapOptions, minimumWindows: 12 } as const
const grouping = (trade: OpeningTrade) => trade.strategy

test('开仓重合度用窗口交集除以并集，方向开关只改变匹配数', () => {
  const trades = Array.from({ length: 12 }, (_, i) => [
    entry('A', i + 1, '10:01:00'),
    entry('A', i + 1, '10:02:00'),
    entry('A', i + 1, '10:11:00', 'sell'),
    entry('B', i + 1, '10:03:00', i % 2 ? 'buy' : 'sell'),
    { ...entry('B', i + 1, '10:21:00', 'sell'), stillOpen: true },
  ]).flat()
  const matchingBoth = { ...entry('A', 2, '10:03:00', 'sell'), stillOpen: true }
  trades.push(matchingBoth)
  for (const includeOppositeDirections of [true, false]) {
    const result = openingOverlap(trades, grouping, { ...options, includeOppositeDirections })
    assert.deepEqual(result.coverage, { known: 61, total: 61 })
    const cell = result.data.find(({ x, y }) => x === 0 && y === 1)
    assert.deepEqual(cell, {
      x: 0, y: 1, value: (includeOppositeDirections ? 12 : 6) / 36,
      left: 24, right: 24, active: 36, matching: includeOppositeDirections ? 12 : 6, sharedDateRange: true,
    })
    // 同一分组自身不计入重合度。
    assert.equal(result.data.find(({ x, y }) => x === 0 && y === 0)?.value, null)
    assert.equal(result.data.find(({ x, y }) => x === 1 && y === 1)?.value, null)
  }
})

test('固定窗口边界按报告时钟，刚过边界属于下一窗口', () => {
  const trade = Array.from({ length: 12 }, (_, i) => [
    entry('A', i + 1, '10:04:59'), entry('B', i + 1, '10:05:00'),
  ]).flat()
  const fiveMinute = openingOverlap(trade, grouping, options).data.find(({ x, y }) => x === 0 && y === 1)
  assert.equal(fiveMinute?.value, 0)
  assert.equal(fiveMinute?.active, 24)
  const hourly = openingOverlap(trade, grouping, { ...options, windowMinutes: 60 })
    .data.find(({ x, y }) => x === 0 && y === 1)
  assert.equal(hourly?.value, 1)
  assert.equal(hourly?.active, 12)
})

test('4 小时窗口按报告时钟分桶，同一窗口去重且午夜分日', () => {
  const trades = [
    entry('A', 1, '00:00:00'), entry('A', 1, '03:59:59'),
    entry('A', 1, '23:59:59'), entry('A', 2, '00:00:00'),
    entry('B', 1, '03:59:00'), entry('B', 1, '04:00:00'), entry('B', 2, '03:59:59'),
  ]
  const { data } = openingOverlap(trades, grouping, { ...options, windowMinutes: 240, minimumWindows: 3 })
  assert.deepEqual(data.find(({ x, y }) => x === 0 && y === 1), {
    x: 0, y: 1, value: 0.5, left: 3, right: 3, active: 4, matching: 2, sharedDateRange: true,
  })
})

test('只在两组开仓日期范围的交集内比较，每组都需达到样本门槛', () => {
  const trades = Array.from({ length: 13 }, (_, i) => [
    entry('A', i + 1, '10:00:00'), entry('B', i + 2, '10:00:00'),
    entry('C', i + 32, '10:00:00'),
  ]).flat()
  trades.push(entry('D', 2, '10:00:00'), entry('D', 13, '10:00:00'))
  const { data } = openingOverlap(trades, grouping, options)
  assert.deepEqual(data.find(({ x, y }) => x === 0 && y === 1), {
    x: 0, y: 1, value: 1, left: 12, right: 12, active: 12, matching: 12, sharedDateRange: true,
  })
  assert.equal(data.find(({ x, y }) => x === 0 && y === 2)?.sharedDateRange, false)
  assert.equal(data.find(({ x, y }) => x === 0 && y === 2)?.value, null)
  assert.deepEqual(data.find(({ x, y }) => x === 0 && y === 3), {
    x: 0, y: 3, value: null, left: 12, right: 2, active: 12, matching: 2, sharedDateRange: true,
  })
})

test('开仓时间校验保留明确的同秒成交与午夜，跳过不明时间', () => {
  const row = entry('A', 1, '00:00:00')
  assert.equal(confirmedOpeningTime({ ...row, time: row.openTime! }), row.openTime)
  assert.equal(confirmedOpeningTime({ ...row, openingTimeKnown: undefined }), undefined)
  assert.equal(confirmedOpeningTime({ ...row, openingTimeKnown: false }), undefined)
  assert.equal(confirmedOpeningTime({ ...row, openTime: '2025-02-29T10:00:00' }), undefined)
  assert.equal(confirmedOpeningTime({ ...row, openTime: '2025-01-01' }), undefined)
  const withoutClock = openingOverlap([{ ...row, openingTimeKnown: false }], grouping, options)
  assert.deepEqual(withoutClock.coverage, { known: 0, total: 1 })
  assert.equal(withoutClock.data[0].value, null)
})

test('导入能区分实际开仓时钟、无明确含义的单时间列和仅日期', () => {
  const positions = parseRows([
    ['Open Time', 'Close Time', 'Position', 'Symbol', 'Type', 'Volume', 'Profit'],
    ['2025.01.01 00:00:00', '2025.01.01 00:00:00', '1', 'EURUSD', 'buy', 0.1, 4],
    ['2025.01.02', '2025.01.02 18:00:00', '2', 'EURUSD', 'buy', 0.1, 7],
    ['Working Orders'],
    ['Time', 'Position', 'Symbol', 'Type', 'Volume', 'Price', 'Market Price', 'Profit'],
    ['2025.01.03 09:05:00', '3', 'EURUSD', 'sell', 0.1, 1.01, 1.02, -2],
  ])
  assert.equal(confirmedOpeningTime(positions.trades[0]), '2025-01-01T00:00:00')
  assert.equal(confirmedOpeningTime(positions.trades[1]), undefined)
  assert.equal(confirmedOpeningTime(positions.report.openPositions[0]), '2025-01-03T09:05:00')
  const oneTimeColumn = parseRows([
    ['Time', 'Position', 'Symbol', 'Type', 'Volume', 'Profit'],
    ['2025.01.01 09:30:00', '1', 'EURUSD', 'buy', 0.1, 10],
  ]).trades[0]
  assert.equal(confirmedOpeningTime(oneTimeColumn), undefined)
  assert.equal(oneTimeColumn.net, 10)
})
