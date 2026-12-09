<script setup lang="ts">
import { computed } from 'vue'
import { Upload, Cable, RefreshCw } from 'lucide-vue-next'
import { useTradeWorkspace } from '../../composables/useTradeWorkspace.ts'
import { titles } from '../../config/navigation.ts'
import { language, translate } from '../../i18n.ts'

const {
  page, trades, report, openImport, openTerminalConnection, busy, canRefreshTerminal,
  autoRefreshTerminal, connectedInTab, refreshingTerminal, refreshTerminal, lastRefresh, activeRefreshError,
  activeBridgeSource, activeBridgeEndpoint, activeBridgeWarning,
  hasActiveData,
} = useTradeWorkspace()
const terminalWarning = computed(() => activeBridgeWarning.value || activeRefreshError.value)
</script>

<template>
  <div class="page-heading">
    <div>
      <h1>{{ translate(titles[page][0]) }}</h1>
      <p>{{ translate(titles[page][1]) }}</p>
    </div>
    <div v-if="page !== 'dashboard' || trades.length || report || activeBridgeSource" class="heading-actions">
      <button v-if="canRefreshTerminal" class="button" :disabled="busy" @click="refreshTerminal()">
        <RefreshCw :size="15" />{{ translate('刷新终端数据') }}
      </button>
      <button class="button" :disabled="busy" @click="openImport">
        <Upload :size="16" />{{ translate('导入报告') }}
      </button>
      <button class="button primary" :disabled="busy" @click="openTerminalConnection">
        <Cable :size="16" />{{ translate('连接 MT4/MT5') }}
      </button>
    </div>
  </div>
  <div v-if="canRefreshTerminal && (activeBridgeSource || refreshingTerminal || activeRefreshError)" class="terminal-refresh-panel">
    <span v-if="activeBridgeSource">{{ translate('只读连接 · {endpoint}', { endpoint: activeBridgeEndpoint }) }}</span>
    <label v-if="connectedInTab && hasActiveData">
      <input v-model="autoRefreshTerminal" type="checkbox" />
      {{ translate('每分钟自动刷新') }}
    </label>
    <span v-if="refreshingTerminal" role="status">{{ translate('正在刷新终端数据…') }}</span>
    <span v-else-if="lastRefresh" role="status">
      {{ translate('上次刷新 {time}', { time: lastRefresh.toLocaleTimeString(language === 'zh' ? 'zh-CN' : 'en') }) }}
    </span>
    <p v-if="terminalWarning" class="error" role="alert">
      {{ terminalWarning }}
      <span v-if="connectedInTab && autoRefreshTerminal && hasActiveData">{{ translate('自动刷新已暂停。') }}</span>
    </p>
  </div>
</template>
