<script setup lang="ts">
import { translate } from "../../i18n.ts"

import { computed } from 'vue'
import { ChartNoAxesCombined, TrendingUp } from 'lucide-vue-next'
import AppSelect from '../AppSelect.vue'
import Chart from '../Chart.vue'
import CompactValue from '../CompactValue.vue'
import KpiGrid from './KpiGrid.vue'
import MonthlyPnlHeatmap from './MonthlyPnlHeatmap.vue'
import DateRangeSlider from './DateRangeSlider.vue'
import DimensionPerformanceTable from './DimensionPerformanceTable.vue'
import { useTradeWorkspace } from '../../composables/useTradeWorkspace.ts'

const {
  page,
  filters,
  analysisDateSpan,
  drawdown,
  splitStrategies,
  splitSymbols,
  splitAccounts,
  performanceSplit,
  isGroupView,
  performanceMode,
  stats,
  equitySeries,
  narrowMoney,
  narrowSigned,
  fmt,
  pct,
  compactMoney,
  compactSigned,
  compactNum,
  compactPct,
  kpis,
  displayedBalance,
  equityCurve,
  usesAccountLedger,
  balanceOption,
  returnOption,
  equityCleanOption,
  growthPct,
  avgMonthlyGrowth,
  twrGrowthLabel,
  pnlHeatmap,
} = useTradeWorkspace()

const endingBalance = computed(() => equityCurve.value.at(-1)?.balance ?? displayedBalance.value)

const activeDimension = computed(() =>
  performanceSplit.value === 'account' && !isGroupView.value ? 'none' : performanceSplit.value,
)

const chartViews = computed(() => [
  { value: 'growth', label: translate('收益率') },
  { value: 'balance', label: translate('结余') },
  { value: 'drawdown', label: translate('回撤') },
])

function setDateRange(next: { from: string; to: string }) {
  filters.value = { ...filters.value, from: next.from, to: next.to }
}

function setChartView(view: unknown) {
  if (view !== 'growth' && view !== 'balance' && view !== 'drawdown') return
  drawdown.value = view === 'drawdown'
  if (view !== 'drawdown') performanceMode.value = view
}
</script>

<template>
  <template v-if="stats.count || equitySeries.length > 1">
    <KpiGrid :items="kpis" />

  <!-- 总览：收益/余额曲线 + 每月盈亏 -->
  <template v-if="page === 'dashboard'">
    <div class="chart-grid overview-charts">
      <section class="panel">
        <div class="panel-title">
          <h2><TrendingUp :size="17" />{{ translate('账户收益曲线') }}</h2>
        </div>
        <div class="chart-subtitle dual">
          <span>
            <CompactValue :compact="compactPct(growthPct)" :full="pct(growthPct)" />
            <small>{{ twrGrowthLabel }}</small>
          </span>
          <span>
            <CompactValue :compact="compactPct(avgMonthlyGrowth)" :full="pct(avgMonthlyGrowth)" />
            <small>{{ translate('复合月均') }}</small>
          </span>
        </div>
        <Chart :option="returnOption" :height="300" />
      </section>
      <section class="panel">
        <div class="panel-title">
          <h2><ChartNoAxesCombined :size="17" />{{ translate(usesAccountLedger ? '账户余额曲线' : '已平仓余额曲线') }}</h2>
        </div>
        <div class="chart-subtitle">
          <CompactValue :compact="compactMoney(endingBalance)" :full="narrowMoney(endingBalance)" />
          <small>{{ translate('图表期末余额') }}</small>
        </div>
        <Chart :option="equityCleanOption" :height="300" />
      </section>
    </div>
    <MonthlyPnlHeatmap :data="pnlHeatmap" />
  </template>

  <!-- 绩效分析页：按顶部维度（合计 / 按账户 / 按策略 / 按品种）联动展示下方视图 -->
  <template v-else>
    <div class="chart-grid analysis">
      <section class="panel performance-panel">
        <div class="panel-title">
          <h2><ChartNoAxesCombined :size="17" />{{ translate('已平仓交易绩效') }}</h2>
          <div class="panel-controls">
            <div class="segmented perf-split-bar" role="group" :aria-label="translate('拆分维度')">
              <button
                type="button"
                :class="{ active: activeDimension === 'none' }"
                :aria-pressed="activeDimension === 'none'"
                @click="performanceSplit = 'none'"
              >
                {{ translate('合计') }}
              </button>
              <button
                v-if="isGroupView"
                type="button"
                :class="{ active: activeDimension === 'account' }"
                :aria-pressed="activeDimension === 'account'"
                :title="translate('每条线从起始资金单独累计该成员账户的已平仓盈亏')"
                @click="performanceSplit = 'account'"
              >
                {{ translate('按账户') }}
              </button>
              <button
                type="button"
                :class="{ active: activeDimension === 'strategy' }"
                :aria-pressed="activeDimension === 'strategy'"
                :title="translate('每条线从起始资金单独累计该策略的已平仓盈亏')"
                @click="performanceSplit = 'strategy'"
              >
                {{ translate('按策略') }}
              </button>
              <button
                type="button"
                :class="{ active: activeDimension === 'symbol' }"
                :aria-pressed="activeDimension === 'symbol'"
                :title="translate('每条线从起始资金单独累计该品种的已平仓盈亏')"
                @click="performanceSplit = 'symbol'"
              >
                {{ translate('按品种') }}
              </button>
            </div>
            <AppSelect
              class="perf-view-select"
              :model-value="drawdown ? 'drawdown' : performanceMode"
              :options="chartViews"
              :aria-label="translate('图表视图')"
              @update:model-value="setChartView"
            />
          </div>
        </div>
        <div v-if="activeDimension === 'none'" class="perf-summary-strip">
          <template v-if="drawdown">
            <span class="perf-summary-item">
              <span class="perf-summary-label">{{ translate('最大回撤') }}</span>
              <b class="negative"><CompactValue :compact="compactMoney(stats.dd)" :full="narrowMoney(stats.dd)" /></b>
            </span>
            <span class="perf-summary-item">
              <span class="perf-summary-label">{{ translate('恢复因子') }}</span>
              <b><CompactValue :compact="compactNum(stats.recovery)" :full="fmt(stats.recovery)" /></b>
            </span>
          </template>
          <template v-else-if="performanceMode === 'growth'">
            <span class="perf-summary-item">
              <span class="perf-summary-label">{{ twrGrowthLabel }}</span>
              <b :class="growthPct >= 0 ? 'positive' : 'negative'">
                <CompactValue :compact="compactPct(growthPct)" :full="pct(growthPct)" />
              </b>
            </span>
            <span class="perf-summary-item">
              <span class="perf-summary-label">{{ translate('复合月均') }}</span>
              <b><CompactValue :compact="compactPct(avgMonthlyGrowth)" :full="pct(avgMonthlyGrowth)" /></b>
            </span>
          </template>
          <template v-else>
            <span class="perf-summary-item">
              <span class="perf-summary-label">{{ translate('余额') }}</span>
              <b><CompactValue :compact="compactMoney(displayedBalance)" :full="narrowMoney(displayedBalance)" /></b>
            </span>
            <span class="perf-summary-item">
              <span class="perf-summary-label">{{ translate('已平仓净利润') }}</span>
              <b :class="stats.net >= 0 ? 'positive' : 'negative'">
                <CompactValue :compact="compactSigned(stats.net)" :full="narrowSigned(stats.net)" />
              </b>
            </span>
          </template>
        </div>
        <Chart
          :option="balanceOption"
          :height="420"
          :pin-tooltip="splitStrategies || splitSymbols || splitAccounts"
        />
        <DateRangeSlider
          v-if="analysisDateSpan.min && analysisDateSpan.max"
          :min="analysisDateSpan.min"
          :max="analysisDateSpan.max"
          :from="filters.from"
          :to="filters.to"
          @change="setDateRange"
        />
      </section>
    </div>

    <MonthlyPnlHeatmap v-if="activeDimension === 'none'" :data="pnlHeatmap" />
    <DimensionPerformanceTable v-else-if="stats.count" :dimension="activeDimension" />
  </template>

  </template>
  <div v-else class="panel page-empty">
    {{ translate('暂无交易，请导入数据或调整筛选条件。') }}
  </div>
</template>
