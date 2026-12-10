<script setup lang="ts">
import { translate } from "../../i18n.ts"

import { computed } from 'vue'
import { RefreshCw } from 'lucide-vue-next'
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
  canRefreshTerminal,
  busy,
  refreshingTerminal,
  hasNewActivity,
  refreshTerminal,
  money,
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
    title: translate(' · 已筛选 {shown}/{total}', { shown, total }),
  }
})

const groupBadge = computed(() => {
  const agg = groupAggregation.value
  if (!agg) return ''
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
      <span :title="money(initial)">{{ translate('起始资金') }} {{ compactMoney(initial) }}</span>
      <span v-if="countHint" class="strip-filter-hint" :title="countHint.title">{{ countHint.text }}</span>
    </div>
    <div class="account-strip-right">
      <span>{{ rangeText }}</span>
      <button
        v-if="page === 'dashboard' && canRefreshTerminal"
        type="button"
        class="button primary compact-button refresh-history-button"
        :class="{ 'has-new-activity': hasNewActivity }"
        :disabled="busy || refreshingTerminal"
        :title="hasNewActivity ? translate('检测到账户结余或成交变动，点击获取最新交易数据') : translate('从终端获取最新交易数据')"
        @click="refreshTerminal()"
      >
        <RefreshCw :size="14" :class="{ spin: refreshingTerminal }" />
        {{ translate(refreshingTerminal ? '更新中…' : '更新交易数据') }}
        <span v-if="hasNewActivity" class="activity-dot" :aria-label="translate('有新交易')" />
      </button>
    </div>
  </div>
</template>
