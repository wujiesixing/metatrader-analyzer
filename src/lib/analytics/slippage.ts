import type { Execution, Trade, TradeFilters } from '../../types/trading.ts'
import { cleanSlippage } from '../reports/tradeNumbers.ts'

export type SlippageDimension = 'symbol' | 'account' | 'strategy' | 'month' | 'hour'
export type SlippageSide = TradeFilters['slippageSide']
export type SlippageRow = ReturnType<typeof summarizeSlippage>['rows'][number]

export function measured(leg?: Execution): leg is Execution & { delta: number } {
  return leg?.delta !== undefined && Number.isFinite(leg.delta) &&
    leg.reference !== undefined && Number.isFinite(leg.reference) && leg.reference > 0
}

// Neumaier summation keeps rounding errors from accumulating into a fictitious
// gain or loss when thousands of fills offset one another.
class SlippageSum {
  private sum = 0
  private correction = 0
  private scale = 0

  add(n: number) {
    const next = this.sum + n
    this.correction += Math.abs(this.sum) >= Math.abs(n) ? (this.sum - next) + n : (n - next) + this.sum
    this.sum = next
    this.scale = Math.max(this.scale, Math.abs(n))
  }

  get value() {
    const result = this.sum + this.correction
    return Math.abs(result) <= 8 * Number.EPSILON * this.scale ? 0 : result
  }
}

function totals() {
  return {
    trades: 0, samples: 0, favorable: 0, adverse: 0, flat: 0,
    priced: 0, favorablePriced: 0, adversePriced: 0,
    currency: '' as string | null,
    gains: new SlippageSum(), losses: new SlippageSum(),
  }
}

type Totals = ReturnType<typeof totals>

function addSample(summary: Totals, leg: Execution & { delta: number }) {
  summary.samples++
  if (leg.delta > 0) summary.favorable++
  else if (leg.delta < 0) summary.adverse++
  else summary.flat++
  if (leg.amount === undefined || !Number.isFinite(leg.amount) || !leg.currency) return
  summary.priced++
  if (leg.amount > 0) summary.favorablePriced++
  if (leg.amount < 0) summary.adversePriced++
  if (summary.currency === '') summary.currency = leg.currency
  if (summary.currency !== leg.currency) summary.currency = null
  if (summary.currency) (leg.amount > 0 ? summary.gains : summary.losses).add(leg.amount)
}

function finish<T extends Totals>({ gains, losses, ...stats }: T) {
  // A zero amount requires at least one estimate and a single currency.
  return {
    ...stats,
    favorableAmount: stats.currency ? gains.value : undefined,
    adverseAmount: stats.currency ? losses.value : undefined,
    amount: stats.currency ? add(gains.value, losses.value) : undefined,
  }
}

function add(a: number, b: number) {
  const sum = a + b
  return Math.abs(sum) <= 8 * Number.EPSILON * Math.max(Math.abs(a), Math.abs(b)) ? 0 : sum
}

function group(symbol: string, label: string) {
  return {
    ...totals(), symbol, label, point: undefined as number | undefined,
    openings: 0, closings: 0, openSum: new SlippageSum(), closeSum: new SlippageSum(), worst: undefined as number | undefined,
  }
}

function groupBy(trade: Trade, dimension: SlippageDimension): [string, string] {
  switch (dimension) {
    case 'account': return [trade.sourceAccountId ?? '', trade.sourceAccountName || trade.sourceAccountId || '未知']
    case 'strategy': return [trade.strategy, trade.strategy]
    case 'month': return [trade.time.slice(0, 7), trade.time.slice(0, 7)]
    case 'hour': return [trade.time.slice(11, 13), trade.time.slice(11, 13) + ':00']
    case 'symbol': return ['', '']
  }
}

/** Each closed trade contributes at most one volume-weighted observation per side.
 * Price differences never cross instruments. A group without a common Point stays in price units. */
export function summarizeSlippage(trades: readonly Trade[], dimension: SlippageDimension, scope: SlippageSide = 'both') {
  const groups = new Map<string, ReturnType<typeof group>>()
  const sides = (['openExecution', 'closeExecution'] as const).filter(side =>
    scope === 'both' || side === (scope === 'open' ? 'openExecution' : 'closeExecution'))
  const summary = { ...totals(), possibleSamples: trades.length * sides.length }
  for (const trade of trades) {
    if (!sides.some(side => measured(trade[side]))) continue
    const [id, label] = groupBy(trade, dimension)
    const key = JSON.stringify([id, trade.symbol])
    let row = groups.get(key)
    if (!row) {
      row = group(trade.symbol, label)
      groups.set(key, row)
    }
    row.trades++
    summary.trades++
    for (const side of sides) {
      const leg = trade[side]
      if (!measured(leg)) continue
      if (!row.samples) row.point = leg.point
      else if (row.point !== leg.point) row.point = undefined
      addSample(summary, leg)
      addSample(row, leg)
      if (side === 'openExecution') {
        row.openings++
        row.openSum.add(leg.delta)
      } else {
        row.closings++
        row.closeSum.add(leg.delta)
      }
      if (leg.delta < (row.worst ?? 0)) row.worst = leg.delta
    }
  }
  const rows = Array.from(groups, ([key, { openSum, closeSum, ...row }]) => ({
    ...finish(row), key,
    avg: cleanSlippage(add(openSum.value, closeSum.value) / row.samples),
    avgOpen: row.openings ? cleanSlippage(openSum.value / row.openings) : undefined,
    avgClose: row.closings ? cleanSlippage(closeSum.value / row.closings) : undefined,
  }))
  rows.sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }) ||
    a.symbol.localeCompare(b.symbol, undefined, { numeric: true }))
  return { summary: finish(summary), rows }
}
