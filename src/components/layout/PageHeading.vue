<script setup lang="ts">
import { computed } from 'vue'
import { Upload, Cable, RefreshCw, X } from 'lucide-vue-next'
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
  hasNewActivity,
  refreshLiveAccount,
  refreshTerminal,
  groupRefreshProgress,
  cancelGroupRefresh,
  lastRefresh,
  historyFromOtherRoute,
  loadingHistory,
  lastFullRefresh,
  activeLiveTimestamp,
  activeRefreshError,
  activeBridgeSource,
  activeBridgeEndpoint,
  visibleBridgeAlerts,
  visibleOutdatedBridgeNotices,
  dismissBridgeAlert,
  dismissOutdatedBridge,
  dismissRefreshError,
} = useTradeWorkspace()

const timeLocale = computed(() => (language.value === 'zh' ? 'zh-CN' : 'en'))
const historyHint = computed(() => [
  hasNewActivity.value ? translate('检测到账户结余或成交变动，点击更新交易历史数据') : '',
  translate('手动刷新将重新读取全部交易历史。'),
  translate('上次同步 {time}', { time: lastRefresh.value?.toLocaleString(timeLocale.value) ?? '—' }),
  translate(isGroupView.value ? '组内最早的全量同步 {time}' : '上次全量同步 {time}', {
    time: lastFullRefresh.value?.toLocaleString(timeLocale.value) ?? '—',
  }),
].filter(Boolean).join('\n'))
const showStatusPanel = computed(() =>
  canRefreshTerminal.value ||
  Boolean(activeBridgeSource.value) ||
  refreshingTerminal.value,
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

  <!-- 顶部状态与手动更新栏（非消息类，不可关闭） -->
  <div v-if="showStatusPanel" class="terminal-refresh-panel">
    <span v-if="isGroupView && activeGroup">
      {{ translate('账户组 · {name}（{linked} 个连接账户）', {
        name: activeGroup.name,
        linked: groupAggregation?.linkedCount ?? 0,
      }) }}
    </span>
    <span v-else-if="activeBridgeSource">{{ translate('只读连接 · {endpoint}', { endpoint: activeBridgeEndpoint }) }}</span>

    <span class="status-metric-item" role="status">
      <template v-if="activeLiveTimestamp">
        {{ translate('账户数据 {time}', { time: activeLiveTimestamp.toLocaleTimeString(timeLocale) }) }}
      </template>
      <template v-else-if="refreshingLive">{{ translate('正在更新账户数据…') }}</template>
      <template v-else>{{ translate('账户数据 —') }}</template>
      <button
        type="button"
        class="inline-refresh-btn"
        :disabled="busy || refreshingLive"
        :title="translate('更新账户数据')"
        :aria-label="translate('更新账户数据')"
        @click="refreshLiveAccount()"
      >
        <RefreshCw :size="13" :class="{ spin: refreshingLive }" />
      </button>
    </span>

    <span class="status-metric-item" role="status">
      <template v-if="groupRefreshProgress">
        <span>
          {{ translate('正在更新组内交易历史数据 {done} / {total}', {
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
      <template v-else>
        <template v-if="refreshingTerminal">{{ translate('正在更新交易历史数据…') }}</template>
        <template v-else-if="loadingHistory">{{ translate('正在读取本地历史…') }}</template>
        <template v-else-if="historyFromOtherRoute">{{ translate('已显示其他连接保存的历史，更新后将使用本组连接。') }}</template>
        <template v-else-if="lastRefresh && !isGroupView && !trades.length">{{ translate('交易历史已同步 · 0 笔') }}</template>
        <template v-else-if="lastRefresh">
          {{ translate('交易历史数据 {time}', { time: lastRefresh.toLocaleTimeString(timeLocale) }) }}
        </template>
        <template v-else>{{ translate('交易历史尚未同步') }}</template>
        <button
          type="button"
          class="inline-refresh-btn"
          :class="{ 'has-new-activity': hasNewActivity }"
          :disabled="busy || refreshingTerminal"
          :title="historyHint"
          :aria-label="translate('更新交易历史数据')"
          @click="refreshTerminal()"
        >
          <RefreshCw :size="13" :class="{ spin: refreshingTerminal }" />
          <span v-if="hasNewActivity" class="activity-dot" :aria-label="translate('有新交易')" />
        </button>
      </template>
    </span>
  </div>

  <!-- 独立消息提醒条（彼此独立，可点击关闭） -->
  <div v-if="activeRefreshError" class="notice-banner error" role="alert">
    <div class="notice-banner-body">{{ activeRefreshError }}</div>
    <button
      type="button"
      class="banner-close-btn"
      :title="translate('关闭提示')"
      :aria-label="translate('关闭提示')"
      @click="dismissRefreshError"
    >
      <X :size="14" />
    </button>
  </div>

  <div
    v-for="alert in visibleBridgeAlerts"
    :key="alert.key"
    class="notice-banner error"
    role="alert"
  >
    <div class="notice-banner-body">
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
        <strong>{{ alert.host }} · {{ alert.accountLabel }}</strong> · {{ alert.message }}
      </template>
    </div>
    <button
      type="button"
      class="banner-close-btn"
      :title="translate('关闭提示')"
      :aria-label="translate('关闭提示')"
      @click="dismissBridgeAlert(alert)"
    >
      <X :size="14" />
    </button>
  </div>

  <div
    v-for="item in visibleOutdatedBridgeNotices"
    :key="item.address"
    class="notice-banner warning"
    role="status"
  >
    <div class="notice-banner-body">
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
    </div>
    <button
      type="button"
      class="banner-close-btn"
      :title="translate('关闭提示')"
      :aria-label="translate('关闭提示')"
      @click="dismissOutdatedBridge(item)"
    >
      <X :size="14" />
    </button>
  </div>
</template>
