import type {
  TradeOutcome,
  TradeMetrics,
  GroupValue,
  SimulationResult,
  CorrelationOptions,
  CorrelationPeriod,
} from '../../types/trading.ts'
import { round2, type TwrMonthlyMatrix, type TwrPeriod } from './twr.ts'
import { roundLedgerAmount } from '../reports/balanceLedger.ts'
import { minimumSharedPeriods } from '../../types/trading.ts'

export const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)

const dayMillis = 86_400_000

function tradeDailyReturns(trades: readonly TradeOutcome[], initial: number) {
  const dailyProfit = new Map<string, number>()
  for (const trade of trades) {
    const day = trade.time.slice(0, 10)
    dailyProfit.set(day, (dailyProfit.get(day) ?? 0) + trade.net)
  }
  const returns = new Map<string, number>()
  let balance = initial
  for (const [day, profit] of dailyProfit) {
    if (balance <= 0) return undefined
    returns.set(day, profit / balance)
    balance = roundLedgerAmount(balance + profit)
  }
  return returns
}

function ledgerDailyReturns(periods: readonly TwrPeriod[]) {
  const returns = new Map<string, number>()
  for (let i = 1; i < periods.length; i++) {
    const { timestamp, cashFlow, periodReturn } = periods[i]
    const capital = periods[i - 1].equity + cashFlow
    // Funding-only days do not start or end the trading sample.
    if (capital <= 0 || (cashFlow !== 0 && periodReturn === 0)) continue
    const day = timestamp.slice(0, 10)
    const prior = returns.get(day) ?? 0
    returns.set(day, prior + periodReturn + prior * periodReturn)
  }
  return returns
}

function annualizedSharpe(dailyReturns: ReadonlyMap<string, number> | undefined) {
  if (!dailyReturns?.size) return undefined
  const returns = [...dailyReturns.values()]
  let idleWeekdays = 0
  let previous: number | undefined
  for (const day of dailyReturns.keys()) {
    const current = Date.parse(day)
    if (!Number.isFinite(current)) return undefined
    if (previous !== undefined) {
      const gap = (current - previous) / dayMillis - 1
      idleWeekdays += Math.floor(gap / 7) * 5
      for (let offset = 1; offset <= gap % 7; offset++) {
        const weekday = new Date(previous + offset * dayMillis).getUTCDay()
        if (weekday > 0 && weekday < 6) idleWeekdays++
      }
    }
    previous = current
  }
  const sampleSize = returns.length + idleWeekdays
  if (sampleSize < 2) return undefined
  const mean = sum(returns) / sampleSize
  const squaredError = returns.reduce((s, value) => s + (value - mean) ** 2, idleWeekdays * mean ** 2)
  const deviation = Math.sqrt(squaredError / sampleSize)
  return deviation > 1e-12 ? round2(Math.sqrt(252) * mean / deviation) : undefined
}
export function metrics(
  trades: readonly TradeOutcome[],
  initial = 50000,
  balancePeriods?: readonly TwrPeriod[],
): TradeMetrics {
  // 按平仓时间累计余额；峰值回撤不包含未平仓浮亏或资金调整。
  const ordered = [...trades].sort((a, b) => a.time.localeCompare(b.time))
  let wins = 0,
    losses = 0,
    breakEven = 0,
    profit = 0,
    negativeNet = 0
  let balance = initial,
    peak = initial,
    dd = 0
  const curve = ordered.map((t) => {
    const net = t.net
    if (net > 0) {
      wins++
      profit += net
    } else if (net < 0) {
      losses++
      negativeNet += net
    } else if (net === 0) {
      breakEven++
    }
    balance += net
    peak = Math.max(peak, balance)
    const drawdown = peak - balance
    dd = Math.max(dd, drawdown)
    return {
      time: t.time,
      balance: roundLedgerAmount(balance),
      drawdown: roundLedgerAmount(drawdown),
      cashFlow: 0,
    }
  })
  const loss = -negativeNet
  const net = roundLedgerAmount(profit - loss)
  return {
    count: ordered.length,
    net,
    winRate: round2(
      ordered.length ? (wins / ordered.length) * 100 : 0,
    ),
    wins,
    losses,
    breakEven,
    factor: loss ? round2(profit / loss) : profit ? Infinity : 0,
    dd: roundLedgerAmount(dd),
    sharpe: annualizedSharpe(balancePeriods ? ledgerDailyReturns(balancePeriods) : tradeDailyReturns(ordered, initial)),
    avgWin: roundLedgerAmount(wins ? profit / wins : 0),
    avgLoss: roundLedgerAmount(losses ? loss / losses : 0),
    expectancy: roundLedgerAmount(
      ordered.length ? (profit - loss) / ordered.length : 0,
    ),
    curve,
    recovery: dd ? round2((profit - loss) / dd) : undefined,
  }
}
export function group<T extends { net: number }>(
  trades: readonly T[],
  key: (trade: T) => string,
): GroupValue[] {
  const map = new Map<string, number>()
  for (const t of trades) {
    const k = key(t)
    map.set(k, (map.get(k) || 0) + t.net)
  }
  return [...map]
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
    .map(([name, value]) => ({ name, value: roundLedgerAmount(value) }))
}

export interface MonthCell {
  month: number
  value: number | null
}
export interface YearRow {
  year: number
  months: MonthCell[]
  total: number
}
export interface MonthlyMatrix {
  years: YearRow[]
  grandTotal: number
}

/** 按年×月聚合净盈亏，用于 MQL 风格收益表。 */
export function monthlyMatrix(
  trades: readonly TradeOutcome[],
): MonthlyMatrix {
  const map = new Map<string, number>()
  for (const t of trades) {
    const key = t.time.slice(0, 7)
    if (!/^\d{4}-\d{2}$/.test(key)) continue
    map.set(key, (map.get(key) || 0) + t.net)
  }
  const years = [...new Set([...map.keys()].map((k) => Number(k.slice(0, 4))))]
    .filter((y) => Number.isFinite(y))
    .sort((a, b) => a - b)
  const rows: YearRow[] = years.map((year) => {
    const months: MonthCell[] = Array.from({ length: 12 }, (_, i) => {
      const key = `${year}-${String(i + 1).padStart(2, '0')}`
      return {
        month: i + 1,
        value: map.has(key) ? map.get(key)! : null,
      }
    })
    return {
      year,
      months: months.map((m) => ({
        ...m,
        value: m.value === null ? null : roundLedgerAmount(m.value),
      })),
      total: roundLedgerAmount(sum(months.map((m) => m.value || 0))),
    }
  })
  return {
    years: rows,
    grandTotal: roundLedgerAmount(sum([...map.values()])),
  }
}

export interface PnlHeatCell {
  month: number
  /** 当月已平仓净利润；无交易为 null */
  profit: number | null
  /** 当月 TWR（小数）；无数据为 null */
  returnRate: number | null
  trades: number
}

export interface PnlHeatYearRow {
  year: number
  months: PnlHeatCell[]
  profitTotal: number
  returnTotal: number
  tradesTotal: number
}

/** MQL 风格月度盈亏热力表：金额 + TWR% + 交易次数。 */
export interface PnlHeatmap {
  years: PnlHeatYearRow[]
  monthProfitTotals: (number | null)[]
  monthTradeTotals: number[]
  grandProfit: number
  grandReturn: number
  grandTrades: number
}

export function monthlyPnlHeatmap(
  trades: readonly TradeOutcome[],
  twr: TwrMonthlyMatrix,
): PnlHeatmap {
  const profitMap = new Map<string, number>()
  const tradeMap = new Map<string, number>()
  for (const t of trades) {
    const key = t.time.slice(0, 7)
    if (!/^\d{4}-\d{2}$/.test(key)) continue
    profitMap.set(key, (profitMap.get(key) || 0) + t.net)
    tradeMap.set(key, (tradeMap.get(key) || 0) + 1)
  }
  const twrByKey = new Map<string, number>()
  const twrYearTotal = new Map<number, number>()
  for (const y of twr.years) {
    twrYearTotal.set(y.year, y.total)
    for (const m of y.months) {
      if (m.value === null) continue
      twrByKey.set(
        `${y.year}-${String(m.month).padStart(2, '0')}`,
        m.value,
      )
    }
  }
  const years = [
    ...new Set([
      ...[...profitMap.keys()].map((k) => Number(k.slice(0, 4))),
      ...twr.years.map((y) => y.year),
    ]),
  ]
    .filter((y) => Number.isFinite(y))
    .sort((a, b) => a - b)

  const rows: PnlHeatYearRow[] = years.map((year) => {
    const months: PnlHeatCell[] = Array.from({ length: 12 }, (_, i) => {
      const key = `${year}-${String(i + 1).padStart(2, '0')}`
      const hasProfit = profitMap.has(key)
      const hasTwr = twrByKey.has(key)
      return {
        month: i + 1,
        profit: hasProfit ? roundLedgerAmount(profitMap.get(key)!) : null,
        returnRate: hasTwr ? twrByKey.get(key)! : null,
        trades: tradeMap.get(key) || 0,
      }
    })
    return {
      year,
      months,
      profitTotal: roundLedgerAmount(sum(months.map((m) =>
        profitMap.get(`${year}-${String(m.month).padStart(2, '0')}`) ?? 0,
      ))),
      returnTotal: twrYearTotal.get(year) ?? 0,
      tradesTotal: sum(months.map((m) => m.trades)),
    }
  })

  const monthProfitTotals = Array.from({ length: 12 }, (_, i) => {
    const vals = rows
      .map((r) => r.months[i].profit)
      .filter((v): v is number => v !== null)
    return vals.length ? roundLedgerAmount(sum(vals)) : null
  })
  const monthTradeTotals = Array.from({ length: 12 }, (_, i) =>
    sum(rows.map((r) => r.months[i].trades)),
  )

  return {
    years: rows,
    monthProfitTotals,
    monthTradeTotals,
    grandProfit: roundLedgerAmount(sum([...profitMap.values()])),
    grandReturn: twr.grandTotal,
    grandTrades: sum(rows.map((r) => r.tradesTotal)),
  }
}
export const defaultCorrelationOptions: Readonly<CorrelationOptions> = {
  method: 'spearman',
  period: 'day',
  minimumSamples: 5,
}
export const exploratorySampleThreshold = 30

function correlationPeriodKey(day: string, period: CorrelationPeriod) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null
  const date = new Date(`${day}T00:00:00Z`)
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day) return null
  if (period === 'day') return day
  if (period === 'month') return day.slice(0, 7)

  // Use the broker's calendar date and UTC date arithmetic to find Monday without a timezone shift.
  date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7)
  return date.toISOString().slice(0, 10)
}

function averageRanks(values: readonly number[], order: readonly number[]) {
  const ranks = new Array<number>(order.length)
  let start = 0
  while (start < order.length) {
    let end = start + 1
    while (end < order.length && values[order[end]] === values[order[start]]) end++
    const rank = (start + 1 + end) / 2
    for (let i = start; i < end; i++) ranks[order[i]] = rank
    start = end
  }
  return ranks
}

function pearson(a: readonly number[], b: readonly number[]) {
  // Center relative to the first value so equal decimal amounts have exactly zero variance.
  const firstA = a[0]
  const firstB = b[0]
  const ma = a.reduce((total, value) => total + (value - firstA), 0) / a.length
  const mb = b.reduce((total, value) => total + (value - firstB), 0) / b.length
  let covariance = 0
  let varianceA = 0
  let varianceB = 0
  for (let index = 0; index < a.length; index++) {
    const da = a[index] - firstA - ma
    const db = b[index] - firstB - mb
    covariance += da * db
    varianceA += da * da
    varianceB += db * db
  }
  if (!(varianceA > 0 && varianceB > 0)) return null
  const coefficient = covariance / Math.sqrt(varianceA) / Math.sqrt(varianceB)
  return Number.isFinite(coefficient) ? Math.max(-1, Math.min(1, coefficient)) : null
}

export interface CorrelationMatrix {
  names: string[]
  data: [number, number, number | null, number][]
}

export function correlation<T extends TradeOutcome>(
  trades: readonly T[],
  key: (trade: T) => string,
  {
    method = defaultCorrelationOptions.method,
    period = defaultCorrelationOptions.period,
    minimumSamples = defaultCorrelationOptions.minimumSamples,
  }: Partial<CorrelationOptions> = {},
): CorrelationMatrix {
  const requiredSamples = Number.isSafeInteger(minimumSamples)
    ? Math.max(minimumSharedPeriods(method), minimumSamples)
    : defaultCorrelationOptions.minimumSamples
  const buckets = new Map<string, Map<number, number>>()
  const periodIds = new Map<string, number>()
  const days = new Map<string, number | null>()
  for (const trade of trades) {
    if (!Number.isFinite(trade.net)) continue
    const day = trade.time.slice(0, 10)
    let sample = days.get(day)
    if (sample === undefined) {
      const key = correlationPeriodKey(day, period)
      if (key === null) {
        sample = null
      } else {
        sample = periodIds.get(key)
        if (sample === undefined) {
          sample = periodIds.size
          periodIds.set(key, sample)
        }
      }
      days.set(day, sample)
    }
    if (sample === null) continue
    const name = key(trade)
    let samples = buckets.get(name)
    if (!samples) {
      samples = new Map()
      buckets.set(name, samples)
    }
    samples.set(sample, (samples.get(sample) ?? 0) + trade.net)
  }
  const names = [...buckets.keys()].sort()
  const series = names.map((name) => {
    const samples = buckets.get(name)!
    for (const [sample, profit] of samples) {
      if (Number.isFinite(profit)) samples.set(sample, roundLedgerAmount(profit))
      else samples.delete(sample)
    }
    return samples
  })

  const ordersByProfit = new Map<Map<number, number>, number[]>()
  const positions = new Int32Array(method === 'spearman' ? periodIds.size : 0)
  function sharedRanks(samples: Map<number, number>, values: number[]) {
    // Sorting a small overlap directly avoids scanning a much longer series.
    if (samples.size > values.length * 4) {
      const order = values.map((_, index) => index).sort((a, b) => values[a] - values[b])
      return averageRanks(values, order)
    }
    // Reuse the value order, then assign ranks solely within the pair's overlap.
    let periods = ordersByProfit.get(samples)
    if (!periods) {
      periods = [...samples.keys()].sort((a, b) => samples.get(a)! - samples.get(b)!)
      ordersByProfit.set(samples, periods)
    }
    const order: number[] = []
    for (const sample of periods) {
      const position = positions[sample]
      if (position) order.push(position - 1)
    }
    return averageRanks(values, order)
  }

  const data: CorrelationMatrix['data'] = []
  for (let i = 0; i < series.length; i++) {
    for (let j = i; j < series.length; j++) {
      if (i === j) {
        let selfCount = 0
        if (method === 'direction') {
          for (const value of series[i].values()) {
            if (value !== 0) selfCount++
          }
        } else {
          selfCount = series[i].size
        }
        data.push([i, i, null, selfCount])
        continue
      }
      const a: number[] = []
      const b: number[] = []
      const shared: number[] | undefined = method === 'spearman' ? [] : undefined
      const [shorter, longer] = series[i].size <= series[j].size
        ? [series[i], series[j]] : [series[j], series[i]]
      let directionSamples = 0
      let sameSign = 0
      for (const [sample, left] of shorter) {
        const right = longer.get(sample)
        if (right === undefined) continue
        if (method === 'direction') {
          if (left === 0 || right === 0) continue
          directionSamples++
          if ((left > 0) === (right > 0)) sameSign++
        } else {
          a.push(left)
          b.push(right)
          shared?.push(sample)
        }
      }
      let coefficient: number | null = null
      const count = method === 'direction' ? directionSamples : a.length
      if (count >= requiredSamples) {
        if (method === 'direction') {
          coefficient = sameSign / count
        } else if (shared) {
          for (let index = 0; index < shared.length; index++) positions[shared[index]] = index + 1
          coefficient = pearson(sharedRanks(shorter, a), sharedRanks(longer, b))
          for (const sample of shared) positions[sample] = 0
        } else {
          coefficient = pearson(a, b)
        }
      }
      data.push([i, j, coefficient, count])
      if (i !== j) data.push([j, i, coefficient, count])
    }
  }
  return {
    names,
    data,
  }
}

export function simulate(
  trades: readonly TradeOutcome[],
  initial: number,
  runs = 300,
  random = Math.random,
): SimulationResult | null {
  if (!trades.length) return null
  const steps = Math.min(trades.length, 1000),
    paths: number[][] = [],
    ends: number[] = [],
    dds: number[] = []
  // 有放回抽样固定金额盈亏；上限 1000 笔控制浏览器计算量，不模拟复利。
  for (let r = 0; r < runs; r++) {
    let balance = initial,
      peak = initial,
      dd = 0
    const path = [balance]
    for (let i = 0; i < steps; i++) {
      balance += trades[Math.floor(random() * trades.length)].net
      peak = Math.max(peak, balance)
      dd = Math.max(dd, peak - balance)
      path.push(balance)
    }
    paths.push(path)
    ends.push(balance)
    dds.push(dd)
  }
  const quantile = (xs: number[], p: number) =>
    [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) * p)]
  // 每条曲线是每一步的横截面分位数，不是一条实际抽样路径。
  return {
    steps,
    lines: [0.05, 0.5, 0.95].map((p) =>
      Array.from({ length: steps + 1 }, (_, i) =>
        quantile(
          paths.map((x) => x[i]),
          p,
        ),
      ),
    ),
    lossProbability: (ends.filter((v) => v < initial).length / runs) * 100,
    median: quantile(ends, 0.5),
    dd95: quantile(dds, 0.95),
  }
}
