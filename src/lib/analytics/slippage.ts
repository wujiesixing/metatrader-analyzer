import type { Execution, Trade, TradeFilters } from '../../types/trading.ts'
import { cleanSlippage } from '../reports/tradeNumbers.ts'

export type QualityDimension = 'symbol' | 'account' | 'strategy' | 'month' | 'hour'

export function measured(leg?: Execution): leg is Execution & { delta: number } {
  return leg?.delta !== undefined && Number.isFinite(leg.delta) &&
    leg.reference !== undefined && Number.isFinite(leg.reference) && leg.reference > 0
}

export function matchesExecution(trade: Trade, filters: TradeFilters) {
  const { orderKind, slippage } = filters
  if (orderKind && orderKind !== (trade.openExecution?.kind ?? 'unknown')) return false
  if (!slippage) return true
  const legs = [trade.openExecution, trade.closeExecution].filter(measured)
  if (slippage === 'unknown') return !legs.length
  if (slippage === 'measured') return legs.length > 0
  return legs.some(({ delta }) => slippage === 'positive' ? delta > 0 : slippage === 'negative' ? delta < 0 : delta === 0)
}

function totals() {
  return {
    trades: 0, samples: 0, favorable: 0, adverse: 0, flat: 0,
    priced: 0, amount: undefined as number | undefined, currency: '' as string | null,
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
  if (summary.currency === '') summary.currency = leg.currency
  if (summary.currency !== leg.currency) {
    summary.currency = null
    summary.amount = undefined
    return
  }
  summary.amount = add(summary.amount ?? 0, leg.amount)
}

function add(a: number, b: number) {
  const sum = a + b
  return Math.abs(sum) <= 8 * Number.EPSILON * Math.max(Math.abs(a), Math.abs(b)) ? 0 : sum
}

function group(symbol: string, label: string) {
  return {
    ...totals(), symbol, label, point: undefined as number | undefined,
    openings: 0, closings: 0, openSum: 0, closeSum: 0, worst: undefined as number | undefined,
  }
}

function groupBy(trade: Trade, dimension: QualityDimension): [string, string] {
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
export function executionQuality(trades: readonly Trade[], dimension: QualityDimension) {
  const summary = totals()
  const groups = new Map<string, ReturnType<typeof group>>()
  for (const trade of trades) {
    if (!measured(trade.openExecution) && !measured(trade.closeExecution)) continue
    const [id, label] = groupBy(trade, dimension)
    const key = JSON.stringify([id, trade.symbol])
    let row = groups.get(key)
    if (!row) {
      row = group(trade.symbol, label)
      groups.set(key, row)
    }
    row.trades++
    summary.trades++
    for (const side of ['openExecution', 'closeExecution'] as const) {
      const leg = trade[side]
      if (!measured(leg)) continue
      if (!row.samples) row.point = leg.point
      else if (row.point !== leg.point) row.point = undefined
      addSample(summary, leg)
      addSample(row, leg)
      if (side === 'openExecution') {
        row.openings++
        row.openSum = add(row.openSum, leg.delta)
      } else {
        row.closings++
        row.closeSum = add(row.closeSum, leg.delta)
      }
      if (leg.delta < (row.worst ?? 0)) row.worst = leg.delta
    }
  }
  const rows = Array.from(groups, ([key, row]) => ({
    ...row, key,
    avgOpen: row.openings ? cleanSlippage(row.openSum / row.openings) : undefined,
    avgClose: row.closings ? cleanSlippage(row.closeSum / row.closings) : undefined,
  }))
  rows.sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }) ||
    a.symbol.localeCompare(b.symbol, undefined, { numeric: true }))
  return { summary, rows }
}
