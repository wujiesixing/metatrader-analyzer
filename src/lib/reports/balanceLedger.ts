import type { BalancePoint, LedgerRecord } from '../../types/trading.ts'

const fundingTypes = new Set(['balance', 'deposit', 'withdrawal', '结余', '余额', '入金', '出金'])
const creditTypes = new Set(['credit', '信用'])

export function roundLedgerAmount(amount: number) {
  // Preserve fractional amounts reported by the terminal until they are displayed.
  return Number(amount.toFixed(8)) || 0
}

export function isExternalCashFlow(entry: { direction?: string }) {
  return entry.direction === undefined || fundingTypes.has(entry.direction)
}

export function balanceChange(entry: Pick<LedgerRecord, 'direction' | 'net'>) {
  return creditTypes.has(entry.direction) ? 0 : entry.net
}

export function compareDeals(a: LedgerRecord, b: LedgerRecord) {
  const time = a.time.localeCompare(b.time)
  if (time) return time
  if (a.timeMsc !== undefined && b.timeMsc !== undefined && a.timeMsc !== b.timeMsc) {
    return a.timeMsc - b.timeMsc
  }
  // Keep large MT5 tickets as strings so the order survives beyond Number.MAX_SAFE_INTEGER.
  if (/^[1-9]\d*$/.test(a.id) && /^[1-9]\d*$/.test(b.id)) {
    return a.id.length - b.id.length || a.id.localeCompare(b.id)
  }
  return 0
}

export function buildBalanceLedger(deals: readonly LedgerRecord[], closingBalance?: number) {
  if (!deals.length) return undefined
  const ordered = [...deals].sort(compareDeals)
  const firstReported = ordered.findIndex((entry) => entry.balance !== null && Number.isFinite(entry.balance))
  if (firstReported < 0 && closingBalance === undefined) return undefined

  const ledgerChange = ordered.reduce((total, entry) => total + balanceChange(entry), 0)
  const periodStart = firstReported < 0
    ? closingBalance! - ledgerChange
    : ordered[firstReported].balance! - ordered.slice(0, firstReported + 1)
      .reduce((total, entry) => total + balanceChange(entry), 0)
  let balance = periodStart
  let peak = balance
  const balanceCurve: BalancePoint[] = ordered.map((entry) => {
    balance = entry.balance !== null && Number.isFinite(entry.balance)
      ? entry.balance
      : balance + balanceChange(entry)
    peak = Math.max(peak, balance)
    return {
      time: entry.time,
      balance: roundLedgerAmount(balance),
      drawdown: roundLedgerAmount(peak - balance),
      cashFlow: isExternalCashFlow(entry) ? entry.net : 0,
    }
  })
  return {
    periodStart: roundLedgerAmount(periodStart),
    balanceCurve,
    ledgerEndBalance: roundLedgerAmount(balance),
    ledgerChange: roundLedgerAmount(ledgerChange),
    reconciliationDifference: roundLedgerAmount(balance - periodStart - ledgerChange),
    balanceSource: firstReported < 0 ? 'reconstructed' as const : 'reported' as const,
  }
}
