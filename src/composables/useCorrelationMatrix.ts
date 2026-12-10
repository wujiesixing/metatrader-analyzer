import { computed, ref, shallowRef, toRaw, watch } from 'vue'
import type { Ref } from 'vue'
import type { Trade, WorkspaceState } from '../types/trading.ts'
import { confirmedOpeningTime, type OpeningTrade } from '../lib/analytics/openingOverlap.ts'
import {
  collectInstrumentStrategyFacets,
  instrumentStrategyScope,
  pruneInstrumentStrategyFilters,
} from '../lib/analytics/instrumentStrategyFilters.ts'
import { tradeCorrelation, type TradeCorrelationRequest, type TradeCorrelationResult } from '../lib/analytics/tradeCorrelation.ts'
import { isDayInRange } from '../lib/dateRange.ts'

export function useCorrelationMatrix(
  { page, corrBy, corrView, corrFilters, corrSettings, openingSettings }: Pick<
    WorkspaceState, 'page' | 'corrBy' | 'corrView' | 'corrFilters' | 'corrSettings' | 'openingSettings'
  >,
  trades: Readonly<Ref<Trade[]>>,
  openPositions: Readonly<Ref<Trade[]>>,
) {
  const corrMatrix = shallowRef<TradeCorrelationResult | null>(null)
  const corrPending = ref(false)
  const scope = computed(() => instrumentStrategyScope(corrFilters.value))
  const hasFilters = computed(() => corrFilters.value.symbols.length > 0 || corrFilters.value.strategies.length > 0)
  const pnlRecords = computed(() => {
    const { from, to } = corrFilters.value
    return from || to
      ? trades.value.filter((trade) => isDayInRange(trade.time.slice(0, 10), from, to))
      : trades.value
  })
  const openingRecords = computed(() => {
    const { from, to } = corrFilters.value
    const closed = trades.value
    const open = openPositions.value
    if (!from && !to) return [closed, open] as const
    const matches = ({ time, openTime, openingTimeKnown }: Trade, stillOpen: boolean) =>
      Boolean(openTime && isDayInRange(openTime.slice(0, 10), from, to) &&
        confirmedOpeningTime({ time, openTime, openingTimeKnown, stillOpen }))
    return [closed.filter((trade) => matches(trade, false)), open.filter((trade) => matches(trade, true))] as const
  })
  const corrFilterFacets = computed(() => {
    const { symbol, strategy } = scope.value
    const facets = collectInstrumentStrategyFacets()
    const sources = corrView.value === 'opening' ? openingRecords.value : [pnlRecords.value]
    for (const source of sources) {
      for (const trade of source) facets.add(trade, symbol(trade), strategy(trade))
    }
    return facets.values()
  })
  watch(() => hasFilters.value ? corrFilterFacets.value : null, (facets) => {
    if (!facets) return
    const hasRecords = corrView.value === 'opening'
      ? (trades.value.length > 0 || openPositions.value.length > 0)
      : trades.value.length > 0
    if (hasRecords) corrFilters.value = pruneInstrumentStrategyFilters(corrFilters.value, facets)
  })
  function filterTrades(records: Trade[]) {
    if (!hasFilters.value) return records
    const { symbol, strategy } = scope.value
    return records.filter((trade) => symbol(trade) && strategy(trade))
  }
  const pnl = computed(() => filterTrades(pnlRecords.value).map((trade) => {
    const { time, net, strategy, symbol, sourceAccountName } = toRaw(trade)
    return { time, net, strategy, symbol, ...(sourceAccountName ? { sourceAccountName } : {}) }
  }))
  const openings = computed(() => {
    const [closed, open] = openingRecords.value
    const row = (trade: Trade, stillOpen: boolean): OpeningTrade => {
      const { time, openTime, openingTimeKnown, direction, strategy, symbol, sourceAccountName } = toRaw(trade)
      return {
        time, openTime, openingTimeKnown, direction, strategy, symbol, stillOpen,
        ...(sourceAccountName ? { sourceAccountName } : {}),
      }
    }
    return [
      ...filterTrades(closed).map((trade) => row(trade, false)),
      ...filterTrades(open).map((trade) => row(trade, true)),
    ]
  })
  const request = computed<TradeCorrelationRequest | null>(() => {
    if (page.value !== 'correlation') return null
    const grouping = corrBy.value
    if (corrView.value === 'opening') {
      return { view: 'opening', trades: openings.value, grouping, options: { ...openingSettings.value } }
    }
    return { view: 'pnl', trades: pnl.value, grouping, options: { ...corrSettings.value } }
  })

  watch(request, (input, _, onCleanup) => {
    if (!input?.trades.length || typeof Worker === 'undefined') {
      corrMatrix.value = input ? tradeCorrelation(input) : null
      corrPending.value = false
      return
    }

    corrPending.value = true
    let worker: Worker | undefined
    onCleanup(() => worker?.terminate())

    const finish = (matrix?: TradeCorrelationResult) => {
      if (request.value !== input) return
      worker?.terminate()
      corrMatrix.value = matrix ?? tradeCorrelation(input)
      corrPending.value = false
    }

    try {
      worker = new Worker(new URL('../lib/analytics/correlation.worker.ts', import.meta.url), { type: 'module' })
      worker.onmessage = (event: MessageEvent<TradeCorrelationResult>) => finish(event.data)
      worker.onerror = () => finish()
      worker.postMessage(input)
    } catch {
      finish()
    }
  }, { immediate: true })

  return { corrMatrix, corrPending, corrFilterFacets }
}
