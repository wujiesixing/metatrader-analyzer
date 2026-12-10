<script setup lang="ts">
import { computed } from 'vue'
import { Upload, Cable, X } from 'lucide-vue-next'
import { useTradeWorkspace } from '../../composables/useTradeWorkspace.ts'
import { titles } from '../../config/navigation.ts'
import { language, translate } from '../../i18n.ts'

const {
  page,
  trades,
  report,
  openImport,
  openTerminalConnection,
  busy,
  canRefreshTerminal,
  isGroupView,
  activeGroup,
  groupAggregation,
  refreshingTerminal,
  refreshingLive,
  groupRefreshProgress,
  cancelGroupRefresh,
  lastRefresh,
  activeLiveTimestamp,
  activeRefreshError,
  activeBridgeSource,
  activeBridgeEndpoint,
  flatBridgeAlerts,
  outdatedBridgeNotices,
} = useTradeWorkspace()

const timeLocale = computed(() => (language.value === 'zh' ? 'zh-CN' : 'en'))
const showRefreshPanel = computed(() =>
  canRefreshTerminal.value ||
  Boolean(activeBridgeSource.value) ||
  refreshingTerminal.value ||
  Boolean(activeRefreshError.value) ||
  flatBridgeAlerts.value.length > 0 ||
  outdatedBridgeNotices.value.length > 0,
)
</script>

<template>
  <div class="page-heading">
    <div>
      <h1>{{ translate(titles[page][0]) }}</h1>
      <p>{{ translate(titles[page][1]) }}</p>
    </div>
    <div v-if="page !== 'dashboard' || trades.length || report || activeBridgeSource || isGroupView" class="heading-actions">
      <button type="button" class="button" :disabled="busy" @click="openImport">
        <Upload :size="16" />{{ translate('导入报告') }}
      </button>
      <button type="button" class="button primary" :disabled="busy" @click="openTerminalConnection()">
        <Cable :size="16" />{{ translate('连接 MT4/MT5') }}
      </button>
    </div>
  </div>
  <div v-if="showRefreshPanel" class="terminal-refresh-panel">
    <span v-if="isGroupView && activeGroup">
      {{ translate('账户组 · {name}（{linked} 个连接账户）', {
        name: activeGroup.name,
        linked: groupAggregation?.linkedCount ?? 0,
      }) }}
    </span>
    <span v-else-if="activeBridgeSource">{{ translate('只读连接 · {endpoint}', { endpoint: activeBridgeEndpoint }) }}</span>

    <template v-if="groupRefreshProgress">
      <span role="status">
        {{ translate('正在更新组内交易数据 {done} / {total}', {
          done: groupRefreshProgress.completed,
          total: groupRefreshProgress.total,
        }) }}
        <template v-if="groupRefreshProgress.currentName"> · {{ groupRefreshProgress.currentName }}</template>
      </span>
      <button
        type="button"
        class="button compact-button"
        :disabled="groupRefreshProgress.cancelled"
        @click="cancelGroupRefresh"
      >
        <X :size="13" />{{ translate('取消') }}
      </button>
    </template>
    <span v-else-if="refreshingTerminal" role="status">{{ translate('正在更新交易数据…') }}</span>
    <template v-else>
      <span v-if="activeLiveTimestamp" role="status">
        {{ translate('账户数据 {time}', { time: activeLiveTimestamp.toLocaleTimeString(timeLocale) }) }}
      </span>
      <span v-else-if="refreshingLive" role="status">{{ translate('正在更新账户数据…') }}</span>
      <span v-if="lastRefresh" role="status">
        {{ translate('交易数据 {time}', { time: lastRefresh.toLocaleTimeString(timeLocale) }) }}
      </span>
      <span v-else-if="canRefreshTerminal" class="subtle" role="status">
        {{ translate('暂无交易数据，请点击查询或更新') }}
      </span>
    </template>

    <div v-if="activeRefreshError" class="error terminal-warnings" role="alert">
      <p>{{ activeRefreshError }}</p>
    </div>
    <ul v-if="flatBridgeAlerts.length" class="error terminal-warnings flat-bridge-alerts" role="alert">
      <li v-for="alert in flatBridgeAlerts" :key="alert.key">
        <template v-if="alert.kind === 'connection'">
          <strong>{{ alert.host }}</strong> · {{ alert.message }}
          <button
            type="button"
            class="alert-action-link"
            @click="openTerminalConnection(alert.address)"
          >
            {{ translate('重新连接') }}
          </button>
        </template>
        <template v-else>
          <strong>{{ alert.host }} · {{ alert.terminalLabel }}</strong> · {{ alert.message }}
        </template>
      </li>
    </ul>
    <ul v-if="outdatedBridgeNotices.length" class="bridge-update-notices" role="status">
      <li v-for="item in outdatedBridgeNotices" :key="item.address">
        <strong>{{ item.host }}</strong> ·
        {{ item.currentVersion
          ? translate('桥接程序版本较旧（当前 {current}，最新 {latest}），建议更新。', {
            current: item.currentVersion,
            latest: item.latestVersion,
          })
          : translate('桥接程序版本较旧（最新 {latest}），建议更新。', {
            latest: item.latestVersion,
          }) }}
        <button
          type="button"
          class="alert-action-link"
          @click="openTerminalConnection(item.address)"
        >
          {{ translate('下载新版') }}
        </button>
      </li>
    </ul>
  </div>
</template>
