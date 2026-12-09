<script setup lang="ts">
import { translate } from "../../i18n.ts"

import { computed } from 'vue'
import { useTradeWorkspace } from '../../composables/useTradeWorkspace.ts'
import { isExternalCashFlow } from '../../lib/reports/balanceLedger.ts'

const { report, currency, money, compactMoney } = useTradeWorkspace()

const snapshotMetrics = computed(() => {
  const flows = (report.value?.cashflows ?? []).filter(isExternalCashFlow)
  const hasCashHistory = !!report.value?.balanceCurve?.length || !!report.value?.cashflows.length
  const deposits = flows.filter((t) => t.net > 0)
  const withdrawals = flows.filter((t) => t.net < 0)
  const totalDeposit = deposits.reduce((a, t) => a + t.net, 0)
  const totalWithdrawal = -withdrawals.reduce((a, t) => a + t.net, 0)
  const firstDeposit = deposits[0]?.net
  return [
    { label: '结余', value: report.value?.balance ?? report.value?.ledgerEndBalance },
    { label: '净值', value: report.value?.equity },
    {
      label: '初始入金',
      value: report.value?.initialDeposit ?? (report.value?.periodStart === 0 ? firstDeposit : undefined),
    },
    { label: '期间出金', value: hasCashHistory ? totalWithdrawal : undefined },
    { label: '期间入金', value: hasCashHistory ? totalDeposit : undefined },
  ]
})
</script>

<template>
  <section v-if="report" class="panel report-overview">
    <div class="panel-title">
      <h2>{{ translate('报告账户快照') }}</h2>
      <span class="subtle"
        >{{ report.date || translate('导入时') }} · {{ report.currency || currency }}</span
      >
    </div>
    <div class="report-summary snapshot-metrics">
      <div v-for="metric in snapshotMetrics" :key="metric.label">
        <span>{{ translate(metric.label) }}</span>
        <b :title="metric.value === undefined ? undefined : money(metric.value)"
          >{{ metric.value === undefined ? '—' : compactMoney(metric.value) }}</b
        >
      </div>
    </div>
    <p v-if="report.reconciliationDifference" class="footnote">
      {{ translate('账本与已识别资金变动相差 {value}。', { value: money(report.reconciliationDifference) }) }}
    </p>
  </section>
</template>
