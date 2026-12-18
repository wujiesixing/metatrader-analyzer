import type {
  Trade,
  LedgerRecord,
  OpenPosition,
  AccountReport,
  SavedWorkspace,
  ClassificationRule,
} from '../types/trading.ts'
import { cloneRule, ruleFields } from './analytics/classificationRules.ts'
import { executionKinds, isMetaTraderPlatform } from '../types/trading.ts'
export function isCurrency(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Z][A-Z0-9]{2,7}$/.test(value)
}
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}
function validExecution(value: unknown) {
  if (value === undefined) return true
  if (!isRecord(value) || !executionKinds.some((kind) => kind === value.kind)) return false
  if (!['reference', 'point', 'trigger'].every((k) => value[k] === undefined || (finite(value[k]) && value[k] > 0))) return false
  if (value.delta === undefined) return value.amount === undefined && value.currency === undefined && value.point === undefined
  return finite(value.delta) && finite(value.reference) && (
    (value.amount === undefined && value.currency === undefined) || (finite(value.amount) && isCurrency(value.currency))
  )
}
function hasTradeFields(value: unknown): value is Record<string, unknown> {
  return (
    isRecord(value) &&
    ['id', 'time', 'symbol', 'direction', 'strategy', 'magic', 'comment'].every(
      (k) => typeof value[k] === 'string',
    ) &&
    ['net', 'profit', 'commission', 'swap', 'volume'].every((k) =>
      finite(value[k]),
    ) &&
    (value.originalSymbol === undefined || typeof value.originalSymbol === 'string') &&
    (value.originalStrategy === undefined || typeof value.originalStrategy === 'string') &&
    (value.fee === undefined || finite(value.fee)) &&
    validExecution(value.openExecution) && validExecution(value.closeExecution) &&
    (value.openTime === undefined || typeof value.openTime === 'string') &&
    (value.openingTimeKnown === undefined || typeof value.openingTimeKnown === 'boolean') &&
    ['openPrice', 'closePrice', 'marketPrice', 'durationMinutes'].every(
      (k) => value[k] === undefined || value[k] === null || finite(value[k]),
    )
  )
}
export function isTrade(value: unknown): value is Trade {
  return (
    hasTradeFields(value) &&
    (value.direction === 'buy' || value.direction === 'sell')
  )
}
function isLedger(value: unknown): value is LedgerRecord {
  return (
    hasTradeFields(value) &&
    typeof value.orderId === 'string' &&
    (value.positionId === undefined || typeof value.positionId === 'string') &&
    (value.timeMsc === undefined || finite(value.timeMsc)) &&
    typeof value.entry === 'string' &&
    typeof value.openTime === 'string' &&
    (value.balance === null || finite(value.balance))
  )
}
function isOpenPosition(value: unknown): value is OpenPosition {
  return (
    isTrade(value) &&
    typeof value.openTime === 'string' &&
    'openingCost' in value &&
    finite(value.openingCost)
  )
}
function isReport(value: unknown): value is AccountReport {
  return (
    isRecord(value) &&
    Array.isArray(value.cashflows) &&
    (value.platform === undefined || isMetaTraderPlatform(value.platform)) &&
    (value.kind === undefined || (value.kind === 'backtest' && isMetaTraderPlatform(value.platform))) &&
    value.cashflows.every(isLedger) &&
    Array.isArray(value.openPositions) &&
    value.openPositions.every(isOpenPosition) &&
    [
      'cashflowNet',
      'openingCosts',
      'closedNet',
      'closedProfit',
      'closedCommission',
      'closedSwap',
      'strategyMatched',
    ].every((k) => finite(value[k])) &&
    typeof value.hasMagic === 'boolean' &&
    (value.balanceSource === undefined || value.balanceSource === 'reported' || value.balanceSource === 'reconstructed') &&
    [
      'initial',
      'periodStart',
      'ledgerEndBalance',
      'ledgerChange',
      'reconciliationDifference',
      'balance',
      'equity',
      'floating',
      'net',
      'grossProfit',
      'grossLoss',
      'count',
      'factor',
      'sharpe',
      'winningTrades',
      'winRate',
      'initialDeposit',
    ].every((k) => value[k] === undefined || finite(value[k])) &&
    [
      'account',
      'accountId',
      'company',
      'server',
      'currency',
      'date',
      'expert',
    ].every(
      (k) => value[k] === undefined || typeof value[k] === 'string',
    ) &&
    (value.balanceCurve === undefined ||
      (Array.isArray(value.balanceCurve) &&
        value.balanceCurve.every(
          (p) =>
            isRecord(p) &&
            typeof p.time === 'string' &&
            finite(p.balance) &&
            finite(p.drawdown) &&
            finite(p.cashFlow),
        )))
  )
}
export function isRule(value: unknown): value is ClassificationRule {
  if (!isRecord(value) || typeof value.name !== 'string' || !value.name.trim()) return false
  if (value.kind !== undefined && value.kind !== 'strategy' && value.kind !== 'symbol') return false
  if (value.assignmentId !== undefined && (typeof value.assignmentId !== 'string' || !value.assignmentId.trim())) return false
  let count = 0
  for (const field of ruleFields) {
    const items = value[field]
    if (items === undefined) continue
    if (!Array.isArray(items) || !items.every((item) =>
      typeof item === 'string' && (field === 'exactMatches' ? item.trim() : item).length > 0,
    )) return false
    count += items.length
  }
  return count > 0
}
/** JSON/文件来自运行时：先校验，再交给带类型的响应式状态，不能直接断言为可信数据。 */
export function parseSavedWorkspace(value: unknown): SavedWorkspace | null {
  if (
    !isRecord(value) ||
    !Array.isArray(value.trades) ||
    !value.trades.every(isTrade) ||
    !finite(value.initial) ||
    value.initial <= 0 ||
    !isCurrency(value.currency) ||
    !Array.isArray(value.rules) ||
    !value.rules.every(isRule) ||
    typeof value.account !== 'string' ||
    (value.sourceMode !== 'deals' && value.sourceMode !== 'positions') ||
    (value.report !== null && !isReport(value.report))
  )
    return null
  return {
    trades: value.trades,
    initial: value.initial,
    currency: value.currency,
    rules: value.rules.map(cloneRule),
    account: value.account,
    sourceMode: value.sourceMode,
    report: value.report,
  }
}
