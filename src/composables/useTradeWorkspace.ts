import {
  computed,
  reactive,
  ref,
  watch,
  provide,
  inject,
  onScopeDispose,
  getCurrentScope,
} from 'vue'
import type { InjectionKey } from 'vue'
import type {
  AccountGroup,
  ImportResult,
  WorkspaceState,
  WorkspaceOptions,
  PageId,
  RuleKind,
  ClassificationRule,
  Trade,
  LedgerRecord,
  MetaTraderPlatform,
  LiveAccountSnapshot,
} from '../types/trading.ts'
import {
  aggregateAccountGroup,
  hasMemberNewActivity,
} from '../lib/analytics/groupAggregation.ts'
import { fullSyncDue } from '../lib/reports/snapshotMerge.ts'
import { processSync } from '../lib/reports/processSync.ts'
import { isCurrency, isRecord } from '../lib/workspaceValidation.ts'
import type { DimensionStatExportRow } from '../lib/reports/importer.ts'
import type { SlippageDimension, SlippageRow, SlippageSide } from '../lib/analytics/slippage.ts'
import { pageToPath, parsePageFromPath } from '../lib/router.ts'
import type { AccountIdentity, LocalAccount, SavedBridgeSource } from '../lib/metatrader/localAccounts.ts'
import { readAccountBackup, sanitizeAccountForBackup } from '../lib/metatrader/accountBackup.ts'
import { bindRoute, reconcileRoster, routes, withConnectionMembers } from '../lib/metatrader/bridgeRoster.ts'
import {
  bridgeEndpoint,
  BridgeError,
  bridgeStatus,
  type BridgeProfile,
  type BridgeTerminal,
} from '../lib/metatrader/bridgeClient.ts'
import { isConnectionFailure, useBridgeConnections, type BridgeRoster, type FlatBridgeAlert } from './useBridgeConnections.ts'
import {
  accountLabel,
  accountDetail,
  accountDisplay,
  savedAccountName,
  accountReference,
  backtestLabel,
  canJoinGroup,
  defaultAccountId,
  groupIdPrefix,
  identityOf,
  isGroupId,
  reportAccountId,
  terminalAccountId,
} from '../lib/metatrader/localAccounts.ts'
import {
  browserLocalStorage,
  canSelectAccount,
  emptyWorkspace,
  hasAccountData,
  useAccountLibrary,
} from './useAccountLibrary.ts'
import { collectAssignments, ruleKind, sameRuleName } from '../lib/analytics/classificationRules.ts'
import { useRuleEditor } from './useRuleEditor.ts'
import { useTradeAnalytics } from './useTradeAnalytics.ts'
import { useChartOptions } from './useChartOptions.ts'
import { useViewPreferences } from './useViewPreferences.ts'
import { createTableSort } from './useTableSort.ts'
import { translate } from '../i18n.ts'

export type TradeWorkspace = ReturnType<typeof createTradeWorkspace>
export type AccountOptionSection = 'groups' | 'accounts' | 'reports'
export type TerminalStatusTone = 'ok' | 'warn' | 'offline' | 'none'

export interface AccountPickerOption {
  id: string
  name: string
  detail: string
  backtest: string
  hasData: boolean
  linked: boolean
  isGroup: boolean
  section: AccountOptionSection
  statusTone: TerminalStatusTone
  count: number
  current: boolean
}

export interface GroupRefreshProgress {
  groupId: string
  total: number
  completed: number
  currentName: string
  failed: Array<{ id: string; name: string; message: string }>
  cancelled: boolean
}

const workspaceKey: InjectionKey<TradeWorkspace> = Symbol('trade-workspace')
const bridgeUpdateNoticeKey = 'metatrader-analyzer-bridge-update-notice'
const accountAutoRefreshKey = 'metatrader-analyzer-account-auto-refresh'
const historyAutoRefreshKey = 'metatrader-analyzer-history-auto-refresh'
const accountRefreshSecondsKey = 'metatrader-analyzer-account-refresh-seconds'
const historyRefreshMinutesKey = 'metatrader-analyzer-history-refresh-minutes'
export const defaultAccountRefreshSeconds = 60
export const minAccountRefreshSeconds = 30
export const defaultHistoryRefreshMinutes = 10
export const minHistoryRefreshMinutes = 1

function parsePositiveInt(raw: string | null | undefined, fallback: number, min: number) {
  if (!raw) return fallback
  const parsed = Number(raw)
  return Number.isSafeInteger(parsed) && parsed >= min ? parsed : fallback
}
const rosterRecoverableErrors = new Set([
  'bridge_unavailable', 'bridge_timeout', 'offline', 'disconnected', 'not_signed_in', 'terminal_unavailable',
  'mt4_indicator_required', 'mt5_ipc_unavailable', 'account_mismatch', 'terminal_mismatch', 'remote_source_not_found',
  'remote_key_invalid', 'remote_origin_forbidden',
])
const pageAssetLoadError = /^(?:failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|unable to preload CSS for)\b/i

function compareSavedAccounts(first: LocalAccount, second: LocalAccount) {
  const a = first.bridgeSource
  const b = second.bridgeSource
  // 连接账户永远排在导入的报告上面。
  if (!a || !b) return Number(Boolean(b)) - Number(Boolean(a))
  return a.address.localeCompare(b.address) ||
    (a.terminalOrder ?? Number.MAX_SAFE_INTEGER) - (b.terminalOrder ?? Number.MAX_SAFE_INTEGER)
}

export function createTradeWorkspace({
  storage = browserLocalStorage(),
  confirm = (message) => globalThis.confirm?.(message) ?? false,
  print = () => globalThis.print?.(),
}: WorkspaceOptions = {}) {
  let noticeTimer: ReturnType<typeof setTimeout> | undefined
  const routeBase = import.meta.env?.BASE_URL ?? '/'
  const initialPage: PageId =
    typeof window !== 'undefined' && window.location
      ? parsePageFromPath(window.location.pathname, routeBase)
      : 'dashboard'
  const page = ref<PageId>(initialPage),
    mobile = ref(false),
    uploadOpen = ref(false),
    terminalOpen = ref(false),
    terminalPrefillAddress = ref(''),
    busy = ref(false),
    error = ref(''),
    terminalError = ref(''),
    notice = ref(''),
    pageReloadRequired = ref(false),
    currentPage = ref(1)

  const library = useAccountLibrary(storage, notify)
  const bridgeConnections = useBridgeConnections(storage)
  const liveByRoute = new Map<string, LiveAccountSnapshot>()
  const liveAccounts = reactive(new Map<string, LiveAccountSnapshot>())
  const lastLiveRefresh = ref<Date | undefined>(undefined)
  const lastStatusRefresh = ref<Date | undefined>(undefined)
  const refreshingLive = ref(false)
  const refreshingHistoryIds = reactive(new Set<string>())
  const groupRefreshProgress = ref<GroupRefreshProgress | null>(null)
  let groupRefreshCancelled = false
  let groupController: AbortController | undefined
  const activeRequests = new Set<AbortController>()

  const bridgeUpdateNoticeEnabled = ref(true)
  const accountAutoRefreshEnabled = ref(true)
  const historyAutoRefreshEnabled = ref(true)
  const accountRefreshSeconds = ref(defaultAccountRefreshSeconds)
  const historyRefreshMinutes = ref(defaultHistoryRefreshMinutes)
  try {
    if (storage?.getItem(bridgeUpdateNoticeKey) === 'false') {
      bridgeUpdateNoticeEnabled.value = false
    }
    if (storage?.getItem(accountAutoRefreshKey) === 'false') {
      accountAutoRefreshEnabled.value = false
    }
    if (storage?.getItem(historyAutoRefreshKey) === 'false') {
      historyAutoRefreshEnabled.value = false
    }
    accountRefreshSeconds.value = parsePositiveInt(
      storage?.getItem(accountRefreshSecondsKey),
      defaultAccountRefreshSeconds,
      minAccountRefreshSeconds,
    )
    historyRefreshMinutes.value = parsePositiveInt(
      storage?.getItem(historyRefreshMinutesKey),
      defaultHistoryRefreshMinutes,
      minHistoryRefreshMinutes,
    )
  } catch {}
  watch(bridgeUpdateNoticeEnabled, (enabled) => {
    try { storage?.setItem(bridgeUpdateNoticeKey, String(enabled)) } catch {}
  })
  watch(accountAutoRefreshEnabled, (enabled) => {
    try { storage?.setItem(accountAutoRefreshKey, String(enabled)) } catch {}
  })
  watch(historyAutoRefreshEnabled, (enabled) => {
    try { storage?.setItem(historyAutoRefreshKey, String(enabled)) } catch {}
  })
  watch(accountRefreshSeconds, (seconds) => {
    const normalized = Number.isSafeInteger(seconds) ? Math.max(minAccountRefreshSeconds, seconds) : defaultAccountRefreshSeconds
    if (normalized !== seconds) {
      accountRefreshSeconds.value = normalized
      return
    }
    try { storage?.setItem(accountRefreshSecondsKey, String(normalized)) } catch {}
  })
  watch(historyRefreshMinutes, (minutes) => {
    const normalized = Number.isSafeInteger(minutes) ? Math.max(minHistoryRefreshMinutes, minutes) : defaultHistoryRefreshMinutes
    if (normalized !== minutes) {
      historyRefreshMinutes.value = normalized
      return
    }
    try { storage?.setItem(historyRefreshMinutesKey, String(normalized)) } catch {}
  })
  const outdatedBridgeNotices = computed(() =>
    bridgeUpdateNoticeEnabled.value ? bridgeConnections.outdatedBridges.value : [],
  )
  const dismissedAlerts = reactive(new Map<string, string>())
  const dismissedUpdates = reactive(new Map<string, string>())

  const isGroupView = computed(() => library.activeGroup.value !== null)
  const viewPrefs = useViewPreferences(library.activeId, page, isGroupView, storage)
  const {
    analysisFilters,
    tradesFilters,
    filters,
    search,
    fundsFilters,
    performanceSplit,
    performanceMode,
    corrBy,
    corrView,
    corrFilters,
    corrSettings,
    openingSettings,
  } = viewPrefs
  const activeGroup = computed(() => library.activeGroup.value)
  const activeGroupMembers = computed<LocalAccount[]>(() => {
    const group = activeGroup.value
    if (!group) return []
    return group.accountIds
      .map((id) => library.accounts.get(id))
      .filter((item): item is LocalAccount => Boolean(item && canJoinGroup(item)))
  })
  const globalRules = computed<ClassificationRule[]>({
    get: () => library.globalRules.value,
    set: (value) => { void library.saveGlobalRules(value) },
  })
  // Live balances change every minute. Reuse the expensive history projection
  // until the member data or rules change, and merge once per group read.
  const groupHistory = computed<ReturnType<typeof aggregateAccountGroup> | null>((previous) => {
    const group = activeGroup.value
    if (!group) return null
    if (groupRefreshProgress.value?.groupId === group.id && previous?.group === group) return previous
    return aggregateAccountGroup(group, activeGroupMembers.value, new Map(), library.globalRules.value)
  })
  const groupAggregation = computed(() => {
    const history = groupHistory.value
    return history ? aggregateAccountGroup(history.group, history.members, liveAccounts, [], history) : null
  })

  const singleSourceMode = library.field('sourceMode'),
    singleReport = library.field('report'),
    singleTrades = library.field('trades'),
    singleInitial = library.field('initial'),
    singleCurrency = library.field('currency'),
    singleRules = library.field('rules'),
    singleAccount = library.field('account')

  const sourceMode = computed<WorkspaceState['sourceMode']['value']>({
    get: () => groupAggregation.value ? groupAggregation.value.sourceMode : singleSourceMode.value,
    set: (value) => { if (!isGroupView.value) singleSourceMode.value = value },
  })
  const report = computed<WorkspaceState['report']['value']>({
    get: () => groupAggregation.value ? groupAggregation.value.report : singleReport.value,
    set: (value) => { if (!isGroupView.value) singleReport.value = value },
  })
  const trades = computed<WorkspaceState['trades']['value']>({
    get: () => groupAggregation.value ? groupAggregation.value.trades : singleTrades.value,
    set: (value) => { if (!isGroupView.value) singleTrades.value = value },
  })
  const initial = computed<WorkspaceState['initial']['value']>({
    get: () => groupAggregation.value ? groupAggregation.value.initial : singleInitial.value,
    set: (value) => { if (!isGroupView.value) singleInitial.value = value },
  })
  const currency = computed<WorkspaceState['currency']['value']>({
    get: () => groupAggregation.value ? groupAggregation.value.currency : singleCurrency.value,
    set: (value) => { if (!isGroupView.value) singleCurrency.value = value },
  })
  const rules = computed<WorkspaceState['rules']['value']>({
    get: () => activeGroup.value ? (activeGroup.value.rules ?? []) : singleRules.value,
    set: (value) => {
      if (activeGroup.value) {
        const next: AccountGroup = {
          ...activeGroup.value,
          rules: value.length ? value : undefined,
          updatedAt: Date.now(),
        }
        void library.saveGroup(next, false)
        return
      }
      singleRules.value = value
    },
  })
  const account = computed<WorkspaceState['account']['value']>({
    get: () => activeGroup.value ? activeGroup.value.name : singleAccount.value,
    set: (value) => {
      if (activeGroup.value) {
        const trimmed = value.trim()
        if (trimmed && trimmed !== activeGroup.value.name) {
          void updateGroup(activeGroup.value.id, { name: trimmed })
        }
        return
      }
      singleAccount.value = value
    },
  })

  const activeLiveAccount = computed(() =>
    !isGroupView.value ? liveAccounts.get(library.activeId.value) : undefined,
  )
  const hasActiveData = computed(() =>
    groupAggregation.value
      ? groupAggregation.value.hasData
      : hasAccountData(library.active.value) || Boolean(activeLiveAccount.value),
  )
  const activeIdentity = computed(() => isGroupView.value ? undefined : library.active.value.identity)
  // History failures belong to one account on one bridge. Transport failures
  // are tracked by useBridgeConnections and apply to all accounts on that bridge.
  const failedReads = reactive(new Set<string>())
  const readKey = (id: string, route: BridgeProfile) => JSON.stringify([id, route.address, route.bridgeId])
  function readRoutes(item: LocalAccount, onlyAddress?: string) {
    const available = routes(item.bridgeSource)
    if (onlyAddress) return available.filter((route) => route.address === onlyAddress)
    const order = bridgeConnections.profiles.value.map(({ address }) => address)
    function rank(route: typeof available[number]) {
      const status = bridgeConnections.terminalStatus(route)
      const failed = failedReads.has(readKey(item.id, route)) || (status && status !== 'ready' && status !== 'checking')
      const position = order.indexOf(route.address)
      return (failed ? order.length + 1 : 0) + (position < 0 ? order.length : position)
    }
    return available.sort((a, b) => rank(a) - rank(b))
  }

  const activeBridgeSource = computed(() => {
    if (isGroupView.value) return
    const item = library.active.value
    const first = readRoutes(item)[0]
    return first && bindRoute(item.bridgeSource, first)
  })
  const hasActiveAccount = computed(() =>
    isGroupView.value ? Boolean(activeGroup.value) : canSelectAccount(library.active.value),
  )
  const activeBridgeEndpoint = computed(() =>
    activeBridgeSource.value ? new URL(activeBridgeSource.value.address).host : '',
  )
  const groupLinkedMembers = computed(() =>
    activeGroupMembers.value.filter((member) => member.bridgeSource && !member.bridgeSource.detached),
  )
  const canRefreshTerminal = computed(() =>
    isGroupView.value ? groupLinkedMembers.value.length > 0 : Boolean(activeBridgeSource.value),
  )
  const connectedInTab = computed(() => {
    if (isGroupView.value) {
      return groupLinkedMembers.value.some((member) =>
        readRoutes(member, activeGroup.value?.bridgeAddress).some(bridgeConnections.isConnected),
      )
    }
    return readRoutes(library.active.value).some(bridgeConnections.isConnected)
  })
  const refreshingTerminal = computed(() => {
    if (isGroupView.value) {
      return Boolean(groupRefreshProgress.value) || groupLinkedMembers.value.some((m) => refreshingHistoryIds.has(m.id))
    }
    return refreshingHistoryIds.has(library.activeId.value)
  })
  const hasNewActivity = computed(() => {
    if (groupAggregation.value) return groupAggregation.value.hasAnyNewActivity
    return hasMemberNewActivity(library.active.value, activeLiveAccount.value)
  })
  const historyFromOtherRoute = computed(() => {
    const address = activeGroup.value?.bridgeAddress
    return Boolean(address && groupLinkedMembers.value.some(item =>
      item.bridgeSource?.captured && item.bridgeSource.address !== address))
  })
  const lastRefresh = computed(() => {
    if (isGroupView.value) {
      const timestamps = groupLinkedMembers.value
        .map((member) => member.bridgeSource?.captured)
        .filter((value): value is number => value !== undefined)
      return timestamps.length ? new Date(Math.max(...timestamps) * 1000) : undefined
    }
    const captured = activeBridgeSource.value?.captured
    return captured !== undefined && hasAccountData(library.active.value) ? new Date(captured * 1000) : undefined
  })
  const lastFullRefresh = computed(() => {
    const members = isGroupView.value ? groupLinkedMembers.value : [library.active.value]
    if (historyFromOtherRoute.value) return undefined
    const times = members.map((member) => member.bridgeSource?.lastFullSync ?? 0)
    const oldest = times.length ? Math.min(...times) : 0
    return oldest ? new Date(oldest) : undefined
  })
  const activeLiveTimestamp = computed(() => {
    if (isGroupView.value) {
      const timestamps = groupLinkedMembers.value
        .map((member) => liveAccounts.get(member.id)?.captured)
        .filter((value): value is number => value !== undefined)
      return timestamps.length ? new Date(Math.max(...timestamps) * 1000) : undefined
    }
    return activeLiveAccount.value ? new Date(activeLiveAccount.value.captured * 1000) : undefined
  })

  const refreshError = ref<{ accountId: string; message: string; code?: string; failedAt: number }>()
  const activeRefreshError = computed(() =>
    refreshError.value?.accountId === library.activeId.value ? refreshError.value.message : '',
  )
  const activeStatusKey = computed(() => {
    const binding = activeBridgeSource.value
    return binding ? JSON.stringify([library.activeId.value, binding.address, binding.bridgeId, binding.sourceId]) : ''
  })
  const statusIssue = ref<{ key: string; code: string }>()
  const activeStatusCode = computed(() => statusIssue.value?.key === activeStatusKey.value ? statusIssue.value.code : undefined)
  const lastRosterCheck = new Map<string, number>()
  const historyAttempts = new Map<string, number>()
  function historyDue(item: LocalAccount, onlyAddress?: string) {
    const route = readRoutes(item, onlyAddress).find(bridgeConnections.isConnected)
    if (!route) return false
    const source = bindRoute(item.bridgeSource, route)
    const last = Math.max(source.lastSync ?? 0, historyAttempts.get(bridgeRouteKey(route)) ?? 0)
    const elapsed = Date.now() - last
    return !last || elapsed < 0 || elapsed + 100 >= historyRefreshMinutes.value * 60_000
  }

  const activeBridgeWarning = computed(() => {
    if (!activeStatusKey.value) return ''
    const code = activeStatusCode.value
    if (code === 'remote_source_not_found') return ''
    if (!connectedInTab.value && code !== 'remote_key_invalid' && code !== 'bridge_identity_changed') {
      return bridgeStatus('bridge_pairing_required')
    }
    return code ? bridgeStatus(code) : ''
  })

  /** 所有已保存桥接的异常（连接离线/未认证 + 全部桥接下的异常终端），全部平铺列出。 */
  const flatBridgeAlerts = computed<FlatBridgeAlert[]>(() => {
    const alerts = [...bridgeConnections.allAlerts.value]
    const seen = new Set(alerts.map((item) => item.key))
    const binding = activeBridgeSource.value
    if (binding && activeBridgeWarning.value) {
      const code = activeStatusCode.value ?? 'bridge_pairing_required'
      const host = new URL(binding.address).host
      const isConn = code === 'bridge_unavailable' || code === 'bridge_pairing_required' ||
        code === 'remote_key_invalid' || code === 'bridge_identity_changed'
      const key = isConn ? `conn:${binding.address}` : `term:${binding.address}:${binding.sourceId}`
      // A combined account can already have one alert per affected terminal.
      if (!seen.has(key) && !alerts.some((item) => item.address === binding.address && item.code === code)) {
        alerts.unshift({
          key,
          kind: isConn ? 'connection' : 'terminal',
          address: binding.address,
          host,
          bridgeId: binding.bridgeId,
          ...(isConn ? {} : { terminalId: binding.sourceId, accountLabel: activeIdentity.value ? accountDisplay(activeIdentity.value) : account.value }),
          code,
          message: activeBridgeWarning.value,
        })
      }
    }
    return alerts
  })

  // 当已关闭的告警恢复消失后自动移除记录，确保未来再次异常时重新提醒。
  watch(flatBridgeAlerts, (alerts) => {
    const activeKeys = new Set(alerts.map((item) => item.key))
    for (const key of [...dismissedAlerts.keys()]) {
      if (!activeKeys.has(key)) dismissedAlerts.delete(key)
    }
  })
  watch(outdatedBridgeNotices, (notices) => {
    const activeAddresses = new Set(notices.map((item) => item.address))
    for (const address of [...dismissedUpdates.keys()]) {
      if (!activeAddresses.has(address)) dismissedUpdates.delete(address)
    }
  })

  const visibleBridgeAlerts = computed(() =>
    flatBridgeAlerts.value.filter((alert) => dismissedAlerts.get(alert.key) !== `${alert.code}:${alert.message}`),
  )
  const visibleOutdatedBridgeNotices = computed(() =>
    outdatedBridgeNotices.value.filter(
      (item) => dismissedUpdates.get(item.address) !== `${item.currentVersion}->${item.latestVersion}`,
    ),
  )

  function dismissBridgeAlert(alert: FlatBridgeAlert) {
    dismissedAlerts.set(alert.key, `${alert.code}:${alert.message}`)
  }
  function dismissOutdatedBridge(item: { address: string; currentVersion: string; latestVersion: string }) {
    dismissedUpdates.set(item.address, `${item.currentVersion}->${item.latestVersion}`)
  }
  function dismissRefreshError() {
    refreshError.value = undefined
  }

  function terminalStatusTone(accountItem: LocalAccount, onlyAddress?: string): TerminalStatusTone {
    const binding = readRoutes(accountItem, onlyAddress)[0]
    if (!binding) return 'none'
    const status = bridgeConnections.terminalStatus(binding)
    if (status === 'ready') return 'ok'
    if (status === 'offline' || status === 'connection_error' || status === 'unauthenticated') return 'offline'
    if (status && status !== 'checking') return 'warn'
    return liveAccounts.has(accountItem.id) ? 'ok' : 'none'
  }

  function formatAccountDetail(item: LocalAccount, includeOrigin = false) {
    const { workspace, identity, bridgeSource } = item
    const hasData = hasAccountData(item)
    const backtest = backtestLabel(item.deferred ?? workspace.report)
    const platform = item.deferred?.platform ?? workspace.report?.platform ?? identity?.platform
    return [
      includeOrigin && backtest,
      includeOrigin && !bridgeSource && translate('导入的报告'),
      !bridgeSource && !backtest && !identity && platform?.toUpperCase(),
      bridgeSource?.detached && translate('已移出连接'),
      !backtest && accountDetail(item),
      !hasData && !liveAccounts.has(item.id) && translate('没有交易数据'),
    ].filter(Boolean).join(' · ')
  }

  const savedAccounts = computed(() => {
    const groupsByAccount = new Map<string, string[]>()
    for (const group of library.groups.values()) {
      for (const memberId of group.accountIds) {
        const names = groupsByAccount.get(memberId) ?? []
        names.push(group.name)
        groupsByAccount.set(memberId, names)
      }
    }
    return [...library.accounts.values()]
      .filter((item) => item.id !== defaultAccountId || hasAccountData(item) || item.workspace.rules.length > 0)
      .sort(compareSavedAccounts)
      .map((item) => {
        const { workspace, bridgeSource } = item
        const hasData = hasAccountData(item)
        const action = !bridgeSource || bridgeSource.detached ? 'delete'
          : hasData ? 'clear' : 'forget'
        const backtest = backtestLabel(item.deferred ?? workspace.report)
        return {
          id: item.id,
          name: savedAccountName(item),
          detail: formatAccountDetail(item, false),
          backtest,
          hasData,
          action,
          linked: Boolean(bridgeSource),
          detached: Boolean(bridgeSource?.detached),
          joinable: canJoinGroup(item),
          groupNames: groupsByAccount.get(item.id) ?? [],
          currency: liveAccounts.get(item.id)?.currency || workspace.report?.currency || workspace.currency,
          statusTone: terminalStatusTone(item),
          count: item.deferred?.count ?? workspace.trades.length,
          current: item.id === library.activeId.value,
        }
      })
  })

  const settingsGroups = computed(() => [...library.groups.values()]
    .map((group) => {
      const members = group.accountIds
        .map((id) => library.accounts.get(id))
        .filter((item): item is LocalAccount => Boolean(item && canJoinGroup(item)))
      const linkedMembers = members.filter((m) => Boolean(m.bridgeSource))
      const reportCount = members.length - linkedMembers.length
      const tones = linkedMembers.map((member) => terminalStatusTone(member, group.bridgeAddress))
      let statusTone: TerminalStatusTone = 'none'
      if (tones.some((tone) => tone === 'offline')) statusTone = 'offline'
      else if (tones.some((tone) => tone === 'warn')) statusTone = 'warn'
      else if (tones.some((tone) => tone === 'ok')) statusTone = 'ok'
      const detail = [
        translate(group.bridgeAddress ? '自动组' : '手动组'),
        linkedMembers.length > 0 && translate('{count} 个账户', { count: linkedMembers.length }),
        reportCount > 0 && translate('{count} 份报告', { count: reportCount }),
        group.bridgeAddress && new URL(group.bridgeAddress).host,
      ].filter(Boolean).join(' · ')
      return {
        id: group.id,
        name: group.name,
        accountIds: members.map((m) => m.id),
        memberNames: members.map(savedAccountName),
        memberCount: members.length,
        bridgeAddress: group.bridgeAddress,
        detail,
        statusTone,
        count: members.reduce((sum, m) => sum + (m.deferred?.count ?? m.workspace.trades.length), 0),
        current: group.id === library.activeId.value,
        createdAt: group.createdAt,
      }
    })
    .filter((group) => group.memberCount > 0 || group.bridgeAddress)
    .sort((a, b) => a.createdAt - b.createdAt || a.name.localeCompare(b.name, 'zh')),
  )
  const savedGroups = computed(() => settingsGroups.value.filter((group) => group.memberCount > 0))

  const groupEligibleAccounts = computed(() => [...library.accounts.values()]
    .filter(canJoinGroup)
    .sort(compareSavedAccounts)
    .map((item) => ({
      id: item.id,
      name: savedAccountName(item),
      detail: formatAccountDetail(item, true),
      linked: Boolean(item.bridgeSource),
      platform: item.workspace.report?.platform ?? item.identity?.platform,
      currency: liveAccounts.get(item.id)?.currency || item.workspace.report?.currency || item.workspace.currency,
    })),
  )

  /** 侧边栏切换器：组 → 连接账户 → 导入的报告（报告永远在连接账户下面）。 */
  const accountOptions = computed<AccountPickerOption[]>(() => {
    const groupItems: AccountPickerOption[] = savedGroups.value.map((group) => ({
      id: group.id,
      name: group.name,
      detail: group.detail,
      backtest: '',
      hasData: true,
      linked: true,
      isGroup: true,
      section: 'groups',
      statusTone: group.statusTone,
      count: group.count,
      current: group.current,
    }))
    const accountItems: AccountPickerOption[] = savedAccounts.value
      .filter((item) => item.hasData || item.linked)
      .map((item) => ({
        ...item,
        detail: [item.backtest, !item.linked && translate('导入的报告'), item.detail].filter(Boolean).join(' · '),
        isGroup: false,
        section: item.linked ? 'accounts' : 'reports',
      }))
    return [...groupItems, ...accountItems]
  })

  const backupAccounts = computed(() => [...library.accounts.values()]
    .filter((item) => canSelectAccount(item) || item.workspace.rules.length > 0))
  const backupCount = computed(() => backupAccounts.value.length)
  const archivedAccounts = computed(() => [...library.accounts.values()]
    .filter((item) => item.workspace.rules.length)
    .sort(compareSavedAccounts)
    .map((item) => ({
      id: item.id,
      name: savedAccountName(item),
      label: accountLabel(item),
      linked: Boolean(item.bridgeSource),
      rules: item.workspace.rules,
      current: item.id === library.activeId.value,
    })))
  const archivedGroups = computed(() => [...library.groups.values()]
    .filter((group) => Boolean(group.rules?.length))
    .sort((a, b) => a.createdAt - b.createdAt || a.name.localeCompare(b.name, 'zh'))
    .map((group) => ({
      id: group.id,
      label: group.name,
      rules: group.rules ?? [],
      current: group.id === library.activeId.value,
    })))

  watch([page, library.ready], async ([selected, ready]) => {
    if (!ready || !['strategies', 'symbols'].includes(selected)) return
    try { await library.ensureAll() } catch { notify(translate('无法读取本地历史，请刷新页面。')) }
  }, { immediate: true })
  const currentRuleKind = computed<RuleKind>(() => page.value === 'symbols' ? 'symbol' : 'strategy')
  const matchesRulePage = (rule: ClassificationRule) => ruleKind(rule) === currentRuleKind.value
  const ruleTables = computed(() => {
    const currentId = library.activeId.value
    const rows = collectAssignments([...archivedGroups.value, ...archivedAccounts.value])
      .filter((row) => matchesRulePage(row.rule))
    return {
      current: [
        ...rows.filter((row) => row.ids.includes(currentId)),
        ...globalRules.value.filter(matchesRulePage).map((rule) => ({ ids: ['global'], rule })),
      ],
      other: rows.filter((row) => !row.ids.includes(currentId)),
    }
  })
  const ruleEditor = useRuleEditor(library, currentRuleKind, busy, refreshingHistoryIds, notify, confirm)
  const { ruleName, cancelEditRule, symbolRules } = ruleEditor

  const state: WorkspaceState = {
    sourceMode,
    report,
    trades,
    initial,
    currency,
    rules,
    account,
    page,
    mobile,
    uploadOpen,
    busy,
    error,
    notice,
    search,
    currentPage,
    performanceSplit,
    performanceMode,
    corrBy,
    corrView,
    corrFilters,
    corrSettings,
    openingSettings,
    ruleName,
    filters,
  }
  const analytics = useTradeAnalytics(state, isGroupView, library.globalRules)
  const charts = useChartOptions({ ...state, ...analytics })

  watch([filters, search], () => { currentPage.value = 1 }, { deep: true })

  // --- 可配置自动轮询调度（账户数据默认 60s 最小 30s；交易历史数据默认 10m 最小 1m） ---
  async function runAutoRefreshCycle() {
    if (!library.ready.value || refreshingLive.value) return
    const now = Date.now()
    const due = new Set(bridgeConnections.profiles.value.filter(({ address }) => {
      const last = lastRosterCheck.get(address)
      return !last || last > now || now - last + 100 >= accountRefreshSeconds.value * 1000
    }).map(item => item.address))
    if (due.size) await checkTerminalStatus(false, due)
  }

  if (getCurrentScope()) {
    const visible = typeof document !== 'undefined'
    const browserWindow = typeof window !== 'undefined' ? window : undefined
    const onPreloadError = (event: Event & { payload?: unknown }) => {
      recordPageAssetFailure(event.payload)
    }
    const onPopState = () => {
      if (!browserWindow?.location) return
      page.value = parsePageFromPath(browserWindow.location.pathname, routeBase)
      mobile.value = false
    }
    browserWindow?.addEventListener('vite:preloadError', onPreloadError)
    browserWindow?.addEventListener('popstate', onPopState)

    async function checkOnFocusOrSwitch() {
      if (document.visibilityState !== 'visible' || terminalOpen.value || uploadOpen.value || busy.value) return
      if (accountAutoRefreshEnabled.value) await runAutoRefreshCycle()
      if (historyAutoRefreshEnabled.value && !refreshingTerminal.value && canRefreshTerminal.value &&
          connectedInTab.value && !activeBridgeWarning.value) await refreshTerminal(true, true)
    }
    function onVisibilityChange() { void checkOnFocusOrSwitch() }

    let accountTimer: ReturnType<typeof setInterval> | undefined
    let historyTimer: ReturnType<typeof setInterval> | undefined

    if (visible) {
      watch(
        [library.ready, connectedInTab, library.activeId, terminalOpen, uploadOpen],
        checkOnFocusOrSwitch,
        { immediate: true },
      )
      watch([accountAutoRefreshEnabled, accountRefreshSeconds], ([enabled, seconds]) => {
        clearInterval(accountTimer)
        accountTimer = undefined
        if (!enabled) return
        const ms = Math.max(minAccountRefreshSeconds, seconds) * 1000
        accountTimer = setInterval(() => {
          if (document.visibilityState === 'visible' && !terminalOpen.value && !uploadOpen.value) {
            void runAutoRefreshCycle()
          }
        }, ms)
      }, { immediate: true })
      watch([historyAutoRefreshEnabled, historyRefreshMinutes], ([enabled, minutes]) => {
        clearInterval(historyTimer)
        historyTimer = undefined
        if (!enabled) return
        const ms = Math.max(minHistoryRefreshMinutes, minutes) * 60_000
        historyTimer = setInterval(() => {
          if (
            document.visibilityState === 'visible' &&
            !terminalOpen.value &&
            !uploadOpen.value &&
            canRefreshTerminal.value &&
            connectedInTab.value &&
            !refreshingTerminal.value &&
            !activeBridgeWarning.value
          ) {
            void refreshTerminal(true, true)
          }
        }, ms)
      }, { immediate: true })
      document.addEventListener('visibilitychange', onVisibilityChange)
    }

    onScopeDispose(() => {
      clearTimeout(noticeTimer)
      groupController?.abort()
      for (const controller of activeRequests) controller.abort()
      clearInterval(accountTimer)
      clearInterval(historyTimer)
      if (visible) document.removeEventListener('visibilitychange', onVisibilityChange)
      browserWindow?.removeEventListener('vite:preloadError', onPreloadError)
      browserWindow?.removeEventListener('popstate', onPopState)
    })
  }

  function printReport() {
    print()
  }
  function recordPageAssetFailure(err: unknown) {
    if (!(err instanceof Error) || !pageAssetLoadError.test(err.message)) return false
    pageReloadRequired.value = true
    return true
  }
  async function loadPageModule<T>(load: () => Promise<T>) {
    try {
      return await load()
    } catch (err) {
      if (!recordPageAssetFailure(err)) throw err
    }
  }
  function reloadPage() {
    if (!busy.value) globalThis.location?.reload()
  }
  function loadReportImporter() {
    return loadPageModule(() => import('../lib/reports/importer.ts'))
  }
  async function exportExcel(
    list: readonly Trade[], filename?: string, platform?: MetaTraderPlatform, currencies?: ReadonlyMap<string, string>,
  ) {
    try {
      const importer = await loadReportImporter()
      importer?.exportExcel(list, filename, platform, currencies)
    } catch {
      notify(translate('无法导出 Excel 文件。'))
    }
  }
  function exportTrades(list: readonly Trade[], currencies?: ReadonlyMap<string, string>) {
    const platform = report.value?.kind === 'backtest' ? report.value.platform : undefined
    const filename = platform ? `${platform.toUpperCase()} ${translate('回测交易')}.xlsx` : undefined
    return exportExcel(list, filename, platform, currencies)
  }
  async function exportCashflows(list: readonly LedgerRecord[]) {
    try {
      const importer = await loadReportImporter()
      importer?.exportCashflowsExcel(list)
    } catch {
      notify(translate('无法导出 Excel 文件。'))
    }
  }
  async function exportDimensionStats(
    list: readonly DimensionStatExportRow[],
    dimension: 'account' | 'strategy' | 'symbol',
    totalTrades: number,
    columnLabel: string,
  ) {
    try {
      const importer = await loadReportImporter()
      importer?.exportDimensionStatsExcel(list, { dimension, totalTrades, columnLabel })
    } catch {
      notify(translate('无法导出 Excel 文件。'))
    }
  }
  async function exportSlippage(rows: readonly SlippageRow[], dimension: SlippageDimension, side: SlippageSide = 'both') {
    try {
      const importer = await loadReportImporter()
      importer?.exportSlippageExcel(rows, dimension, side)
    } catch {
      notify(translate('无法导出 Excel 文件。'))
    }
  }
  function notify(message: string) {
    notice.value = message
    clearTimeout(noticeTimer)
    noticeTimer = setTimeout(() => (notice.value = ''), 5000)
  }
  function resetFilters() {
    viewPrefs.resetCurrentTradeFilters()
  }
  function resetFundsFilters() {
    viewPrefs.resetFundsFilters()
  }
  function resetCorrelationFilters() {
    viewPrefs.resetCorrelationFilters()
  }
  function resetCorrelationSettings() {
    viewPrefs.resetCorrelationSettings()
  }
  function resetAccountView() {
    // 保留每个组、账户、报告各页已保存的筛选条件，仅退出规则编辑态并归位分页。
    cancelEditRule()
    currentPage.value = 1
  }
  function forgetRoute(route: SavedBridgeSource) {
    const key = bridgeRouteKey(route)
    liveByRoute.delete(key)
    historyAttempts.delete(key)
  }
  function selectLiveSources() {
    for (const item of library.accounts.values()) {
      const group = activeGroup.value
      const choices = readRoutes(item, group?.accountIds.includes(item.id) ? group.bridgeAddress : undefined)
      const live = choices.map(route => liveByRoute.get(bridgeRouteKey(route))).find(Boolean)
      if (live) liveAccounts.set(item.id, live)
      else liveAccounts.delete(item.id)
    }
  }
  watch(() => [library.activeId.value, activeGroup.value?.bridgeAddress], selectLiveSources)
  function applyRosterLiveAccounts(profile: BridgeProfile, sources: readonly BridgeTerminal[], winners?: Map<string, string>) {
    let updated = false
    for (const terminal of sources) {
      if (terminal.status !== 'ready' || !terminal.account) continue
      const id = terminalAccountId({
        login: terminal.account.login,
        server: terminal.account.server,
        platform: terminal.platform,
      })
      const saved = library.accounts.get(id)
      if (!saved) continue
      liveByRoute.set(bridgeRouteKey({ ...profile, sourceId: terminal.id, platform: terminal.platform }), terminal.account)
      const group = activeGroup.value
      const choices = readRoutes(saved, group?.accountIds.includes(id) ? group.bridgeAddress : undefined)
      const index = choices.findIndex((route) => route.address === profile.address &&
        route.bridgeId === profile.bridgeId && route.sourceId === terminal.id)
      if (index < 0) continue
      // A slower response must not overwrite a preferred connection's successful result.
      const chosen = winners?.get(id)
      if (chosen && choices.slice(0, index).some((route) => route.address === chosen)) continue
      winners?.set(id, profile.address)
      liveAccounts.set(id, terminal.account)
      updated = true
    }
    if (updated) lastLiveRefresh.value = new Date()
  }

  async function switchAccount(id: string) {
    if (busy.value || library.activeId.value === id) return
    busy.value = true
    try {
      if (library.accounts.get(id)?.deferred || library.groups.get(id)?.accountIds.some(key => library.accounts.get(key)?.deferred)) {
        await library.ensureHistory(id)
      }
      if (!library.select(id)) return
    } catch {
      notify(translate('无法读取本地历史，请刷新页面。'))
      return
    } finally {
      busy.value = false
    }
    selectLiveSources()
    resetAccountView()
    mobile.value = false
  }

  function accountFromImport(
    result: ImportResult,
    label: string,
    { resolveAnalyticsInitial, syncReportInitial }: typeof import('../lib/reports/importer.ts'),
    bridgeSource?: SavedBridgeSource,
  ): LocalAccount {
    const parsedReport = syncReportInitial(result.report)
    const reportIdentity = identityOf(parsedReport)
    const identity = reportIdentity?.server ? reportIdentity : undefined
    let id: string
    if (identity) {
      const terminalId = terminalAccountId(identity)
      const fileId = reportAccountId(identity)
      const legacyReport = library.accounts.get(terminalId)
      id = bridgeSource || (legacyReport && !legacyReport.bridgeSource && !library.accounts.has(fileId))
        ? terminalId : fileId
    } else id = 'file:' + crypto.randomUUID()
    const previous = library.accounts.get(id)
    const useSavedCurrency = previous && (!bridgeSource || previous.bridgeSource?.captured !== undefined ||
      hasAccountData(previous) || previous.workspace.currency !== 'USD')
    return {
      id,
      identity,
      bridgeSource,
      workspace: {
        trades: [...result.trades].sort((a, b) => a.time.localeCompare(b.time)),
        report: parsedReport,
        sourceMode: result.dealMode ? 'deals' : 'positions',
        account: previous?.workspace.account || (reportIdentity ? accountReference(reportIdentity) : parsedReport.expert || label),
        initial: resolveAnalyticsInitial(parsedReport),
        currency: useSavedCurrency ? previous.workspace.currency : isCurrency(parsedReport.currency) ? parsedReport.currency : 'USD',
        rules: previous?.workspace.rules ?? [],
      },
    }
  }

  async function loadFile(file: Blob | null | undefined) {
    if (!file || busy.value || !library.ready.value) return
    busy.value = true
    error.value = ''
    try {
      const importer = await loadReportImporter()
      if (!importer) return
      const result = await importer.importFile(file)
      const name = file instanceof File ? file.name.replace(/\.[^.]+$/, '') : translate('已导入账户')
      const imported = accountFromImport(result, name, importer)
      await library.put([imported], imported.id)
      resetAccountView()
      refreshError.value = undefined
      uploadOpen.value = false
      const summary = translate('已导入 {count} 笔交易 · {account}', { count: result.trades.length, account: accountLabel(imported) })
      notify(summary + (result.skipped ? translate('；跳过 {count} 行无效数据', { count: result.skipped }) : ''))
    } catch (e) {
      error.value = e instanceof Error ? e.message : translate('文件读取失败')
    } finally {
      busy.value = false
    }
  }

  type HistoryRead = 'automatic' | 'manual'
  function bridgeRouteKey(source: SavedBridgeSource) {
    return JSON.stringify([source.address, source.bridgeId, source.sourceId])
  }
  async function bridgeAccount(target: LocalAccount, previous: SavedBridgeSource, mode: HistoryRead, signal?: AbortSignal) {
    const importer = await loadReportImporter()
    if (!importer) return
    const cached = library.rawSnapshots.get(target.id)
    const cursor = cached && previous.syncCursor
    const full = mode === 'manual' || !cursor || fullSyncDue(previous.lastFullSync)
    const invalid = () => new Error(translate('MetaTrader Analyzer Bridge 返回的交易数据不完整，请重新读取。'))
    let earliest = cursor ? previous.captured ?? 0 : 0
    for (let attempt = 0; attempt < 2; attempt++) {
      signal?.throwIfAborted()
      const requestCursor = attempt ? undefined : cursor
      const forceFull = full || attempt > 0
      let result
      try {
        result = await bridgeConnections.snapshot(previous, previous.sourceId, {
          cursor: requestCursor, full: forceFull, retry: attempt > 0, signal,
        })
      } catch (err) {
        if (!attempt && !signal?.aborted && err instanceof BridgeError && err.retryFull) continue
        throw err
      }
      const { snapshot, binding: { platform, captured }, verifiedScope, bindingRevision, nextCursor } = result
      const account = snapshot.account
      if (!isRecord(account) || typeof account.login !== 'string' || typeof account.server !== 'string' ||
          platform !== previous.platform || terminalAccountId({ platform, login: account.login, server: account.server }) !== target.id) {
        throw new BridgeError(bridgeStatus('account_mismatch'), 'account_mismatch')
      }
      if (!captured || !nextCursor || (forceFull && verifiedScope !== 'full')) throw invalid()
      if (captured < earliest) throw new Error(translate('桥接快照比当前保存的数据更早。'))
      earliest = captured
      const oldCurrency = target.workspace.report?.currency
      if (oldCurrency && account.currency !== oldCurrency) throw invalid()
      const reusable = requestCursor && previous.bindingRevision === bindingRevision && cached
      if (!reusable && (snapshot.mode !== 'full' || snapshot.positionsUnchanged)) throw invalid()
      const now = Date.now()
      const bridgeSource: SavedBridgeSource = {
        ...previous, captured, bindingRevision, syncCursor: nextCursor, lastSync: now,
        lastFullSync: verifiedScope === 'full' ? now : previous.lastFullSync,
        historyCount: liveByRoute.get(bridgeRouteKey(previous))?.watermark?.historyCount,
      }
      if (reusable && snapshot.historyUnchanged && snapshot.positionsUnchanged &&
          reusable.balance === account.balance && reusable.credit === account.credit && reusable.currency === account.currency &&
          (reusable.platform === 'mt5'
            ? snapshot.ordersTotal === reusable.orders.length && snapshot.dealsTotal === reusable.deals.length
            : snapshot.closedTotal === reusable.closedOrders.length && snapshot.historyTotal === reusable.historyTotal)) {
        return { notModified: true as const, account: { ...target, bridgeSource } }
      }
      const canRetry = !attempt && requestCursor && (snapshot.mode === 'delta' || snapshot.positionsUnchanged)
      let prepared
      try {
        prepared = await processSync({ snapshot, base: cached }, signal)
      } catch (err) {
        if (canRetry && !signal?.aborted) continue
        throw err
      }
      signal?.throwIfAborted()
      if (!prepared && canRetry) continue
      if (!prepared) throw invalid()
      const narrowError = () => new Error(translate('终端返回的历史范围缩小，已保留原数据。请在终端选择全部历史后重试。'))
      if (prepared.narrowed) throw narrowError()
      const item = accountFromImport(prepared.parsed, platform.toUpperCase(), importer, bridgeSource)
      if (item.id !== target.id) throw invalid()
      const before = target.workspace
      const after = item.workspace
      if (!cached && (after.trades.length < before.trades.length ||
          (after.report?.cashflows.length ?? 0) < (before.report?.cashflows.length ?? 0))) throw narrowError()
      return { notModified: false as const, account: item, rawSnapshot: prepared.raw }
    }
    throw invalid()
  }

  function legacyReportBeforeLink(linkedId: string, incomingIds?: ReadonlySet<string>): LocalAccount | undefined {
    const previous = library.accounts.get(linkedId)
    if (!previous?.identity || previous.bridgeSource || (!hasAccountData(previous) && !previous.workspace.rules.length)) return
    // Older report imports occupied the same key as a linked account.
    const id = reportAccountId(previous.identity)
    return library.accounts.has(id) || incomingIds?.has(id)
      ? { ...previous, id: 'file:' + crypto.randomUUID(), identity: undefined }
      : { ...previous, id }
  }

  function resolveBridgeAutoGroup(profile: BridgeProfile, memberIds: string[]): AccountGroup | undefined {
    const existing = [...library.groups.values()].find((group) => group.bridgeAddress === profile.address)
    const now = Date.now()
    if (existing) {
      if (existing.accountIds.length === memberIds.length && existing.accountIds.every((id, i) => id === memberIds[i])) {
        return existing
      }
      return { ...existing, accountIds: memberIds, updatedAt: now }
    }
    if (memberIds.length < 2) return undefined
    const hostname = new URL(profile.address).hostname.replace(/^\[|\]$/g, '')
    return {
      id: groupIdPrefix + crypto.randomUUID(),
      name: hostname,
      accountIds: memberIds,
      bridgeAddress: profile.address,
      createdAt: now,
      updatedAt: now,
    }
  }

  const updatingGroupId = ref('')

  async function refreshGroupMembers(id: string) {
    const address = library.groups.get(id)?.bridgeAddress
    if (!address || busy.value || !library.ready.value) return false
    const saved = bridgeConnections.profiles.value.find((item) => item.address === address)
    if (!saved || !bridgeConnections.hasPairingCode(address)) {
      openTerminalConnection(address)
      return false
    }
    updatingGroupId.value = id
    try {
      const success = await syncBridgeRoster({ address, remember: saved.rememberPairingCode, pairingCode: '' })
      if (!success) {
        notify(terminalError.value)
        if (!bridgeConnections.hasPairingCode(address)) openTerminalConnection(address)
      }
      return success
    } finally {
      updatingGroupId.value = ''
    }
  }

  async function syncBridgeRoster(input: ({ host: string; port: string } | { address: string }) & {
    pairingCode: string
    remember: boolean
  }) {
    if (busy.value || !library.ready.value) return false
    busy.value = true
    terminalError.value = ''
    try {
      const fromGroup = 'address' in input
      const endpoint = fromGroup ? input.address : bridgeEndpoint(input.host, input.port)
      const reconnect = bridgeConnections.profiles.value.some((item) => item.address === endpoint)
      const { profile, ...roster } = await bridgeConnections.connect(endpoint, input.pairingCode, input.remember)
      return await applyBridgeRoster(profile, roster, fromGroup ? 'group' : 'connect', reconnect)
    } catch (err) {
      terminalError.value = err instanceof Error ? err.message : translate('连接桥接失败。')
      return false
    } finally {
      busy.value = false
    }
  }

  const confirmedRosters = new Map<string, string>()
  async function applyBridgeRoster(
    profile: BridgeProfile,
    roster: Omit<BridgeRoster, 'requestedAt'>,
    mode: 'connect' | 'group' | 'poll',
    reconnect = true,
    winners?: Map<string, string>,
  ) {
    const { sources, pending, complete, rosterRevision, baseRosterRevision, removedAccountIds } = roster
    const key = profile.address + '|' + profile.bridgeId
    const removals = complete ? undefined : new Set(baseRosterRevision && confirmedRosters.get(key) === baseRosterRevision
      ? removedAccountIds : [])
    const poll = mode === 'poll'
    const fromGroup = mode === 'group'
    const { terminals, memberIds, previousIds, removed, added } =
      reconcileRoster(profile, sources, library.accounts.values(), removals)
    const stillChecking = pending.some(({ status }) => status === 'checking' || status === 'ready')
    if (!poll && !terminals.size && !removed.length && !(fromGroup && !sources.length && !pending.length)) {
      if (!sources.length && !pending.length) {
        terminalError.value = translate('暂无共享终端。请在 MetaTrader Analyzer Bridge 中勾选终端，再获取终端账户。')
      } else if (bridgeConnections.terminalIssues(profile).length) {
        terminalError.value = translate('没有可登记的终端账户。')
      } else if (stillChecking) {
        terminalError.value = translate('桥接正在检查部分终端，确认后将在下次账户刷新时同步。')
      } else {
        terminalError.value = translate('没有可登记的终端账户。请确认终端已登录，再获取终端账户。')
      }
      return false
    }
    const obsolete: SavedBridgeSource[] = []
    for (const item of removed) {
      const old = routes(library.accounts.get(item.id)?.bridgeSource).find(r => r.address === profile.address)
      if (old) obsolete.push(old)
    }
    const reports: LocalAccount[] = []
    const registered: LocalAccount[] = []
    const invalidated = new Set(removed.filter((item) =>
      library.accounts.get(item.id)?.bridgeSource?.address === profile.address).map((item) => item.id))
    for (const [id, { terminal, order }] of terminals) {
      const { login, server, platform } = terminal
      const identity = { login, server, platform }
      const prior = library.accounts.get(id)
      if (prior?.deferred && !prior.bridgeSource) await library.ensureHistory(id)
      const previous = library.accounts.get(id)
      const previousSource = previous?.bridgeSource
      const bridgeSource = bindRoute(previousSource, {
        address: profile.address,
        bridgeId: profile.bridgeId,
        sourceId: terminal.id,
        platform,
        terminalOrder: order,
        bindingRevision: terminal.bindingRevision,
      }, false)
      if (bridgeSource === previousSource) continue
      const old = routes(previousSource).find(r => r.address === profile.address)
      if (old && (old.sourceId !== terminal.id || old.bindingRevision !== terminal.bindingRevision ||
          old.bridgeId !== profile.bridgeId)) obsolete.push(old)
      if (bridgeSource.address !== previousSource?.address || bridgeSource.bridgeId !== previousSource.bridgeId ||
          bridgeSource.sourceId !== previousSource.sourceId || previousSource.detached) invalidated.add(id)
      const reportItem = legacyReportBeforeLink(id)
      if (reportItem) reports.push(reportItem)
      registered.push({
        id,
        identity,
        bridgeSource,
        ...(previousSource && previous?.deferred ? { deferred: previous.deferred } : {}),
        workspace: previousSource && previous ? previous.workspace : {
          ...emptyWorkspace(),
          account: previous?.workspace.account || accountReference(identity),
          currency: previous?.workspace.currency ?? 'USD',
          rules: previous?.workspace.rules ?? [],
        },
      })
    }
    const autoGroup = resolveBridgeAutoGroup(profile, memberIds)
    const groupChanged = autoGroup && autoGroup !== library.groups.get(autoGroup.id)
    const activeId = library.activeId.value
    const selectedId = mode === 'connect' ? autoGroup?.id ?? memberIds[0] ?? activeId : activeId
    if (registered.length || removed.length || groupChanged || selectedId !== activeId) {
      if (poll) busy.value = true
      try {
        await library.put([...reports, ...removed, ...registered], selectedId, {
          metaOnly: !reports.length,
          groups: groupChanged ? [autoGroup] : [],
        })
      } finally {
        if (poll) busy.value = false
      }
      // A different bridge may already have supplied fresh data in this poll.
      for (const id of invalidated) {
        if (!winners?.has(id)) liveAccounts.delete(id)
      }
    }
    for (const prior of obsolete) forgetRoute(prior)
    if (obsolete.length) selectLiveSources()
    lastRosterCheck.set(profile.address, Date.now())
    if (complete) {
      confirmedRosters.set(key, rosterRevision)
      bridgeConnections.confirmRoster(profile, rosterRevision)
    }
    for (const item of removed) failedReads.delete(readKey(item.id, profile))
    applyRosterLiveAccounts(profile, sources, winners)
    if (mode === 'connect' || invalidated.has(activeId) || (groupChanged && activeId === autoGroup.id)) {
      refreshError.value = undefined
      statusIssue.value = undefined
    }
    if (mode === 'connect' || activeId !== library.activeId.value) resetAccountView()
    if (mode === 'connect') terminalOpen.value = false
    if (poll && !added && !removed.length) return true
    let summary: string
    if ((reconnect || previousIds.size) && (added || removed.length)) {
      summary = translate('连接「{host}」的账户已变化，新增 {added} 个，移出 {removed} 个。已保存的历史仍可查看。', {
        host: new URL(profile.address).host, added, removed: removed.length,
      })
    } else if (fromGroup && autoGroup) {
      summary = translate('自动组「{group}」成员无变化。', { group: autoGroup.name })
    } else {
      summary = autoGroup
        ? translate('已获取 {count} 个终端账户，并归入分组「{group}」。', { count: terminals.size, group: autoGroup.name })
        : translate('已获取 {count} 个终端账户。', { count: terminals.size })
    }
    notify(stillChecking ? summary + ' ' + translate('桥接正在检查部分终端，确认后将在下次账户刷新时同步。') : summary)
    return true
  }

  async function removeBridgeConnection(profile: BridgeProfile) {
    if (busy.value || !library.ready.value) return false
    const { address } = profile
    if (!confirm(translate('移除连接「{host}」及其自动组？账户历史和手动组会保留。', { host: new URL(address).host }))) return false
    busy.value = true
    try {
      const { removed } = reconcileRoster(profile, [], library.accounts.values())
      const groupIds = [...library.groups.values()].filter((group) => group.bridgeAddress === address).map((group) => group.id)
      const staleRoutes = removed.flatMap(item => routes(library.accounts.get(item.id)?.bridgeSource).filter(r => r.address === address))
      const invalidated = removed.filter((item) => library.accounts.get(item.id)?.bridgeSource?.address === address)
      const activeId = library.activeId.value
      await library.put(removed, activeId, { metaOnly: true, removedGroupIds: groupIds })
      for (const item of removed) failedReads.delete(readKey(item.id, profile))
      for (const route of staleRoutes) forgetRoute(route)
      lastRosterCheck.delete(address)
      bridgeConnections.confirmRoster(profile)
      confirmedRosters.delete(profile.address + '|' + profile.bridgeId)
      bridgeConnections.remove(address)
      for (const item of invalidated) liveAccounts.delete(item.id)
      for (const id of groupIds) viewPrefs.pruneEntity(id)
      if (groupIds.includes(activeId) || invalidated.some((item) => item.id === activeId)) {
        refreshError.value = undefined
        statusIssue.value = undefined
        resetAccountView()
      }
      return true
    } catch {
      terminalError.value = translate('未能移除连接。')
      return false
    } finally {
      busy.value = false
    }
  }

  async function applyTerminalStatus(profile: BridgeProfile, result: BridgeRoster | string, winners: Map<string, string>) {
    const roster = typeof result === 'string' ? undefined : result
    if (roster) {
      if (busy.value || !bridgeConnections.isConnected(profile)) return
      await applyBridgeRoster(profile, roster, 'poll', true, winners)
    }
    const binding = activeBridgeSource.value
    const expected = activeIdentity.value
    if (!expected || !binding || binding.address !== profile.address || binding.bridgeId !== profile.bridgeId) return

    let code: string | undefined
    if (typeof result === 'string') {
      code = result
    } else {
      const terminal = result.sources.find((item) => item.id === binding.sourceId)
      if (!terminal) {
        if (!result.complete) return
        const pending = result.pending.find((item) => item.id === binding.sourceId)?.status
        if (pending === 'checking') return
        code = pending && pending !== 'ready' ? pending : 'remote_source_not_found'
      } else if (terminal.platform !== binding.platform) code = 'terminal_mismatch'
      else if (terminal.status === 'checking') return
      else if (terminal.status !== 'ready') code = terminal.status
      else if (terminalAccountId(terminal) !== terminalAccountId(expected)) code = 'account_mismatch'
    }
    statusIssue.value = code ? { key: activeStatusKey.value, code } : undefined
    const error = refreshError.value
    if (roster && error?.accountId === library.activeId.value && roster.requestedAt > error.failedAt &&
        ((!code && rosterRecoverableErrors.has(error.code ?? '')) ||
          (code === 'remote_source_not_found' && error.code !== 'remote_source_not_found'))) {
      refreshError.value = undefined
    }
  }

  // Scheduled checks always discover additions and removals on all saved connections.
  // A user-initiated refresh targets just the selected group or account.
  async function checkTerminalStatus(currentOnly = false, due?: Set<string>) {
    if (!library.ready.value || busy.value || refreshingLive.value) return
    refreshingLive.value = true
    const winners = new Map<string, string>()
    const requested = new Set<string>()
    let writes = Promise.resolve()
    async function poll(addresses?: Set<string>) {
      await bridgeConnections.checkAllConnections((profile, result) => {
        requested.add(profile.address)
        lastRosterCheck.set(profile.address, Date.now())
        writes = writes.then(() => applyTerminalStatus(profile, result, winners)).catch(() => {
          notify(translate('未能保存账户变化，将在下次刷新时重试。'))
        })
        return writes
      }, addresses)
    }
    try {
      const group = activeGroup.value
      if (!currentOnly) await poll(due)
      else if (group?.bridgeAddress) await poll(new Set([group.bridgeAddress]))
      else {
        const ids = group ? groupLinkedMembers.value.map((item) => item.id) : [library.activeId.value]
        while (true) {
          const addresses = new Set<string>()
          for (const id of ids) {
            const item = library.accounts.get(id)
            if (!item || winners.has(id)) continue
            const route = readRoutes(item).find((candidate) => !requested.has(candidate.address) &&
              bridgeConnections.isConnected(candidate))
            if (route) addresses.add(route.address)
          }
          if (!addresses.size) break
          for (const address of addresses) requested.add(address)
          await poll(addresses)
        }
      }
      lastStatusRefresh.value = new Date()
    } finally {
      refreshingLive.value = false
    }
  }

  async function refreshLiveAccount() {
    await checkTerminalStatus(true)
  }

  // Group buckets can converge on a fallback. Keep history reads serial per bridge.
  const historyQueue = new Map<string, Promise<void>>()
  async function queuedHistory(item: LocalAccount, binding: SavedBridgeSource, mode: HistoryRead, signal?: AbortSignal) {
    const prior = historyQueue.get(binding.address)
    let release!: () => void
    const done = new Promise<void>((resolve) => { release = resolve })
    historyQueue.set(binding.address, done)
    try {
      if (prior) await prior
      if (library.accounts.get(item.id) !== item || !bridgeConnections.isConnected(binding)) return
      if (signal?.aborted) return
      historyAttempts.set(bridgeRouteKey(binding), Date.now())
      return await bridgeAccount(item, binding, mode, signal)
    } finally {
      release()
      if (historyQueue.get(binding.address) === done) historyQueue.delete(binding.address)
    }
  }

  async function readThroughRoutes(target: LocalAccount, candidates: ReturnType<typeof readRoutes>, mode: HistoryRead, signal?: AbortSignal) {
    const source = target.bridgeSource
    if (!source || source.detached) return
    const current = () => !signal?.aborted && !busy.value && library.accounts.get(target.id) === target
    let lastError: unknown
    for (const route of candidates) {
      if (!current()) return
      if (!bridgeConnections.isConnected(route)) continue
      try {
        const result = await queuedHistory(target, bindRoute(source, route), mode, signal)
        if (!current()) return
        if (!result || !bridgeConnections.isConnected(route)) continue
        failedReads.delete(readKey(target.id, route))
        return result
      } catch (error) {
        if (!current()) return
        lastError = error
        if (error instanceof BridgeError) {
          if (error.code === 'bridge_busy') continue
          if (error.code === 'bridge_cancelled' || error.code === 'sync_storage_failed') throw error
          if (error.code === 'account_mismatch' || error.code === 'remote_source_not_found') {
            lastRosterCheck.delete(route.address)
            if (typeof document !== 'undefined') setTimeout(() => void runAutoRefreshCycle(), 0)
          }
        }
        if (!isConnectionFailure(error)) failedReads.add(readKey(target.id, route))
      }
    }
    if (lastError) throw lastError
  }

  /** 分类 3（单账户刷新）：同步指定已连接账户的交易历史。 */
  async function refreshAccountHistory(accountId: string, {
    silent = false, automatic = false, onlyAddress,
  }: { silent?: boolean; automatic?: boolean; onlyAddress?: string } = {}) {
    if (busy.value || !library.ready.value || refreshingHistoryIds.has(accountId)) return false
    if (library.accounts.get(accountId)?.deferred) await library.ensureHistory(accountId)
    const target = library.accounts.get(accountId)
    const identity = target?.identity
    const source = target?.bridgeSource
    if (!target || !identity?.server || !source || source.detached) return false
    const candidates = readRoutes(target, onlyAddress)
    if (!candidates.some(bridgeConnections.isConnected)) {
      if (!silent && !automatic) openTerminalConnection(onlyAddress ?? source.address)
      return false
    }
    refreshingHistoryIds.add(accountId)
    const controller = (silent && groupController) || new AbortController()
    activeRequests.add(controller)
    try {
      const result = await readThroughRoutes(target, candidates, automatic ? 'automatic' : 'manual', controller.signal)
      if (controller.signal.aborted || !result || busy.value || library.accounts.get(accountId) !== target) return false
      await library.put([result.account], undefined, result.notModified
        ? { metaOnly: true }
        : { rawSnapshots: new Map([[accountId, result.rawSnapshot]]) })
      const report = result.account.workspace.report
      const captured = result.account.bridgeSource?.captured
      const route = result.account.bridgeSource!
      const key = bridgeRouteKey(route)
      const live = liveByRoute.get(key)
      if (!result.notModified && report?.balance !== undefined && captured && (!live || captured >= live.captured)) {
        liveByRoute.set(key, {
          login: identity.login, server: identity.server, company: report.company ?? '',
          currency: report.currency ?? result.account.workspace.currency, balance: report.balance,
          equity: report.equity ?? report.balance, floating: report.floating ?? 0,
          captured, watermark: live?.watermark,
        })
        selectLiveSources()
      }
      if (refreshError.value?.accountId === accountId) refreshError.value = undefined
      if (library.activeId.value === accountId) statusIssue.value = undefined
      if (!silent && !automatic) {
        notify(result.notModified
          ? translate('{account} 的交易历史已是最新。', { account: accountLabel(result.account) })
          : translate('已刷新 {account} 的交易历史。', { account: accountLabel(result.account) }))
      }
      return true
    } catch (e) {
      const code = e instanceof BridgeError ? e.code : undefined
      const message = e instanceof Error ? e.message : translate('刷新失败。')
      if (library.accounts.get(accountId) !== target) return false
      if (!silent) {
        refreshError.value = { accountId, message, code, failedAt: performance.now() }
      }
      throw e
    } finally {
      activeRequests.delete(controller)
      refreshingHistoryIds.delete(accountId)
    }
  }

  /** 分类 3（账户组刷新）：跨桥接并发、同桥接串行同步组内全部已连接账户的交易历史。 */
  async function refreshGroupHistory(automatic = false, dueOnly = false) {
    const group = activeGroup.value
    if (!group || !library.ready.value || groupRefreshProgress.value) return
    const targets = groupLinkedMembers.value.filter(item => !dueOnly || historyDue(item, group.bridgeAddress))
    if (!targets.length) return

    const connectedRoutes = (item: LocalAccount) => readRoutes(item, group.bridgeAddress).filter(bridgeConnections.isConnected)
    const authenticated = targets.filter((m) => connectedRoutes(m).length)
    if (!authenticated.length) {
      if (!automatic) openTerminalConnection(group.bridgeAddress ?? targets[0].bridgeSource?.address)
      return
    }

    groupRefreshCancelled = false
    groupController = new AbortController()
    const progress: GroupRefreshProgress = {
      groupId: group.id,
      total: targets.length,
      completed: 0,
      currentName: '',
      failed: [],
      cancelled: false,
    }
    groupRefreshProgress.value = progress

    // 按桥接地址分桶：跨桥接并发，同桥接内串行，避免争抢 MT5 单 IPC 锁。
    const buckets = new Map<string, LocalAccount[]>()
    for (const member of targets) {
      const address = connectedRoutes(member)[0]?.address ?? group.bridgeAddress ?? member.bridgeSource!.address
      const list = buckets.get(address) ?? []
      list.push(member)
      buckets.set(address, list)
    }

    try {
      await Promise.all([...buckets.values()].map(async (bucket) => {
        let hadFullRead = false
        for (const member of bucket) {
          if (automatic && fullSyncDue(member.bridgeSource?.lastFullSync)) {
            if (hadFullRead) await new Promise((resolve) => setTimeout(resolve, 300))
            hadFullRead = true
          }
          if (groupRefreshCancelled) {
            progress.cancelled = true
            break
          }
          const name = savedAccountName(member)
          progress.currentName = name
          groupRefreshProgress.value = { ...progress, failed: [...progress.failed] }
          if (!connectedRoutes(member).length) {
            progress.failed.push({ id: member.id, name, message: bridgeStatus('bridge_pairing_required') })
            progress.completed++
            groupRefreshProgress.value = { ...progress, failed: [...progress.failed] }
            continue
          }
          try {
            if (library.accounts.get(member.id) !== member ||
                !await refreshAccountHistory(member.id, { silent: true, automatic, onlyAddress: group.bridgeAddress })) {
              progress.failed.push({ id: member.id, name, message: translate('刷新失败。') })
            }
          } catch (err) {
            progress.failed.push({
              id: member.id,
              name,
              message: err instanceof Error ? err.message : translate('刷新失败。'),
            })
          }
          progress.completed++
          groupRefreshProgress.value = { ...progress, failed: [...progress.failed] }
        }
      }))

      if (library.groups.get(group.id) !== group || library.activeId.value !== group.id) return
      progress.cancelled ||= groupRefreshCancelled
      if (!progress.cancelled && progress.failed.length) {
        const message = progress.failed.map(failure => {
          const at = library.accounts.get(failure.id)?.bridgeSource?.captured
          const saved = at ? translate('上次同步 {time}', { time: new Date(at * 1000).toLocaleString() }) : translate('交易历史尚未同步')
          return [failure.name, failure.message, saved].join(' · ')
        }).join(' / ')
        refreshError.value = { accountId: group.id, message, failedAt: performance.now() }
      } else if (refreshError.value?.accountId === group.id) refreshError.value = undefined
      if (!automatic) {
        const succeeded = progress.completed - progress.failed.length
        if (progress.cancelled) {
          notify(translate('已取消剩余同步，已完成 {count} / {total} 个账户。', { count: succeeded, total: progress.total }))
        } else if (progress.failed.length) {
          notify(translate('已同步 {ok} / {total} 个账户的交易历史，{failed} 个失败。', {
            ok: succeeded,
            total: progress.total,
            failed: progress.failed.length,
          }))
        } else {
          notify(translate('已刷新分组「{group}」全部 {count} 个账户的交易历史。', {
            group: group.name,
            count: succeeded,
          }))
        }
      }
    } finally {
      groupController = undefined
      groupRefreshProgress.value = null
      groupRefreshCancelled = false
    }
  }

  function cancelGroupRefresh() {
    if (groupRefreshProgress.value) {
      groupRefreshCancelled = true
      groupController?.abort()
      groupRefreshProgress.value = { ...groupRefreshProgress.value, cancelled: true }
    }
  }

  /** 分类 3 入口：单账户或账户组刷新交易历史数据（支持手动与定时自动刷新）。 */
  async function refreshTerminal(automatic = false, dueOnly = false) {
    if (isGroupView.value) {
      await refreshGroupHistory(automatic, dueOnly)
      return
    }
    try {
      if (!dueOnly || historyDue(library.active.value)) await refreshAccountHistory(library.activeId.value, { automatic })
    } catch {
      // 错误已写入 refreshError
    }
  }

  // --- 账户组 CRUD ---
  async function createGroup({
    name,
    accountIds,
    selectAfter = false,
  }: {
    name: string
    accountIds: readonly string[]
    selectAfter?: boolean
  }) {
    if (busy.value) return null
    const trimmed = name.trim()
    const validIds = [...new Set(accountIds.filter((id) => {
      const item = library.accounts.get(id)
      return Boolean(item && canJoinGroup(item))
    }))]
    if (!trimmed || !validIds.length) return null
    const now = Date.now()
    const group: AccountGroup = {
      id: groupIdPrefix + crypto.randomUUID(),
      name: trimmed.slice(0, 60),
      accountIds: validIds,
      createdAt: now,
      updatedAt: now,
    }
    await library.saveGroup(group, selectAfter)
    notify(translate('已创建分组「{name}」。', { name: group.name }))
    if (selectAfter) {
      resetAccountView()
    }
    return group
  }

  async function updateGroup(id: string, changes: { name?: string; accountIds?: readonly string[] }) {
    const current = library.groups.get(id)
    if (!current || current.bridgeAddress || busy.value) return null
    const nextName = changes.name !== undefined ? changes.name.trim().slice(0, 60) : current.name
    if (!nextName) return null
    const membersEdited = changes.accountIds !== undefined
    const nextIds = membersEdited
      ? [...new Set(changes.accountIds!.filter((memberId) => {
          const item = library.accounts.get(memberId)
          return Boolean(item && canJoinGroup(item))
        }))]
      : current.accountIds
    if (!nextIds.length) return null
    const updated: AccountGroup = {
      ...current,
      name: nextName,
      accountIds: nextIds,
      updatedAt: Date.now(),
    }
    await library.saveGroup(updated, false)
    notify(translate('分组「{name}」已更新。', { name: updated.name }))
    return updated
  }

  async function deleteGroup(id: string) {
    const target = library.groups.get(id)
    if (!target || target.bridgeAddress || busy.value) return false
    if (!confirm(translate('删除分组「{name}」？仅删除分组本身，组内账户和交易数据都会保留。', { name: target.name }))) {
      return false
    }
    busy.value = true
    try {
      const wasActive = library.activeId.value === id
      await library.deleteGroup(id)
      viewPrefs.pruneEntity(id)
      if (wasActive) {
        resetAccountView()
      }
      notify(translate('已删除分组「{name}」。', { name: target.name }))
      return true
    } catch {
      notify(translate('未能删除分组。'))
      return false
    } finally {
      busy.value = false
    }
  }

  async function clearGlobalRules() {
    if (busy.value || !library.globalRules.value.some(matchesRulePage) ||
        !confirm(translate(symbolRules.value ? '删除全部全局通用品种规则？' : '删除全部全局通用策略规则？'))) return
    busy.value = true
    try {
      await library.saveGlobalRules(library.globalRules.value.filter((rule) => !matchesRulePage(rule)))
      cancelEditRule()
      notify(translate(symbolRules.value ? '已删除全部全局品种规则。' : '已删除全部全局策略规则。'))
    } catch {
      notify(translate('未能保存规则变更。'))
    } finally {
      busy.value = false
    }
  }

  async function downloadBackup(scope: 'current' | 'all') {
    if (busy.value || !library.ready.value) return
    let accountsToExport: LocalAccount[]
    let groupsToExport: AccountGroup[] = []
    let activeExportId: string

    if (scope === 'all') {
      accountsToExport = backupAccounts.value
      if (!accountsToExport.length) return
      const validIds = new Set(accountsToExport.map((item) => item.id))
      groupsToExport = [...library.groups.values()]
        .map((group) => ({ ...group, accountIds: group.accountIds.filter((id) => validIds.has(id)) }))
        .filter((group) => group.accountIds.length > 0)
      activeExportId = accountsToExport.some((item) => item.id === library.activeId.value) ||
        groupsToExport.some((group) => group.id === library.activeId.value)
        ? library.activeId.value
        : accountsToExport[0].id
    } else if (activeGroup.value) {
      const members = activeGroupMembers.value
      if (!members.length) return
      accountsToExport = members
      groupsToExport = [{ ...activeGroup.value, accountIds: members.map((m) => m.id) }]
      activeExportId = activeGroup.value.id
    } else {
      accountsToExport = backupAccounts.value.filter((item) => item.id === library.activeId.value)
      if (!accountsToExport.length) return
      activeExportId = accountsToExport[0].id
    }

    const global = scope === 'all' ? library.globalRules.value : []
    const header = JSON.stringify({
      version: groupsToExport.length || global.length ? 4 : 3,
      activeId: activeExportId,
      ...(groupsToExport.length && { groups: groupsToExport }),
      ...(global.length && { globalRules: global }),
    })
    // Freeze the selection first, then materialize one entry at a time. Deferred
    // account history must not remain resident just because a backup was made.
    const parts: BlobPart[] = [header.slice(0, -1), ',"accounts":[']
    busy.value = true
    try {
      for (const item of accountsToExport) {
        const entry = item.deferred ? await library.backupEntry(item) : item
        if (parts.length > 2) parts.push(',')
        parts.push(new Blob([JSON.stringify(sanitizeAccountForBackup(entry))]))
      }
      if (accountsToExport.some(item => library.accounts.get(item.id) !== item)) throw new Error()
    } catch {
      notify(translate('无法读取本地历史，请刷新页面。'))
      return
    } finally {
      busy.value = false
    }
    parts.push(']}')
    const blob = new Blob(parts, { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const download = document.createElement('a')
    download.href = url
    const timestamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
    download.download = `metatrader-analyzer-${scope}-backup-${timestamp}.json`
    download.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    notify(translate('已导出 {count} 份数据的备份。', { count: accountsToExport.length }))
  }

  async function restoreBackup(file: Pick<Blob, 'text'>) {
    if (busy.value || !library.ready.value) return false
    busy.value = true
    try {
      const backup = readAccountBackup(JSON.parse(await file.text()))
      if (!backup) {
        notify(translate('备份格式无效'))
        return false
      }
      const sourceIds = new Set(backup.accounts.map((item) => item.id))
      const idMap = new Map<string, string>()
      let activeId = backup.activeId
      for (const item of backup.accounts) {
        const current = library.accounts.get(item.id)
        if (item.bridgeSource && current?.deferred && !current.bridgeSource) await library.ensureHistory(item.id)
      }
      const restored = backup.accounts.map((item) => {
        if (!item.identity || item.bridgeSource) return item
        const id = reportAccountId(item.identity)
        if (item.id === id || (!library.accounts.has(id) && !library.accounts.get(item.id)?.bridgeSource)) return item
        const reportItem = sourceIds.has(id) ? { ...item, id: 'file:' + crypto.randomUUID(), identity: undefined } : { ...item, id }
        idMap.set(item.id, reportItem.id)
        if (item.id === backup.activeId) activeId = reportItem.id
        return reportItem
      })
      const incomingIds = new Set(restored.map((item) => item.id))
      const mergedAccounts = new Map(library.accounts)
      for (const item of restored) mergedAccounts.set(item.id, item)
      const autoGroups = new Map<string, AccountGroup>()
      for (const group of library.groups.values()) {
        if (group.bridgeAddress) autoGroups.set(group.bridgeAddress, group)
      }
      const restoredGroups: AccountGroup[] = []
      for (const group of backup.groups) {
        if (group.bridgeAddress) {
          // The same connection may have different group IDs in two browsers.
          const previous = autoGroups.get(group.bridgeAddress)
          const id = previous?.id ?? group.id
          if (activeId === group.id) activeId = id
          autoGroups.set(group.bridgeAddress, { ...group, id })
        } else {
          const accountIds = [...new Set(group.accountIds.map((id) => idMap.get(id) ?? id))]
            .filter((id) => mergedAccounts.has(id))
          if (accountIds.length) restoredGroups.push({ ...group, accountIds })
        }
      }
      for (const group of autoGroups.values()) {
        restoredGroups.push(withConnectionMembers(group, mergedAccounts.values()))
      }
      if (isGroupId(activeId) && !restoredGroups.some((group) => group.id === activeId && group.accountIds.length)) {
        activeId = restored[0].id
      }

      const preserved: LocalAccount[] = []
      let replacements = 0
      for (const item of restored) {
        const legacy = item.bridgeSource && legacyReportBeforeLink(item.id, incomingIds)
        const current = library.accounts.get(item.id)
        if (legacy) preserved.push(legacy)
        else if (current && (canSelectAccount(current) || current.workspace.rules.length)) replacements++
      }
      if (replacements && !confirm(translate('恢复备份将覆盖 {count} 份已有数据，包括交易、策略规则、品种规则和设置。是否继续？', { count: replacements }))) {
        return false
      }
      const mergedGlobalRules = backup.globalRules.length
        ? [
            ...library.globalRules.value.filter((existing) => !backup.globalRules.some((incoming) => sameRuleName(incoming, existing))),
            ...backup.globalRules,
          ]
        : undefined
      await library.put([...preserved, ...restored], activeId, {
        rawSnapshots: new Map(restored.map(({ id }) => [id, null])),
        ...(restoredGroups.length ? { groups: restoredGroups } : {}),
        ...(mergedGlobalRules ? { globalRules: mergedGlobalRules } : {}),
      })
      for (const item of restored) {
        for (const route of routes(item.bridgeSource)) historyAttempts.delete(bridgeRouteKey(route))
      }
      refreshError.value = undefined
      statusIssue.value = undefined
      resetAccountView()
      notify(translate(library.canPersist() ? '已恢复 {count} 份数据。' : '已恢复 {count} 份数据到当前页面。浏览器存储不可用。',
        { count: restored.length }))
      return true
    } catch (e) {
      notify(translate(e instanceof SyntaxError ? '备份格式无效' : '无法读取或保存备份。'))
      return false
    } finally {
      busy.value = false
    }
  }

  async function removeAccounts(ids: string[], message: string) {
    if (busy.value || !ids.length || !confirm(message)) return
    busy.value = true
    const currentId = library.activeId.value
    try {
      const deleted: string[] = [], cleared: LocalAccount[] = []
      for (const id of ids) {
        const item = library.accounts.get(id)
        if (!item?.bridgeSource || item.bridgeSource.detached || !hasAccountData(item)) deleted.push(id)
        else {
          const { syncCursor: _cursor, lastSync: _last, lastFullSync: _full, captured: _time, historyCount: _hc, ...restSource } = item.bridgeSource
          cleared.push({
            ...item,
            deferred: undefined,
            bridgeSource: restSource,
            workspace: { ...item.workspace, trades: [], report: null },
          })
        }
      }
      const clearedRoutes = ids.flatMap(id => routes(library.accounts.get(id)?.bridgeSource))
      await library.remove(deleted, cleared)
      for (const route of clearedRoutes) historyAttempts.delete(bridgeRouteKey(route))
      for (const id of deleted) {
        liveAccounts.delete(id)
        viewPrefs.pruneEntity(id)
      }
      if (ids.includes(currentId) || library.activeId.value !== currentId) resetAccountView()
      if (refreshError.value && ids.includes(refreshError.value.accountId)) refreshError.value = undefined
      notify(translate('已清除 {count} 份数据。', { count: ids.length }))
    } catch {
      notify(translate('未能清除浏览器数据。'))
    } finally {
      busy.value = false
    }
  }
  function removeAccount(id: string) {
    const item = savedAccounts.value.find((entry) => entry.id === id)
    if (!item) return
    if (item.action === 'forget') {
      return removeAccounts([id], translate('移除「{name}」的本地记录、设置、策略规则和品种规则？若终端仍勾选，下次刷新账户时会重新添加。', { name: item.name }))
    }
    if (item.detached) {
      return removeAccounts([id], translate('删除已移出连接的账户「{name}」及其历史、策略规则和品种规则？', { name: item.name }))
    }
    const message = item.linked
      ? '清除「{name}」的交易数据？账户连接、设置、策略规则和品种规则会保留。'
      : '删除报告「{name}」？该条目及其交易数据、策略规则和品种规则会从浏览器删除。'
    return removeAccounts([id], translate(message, { name: item.name }))
  }
  function removeAllAccounts() {
    const ids = savedAccounts.value.filter((item) => item.action !== 'forget').map((item) => item.id)
    return removeAccounts(ids, translate('清除全部数据？报告和已移出连接的账户会删除，已连接账户仅清除交易数据。'))
  }
  async function removeAccountRules(id: string) {
    const saved = library.accounts.get(id)
    if (busy.value || !saved || !saved.workspace.rules.some(matchesRulePage) ||
        !confirm(translate(symbolRules.value ? '删除 {account} 的全部品种规则？' : '删除 {account} 的全部策略规则？', { account: accountLabel(saved) }))) return
    busy.value = true
    try {
      const rules = saved.workspace.rules.filter((rule) => !matchesRulePage(rule))
      await library.put([{ ...saved, workspace: { ...saved.workspace, rules } }], undefined, { metaOnly: true })
      if (library.activeId.value === id) cancelEditRule()
      notify(translate(symbolRules.value ? '已删除该账户的品种规则。' : '已删除该账户的策略规则。'))
    } catch {
      notify(translate('未能保存规则变更。'))
    } finally {
      busy.value = false
    }
  }
  async function removeGroupRules(id: string) {
    const saved = library.groups.get(id)
    if (busy.value || !saved?.rules?.some(matchesRulePage) ||
        !confirm(translate(symbolRules.value ? '删除分组「{name}」的全部品种规则？' : '删除分组「{name}」的全部策略规则？', { name: saved.name }))) return
    busy.value = true
    try {
      const rules = saved.rules.filter((rule) => !matchesRulePage(rule))
      await library.saveGroup({ ...saved, rules: rules.length ? rules : undefined, updatedAt: Date.now() }, false)
      if (library.activeId.value === id) cancelEditRule()
      notify(translate(symbolRules.value ? '已删除该分组的品种规则。' : '已删除该分组的策略规则。'))
    } catch {
      notify(translate('未能保存规则变更。'))
    } finally {
      busy.value = false
    }
  }
  function syncHistory(id: PageId) {
    if (typeof window === 'undefined' || !window.history || !window.location) return
    const nextPath = pageToPath(id, routeBase)
    if (window.location.pathname === nextPath && !window.location.hash) return
    const target = nextPath + window.location.search
    try {
      window.history.pushState({ page: id }, '', target)
    } catch {}
  }
  function navigateTo(id: PageId) {
    page.value = id
    mobile.value = false
    syncHistory(id)
  }
  function openImport() {
    if (busy.value) return
    uploadOpen.value = true
    error.value = ''
  }
  function openTerminalConnection(prefillAddress = '') {
    if (busy.value) return
    terminalError.value = ''
    terminalPrefillAddress.value = prefillAddress
    terminalOpen.value = true
  }
  function viewStrategy(name: string) {
    viewPrefs.setAnalysisStrategyFilter(name)
    page.value = 'analysis'
    syncHistory('analysis')
  }

  return {
    ...state,
    ...analytics,
    ...charts,
    useTableSort: createTableSort(storage),
    analysisFilters,
    tradesFilters,
    fundsFilters,
    performanceOptions: viewPrefs.performanceOptions,
    slippageOptions: viewPrefs.slippageOptions,
    slippageSplit: viewPrefs.slippageSplit,
    resetFundsFilters,
    printReport,
    notify,
    pageReloadRequired,
    reloadPage,
    loadPageModule,
    resetFilters,
    resetCorrelationFilters,
    resetCorrelationSettings,
    loadFile,
    loadBridgeAccounts: syncBridgeRoster,
    refreshGroupMembers,
    updatingGroupId,
    removeBridgeConnection,
    bridgeConnections,
    activeBridgeSource,
    activeBridgeEndpoint,
    activeBridgeWarning,
    flatBridgeAlerts,
    visibleBridgeAlerts,
    bridgeUpdateNoticeEnabled,
    accountAutoRefreshEnabled,
    historyAutoRefreshEnabled,
    accountRefreshSeconds,
    historyRefreshMinutes,
    outdatedBridgeNotices,
    visibleOutdatedBridgeNotices,
    dismissBridgeAlert,
    dismissOutdatedBridge,
    dismissRefreshError,
    checkTerminalStatus,
    refreshLiveAccount,
    refreshTerminal,
    refreshAccountHistory,
    refreshGroupHistory,
    cancelGroupRefresh,
    groupRefreshProgress,
    refreshingHistoryIds,
    canRefreshTerminal,
    connectedInTab,
    refreshingTerminal,
    refreshingLive,
    lastRefresh,
    historyFromOtherRoute,
    loadingHistory: library.loadingHistory,
    lastFullRefresh,
    lastLiveRefresh,
    lastStatusRefresh,
    activeLiveAccount,
    activeLiveTimestamp,
    liveAccounts,
    hasNewActivity,
    activeRefreshError,
    openTerminalConnection,
    terminalOpen,
    terminalPrefillAddress,
    terminalError,
    isGroupView,
    activeGroup,
    activeGroupMembers,
    groupAggregation,
    savedGroups,
    settingsGroups,
    groupEligibleAccounts,
    createGroup,
    updateGroup,
    deleteGroup,
    ...ruleEditor,
    ruleTables,
    globalRules,
    clearGlobalRules,
    downloadBackup,
    restoreBackup,
    backupCount,
    removeAccount,
    removeAllAccounts,
    hasActiveData,
    hasActiveAccount,
    savedAccounts,
    navigateTo,
    openImport,
    viewStrategy,
    exportTrades,
    exportCashflows,
    exportDimensionStats,
    exportSlippage,
    exportExcel,
    accountsReady: library.ready,
    activeAccountId: library.activeId,
    activeIdentity,
    accountOptions,
    archivedAccounts,
    archivedGroups,
    switchAccount,
    removeAccountRules,
    removeGroupRules,
  }
}

export function provideTradeWorkspace(workspace = createTradeWorkspace()) {
  provide(workspaceKey, workspace)
  return workspace
}

/** 根组件只创建一次工作空间；子组件注入同一组 refs，避免每页重复初始化。 */
export function useTradeWorkspace(): TradeWorkspace {
  const workspace = inject(workspaceKey)
  if (!workspace)
    throw new Error('Trade workspace must be provided by the application root')
  return workspace
}
