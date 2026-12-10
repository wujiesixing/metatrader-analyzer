<script setup lang="ts">
import { translate } from "../../i18n.ts"

import { computed } from 'vue'
import { ChartNoAxesCombined, TrendingUp, PieChart, GitBranch } from 'lucide-vue-next'
import AppSelect from '../AppSelect.vue'
import Chart from '../Chart.vue'
import KpiGrid from './KpiGrid.vue'
import MonthlyPnlHeatmap from './MonthlyPnlHeatmap.vue'
import DateRangeSlider from './DateRangeSlider.vue'
import { useTradeWorkspace } from '../../composables/useTradeWorkspace.ts'

const {
  page,
  filters,
  analysisDateSpan,
  drawdown,
  splitStrategies,
  splitAccounts,
  isGroupView,
  performanceMode,
  stats,
  equitySeries,
  money,
  signed,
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
  symbolShareOption,
  symbolSideOption,
  growthPct,
  avgMonthlyGrowth,
  twrGrowthLabel,
  pnlHeatmap,
  symbolOption,
} = useTradeWorkspace()

const endingBalance = computed(() => equityCurve.value.at(-1)?.balance ?? displayedBalance.value)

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

  <!-- 总览：五块图表 -->
  <template v-if="page === 'dashboard'">
    <div class="chart-grid overview-charts">
      <section class="panel">
        <div class="panel-title">
          <h2><TrendingUp :size="17" />{{ translate('账户收益曲线') }}</h2>
        </div>
        <div class="chart-subtitle dual">
          <span :title="pct(growthPct)">{{ compactPct(growthPct) }}<small>{{ twrGrowthLabel }}</small></span>
          <span :title="pct(avgMonthlyGrowth)">{{ compactPct(avgMonthlyGrowth) }}<small>{{ translate('复合月均') }}</small></span>
        </div>
        <Chart :option="returnOption" :height="300" />
      </section>
      <section class="panel">
        <div class="panel-title">
          <h2><ChartNoAxesCombined :size="17" />{{ translate(usesAccountLedger ? '账户余额曲线' : '已平仓余额曲线') }}</h2>
        </div>
        <div class="chart-subtitle" :title="money(endingBalance)">
          {{ compactMoney(endingBalance) }}
          <small>{{ translate('图表期末余额') }}</small>
        </div>
        <Chart :option="equityCleanOption" :height="300" />
      </section>
    </div>
    <MonthlyPnlHeatmap :data="pnlHeatmap" />
  </template>

  <!-- 分析页：成长 / 结余 -->
  <template v-else>
    <div class="chart-grid analysis">
      <section class="panel performance-panel">
        <div class="panel-title">
          <h2><ChartNoAxesCombined :size="17" />{{ translate('已平仓交易绩效') }}</h2>
          <div class="panel-controls">
            <label
              v-if="isGroupView"
              class="toggle"
              :title="translate('每条线从起始资金单独累计该成员账户的已平仓盈亏')"
              ><input type="checkbox" v-model="splitAccounts" />{{ translate('拆分账户') }}</label
            >
            <label
              class="toggle"
              :title="translate('每条线从起始资金单独累计该策略的已平仓盈亏')"
              ><input type="checkbox" v-model="splitStrategies" />{{ translate('拆分策略') }}</label
            >
            <AppSelect
              :model-value="drawdown ? 'drawdown' : performanceMode"
              :options="chartViews"
              :aria-label="translate('图表视图')"
              @update:model-value="setChartView"
            />
          </div>
        </div>
        <div class="chart-subtitle dual">
          <template v-if="drawdown">
            <span :title="money(stats.dd)">{{ compactMoney(stats.dd) }}<small>{{ translate('最大回撤') }}</small></span>
            <span :title="fmt(stats.recovery)">{{ compactNum(stats.recovery) }}<small>{{ translate('恢复因子') }}</small></span>
          </template>
          <template v-else-if="performanceMode === 'growth'">
            <span :title="pct(growthPct)">{{ compactPct(growthPct) }}<small>{{ twrGrowthLabel }}</small></span>
            <span :title="pct(avgMonthlyGrowth)">{{ compactPct(avgMonthlyGrowth) }}<small>{{ translate('复合月均') }}</small></span>
          </template>
          <template v-else>
            <span :title="money(displayedBalance)">
              {{ compactMoney(displayedBalance) }}<small>{{ splitStrategies || splitAccounts ? translate('合计余额') : translate('余额') }}</small>
            </span>
            <span :title="signed(stats.net)">{{ compactSigned(stats.net) }}<small>{{ translate('已平仓净利润') }}</small></span>
          </template>
        </div>
        <p v-if="splitAccounts" class="split-hint">
          {{ translate('每条线从起始资金单独累计该成员账户的已平仓盈亏。点击图表坐标可固定提示并滚动查看，再点图表取消固定。') }}
        </p>
        <p v-else-if="splitStrategies" class="split-hint">
          {{ translate('每条线从起始资金单独累计该策略的已平仓盈亏。点击图表坐标可固定提示并滚动查看，再点图表取消固定。') }}
        </p>
        <Chart
          :option="balanceOption"
          :height="420"
          :pin-tooltip="splitStrategies || splitAccounts"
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
    <div v-if="stats.count" class="bottom-charts">
      <section class="panel">
        <div class="panel-title">
          <h2><PieChart :size="17" />{{ translate('品种分布百分比') }}</h2>
        </div>
        <Chart :option="symbolShareOption" :height="255" />
      </section>
      <section class="panel">
        <div class="panel-title">
          <h2>{{ translate('品种收益') }}</h2>
          <span class="subtle">{{ translate('净利润') }}</span>
        </div>
        <Chart :option="symbolOption" :height="255" />
      </section>
      <section class="panel">
        <div class="panel-title">
          <h2><GitBranch :size="17" />{{ translate('各个品种的多空交易分布') }}</h2>
        </div>
        <Chart :option="symbolSideOption" :height="255" />
      </section>
    </div>
    <MonthlyPnlHeatmap :data="pnlHeatmap" />
  </template>

  </template>
  <div v-else class="panel page-empty">
    {{ translate('暂无交易，请导入数据或调整筛选条件。') }}
  </div>
</template>
