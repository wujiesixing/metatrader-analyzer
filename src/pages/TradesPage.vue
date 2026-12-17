<script setup lang="ts">
import { translate } from "../i18n.ts"

import { computed, watch } from 'vue'
import { Download, Search } from 'lucide-vue-next'
import { useTradeWorkspace } from '../composables/useTradeWorkspace.ts'
import { compareNullableNumber, compareText, useTableSort } from '../composables/useTableSort.ts'
import { formatTradeNumber } from '../lib/reports/tradeNumbers.ts'
import { orderLabel, pendingPrice, slipDetail, slipText, slipValue, tone } from '../lib/formatExecution.ts'
import SortableTh from '../components/SortableTh.vue'
import TradeFilters from '../components/analysis/TradeFilters.vue'

type TradeSortKey =
  | 'account'
  | 'time'
  | 'id'
  | 'openTime'
  | 'orderKind'
  | 'pendingPrice'
  | 'openExecution'
  | 'closeExecution'
  | 'openPrice'
  | 'symbol'
  | 'direction'
  | 'volume'
  | 'strategy'
  | 'commission'
  | 'swap'
  | 'net'

const {
  trades,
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

function displayStrategy(name: string) {
  return name === '未分配' ? translate(name) : name
}

const sortedTrades = computed(() => {
  const key = sortKey.value
  const dir = sortDir.value
  if (!key || !dir) return tableTrades.value
  return [...tableTrades.value].sort((a, b) => {
    let cmp = 0
    switch (key) {
      case 'account':
        cmp = compareText(a.sourceAccountName, b.sourceAccountName, dir)
        break
      case 'time':
        cmp = compareText(a.time, b.time, dir)
        break
      case 'id':
        cmp = compareText(a.id, b.id, dir)
        break
      case 'openTime':
        cmp = compareText(a.openTime, b.openTime, dir)
        break
      case 'orderKind':
        cmp = compareText(a.openExecution?.kind, b.openExecution?.kind, dir)
        break
      case 'pendingPrice':
        cmp = compareNullableNumber(pendingPrice(a.openExecution), pendingPrice(b.openExecution), dir)
        break
      case 'openExecution':
      case 'closeExecution': {
        // Sort points and raw differences in separate blocks. Missing values always come last.
        const left = slipValue(a[key])
        const right = slipValue(b[key])
        cmp = left !== undefined && right !== undefined && Boolean(a[key]?.point) !== Boolean(b[key]?.point)
          ? a[key]?.point ? -1 : 1
          : compareNullableNumber(left, right, dir)
        break
      }
      case 'openPrice':
        cmp = compareNullableNumber(a.openPrice, b.openPrice, dir)
        break
      case 'symbol':
        cmp = compareText(a.symbol, b.symbol, dir)
        break
      case 'direction':
        cmp = compareText(a.direction, b.direction, dir)
        break
      case 'volume':
        cmp = compareNullableNumber(a.volume, b.volume, dir)
        break
      case 'strategy':
        cmp = compareText(displayStrategy(a.strategy), displayStrategy(b.strategy), dir)
        break
      case 'commission':
        cmp = compareNullableNumber(a.commission, b.commission, dir)
        break
      case 'swap':
        cmp = compareNullableNumber(a.swap, b.swap, dir)
        break
      case 'net':
        cmp = compareNullableNumber(a.net, b.net, dir)
        break
    }
    return cmp || compareText(a.time, b.time, 'desc')
  })
})

const pagedRows = computed(() => {
  const page = Math.min(currentPage.value, pageCount.value)
  return sortedTrades.value.slice((page - 1) * 20, page * 20)
})

watch([sortKey, sortDir], () => {
  currentPage.value = 1
})
</script>

<template>
  <TradeFilters />
  <section class="panel trades-panel">
    <div class="panel-title">
      <h2>
        {{ translate('历史交易') }} <span class="count">{{ tableTrades.length }}</span>
      </h2>
      <div class="table-actions">
        <div class="search">
          <Search :size="16" /><input v-model="search" :aria-label="translate('搜索订单、品种或策略')"
            :placeholder="translate('搜索订单、品种或策略')" />
        </div>
        <button class="button" type="button" :disabled="!tableTrades.length" @click="exportTrades(sortedTrades)">
          <Download :size="15" />{{ translate('导出结果') }}
        </button>
      </div>
    </div>
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <SortableTh
              v-if="isGroupView"
              :label="translate('账户')"
              :active="sortKey === 'account'"
              :dir="sortDir"
              @sort="toggleSort('account', 'asc')"
            />
            <SortableTh
              :label="translate('平仓时间')"
              :active="sortKey === 'time'"
              :dir="sortDir"
              @sort="toggleSort('time', 'desc')"
            />
            <SortableTh
              :label="translate('持仓 / 订单')"
              :active="sortKey === 'id'"
              :dir="sortDir"
              @sort="toggleSort('id', 'desc')"
            />
            <SortableTh
              :label="translate('开仓时间')"
              :active="sortKey === 'openTime'"
              :dir="sortDir"
              @sort="toggleSort('openTime', 'desc')"
            />
            <SortableTh
              class="trade-symbol"
              :label="translate('品种')"
              :active="sortKey === 'symbol'"
              :dir="sortDir"
              @sort="toggleSort('symbol', 'asc')"
            />
            <SortableTh
              :label="translate('方向')"
              :active="sortKey === 'direction'"
              :dir="sortDir"
              @sort="toggleSort('direction', 'asc')"
            />
            <SortableTh
              :label="translate('开仓类型')"
              :active="sortKey === 'orderKind'"
              :dir="sortDir"
              @sort="toggleSort('orderKind', 'asc')"
            />
            <SortableTh
              :label="translate('挂单价')"
              :active="sortKey === 'pendingPrice'"
              :dir="sortDir"
              numeric
              @sort="toggleSort('pendingPrice', 'desc')"
            />
            <SortableTh
              :label="translate('开仓价 / 平仓价')"
              :active="sortKey === 'openPrice'"
              :dir="sortDir"
              numeric
              @sort="toggleSort('openPrice', 'desc')"
            />
            <SortableTh
              :label="translate('开仓滑点')"
              :active="sortKey === 'openExecution'"
              :dir="sortDir"
              numeric
              @sort="toggleSort('openExecution', 'asc')"
            />
            <SortableTh
              :label="translate('平仓滑点')"
              :active="sortKey === 'closeExecution'"
              :dir="sortDir"
              numeric
              @sort="toggleSort('closeExecution', 'asc')"
            />
            <SortableTh
              :label="translate('手数')"
              :active="sortKey === 'volume'"
              :dir="sortDir"
              numeric
              @sort="toggleSort('volume', 'desc')"
            />
            <SortableTh
              :label="translate('策略')"
              :active="sortKey === 'strategy'"
              :dir="sortDir"
              @sort="toggleSort('strategy', 'asc')"
            />
            <SortableTh
              :label="translate('手续费')"
              :active="sortKey === 'commission'"
              :dir="sortDir"
              numeric
              @sort="toggleSort('commission', 'desc')"
            />
            <SortableTh
              :label="translate('库存费')"
              :active="sortKey === 'swap'"
              :dir="sortDir"
              numeric
              @sort="toggleSort('swap', 'desc')"
            />
            <SortableTh
              :label="translate('净盈亏')"
              :active="sortKey === 'net'"
              :dir="sortDir"
              numeric
              @sort="toggleSort('net', 'desc')"
            />
          </tr>
        </thead>
        <tbody>
          <tr v-for="t in pagedRows" :key="(t.sourceAccountId || '') + ':' + t.id + ':' + t.time">
            <td v-if="isGroupView" class="subtle">{{ t.sourceAccountName || '—' }}</td>
            <td>{{ t.time.replace('T', ' ') }}</td>
            <td class="subtle">{{ t.id }}</td>
            <td>{{ t.openTime?.replace('T', ' ') || '—' }}</td>
            <td class="trade-symbol" :title="t.originalSymbol ? translate('原始品种：{symbol}', { symbol: t.originalSymbol }) : t.symbol">
              <b>{{ t.symbol }}</b>
            </td>
            <td>
              <span :class="['direction', t.direction]">{{
                t.direction === 'buy' ? translate('多单') : translate('空单')
              }}</span>
            </td>
            <td :title="slipDetail(t.openExecution)">{{ orderLabel(t.openExecution?.kind) }}</td>
            <td class="numeric" :title="slipDetail(t.openExecution)">{{ formatTradeNumber(pendingPrice(t.openExecution)) }}</td>
            <td>{{ formatTradeNumber(t.openPrice) }} / {{ formatTradeNumber(t.closePrice) }}</td>
            <td class="numeric" :class="tone(t.openExecution?.delta)" :title="slipDetail(t.openExecution)">
              {{ slipText(t.openExecution?.delta, t.openExecution?.point) }}
            </td>
            <td class="numeric" :class="tone(t.closeExecution?.delta)" :title="slipDetail(t.closeExecution)">
              {{ slipText(t.closeExecution?.delta, t.closeExecution?.point) }}
            </td>
            <td class="numeric">{{ formatTradeNumber(t.volume || undefined) }}</td>
            <td>{{ displayStrategy(t.strategy) }}</td>
            <td class="numeric">{{ money(t.commission) }}</td>
            <td class="numeric">{{ money(t.swap) }}</td>
            <td class="numeric" :class="t.net >= 0 ? 'positive' : 'negative'">
              {{ signed(t.net) }}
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
      <span>{{ translate('{count} 笔交易 · 每页 {pageSize} 笔', { count: tableTrades.length, pageSize: 20 }) }}</span>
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
