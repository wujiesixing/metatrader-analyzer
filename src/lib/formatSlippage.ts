import { translate } from '../i18n.ts'
import { formatTradeNumber } from './reports/tradeNumbers.ts'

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
