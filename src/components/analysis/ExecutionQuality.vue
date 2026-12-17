<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Gauge } from 'lucide-vue-next'
import { translate } from '../../i18n.ts'
import { useTradeWorkspace } from '../../composables/useTradeWorkspace.ts'
import { executionQuality, type QualityDimension } from '../../lib/analytics/slippage.ts'
import { impactText, slipText, tone } from '../../lib/formatExecution.ts'
import type { PerformanceSplitMode } from '../../composables/useViewPreferences.ts'

const props = defineProps<{ dimension: PerformanceSplitMode }>()
const { filtered, isGroupView, pct, count, compactCount, compactSigned, currency } = useTradeWorkspace()
const split = ref<QualityDimension>('symbol')
watch([() => props.dimension, isGroupView], ([dimension]) => {
  split.value = dimension === 'none' ? 'symbol' : dimension
}, { immediate: true })
const dimensions = computed(() => [
  { key: 'symbol', label: translate('按品种'), title: translate('品种') },
  { key: 'strategy', label: translate('按策略'), title: translate('策略') },
  { key: 'account', label: translate('按账户'), title: translate('账户') },
  { key: 'month', label: translate('按月'), title: translate('平仓月份') },
  { key: 'hour', label: translate('按小时'), title: translate('平仓时段') },
] as const)
const pageSize = 20
const page = ref(1)
const quality = computed(() => executionQuality(filtered.value, split.value))
const summary = computed(() => quality.value.summary)
const rows = computed(() => quality.value.rows.slice((page.value - 1) * pageSize, page.value * pageSize))
const pages = computed(() => Math.ceil(quality.value.rows.length / pageSize))
watch(quality, () => { page.value = 1 })
const outcomes = computed(() => [
  { label: translate('有利滑点'), value: summary.value.favorable, color: 'positive' },
  { label: translate('零滑点'), value: summary.value.flat, color: 'neutral' },
  { label: translate('不利滑点'), value: summary.value.adverse, color: 'negative' },
])
const impact = computed(() => {
  const s = summary.value
  if (s.currency === null) return translate('多币种')
  if (s.currency === currency.value && s.amount !== undefined && Math.abs(s.amount) >= 10000) return compactSigned(s.amount)
  return impactText(s.amount, s.currency)
})
</script>

<template>
  <section class="panel quality-panel">
    <div class="panel-title">
      <h2><Gauge :size="17" />{{ translate('成交质量') }}</h2>
      <div v-if="summary.samples" class="segmented" role="group" :aria-label="translate('滑点统计维度')">
        <template v-for="d in dimensions" :key="d.key">
          <button
            v-if="d.key !== 'account' || isGroupView" type="button"
            :class="{ active: split === d.key }" :aria-pressed="split === d.key" @click="split = d.key"
          >{{ d.label }}</button>
        </template>
      </div>
    </div>
    <p v-if="!summary.samples" class="quality-note">
      {{ translate('当前交易没有可核对的委托价或触发价，无法计算滑点。') }}
    </p>
    <template v-else>
      <div class="quality-stats">
        <div>
          <span>{{ translate('可计算交易') }}</span>
          <b>{{ pct(summary.trades / filtered.length * 100) }}</b>
          <small>{{ translate('{valid} / {total} 笔', { valid: compactCount(summary.trades), total: compactCount(filtered.length) }) }}</small>
        </div>
        <div v-for="item in outcomes" :key="item.color">
          <span>{{ item.label }}</span>
          <b :class="item.color">{{ pct(item.value / summary.samples * 100) }}</b>
          <small>{{ translate('{n} 次成交', { n: compactCount(item.value) }) }}</small>
        </div>
        <div>
          <span>{{ translate('估算净影响') }}</span>
          <b :class="tone(summary.amount)" :title="impactText(summary.amount, summary.currency)">{{ impact }}</b>
          <small>{{ summary.currency === null ? translate('不同币种不合计') :
            translate('{n} 次可估算', { n: compactCount(summary.priced) }) }}</small>
        </div>
      </div>
      <div class="quality-bar" aria-hidden="true">
        <span v-for="item in outcomes" :key="item.color" :class="item.color" :style="{ flex: item.value }" />
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th v-if="split !== 'symbol'">{{ dimensions.find((d) => d.key === split)?.title }}</th>
              <th>{{ translate('品种') }}</th>
              <th class="numeric">{{ translate('开仓 / 平仓样本') }}</th>
              <th class="numeric">{{ translate('平均开仓滑点') }}</th>
              <th class="numeric">{{ translate('平均平仓滑点') }}</th>
              <th class="numeric">{{ translate('最大不利滑点') }}</th>
              <th class="numeric">{{ translate('有利 / 不利占比') }}</th>
              <th class="numeric">{{ translate('估算净影响') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in rows" :key="r.key">
              <td v-if="split !== 'symbol'">{{ ['未分配', '未知'].includes(r.label) ? translate(r.label) : r.label }}</td>
              <td><b>{{ r.symbol }}</b></td>
              <td class="numeric" :data-label="translate('开仓 / 平仓样本')">{{ count(r.openings) }} / {{ count(r.closings) }}</td>
              <td class="numeric" :data-label="translate('平均开仓滑点')" :class="tone(r.avgOpen)">{{ slipText(r.avgOpen, r.point) }}</td>
              <td class="numeric" :data-label="translate('平均平仓滑点')" :class="tone(r.avgClose)">{{ slipText(r.avgClose, r.point) }}</td>
              <td class="numeric" :data-label="translate('最大不利滑点')" :class="tone(r.worst)">{{ slipText(r.worst, r.point) }}</td>
              <td class="numeric" :data-label="translate('有利 / 不利占比')">{{ pct(r.favorable / r.samples * 100) }} / {{ pct(r.adverse / r.samples * 100) }}</td>
              <td class="numeric" :data-label="translate('估算净影响')" :class="tone(r.amount)" :title="translate('{n} 次可估算', { n: count(r.priced) })">
                {{ r.currency === null ? translate('多币种') : impactText(r.amount, r.currency) }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-if="pages > 1" class="pagination">
        <span>{{ page }} / {{ pages }}</span>
        <div>
          <button class="button" :disabled="page === 1" @click="page--">{{ translate('上一页') }}</button>
          <button class="button" :disabled="page >= pages" @click="page++">{{ translate('下一页') }}</button>
        </div>
      </div>
      <p class="quality-note">
        {{ translate('每笔交易的开仓、平仓分别计一次，分批成交按手数加权。缺少参考价的一侧不参与统计。不同品种分列，点大小不一致或未知时显示价差。') }}
        {{ translate('金额按同步时的跳动价值估算，已反映在实际成交价中，不再计入盈亏。') }}
      </p>
    </template>
  </section>
</template>

<style scoped>
.quality-panel {
  margin-top: 20px;
  font-variant-numeric: tabular-nums;
}
.panel-title, .segmented { flex-wrap: wrap; }
.quality-stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(140px, 100%), 1fr));
  padding: 4px 21px 0;
  gap: 16px;
}
.quality-stats > div {
  display: grid;
  gap: 5px;
  min-width: 0;
  align-content: start;
}
.quality-stats span, .quality-note { color: var(--muted); font-size: 12px; }
.quality-stats b { font-size: 20px; letter-spacing: -0.02em; overflow-wrap: anywhere; }
.quality-stats small { color: var(--muted); font-size: 11px; }
.quality-bar {
  display: flex;
  height: 5px;
  margin: 17px 21px 20px;
  border-radius: 5px;
  overflow: hidden;
}
.quality-bar span { background: currentColor; }
.quality-bar .neutral { color: #647893; }
.quality-note { margin: 0; padding: 12px 21px 16px; line-height: 1.7; }
.panel-title + .quality-note { padding-top: 0; }
@media (max-width: 600px) {
  .quality-stats { grid-template-columns: 1fr 1fr; padding-inline: 16px; }
  .quality-stats > div:last-child { grid-column: 1 / -1; }
  .quality-bar { margin-inline: 16px; }
  .quality-note { padding-inline: 16px; }
  .segmented button { padding: 5px 8px; font-size: 11px; }
  table, tbody { display: block; }
  thead { position: absolute; clip-path: inset(50%); width: 1px; height: 1px; overflow: hidden; }
  tbody tr {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
    padding: 14px 16px;
    border-top: 1px solid var(--border);
  }
  td {
    border: 0;
    padding: 0;
    font-size: 12px;
    white-space: normal;
    overflow-wrap: anywhere;
    text-align: left;
  }
  td:not(.numeric) { grid-column: 1 / -1; font-size: 13px; }
  td.numeric { text-align: left; }
  td.numeric ~ td.numeric:not(:last-child) { order: 1; }
  td[data-label]::before {
    content: attr(data-label);
    display: block;
    color: var(--muted);
    font-size: 11px;
    font-weight: 400;
    margin-bottom: 3px;
  }
}
</style>
