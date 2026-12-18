<script setup lang="ts">
import { translate } from "../i18n.ts"

import { computed, ref, watch } from 'vue'
import { Download, Search } from 'lucide-vue-next'
import AppSelect from '../components/AppSelect.vue'
import CompactValue from '../components/CompactValue.vue'
import SortableTh from '../components/SortableTh.vue'
import DateRangeFields from '../components/analysis/DateRangeFields.vue'
import FilterPanel from '../components/analysis/FilterPanel.vue'
import { useTradeWorkspace } from '../composables/useTradeWorkspace.ts'
import { compareNullableNumber, compareText } from '../composables/useTableSort.ts'
import { isDayInRange } from '../lib/dateRange.ts'
import { isExternalCashFlow, roundLedgerAmount } from '../lib/reports/balanceLedger.ts'
import type { LedgerRecord } from '../types/trading.ts'

const sortKeys = ['account', 'time', 'kind', 'orderId', 'direction', 'net', 'balance', 'comment'] as const

const {
  report,
  money,
  narrowMoney,
  signed,
  narrowSigned,
  count,
  compactMoney,
  compactSigned,
  compactCount,
  isGroupView,
  fundsFilters,
  resetFundsFilters,
  exportCashflows,
  useTableSort,
} = useTradeWorkspace()
const from = computed({
  get: () => fundsFilters.value.from,
  set: (value: string) => { fundsFilters.value.from = value },
})
const to = computed({
  get: () => fundsFilters.value.to,
  set: (value: string) => { fundsFilters.value.to = value },
})
const search = computed({
  get: () => fundsFilters.value.search,
  set: (value: string) => { fundsFilters.value.search = value },
})
const currentPage = ref(1)
const pageSize = 20

const accountOptions = computed(() => {
  const map = new Map<string, string>()
  for (const entry of report.value?.cashflows ?? []) {
    if (entry.sourceAccountId) map.set(entry.sourceAccountId, entry.sourceAccountName || entry.sourceAccountId)
  }
  return [...map.entries()]
    .map(([value, label]) => ({ value, label }))
    .sort((a, b) => a.label.localeCompare(b.label, 'zh'))
})

const showAccountFilter = computed(() => isGroupView.value && accountOptions.value.length > 1)
const selectedAccounts = computed({
  get() {
    const selected = fundsFilters.value.accounts
    if (!showAccountFilter.value || !selected.length) return []
    const available = new Set(accountOptions.value.map(option => option.value))
    return selected.filter(id => available.has(id))
  },
  set: (value: string[]) => { fundsFilters.value.accounts = value },
})

const flows = computed(() => {
  const start = from.value
  const end = to.value
  const picked = selectedAccounts.value.length ? new Set(selectedAccounts.value) : null
  const list = (report.value?.cashflows ?? [])
    .filter((entry) => isDayInRange(entry.time.slice(0, 10), start, end) &&
      (!picked || picked.has(entry.sourceAccountId ?? '')))
    .sort((a, b) => b.time.localeCompare(a.time))
  const q = search.value.trim().toLowerCase()
  if (!q) return list
  return list.filter((f) =>
    `${f.time} ${f.id} ${f.orderId} ${f.direction} ${f.comment} ${f.net} ${f.sourceAccountName ?? ''}`
      .toLowerCase()
      .includes(q),
  )
})

const summary = computed(() => {
  const funding = flows.value.filter(isExternalCashFlow)
  const deposits = funding.filter((t) => t.net > 0)
  const withdrawals = funding.filter((t) => t.net < 0)
  const totalIn = roundLedgerAmount(deposits.reduce((a, t) => a + t.net, 0))
  const totalOut = roundLedgerAmount(-withdrawals.reduce((a, t) => a + t.net, 0))
  return {
    count: flows.value.length,
    depositCount: deposits.length,
    withdrawalCount: withdrawals.length,
    totalIn,
    totalOut,
    net: roundLedgerAmount(totalIn - totalOut),
  }
})

const { sortKey, sortDir, toggleSort } = useTableSort('funds', () =>
  isGroupView.value ? sortKeys : sortKeys.filter(key => key !== 'account'),
)

const sortedFlows = computed(() => {
  const key = sortKey.value
  const dir = sortDir.value
  if (!key || !dir) return flows.value
  return [...flows.value].sort((a, b) => {
    let cmp = 0
    switch (key) {
      case 'account':
        cmp = compareText(a.sourceAccountName, b.sourceAccountName, dir)
        break
      case 'time':
        cmp = compareText(a.time, b.time, dir)
        break
      case 'kind':
        cmp = compareText(kindLabel(a), kindLabel(b), dir)
        break
      case 'orderId':
        cmp = compareText(a.orderId || a.id, b.orderId || b.id, dir)
        break
      case 'direction':
        cmp = compareText(a.direction, b.direction, dir)
        break
      case 'net':
        cmp = compareNullableNumber(a.net, b.net, dir)
        break
      case 'balance':
        cmp = compareNullableNumber(a.balance, b.balance, dir)
        break
      case 'comment':
        cmp = compareText(a.comment, b.comment, dir)
        break
    }
    return cmp || compareText(a.time, b.time, 'desc')
  })
})

const pageCount = computed(() =>
  Math.max(1, Math.ceil(sortedFlows.value.length / pageSize)),
)
const rows = computed(() => {
  const page = Math.min(currentPage.value, pageCount.value)
  const start = (page - 1) * pageSize
  return sortedFlows.value.slice(start, start + pageSize)
})

// 账户快照刷新会重建选项，只有实际选中的成员变化才需要重置页码。
watch([from, to, search, () => JSON.stringify(selectedAccounts.value), sortKey, sortDir], () => {
  currentPage.value = 1
})
watch(pageCount, (n) => {
  if (currentPage.value > n) currentPage.value = n
})

function resetDateFilter() {
  resetFundsFilters()
}

function kindLabel(entry: LedgerRecord) {
  if (!isExternalCashFlow(entry)) return translate('账务调整')
  return translate(entry.net > 0 ? '入金' : entry.net < 0 ? '出金' : '其他')
}
</script>

<template>
  <FilterPanel class="funds-filters" reset-label="清除筛选" @reset="resetDateFilter">
    <DateRangeFields v-model:from="from" v-model:to="to" />
    <AppSelect
      v-if="showAccountFilter"
      :label="translate('成员账户')"
      v-model="selectedAccounts"
      :options="accountOptions"
      multiple
      searchable
      :placeholder="translate('全部账户')"
    />
  </FilterPanel>

  <div class="kpi-grid funds-kpis">
    <div class="kpi blue">
      <span class="kpi-label">{{ translate('记录数') }}</span>
      <strong><CompactValue :compact="compactCount(summary.count)" :full="count(summary.count)" /></strong>
      <small>
        <CompactValue
          :compact="translate('入金 {deposits} / 出金 {withdrawals}', {
            deposits: compactCount(summary.depositCount), withdrawals: compactCount(summary.withdrawalCount),
          })"
          :full="translate('入金 {deposits} / 出金 {withdrawals}', {
            deposits: count(summary.depositCount), withdrawals: count(summary.withdrawalCount),
          })"
        />
      </small>
    </div>
    <div class="kpi green">
      <span class="kpi-label">{{ translate('总入金') }}</span>
      <strong><CompactValue :compact="compactMoney(summary.totalIn)" :full="narrowMoney(summary.totalIn)" /></strong>
    </div>
    <div class="kpi red">
      <span class="kpi-label">{{ translate('总出金') }}</span>
      <strong><CompactValue :compact="compactMoney(summary.totalOut)" :full="narrowMoney(summary.totalOut)" /></strong>
    </div>
    <div class="kpi" :class="summary.net >= 0 ? 'green' : 'red'">
      <span class="kpi-label">{{ translate('净流入') }}</span>
      <strong><CompactValue :compact="compactSigned(summary.net)" :full="narrowSigned(summary.net)" /></strong>
    </div>
  </div>

  <section class="panel">
    <div class="panel-title">
      <h2>
        {{ translate('出入金记录') }}
        <span class="count"><CompactValue :compact="compactCount(flows.length)" :full="count(flows.length)" /></span>
      </h2>
      <div class="table-actions">
        <div class="search">
          <Search :size="16" /><input
            v-model="search"
            :aria-label="translate('搜索时间、订单、备注或金额')"
            :placeholder="translate('搜索时间、订单、备注或金额')"
          />
        </div>
        <button class="button" type="button" :disabled="!sortedFlows.length" @click="exportCashflows(sortedFlows)">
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
              :label="translate('时间')"
              :active="sortKey === 'time'"
              :dir="sortDir"
              @sort="toggleSort('time', 'desc')"
            />
            <SortableTh
              :label="translate('类型')"
              :active="sortKey === 'kind'"
              :dir="sortDir"
              @sort="toggleSort('kind', 'asc')"
            />
            <SortableTh
              :label="translate('订单 / 成交')"
              :active="sortKey === 'orderId'"
              :dir="sortDir"
              @sort="toggleSort('orderId', 'desc')"
            />
            <SortableTh
              :label="translate('方向')"
              :active="sortKey === 'direction'"
              :dir="sortDir"
              @sort="toggleSort('direction', 'asc')"
            />
            <SortableTh
              :label="translate('金额')"
              :active="sortKey === 'net'"
              :dir="sortDir"
              numeric
              @sort="toggleSort('net', 'desc')"
            />
            <SortableTh
              :label="translate('结余')"
              :active="sortKey === 'balance'"
              :dir="sortDir"
              numeric
              @sort="toggleSort('balance', 'desc')"
            />
            <SortableTh
              :label="translate('备注')"
              :active="sortKey === 'comment'"
              :dir="sortDir"
              @sort="toggleSort('comment', 'asc')"
            />
          </tr>
        </thead>
        <tbody>
          <tr v-for="f in rows" :key="(f.sourceAccountId || '') + ':' + f.id + ':' + f.time + ':' + f.net">
            <td v-if="isGroupView" class="subtle">{{ f.sourceAccountName || '—' }}</td>
            <td>{{ f.time.replace('T', ' ') }}</td>
            <td>
              <span
                :class="[
                  'direction',
                  isExternalCashFlow(f) ? f.net > 0 ? 'buy' : 'sell' : '',
                ]"
                >{{ kindLabel(f) }}</span
              >
            </td>
            <td class="subtle">{{ f.orderId || f.id || '—' }}</td>
            <td class="subtle">{{ f.direction || '—' }}</td>
            <td class="numeric" :class="f.net >= 0 ? 'positive' : 'negative'">
              {{ signed(f.net) }}
            </td>
            <td class="numeric">
              {{
                f.balance !== null && f.balance !== undefined
                  ? money(f.balance)
                  : '—'
              }}
            </td>
            <td class="subtle">{{ f.comment || '—' }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-if="!rows.length" class="table-empty">
      {{
        report
          ? translate('暂无出入金记录。')
          : translate('导入交易报告或连接终端后查看资金明细。')
      }}
    </p>
    <div class="pagination">
      <span>
        <CompactValue
          :compact="translate('{count} 笔记录 · 每页 {pageSize} 笔', { count: compactCount(flows.length), pageSize })"
          :full="translate('{count} 笔记录 · 每页 {pageSize} 笔', { count: count(flows.length), pageSize })"
        />
      </span>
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
