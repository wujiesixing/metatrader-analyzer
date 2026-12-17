<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import { ChevronDown } from 'lucide-vue-next'
import { translate } from '../i18n.ts'
import { useDropdown } from '../composables/useDropdown.ts'
import { useTradeWorkspace } from '../composables/useTradeWorkspace.ts'
import { useCommentPicker } from '../composables/useCommentPicker.ts'
import { ruleConditionCount } from '../lib/analytics/strategyRules.ts'
import RulePatternTag from './RulePatternTag.vue'

defineProps<{ disabled?: boolean }>()
const prefixes = defineModel<string[]>('prefixes', { required: true })
const suffixes = defineModel<string[]>('suffixes', { required: true })
const exactMatches = defineModel<string[]>('exactMatches', { required: true })
const label = computed(() => translate('匹配条件'))
const placeholder = computed(() => translate('搜索备注或输入前缀、后缀'))
const { open, root, trigger, panel, search: searchEl, nativePopover, toggle, closeAndFocus, onFocusOut, onKeydown } = useDropdown(() => 360)
const id = useId()
const options = ref<HTMLElement | null>(null)

const { ruleCommentCounts, claimedComments, ruleLabel } = useTradeWorkspace()
const {
  query, resetSearch, affixes, filtered, remaining, showMore,
  selectedExact, allFilteredSelected, toggleOne, toggleAllFiltered,
} = useCommentPicker(
  ruleCommentCounts,
  { prefixes, suffixes, exactMatches },
  claimedComments,
)
const conditions = computed(() => ({ prefixes: prefixes.value, suffixes: suffixes.value, exactMatches: exactMatches.value }))
const count = computed(() => ruleConditionCount(conditions.value))
const commentCount = computed(() => {
  const shown = filtered.value.length
  return translate('{count} 条备注', { count: remaining.value ? shown + ' / ' + (shown + remaining.value) : shown })
})
const summary = computed(() => {
  if (!count.value) return placeholder.value
  if (count.value > 1) return translate('已选 {count} 条', { count: count.value })
  return ruleLabel(conditions.value)
})

function onSearchEnter(event: KeyboardEvent) {
  if (event.isComposing) return
  // Searching alone does not choose a match type or submit the surrounding form.
  event.preventDefault()
  options.value?.querySelector<HTMLInputElement>('input:not(:disabled)')?.focus()
}

watch(query, () => {
  if (options.value) options.value.scrollTop = 0
})
watch(open, (visible) => {
  if (!visible) resetSearch()
})
</script>

<template>
  <div
    ref="root"
    class="comment-picker app-select"
    :class="{ open }"
    @focusout="onFocusOut"
    @keydown="onKeydown"
  >
    <label class="app-select-label">{{ label }}</label>
    <button
      ref="trigger"
      type="button"
      class="app-select-trigger"
      :disabled="disabled"
      :aria-expanded="open"
      :aria-controls="id"
      :aria-label="`${label} · ${summary}`"
      @click="toggle"
    >
      <span class="comment-picker-text" :class="{ placeholder: !count }" :title="summary">{{ summary }}</span>
      <ChevronDown :size="14" class="app-select-chevron" />
    </button>
    <Teleport to="body" :disabled="nativePopover">
      <div
        v-if="open"
        ref="panel"
        :id="id"
        :popover="nativePopover ? 'manual' : undefined"
        class="app-select-panel comment-picker-panel"
        role="group"
        :aria-label="label"
        @focusout.stop="onFocusOut"
        @keydown="onKeydown"
      >
        <div class="comment-picker-head">
          <div class="comment-picker-search">
            <input
              ref="searchEl"
              v-model="query"
              class="control-input"
              type="search"
              :placeholder="placeholder"
              :aria-label="placeholder"
              @keydown.enter="onSearchEnter"
            />
          </div>
          <div class="comment-picker-actions">
            <button
              type="button"
              class="comment-picker-select-all"
              :disabled="!filtered.length"
              @click="toggleAllFiltered"
            >
              {{ allFilteredSelected ? translate('取消全选') : translate('全选所示备注') }}
            </button>
            <span class="subtle">{{ commentCount }}</span>
          </div>
        </div>
        <div ref="options" class="comment-picker-options">
          <small class="comment-picker-hint subtle">{{ translate('任一条件匹配即可，区分大小写。前缀和后缀保留空格。') }}</small>
          <label
            v-for="item in affixes"
            :key="item.field + ':' + item.value"
            class="app-select-option custom-pattern-option"
            :class="{ active: item.checked, disabled: item.disabled }"
          >
            <input
              type="checkbox"
              :checked="item.checked"
              :disabled="item.disabled"
              @change="toggleOne(item.field, item.value)"
            />
            <RulePatternTag :field="item.field" :value="item.value" />
            <span class="comment-picker-count">
              {{ item.disabled ? translate('已占用') : item.count
                ? translate('{remarks} 条 · {count} 笔', { remarks: item.remarks, count: item.count })
                : translate('暂无匹配') }}
            </span>
          </label>
          <label
            v-for="item in filtered"
            :key="'exact:' + item.value"
            class="app-select-option"
            :class="{ active: selectedExact.has(item.value) }"
          >
            <input
              type="checkbox"
              :checked="selectedExact.has(item.value)"
              @change="toggleOne('exactMatches', item.value)"
            />
            <span class="comment-picker-text" :title="item.value">{{ item.value }}</span>
            <span class="comment-picker-count">{{ item.count }}</span>
          </label>
          <button v-if="remaining" type="button" class="comment-picker-select-all comment-picker-more" @click="showMore">
            {{ translate('显示更多') }}
          </button>
          <p v-if="!filtered.length && !affixes.length" class="comment-picker-empty">
            {{ translate('暂无可用备注，可直接输入匹配内容。') }}
          </p>
        </div>
        <div class="comment-picker-foot">
          <button type="button" class="app-select-done" @click="closeAndFocus">
            {{ translate('完成') }}
          </button>
        </div>
      </div>
    </Teleport>
  </div>
</template>
