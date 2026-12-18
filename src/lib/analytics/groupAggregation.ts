import type {
  AccountGroup,
  AccountReport,
  BalancePoint,
  LedgerRecord,
  LiveAccountSnapshot,
  MetaTraderPlatform,
  OpenPosition,
  ClassificationRule,
  Trade,
} from '../../types/trading.ts'
import type { LocalAccount } from '../metatrader/localAccounts.ts'
import { accountDetail, accountLabel, savedAccountName } from '../metatrader/localAccounts.ts'
import { createTradeClassifier } from './classificationRules.ts'
import { compareDeals, isExternalCashFlow, roundLedgerAmount } from '../reports/balanceLedger.ts'
import { equitySeriesFromTrades } from './twr.ts'

export interface GroupMemberSummary {
  id: string
  name: string
  detail: string
  linked: boolean
  detached: boolean
  hasHistory: boolean
  platform?: MetaTraderPlatform
  currency: string
  balance?: number
  equity?: number
  floating?: number
  live: boolean
  liveCaptured?: number
  historyCaptured?: number
  tradeCount: number
  net: number
  hasNewActivity: boolean
}

export interface GroupAggregation {
  group: AccountGroup
  members: LocalAccount[]
  memberSummaries: GroupMemberSummary[]
  trades: Trade[]
  report: AccountReport | null
  initial: number
  currency: string
  currencies: string[]
  mixedCurrency: boolean
  sourceMode: 'positions' | 'deals'
  hasData: boolean
  linkedCount: number
  liveCount: number
  hasAnyNewActivity: boolean
}

export function hasMemberNewActivity(account: LocalAccount, live: LiveAccountSnapshot | undefined): boolean {
  if (!live || !account.bridgeSource) return false
  const report = account.workspace.report
  if (!report) return true
  if (report.balance !== undefined && Math.abs(live.balance - report.balance) > 1e-6) return true
  if (
    account.bridgeSource.historyCount !== undefined &&
    live.watermark?.historyCount !== undefined &&
    live.watermark.historyCount !== account.bridgeSource.historyCount
  ) {
    return true
  }
  return false
}

interface MemberCurve {
  opening: number
  points: BalancePoint[]
}

function memberBalanceCurve(account: LocalAccount): MemberCurve | null {
  const { report, trades, initial } = account.workspace
  if (report?.balanceCurve?.length) {
    const first = report.balanceCurve[0]
    const opening = report.periodStart ?? (first.cashFlow ? roundLedgerAmount(first.balance - first.cashFlow) : initial)
    return { opening, points: report.balanceCurve }
  }
  if (trades.length) {
    const series = equitySeriesFromTrades(trades, initial)
    if (series.length > 1) {
      let peak = initial
      const points: BalancePoint[] = series.slice(1).map((point) => {
        peak = Math.max(peak, point.equity)
        return {
          time: point.timestamp,
          balance: roundLedgerAmount(point.equity),
          drawdown: roundLedgerAmount(peak - point.equity),
          cashFlow: point.cashFlow,
        }
      })
      return { opening: initial, points }
    }
  }
  return null
}

/**
 * Forward-fill multiple member balance curves onto a unified timeline so that:
 * - Deposits/withdrawals across accounts remain accurately tracked as combined cashflows
 * - Accounts that start later contribute 0 (or their opening capital) before their first event
 * - Combined TWR and Sharpe never exhibit artificial spikes when accounts interleave
 */
export function mergeMemberBalanceCurves(members: readonly LocalAccount[]): {
  periodStart: number
  balanceCurve: BalancePoint[]
} | null {
  const curves = members.map(memberBalanceCurve).filter((curve): curve is MemberCurve => curve !== null)
  if (!curves.length) return null

  const eventsByTime = new Map<string, Array<{ memberIndex: number; balance: number; cashFlow: number }>>()
  const currentBalances = curves.map((curve) => curve.opening)
  const periodStart = roundLedgerAmount(currentBalances.reduce((total, value) => total + value, 0))

  curves.forEach((curve, memberIndex) => {
    for (const point of curve.points) {
      let bucket = eventsByTime.get(point.time)
      if (!bucket) {
        bucket = []
        eventsByTime.set(point.time, bucket)
      }
      bucket.push({ memberIndex, balance: point.balance, cashFlow: point.cashFlow })
    }
  })

  const times = [...eventsByTime.keys()].sort((a, b) => a.localeCompare(b))
  let peak = periodStart
  const balanceCurve: BalancePoint[] = []

  for (const time of times) {
    const events = eventsByTime.get(time)!
    let cashFlow = 0
    for (const event of events) {
      currentBalances[event.memberIndex] = event.balance
      cashFlow += event.cashFlow
    }
    const balance = roundLedgerAmount(currentBalances.reduce((total, value) => total + value, 0))
    peak = Math.max(peak, balance)
    balanceCurve.push({
      time,
      balance,
      drawdown: roundLedgerAmount(peak - balance),
      cashFlow: roundLedgerAmount(cashFlow),
    })
  }

  return { periodStart, balanceCurve }
}

function resolveGroupInitial(
  members: readonly LocalAccount[],
  periodStart: number | undefined,
  balanceCurve: readonly BalancePoint[] | undefined,
  cashflows: readonly LedgerRecord[],
): number {
  if (periodStart !== undefined && periodStart > 0) return periodStart
  const firstFunded = balanceCurve?.find((point) => point.balance > 0 && point.cashFlow > 0)?.balance
  if (firstFunded !== undefined && firstFunded > 0) return firstFunded
  const memberInitialSum = roundLedgerAmount(
    members.reduce((sum, member) => {
      const hasHistory = member.workspace.report !== null || member.workspace.trades.length > 0
      return sum + (hasHistory ? member.workspace.initial : 0)
    }, 0),
  )
  if (memberInitialSum > 0) return memberInitialSum
  const deposit = cashflows.find((entry) => entry.net > 0 && isExternalCashFlow(entry))?.net
  if (deposit !== undefined && deposit > 0) return deposit
  return 50000
}

// 先按完整成员名单区分重名账户，保证图例、筛选项和导出使用相同的名称。
function groupSourceNames(members: readonly LocalAccount[]) {
  const names = members.map(savedAccountName)
  const reserved = new Set<string>()
  const duplicates = new Set<string>()
  for (const name of names) {
    if (reserved.has(name)) duplicates.add(name)
    reserved.add(name)
  }
  if (!duplicates.size) return names
  const suffixes = new Map<string, number>()
  return names.map((name, index) => {
    if (!duplicates.has(name)) return name
    const label = accountLabel(members[index])
    let unique = label
    let suffix = suffixes.get(label) ?? 0
    while (reserved.has(unique)) unique = `${label} (${++suffix})`
    suffixes.set(label, suffix)
    reserved.add(unique)
    return unique
  })
}

export function aggregateAccountGroup(
  group: AccountGroup,
  members: readonly LocalAccount[],
  liveAccounts: ReadonlyMap<string, LiveAccountSnapshot>,
  globalRules: readonly ClassificationRule[] = [],
  history?: GroupAggregation,
): GroupAggregation {
  const trades: Trade[] = history?.trades ?? []
  const openPositions: OpenPosition[] = history?.report?.openPositions ?? []
  const cashflows: LedgerRecord[] = history?.report?.cashflows ?? []
  const memberSummaries: GroupMemberSummary[] = []
  const currencySet = new Set<string>()

  let totalBalance = 0
  let hasBalance = false
  let totalEquity = 0
  let hasEquity = false
  let totalFloating = 0
  let hasFloating = false
  let totalInitialDeposit = 0
  let hasInitialDeposit = false
  let latestDate = ''
  let dealMode = false
  let linkedCount = 0
  let liveCount = 0
  let hasAnyNewActivity = false

  const groupRules = group.rules ?? []
  const sourceNames = history ? [] : groupSourceNames(members)
  for (const [index, member] of members.entries()) {
    const name = savedAccountName(member)
    const { workspace, identity, bridgeSource } = member
    const report = workspace.report
    const live = liveAccounts.get(member.id)
    const hasHistory = report !== null || workspace.trades.length > 0
    if (bridgeSource && !bridgeSource.detached) linkedCount++
    if (live) liveCount++
    if (workspace.sourceMode === 'deals') dealMode = true

    const memberCurrency = live?.currency || report?.currency || workspace.currency || 'USD'
    if (hasHistory || live) currencySet.add(memberCurrency)

    let memberNet = history?.memberSummaries[memberSummaries.length]?.net ?? 0
    if (!history) {
      const sourceAccountName = sourceNames[index]
      const classify = createTradeClassifier(groupRules, workspace.rules, globalRules)
      const memberTrades = workspace.trades.map((trade) => ({
        ...classify(trade),
        sourceAccountId: member.id,
        sourceAccountName,
      }))
      for (const trade of memberTrades) trades.push(trade)

      const memberOpen = (report?.openPositions ?? []).map((pos) => ({
        ...classify(pos),
        sourceAccountId: member.id,
        sourceAccountName,
      }))
      for (const position of memberOpen) openPositions.push(position)

      if (report?.cashflows.length) {
        for (const cf of report.cashflows) {
          cashflows.push({
            ...cf,
            sourceAccountId: member.id,
            sourceAccountName,
          })
        }
      }
      memberNet = roundLedgerAmount(memberTrades.reduce((sum, trade) => sum + trade.net, 0))
    }

    const effectiveBalance = live?.balance ?? report?.balance ?? report?.ledgerEndBalance
    const effectiveEquity = live?.equity ?? report?.equity ?? effectiveBalance
    const effectiveFloating = live?.floating ?? report?.floating ?? (
      effectiveBalance !== undefined && effectiveEquity !== undefined
        ? roundLedgerAmount(effectiveEquity - effectiveBalance)
        : undefined
    )

    if (effectiveBalance !== undefined) {
      totalBalance += effectiveBalance
      hasBalance = true
    }
    if (effectiveEquity !== undefined) {
      totalEquity += effectiveEquity
      hasEquity = true
    }
    if (effectiveFloating !== undefined) {
      totalFloating += effectiveFloating
      hasFloating = true
    }
    const deposit = report?.initialDeposit ?? (
      report?.periodStart === 0
        ? report.cashflows.find((c) => isExternalCashFlow(c) && c.net > 0)?.net
        : undefined
    )
    if (deposit !== undefined && deposit > 0) {
      totalInitialDeposit += deposit
      hasInitialDeposit = true
    }
    if (report?.date && (!latestDate || report.date > latestDate)) {
      latestDate = report.date
    }

    const newActivity = hasMemberNewActivity(member, live)
    if (newActivity) hasAnyNewActivity = true

    const platform = report?.platform ?? identity?.platform ?? bridgeSource?.platform
    const detail = accountDetail(member) ?? ''

    memberSummaries.push({
      id: member.id,
      name,
      detail,
      linked: Boolean(bridgeSource),
      detached: Boolean(bridgeSource?.detached),
      hasHistory,
      platform,
      currency: memberCurrency,
      balance: effectiveBalance,
      equity: effectiveEquity,
      floating: effectiveFloating,
      live: Boolean(live),
      liveCaptured: live?.captured,
      historyCaptured: bridgeSource?.captured,
      tradeCount: workspace.trades.length,
      net: memberNet,
      hasNewActivity: newActivity,
    })
  }

  if (!history) {
    trades.sort((a, b) => a.time.localeCompare(b.time))
    cashflows.sort(compareDeals)
  }

  const currencies = [...currencySet]
  const mixedCurrency = currencies.length > 1
  const currency = currencies[0] ?? members[0]?.workspace.currency ?? 'USD'
  const mergedLedger = history ? undefined : mergeMemberBalanceCurves(members)
  const initial = history?.initial ?? resolveGroupInitial(members, mergedLedger?.periodStart, mergedLedger?.balanceCurve, cashflows)
  const hasData = hasBalance || trades.length > 0 || cashflows.length > 0

  const report: AccountReport | null = hasData
    ? {
        account: group.name,
        currency,
        date: latestDate || undefined,
        ...(hasBalance ? { balance: roundLedgerAmount(totalBalance) } : {}),
        ...(hasEquity ? { equity: roundLedgerAmount(totalEquity) } : {}),
        ...(hasFloating ? { floating: roundLedgerAmount(totalFloating) } : {}),
        ...(hasInitialDeposit ? { initialDeposit: roundLedgerAmount(totalInitialDeposit) } : {}),
        initial,
        ...(history?.report?.balanceCurve ? { periodStart: history.report.periodStart, balanceCurve: history.report.balanceCurve,
          ledgerEndBalance: history.report.ledgerEndBalance, balanceSource: history.report.balanceSource } : {}),
        ...(mergedLedger
          ? {
              periodStart: mergedLedger.periodStart,
              balanceCurve: mergedLedger.balanceCurve,
              ledgerEndBalance: mergedLedger.balanceCurve.at(-1)?.balance,
              balanceSource: 'reconstructed' as const,
            }
          : {}),
        cashflows,
        cashflowNet: history?.report?.cashflowNet ?? roundLedgerAmount(cashflows.reduce((sum, entry) => sum + entry.net, 0)),
        openPositions,
        openingCosts: history?.report?.openingCosts ?? roundLedgerAmount(openPositions.reduce((sum, pos) => sum + pos.openingCost, 0)),
        closedNet: history?.report?.closedNet ?? roundLedgerAmount(trades.reduce((sum, trade) => sum + trade.net, 0)),
        closedProfit: history?.report?.closedProfit ?? roundLedgerAmount(trades.reduce((sum, trade) => sum + trade.profit, 0)),
        closedCommission: history?.report?.closedCommission ?? roundLedgerAmount(trades.reduce((sum, trade) => sum + trade.commission, 0)),
        closedSwap: history?.report?.closedSwap ?? roundLedgerAmount(trades.reduce((sum, trade) => sum + trade.swap, 0)),
        hasMagic: history?.report?.hasMagic ?? trades.some((trade) => trade.magic !== ''),
        strategyMatched: history?.report?.strategyMatched ?? trades.filter((trade) => trade.comment).length,
      }
    : null

  return {
    group,
    members: [...members],
    memberSummaries,
    trades,
    report,
    initial,
    currency,
    currencies,
    mixedCurrency,
    sourceMode: dealMode ? 'deals' : 'positions',
    hasData,
    linkedCount,
    liveCount,
    hasAnyNewActivity,
  }
}
