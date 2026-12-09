<script setup lang="ts">
import { translate } from "../../i18n.ts"

import { computed } from 'vue'
import { useTradeWorkspace } from '../../composables/useTradeWorkspace.ts'
import { isExternalCashFlow } from '../../lib/reports/balanceLedger.ts'

const { report, currency, money } =
  useTradeWorkspace()

/** 入金为正、出金为负；初始入金取首笔正入金，否则用分析起始资金。 */
const cashSummary = computed(() => {
  const flows = (report.value?.cashflows ?? []).filter(isExternalCashFlow)
  const hasCashHistory = !!report.value?.balanceCurve?.length || !!report.value?.cashflows.length
  const deposits = flows.filter((t) => t.net > 0)
  const withdrawals = flows.filter((t) => t.net < 0)
  const totalDeposit = deposits.reduce((a, t) => a + t.net, 0)
  const totalWithdrawal = -withdrawals.reduce((a, t) => a + t.net, 0)
  const firstDeposit = deposits[0]?.net
  return {
    balance: report.value?.balance ?? report.value?.ledgerEndBalance,
    equity: report.value?.equity,
    initialDeposit: report.value?.initialDeposit ??
      (report.value?.periodStart === 0 ? firstDeposit : undefined),
    totalDeposit: hasCashHistory ? totalDeposit : undefined,
    totalWithdrawal: hasCashHistory ? totalWithdrawal : undefined,
  }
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
      <div>
        <span>{{ translate('结余') }}</span><b>{{ cashSummary.balance === undefined ? '—' : money(cashSummary.balance) }}</b>
      </div>
      <div>
        <span>{{ translate('净值') }}</span><b>{{ cashSummary.equity === undefined ? '—' : money(cashSummary.equity) }}</b>
      </div>
      <div>
        <span>{{ translate('初始入金') }}</span><b>{{ cashSummary.initialDeposit === undefined ? '—' : money(cashSummary.initialDeposit) }}</b>
      </div>
      <div>
        <span>{{ translate('期间出金') }}</span><b>{{ cashSummary.totalWithdrawal === undefined ? '—' : money(cashSummary.totalWithdrawal) }}</b>
      </div>
      <div>
        <span>{{ translate('期间入金') }}</span><b>{{ cashSummary.totalDeposit === undefined ? '—' : money(cashSummary.totalDeposit) }}</b>
      </div>
    </div>
    <p v-if="report.reconciliationDifference" class="footnote">
      {{ translate('账本与已识别资金变动相差 {value}。', { value: money(report.reconciliationDifference) }) }}
    </p>
  </section>
</template>
