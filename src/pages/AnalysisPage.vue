<script setup lang="ts">
import TradeFilters from '../components/analysis/TradeFilters.vue'
import PerformanceCharts from '../components/analysis/PerformanceCharts.vue'
import { useTradeWorkspace } from '../composables/useTradeWorkspace.ts'

const { trades } = useTradeWorkspace()
</script>
<template>
  <TradeFilters v-if="trades.length" />
  <PerformanceCharts />
</template>
