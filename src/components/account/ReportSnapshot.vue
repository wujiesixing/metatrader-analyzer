<script setup lang="ts">
import { language, translate } from "../../i18n.ts"

import { computed, ref } from 'vue'
import { AlertTriangle, ChevronDown, ChevronRight, RefreshCw } from 'lucide-vue-next'
import { useTradeWorkspace } from '../../composables/useTradeWorkspace.ts'
import { isExternalCashFlow } from '../../lib/reports/balanceLedger.ts'

const {
  report,
  currency,
  money,
  signed,
  compactMoney,
  compactSigned,
  compactCount,
  isGroupView,
  groupAggregation,
  activeLiveAccount,
  activeLiveTimestamp,
  canRefreshTerminal,
  refreshingTerminal,
  hasNewActivity,
  refreshTerminal,
  switchAccount,
  refreshAccountHistory,
  refreshingHistoryIds,
  busy,
} = useTradeWorkspace()

const membersExpanded = ref(true)
const timeLocale = computed(() => (language.value === 'zh' ? 'zh-CN' : 'en'))
const refreshLabel = computed(() =>
  isGroupView.value ? translate('刷新组内历史') : translate('刷新交易历史'),
)

const showSnapshot = computed(() => Boolean(report.value || activeLiveAccount.value))

const snapshotMetrics = computed(() => {
  const flows = (report.value?.cashflows ?? []).filter(isExternalCashFlow)
  const hasCashHistory = !!report.value?.balanceCurve?.length || !!report.value?.cashflows.length
  const deposits = flows.filter((t) => t.net > 0)
  const withdrawals = flows.filter((t) => t.net < 0)
  const totalDeposit = deposits.reduce((a, t) => a + t.net, 0)
  const totalWithdrawal = -withdrawals.reduce((a, t) => a + t.net, 0)
  const firstDeposit = deposits[0]?.net

  const live = activeLiveAccount.value
  const balance = live?.balance ?? report.value?.balance ?? report.value?.ledgerEndBalance
  const equity = live?.equity ?? report.value?.equity
  const floating = live?.floating ?? report.value?.floating

  return [
    { label: '结余', value: balance, signed: false },
    { label: '净值', value: equity, signed: false },
    ...(floating !== undefined ? [{ label: '浮动盈亏', value: floating, signed: true }] : []),
    {
      label: '初始入金',
      value: report.value?.initialDeposit ?? (report.value?.periodStart === 0 ? firstDeposit : undefined),
      signed: false,
    },
    { label: '期间出金', value: hasCashHistory ? totalWithdrawal : undefined, signed: false },
    { label: '期间入金', value: hasCashHistory ? totalDeposit : undefined, signed: false },
  ]
})

const subtitleText = computed(() => {
  const parts: string[] = []
  if (activeLiveTimestamp.value) {
    parts.push(translate('实时 {time}', { time: activeLiveTimestamp.value.toLocaleTimeString(timeLocale.value) }))
  }
  if (report.value?.date) parts.push(report.value.date)
  else if (!activeLiveTimestamp.value) parts.push(translate('导入时'))
  parts.push(groupAggregation.value?.mixedCurrency
    ? groupAggregation.value.currencies.join(' / ')
    : (activeLiveAccount.value?.currency || report.value?.currency || currency.value))
  return parts.join(' · ')
})

async function syncMember(id: string) {
  try {
    await refreshAccountHistory(id)
  } catch {}
}
</script>

<template>
  <section v-if="showSnapshot" class="panel report-overview">
    <div class="panel-title">
      <h2>{{ translate(isGroupView ? '账户组汇总快照' : '报告账户快照') }}</h2>
      <div class="snapshot-title-actions">
        <span class="subtle">{{ subtitleText }}</span>
        <button
          v-if="canRefreshTerminal"
          type="button"
          class="button compact-button refresh-history-button"
          :class="{ 'has-new-activity': hasNewActivity }"
          :disabled="busy || refreshingTerminal"
          :title="hasNewActivity ? translate('检测到账户结余或成交变动，点击同步最新交易历史') : undefined"
          @click="refreshTerminal()"
        >
          <RefreshCw :size="14" :class="{ spin: refreshingTerminal }" />{{ refreshLabel }}
          <span v-if="hasNewActivity" class="activity-dot" :aria-label="translate('有新交易')" />
        </button>
      </div>
    </div>
    <p v-if="groupAggregation?.mixedCurrency" class="mixed-currency-notice" role="status">
      <AlertTriangle :size="15" aria-hidden="true" />
      <span>
        {{ translate('当前分组包含多种币种（{currencies}），汇总金额按原值相加，未做汇率换算。', {
          currencies: groupAggregation.currencies.join(' / '),
        }) }}
      </span>
    </p>
    <div class="report-summary snapshot-metrics">
      <div v-for="metric in snapshotMetrics" :key="metric.label">
        <span>{{ translate(metric.label) }}</span>
        <b
          :class="metric.signed && metric.value !== undefined ? (metric.value >= 0 ? 'positive' : 'negative') : undefined"
          :title="metric.value === undefined ? undefined : (metric.signed ? signed(metric.value) : money(metric.value))"
        >
          {{ metric.value === undefined ? '—' : (metric.signed ? compactSigned(metric.value) : compactMoney(metric.value)) }}
        </b>
      </div>
    </div>
    <p v-if="report?.reconciliationDifference" class="footnote">
      {{ translate('账本与已识别资金变动相差 {value}。', { value: money(report.reconciliationDifference) }) }}
    </p>

    <div v-if="isGroupView && groupAggregation?.memberSummaries.length" class="group-members-block">
      <button
        type="button"
        class="group-members-toggle"
        :aria-expanded="membersExpanded"
        @click="membersExpanded = !membersExpanded"
      >
        <ChevronDown v-if="membersExpanded" :size="15" />
        <ChevronRight v-else :size="15" />
        <span>{{ translate('成员账户明细（{count}）', { count: groupAggregation.memberSummaries.length }) }}</span>
      </button>
      <div v-if="membersExpanded" class="table-wrap group-members-table-wrap">
        <table class="group-members-table">
          <thead>
            <tr>
              <th>{{ translate('账户') }}</th>
              <th>{{ translate('币种') }}</th>
              <th class="numeric">{{ translate('结余') }}</th>
              <th class="numeric">{{ translate('净值') }}</th>
              <th class="numeric">{{ translate('浮动盈亏') }}</th>
              <th class="numeric">{{ translate('交易笔数') }}</th>
              <th class="numeric">{{ translate('已平仓净盈亏') }}</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="member in groupAggregation.memberSummaries" :key="member.id">
              <td>
                <button
                  type="button"
                  class="member-link-button"
                  @click="switchAccount(member.id)"
                >
                  <span
                    v-if="member.linked"
                    :class="['picker-status-dot', member.live ? 'ok' : 'offline']"
                    aria-hidden="true"
                  />
                  <b>{{ member.name }}</b>
                  <span v-if="!member.linked" class="tag">{{ translate('报告') }}</span>
                  <span v-if="member.hasNewActivity" class="activity-dot inline-dot" :title="translate('有新交易')" />
                </button>
                <div v-if="member.detail" class="subtle member-subdetail">{{ member.detail }}</div>
              </td>
              <td>{{ member.currency }}</td>
              <td class="numeric" :title="member.balance !== undefined ? money(member.balance) : undefined">
                {{ member.balance !== undefined ? compactMoney(member.balance) : '—' }}
              </td>
              <td class="numeric" :title="member.equity !== undefined ? money(member.equity) : undefined">
                {{ member.equity !== undefined ? compactMoney(member.equity) : '—' }}
              </td>
              <td
                class="numeric"
                :class="member.floating !== undefined ? (member.floating >= 0 ? 'positive' : 'negative') : undefined"
                :title="member.floating !== undefined ? signed(member.floating) : undefined"
              >
                {{ member.floating !== undefined ? compactSigned(member.floating) : '—' }}
              </td>
              <td class="numeric" :title="member.tradeCount.toLocaleString()">
                {{ member.hasHistory ? compactCount(member.tradeCount) : '—' }}
              </td>
              <td
                class="numeric"
                :class="member.hasHistory ? (member.net >= 0 ? 'positive' : 'negative') : undefined"
                :title="member.hasHistory ? signed(member.net) : undefined"
              >
                {{ member.hasHistory ? compactSigned(member.net) : '—' }}
              </td>
              <td class="member-row-actions">
                <button
                  v-if="member.linked"
                  type="button"
                  class="icon-button"
                  :title="translate('刷新该账户交易历史')"
                  :aria-label="translate('刷新 {name} 的交易历史', { name: member.name })"
                  :disabled="busy || refreshingHistoryIds.has(member.id)"
                  @click="syncMember(member.id)"
                >
                  <RefreshCw :size="14" :class="{ spin: refreshingHistoryIds.has(member.id) }" />
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </section>
</template>
