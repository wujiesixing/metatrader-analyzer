<script setup lang="ts">
import AccountStrip from '../components/account/AccountStrip.vue'
import TradeFilters from '../components/analysis/TradeFilters.vue'
import PerformanceCharts from '../components/analysis/PerformanceCharts.vue'
import { useTradeWorkspace } from '../composables/useTradeWorkspace.ts'

const { report, trades } = useTradeWorkspace()
</script>
<template>
  <AccountStrip v-if="report || trades.length" />
  <TradeFilters v-if="trades.length" />
  <PerformanceCharts />
</template>
