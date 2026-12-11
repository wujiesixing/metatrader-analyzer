<script setup lang="ts">
import { translate } from "../i18n.ts"

import { computed, ref, useId } from 'vue'
import { ChevronDown } from 'lucide-vue-next'
import { useDropdown } from '../composables/useDropdown.ts'
import { useTradeWorkspace } from '../composables/useTradeWorkspace.ts'

const props = withDefaults(
  defineProps<{
    modelValue: string[]
    label?: string
    placeholder?: string
    /** 已占用、应从列表中隐藏的备注 */
    exclude?: ReadonlySet<string> | string[]
    /** 备注来源作用域：当前账户/组，或全部已保存账户（用于全局规则）。 */
    scope?: 'current' | 'global'
  }>(),
  {
    label: '备注前缀',
    placeholder: '输入关键字检索或自定义前缀',
    exclude: () => [],
    scope: 'current',
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: string[]]
}>()

const { trades, allCommentCounts } = useTradeWorkspace()
const query = ref('')
const { open, root, trigger, panel, search: searchEl, nativePopover, closeAndFocus, onFocusOut, onKeydown } = useDropdown()
const id = useId()

const excludeSet = computed(() => {
  if (props.exclude instanceof Set) return props.exclude
  return new Set(props.exclude)
})

const allComments = computed(() => {
  if (props.scope === 'global') return allCommentCounts.value
  const map = new Map<string, number>()
  for (const t of trades.value) {
    const c = (t.comment || '').trim()
    if (!c) continue
    map.set(c, (map.get(c) || 0) + 1)
  }
  return [...map.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
})

const knownSet = computed(() => new Set(allComments.value.map((item) => item.value)))

/** 已选中但并非现成完整备注的自定义前缀，保留回显便于取消。 */
const selectedCustomPrefixes = computed(() =>
  props.modelValue
    .filter((prefix) => !knownSet.value.has(prefix))
    .map((prefix) => prefixStats(prefix)),
)

function prefixStats(prefix: string) {
  let remarks = 0
  let count = 0
  for (const item of allComments.value) {
    if (item.value.startsWith(prefix)) {
      remarks++
      count += item.count
    }
  }
  return { value: prefix, remarks, count }
}

const customCandidate = computed(() => {
  const trimmed = query.value.trim()
  if (!trimmed || knownSet.value.has(trimmed) || props.modelValue.includes(trimmed) || excludeSet.value.has(trimmed)) {
    return null
  }
  return prefixStats(trimmed)
})

const available = computed(() =>
  allComments.value.filter(
    (c) =>
      !excludeSet.value.has(c.value) || props.modelValue.includes(c.value),
  ),
)

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  const list = q
    ? available.value.filter((c) => c.value.toLowerCase().includes(q))
    : available.value
  return list.slice(0, 80)
})

const allFilteredSelected = computed(
  () =>
    filtered.value.length > 0 &&
    filtered.value.every((c) => props.modelValue.includes(c.value)),
)

const summary = computed(() => {
  if (!props.modelValue.length) return translate(props.placeholder)
  if (props.modelValue.length === 1) return props.modelValue[0]
  return translate('已选 {count} 条前缀', { count: props.modelValue.length })
})

function toggleOne(value: string) {
  const next = props.modelValue.includes(value)
    ? props.modelValue.filter((v) => v !== value)
    : [...props.modelValue, value]
  emit('update:modelValue', next)
}

function addCustomPrefix(value: string) {
  if (!props.modelValue.includes(value)) {
    emit('update:modelValue', [...props.modelValue, value])
  }
  query.value = ''
}

function toggleAllFiltered() {
  const values = filtered.value.map((c) => c.value)
  if (allFilteredSelected.value) {
    emit(
      'update:modelValue',
      props.modelValue.filter((v) => !values.includes(v)),
    )
  } else {
    emit('update:modelValue', [...new Set([...props.modelValue, ...values])])
  }
}
</script>

<template>
  <div
    ref="root"
    class="comment-picker app-select"
    :class="{ open }"
    @focusout="onFocusOut"
    @keydown="onKeydown"
  >
    <label v-if="label" class="app-select-label">{{ translate(label) }}</label>
    <button
      ref="trigger"
      type="button"
      class="app-select-trigger"
      :aria-expanded="open"
      :aria-controls="id"
      :aria-label="`${translate(label)} · ${summary}`"
      @click="open = !open"
    >
      <span :class="{ placeholder: !modelValue.length }">{{ summary }}</span>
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
        :aria-label="translate(label)"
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
              :placeholder="translate(placeholder)"
              :aria-label="translate(placeholder)"
              @keydown.enter.prevent="customCandidate ? addCustomPrefix(customCandidate.value) : undefined"
            />
          </div>
          <div class="comment-picker-actions">
            <button
              type="button"
              class="comment-picker-select-all"
              :disabled="!filtered.length"
              @click="toggleAllFiltered"
            >
              {{ allFilteredSelected ? translate('取消全选') : translate('全选当前结果') }}
            </button>
            <span class="subtle">{{ translate('{count} 条备注', { count: filtered.length }) }}</span>
          </div>
        </div>
        <div class="comment-picker-options">
          <label
            v-if="customCandidate"
            class="app-select-option custom-prefix-option"
          >
            <input
              type="checkbox"
              :checked="false"
              @change="addCustomPrefix(customCandidate.value)"
            />
            <span class="comment-picker-text" :title="customCandidate.value">
              {{ translate('使用自定义前缀「{prefix}」', { prefix: customCandidate.value }) }}
            </span>
            <span class="comment-picker-count">
              {{ customCandidate.count
                ? translate('{remarks} 条 · {count} 笔', { remarks: customCandidate.remarks, count: customCandidate.count })
                : translate('预设前缀') }}
            </span>
          </label>
          <label
            v-for="item in selectedCustomPrefixes"
            :key="'custom:' + item.value"
            class="app-select-option active custom-prefix-option"
          >
            <input
              type="checkbox"
              checked
              @change="toggleOne(item.value)"
            />
            <span class="comment-picker-text" :title="item.value">
              {{ translate('前缀「{prefix}」', { prefix: item.value }) }}
            </span>
            <span class="comment-picker-count">
              {{ item.count
                ? translate('{remarks} 条 · {count} 笔', { remarks: item.remarks, count: item.count })
                : translate('预设前缀') }}
            </span>
          </label>
          <label
            v-for="item in filtered"
            :key="item.value"
            class="app-select-option"
            :class="{ active: modelValue.includes(item.value) }"
          >
            <input
              type="checkbox"
              :checked="modelValue.includes(item.value)"
              @change="toggleOne(item.value)"
            />
            <span class="comment-picker-text" :title="item.value">{{ item.value }}</span>
            <span class="comment-picker-count">{{ item.count }}</span>
          </label>
          <p v-if="!filtered.length && !customCandidate && !selectedCustomPrefixes.length" class="comment-picker-empty">
            {{
              query.trim()
                ? translate('没有可选用的匹配备注')
                : translate('暂无可用备注（也可直接输入自定义前缀）')
            }}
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
