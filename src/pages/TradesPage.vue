<script setup lang="ts">
import { computed, watch } from 'vue'
import { ArrowRightLeft, Download, Search } from 'lucide-vue-next'
import { translate } from '../i18n.ts'
import { useTradeWorkspace } from '../composables/useTradeWorkspace.ts'
import { compareNullableNumber, compareText, useTableSort } from '../composables/useTableSort.ts'
import { confirmedOpeningTime } from '../lib/analytics/openingOverlap.ts'
import { cleanTradeNumber, formatTradeNumber } from '../lib/reports/tradeNumbers.ts'
import type { Trade } from '../types/trading.ts'
import CompactValue from '../components/CompactValue.vue'
import SortableTh from '../components/SortableTh.vue'
import TradeFilters from '../components/analysis/TradeFilters.vue'

type TradeSortKey =
  | 'symbol' | 'account' | 'time' | 'id' | 'direction' | 'volume' | 'strategy'
  | 'openTime' | 'openPrice' | 'closePrice' | 'commission' | 'fee' | 'swap' | 'net'

const {
  trades,
  groupAggregation,
  compactCount,
  count,
  search,
  currentPage,
  money,
  signed,
  tableTrades,
  pageCount,
  exportTrades,
  isGroupView,
} = useTradeWorkspace()

const { sortKey, sortDir, toggleSort } = useTableSort<TradeSortKey>()

const searchHint = computed(() => translate(isGroupView.value
  ? '按账户、编号、品种、策略、备注或 Magic 搜索'
  : '按编号、品种、策略、备注或 Magic 搜索'))
const hasFees = computed(() => trades.value.some(t => Boolean(t.fee)))
const columns = computed(() => {
  const headers: { key: TradeSortKey; label: string; numeric?: boolean; ascending?: boolean }[] = [
    { key: 'symbol', label: translate('品种'), ascending: true },
    { key: 'account', label: translate('账户'), ascending: true },
    { key: 'time', label: translate('平仓时间') },
    { key: 'id', label: translate('持仓 / 订单号') },
    { key: 'direction', label: translate('方向'), ascending: true },
    { key: 'volume', label: translate('手数'), numeric: true },
    { key: 'strategy', label: translate('策略'), ascending: true },
    { key: 'openTime', label: translate('开仓时间') },
    { key: 'openPrice', label: translate('开仓价'), numeric: true },
    { key: 'closePrice', label: translate('平仓价'), numeric: true },
    { key: 'commission', label: translate('手续费'), numeric: true },
    { key: 'fee', label: translate('其他费用'), numeric: true },
    { key: 'swap', label: translate('库存费'), numeric: true },
    { key: 'net', label: translate('净盈亏'), numeric: true },
  ]
  return headers.filter(({ key }) =>
    (key !== 'account' || isGroupView.value) && (key !== 'fee' || hasFees.value))
})

function displayStrategy(name: string) {
  return name === '未分配' ? translate(name) : name
}
function displayDirection(direction: Trade['direction']) {
  return translate(direction === 'buy' ? '多单' : '空单')
}

const currencies = computed(() => {
  const group = groupAggregation.value
  return group?.mixedCurrency ? new Map(group.memberSummaries.map(m => [m.id, m.currency])) : undefined
})
function rowCurrency(t: Trade) {
  return currencies.value?.get(t.sourceAccountId ?? '') ?? ''
}
function amount(t: Trade, field: 'commission' | 'fee' | 'swap' | 'net') {
  const value = t[field] ?? 0
  if (!currencies.value) return field === 'net' ? signed(value) : money(value)
  const prefix = field === 'net' && value > 0 ? '+' : ''
  return prefix + formatTradeNumber(value) + ' ' + rowCurrency(t)
}

const sortedTrades = computed(() => {
  const key = sortKey.value
  const dir = sortDir.value
  const list = tableTrades.value
  if (!key || !dir) return list
  // Confirm timestamps once per trade. The report may have filled a missing open time with the close time.
  if (key === 'openTime') {
    return list.map(trade => ({ trade, time: confirmedOpeningTime(trade) }))
      .sort((a, b) => compareText(a.time, b.time, dir))
      .map(({ trade }) => trade)
  }
  // Stable sorting preserves the default most-recent-close order for ties.
  return [...list].sort((a, b) => {
    switch (key) {
      case 'account':
        return compareText(a.sourceAccountName, b.sourceAccountName, dir)
      case 'time':
      case 'id':
      case 'symbol':
        return compareText(a[key], b[key], dir)
      case 'direction':
        return compareText(displayDirection(a.direction), displayDirection(b.direction), dir)
      case 'strategy':
        return compareText(displayStrategy(a.strategy), displayStrategy(b.strategy), dir)
      case 'openPrice':
      case 'closePrice':
        return compareNullableNumber(a[key] == null ? null : cleanTradeNumber(a[key]),
          b[key] == null ? null : cleanTradeNumber(b[key]), dir)
      case 'volume':
        return compareNullableNumber(a.volume || undefined, b.volume || undefined, dir)
      case 'commission':
      case 'fee':
      case 'swap':
      case 'net':
        return compareText(rowCurrency(a), rowCurrency(b), 'asc') ||
          compareNullableNumber(a[key] ?? 0, b[key] ?? 0, dir)
    }
  })
})

const pagedRows = computed(() => {
  const page = Math.min(currentPage.value, pageCount.value)
  return sortedTrades.value.slice((page - 1) * 20, page * 20)
})

watch([sortKey, sortDir], () => {
  currentPage.value = 1
})
watch(hasFees, visible => {
  if (!visible && sortKey.value === 'fee') {
    sortKey.value = null
    sortDir.value = null
  }
})
watch(pageCount, n => {
  if (currentPage.value > n) currentPage.value = n
})
</script>

<template>
  <TradeFilters />
  <section class="panel trades-panel">
    <div class="panel-title">
      <h2>
        <ArrowRightLeft :size="17" />{{ translate('历史交易') }}
        <span class="count"><CompactValue :compact="compactCount(tableTrades.length)" :full="count(tableTrades.length)" /></span>
      </h2>
      <div class="table-actions">
        <div class="search">
          <Search :size="16" />
          <input
            v-model="search"
            type="search"
            :aria-label="searchHint"
            :title="searchHint"
            :placeholder="translate('搜索交易')"
          />
        </div>
        <button class="button" type="button" :disabled="!tableTrades.length" @click="exportTrades(sortedTrades, currencies)">
          <Download :size="15" />{{ translate('导出结果') }}
        </button>
      </div>
    </div>
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <SortableTh
              v-for="column in columns"
              :key="column.key"
              :class="{ 'trade-symbol': column.key === 'symbol' }"
              :label="column.label"
              :numeric="column.numeric"
              :active="sortKey === column.key"
              :dir="sortDir"
              @sort="toggleSort(column.key, column.ascending ? 'asc' : 'desc')"
            />
          </tr>
        </thead>
        <tbody>
          <tr v-for="t in pagedRows" :key="(t.sourceAccountId || '') + ':' + t.id + ':' + t.time">
            <td class="trade-symbol" :title="t.originalSymbol ? translate('原始品种：{symbol}', { symbol: t.originalSymbol }) : t.symbol">
              <b>{{ t.symbol }}</b>
            </td>
            <td v-if="isGroupView" class="subtle">{{ t.sourceAccountName || '—' }}</td>
            <td>{{ t.time.replace('T', ' ') }}</td>
            <td class="subtle">{{ t.id || '—' }}</td>
            <td><span :class="['direction', t.direction]">{{ displayDirection(t.direction) }}</span></td>
            <td class="numeric">{{ formatTradeNumber(t.volume || undefined) }}</td>
            <td>{{ displayStrategy(t.strategy) }}</td>
            <td>{{ confirmedOpeningTime(t)?.replace('T', ' ') || '—' }}</td>
            <td class="numeric">{{ formatTradeNumber(t.openPrice) }}</td>
            <td class="numeric">{{ formatTradeNumber(t.closePrice) }}</td>
            <td class="numeric">{{ amount(t, 'commission') }}</td>
            <td v-if="hasFees" class="numeric">{{ amount(t, 'fee') }}</td>
            <td class="numeric">{{ amount(t, 'swap') }}</td>
            <td class="numeric" :class="{ positive: t.net > 0, negative: t.net < 0 }">
              {{ amount(t, 'net') }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-if="!pagedRows.length" class="table-empty">
      {{
        trades.length
          ? translate('没有匹配的交易。')
          : translate('导入交易报告或连接终端后查看交易记录。')
      }}
    </p>
    <div class="pagination">
      <span>{{ translate('{count} 笔交易 · 每页 {pageSize} 笔', { count: count(tableTrades.length), pageSize: 20 }) }}</span>
      <div>
        <button
          class="button"
          :disabled="currentPage === 1"
          @click="currentPage--"
        >
          {{ translate('上一页') }}</button
        ><span>{{ currentPage }} / {{ pageCount }}</span
        ><button
          class="button"
          :disabled="currentPage >= pageCount"
          @click="currentPage++"
        >
          {{ translate('下一页') }}
        </button>
      </div>
    </div>
  </section>
</template>
