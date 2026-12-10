<script setup lang="ts">
import { translate } from "../i18n.ts"

import { Download, Search } from 'lucide-vue-next'
import { useTradeWorkspace } from '../composables/useTradeWorkspace.ts'
import { formatTradeNumber } from '../lib/reports/tradeNumbers.ts'
const {
  search,
  currentPage,
  money,
  signed,
  tableTrades,
  pageCount,
  rows,
  exportTrades,
  isGroupView,
} = useTradeWorkspace()
import TradeFilters from '../components/analysis/TradeFilters.vue'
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
        <button type="button" class="button" :disabled="!tableTrades.length" @click="exportTrades(tableTrades)">
          <Download :size="15" />{{ translate('导出结果') }}
        </button>
      </div>
    </div>
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th v-if="isGroupView">{{ translate('账户') }}</th>
            <th>{{ translate('平仓时间') }}</th>
            <th>{{ translate('持仓 / 订单') }}</th>
            <th>{{ translate('开仓时间') }}</th>
            <th>{{ translate('开仓价 / 平仓价') }}</th>
            <th>{{ translate('品种') }}</th>
            <th>{{ translate('方向') }}</th>
            <th class="numeric">{{ translate('手数') }}</th>
            <th>{{ translate('策略') }}</th>
            <th class="numeric">{{ translate('手续费') }}</th>
            <th class="numeric">{{ translate('库存费') }}</th>
            <th class="numeric">{{ translate('净盈亏') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="t in rows" :key="(t.sourceAccountId || '') + ':' + t.id + ':' + t.time">
            <td v-if="isGroupView" class="subtle">{{ t.sourceAccountName || '—' }}</td>
            <td>{{ t.time.replace('T', ' ') }}</td>
            <td class="subtle">{{ t.id }}</td>
            <td>{{ t.openTime?.replace('T', ' ') || '—' }}</td>
            <td>{{ formatTradeNumber(t.openPrice) }} / {{ formatTradeNumber(t.closePrice) }}</td>
            <td>
              <b>{{ t.symbol }}</b>
            </td>
            <td>
              <span :class="['direction', t.direction]">{{
                t.direction === 'buy' ? translate('多单') : translate('空单')
              }}</span>
            </td>
            <td class="numeric">{{ formatTradeNumber(t.volume || undefined) }}</td>
            <td>{{ t.strategy === '未分配' ? translate(t.strategy) : t.strategy }}</td>
            <td class="numeric">{{ money(t.commission) }}</td>
            <td class="numeric">{{ money(t.swap) }}</td>
            <td class="numeric" :class="t.net >= 0 ? 'positive' : 'negative'">
              {{ signed(t.net) }}
            </td>
          </tr>
          <tr v-if="!rows.length">
            <td :colspan="isGroupView ? 12 : 11" class="empty">{{ translate('没有匹配的交易。') }}</td>
          </tr>
        </tbody>
      </table>
    </div>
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
