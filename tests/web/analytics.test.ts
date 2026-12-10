import test from 'node:test'
import assert from 'node:assert/strict'
import {
  metrics,
  correlation,
  simulate,
  monthlyMatrix,
  monthlyPnlHeatmap,
} from '../../src/lib/analytics/statistics.ts'
const ts = [
  { time: '2025-01-01T12:00:00', net: 100, strategy: 'a' },
  { time: '2025-01-02T12:00:00', net: -200, strategy: 'a' },
  { time: '2025-01-03T12:00:00', net: 50, strategy: 'a' },
]
test('余额回撤、净盈亏与盈利因子', () => {
  const m = metrics(ts, 1000)
  assert.equal(m.net, -50)
  assert.equal(m.dd, 200)
  assert.equal(m.factor, 0.75)
  assert.equal(m.curve[2].balance, 950)
  assert.equal(m.wins, 2)
})
test('空数据和全盈利边界', () => {
  assert.equal(metrics([], 1000).sharpe, undefined)
  assert.equal(metrics([], 1000).winRate, 0)
  assert.equal(metrics([ts[0]], 1000).factor, Infinity)
})
function pairedTrades(a: number[], b: number[]) {
  return a.flatMap((net, index) => {
    const time = new Date(Date.UTC(2025, 0, index + 1)).toISOString().slice(0, 10)
    return [{ time, net, strategy: 'a' }, { time, net: b[index], strategy: 'b' }]
  })
}

test('默认按日用 Spearman，Pearson 比较金额的线性关系', () => {
  const ordered = Array.from({ length: 30 }, (_, i) => i + 1)
  const trades = pairedTrades(ordered, ordered.map((value) => value ** 2))
  const rank = correlation(trades, (t) => t.strategy).data.find(([a, b]) => a === 0 && b === 1)
  assert.ok(rank && rank[2] !== null)
  assert.ok(Math.abs(rank[2] - 1) < 1e-12)
  assert.equal(rank[3], 30)
  const linear = correlation(trades, (t) => t.strategy, { method: 'pearson' }).data.find(([a, b]) => a === 0 && b === 1)
  assert.ok(linear && linear[2] !== null)
  assert.ok(Math.abs(linear[2] - 0.970298913589258) < 1e-12)
})
test('默认五个共同交易日，交易笔数不会放大样本数', () => {
  const trades = pairedTrades([1, 2, 3, 4, 5], [1, 4, 9, 16, 25])
  const pair = correlation(trades, (t) => t.strategy).data.find(([a, b]) => a === 0 && b === 1)
  assert.ok(pair && pair[2] !== null)
  assert.ok(Math.abs(pair[2] - 1) < 1e-12)
  assert.equal(pair[3], 5)

  const fourDays = trades.slice(0, 8)
  const extraTradesOnSameDay = [{ ...trades[0], net: 10 }, { ...trades[1], net: 20 }]
  const result = correlation([...fourDays, ...extraTradesOnSameDay], (t) => t.strategy)
  assert.deepEqual(result.data.find(([a, b]) => a === 0 && b === 1), [0, 1, null, 4])
})
test('两个共同周期不会显示成完美相关', () => {
  const trades = pairedTrades([1, 2], [3, 5])
  for (const method of ['pearson', 'spearman'] as const) {
    const result = correlation(trades, (t) => t.strategy, { method, minimumSamples: 2 })
    assert.deepEqual(result.data.find(([a, b]) => a === 0 && b === 1), [0, 1, null, 2])
  }
})
test('夏普用每天开盘前的余额，两个成交日之间的空闲工作日计 0', () => {
  const m = metrics([
    { time: '2026-01-05T10:00:00', net: 100 },
    { time: '2026-01-07T10:00:00', net: 55 },
  ], 1000)
  // Daily returns are 10%, 0%, 5%. Population deviation is sqrt((0.05^2 + 0.05^2) / 3).
  assert.equal(m.sharpe, 19.44)
})
test('Spearman 在共同周期内重新排名，并列取平均排名', () => {
  const a = [0, 0, 3, 4]
  const b = [0, 2, 2, 4]
  const paired = pairedTrades([...a, ...a, ...a], [...b, ...b, ...b])
  const trades = [...paired.filter((t) => t.strategy === 'a'), ...paired.filter((t) => t.strategy === 'b').reverse()]
  const unmatched = Array.from({ length: 52 }, (_, index) => ({
    time: new Date(Date.UTC(2025, 0, index + 13)).toISOString().slice(0, 10), net: 1, strategy: 'b',
  }))
  for (const inputs of [trades, [...trades, unmatched[0]], [...trades, ...unmatched]]) {
    const { data } = correlation(inputs, (t) => t.strategy, { minimumSamples: 12 })
    const pair = data.find(([i, j]) => i === 0 && j === 1)
    assert.ok(pair && pair[2] !== null)
    assert.ok(Math.abs(pair[2] - 5 / 6) < 1e-12)
    assert.equal(pair[3], 12)
    assert.deepEqual(data.find(([i, j]) => i === 1 && j === 0), [1, 0, pair[2], 12])
  }
})
test('反向持仓默认按实际净盈亏配对，系数正负由盈亏序列决定', () => {
  const ordered = Array.from({ length: 30 }, (_, i) => i + 1)
  for (const sign of [-1, 1]) {
    const trades = pairedTrades(ordered, ordered.map((net) => sign * net)).map((trade) => ({
      ...trade,
      direction: trade.strategy === 'a' ? 'buy' as const : 'sell' as const,
    }))
    for (const method of ['pearson', 'spearman'] as const) {
      const { data } = correlation(trades, (trade) => trade.strategy, { method })
      const cell = data.find(([i, j]) => i === 0 && j === 1)
      assert.ok(cell && cell[2] !== null)
      assert.ok(Math.abs(cell[2] - sign) < 1e-12)
      assert.equal(cell[3], 30)
    }
  }
})
test('盈亏方向一致率按周期比较正负，排除净额为零的周期并计入反向结果', () => {
  const left = [2, -2, 2, -2, 0]
  const right = [5, -5, -5, 5, 5]
  const trades = pairedTrades([...left, ...left, ...left], [...right, ...right, ...right]).map((trade) => ({
    ...trade,
    direction: trade.strategy === 'a' ? 'buy' : 'sell',
  }))
  // Multiple fills contribute to one net amount. The equal and opposite amounts leave day five flat.
  trades.push({ ...trades[8], net: 0.1 }, { ...trades[8], net: -0.1 })
  const direction = correlation(trades, (trade) => trade.strategy, { method: 'direction', minimumSamples: 12 })
  assert.deepEqual(direction.data.find(([i, j]) => i === 0 && j === 1), [0, 1, 0.5, 12])
  assert.deepEqual(direction.data.find(([i, j]) => i === 1 && j === 0), [1, 0, 0.5, 12])
  const threshold = correlation(trades, (trade) => trade.strategy, { method: 'direction', minimumSamples: 13 })
  assert.deepEqual(threshold.data.find(([i, j]) => i === 0 && j === 1), [0, 1, null, 12])
  const amount = correlation(trades, (trade) => trade.strategy, { method: 'pearson', minimumSamples: 12 })
  assert.equal(amount.data.find(([i, j]) => i === 0 && j === 1)?.[3], 15)
})
test('仅一个双方盈亏非零的共同周期可以计算方向一致率，系数仍要求三对样本', () => {
  const results = [
    { time: '2025-01-01T10:00:00', strategy: 'A', net: 2 },
    { time: '2025-01-01T11:00:00', strategy: 'A', net: -1 },
    { time: '2025-01-01T12:00:00', strategy: 'B', net: -2 },
    { time: '2025-01-02T10:00:00', strategy: 'A', net: 0 },
    { time: '2025-01-02T12:00:00', strategy: 'B', net: 5 },
  ]
  const compare = (method: 'direction' | 'pearson' | 'spearman') =>
    correlation(results, (trade) => trade.strategy, { method, minimumSamples: 1 }).data.find(([x, y]) => x === 0 && y === 1)
  assert.deepEqual(compare('direction'), [0, 1, 0, 1])
  results[2].net = 2
  assert.deepEqual(compare('direction'), [0, 1, 1, 1])
  assert.deepEqual(compare('pearson'), [0, 1, null, 2])
  assert.deepEqual(compare('spearman'), [0, 1, null, 2])
})

test('盈亏方向一致率可以描述两组各期恒定盈利的情况', () => {
  const trades = pairedTrades(Array(12).fill(2), Array(12).fill(5))
  const { data } = correlation(trades, (trade) => trade.strategy, {
    method: 'direction', minimumSamples: 12,
  })
  assert.deepEqual(data.find(([i, j]) => i === 0 && j === 1), [0, 1, 1, 12])
})
test('同组自身不计入相关性，对角线系数始终为 null', () => {
  const trades = pairedTrades([1, 2, 3, 4, 5, 6], [6, 5, 4, 3, 2, 1])
  for (const method of ['spearman', 'pearson', 'direction'] as const) {
    const { data } = correlation(trades, (t) => t.strategy, { method, minimumSamples: 3 })
    assert.deepEqual(data.find(([i, j]) => i === 0 && j === 0), [0, 0, null, 6])
    assert.deepEqual(data.find(([i, j]) => i === 1 && j === 1), [1, 1, null, 6])
  }
})
test('支持自定义共同周期数，达到门槛时计算系数', () => {
  for (const minimumSamples of [3, 5, 7, 12, 30, 120]) {
    const ordered = Array.from({ length: minimumSamples }, (_, i) => i)
    const trades = pairedTrades(ordered, ordered.map((value) => -value))
    for (const method of ['pearson', 'spearman'] as const) {
      const options = { method, minimumSamples }
      const { data } = correlation(trades, (t) => t.strategy, options)
      const pair = data.find(([a, b]) => a === 0 && b === 1)
      assert.ok(pair && pair[2] !== null)
      assert.ok(Math.abs(pair[2] + 1) < 1e-12)
      assert.equal(pair[3], minimumSamples)
      const short = correlation(trades.slice(0, -1), (t) => t.strategy, options)
      assert.deepEqual(short.data.find(([a, b]) => a === 0 && b === 1), [0, 1, null, minimumSamples - 1])
    }
  }
})
test('相同的小数盈亏没有方差，拆成多笔仍视为相同', () => {
  const trades = pairedTrades(Array(12).fill(0.1), Array.from({ length: 12 }, (_, i) => i))
  trades[0].net = 0.14
  trades.push({ ...trades[0], net: -0.04 })
  for (const method of ['pearson', 'spearman'] as const) {
    const { data } = correlation(trades, (t) => t.strategy, { method, minimumSamples: 12 })
    assert.deepEqual(data.find(([a, b]) => a === 0 && b === 1), [0, 1, null, 12])
    assert.deepEqual(data.find(([a, b]) => a === 0 && b === 0), [0, 0, null, 12])
  }
})
test('周一与周日匹配到同一自然周，跨年仍正确汇总', () => {
  const date = (offset: number) => new Date(Date.UTC(2025, 11, 22 + offset)).toISOString().slice(0, 10)
  const trades = Array.from({ length: 12 }, (_, i) => [
    { time: date(i * 7), net: 5, strategy: 'a' },
    { time: date(i * 7 + 1), net: i - 5, strategy: 'a' },
    { time: date(i * 7 + 6), net: -i, strategy: 'b' },
  ]).flat()
  const daily = correlation(trades, (t) => t.strategy, { minimumSamples: 12 })
  assert.deepEqual(daily.data.find(([a, b]) => a === 0 && b === 1), [0, 1, null, 0])
  const weekly = correlation(trades, (t) => t.strategy, { period: 'week', minimumSamples: 12 })
  const pair = weekly.data.find(([a, b]) => a === 0 && b === 1)
  assert.ok(pair && pair[2] !== null)
  assert.ok(Math.abs(pair[2] + 1) < 1e-12)
  assert.equal(pair[3], 12)
})
test('按报告日期汇总自然月，包括有平仓交易且净盈亏为零的月份', () => {
  const trades = Array.from({ length: 12 }, (_, i) => {
    const month = '2024-' + String(i + 1).padStart(2, '0')
    return [
      { time: `${month}-01T00:01:00+02:00`, net: 5, strategy: 'a' },
      { time: `${month}-02`, net: i - 5, strategy: 'a' },
      { time: `${month}-28`, net: -2 * i, strategy: 'b' },
    ]
  }).flat()
  const monthly = correlation(trades, (t) => t.strategy, { method: 'pearson', period: 'month', minimumSamples: 12 })
  const pair = monthly.data.find(([a, b]) => a === 0 && b === 1)
  assert.ok(pair && pair[2] !== null)
  assert.ok(Math.abs(pair[2] + 1) < 1e-12)
  assert.equal(pair[3], 12)
})
test('确定性重采样余额与回撤', () => {
  const s = simulate(ts, 1000, 100, () => 0.4)
  assert.ok(s)
  assert.equal(s.median, 400)
  assert.equal(s.dd95, 600)
  assert.equal(s.lossProbability, 100)
  assert.equal(simulate([], 1000), null)
})
test('年×月收益矩阵聚合', () => {
  const matrix = monthlyMatrix([
    { time: '2025-01-15T10:00:00', net: 100 },
    { time: '2025-01-20T10:00:00', net: -30 },
    { time: '2025-03-01T10:00:00', net: 50 },
    { time: '2026-01-01T10:00:00', net: 20 },
  ])
  assert.equal(matrix.years.length, 2)
  assert.equal(matrix.years[0].months[0].value, 70)
  assert.equal(matrix.years[0].months[2].value, 50)
  assert.equal(matrix.years[0].months[1].value, null)
  assert.equal(matrix.years[0].total, 120)
  assert.equal(matrix.years[1].total, 20)
  assert.equal(matrix.grandTotal, 140)
})
test('月度盈亏热力表合并利润、TWR 与交易次数', () => {
  const heat = monthlyPnlHeatmap(
    [
      { time: '2025-01-15T10:00:00', net: 100 },
      { time: '2025-01-20T10:00:00', net: -30 },
      { time: '2025-03-01T10:00:00', net: 50 },
    ],
    {
      years: [
        {
          year: 2025,
          months: Array.from({ length: 12 }, (_, i) => ({
            month: i + 1,
            value: i === 0 ? 0.1 : i === 2 ? 0.05 : null,
          })),
          total: 0.155,
        },
      ],
      grandTotal: 0.155,
    },
  )
  assert.equal(heat.years[0].months[0].profit, 70)
  assert.equal(heat.years[0].months[0].trades, 2)
  assert.equal(heat.years[0].months[0].returnRate, 0.1)
  assert.equal(heat.years[0].months[2].profit, 50)
  assert.equal(heat.grandProfit, 120)
  assert.equal(heat.grandTrades, 3)
})
