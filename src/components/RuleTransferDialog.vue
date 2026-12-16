<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ArrowRightLeft, Copy, X } from 'lucide-vue-next'
import { translate } from '../i18n.ts'
import type { StrategyRule } from '../types/trading.ts'
import { canCopyRule } from '../composables/useAccountLibrary.ts'
import { useTradeWorkspace } from '../composables/useTradeWorkspace.ts'
import AppSelect from './AppSelect.vue'

const props = defineProps<{
  sourceId: string
  sourceLabel: string
  rule: StrategyRule
}>()
const emit = defineEmits<{ close: [] }>()
const { accountOptions, busy, ruleTransferProblem, transferRule } = useTradeWorkspace()
const dialog = ref<HTMLElement>()
const target = ref('')
const error = ref('')
const saving = ref(false)
const sections = { groups: '账户组', accounts: '连接账户', reports: '导入的报告' }
const destinations = computed(() => [
  ...(props.sourceId === 'global' ? [] : [{ value: 'global', label: translate('全局通用') }]),
  ...accountOptions.value.filter((item) => item.id !== props.sourceId).map((item) => ({
    value: item.id, label: item.name, detail: item.detail, section: translate(sections[item.section]),
  })),
])
const canCopy = computed(() => canCopyRule(props.sourceId, target.value))
const problem = computed(() => target.value ? ruleTransferProblem(props.sourceId, target.value, props.rule) : '')
const disabled = computed(() => !target.value || !!problem.value || saving.value || busy.value)
const hint = computed(() => {
  if (!destinations.value.length) return translate('请先连接账户、导入报告或创建分组。')
  if (!target.value) return ''
  if (props.sourceId === 'global') return translate('移动后，该规则不再全局生效。')
  if (target.value === 'global') return translate('移动后，原规则将改为全局生效。')
  return translate('复制会保留原规则，移动会移除原规则。')
})

let previousFocus: HTMLElement | null
onMounted(() => {
  previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  dialog.value?.querySelector<HTMLButtonElement>('.app-select-trigger:not(:disabled)')?.focus()
  if (!dialog.value?.contains(document.activeElement)) dialog.value?.focus()
})
onBeforeUnmount(() => previousFocus?.focus({ preventScroll: true }))

function close() {
  if (!saving.value) emit('close')
}
async function submit(mode: 'copy' | 'move') {
  if (disabled.value || (mode === 'copy' && !canCopy.value)) return
  saving.value = true
  error.value = await transferRule(props.sourceId, target.value, props.rule, mode)
  saving.value = false
  if (!error.value) close()
}
</script>

<template>
  <div class="modal-overlay" @click.self="close" @keydown.esc.prevent="close">
    <section
      ref="dialog" class="modal rule-transfer-dialog" role="dialog" aria-modal="true"
      aria-labelledby="rule-transfer-title" data-select-boundary tabindex="-1"
    >
      <button class="modal-close icon-button" type="button" :disabled="saving" :aria-label="translate('取消')" @click="close">
        <X :size="18" />
      </button>
      <h2 id="rule-transfer-title">{{ translate('更改规则作用域') }}</h2>
      <div class="rule-transfer-summary">
        <strong>{{ rule.name }}</strong>
        <span class="subtle">{{ translate('来自「{source}」', { source: sourceLabel }) }}</span>
      </div>
      <AppSelect
        :model-value="target" :label="translate('目标作用域')" :options="destinations"
        :disabled="saving || !destinations.length" :searchable="destinations.length > 4"
        placeholder="请选择目标" search-placeholder="搜索分组、账户或服务器"
        @update:model-value="target = String($event); error = ''"
      />
      <p v-if="problem || error" role="alert" class="error">{{ problem || error }}</p>
      <p v-else-if="hint" class="subtle" aria-live="polite">{{ hint }}</p>
      <div class="rule-transfer-actions">
        <button type="button" class="button" :disabled="saving" @click="close">{{ translate('取消') }}</button>
        <button type="button" class="button" :class="{ primary: !canCopy }" :disabled="disabled" @click="submit('move')">
          <ArrowRightLeft :size="15" />{{ translate('移动') }}
        </button>
        <button v-if="canCopy" type="button" class="button primary" :disabled="disabled" @click="submit('copy')">
          <Copy :size="15" />{{ translate('复制') }}
        </button>
      </div>
    </section>
  </div>
</template>
