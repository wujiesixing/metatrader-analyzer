<script setup lang="ts">
import { translate } from "../../i18n.ts"

import { Info } from 'lucide-vue-next'
import { useTradeWorkspace } from '../../composables/useTradeWorkspace.ts'
const { sourceMode } = useTradeWorkspace()
</script>

<template>
  <div v-if="sourceMode === 'deals'" class="data-notice">
    <Info :size="16" /><span
      >{{ translate('部分平仓缺少对应的开仓记录。交易数包含这些平仓成交，开仓时间、价位、策略和费用可能缺失。') }}</span
    >
  </div>
</template>
