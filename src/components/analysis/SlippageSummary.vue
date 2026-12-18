<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Download, Gauge, Search } from 'lucide-vue-next'
import { translate } from '../../i18n.ts'
import { useTradeWorkspace } from '../../composables/useTradeWorkspace.ts'
import { useTableSort } from '../../composables/useTableSort.ts'
import { selectSlippageRows, slippageLabel, type SlippageSortKey } from '../../composables/slippageTable.ts'
import { summarizeSlippage, type SlippageDimension } from '../../lib/analytics/slippage.ts'
import { impactText, slipText, tone } from '../../lib/formatSlippage.ts'
import type { KpiItem } from '../../types/trading.ts'
import CompactValue from '../CompactValue.vue'
import SortableTh from '../SortableTh.vue'
import KpiGrid from './KpiGrid.vue'

const { filtered, filters, isGroupView, pct, count, compactCount, compactNum, exportSlippage } = useTradeWorkspace()
const split = ref<SlippageDimension>('symbol')
const side = computed(() => filters.value.slippageSide)
const dimensions = [
  { key: 'symbol', label: '按品种', title: '品种', search: '搜索品种' },
  { key: 'strategy', label: '按策略', title: '策略', search: '搜索策略或品种' },
  { key: 'account', label: '按账户', title: '账户', search: '搜索账户或品种' },
  { key: 'month', label: '按月', title: '平仓月份', search: '搜索月份或品种' },
  { key: 'hour', label: '按小时', title: '平仓时段', search: '搜索时段或品种' },
] as const
const dimension = computed(() => dimensions.find(d => d.key === split.value)!)
const stats = computed(() => summarizeSlippage(filtered.value, split.value, side.value))
const summary = computed(() => stats.value.summary)
const amountColumns = [
  { key: 'favorableAmount', title: '估算有利金额' },
  { key: 'adverseAmount', title: '估算不利金额' },
  { key: 'amount', title: '估算净影响' },
] as const
function sampleCount(n: number, format: typeof count) {
  return n === 1 ? translate('1 个样本') : translate('{n} 个样本', { n: format(n) })
}
const kpis = computed<KpiItem[]>(() => {
  const s = summary.value
  const coverage = (label: string, valid: number, total: number): KpiItem => {
    const ratio = (format: typeof count) => `${format(valid)} / ${sampleCount(total, format)}`
    return {
      label: translate(label), color: 'blue', value: total ? pct(valid / total * 100) : '—',
      detail: ratio(compactCount), fullDetail: ratio(count),
    }
  }
  const outcome = (label: string, samples: number, color: KpiItem['color']): KpiItem => ({
    label: translate(label), color,
    value: s.samples ? pct(samples / s.samples * 100) : '—',
    detail: sampleCount(samples, compactCount),
    fullDetail: sampleCount(samples, count),
  })
  const amounts = amountColumns.map(({ key, title }): KpiItem => {
    const value = s[key]
    const samples = key === 'amount' ? s.priced : key === 'favorableAmount' ? s.favorablePriced : s.adversePriced
    const fullValue = s.currency === null ? translate('多币种') : impactText(value, s.currency)
    const detail = (format: typeof count) => s.currency === null
      ? translate('不同币种不合计') : translate('{n} 次可估算', { n: format(samples) })
    return {
      label: translate(title), color: !value ? 'blue' : value > 0 ? 'green' : 'red',
      value: s.currency && value !== undefined && Math.abs(value) >= 10000
        ? (value > 0 ? '+' : '') + compactNum(value) + ' ' + s.currency : fullValue,
      fullValue, detail: detail(compactCount), fullDetail: detail(count),
    }
  })
  return [
    coverage('滑点覆盖率', s.samples, s.possibleSamples),
    outcome('有利滑点', s.favorable, 'green'),
    outcome('零滑点', s.flat, 'blue'),
    outcome('不利滑点', s.adverse, 'red'),
    coverage('金额覆盖率', s.priced, s.samples),
    ...amounts,
  ]
})

type Column = { key: SlippageSortKey; title: string }
const columns = computed(() => {
  const list: Column[] = []
  if (split.value !== 'symbol') list.push({ key: 'label', title: dimension.value.title })
  list.push({ key: 'symbol', title: '品种' })
  if (side.value !== 'close') list.push({ key: 'openings', title: '开仓样本' })
  if (side.value !== 'open') list.push({ key: 'closings', title: '平仓样本' })
  if (side.value === 'both') list.push({ key: 'avg', title: '平均滑点' })
  if (side.value !== 'close') list.push({ key: 'avgOpen', title: '平均开仓滑点' })
  if (side.value !== 'open') list.push({ key: 'avgClose', title: '平均平仓滑点' })
  list.push(
    { key: 'worst', title: '最大不利滑点' },
    { key: 'favorable', title: '有利占比' },
    { key: 'flat', title: '零滑点占比' },
    { key: 'adverse', title: '不利占比' },
    { key: 'priced', title: '可估算样本' },
    { key: 'amountCoverage', title: '金额覆盖率' },
    ...amountColumns,
  )
  return list
})

const search = ref('')
const page = ref(1)
const pageSize = 20
const { sortKey, sortDir, toggleSort } = useTableSort<SlippageSortKey>()
const rows = computed(() => selectSlippageRows(stats.value.rows, search.value, sortKey.value, sortDir.value))
const pages = computed(() => Math.max(1, Math.ceil(rows.value.length / pageSize)))
const pagedRows = computed(() => rows.value.slice((page.value - 1) * pageSize, page.value * pageSize))
watch(split, () => { search.value = '' })
watch([split, side], () => {
  sortKey.value = null
  sortDir.value = null
})
watch([stats, search, sortKey, sortDir], () => { page.value = 1 })
const emptyText = computed(() => {
  if (!filtered.value.length) return translate('没有符合筛选条件的平仓交易。')
  if (summary.value.samples) return translate('没有匹配的滑点记录。')
  return translate(side.value === 'both' ? '当前交易没有可核对的委托价或触发价，无法计算滑点。' : '当前筛选范围内没有可计算的滑点。')
})
</script>

<template>
  <KpiGrid class="slippage-kpis" :items="kpis" />

  <section class="panel strategy-perf-panel slippage-panel">
    <div class="panel-title">
      <h2>
        <Gauge :size="17" />{{ translate('滑点明细') }}
        <span class="count"><CompactValue :compact="compactCount(rows.length)" :full="count(rows.length)" /></span>
      </h2>
      <div class="table-actions">
        <div class="search">
          <Search :size="16" />
          <input v-model="search" type="search" :aria-label="translate(dimension.search)" :placeholder="translate(dimension.search)" />
        </div>
        <button class="button" type="button" :disabled="!rows.length" @click="exportSlippage(rows, split, side)">
          <Download :size="15" />{{ translate('导出结果') }}
        </button>
      </div>
      <div class="segmented" role="group" :aria-label="translate('滑点统计维度')">
        <template v-for="d in dimensions" :key="d.key">
          <button
            v-if="d.key !== 'account' || isGroupView" type="button"
            :class="{ active: split === d.key }" :aria-pressed="split === d.key" @click="split = d.key"
          >{{ translate(d.label) }}</button>
        </template>
      </div>
    </div>
    <div class="table-wrap">
      <table class="strategy-list-table">
        <thead>
          <tr>
            <SortableTh
              v-for="col in columns" :key="col.key" :label="translate(col.title)"
              :active="sortKey === col.key" :dir="sortDir" :numeric="col.key !== 'label' && col.key !== 'symbol'"
              :title="amountColumns.some(a => a.key === col.key) ? translate('按交易币种分别排序')
                : ['avg', 'avgOpen', 'avgClose', 'worst'].includes(col.key) ? translate('按点和价差分别排序') : undefined"
              @sort="toggleSort(col.key, ['label', 'symbol', 'worst', 'adverseAmount'].includes(col.key) ? 'asc' : 'desc')"
            />
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in pagedRows" :key="r.key">
            <td v-if="split !== 'symbol'" :title="slippageLabel(r.label)"><span class="strategy-list-name">{{ slippageLabel(r.label) }}</span></td>
            <td :title="r.symbol"><span class="strategy-list-name">{{ r.symbol }}</span></td>
            <td v-if="side !== 'close'" class="numeric">{{ count(r.openings) }}</td>
            <td v-if="side !== 'open'" class="numeric">{{ count(r.closings) }}</td>
            <td v-if="side === 'both'" class="numeric" :class="tone(r.avg)">{{ slipText(r.avg, r.point) }}</td>
            <td v-if="side !== 'close'" class="numeric" :class="tone(r.avgOpen)">{{ slipText(r.avgOpen, r.point) }}</td>
            <td v-if="side !== 'open'" class="numeric" :class="tone(r.avgClose)">{{ slipText(r.avgClose, r.point) }}</td>
            <td class="numeric" :class="tone(r.worst)">{{ slipText(r.worst, r.point) }}</td>
            <td class="numeric">{{ pct(r.favorable / r.samples * 100) }}</td>
            <td class="numeric">{{ pct(r.flat / r.samples * 100) }}</td>
            <td class="numeric">{{ pct(r.adverse / r.samples * 100) }}</td>
            <td class="numeric">{{ count(r.priced) }}</td>
            <td class="numeric">{{ pct(r.priced / r.samples * 100) }}</td>
            <td v-for="{ key } in amountColumns" :key="key" class="numeric" :class="tone(r[key])">
              {{ r.currency === null ? translate('多币种') : impactText(r[key], r.currency) }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-if="!rows.length" class="table-empty">{{ emptyText }}</p>
    <div v-if="pages > 1" class="pagination">
      <span>{{ translate('{count} 行 · 每页 {pageSize} 行', { count: count(rows.length), pageSize }) }}</span>
      <div>
        <button class="button" :disabled="page === 1" @click="page--">{{ translate('上一页') }}</button>
        <span>{{ page }} / {{ pages }}</span>
        <button class="button" :disabled="page >= pages" @click="page++">{{ translate('下一页') }}</button>
      </div>
    </div>
    <p class="slippage-note">
      {{ translate('开仓、平仓各算一个样本。滑点覆盖率按所选范围内的全部样本计算，金额覆盖率按可计算滑点的样本计算。') }}
      {{ translate('分批成交按手数加权。MT5 桥接的止损、止盈以平仓订单指定价为参考。缺少可靠参考价时不计滑点。') }}
      {{ translate('金额按同步时的跳动价值估算，已反映在实际成交价中，不再计入盈亏。') }}
    </p>
  </section>
</template>

<style scoped>
.kpi-grid.slippage-kpis {
  grid-template-columns: repeat(4, minmax(0, 1fr));
}
.slippage-panel .panel-title { flex-wrap: wrap; justify-content: flex-end; }
.slippage-panel h2 { margin-right: auto; }
.slippage-panel .segmented { max-width: 100%; flex-wrap: wrap; }
.slippage-panel .segmented button { flex: 1 0 auto; }
.slippage-panel .table-actions, .slippage-panel .search { min-width: 0; }
.slippage-panel .search input { min-width: 0; }
.slippage-note { margin: 0; padding: 14px 21px 16px; color: var(--muted); font-size: 12px; line-height: 1.7; }
.slippage-panel th, .slippage-panel td { padding-inline: 12px; }
.slippage-panel :deep(th:first-child), .slippage-panel td:first-child {
  position: sticky;
  left: 0;
  max-width: min(18rem, 43vw);
  overflow: hidden;
  text-overflow: ellipsis;
  background-color: var(--panel);
  box-shadow: 1px 0 var(--border);
  z-index: 1;
}
.slippage-panel :deep(th:first-child) { background-color: #1b2332; }
@media (max-width: 720px) {
  .kpi-grid.slippage-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .slippage-panel .segmented, .slippage-panel .table-actions { width: 100%; }
  .slippage-panel .segmented button { padding-inline: 6px; }
  .slippage-panel .search { flex: 1; }
  .slippage-panel .search input { width: 100%; }
}
@media (max-width: 420px) {
  .slippage-panel .search { flex-basis: 100%; }
  .slippage-panel .table-actions .button { width: 100%; }
}
@media (max-width: 360px) {
  .slippage-panel th, .slippage-panel td { padding-inline: 6px; }
}
</style>
