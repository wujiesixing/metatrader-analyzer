<script setup lang="ts">
import { translate } from '../../i18n.ts'
import { useTradeWorkspace } from '../../composables/useTradeWorkspace.ts'

withDefaults(defineProps<{
  resetLabel?: string
  resetDisabled?: boolean
  showRefresh?: boolean
}>(), { resetLabel: '清除筛选', showRefresh: true })
const emit = defineEmits<{ reset: [] }>()

const {
  canRefreshTerminal,
  busy,
  refreshingTerminal,
  hasNewActivity,
  refreshTerminal,
} = useTradeWorkspace()
</script>

<template>
  <div class="filters panel">
    <slot />
    <div class="filter-actions">
      <button
        class="button filter-action-btn"
        type="button"
        :title="translate(resetLabel)"
        :aria-label="translate(resetLabel)"
        :disabled="resetDisabled"
        @click="emit('reset')"
      >
        {{ translate('重置') }}
      </button>
      <button
        v-if="showRefresh && canRefreshTerminal"
        type="button"
        class="button primary filter-action-btn refresh-history-button"
        :class="{ 'has-new-activity': hasNewActivity }"
        :disabled="busy || refreshingTerminal"
        :title="hasNewActivity ? translate('检测到账户结余或成交变动，点击获取最新交易数据') : translate('从终端获取最新交易数据')"
        @click="refreshTerminal()"
      >
        {{ translate(refreshingTerminal ? '查询中…' : '查询') }}
        <span v-if="hasNewActivity" class="activity-dot" :aria-label="translate('有新交易')" />
      </button>
    </div>
  </div>
</template>
