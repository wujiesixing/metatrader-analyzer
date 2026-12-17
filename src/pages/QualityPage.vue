<script setup lang="ts">
import ExecutionQuality from '../components/analysis/ExecutionQuality.vue'
import TradeFilters from '../components/analysis/TradeFilters.vue'
import { useTradeWorkspace } from '../composables/useTradeWorkspace.ts'
import { translate } from '../i18n.ts'

const { trades, report, activeBridgeSource, isGroupView, loadingHistory, refreshingTerminal } = useTradeWorkspace()
</script>

<template>
  <template v-if="trades.length">
    <TradeFilters />
    <ExecutionQuality />
  </template>
  <div v-else class="panel page-empty" role="status">
    {{ translate(loadingHistory ? '正在读取本地历史…'
      : refreshingTerminal ? '正在更新交易历史数据…'
      : report || activeBridgeSource || isGroupView ? '暂无交易历史数据'
      : '请先导入报告或连接 MT4/MT5。') }}
  </div>
</template>
