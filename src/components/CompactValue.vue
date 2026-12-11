<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { translate } from '../i18n.ts'

const props = defineProps<{
  compact: string
  full: string
}>()

const expanded = ref(false)
const canToggle = computed(() => Boolean(props.full) && props.compact !== props.full)
const displayText = computed(() => (canToggle.value && expanded.value ? props.full : props.compact))

const tooltipText = computed(() => {
  if (!canToggle.value) return props.full || undefined
  return expanded.value
    ? translate('点击切换为简写（{value}）', { value: props.compact })
    : translate('{full}（点击显示原数）', { full: props.full })
})

watch(() => [props.compact, props.full], () => {
  expanded.value = false
})

function toggle(event: Event) {
  if (!canToggle.value) return
  event.stopPropagation()
  expanded.value = !expanded.value
}
</script>

<template>
  <span
    v-if="canToggle"
    role="button"
    tabindex="0"
    class="compact-toggle"
    :class="{ expanded }"
    :title="tooltipText"
    :aria-pressed="expanded"
    @click="toggle"
    @keydown.enter.prevent="toggle"
    @keydown.space.prevent="toggle"
  >{{ displayText }}</span>
  <span v-else :title="props.full || undefined">{{ props.compact }}</span>
</template>
