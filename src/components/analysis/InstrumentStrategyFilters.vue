<script setup lang="ts">
import { computed } from 'vue'
import AppSelect from '../AppSelect.vue'
import { translate } from '../../i18n.ts'
import type { InstrumentStrategySelection } from '../../types/trading.ts'

const { facets } = defineProps<{ facets: InstrumentStrategySelection }>()
const symbols = defineModel<string[]>('symbols', { required: true })
const strategies = defineModel<string[]>('strategies', { required: true })

const symbolOptions = computed(() => facets.symbols.map((value) => ({ value, label: value })))
const strategyOptions = computed(() => facets.strategies.map((value) => ({
  value, label: value === '未分配' ? translate(value) : value,
})))
</script>

<template>
  <AppSelect
    v-model="symbols"
    :label="translate('交易品种')"
    :options="symbolOptions"
    :placeholder="translate('全部品种')"
    multiple
    searchable
  />
  <AppSelect
    v-model="strategies"
    :label="translate('策略')"
    :options="strategyOptions"
    :placeholder="translate('全部策略')"
    :search-placeholder="translate('检索策略')"
    :empty-text="translate('没有匹配的策略')"
    multiple
    searchable
  />
</template>
