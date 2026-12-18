<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Download, Layers3, Coins, Users, Search, Filter, X } from 'lucide-vue-next'
import { translate } from '../../i18n.ts'
import { useTradeWorkspace } from '../../composables/useTradeWorkspace.ts'
import { compareNullableNumber, compareText, useTableSort } from '../../composables/useTableSort.ts'
import CompactValue from '../CompactValue.vue'
import SortableTh from '../SortableTh.vue'

export type BreakdownDimension = 'account' | 'strategy' | 'symbol'
type MetricSortKey = 'name' | 'count' | 'net' | 'winRate' | 'factor' | 'expectancy' | 'dd' | 'recovery'

const props = defineProps<{
  dimension: BreakdownDimension
}>()

const {
  accountStats,
  strategyStats,
  symbolStats,
  performanceDetail,
  stats,
  filters,
  money,
  signed,
  fmt,
  pct,
  count,
  compactCount,
  exportDimensionStats,
} = useTradeWorkspace()

const search = ref('')
const currentPage = ref(1)
const pageSize = 20
const { sortKey, sortDir, toggleSort } = useTableSort<MetricSortKey>()
const totalTrades = computed(() => stats.value.count)
const selectedRule = computed(() => performanceDetail.value?.dimension === props.dimension
  ? performanceDetail.value.name : undefined)

const meta = computed(() => {
  if (props.dimension === 'account') {
    return {
      icon: Users,
      title: translate('账户绩效明细'),
      columnLabel: translate('账户'),
      searchPlaceholder: translate('搜索账户'),
      focusLabel: translate('仅看此账户'),
      emptyText: translate('没有匹配的账户。'),
      paginationTemplate: '{count} 个账户 · 每页 {pageSize} 个',
      rows: accountStats.value,
    }
  }
  if (props.dimension === 'symbol') {
    return {
      icon: Coins,
      title: translate('品种绩效明细'),
      columnLabel: selectedRule.value ? translate('原始品种') : translate('品种'),
      searchPlaceholder: translate('搜索品种'),
      focusLabel: translate('仅看此品种'),
      emptyText: translate('没有匹配的品种。'),
      paginationTemplate: '{count} 个品种 · 每页 {pageSize} 个',
      rows: symbolStats.value,
    }
  }
  return {
    icon: Layers3,
    title: translate('策略绩效明细'),
    columnLabel: selectedRule.value ? translate('原始策略') : translate('策略'),
    searchPlaceholder: translate('搜索策略'),
    focusLabel: translate('仅看此策略'),
    emptyText: translate('没有匹配的策略。'),
    paginationTemplate: '{count} 个策略 · 每页 {pageSize} 个',
    rows: strategyStats.value,
  }
})

function displayName(name: string) {
  return name === '未分配' || name === '未知' ? translate(name) : name
}

const filteredRows = computed(() => {
  const q = search.value.trim().toLowerCase()
  if (!q) return meta.value.rows
  return meta.value.rows.filter((item) =>
    displayName(item.name).toLowerCase().includes(q) || item.name.toLowerCase().includes(q),
  )
})

const sortedRows = computed(() => {
  const key = sortKey.value
  const dir = sortDir.value
  if (!key || !dir) return filteredRows.value
  return [...filteredRows.value].sort((a, b) => {
    let cmp = 0
    switch (key) {
      case 'name':
        cmp = compareText(displayName(a.name), displayName(b.name), dir)
        break
      case 'count':
        cmp = compareNullableNumber(a.count, b.count, dir)
        break
      case 'net':
        cmp = compareNullableNumber(a.net, b.net, dir)
        break
      case 'winRate':
        cmp = compareNullableNumber(a.winRate, b.winRate, dir)
        break
      case 'factor':
        cmp = compareNullableNumber(a.factor, b.factor, dir)
        break
      case 'expectancy':
        cmp = compareNullableNumber(a.expectancy, b.expectancy, dir)
        break
      case 'dd':
        cmp = compareNullableNumber(a.dd, b.dd, dir)
        break
      case 'recovery':
        cmp = compareNullableNumber(a.recovery, b.recovery, dir)
        break
    }
    return cmp || compareText(displayName(a.name), displayName(b.name), 'asc')
  })
})

const pageCount = computed(() => Math.max(1, Math.ceil(sortedRows.value.length / pageSize)))
const pagedRows = computed(() => {
  const page = Math.min(currentPage.value, pageCount.value)
  const start = (page - 1) * pageSize
  return sortedRows.value.slice(start, start + pageSize)
})

watch([() => props.dimension, selectedRule], () => {
  search.value = ''
  currentPage.value = 1
  sortKey.value = null
  sortDir.value = null
})
watch([search, sortKey, sortDir], () => {
  currentPage.value = 1
})
watch(pageCount, (n) => {
  if (currentPage.value > n) currentPage.value = n
})

function isOnlySelected(key: string) {
  if (props.dimension === 'account') {
    const picked = filters.value.accounts ?? []
    return picked.length === 1 && picked[0] === key
  }
  if (props.dimension === 'symbol') {
    return filters.value.symbols.length === 1 && filters.value.symbols[0] === key
  }
  return filters.value.strategies.length === 1 && filters.value.strategies[0] === key
}

function toggleFocusFilter(key: string) {
  const next = isOnlySelected(key) ? [] : [key]
  if (props.dimension === 'account') {
    filters.value = { ...filters.value, accounts: next }
  } else if (props.dimension === 'symbol') {
    filters.value = { ...filters.value, symbols: next }
  } else {
    filters.value = { ...filters.value, strategies: next }
  }
  if (typeof window !== 'undefined' && next.length) {
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }
}
</script>

<template>
  <section class="panel strategy-perf-panel">
    <div class="panel-title">
      <h2>
        <component :is="meta.icon" :size="17" />{{ meta.title }}
        <span class="count"><CompactValue :compact="compactCount(sortedRows.length)" :full="count(sortedRows.length)" /></span>
      </h2>
      <div class="table-actions">
        <button v-if="selectedRule" class="button" type="button" @click="toggleFocusFilter(selectedRule)">
          <X :size="15" />{{ translate('取消筛选') }}
        </button>
        <div class="search">
          <Search :size="16" /><input
            v-model="search"
            :aria-label="meta.searchPlaceholder"
            :placeholder="meta.searchPlaceholder"
          />
        </div>
        <button
          class="button"
          type="button"
          :disabled="!sortedRows.length"
          @click="exportDimensionStats(sortedRows, dimension, totalTrades, meta.columnLabel)"
        >
          <Download :size="15" />{{ translate('导出结果') }}
        </button>
      </div>
    </div>
    <div class="table-wrap">
      <table class="strategy-list-table">
        <thead>
          <tr>
            <SortableTh
              :label="meta.columnLabel"
              :active="sortKey === 'name'"
              :dir="sortDir"
              @sort="toggleSort('name', 'asc')"
            />
            <SortableTh
              :label="translate('笔数')"
              :active="sortKey === 'count'"
              :dir="sortDir"
              numeric
              @sort="toggleSort('count', 'desc')"
            />
            <SortableTh
              :label="translate('净盈亏')"
              :active="sortKey === 'net'"
              :dir="sortDir"
              numeric
              @sort="toggleSort('net', 'desc')"
            />
            <SortableTh
              :label="translate('胜率')"
              :active="sortKey === 'winRate'"
              :dir="sortDir"
              numeric
              @sort="toggleSort('winRate', 'desc')"
            />
            <SortableTh
              :label="translate('盈利因子')"
              :active="sortKey === 'factor'"
              :dir="sortDir"
              numeric
              @sort="toggleSort('factor', 'desc')"
            />
            <SortableTh
              :label="translate('单笔期望')"
              :active="sortKey === 'expectancy'"
              :dir="sortDir"
              numeric
              @sort="toggleSort('expectancy', 'desc')"
            />
            <SortableTh
              :label="translate('最大回撤')"
              :active="sortKey === 'dd'"
              :dir="sortDir"
              numeric
              @sort="toggleSort('dd', 'desc')"
            />
            <SortableTh
              :label="translate('恢复因子')"
              :active="sortKey === 'recovery'"
              :dir="sortDir"
              numeric
              @sort="toggleSort('recovery', 'desc')"
            />
            <th v-if="!selectedRule" scope="col"></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="item in pagedRows" :key="item.key">
            <td>
              <b class="strategy-list-name">{{ displayName(item.name) }}</b>
            </td>
            <td class="numeric">
              <span>{{ item.count }}</span>
              <span v-if="totalTrades > 0" class="count-share">({{ pct((item.count / totalTrades) * 100) }})</span>
            </td>
            <td class="numeric" :class="item.net >= 0 ? 'positive' : 'negative'">
              {{ signed(item.net) }}
            </td>
            <td class="numeric">{{ pct(item.winRate) }}</td>
            <td class="numeric">{{ fmt(item.factor) }}</td>
            <td class="numeric" :class="item.expectancy >= 0 ? 'positive' : 'negative'">
              {{ signed(item.expectancy) }}
            </td>
            <td class="numeric">{{ money(item.dd) }}</td>
            <td class="numeric">{{ fmt(item.recovery) }}</td>
            <td v-if="!selectedRule" class="table-actions-cell">
              <button
                type="button"
                class="button compact-table-btn"
                @click="toggleFocusFilter(item.key)"
              >
                <X v-if="isOnlySelected(item.key)" :size="13" />
                <Filter v-else :size="13" />
                {{ isOnlySelected(item.key) ? translate('取消筛选') : meta.focusLabel }}
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-if="!pagedRows.length" class="table-empty">
      {{ meta.emptyText }}
    </p>
    <div v-if="sortedRows.length > pageSize" class="pagination">
      <span>
        <CompactValue
          :compact="translate(meta.paginationTemplate, { count: compactCount(sortedRows.length), pageSize })"
          :full="translate(meta.paginationTemplate, { count: count(sortedRows.length), pageSize })"
        />
      </span>
      <div>
        <button class="button" :disabled="currentPage === 1" @click="currentPage--">
          {{ translate('上一页') }}
        </button>
        <span>{{ currentPage }} / {{ pageCount }}</span>
        <button class="button" :disabled="currentPage >= pageCount" @click="currentPage++">
          {{ translate('下一页') }}
        </button>
      </div>
    </div>
  </section>
</template>
