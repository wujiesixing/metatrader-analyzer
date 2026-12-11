<script setup lang="ts">
import { translate } from "../../i18n.ts"

import { computed } from 'vue'
import CompactValue from '../CompactValue.vue'
import { useTradeWorkspace } from '../../composables/useTradeWorkspace.ts'

const {
  trades,
  activeTrades,
  page,
  initial,
  currency,
  account,
  isGroupView,
  groupAggregation,
  narrowMoney,
  count,
  compactMoney,
  compactCount,
} = useTradeWorkspace()

/** 绩效分析 / 交易明细：日期范围跟随当前筛选结果 */
const stripTrades = computed(() =>
  ['analysis', 'trades'].includes(page.value)
    ? activeTrades.value
    : trades.value,
)

const rangeText = computed(() => {
  const list = stripTrades.value
  let min = ''
  let max = ''
  for (let i = 0; i < list.length; i++) {
    const day = list[i].time.slice(0, 10)
    if (!min || day < min) min = day
    if (!max || day > max) max = day
  }
  return translate('{from} 至 {to}', {
    from: min || '—',
    to: max || '—',
  })
})

const countHint = computed(() => {
  const shown = stripTrades.value.length
  const total = trades.value.length
  if (!['analysis', 'trades'].includes(page.value) || shown === total) return null
  return {
    text: translate(' · 已筛选 {shown}/{total}', { shown: compactCount(shown), total: compactCount(total) }),
    full: translate(' · 已筛选 {shown}/{total}', { shown: count(shown), total: count(total) }),
  }
})

const groupBadge = computed(() => {
  const agg = groupAggregation.value
  if (!agg) return ''
  if (agg.linkedCount === 0) {
    return translate('{total} 份报告', { total: agg.members.length })
  }
  return translate('{total} 个账户 · {synced} 个已同步历史', {
    total: agg.members.length,
    synced: agg.historySyncedCount,
  })
})
</script>

<template>
  <div class="account-strip">
    <div>
      <span class="status-dot" /><b>{{ account && account !== '本地账户' ? account : translate('未命名数据') }}</b>
      <span v-if="isGroupView" class="tag">{{ translate('账户组') }}</span>
      <span v-if="groupAggregation?.mixedCurrency" class="tag warn-tag" :title="groupAggregation.currencies.join(' / ')">
        {{ translate('多币种') }}
      </span>
      <span v-else class="tag">{{ currency }}</span>
      <span v-if="groupBadge" class="subtle">{{ groupBadge }}</span>
      <span>{{ translate('起始资金') }} <CompactValue :compact="compactMoney(initial)" :full="narrowMoney(initial)" /></span>
      <span v-if="countHint" class="strip-filter-hint">
        <CompactValue :compact="countHint.text" :full="countHint.full" />
      </span>
    </div>
    <span>{{ rangeText }}</span>
  </div>
</template>
