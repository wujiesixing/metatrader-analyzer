import { computed, reactive, ref, watch } from 'vue'
import type { Ref } from 'vue'
import { performanceDimensions, performanceViews, slippageDimensions } from '../config/trading.ts'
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
import { minimumSharedPeriods, openingWindowChoices } from '../types/trading.ts'
import { defaultCorrelationOptions } from '../lib/analytics/statistics.ts'
import { defaultOpeningOverlapOptions } from '../lib/analytics/openingOverlap.ts'
import { isRecord } from '../lib/workspaceValidation.ts'

export interface FundsFilters {
  from: string
  to: string
  accounts: string[]
  search: string
}

export interface EntityViewPreferences {
  slippage: TradeFilters
  analysis: {
    filters: TradeFilters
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
    outcome: '',
    slippageSide: 'both',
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
    slippage: emptyTradeFilters(),
    analysis: {
      filters: emptyTradeFilters(),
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
    outcome: value.outcome === 'win' || value.outcome === 'loss' || value.outcome === 'flat' ? value.outcome : '',
    slippageSide: value.slippageSide === 'open' || value.slippageSide === 'close' ? value.slippageSide : 'both',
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

  return {
    slippage: parseTradeFilters(value.slippage),
    analysis: {
      filters: parseTradeFilters(analysisRaw.filters),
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
    if (!byEntity.has(id)) byEntity.set(id, defaultEntityPreferences())
    // 首次访问也从 Map 读取，让监听器始终拿到响应式对象。
    return byEntity.get(id)!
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

  // 图表选择跨账户共享。只保存用户选择，避免账户库加载期间的临时回退覆盖偏好。
  function rememberChoice<T extends string>(name: string, choices: () => readonly { value: T }[]) {
    const key = 'metatrader-analyzer-' + name
    const saved = ref<string>()
    try { saved.value = storage?.getItem(key) ?? undefined } catch {}
    return computed<T>({
      get() {
        const options = choices()
        return options.find(option => option.value === saved.value)?.value ?? options[0].value
      },
      set(value) {
        if (!choices().some(option => option.value === value)) return
        saved.value = value
        try { storage?.setItem(key, value) } catch {}
      },
    })
  }

  const performanceOptions = computed(() => performanceDimensions.filter(d => d.value !== 'account' || isGroupView.value))
  const slippageOptions = computed(() => slippageDimensions.filter(d => d.value !== 'account' || isGroupView.value))
  const performanceSplit = rememberChoice('performance-split', () => performanceOptions.value)
  const performanceMode = rememberChoice('performance-view', () => performanceViews)
  const slippageSplit = rememberChoice('slippage-split', () => slippageOptions.value)

  const analysisFilters = computed<TradeFilters>({
    get: () => current.value.analysis.filters,
    set: (value) => { current.value.analysis.filters = value },
  })
  const tradesFilters = computed<TradeFilters>({
    get: () => current.value.trades.filters,
    set: (value) => { current.value.trades.filters = value },
  })
  const filters = computed<TradeFilters>({
    get: () => page.value === 'slippage' ? current.value.slippage
      : page.value === 'trades' ? current.value.trades.filters : current.value.analysis.filters,
    set: (value) => {
      if (page.value === 'slippage') current.value.slippage = value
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
  const corrBy = computed<CorrelationKey>({
    get() {
      const by = current.value.correlation.by
      return !isGroupView.value && (by === 'account' || by === 'accountStrategy') ? defaultCorrelationGrouping : by
    },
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
    performanceOptions,
    performanceSplit,
    performanceMode,
    slippageOptions,
    slippageSplit,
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
