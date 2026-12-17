<script setup lang="ts">
import { translate } from "../../i18n.ts"

import { computed } from 'vue'
import AppSelect from '../AppSelect.vue'
import DateRangeFields from './DateRangeFields.vue'
import FilterPanel from './FilterPanel.vue'
import InstrumentStrategyFilters from './InstrumentStrategyFilters.vue'
import { useTradeWorkspace } from '../../composables/useTradeWorkspace.ts'
import { weekdays } from '../../config/trading.ts'

const { filters, filterFacets, resetFilters, isGroupView, page } = useTradeWorkspace()
const byClose = computed(() => page.value === 'trades' || page.value === 'slippage')
const outcomeOptions = computed(() => [
  { value: '', label: translate('全部') },
  { value: 'win', label: translate('盈利') },
  { value: 'loss', label: translate('亏损') },
  { value: 'flat', label: translate('持平') },
])
const sideOptions = computed(() => [
  { value: 'both', label: translate('开仓与平仓') },
  { value: 'open', label: translate('仅开仓') },
  { value: 'close', label: translate('仅平仓') },
])

const accountFilterOptions = computed(() =>
  filterFacets.value.accounts.map((item) => ({ value: item.id, label: item.name })),
)
const selectedAccounts = computed({
  get: () => filters.value.accounts ?? [],
  set: (value: string[]) => {
    filters.value = { ...filters.value, accounts: value }
  },
})
const directionOptions = computed(() => [
  { value: '', label: translate('全部方向') },
  ...filterFacets.value.directions.map((d) => ({
    value: d,
    label: translate(d === 'buy' ? '多单' : '空单'),
  })),
])
const weekdayOptions = computed(() => [
  { value: '', label: translate('全部') },
  ...filterFacets.value.weekdays.map((d) => ({
    value: d,
    label: translate(weekdays[d]),
  })),
])
</script>

<template>
  <FilterPanel :class="{ 'closed-trade-filters': byClose }" @reset="resetFilters">
    <DateRangeFields v-model:from="filters.from" v-model:to="filters.to" :by-close="byClose" />
    <AppSelect
      v-if="isGroupView && (accountFilterOptions.length > 1 || selectedAccounts.length)"
      :label="translate('成员账户')"
      v-model="selectedAccounts"
      :options="accountFilterOptions"
      multiple
      searchable
      :placeholder="translate('全部账户')"
    />
    <InstrumentStrategyFilters
      v-model:symbols="filters.symbols"
      v-model:strategies="filters.strategies"
      :facets="filterFacets"
    />
    <AppSelect
      :label="translate('交易方向')"
      v-model="filters.direction"
      :options="directionOptions"
      :placeholder="translate('全部方向')"
    />
    <AppSelect
      :label="translate(byClose ? '平仓星期' : '星期')"
      v-model="filters.weekday"
      :options="weekdayOptions"
      :placeholder="translate('全部')"
    />
    <AppSelect
      v-if="page === 'trades'"
      v-model="filters.outcome"
      :label="translate('净盈亏')"
      :options="outcomeOptions"
      :placeholder="translate('全部')"
    />
    <AppSelect
      v-if="page === 'slippage'"
      v-model="filters.slippageSide"
      :label="translate('统计范围')"
      :options="sideOptions"
      :placeholder="translate('开仓与平仓')"
    />
  </FilterPanel>
</template>
