<script setup lang="ts">
import AccountStrip from '../components/account/AccountStrip.vue'
import ReportSnapshot from '../components/account/ReportSnapshot.vue'
import PerformanceCharts from '../components/analysis/PerformanceCharts.vue'
import { Cable, FileSpreadsheet, RefreshCw, Upload } from 'lucide-vue-next'
import { useTradeWorkspace } from '../composables/useTradeWorkspace.ts'
import { translate } from '../i18n.ts'

const {
  trades,
  report,
  activeLiveAccount,
  hasActiveData,
  canRefreshTerminal,
  refreshingTerminal,
  refreshTerminal,
  openImport,
  openTerminalConnection,
} = useTradeWorkspace()
</script>
<template>
  <template v-if="hasActiveData || report || trades.length || activeLiveAccount || canRefreshTerminal">
    <AccountStrip />
    <ReportSnapshot />
    <PerformanceCharts v-if="trades.length || (report?.balanceCurve && report.balanceCurve.length > 1)" />
    <section v-else-if="canRefreshTerminal" class="panel dashboard-empty" aria-labelledby="sync-history-title">
      <div>
        <h2 id="sync-history-title">{{ translate('暂无交易历史数据') }}</h2>
        <p>{{ translate('账户数据与交易历史数据均支持在「设置」中配置自动更新间隔，也可在页面顶部点击更新图标随时手动更新。') }}</p>
      </div>
      <div class="heading-actions">
        <button type="button" class="button primary" :disabled="refreshingTerminal" @click="refreshTerminal()">
          <RefreshCw :size="15" :class="{ spin: refreshingTerminal }" />
          {{ translate(refreshingTerminal ? '更新中…' : '更新交易历史数据') }}
        </button>
      </div>
    </section>
  </template>
  <section v-else class="panel dashboard-empty" aria-labelledby="dashboard-empty-title">
    <div class="empty-icon"><FileSpreadsheet :size="26" /></div>
    <div>
      <h2 id="dashboard-empty-title">{{ translate('添加交易数据') }}</h2>
      <p>{{ translate('连接 MT4/MT5，或导入 Excel、CSV、HTML 交易报告。') }}</p>
    </div>
    <div class="heading-actions">
      <button type="button" class="button primary" @click="openTerminalConnection()"><Cable :size="16" />{{ translate('连接 MT4/MT5') }}</button>
      <button type="button" class="button" @click="openImport"><Upload :size="16" />{{ translate('导入报告') }}</button>
    </div>
  </section>
</template>
