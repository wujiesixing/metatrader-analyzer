<script setup lang="ts">
import { translate } from "../../i18n.ts"

import { computed } from 'vue'
import AppSelect from '../AppSelect.vue'
import DateRangeFields from './DateRangeFields.vue'
import FilterPanel from './FilterPanel.vue'
import InstrumentStrategyFilters from './InstrumentStrategyFilters.vue'
import { useTradeWorkspace } from '../../composables/useTradeWorkspace.ts'
import { weekdays } from '../../config/trading.ts'

const { filters, filterFacets, resetFilters, isGroupView } = useTradeWorkspace()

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
  <FilterPanel @reset="resetFilters">
    <DateRangeFields v-model:from="filters.from" v-model:to="filters.to" />
    <AppSelect
      v-if="isGroupView && accountFilterOptions.length > 1"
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
      :label="translate('星期')"
      v-model="filters.weekday"
      :options="weekdayOptions"
      :placeholder="translate('全部')"
    />
  </FilterPanel>
</template>
