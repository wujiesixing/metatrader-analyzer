<script setup lang="ts">
import { RotateCcw } from 'lucide-vue-next'
import { translate } from '../../i18n.ts'

withDefaults(defineProps<{
  resetLabel?: string
  resetDisabled?: boolean
}>(), { resetLabel: '清除筛选' })
const emit = defineEmits<{ reset: [] }>()
</script>

<template>
  <div class="filters panel">
    <slot />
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
  </div>
</template>
