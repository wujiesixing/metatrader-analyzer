import { translate } from '../i18n.ts'
import type { Execution, ExecutionKind } from '../types/trading.ts'
import { measured } from './analytics/slippage.ts'
import { formatTradeNumber } from './reports/tradeNumbers.ts'

export function orderLabel(kind?: ExecutionKind) {
  switch (kind) {
    case 'stop': return 'Stop'
    case 'limit': return 'Limit'
    case 'stopLimit': return 'Stop Limit'
    case 'market': return translate('市价单')
    case 'sl': return translate('止损')
    case 'tp': return translate('止盈')
    case 'mixed': return translate('多种订单')
    default: return '—'
  }
}

export function pendingPrice(leg?: Execution) {
  return leg && ['stop', 'limit', 'stopLimit'].includes(leg.kind) ? leg.reference : undefined
}

export function slipValue(leg?: Execution) {
  return measured(leg) ? leg.delta / (leg.point ?? 1) : undefined
}

export function slipText(delta?: number, point?: number) {
  if (delta === undefined || !Number.isFinite(delta)) return '—'
  const value = delta / (point ?? 1)
  const digits = point ? 2 : 8
  const rounded = Number(value.toFixed(digits))
  const amount = rounded || Number(value.toPrecision(3))
  return (amount > 0 ? '+' : '') + formatTradeNumber(amount) + ' ' + translate(point ? '点' : '价差')
}

export function tone(value?: number) {
  return value && value > 0 ? 'positive' : value && value < 0 ? 'negative' : ''
}

export function impactText(amount?: number, currency?: string | null) {
  if (!currency || amount === undefined || !Number.isFinite(amount)) return '—'
  const amountText = amount && Math.abs(amount) < 0.01 ? Number(amount.toPrecision(3)) : Number(amount.toFixed(2))
  return (amountText > 0 ? '+' : '') + formatTradeNumber(amountText) + ' ' + currency
}

export function slipDetail(leg?: Execution) {
  if (!leg) return
  const parts = [orderLabel(leg.kind)]
  if (leg.trigger) parts.push(translate('触发价 {price}', { price: formatTradeNumber(leg.trigger) }))
  if (leg.reference) parts.push(translate('参考价 {price}', { price: formatTradeNumber(leg.reference) }))
  if (leg.point) parts.push(translate('每点 {size}', { size: formatTradeNumber(leg.point) }))
  if (leg.amount !== undefined) parts.push(translate('估算影响 {amount}', { amount: impactText(leg.amount, leg.currency) }))
  return parts.join(' · ')
}
