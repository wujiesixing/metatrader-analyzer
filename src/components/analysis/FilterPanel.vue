<script setup lang="ts">
import { computed } from 'vue'
import { RefreshCw, RotateCcw } from 'lucide-vue-next'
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
  isGroupView,
  busy,
  refreshingTerminal,
  hasNewActivity,
  refreshTerminal,
} = useTradeWorkspace()

const refreshLabel = computed(() =>
  isGroupView.value ? translate('刷新组内历史') : translate('刷新交易历史'),
)
</script>

<template>
  <div class="filters panel">
    <slot />
    <div class="filter-actions">
      <button
        class="icon-button reset"
        type="button"
        :title="translate(resetLabel)"
        :aria-label="translate(resetLabel)"
        :disabled="resetDisabled"
        @click="emit('reset')"
      >
        <RotateCcw :size="18" />
      </button>
      <button
        v-if="showRefresh && canRefreshTerminal"
        type="button"
        class="button refresh-history-button filter-refresh-button"
        :class="{ 'has-new-activity': hasNewActivity }"
        :disabled="busy || refreshingTerminal"
        :title="hasNewActivity ? translate('检测到账户结余或成交变动，点击同步最新交易历史') : undefined"
        @click="refreshTerminal()"
      >
        <RefreshCw :size="15" :class="{ spin: refreshingTerminal }" />{{ refreshLabel }}
        <span v-if="hasNewActivity" class="activity-dot" :aria-label="translate('有新交易')" />
      </button>
    </div>
  </div>
</template>
