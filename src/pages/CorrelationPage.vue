<script setup lang="ts">
import { translate } from '../i18n.ts'

import { computed, shallowRef, useTemplateRef, watch } from 'vue'
import Chart from '../components/Chart.vue'
import AppSelect from '../components/AppSelect.vue'
import DateRangeFields from '../components/analysis/DateRangeFields.vue'
import FilterPanel from '../components/analysis/FilterPanel.vue'
import InstrumentStrategyFilters from '../components/analysis/InstrumentStrategyFilters.vue'
import { useTradeWorkspace } from '../composables/useTradeWorkspace.ts'
import { correlationViewport, type CorrelationViewport } from '../lib/analytics/correlationViewport.ts'
import { minimumSharedPeriods, openingWindowChoices } from '../types/trading.ts'

const {
  corrBy, corrView, corrFilters, corrFilterFacets, resetCorrelationSettings,
  corrSettings, openingSettings, createCorrOption, corrLayout, corrPending, openingCoverage, unavailableCorrelation,
  isGroupView,
} = useTradeWorkspace()
const opening = computed(() => corrView.value === 'opening')
const direction = computed(() => corrSettings.value.method === 'direction')
const title = computed(() => opening.value ? '开仓重合度' : direction.value ? '盈亏方向一致率' : '净盈亏相关系数')
const hasFilters = computed(() => {
  const { from, to, symbols, strategies } = corrFilters.value
  return Boolean(from || to || symbols.length || strategies.length)
})

const views = computed(() => [
  { value: 'pnl', label: translate('净盈亏') },
  { value: 'opening', label: translate('开仓重合度') },
])
const methods = computed(() => [
  { value: 'spearman', label: 'Spearman' },
  { value: 'pearson', label: 'Pearson' },
  { value: 'direction', label: translate('盈亏方向') },
])
const oppositeChoices = computed(() => [
  { value: 'include', label: translate('开启') },
  { value: 'exclude', label: translate('关闭') },
])
const groups = computed(() => [
  { value: 'strategySymbol', label: translate('策略与品种') },
  { value: 'strategy', label: translate('策略') },
  { value: 'symbol', label: translate('品种') },
  ...(isGroupView.value ? [
    { value: 'account', label: translate('账户') },
    { value: 'accountStrategy', label: translate('账户与策略') },
  ] : []),
])
const periods = computed(() => [
  { value: 'day', label: translate('按日') },
  { value: 'week', label: translate('按自然周') },
  { value: 'month', label: translate('按自然月') },
])
const windows = computed(() => openingWindowChoices.map((value) => ({
  value,
  label: value === 1440 ? translate('1 天')
    : value === 60 ? translate('1 小时')
    : value === 240 ? translate('4 小时')
    : translate('{count} 分钟', { count: value }),
})))
const minimum = computed(() => opening.value ? openingSettings.value.minimumWindows : corrSettings.value.minimumSamples)
const lowerLimit = computed(() => opening.value ? 1 : minimumSharedPeriods(corrSettings.value.method))
const matrixScroll = useTemplateRef<HTMLDivElement>('matrixScroll')
const viewport = shallowRef<CorrelationViewport | null>(null)
const chartOption = computed(() => viewport.value ? createCorrOption(viewport.value) : null)
let viewportFrame: number | undefined

function updateViewport() {
  const element = matrixScroll.value
  if (!element) return
  const next = correlationViewport(corrLayout.value, element)
  const old = viewport.value
  if (next && old && next.width === old.width && next.height === old.height &&
      next.labelLeft === old.labelLeft && next.labelBottom === old.labelBottom &&
      next.columnStart === old.columnStart && next.columnCount === old.columnCount &&
      next.rowStart === old.rowStart && next.rowCount === old.rowCount) return
  viewport.value = next
}

function scheduleViewport() {
  if (viewportFrame !== undefined) return
  viewportFrame = requestAnimationFrame(() => {
    viewportFrame = undefined
    updateViewport()
  })
}

watch([matrixScroll, corrLayout], ([element], _, onCleanup) => {
  if (!element) {
    viewport.value = null
    return
  }
  updateViewport()
  const observer = new ResizeObserver(scheduleViewport)
  observer.observe(element)
  onCleanup(() => {
    observer.disconnect()
    if (viewportFrame !== undefined) cancelAnimationFrame(viewportFrame)
    viewportFrame = undefined
  })
}, { flush: 'post' })

function changeGroup(value: unknown) {
  if (
    value === 'strategySymbol' ||
    value === 'strategy' ||
    value === 'symbol' ||
    value === 'account' ||
    value === 'accountStrategy'
  ) {
    corrBy.value = value
  }
}
function changeView(value: unknown) {
  if (value === 'pnl' || value === 'opening') corrView.value = value
}
function changeOppositeDirections(value: unknown) {
  if (value === 'include' || value === 'exclude') openingSettings.value.includeOppositeDirections = value === 'include'
}
function changeMethod(value: unknown) {
  if (value !== 'spearman' && value !== 'pearson' && value !== 'direction') return
  corrSettings.value = {
    ...corrSettings.value,
    method: value,
    minimumSamples: Math.max(corrSettings.value.minimumSamples, minimumSharedPeriods(value)),
  }
}
function changePeriod(value: unknown) {
  if (value === 'day' || value === 'week' || value === 'month') corrSettings.value.period = value
}
function changeWindow(value: unknown) {
  const window = openingWindowChoices.find((minutes) => minutes === value)
  if (window !== undefined) openingSettings.value.windowMinutes = window
}
function changeMinimum(event: Event) {
  const input = event.currentTarget as HTMLInputElement
  const value = input.valueAsNumber
  const count = Number.isSafeInteger(value) ? Math.max(lowerLimit.value, value) : minimum.value
  input.value = String(count)
  if (opening.value) openingSettings.value.minimumWindows = count
  else corrSettings.value.minimumSamples = count
}

function commitMinimum(event: KeyboardEvent) {
  (event.currentTarget as HTMLInputElement).blur()
}
</script>

<template>
  <FilterPanel class="corr-filters" reset-label="重置相关性设置" @reset="resetCorrelationSettings">
    <div class="corr-filter-pair corr-date-pair">
      <DateRangeFields v-model:from="corrFilters.from" v-model:to="corrFilters.to" />
    </div>
    <div class="corr-filter-pair">
      <InstrumentStrategyFilters
        v-model:symbols="corrFilters.symbols"
        v-model:strategies="corrFilters.strategies"
        :facets="corrFilterFacets"
      />
    </div>
    <AppSelect
      class="corr-group-select"
      :model-value="corrBy"
      :options="groups"
      :label="translate('相关性分组')"
      @update:model-value="changeGroup"
    />
    <AppSelect
      :model-value="corrView"
      :options="views"
      :label="translate('分析指标')"
      @update:model-value="changeView"
    />
    <AppSelect
      v-if="!opening"
      :model-value="corrSettings.method"
      :options="methods"
      :label="translate('比较方式')"
      @update:model-value="changeMethod"
    />
    <AppSelect
      v-if="!opening"
      :model-value="corrSettings.period"
      :options="periods"
      :label="translate('统计周期')"
      @update:model-value="changePeriod"
    />
    <AppSelect
      v-else
      :model-value="openingSettings.windowMinutes"
      :options="windows"
      :label="translate('开仓时间窗口')"
      @update:model-value="changeWindow"
    />
    <label class="corr-minimum">
      <span class="app-select-label">{{ translate(opening ? '每组最少活跃窗口' : direction ? '最少可比周期' : '最少共同周期') }}</span>
      <input
        class="control-input"
        type="number"
        inputmode="numeric"
        :min="lowerLimit"
        step="1"
        :value="minimum"
        @change="changeMinimum"
        @keydown.enter.prevent="commitMinimum"
      />
    </label>
    <AppSelect
      v-if="opening"
      :model-value="openingSettings.includeOppositeDirections ? 'include' : 'exclude'"
      :options="oppositeChoices"
      :label="translate('计入反向持仓')"
      @update:model-value="changeOppositeDirections"
    />
  </FilterPanel>

  <div v-if="corrPending || corrLayout.n" class="results-toolbar">
    <span v-if="!corrPending" class="results-count">{{ translate('{count} 个分组', { count: corrLayout.n }) }}</span>
  </div>

  <section class="panel">
    <div class="panel-title">
      <h2>{{ translate(title) }}</h2>
    </div>
    <p v-if="opening && !corrPending && openingCoverage?.total" class="corr-coverage subtle">
      {{ translate('开仓时间可用 {known} / {total} 条记录', openingCoverage) }}
      <template v-if="openingCoverage.known < openingCoverage.total">{{ translate('仅使用可确认的开仓时间。') }}</template>
    </p>
    <p v-if="!opening && !corrPending && (corrLayout.n === 1 || unavailableCorrelation)" class="corr-coverage subtle" role="status">
      <template v-if="corrLayout.n === 1">{{ translate('至少需要两个分组才能比较。') }}</template>
      <template v-else-if="unavailableCorrelation">
        {{ unavailableCorrelation.count < unavailableCorrelation.minimum
          ? translate(direction ? '任意两组最多有 {count} 个可比周期，当前要求至少 {minimum} 个。'
            : '任意两组最多有 {count} 个共同周期，当前要求至少 {minimum} 个。', unavailableCorrelation)
          : translate('达到周期门槛的配对中，均有一组的周期净盈亏无波动。') }}
      </template>
    </p>
    <div v-if="corrPending" class="empty" role="status">{{ translate('正在计算相关性…') }}</div>
    <div v-else-if="opening && openingCoverage?.total && !openingCoverage.known" class="empty">
      {{ translate('请导入含明确开仓时间的报告，或读取终端交易历史。') }}
    </div>
    <div v-else-if="corrLayout.n" class="corr-frame">
      <div
        ref="matrixScroll"
        class="corr-scroll"
        role="region"
        :aria-label="translate('相关性矩阵')"
        tabindex="0"
        @scroll.passive="scheduleViewport"
      >
        <div
          class="corr-canvas"
          :style="{ width: corrLayout.width + 'px', height: corrLayout.height + 'px' }"
        >
          <div
            v-if="viewport && chartOption"
            class="corr-viewport"
            :style="{ width: viewport.width + 'px', height: viewport.height + 'px' }"
          >
            <Chart
              :key="title"
              :option="chartOption"
              :height="viewport.height"
              :width="viewport.width"
              merge-options
            />
          </div>
        </div>
      </div>
    </div>
    <div v-else class="empty" role="status">
      {{ translate(!hasFilters ? '导入交易后查看相关性。'
        : opening ? '没有符合筛选条件的开仓记录。' : '没有符合筛选条件的平仓交易。') }}
    </div>
  </section>
  <p v-if="opening" class="footnote">
    {{ translate('按报告时间划分固定窗口。在两组开仓日期范围的交集内，用匹配窗口数除以至少一组开仓的窗口数。每组每个窗口计一次。') }}
    {{ translate(openingSettings.includeOppositeDirections
      ? '两组在同一窗口有开仓即匹配。'
      : '同一窗口内，两组至少有一个相同的开仓方向才匹配。') }}
    <template v-if="openingSettings.minimumWindows === 1">{{ translate('只有一个活跃窗口时，比例只描述该窗口。') }}</template>
  </p>
  <p v-else class="footnote">
    {{ translate('按平仓日期汇总。两组同一周期均有平仓交易才配对。') }}
    {{ translate(corrSettings.method === 'direction'
      ? '盈亏方向一致率是同盈或同亏的比例。任一组净盈亏为零的周期跳过。'
      : corrSettings.method === 'spearman'
        ? 'Spearman 衡量净盈亏排名的同向或反向程度。并列取平均名次。'
        : 'Pearson 衡量净盈亏金额之间的线性关系。') }}
    <template v-if="direction && corrSettings.minimumSamples === 1">{{ translate('只有一个可比周期时，比例只描述该周期。') }}</template>
    <template v-if="corrSettings.period === 'week'">{{ translate('自然周从周一开始。') }}</template>
  </p>
</template>
