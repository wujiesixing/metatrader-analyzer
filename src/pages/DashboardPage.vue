<script setup lang="ts">
import AccountStrip from '../components/account/AccountStrip.vue'
import ReportSnapshot from '../components/account/ReportSnapshot.vue'
import PerformanceCharts from '../components/analysis/PerformanceCharts.vue'
import { Cable, FileSpreadsheet, Upload } from 'lucide-vue-next'
import { useTradeWorkspace } from '../composables/useTradeWorkspace.ts'
import { translate } from '../i18n.ts'

const { trades, report, openImport, openTerminalConnection } = useTradeWorkspace()
</script>
<template>
  <template v-if="report || trades.length">
    <AccountStrip />
    <ReportSnapshot />
    <PerformanceCharts />
  </template>
  <section v-else class="panel dashboard-empty" aria-labelledby="dashboard-empty-title">
    <div class="empty-icon"><FileSpreadsheet :size="26" /></div>
    <div>
      <h2 id="dashboard-empty-title">{{ translate('添加交易数据') }}</h2>
      <p>{{ translate('连接 MT4/MT5，或导入 Excel、CSV、HTML 交易报告。') }}</p>
    </div>
    <div class="heading-actions">
      <button type="button" class="button primary" @click="openTerminalConnection"><Cable :size="16" />{{ translate('连接 MT4/MT5') }}</button>
      <button type="button" class="button" @click="openImport"><Upload :size="16" />{{ translate('导入报告') }}</button>
    </div>
  </section>
</template>
