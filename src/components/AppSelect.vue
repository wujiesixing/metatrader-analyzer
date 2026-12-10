<script setup lang="ts">
import { translate } from '../i18n.ts'

import { computed, ref, useId, watch } from 'vue'
import { Check, ChevronDown } from 'lucide-vue-next'
import { useDropdown } from '../composables/useDropdown.ts'

export interface SelectOption {
  value: string | number
  label: string
  detail?: string
  disabled?: boolean
  section?: string
  statusTone?: 'ok' | 'warn' | 'offline' | 'none'
}

const props = withDefaults(
  defineProps<{
    modelValue: string | number | Array<string | number>
    options: SelectOption[]
    multiple?: boolean
    placeholder?: string
    label?: string
    ariaLabel?: string
    panelMinWidth?: number
    disabled?: boolean
    /** 多选时最多直接展示的标签数，超出显示「已选 N 项」 */
    maxTags?: number
    /** 按名称和详情检索，多选时可以全选当前结果。 */
    searchable?: boolean
    searchPlaceholder?: string
    emptyText?: string
  }>(),
  {
    multiple: false,
    placeholder: '请选择',
    label: '',
    panelMinWidth: 0,
    disabled: false,
    maxTags: 2,
    searchable: false,
    searchPlaceholder: '输入关键字检索',
    emptyText: '没有匹配项',
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: string | number | Array<string | number>]
}>()

const query = ref('')
const {
  open, root, trigger, panel: panelEl, search: searchEl, nativePopover, closeAndFocus, onFocusOut, onKeydown,
} = useDropdown(() => Math.max(props.panelMinWidth, props.searchable ? 260 : 0))
const id = useId()
const currentOption = computed(() => props.options.find((item) => item.value === props.modelValue))

const selectedValues = computed(() =>
  Array.isArray(props.modelValue) ? props.modelValue : [props.modelValue],
)

const filteredOptions = computed(() => {
  if (!props.searchable) return props.options
  const keyword = query.value.trim().toLowerCase()
  if (!keyword) return props.options
  return props.options.filter((option) =>
    `${option.label} ${option.detail ?? ''}`.toLowerCase().includes(keyword),
  )
})

const allFilteredSelected = computed(
  () =>
    filteredOptions.value.length > 0 &&
    filteredOptions.value.every((option) =>
      selectedValues.value.includes(option.value),
    ),
)

const displayText = computed(() => {
  if (props.multiple) {
    const selected = props.options.filter((o) =>
      selectedValues.value.includes(o.value),
    )
    if (!selected.length) return translate(props.placeholder)
    if (selected.length <= props.maxTags)
      return selected.map((o) => o.label).join(translate('、'))
    return translate('已选 {count} 项', { count: selected.length })
  }
  return currentOption.value?.label ?? translate(props.placeholder)
})

watch(open, (value) => {
  if (!value) query.value = ''
})
watch(() => props.disabled, (disabled) => { if (disabled) open.value = false })

function toggle() {
  if (props.disabled) return
  open.value = !open.value
}

function selectOne(option: SelectOption) {
  if (option.disabled) return
  emit('update:modelValue', option.value)
  closeAndFocus()
}

function toggleMulti(option: SelectOption) {
  if (option.disabled || !Array.isArray(props.modelValue)) return
  const next = props.modelValue.includes(option.value)
    ? props.modelValue.filter((v) => v !== option.value)
    : [...props.modelValue, option.value]
  emit('update:modelValue', next)
}

function toggleAllFiltered() {
  if (!Array.isArray(props.modelValue)) return
  const values = filteredOptions.value
    .filter((option) => !option.disabled)
    .map((option) => option.value)
  if (allFilteredSelected.value) {
    emit(
      'update:modelValue',
      props.modelValue.filter((value) => !values.includes(value)),
    )
    return
  }
  emit('update:modelValue', [...new Set([...props.modelValue, ...values])])
}

</script>

<template>
  <div
    ref="root"
    class="app-select"
    :class="{ open, disabled }"
    @focusout="onFocusOut"
    @keydown="onKeydown"
  >
    <label v-if="label" class="app-select-label">{{ label }}</label>
    <button
      ref="trigger"
      type="button"
      class="app-select-trigger"
      :disabled="disabled"
      :aria-expanded="open"
      :aria-controls="id"
      :aria-haspopup="multiple ? undefined : 'listbox'"
      :aria-label="ariaLabel || label ? [ariaLabel || label, displayText, currentOption?.detail].filter(Boolean).join(' · ') : undefined"
      :title="$slots.trigger ? ariaLabel : undefined"
      @click="toggle"
    >
      <slot name="trigger">
        <span class="select-text" :class="{ placeholder: displayText === translate(placeholder) }">
          <span>{{ displayText }}</span>
          <small v-if="currentOption?.detail">{{ currentOption.detail }}</small>
        </span>
        <ChevronDown :size="14" class="app-select-chevron" />
      </slot>
    </button>
    <Teleport to="body" :disabled="nativePopover">
      <div
        v-if="open"
        ref="panelEl"
        :id="id"
        :popover="nativePopover ? 'manual' : undefined"
        class="app-select-panel"
        :class="{ 'comment-picker-panel': searchable }"
        @focusout.stop="onFocusOut"
        @keydown="onKeydown"
      >
        <div v-if="searchable" class="comment-picker-head">
          <div class="comment-picker-search">
            <input
              ref="searchEl"
              v-model="query"
              class="control-input"
              type="search"
              :placeholder="translate(searchPlaceholder)"
              :aria-label="translate(searchPlaceholder)"
            />
          </div>
          <div v-if="multiple" class="comment-picker-actions">
            <button
              type="button"
              class="comment-picker-select-all"
              :disabled="!filteredOptions.length"
              @click="toggleAllFiltered"
            >
              {{ allFilteredSelected ? translate('取消全选') : translate('全选当前结果') }}
            </button>
            <span class="subtle">{{ translate('{count} 项', { count: filteredOptions.length }) }}</span>
          </div>
        </div>
        <template v-if="multiple && searchable">
          <div class="comment-picker-options">
            <label
              v-for="option in filteredOptions"
              :key="String(option.value)"
              class="app-select-option"
              :class="{
                disabled: option.disabled,
                active: selectedValues.includes(option.value),
              }"
            >
              <input
                type="checkbox"
                :checked="selectedValues.includes(option.value)"
                :disabled="option.disabled"
                @change="toggleMulti(option)"
              />
              <span class="comment-picker-text">{{ option.label }}</span>
            </label>
            <p v-if="!filteredOptions.length" class="comment-picker-empty">
              {{ query.trim() ? translate(emptyText) : translate('暂无选项') }}
            </p>
          </div>
          <div class="comment-picker-foot">
            <button type="button" class="app-select-done" @click="closeAndFocus">
              {{ translate('完成') }}
            </button>
          </div>
        </template>
        <template v-else-if="multiple">
          <label
            v-for="option in options"
            :key="String(option.value)"
            class="app-select-option"
            :class="{
              disabled: option.disabled,
              active: selectedValues.includes(option.value),
            }"
          >
            <input
              type="checkbox"
              :checked="selectedValues.includes(option.value)"
              :disabled="option.disabled"
              @change="toggleMulti(option)"
            />
            <span>{{ option.label }}</span>
          </label>
          <button type="button" class="app-select-done" @click="closeAndFocus">
            {{ translate('完成') }}
          </button>
        </template>
        <template v-else>
          <div :class="{ 'comment-picker-options': searchable }">
            <div role="listbox" :aria-label="label || ariaLabel || translate(placeholder)">
              <template v-for="(option, index) in filteredOptions" :key="String(option.value)">
                <div
                  v-if="option.section && (index === 0 || filteredOptions[index - 1]?.section !== option.section)"
                  class="app-select-section"
                  role="presentation"
                >
                  {{ option.section }}
                </div>
                <button
                  type="button"
                  class="app-select-option single"
                  :class="{
                    active: modelValue === option.value,
                    disabled: option.disabled,
                  }"
                  :disabled="option.disabled"
                  role="option"
                  :aria-selected="modelValue === option.value"
                  @click="selectOne(option)"
                >
                  <span class="select-text">
                    <span class="select-option-title">
                      <span
                        v-if="option.statusTone && option.statusTone !== 'none'"
                        :class="['picker-status-dot', option.statusTone]"
                        aria-hidden="true"
                      />
                      <span>{{ option.label }}</span>
                    </span>
                    <small v-if="option.detail">{{ option.detail }}</small>
                  </span>
                  <Check v-if="option.value === modelValue" :size="15" />
                </button>
              </template>
            </div>
            <p v-if="!filteredOptions.length" class="comment-picker-empty">{{ translate(emptyText) }}</p>
          </div>
        </template>
      </div>
    </Teleport>
  </div>
</template>
