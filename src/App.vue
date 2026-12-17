<script setup lang="ts">
import { translate } from "./i18n.ts"

import { computed } from 'vue'
import type { Component } from 'vue'
import type { PageId } from './types/trading.ts'
import { provideTradeWorkspace } from './composables/useTradeWorkspace.ts'
import AppSidebar from './components/layout/AppSidebar.vue'
import AppTopbar from './components/layout/AppTopbar.vue'
import PageHeading from './components/layout/PageHeading.vue'
import DataNotice from './components/layout/DataNotice.vue'
import LocalDataNotice from './components/layout/LocalDataNotice.vue'
import StatusToast from './components/layout/StatusToast.vue'
import ImportDialog from './components/import/ImportDialog.vue'
import TerminalConnectDialog from './components/import/TerminalConnectDialog.vue'
import DashboardPage from './pages/DashboardPage.vue'
import AnalysisPage from './pages/AnalysisPage.vue'
import TradesPage from './pages/TradesPage.vue'
import FundsPage from './pages/FundsPage.vue'
import RulesPage from './pages/RulesPage.vue'
import CorrelationPage from './pages/CorrelationPage.vue'
import SlippagePage from './pages/SlippagePage.vue'
import SettingsPage from './pages/SettingsPage.vue'

const { page, mobile, accountsReady, activeAccountId } = provideTradeWorkspace()
const pages: Record<PageId, Component> = {
  dashboard: DashboardPage,
  analysis: AnalysisPage,
  trades: TradesPage,
  funds: FundsPage,
  strategies: RulesPage,
  symbols: RulesPage,
  correlation: CorrelationPage,
  slippage: SlippagePage,
  settings: SettingsPage,
}
const currentPage = computed(() => pages[page.value] || DashboardPage)
</script>

<template>
  <div class="app-shell">
    <AppSidebar />
    <div v-if="mobile" class="sidebar-overlay" @click="mobile = false" />
    <main>
      <AppTopbar />
      <div v-if="accountsReady" class="content">
        <PageHeading />
        <LocalDataNotice v-if="page === 'dashboard'" />
        <DataNotice />
        <component :is="currentPage" :key="page + ':' + activeAccountId" />
      </div>
      <div v-else class="content" role="status">{{ translate('正在加载本地数据…') }}</div>
    </main>
    <StatusToast />
    <ImportDialog v-if="accountsReady" />
    <TerminalConnectDialog v-if="accountsReady" />
  </div>
</template>
