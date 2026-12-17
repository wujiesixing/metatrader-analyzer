import { computed, reactive, watch } from 'vue'
import type { Ref } from 'vue'
import type {
  CorrelationFilters,
  CorrelationKey,
  CorrelationOptions,
  CorrelationView,
  OpeningOverlapOptions,
  PageId,
  StorageAdapter,
  TradeFilters,
} from '../types/trading.ts'
import { executionKinds, minimumSharedPeriods, openingWindowChoices } from '../types/trading.ts'
import { defaultCorrelationOptions } from '../lib/analytics/statistics.ts'
import { defaultOpeningOverlapOptions } from '../lib/analytics/openingOverlap.ts'
import { isRecord } from '../lib/workspaceValidation.ts'

export interface FundsFilters {
  from: string
  to: string
  accounts: string[]
  search: string
}

export type PerformanceSplitMode = 'none' | 'account' | 'strategy' | 'symbol'

export interface EntityViewPreferences {
  quality: TradeFilters
  analysis: {
    filters: TradeFilters
    drawdown: boolean
    splitStrategies: boolean
    splitSymbols: boolean
    splitAccounts: boolean
    performanceMode: 'growth' | 'balance'
  }
  trades: {
    filters: TradeFilters
    search: string
  }
  funds: FundsFilters
  correlation: {
    filters: CorrelationFilters
    by: CorrelationKey
    view: CorrelationView
    settings: CorrelationOptions
    openingSettings: OpeningOverlapOptions
  }
}

const storageKey = 'metatrader-analyzer-view-preferences'
const defaultCorrelationGrouping: CorrelationKey = 'strategySymbol'
const defaultCorrelationView: CorrelationView = 'pnl'
const validCorrelationKeys = new Set<CorrelationKey>(['strategy', 'symbol', 'strategySymbol', 'account', 'accountStrategy'])
const validCorrelationMethods = new Set<CorrelationOptions['method']>(['spearman', 'pearson', 'direction'])
const validCorrelationPeriods = new Set<CorrelationOptions['period']>(['day', 'week', 'month'])

export function emptyTradeFilters(): TradeFilters {
  return {
    from: '',
    to: '',
    symbols: [],
    strategies: [],
    direction: '',
    weekday: '',
    orderKind: '',
    slippage: '',
    accounts: [],
  }
}

export function emptyFundsFilters(): FundsFilters {
  return {
    from: '',
    to: '',
    accounts: [],
    search: '',
  }
}

export function emptyCorrelationFilters(): CorrelationFilters {
  return {
    from: '',
    to: '',
    symbols: [],
    strategies: [],
  }
}

export function defaultEntityPreferences(): EntityViewPreferences {
  return {
    quality: emptyTradeFilters(),
    analysis: {
      filters: emptyTradeFilters(),
      drawdown: false,
      splitStrategies: false,
      splitSymbols: false,
      splitAccounts: false,
      performanceMode: 'growth',
    },
    trades: {
      filters: emptyTradeFilters(),
      search: '',
    },
    funds: emptyFundsFilters(),
    correlation: {
      filters: emptyCorrelationFilters(),
      by: defaultCorrelationGrouping,
      view: defaultCorrelationView,
      settings: { ...defaultCorrelationOptions },
      openingSettings: { ...defaultOpeningOverlapOptions },
    },
  }
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter((item): item is string => typeof item === 'string' && item.length > 0))]
}

function dateText(value: unknown): string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : ''
}

function parseTradeFilters(value: unknown): TradeFilters {
  if (!isRecord(value)) return emptyTradeFilters()
  const direction = value.direction === 'buy' || value.direction === 'sell' ? value.direction : ''
  const weekday = typeof value.weekday === 'number' && Number.isInteger(value.weekday) && value.weekday >= 0 && value.weekday <= 6
    ? value.weekday
    : ''
  return {
    from: dateText(value.from),
    to: dateText(value.to),
    symbols: stringList(value.symbols),
    strategies: stringList(value.strategies),
    direction,
    weekday,
    orderKind: value.orderKind === 'unknown' ? 'unknown' : executionKinds.find((kind) => kind === value.orderKind) ?? '',
    slippage: (['measured', 'unknown', 'positive', 'negative', 'zero'] as const).find((item) => item === value.slippage) ?? '',
    accounts: stringList(value.accounts),
  }
}

function parseFundsFilters(value: unknown): FundsFilters {
  if (!isRecord(value)) return emptyFundsFilters()
  return {
    from: dateText(value.from),
    to: dateText(value.to),
    accounts: stringList(value.accounts),
    search: typeof value.search === 'string' ? value.search : '',
  }
}

function parseCorrelationFilters(value: unknown): CorrelationFilters {
  if (!isRecord(value)) return emptyCorrelationFilters()
  return {
    from: dateText(value.from),
    to: dateText(value.to),
    symbols: stringList(value.symbols),
    strategies: stringList(value.strategies),
  }
}

function parseEntityPreferences(value: unknown): EntityViewPreferences | null {
  if (!isRecord(value)) return null
  const defaults = defaultEntityPreferences()
  const analysisRaw = isRecord(value.analysis) ? value.analysis : {}
  const tradesRaw = isRecord(value.trades) ? value.trades : {}
  const corrRaw = isRecord(value.correlation) ? value.correlation : {}
  const corrSettingsRaw = isRecord(corrRaw.settings) ? corrRaw.settings : {}
  const openingRaw = isRecord(corrRaw.openingSettings) ? corrRaw.openingSettings : {}

  const method = validCorrelationMethods.has(corrSettingsRaw.method as CorrelationOptions['method'])
    ? (corrSettingsRaw.method as CorrelationOptions['method'])
    : defaults.correlation.settings.method
  const period = validCorrelationPeriods.has(corrSettingsRaw.period as CorrelationOptions['period'])
    ? (corrSettingsRaw.period as CorrelationOptions['period'])
    : defaults.correlation.settings.period
  const minSamples = typeof corrSettingsRaw.minimumSamples === 'number' && Number.isSafeInteger(corrSettingsRaw.minimumSamples)
    ? Math.max(minimumSharedPeriods(method), corrSettingsRaw.minimumSamples)
    : defaults.correlation.settings.minimumSamples

  const windowMinutes = openingWindowChoices.find((item) => item === openingRaw.windowMinutes)
    ?? defaults.correlation.openingSettings.windowMinutes
  const minimumWindows = typeof openingRaw.minimumWindows === 'number' && Number.isSafeInteger(openingRaw.minimumWindows) && openingRaw.minimumWindows >= 1
    ? openingRaw.minimumWindows
    : defaults.correlation.openingSettings.minimumWindows

  const splitStrategies = analysisRaw.splitStrategies === true
  const splitSymbols = !splitStrategies && analysisRaw.splitSymbols === true
  const splitAccounts = !splitStrategies && !splitSymbols && analysisRaw.splitAccounts === true

  return {
    quality: parseTradeFilters(value.quality),
    analysis: {
      filters: parseTradeFilters(analysisRaw.filters),
      drawdown: analysisRaw.drawdown === true,
      splitStrategies,
      splitSymbols,
      splitAccounts,
      performanceMode: analysisRaw.performanceMode === 'balance' ? 'balance' : 'growth',
    },
    trades: {
      filters: parseTradeFilters(tradesRaw.filters),
      search: typeof tradesRaw.search === 'string' ? tradesRaw.search : '',
    },
    funds: parseFundsFilters(value.funds),
    correlation: {
      filters: parseCorrelationFilters(corrRaw.filters),
      by: validCorrelationKeys.has(corrRaw.by as CorrelationKey)
        ? (corrRaw.by as CorrelationKey)
        : defaults.correlation.by,
      view: corrRaw.view === 'opening' ? 'opening' : 'pnl',
      settings: { method, period, minimumSamples: minSamples },
      openingSettings: {
        windowMinutes,
        minimumWindows,
        includeOppositeDirections: openingRaw.includeOppositeDirections !== false,
      },
    },
  }
}

export function useViewPreferences(
  activeEntityId: Readonly<Ref<string>>,
  page: Readonly<Ref<PageId>>,
  isGroupView: Readonly<Ref<boolean>>,
  storage?: StorageAdapter | null,
) {
  const byEntity = reactive(new Map<string, EntityViewPreferences>())

  if (storage) {
    try {
      const raw = storage.getItem(storageKey)
      if (raw) {
        const parsed: unknown = JSON.parse(raw)
        if (isRecord(parsed)) {
          for (const [id, entry] of Object.entries(parsed)) {
            if (!id) continue
            const prefs = parseEntityPreferences(entry)
            if (prefs) byEntity.set(id, prefs)
          }
        }
      }
    } catch {}
  }

  function ensure(id: string): EntityViewPreferences {
    let entry = byEntity.get(id)
    if (!entry) {
      entry = defaultEntityPreferences()
      byEntity.set(id, entry)
    }
    return entry
  }

  function persist() {
    if (!storage) return
    try {
      const record: Record<string, EntityViewPreferences> = {}
      for (const [id, prefs] of byEntity) record[id] = prefs
      storage.setItem(storageKey, JSON.stringify(record))
    } catch {}
  }

  const current = computed(() => ensure(activeEntityId.value))

  watch(byEntity, persist, { deep: true })

  // 切换至单账户时，仅将组专属选项在当前实体上规范化，绝不重置其它筛选条件。
  watch([activeEntityId, isGroupView], ([, inGroup]) => {
    if (!inGroup) {
      const prefs = ensure(activeEntityId.value)
      if (prefs.analysis.splitAccounts) prefs.analysis.splitAccounts = false
      if (prefs.correlation.by === 'account' || prefs.correlation.by === 'accountStrategy') {
        prefs.correlation.by = defaultCorrelationGrouping
      }
    }
  })

  const analysisFilters = computed<TradeFilters>({
    get: () => current.value.analysis.filters,
    set: (value) => { current.value.analysis.filters = value },
  })
  const tradesFilters = computed<TradeFilters>({
    get: () => current.value.trades.filters,
    set: (value) => { current.value.trades.filters = value },
  })
  const filters = computed<TradeFilters>({
    get: () => page.value === 'quality' ? current.value.quality
      : page.value === 'trades' ? current.value.trades.filters : current.value.analysis.filters,
    set: (value) => {
      if (page.value === 'quality') current.value.quality = value
      else if (page.value === 'trades') current.value.trades.filters = value
      else current.value.analysis.filters = value
    },
  })
  const search = computed<string>({
    get: () => current.value.trades.search,
    set: (value) => { current.value.trades.search = value },
  })
  const fundsFilters = computed<FundsFilters>({
    get: () => current.value.funds,
    set: (value) => { current.value.funds = value },
  })
  const drawdown = computed<boolean>({
    get: () => current.value.analysis.drawdown,
    set: (value) => { current.value.analysis.drawdown = value },
  })
  const splitStrategies = computed<boolean>({
    get: () => current.value.analysis.splitStrategies,
    set: (value) => {
      current.value.analysis.splitStrategies = value
      if (value) {
        current.value.analysis.splitSymbols = false
        current.value.analysis.splitAccounts = false
      }
    },
  })
  const splitSymbols = computed<boolean>({
    get: () => current.value.analysis.splitSymbols,
    set: (value) => {
      current.value.analysis.splitSymbols = value
      if (value) {
        current.value.analysis.splitStrategies = false
        current.value.analysis.splitAccounts = false
      }
    },
  })
  const splitAccounts = computed<boolean>({
    get: () => current.value.analysis.splitAccounts,
    set: (value) => {
      current.value.analysis.splitAccounts = value
      if (value) {
        current.value.analysis.splitStrategies = false
        current.value.analysis.splitSymbols = false
      }
    },
  })
  const performanceSplit = computed<PerformanceSplitMode>({
    get: () => {
      if (current.value.analysis.splitAccounts) return 'account'
      if (current.value.analysis.splitStrategies) return 'strategy'
      if (current.value.analysis.splitSymbols) return 'symbol'
      return 'none'
    },
    set: (mode) => {
      current.value.analysis.splitAccounts = mode === 'account'
      current.value.analysis.splitStrategies = mode === 'strategy'
      current.value.analysis.splitSymbols = mode === 'symbol'
    },
  })
  const performanceMode = computed<'growth' | 'balance'>({
    get: () => current.value.analysis.performanceMode,
    set: (value) => { current.value.analysis.performanceMode = value },
  })
  const corrBy = computed<CorrelationKey>({
    get: () => current.value.correlation.by,
    set: (value) => { current.value.correlation.by = value },
  })
  const corrView = computed<CorrelationView>({
    get: () => current.value.correlation.view,
    set: (value) => { current.value.correlation.view = value },
  })
  const corrFilters = computed<CorrelationFilters>({
    get: () => current.value.correlation.filters,
    set: (value) => { current.value.correlation.filters = value },
  })
  const corrSettings = computed<CorrelationOptions>({
    get: () => current.value.correlation.settings,
    set: (value) => { current.value.correlation.settings = value },
  })
  const openingSettings = computed<OpeningOverlapOptions>({
    get: () => current.value.correlation.openingSettings,
    set: (value) => { current.value.correlation.openingSettings = value },
  })

  function resetCurrentTradeFilters() {
    filters.value = emptyTradeFilters()
  }
  function resetFundsFilters() {
    current.value.funds = emptyFundsFilters()
  }
  function resetCorrelationFilters() {
    current.value.correlation.filters = emptyCorrelationFilters()
  }
  function resetCorrelationSettings() {
    current.value.correlation = {
      filters: emptyCorrelationFilters(),
      by: defaultCorrelationGrouping,
      view: defaultCorrelationView,
      settings: { ...defaultCorrelationOptions },
      openingSettings: { ...defaultOpeningOverlapOptions },
    }
  }
  function setAnalysisStrategyFilter(strategy: string) {
    current.value.analysis.filters = { ...emptyTradeFilters(), strategies: [strategy] }
  }
  function pruneEntity(id: string) {
    byEntity.delete(id)
  }

  return {
    analysisFilters,
    tradesFilters,
    filters,
    search,
    fundsFilters,
    drawdown,
    splitStrategies,
    splitSymbols,
    splitAccounts,
    performanceSplit,
    performanceMode,
    corrBy,
    corrView,
    corrFilters,
    corrSettings,
    openingSettings,
    resetCurrentTradeFilters,
    resetFundsFilters,
    resetCorrelationFilters,
    resetCorrelationSettings,
    setAnalysisStrategyFilter,
    pruneEntity,
  }
}
