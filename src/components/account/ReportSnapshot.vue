<script setup lang="ts">
import { language, translate } from "../../i18n.ts"

import { computed, ref } from 'vue'
import { AlertTriangle, ChevronDown, ChevronRight, RefreshCw } from 'lucide-vue-next'
import CompactValue from '../CompactValue.vue'
import { useTradeWorkspace } from '../../composables/useTradeWorkspace.ts'
import { isExternalCashFlow } from '../../lib/reports/balanceLedger.ts'

const {
  report,
  currency,
  money,
  narrowMoney,
  narrowSigned,
  count,
  compactMoney,
  compactSigned,
  compactCount,
  isGroupView,
  groupAggregation,
  activeGroup,
  activeLiveAccount,
  activeLiveTimestamp,
  switchAccount,
  refreshAccountHistory,
  refreshingHistoryIds,
  busy,
} = useTradeWorkspace()

const membersExpanded = ref(true)
const timeLocale = computed(() => (language.value === 'zh' ? 'zh-CN' : 'en'))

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
    await refreshAccountHistory(id, { onlyAddress: activeGroup.value?.bridgeAddress })
  } catch {}
}
</script>

<template>
  <section v-if="showSnapshot" class="panel report-overview">
    <div class="panel-title">
      <h2>{{ translate(isGroupView ? '账户组汇总快照' : '报告账户快照') }}</h2>
      <span class="subtle">{{ subtitleText }}</span>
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
        <b :class="metric.signed && metric.value !== undefined ? (metric.value >= 0 ? 'positive' : 'negative') : undefined">
          <template v-if="metric.value === undefined">—</template>
          <CompactValue
            v-else
            :compact="metric.signed ? compactSigned(metric.value) : compactMoney(metric.value)"
            :full="metric.signed ? narrowSigned(metric.value) : narrowMoney(metric.value)"
          />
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
                    v-if="member.linked && !member.detached"
                    :class="['picker-status-dot', member.live ? 'ok' : 'offline']"
                    aria-hidden="true"
                  />
                  <b>{{ member.name }}</b>
                  <span v-if="member.detached" class="tag">{{ translate('已移出连接') }}</span>
                  <span v-if="!member.linked" class="tag">{{ translate('报告') }}</span>
                  <span v-if="member.hasNewActivity" class="activity-dot inline-dot" :title="translate('有新交易')" />
                </button>
                <div v-if="member.detail" class="subtle member-subdetail">{{ member.detail }}</div>
              </td>
              <td>{{ member.currency }}</td>
              <td class="numeric">
                <CompactValue
                  v-if="member.balance !== undefined"
                  :compact="compactMoney(member.balance)"
                  :full="narrowMoney(member.balance)"
                />
                <template v-else>—</template>
              </td>
              <td class="numeric">
                <CompactValue
                  v-if="member.equity !== undefined"
                  :compact="compactMoney(member.equity)"
                  :full="narrowMoney(member.equity)"
                />
                <template v-else>—</template>
              </td>
              <td
                class="numeric"
                :class="member.floating !== undefined ? (member.floating >= 0 ? 'positive' : 'negative') : undefined"
              >
                <CompactValue
                  v-if="member.floating !== undefined"
                  :compact="compactSigned(member.floating)"
                  :full="narrowSigned(member.floating)"
                />
                <template v-else>—</template>
              </td>
              <td class="numeric">
                <CompactValue
                  v-if="member.hasHistory"
                  :compact="compactCount(member.tradeCount)"
                  :full="count(member.tradeCount)"
                />
                <template v-else>—</template>
              </td>
              <td
                class="numeric"
                :class="member.hasHistory ? (member.net >= 0 ? 'positive' : 'negative') : undefined"
              >
                <CompactValue
                  v-if="member.hasHistory"
                  :compact="compactSigned(member.net)"
                  :full="narrowSigned(member.net)"
                />
                <template v-else>—</template>
              </td>
              <td class="table-actions-cell">
                <div class="table-actions-group">
                  <button
                    v-if="member.linked && !member.detached"
                    type="button"
                    class="table-action-btn"
                    :title="translate('刷新该账户交易历史')"
                    :aria-label="translate('刷新 {name} 的交易历史', { name: member.name })"
                    :disabled="busy || refreshingHistoryIds.has(member.id)"
                    @click="syncMember(member.id)"
                  >
                    <RefreshCw :size="14" :class="{ spin: refreshingHistoryIds.has(member.id) }" />
                  </button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </section>
</template>
