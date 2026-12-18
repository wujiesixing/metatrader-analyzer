import { translate } from '../i18n.ts'
import type { SlippageRow } from '../lib/analytics/slippage.ts'
import { compareNullableNumber, compareText, type SortDirection } from './useTableSort.ts'

export type SlippageSortKey = 'label' | 'symbol' | 'openings' | 'closings' | 'avg' | 'avgOpen' | 'avgClose' |
  'worst' | 'favorable' | 'flat' | 'adverse' | 'priced' | 'amountCoverage' |
  'favorableAmount' | 'adverseAmount' | 'amount'

export function slippageLabel(name: string) {
  return name === '未分配' || name === '未知' ? translate(name) : name
}

function compareRows(a: SlippageRow, b: SlippageRow, key: SlippageSortKey, dir: SortDirection) {
  switch (key) {
    case 'label': return compareText(slippageLabel(a.label), slippageLabel(b.label), dir)
    case 'symbol': return compareText(a.symbol, b.symbol, dir)
    case 'favorable':
    case 'flat':
    case 'adverse':
      return compareNullableNumber(a[key] / a.samples, b[key] / b.samples, dir)
    case 'amountCoverage':
      return compareNullableNumber(a.priced / a.samples, b.priced / b.samples, dir)
    case 'favorableAmount':
    case 'adverseAmount':
    case 'amount':
      if (a[key] === undefined || b[key] === undefined) return compareNullableNumber(a[key], b[key], dir)
      return compareText(a.currency, b.currency, 'asc') || compareNullableNumber(a[key], b[key], dir)
    case 'avg':
    case 'avgOpen':
    case 'avgClose':
    case 'worst': {
      const left = a[key]
      const right = b[key]
      if (left === undefined || right === undefined) return compareNullableNumber(left, right, dir)
      // Compare the displayed values, keeping point and price units separate.
      if (Boolean(a.point) !== Boolean(b.point)) return a.point ? -1 : 1
      return compareNullableNumber(left / (a.point ?? 1), right / (b.point ?? 1), dir)
    }
    default: return compareNullableNumber(a[key], b[key], dir)
  }
}

export function selectSlippageRows(rows: SlippageRow[], search: string, key: SlippageSortKey | null, dir: SortDirection | null) {
  const query = search.trim().toLowerCase()
  const found = !query ? rows : rows.filter(row =>
    row.symbol.toLowerCase().includes(query) || slippageLabel(row.label).toLowerCase().includes(query))
  return key && dir ? [...found].sort((a, b) => compareRows(a, b, key, dir)) : found
}
