import { computed, ref, watch } from 'vue'
import type { Ref } from 'vue'
import { language, translate } from '../i18n.ts'
import type { WorkspaceState, KpiItem, ClassificationRule, RuleKind, Trade } from '../types/trading.ts'
import { metrics, monthlyPnlHeatmap } from '../lib/analytics/statistics.ts'
import { createTradeClassifier } from '../lib/analytics/classificationRules.ts'
import {
  collectInstrumentStrategyFacets,
  instrumentStrategyScope,
  pruneInstrumentStrategyFilters,
} from '../lib/analytics/instrumentStrategyFilters.ts'
import { isDayInRange } from '../lib/dateRange.ts'
import {
  balanceSeriesInRange,
  computeTimeWeightedReturn,
  equitySeriesFromBalanceCurve,
  equitySeriesFromTrades,
  monthlyTwrMatrix,
  round2,
  formatNum,
} from '../lib/analytics/twr.ts'

const compactThreshold = 10_000

function compactFormatter(locale: string, options: Intl.NumberFormatOptions = {}) {
  const compact = new Intl.NumberFormat(locale, { ...options, notation: 'compact', maximumSignificantDigits: 4 })
  const scientific = new Intl.NumberFormat(locale, { ...options, notation: 'scientific', maximumSignificantDigits: 4 })
  return (value: number) => (Math.abs(value) < 1e15 ? compact : scientific).format(value)
}

export function useTradeAnalytics(
  state: WorkspaceState,
  preclassified: Readonly<Ref<boolean>> = ref(false),
  globalRules: Readonly<Ref<readonly ClassificationRule[]>> = ref([]),
) {
  const {
    trades,
    rules,
    filters,
    page,
    initial,
    currency,
    search,
    currentPage,
    report,
  } = state
  // 账户组模式下每个成员已在聚合前按 分组 -> 成员 -> 全局 顺序归类完成。
  const classify = () => createTradeClassifier(rules.value, globalRules.value)
  const resolved = computed(() => preclassified.value ? trades.value : trades.value.map(classify()))
  const resolvedOpen = computed(() => {
    const list = report.value?.openPositions ?? []
    return preclassified.value ? list : list.map(classify())
  })
  const strategies = computed(() =>
    [...new Set(resolved.value.map((t) => t.strategy))].sort(),
  )
  const symbols = computed(() =>
    [...new Set(resolved.value.map((t) => t.symbol))].sort(),
  )
  const weekdaysByDay = computed(() => {
    const values = new Map<string, number>()
    for (const trade of resolved.value) {
      const day = trade.time.slice(0, 10)
      if (!values.has(day)) values.set(day, new Date(day).getUTCDay())
    }
    return values
  })
  const filterScope = computed(() => {
    const { direction, weekday, accounts } = filters.value
    const selectedWeekday = weekday === '' ? undefined : Number(weekday)
    const selectedAccounts = accounts?.length ? new Set(accounts) : null
    return {
      ...instrumentStrategyScope(filters.value),
      direction: (trade: Trade) => direction === '' || trade.direction === direction,
      weekday: (value: number) => selectedWeekday === undefined || value === selectedWeekday,
      account: (trade: Trade) => !selectedAccounts || selectedAccounts.has(trade.sourceAccountId ?? ''),
    }
  })

  function matchesScope(trade: Trade, day: string, scope: typeof filterScope.value) {
    return scope.symbol(trade) && scope.strategy(trade) && scope.direction(trade) &&
      scope.weekday(weekdaysByDay.value.get(day)!) && scope.account(trade)
  }

  const filtered = computed(() => {
    const { from, to, outcome } = filters.value
    const result = page.value === 'trades' && outcome
    const scope = filterScope.value
    return resolved.value.filter((trade) => {
      if (result && result !== (trade.net > 0 ? 'win' : trade.net < 0 ? 'loss' : 'flat')) return false
      const day = trade.time.slice(0, 10)
      return isDayInRange(day, from, to) && matchesScope(trade, day, scope)
    })
  })

  /** 不含日期条件的交易跨度，供绩效图下方的区间滑块定位。 */
  const analysisDateSpan = computed(() => {
    let min = ''
    let max = ''
    const scope = filterScope.value
    for (const trade of resolved.value) {
      const day = trade.time.slice(0, 10)
      if (!matchesScope(trade, day, scope)) continue
      if (!min || day < min) min = day
      if (!max || day > max) max = day
    }
    return { min, max }
  })

  /** 各筛选项可选值：按「其它已选条件」联动，不含自身。 */
  const filterFacets = computed(() => {
    const { from, to } = filters.value
    const scope = filterScope.value
    const weekdays = weekdaysByDay.value
    const instrumentStrategy = collectInstrumentStrategyFacets()
    const directions = new Set<Trade['direction']>()
    const days = new Set<number>()
    const accountMap = new Map<string, string>()
    for (const trade of resolved.value) {
      const day = trade.time.slice(0, 10)
      if (!isDayInRange(day, from, to)) continue
      const weekday = weekdays.get(day)!
      const symbolMatches = scope.symbol(trade)
      const strategyMatches = scope.strategy(trade)
      const directionMatches = scope.direction(trade)
      const weekdayMatches = scope.weekday(weekday)
      const accountMatches = scope.account(trade)
      if (directionMatches && weekdayMatches && accountMatches) {
        instrumentStrategy.add(trade, symbolMatches, strategyMatches)
      }
      if (symbolMatches && strategyMatches && weekdayMatches && accountMatches) directions.add(trade.direction)
      if (symbolMatches && strategyMatches && directionMatches && accountMatches) days.add(weekday)
      if (symbolMatches && strategyMatches && directionMatches && weekdayMatches && trade.sourceAccountId) {
        accountMap.set(trade.sourceAccountId, trade.sourceAccountName || trade.sourceAccountId)
      }
    }
    const ordered = <T extends string | number>(values: Set<T>) =>
      [...values].sort((a, b) => String(a).localeCompare(String(b), 'zh'))
    const accounts = [...accountMap.entries()]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh'))
    return {
      ...instrumentStrategy.values(),
      directions: ordered(directions),
      weekdays: ordered(days),
      accounts,
    }
  })

  // 其它条件变化后，清掉当前不可达的已选项，保持多选/单选一致。
  // 无交易数据（如尚未刷新历史的连接账户）时不裁剪，保留已保存的筛选条件。
  watch(
    filterFacets,
    (facets) => {
      if (!resolved.value.length) return
      const f = filters.value
      const next = pruneInstrumentStrategyFilters(f, facets)
      const direction = f.direction && !facets.directions.includes(f.direction) ? '' : f.direction
      const weekday = f.weekday !== '' && !facets.weekdays.includes(Number(f.weekday)) ? '' : f.weekday
      const reachableAccounts = new Set(facets.accounts.map((item) => item.id))
      const currentAccounts = f.accounts ?? []
      const prunedAccounts = currentAccounts.filter((id) => reachableAccounts.has(id))
      const accountsChanged = prunedAccounts.length !== currentAccounts.length
      if (next !== f || direction !== f.direction || weekday !== f.weekday || accountsChanged) {
        filters.value = {
          ...next,
          direction,
          weekday,
          ...(f.accounts !== undefined || accountsChanged ? { accounts: prunedAccounts } : {}),
        }
      }
    },
    { flush: 'post' },
  )
  const usesFilters = computed(() => page.value === 'analysis' || page.value === 'trades' || page.value === 'slippage')
  const activeTrades = computed(() => usesFilters.value ? filtered.value : resolved.value)

  /** 品种/策略/方向/星期/账户任一生效时，不能再走全账户账本曲线。 */
  const hasTradeScopeFilters = computed(() => {
    const f = filters.value
    return (
      f.symbols.length > 0 ||
      f.strategies.length > 0 ||
      Boolean(f.direction) ||
      f.weekday !== '' ||
      Boolean(f.accounts?.length)
    )
  })

  const usesAccountLedger = computed(() => Boolean(report.value?.balanceCurve?.length) &&
    (!usesFilters.value || !hasTradeScopeFilters.value))

  /**
   * TWR 输入序列：
   * - 总览或未做交易范围筛选：优先账本净值（可剔除出入金）
   * - 绩效分析/明细且筛了品种策略等：改用当前筛选交易累计，保证与下方 KPI/图表同步
   */
  const equitySeries = computed(() => {
    const accountReport = report.value
    if (usesAccountLedger.value && accountReport?.balanceCurve?.length) {
      const points = equitySeriesFromBalanceCurve(accountReport.balanceCurve)
      const opening = accountReport.periodStart ?? (points[0].cashFlow ? points[0].equity - points[0].cashFlow : initial.value)
      const { from, to } = usesFilters.value ? filters.value : { from: '', to: '' }
      return balanceSeriesInRange(points, opening, from, to)
    }
    return equitySeriesFromTrades(activeTrades.value, initial.value)
  })
  const twrResult = computed(() =>
    computeTimeWeightedReturn(equitySeries.value),
  )
  const stats = computed(() => {
    const opening = equitySeries.value[0]?.equity
    return metrics(
      activeTrades.value,
      opening && opening > 0 ? opening : initial.value,
      usesAccountLedger.value ? twrResult.value.periods : undefined,
    )
  })
  const twrMonthMatrix = computed(() =>
    monthlyTwrMatrix(twrResult.value),
  )
  const pnlHeatmap = computed(() =>
    monthlyPnlHeatmap(activeTrades.value, twrMonthMatrix.value),
  )
  const growthPct = computed(() => round2(twrResult.value.totalReturn * 100))
  const avgMonthlyGrowth = computed(() => {
    const periods = twrResult.value.periods
    const monthIndex = (time: string) => Number(time.slice(0, 4)) * 12 + Number(time.slice(5, 7))
    if (periods.length < 2) return 0
    const months = monthIndex(periods.at(-1)!.timestamp) - monthIndex(periods[0].timestamp) + 1
    return months > 0 ? round2(Math.expm1(Math.log1p(twrResult.value.totalReturn) / months) * 100) : 0
  })

  const locale = computed(() => language.value === 'zh' ? 'zh-CN' : 'en-US')
  const compactDecimal = computed(() => compactFormatter(locale.value))
  const moneyFormatter = computed(() => {
    const iso = /^[A-Z]{3}$/.test(currency.value)
    const currencyOptions: Intl.NumberFormatOptions = iso ? { style: 'currency', currency: currency.value } : {}
    const formatter = (maximumFractionDigits: number, currencyDisplay: 'narrowSymbol' | 'symbol') => new Intl.NumberFormat(locale.value, {
      ...currencyOptions, currencyDisplay,
      maximumFractionDigits,
      minimumFractionDigits: 0,
    })
    const standard = formatter(2, 'symbol')
    const fractional = formatter(8, 'symbol')
    const narrow = formatter(2, 'narrowSymbol')
    const narrowFractional = formatter(8, 'narrowSymbol')
    const abbreviated = compactFormatter(locale.value, { ...currencyOptions, currencyDisplay: 'narrowSymbol' })
    const suffix = iso ? '' : ' ' + currency.value
    return (value: number | undefined, mode: 'standard' | 'narrow' | 'compact') => {
      const amount = value !== undefined && Number.isFinite(value) ? value : 0
      if (mode === 'compact' && Math.abs(amount) >= compactThreshold) return abbreviated(amount) + suffix
      const small = amount !== 0 && Math.abs(amount) < 0.01
      const narrowMode = mode !== 'standard'
      const format = small ? (narrowMode ? narrowFractional : fractional) : (narrowMode ? narrow : standard)
      return format.format(amount) + suffix
    }
  })
  const money = (v: number | undefined) => moneyFormatter.value(v, 'standard')
  const narrowMoney = (v: number | undefined) => moneyFormatter.value(v, 'narrow')
  const compactMoney = (v: number | undefined) => moneyFormatter.value(v, 'compact')
  const signed = (v: number) => (v > 0 ? '+' : '') + money(v)
  const narrowSigned = (v: number) => (v > 0 ? '+' : '') + narrowMoney(v)
  const compactSigned = (v: number) => (v > 0 ? '+' : '') + compactMoney(v)
  const fmt = (v: number | undefined) =>
    v === undefined ? '—' : Number.isFinite(v) ? formatNum(v) : '∞'
  const compactNum = (v: number | undefined, digits = 2, threshold = compactThreshold) => {
    if (v === undefined || !Number.isFinite(v)) return fmt(v)
    return Math.abs(v) >= threshold ? compactDecimal.value(v) : formatNum(v, digits)
  }
  const count = (v: number) => v.toLocaleString(locale.value)
  const compactCount = (v: number) => Math.abs(v) >= compactThreshold ? compactDecimal.value(v) : count(v)
  const pct = (v: number) => `${formatNum(v)}%`
  const compactPct = (v: number) => Number.isFinite(v) ? `${compactNum(v)}%` : pct(v)

  const kpis = computed<KpiItem[]>(() => {
    let longCount = 0
    let shortCount = 0
    for (const trade of activeTrades.value) {
      if (trade.direction === 'buy') longCount++
      else shortCount++
    }
    return [
      {
        label: translate('总交易数'),
        value: compactCount(stats.value.count),
        fullValue: count(stats.value.count),
        detail: translate('多单 {long} / 空单 {short}', {
          long: compactCount(longCount),
          short: compactCount(shortCount),
        }),
        fullDetail: translate('多单 {long} / 空单 {short}', {
          long: count(longCount),
          short: count(shortCount),
        }),
        color: 'blue',
      },
    {
      label: translate('胜率'),
      value: compactPct(stats.value.winRate),
      fullValue: pct(stats.value.winRate),
      detail: translate('{wins} 盈 / {losses} 亏 / {flat} 平', {
        wins: compactCount(stats.value.wins), losses: compactCount(stats.value.losses), flat: compactCount(stats.value.breakEven),
      }),
      fullDetail: translate('{wins} 盈 / {losses} 亏 / {flat} 平', {
        wins: count(stats.value.wins), losses: count(stats.value.losses), flat: count(stats.value.breakEven),
      }),
      color: 'blue',
    },
    {
      label: translate('已平仓净利润'),
      value: compactSigned(stats.value.net),
      fullValue: narrowSigned(stats.value.net),
      detail: translate('时间加权收益 {value}', { value: compactPct(growthPct.value) }),
      fullDetail: translate('时间加权收益 {value}', { value: pct(growthPct.value) }),
      color: stats.value.net >= 0 ? 'green' : 'red',
    },
    {
      label: translate('盈利因子'),
      value: compactNum(stats.value.factor),
      fullValue: fmt(stats.value.factor),
      detail: translate('总盈利 / 总亏损'),
      color: 'amber',
    },
    {
      label: translate('最大回撤'),
      value: compactMoney(stats.value.dd),
      fullValue: narrowMoney(stats.value.dd),
      detail: translate('恢复因子 {value}', { value: compactNum(stats.value.recovery) }),
      fullDetail: translate('恢复因子 {value}', { value: fmt(stats.value.recovery) }),
      color: 'red',
    },
    {
      label: translate('夏普比率'),
      value: compactNum(stats.value.sharpe),
      fullValue: fmt(stats.value.sharpe),
      detail: translate(usesAccountLedger.value ? '余额账本日收益率 · 年化 √252' : '已平仓日收益率 · 年化 √252'),
      color: 'amber',
    },
    {
      label: translate('平均盈利 / 亏损'),
      value: compactSigned(stats.value.avgWin),
      fullValue: narrowSigned(stats.value.avgWin),
      second: '−' + compactMoney(stats.value.avgLoss),
      fullSecond: '−' + narrowMoney(stats.value.avgLoss),
      color: 'blue',
    },
    {
      label: translate('单笔期望'),
      value: compactSigned(stats.value.expectancy),
      fullValue: narrowSigned(stats.value.expectancy),
      detail: translate('每笔净盈亏均值'),
      color: stats.value.expectancy >= 0 ? 'green' : 'red',
    },
    ]
  })
  const orderedTrades = computed(() => [...filtered.value].sort((a, b) => b.time.localeCompare(a.time)))
  const tableTrades = computed(() => {
    const keyword = search.value.trim().toLowerCase()
    if (!keyword) return orderedTrades.value
    const unassigned = translate('未分配')
    return orderedTrades.value.filter((t) => [
      t.id, t.symbol, t.originalSymbol, t.strategy === '未分配' ? unassigned : t.strategy,
      t.comment, t.magic, t.sourceAccountName,
    ].some(field => field?.toLowerCase().includes(keyword)))
  })
  const pageCount = computed(() =>
    Math.max(1, Math.ceil(tableTrades.value.length / 20)),
  )
  const rows = computed(() =>
    tableTrades.value.slice(
      (currentPage.value - 1) * 20,
      currentPage.value * 20,
    ),
  )
  // Filter by the resolved rule first. Group members may have matched different
  // account rules, so use the original values retained by the classifier.
  const performanceDetail = computed(() => {
    if (page.value !== 'analysis') return
    const { strategies, symbols } = filters.value
    if (state.performanceSplit.value === 'strategy' && strategies.length === 1 &&
        resolved.value.some(t => t.strategy === strategies[0] && t.originalStrategy !== undefined)) {
      return { dimension: 'strategy', name: strategies[0] } as const
    }
    if (state.performanceSplit.value === 'symbol' && symbols.length === 1 &&
        resolved.value.some(t => t.symbol === symbols[0] && t.originalSymbol !== undefined)) {
      return { dimension: 'symbol', name: symbols[0] } as const
    }
  })

  function performanceKey(dimension: RuleKind | 'account') {
    if (dimension === 'account') return (t: Trade) => t.sourceAccountId || t.sourceAccountName || '未分配'
    const original = performanceDetail.value?.dimension === dimension
    return dimension === 'strategy'
      ? (t: Trade) => (original && t.originalStrategy) || t.strategy
      : (t: Trade) => (original && t.originalSymbol) || t.symbol || '未知'
  }

  function buildDimensionStats(
    keyOf: (trade: Trade) => string,
    nameOf = keyOf,
  ) {
    const groups = new Map<string, { name: string; trades: Trade[] }>()
    for (const trade of activeTrades.value) {
      const key = keyOf(trade)
      const bucket = groups.get(key)
      if (bucket) bucket.trades.push(trade)
      else groups.set(key, { name: nameOf(trade), trades: [trade] })
    }
    return [...groups.entries()]
      .sort(([, a], [, b]) => a.name.localeCompare(b.name, 'zh'))
      .map(([key, { name, trades: list }]) => ({
        key,
        name,
        ...metrics(list, initial.value),
      }))
  }

  const strategyStats = computed(() => buildDimensionStats(performanceKey('strategy')))
  const symbolStats = computed(() => buildDimensionStats(performanceKey('symbol')))
  const accountStats = computed(() =>
    buildDimensionStats(
      performanceKey('account'),
      (t) => t.sourceAccountName || t.sourceAccountId || '未分配',
    ),
  )

  return {
    resolved,
    resolvedOpen,
    strategies,
    symbols,
    filterFacets,
    filtered,
    analysisDateSpan,
    activeTrades,
    stats,
    usesAccountLedger,
    equitySeries,
    twrResult,
    twrMonthMatrix,
    pnlHeatmap,
    growthPct,
    avgMonthlyGrowth,
    money,
    narrowMoney,
    signed,
    narrowSigned,
    compactMoney,
    compactSigned,
    compactNum,
    count,
    compactCount,
    compactPct,
    fmt,
    pct,
    formatNum,
    kpis,
    tableTrades,
    pageCount,
    rows,
    performanceDetail,
    performanceKey,
    strategyStats,
    symbolStats,
    accountStats,
  }
}
