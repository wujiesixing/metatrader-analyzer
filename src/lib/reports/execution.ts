import type { Direction, Execution, ExecutionKind, LedgerRecord } from '../../types/trading.ts'
import { cleanSlippage, cleanTradeNumber } from './tradeNumbers.ts'

export interface ExecutionOrder {
  symbol: string
  direction: Direction
  kind: ExecutionKind
  reference?: number
  trigger?: number
  positionId?: string
  volume?: number
  filledVolume: number
  point?: number
  tickSize?: number
  tickProfit?: number
  tickLoss?: number
  currency?: string
  comment: string
  magic: string
}

export function orderType(type: string): { direction: Direction; kind: ExecutionKind } | undefined {
  const match = /^(buy|sell|买入?|卖出?)(?:[ _]?(stop[ _]?limit|stop|limit))?$/.exec(type)
  if (!match) return
  return {
    direction: ['buy', '买', '买入'].includes(match[1]) ? 'buy' : 'sell',
    kind: !match[2] ? 'market' : match[2] === 'stop' || match[2] === 'limit' ? match[2] : 'stopLimit',
  }
}

export function positive(value: number | null | undefined): value is number {
  return value != null && Number.isFinite(value) && value > 0
}

export const directExitEntries = new Set(['out', '出', '出场', '平仓'])

// Subtract on a decimal grid when possible. Direct subtraction of nearby
// quotes such as 4000.35 and 4000 introduces noise even before division by Point.
function priceDifference(left: number, right: number) {
  left = cleanTradeNumber(left)
  right = cleanTradeNumber(right)
  const scale = 10 ** Math.max(0, 14 - Math.floor(Math.log10(Math.max(left, right))))
  if (!Number.isFinite(scale)) return left - right
  const difference = Math.round(left * scale) - Math.round(right * scale)
  return difference === 0 ? left - right : difference / scale
}

export function execution(
  kind: ExecutionKind, reference: number | null | undefined, actual: number | null | undefined,
  direction: string, point?: number | null,
): Execution {
  const result: Execution = { kind }
  if (!positive(reference)) return result
  result.reference = reference
  if (!positive(actual) || (direction !== 'buy' && direction !== 'sell')) return result
  result.delta = direction === 'buy' ? priceDifference(reference, actual) : priceDifference(actual, reference)
  if (positive(point) && Number.isFinite(result.delta / point)) result.point = point
  return result
}

export function fillExecution(
  order: ExecutionOrder | undefined, fill: LedgerRecord, volume: number, closing: boolean,
): Execution | undefined {
  if (!order || order.symbol !== fill.symbol || order.direction !== fill.direction ||
      (order.positionId && fill.positionId && order.positionId !== fill.positionId) ||
      !positive(volume) || (positive(order.volume) && Math.max(volume, order.filledVolume) > order.volume + 1e-8)) return
  if (order.kind === 'sl' || order.kind === 'tp') {
    // The Python SDK exposes the closing order price, not DEAL_SL / DEAL_TP.
    // Never apply it to a reversal, a close-by, or a conflicting position.
    if (!closing || !directExitEntries.has(fill.entry) || !fill.orderId || fill.orderId === '0' ||
        (order.positionId || '') !== (fill.positionId || '') || fill.positionId === '0' ||
        !positive(order.reference) || !positive(order.volume)) return
  }
  const result = execution(order.kind, order.reference, fill.openPrice, fill.direction, order.point)
  if (positive(order.trigger)) result.trigger = order.trigger
  if (result.delta === undefined) return result
  const tickValue = result.delta < 0 ? order.tickLoss : order.tickProfit
  if (positive(order.tickSize) && positive(tickValue) && order.currency) {
    const amount = result.delta / order.tickSize * tickValue * volume
    if (Number.isFinite(amount)) {
      result.amount = cleanSlippage(amount)
      result.currency = order.currency
    }
  }
  return result
}

export interface ExecutionPart {
  value: Execution | undefined
  volume: number
}

/** Only combine fully covered sides. Never silently give missing fills zero weight or zero slip. */
export function combineExecutions(parts: readonly ExecutionPart[]): Execution | undefined {
  if (parts.length <= 1) return parts[0]?.value
  const first = parts[0].value
  if (!first && parts.every(({ value }) => !value)) return
  const result: Execution = {
    kind: first && parts.every(({ value }) => value?.kind === first.kind) ? first.kind : 'mixed',
  }
  if (!first || !parts.every(({ value, volume }) => value && positive(volume))) return result
  const total = parts.reduce((sum, part) => sum + part.volume, 0)
  function average(key: 'reference' | 'delta' | 'trigger') {
    const base = first?.[key]
    if (base === undefined) return
    let offset = 0
    let scale = 0
    for (const { value, volume } of parts) {
      const n = value?.[key]
      if (n === undefined) return
      offset += (n - base) * volume
      scale = Math.max(scale, Math.abs(n))
    }
    const mean = base + offset / total
    if (Number.isFinite(mean)) return key === 'delta' ? cleanSlippage(mean, scale) : cleanTradeNumber(mean)
  }
  result.delta = average('delta')
  // A partial average of known fills must not become a valid reference
  // when the aggregated position is exported and later imported again.
  if (result.delta === undefined) return result
  result.reference = average('reference')
  result.trigger = average('trigger')
  if (first.point && parts.every(({ value }) => value?.point === first.point)) result.point = first.point
  if (first.currency && parts.every(({ value }) => value?.currency === first.currency && value?.amount !== undefined)) {
    const amount = parts.reduce((sum, part) => sum + part.value!.amount!, 0)
    if (Number.isFinite(amount)) {
      result.currency = first.currency
      result.amount = cleanSlippage(amount, parts.reduce((sum, part) => sum + Math.abs(part.value!.amount!), 0))
    }
  }
  return result
}
