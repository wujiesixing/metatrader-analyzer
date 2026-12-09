import {
  computed,
  ref,
  watch,
  provide,
  inject,
  onScopeDispose,
  getCurrentScope,
} from 'vue'
import type { InjectionKey } from 'vue'
import type {
  ImportResult,
  CorrelationFilters,
  TradeFilters,
  WorkspaceState,
  WorkspaceOptions,
  PageId,
  StrategyRule,
  CorrelationKey,
  CorrelationView,
  CorrelationOptions,
  OpeningOverlapOptions,
  Trade,
  MetaTraderPlatform,
} from '../types/trading.ts'
import { defaultCorrelationOptions } from '../lib/analytics/statistics.ts'
import { defaultOpeningOverlapOptions } from '../lib/analytics/openingOverlap.ts'
import { isCurrency } from '../lib/workspaceValidation.ts'
import type { AccountIdentity, LocalAccount, SavedBridgeSource } from '../lib/metatrader/localAccounts.ts'
import { readAccountBackup } from '../lib/metatrader/accountBackup.ts'
import { bridgeEndpoint, BridgeError, bridgeStatus, type BridgeProfile, type BridgeTerminal } from '../lib/metatrader/bridgeClient.ts'
import { useBridgeConnections } from './useBridgeConnections.ts'
import {
  accountLabel,
  savedAccountName,
  accountReference,
  backtestLabel,
  defaultAccountId,
  identityOf,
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
import { useTradeAnalytics } from './useTradeAnalytics.ts'
import { useChartOptions } from './useChartOptions.ts'
import { translate } from '../i18n.ts'

export type TradeWorkspace = ReturnType<typeof createTradeWorkspace>
const workspaceKey: InjectionKey<TradeWorkspace> = Symbol('trade-workspace')
const autoRefreshKey = 'metatrader-analyzer-auto-refresh'
const remoteAutoRefreshKey = 'metatrader-analyzer-remote-auto-refresh'
const defaultCorrelationGrouping: CorrelationKey = 'strategySymbol'
const defaultCorrelationView: CorrelationView = 'pnl'
const rosterRecoverableErrors = new Set([
  'bridge_unavailable', 'offline', 'disconnected', 'not_signed_in', 'terminal_unavailable',
  'mt4_indicator_required', 'mt5_ipc_unavailable', 'account_mismatch', 'terminal_mismatch', 'remote_source_not_found',
  'remote_key_invalid', 'remote_origin_forbidden',
])
const pageAssetLoadError = /^(?:failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|unable to preload CSS for)\b/i

export function createTradeWorkspace({
  storage = browserLocalStorage(),
  confirm = (message) => globalThis.confirm?.(message) ?? false,
  print = () => globalThis.print?.(),
}: WorkspaceOptions = {}) {
  let noticeTimer: ReturnType<typeof setTimeout> | undefined
  const page = ref<PageId>('dashboard'),
    mobile = ref(false),
    uploadOpen = ref(false),
    terminalOpen = ref(false),
    busy = ref(false),
    error = ref(''),
    terminalError = ref(''),
    notice = ref(''),
    pageReloadRequired = ref(false),
    search = ref(''),
    currentPage = ref(1),
    drawdown = ref(false),
    splitStrategies = ref(false),
    performanceMode = ref<'growth' | 'balance'>('growth'),
    corrBy = ref<CorrelationKey>(defaultCorrelationGrouping),
    corrView = ref<CorrelationView>(defaultCorrelationView),
    corrFilters = ref<CorrelationFilters>({ from: '', to: '', symbols: [], strategies: [] }),
    corrSettings = ref<CorrelationOptions>({ ...defaultCorrelationOptions }),
    openingSettings = ref<OpeningOverlapOptions>({ ...defaultOpeningOverlapOptions })
  const library = useAccountLibrary(storage, notify)
  const bridgeConnections = useBridgeConnections(storage)
  const sourceMode = library.field('sourceMode'),
    report = library.field('report'),
    trades = library.field('trades'),
    initial = library.field('initial'),
    currency = library.field('currency'),
    rules = library.field('rules'),
    account = library.field('account')
  const hasActiveData = computed(() => hasAccountData(library.active.value))
  const activeIdentity = computed(() => library.active.value.identity)
  const activeBridgeSource = computed(() => library.active.value.bridgeSource)
  const hasActiveAccount = computed(() => canSelectAccount(library.active.value))
  const activeBridgeEndpoint = computed(() => activeBridgeSource.value ? new URL(activeBridgeSource.value.address).host : '')
  const usesHttps = computed(() => activeBridgeSource.value?.address.startsWith('https:'))
  const canRefreshTerminal = computed(() => Boolean(activeBridgeSource.value))
  const localAutoRefresh = ref(false)
  const remoteAutoRefresh = ref(false)
  const autoRefreshTerminal = computed({
    get: () => usesHttps.value ? remoteAutoRefresh.value : localAutoRefresh.value,
    set: (enabled) => {
      const preference = usesHttps.value ? remoteAutoRefresh : localAutoRefresh
      preference.value = enabled
    },
  })
  const connectedInTab = computed(() => !!activeBridgeSource.value && bridgeConnections.isConnected(activeBridgeSource.value))
  const refreshingTerminal = ref(false)
  const lastRefresh = computed(() => {
    const captured = activeBridgeSource.value?.captured
    return captured !== undefined && hasActiveData.value ? new Date(captured * 1000) : undefined
  })
  const refreshError = ref<{ accountId: string; message: string; code?: string; failedAt: number }>()
  const activeRefreshError = computed(() => refreshError.value?.accountId === library.activeId.value
    ? refreshError.value.message : '')
  const activeStatusKey = computed(() => {
    const binding = activeBridgeSource.value
    return binding ? JSON.stringify([library.activeId.value, binding.address, binding.bridgeId, binding.sourceId]) : ''
  })
  const statusIssue = ref<{ key: string; code: string }>()
  const activeStatusCode = computed(() => statusIssue.value?.key === activeStatusKey.value ? statusIssue.value.code : undefined)
  let latestStatusCheck = 0
  const activeBridgeWarning = computed(() => {
    if (!activeStatusKey.value) return ''
    const code = activeStatusCode.value
    if (code === 'remote_source_not_found') return ''
    if (!connectedInTab.value && code !== 'remote_key_invalid' && code !== 'bridge_identity_changed') {
      return bridgeStatus('bridge_pairing_required')
    }
    if (code === 'account_mismatch' && !usesHttps.value) {
      return translate('终端当前账户已变化。请重新获取终端账户。')
    }
    return code ? bridgeStatus(code) : ''
  })
  try {
    localAutoRefresh.value = storage?.getItem(autoRefreshKey) === 'true'
    remoteAutoRefresh.value = storage?.getItem(remoteAutoRefreshKey) === 'true'
  } catch {}
  watch(localAutoRefresh, (enabled) => {
    try { storage?.setItem(autoRefreshKey, String(enabled)) } catch {}
  })
  watch(remoteAutoRefresh, (enabled) => {
    try { storage?.setItem(remoteAutoRefreshKey, String(enabled)) } catch {}
  })
  if (getCurrentScope()) {
    const visible = typeof document !== 'undefined'
    const browserWindow = typeof window !== 'undefined' ? window : undefined
    const onPreloadError = (event: Event & { payload?: unknown }) => {
      recordPageAssetFailure(event.payload)
    }
    browserWindow?.addEventListener('vite:preloadError', onPreloadError)
    function checkWhileVisible() {
      if (document.visibilityState === 'visible' && !terminalOpen.value && !uploadOpen.value) {
        void checkTerminalStatus()
      }
    }
    if (visible) {
      watch([activeStatusKey, connectedInTab, terminalOpen, uploadOpen], checkWhileVisible, { immediate: true })
      document.addEventListener('visibilitychange', checkWhileVisible)
    }
    const statusTimer = visible ? setInterval(checkWhileVisible, 30000) : undefined
    const historyTimer = visible ? setInterval(() => {
      if (hasActiveData.value && autoRefreshTerminal.value && connectedInTab.value && activeStatusCode.value !== 'remote_source_not_found' &&
          !activeBridgeWarning.value && !activeRefreshError.value &&
          document.visibilityState === 'visible' && !terminalOpen.value && !uploadOpen.value) {
        void refreshTerminal(true)
      }
    }, 60000) : undefined
    onScopeDispose(() => {
      clearTimeout(noticeTimer)
      clearInterval(statusTimer)
      clearInterval(historyTimer)
      if (visible) document.removeEventListener('visibilitychange', checkWhileVisible)
      browserWindow?.removeEventListener('vite:preloadError', onPreloadError)
    })
  }
  const savedAccounts = computed(() => [...library.accounts.values()]
    .filter((item) => item.id !== defaultAccountId || hasAccountData(item) || item.workspace.rules.length > 0)
    .sort(({ bridgeSource: first }, { bridgeSource: second }) => {
      if (!first || !second) return Number(Boolean(first)) - Number(Boolean(second))
      return first.address.localeCompare(second.address) ||
        (first.terminalOrder ?? Number.MAX_SAFE_INTEGER) - (second.terminalOrder ?? Number.MAX_SAFE_INTEGER)
    })
    .map((item) => {
      const { workspace, identity, bridgeSource } = item
      const hasData = hasAccountData(item)
      const backtest = backtestLabel(workspace.report)
      const platform = workspace.report?.platform ?? identity?.platform
      const detail = [
        !bridgeSource && !backtest && platform?.toUpperCase(),
        bridgeSource?.terminalLabel,
        !backtest && (identity?.server ?? workspace.report?.server),
        bridgeSource && new URL(bridgeSource.address).host,
        !hasData && translate('没有交易数据'),
      ].filter(Boolean).join(' · ')
      return {
        id: item.id,
        name: savedAccountName(item),
        detail,
        backtest,
        hasData,
        linked: Boolean(bridgeSource),
        count: workspace.trades.length,
        current: item.id === library.activeId.value,
      }
    }))
  const accountOptions = computed(() => savedAccounts.value.filter((item) => item.hasData || item.linked)
    .map((item) => ({
      ...item,
      detail: [item.backtest, !item.linked && translate('导入的报告'), item.detail].filter(Boolean).join(' · '),
    })))
  const backupAccounts = computed(() => [...library.accounts.values()]
    .filter((item) => canSelectAccount(item) || item.workspace.rules.length > 0))
  const backupCount = computed(() => backupAccounts.value.length)
  const archivedAccounts = computed(() => [...library.accounts.values()]
    .filter((item) => item.identity && item.workspace.rules.length)
    .map((item) => ({
      id: item.id,
      label: accountLabel(item),
      rules: item.workspace.rules,
      current: item.id === library.activeId.value,
    })))
  const ruleName = ref(''),
    rulePrefixes = ref<string[]>([]),
    editingRuleName = ref('')
  const filters = ref<TradeFilters>({
    from: '',
    to: '',
    symbols: [],
    strategies: [],
    direction: '',
    weekday: '',
  })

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
    drawdown,
    splitStrategies,
    performanceMode,
    corrBy,
    corrView,
    corrFilters,
    corrSettings,
    openingSettings,
    ruleName,
    filters,
  }
  const analytics = useTradeAnalytics(state)
  const charts = useChartOptions({ ...state, ...analytics })
  watch(
    [filters, search],
    () => {
      currentPage.value = 1
    },
    { deep: true },
  )
  function printReport() {
    print()
  }
  function recordPageAssetFailure(error: unknown) {
    if (!(error instanceof Error) || !pageAssetLoadError.test(error.message)) return false
    pageReloadRequired.value = true
    return true
  }
  async function loadPageModule<T>(load: () => Promise<T>) {
    try {
      return await load()
    } catch (error) {
      if (!recordPageAssetFailure(error)) throw error
    }
  }
  function reloadPage() {
    if (!busy.value) globalThis.location?.reload()
  }
  function loadReportImporter() {
    return loadPageModule(() => import('../lib/reports/importer.ts'))
  }
  async function exportExcel(trades: readonly Trade[], filename?: string, platform?: MetaTraderPlatform) {
    try {
      const importer = await loadReportImporter()
      importer?.exportExcel(trades, filename, platform)
    } catch {
      notify(translate('无法导出 Excel 文件。'))
    }
  }
  function exportTrades(trades: readonly Trade[]) {
    const platform = report.value?.kind === 'backtest' ? report.value.platform : undefined
    const filename = platform ? `${platform.toUpperCase()} ${translate('回测交易')}.xlsx` : undefined
    return exportExcel(trades, filename, platform)
  }
  function notify(message: string) {
    notice.value = message
    clearTimeout(noticeTimer)
    noticeTimer = setTimeout(() => (notice.value = ''), 5000)
  }
  function resetFilters() {
    filters.value = {
      from: '',
      to: '',
      symbols: [],
      strategies: [],
      direction: '',
      weekday: '',
    }
  }
  function resetCorrelationFilters() {
    corrFilters.value = { from: '', to: '', symbols: [], strategies: [] }
  }
  function resetCorrelationSettings() {
    resetCorrelationFilters()
    corrBy.value = defaultCorrelationGrouping
    corrView.value = defaultCorrelationView
    corrSettings.value = { ...defaultCorrelationOptions }
    openingSettings.value = { ...defaultOpeningOverlapOptions }
  }
  function resetAccountView() {
    cancelEditRule()
    resetFilters()
    resetCorrelationFilters()
    search.value = ''
    currentPage.value = 1
  }
  async function switchAccount(id: string) {
    if (busy.value || !library.select(id)) return
    resetAccountView()
    mobile.value = false
    await syncFirstSelection()
  }
  function accountFromImport(
    result: ImportResult,
    label: string,
    { resolveAnalyticsInitial, syncReportInitial }: typeof import('../lib/reports/importer.ts'),
    bridgeSource?: SavedBridgeSource,
  ): LocalAccount {
    const report = syncReportInitial(result.report)
    const reportIdentity = identityOf(report)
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
        report,
        sourceMode: result.dealMode ? 'deals' : 'positions',
        account: previous?.workspace.account || (reportIdentity ? accountReference(reportIdentity) : report.expert || label),
        initial: resolveAnalyticsInitial(report),
        currency: useSavedCurrency ? previous.workspace.currency : isCurrency(report.currency) ? report.currency : 'USD',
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
  async function bridgeAccount(profile: BridgeProfile, terminalId: string, expected: AccountIdentity) {
    const importer = await loadReportImporter()
    if (!importer) return
    const { binding, snapshot } = await bridgeConnections.snapshot(profile, terminalId)
    const previous = library.accounts.get(terminalAccountId(expected))?.bridgeSource
    const imported = accountFromImport(importer.importTerminalSnapshot(snapshot), binding.platform.toUpperCase(), importer,
      { ...previous, ...binding })
    if (imported.id !== terminalAccountId(expected) || binding.platform !== expected.platform) {
      throw new BridgeError(translate(profile.address.startsWith('http:')
        ? '终端当前账户已变化。请重新获取终端账户。'
        : '终端的账户与登记账户不同。'), 'account_mismatch')
    }
    if (previous?.captured !== undefined && previous.bridgeId === binding.bridgeId && previous.sourceId === binding.sourceId &&
        binding.captured < previous.captured) {
      throw new Error(translate('桥接快照比当前保存的数据更早。'))
    }
    return imported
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

  function syncFirstSelection() {
    if (activeBridgeSource.value?.captured === undefined && !hasActiveData.value && connectedInTab.value) {
      return refreshTerminal(true)
    }
  }

  async function loadBridgeAccounts({ host, port, pairingCode, remember }: {
    host: string
    port: string
    pairingCode: string
    remember: boolean
  }) {
    if (busy.value || !library.ready.value) return false
    busy.value = true
    terminalError.value = ''
    try {
      const { profile, sources, pending } = await bridgeConnections.connect(bridgeEndpoint(host, port), pairingCode, remember)
      const terminals = new Map<string, { terminal: BridgeTerminal; order: number }>()
      sources.forEach((terminal, terminalOrder) => {
        if (!terminal.login || !terminal.server) return
        const id = terminalAccountId(terminal)
        const first = terminals.get(id)
        // Keep the account's list position, but use a readable terminal if it is shared twice.
        if (!first || (first.terminal.status !== 'ready' && terminal.status === 'ready')) {
          terminals.set(id, { terminal, order: first?.order ?? terminalOrder })
        }
      })
      const stillChecking = sources.some((terminal) => terminal.status === 'checking' && !terminal.login) ||
        pending.some(({ status }) => status === 'checking' || status === 'ready')
      if (!terminals.size) {
        if (!sources.length && !pending.length) {
          terminalError.value = translate('暂无共享终端。请在 MetaTrader Analyzer Bridge 中勾选终端，再获取终端账户。')
        } else if (bridgeConnections.terminalIssues(profile).length) {
          terminalError.value = translate('没有可登记的终端账户。')
        } else if (stillChecking) {
          terminalError.value = translate('桥接正在检查部分终端。请稍后重新获取终端账户。')
        } else {
          terminalError.value = translate('没有可登记的终端账户。请确认终端已登录，再获取终端账户。')
        }
        return false
      }
      const reports: LocalAccount[] = []
      const registered = [...terminals].map(([id, { terminal, order }]): LocalAccount => {
        const { login, server, platform } = terminal
        const identity = { login, server, platform }
        const previous = library.accounts.get(id)
        const previousSource = previous?.bridgeSource
        const captured = previousSource?.bridgeId === profile.bridgeId && previousSource.sourceId === terminal.id
          ? previousSource.captured : undefined
        const report = legacyReportBeforeLink(id)
        if (report) reports.push(report)
        return {
          id,
          identity,
          bridgeSource: { ...profile, sourceId: terminal.id, platform, captured, terminalLabel: terminal.label, terminalOrder: order },
          workspace: previousSource && previous ? previous.workspace : {
            ...emptyWorkspace(),
            account: previous?.workspace.account || accountReference(identity),
            currency: previous?.workspace.currency ?? 'USD',
            rules: previous?.workspace.rules ?? [],
          },
        }
      })
      const previousAccounts = [...library.accounts.values()].flatMap((account) => {
        const source = account.bridgeSource
        return source?.address === profile.address && source.terminalOrder !== undefined && !terminals.has(account.id)
          ? [{ ...account, bridgeSource: { ...source, terminalOrder: undefined } }] : []
      })
      await library.put([...reports, ...previousAccounts, ...registered], registered[0].id)
      refreshError.value = undefined
      statusIssue.value = undefined
      resetAccountView()
      terminalOpen.value = false
      const summary = translate('已获取 {count} 个终端账户。', { count: registered.length })
      notify(stillChecking ? summary + ' ' + translate('桥接正在检查部分终端。请稍后重新获取终端账户。') : summary)
    } catch (error) {
      terminalError.value = error instanceof Error ? error.message : translate('连接桥接失败。')
      return false
    } finally {
      busy.value = false
    }
    await syncFirstSelection()
    return true
  }

  async function checkTerminalStatus() {
    const binding = activeBridgeSource.value
    const expected = activeIdentity.value
    if (!binding || !expected || !connectedInTab.value || busy.value) return
    const key = activeStatusKey.value
    const check = ++latestStatusCheck
    const previousError = refreshError.value
    let code: string | undefined
    let requestedAt = 0
    try {
      const roster = await bridgeConnections.roster(binding)
      requestedAt = roster.requestedAt
      const terminal = roster.sources.find((item) => item.id === binding.sourceId)
      if (!terminal) {
        const pendingStatus = roster.pending.find((item) => item.id === binding.sourceId)?.status
        if (pendingStatus === 'checking') return
        code = pendingStatus && pendingStatus !== 'ready' ? pendingStatus : 'remote_source_not_found'
      } else if (terminal.platform !== binding.platform) code = 'terminal_mismatch'
      else if (terminal.status === 'checking') return
      else if (terminal.status !== 'ready') code = terminal.status
      else if (terminalAccountId(terminal) !== terminalAccountId(expected)) code = 'account_mismatch'
    } catch (error) {
      code = error instanceof BridgeError && error.code ? error.code : 'bridge_unavailable'
    }
    if (check !== latestStatusCheck || activeStatusKey.value !== key || activeBridgeSource.value !== binding) return
    statusIssue.value = code ? { key, code } : undefined
    if (previousError?.accountId === library.activeId.value && refreshError.value === previousError && requestedAt > previousError.failedAt &&
        ((!code && rosterRecoverableErrors.has(previousError.code ?? '')) ||
          (code === 'remote_source_not_found' && previousError.code !== 'remote_source_not_found'))) refreshError.value = undefined
  }

  async function refreshTerminal(automatic = false) {
    const identity = activeIdentity.value
    if (busy.value || !library.ready.value || !identity?.server) return
    const binding = activeBridgeSource.value
    if (!binding || !bridgeConnections.isConnected(binding)) {
      openTerminalConnection()
      return
    }
    const id = library.activeId.value
    busy.value = refreshingTerminal.value = true
    try {
      const refreshed = await bridgeAccount(binding, binding.sourceId, identity)
      if (!refreshed) return
      await library.put([refreshed])
      refreshError.value = undefined
      statusIssue.value = undefined
      if (!automatic) notify(translate('已刷新 {account} 的交易历史。', { account: accountLabel(refreshed) }))
    } catch (e) {
      const code = e instanceof BridgeError ? e.code : undefined
      if (automatic && code === 'remote_source_not_found') {
        statusIssue.value = { key: activeStatusKey.value, code }
        refreshError.value = undefined
      } else {
        refreshError.value = {
          accountId: id,
          message: e instanceof Error ? e.message : translate('刷新失败。'),
          code,
          failedAt: performance.now(),
        }
      }
    } finally {
      busy.value = refreshingTerminal.value = false
    }
  }
  function addRule() {
    const name = ruleName.value.trim()
    const selected = [...new Set(rulePrefixes.value.map((prefix) => prefix.trim()).filter(Boolean))]
    if (!name || !selected.length) return
    const prev = editingRuleName.value
    rules.value = [
      ...rules.value.filter((r) => r.name !== name && (!prev || r.name !== prev)),
      { name, prefixes: selected },
    ]
    ruleName.value = ''
    rulePrefixes.value = []
    editingRuleName.value = ''
    notify(translate(prev ? '策略规则已更新' : '策略规则已保存'))
  }
  function startEditRule(r: StrategyRule) {
    editingRuleName.value = r.name
    ruleName.value = r.name
    rulePrefixes.value = [...r.prefixes]
  }
  function cancelEditRule() {
    editingRuleName.value = ''
    ruleName.value = ''
    rulePrefixes.value = []
  }
  function removeRule(name: string) {
    rules.value = rules.value.filter((r) => r.name !== name)
    if (editingRuleName.value === name) cancelEditRule()
  }
  function ruleLabel(r: StrategyRule) {
    if (r.prefixes.length === 1) return translate('备注 {value}', { value: r.prefixes[0] })
    return translate('备注 {count} 条', { count: r.prefixes.length })
  }
  /** 已被其他规则占用的备注（编辑中的规则除外，便于回显勾选） */
  function claimedComments(exceptName = '') {
    const set = new Set<string>()
    for (const r of rules.value) {
      if (exceptName && r.name === exceptName) continue
      for (const prefix of r.prefixes) set.add(prefix)
    }
    return set
  }
  function downloadBackup(scope: 'current' | 'all') {
    if (busy.value || !library.ready.value) return
    const accounts = scope === 'all' ? backupAccounts.value : backupAccounts.value.filter((item) => item.id === library.activeId.value)
    if (!accounts.length) return
    const activeId = accounts.some((item) => item.id === library.activeId.value) ? library.activeId.value : accounts[0].id
    const archive = { version: 3, accounts, activeId }
    const blob = new Blob([JSON.stringify(archive)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const download = document.createElement('a')
    download.href = url
    const timestamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
    download.download = `metatrader-analyzer-${scope}-backup-${timestamp}.json`
    download.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    notify(translate('已导出 {count} 份数据的备份。', { count: accounts.length }))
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
      let activeId = backup.activeId
      const restored = backup.accounts.map((item) => {
        if (!item.identity || item.bridgeSource) return item
        const id = reportAccountId(item.identity)
        if (item.id === id || (!library.accounts.has(id) && !library.accounts.get(item.id)?.bridgeSource)) return item
        const report = sourceIds.has(id) ? { ...item, id: 'file:' + crypto.randomUUID(), identity: undefined } : { ...item, id }
        if (item.id === backup.activeId) activeId = report.id
        return report
      })
      const incomingIds = new Set(restored.map((item) => item.id))
      const preserved: LocalAccount[] = []
      let replacements = 0
      for (const item of restored) {
        const report = item.bridgeSource && legacyReportBeforeLink(item.id, incomingIds)
        const current = library.accounts.get(item.id)
        if (report) preserved.push(report)
        else if (current && (canSelectAccount(current) || current.workspace.rules.length)) replacements++
      }
      if (replacements && !confirm(translate('恢复备份将覆盖 {count} 份已有数据，包括交易、策略规则和设置。是否继续？', { count: replacements })))
        return false
      await library.put([...preserved, ...restored], activeId)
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
        const account = library.accounts.get(id)
        if (!account?.bridgeSource) deleted.push(id)
        else cleared.push({ ...account, workspace: { ...account.workspace, trades: [], report: null } })
      }
      await library.remove(deleted, cleared)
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
    const account = savedAccounts.value.find((item) => item.id === id)
    if (!account || (account.linked && !account.hasData)) return
    const message = account.linked
      ? '清除「{name}」的交易数据？账户连接、设置和策略规则会保留。'
      : '删除报告「{name}」？该条目及其交易数据和策略规则会从浏览器删除。'
    return removeAccounts([id], translate(message, { name: account.name }))
  }
  function removeAllAccounts() {
    const ids = savedAccounts.value.filter((item) => !item.linked || item.hasData).map((item) => item.id)
    return removeAccounts(ids, translate('清除全部数据？报告条目会删除，已连接账户仅清除交易数据。'))
  }
  async function removeAccountRules(id: string) {
    const saved = library.accounts.get(id)
    if (busy.value || !saved || !confirm(translate('删除 {account} 的全部策略规则？', { account: accountLabel(saved) }))) return
    busy.value = true
    try {
      await library.put([{ ...saved, workspace: { ...saved.workspace, rules: [] } }])
      if (library.activeId.value === id) cancelEditRule()
      notify(translate('已删除该账户的策略规则。'))
    } catch {
      notify(translate('未能保存规则变更。'))
    } finally {
      busy.value = false
    }
  }
  function navigateTo(id: PageId) {
    page.value = id
    mobile.value = false
  }
  function openImport() {
    if (busy.value) return
    uploadOpen.value = true
    error.value = ''
  }
  function openTerminalConnection() {
    if (busy.value) return
    terminalError.value = ''
    terminalOpen.value = true
  }
  function viewStrategy(name: string) {
    resetFilters()
    filters.value.strategies = [name]
    page.value = 'analysis'
  }
  return {
    ...state,
    ...analytics,
    ...charts,
    printReport,
    notify,
    pageReloadRequired,
    reloadPage,
    loadPageModule,
    resetFilters,
    resetCorrelationFilters,
    resetCorrelationSettings,
    loadFile,
    loadBridgeAccounts,
    bridgeConnections,
    activeBridgeSource,
    activeBridgeEndpoint,
    activeBridgeWarning,
    checkTerminalStatus,
    refreshTerminal,
    canRefreshTerminal,
    autoRefreshTerminal,
    connectedInTab,
    refreshingTerminal,
    lastRefresh,
    activeRefreshError,
    openTerminalConnection,
    terminalOpen,
    terminalError,
    addRule,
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
    exportExcel,
    rulePrefixes,
    editingRuleName,
    ruleLabel,
    startEditRule,
    cancelEditRule,
    removeRule,
    claimedComments,
    accountsReady: library.ready,
    activeAccountId: library.activeId,
    activeIdentity,
    accountOptions,
    archivedAccounts,
    switchAccount,
    removeAccountRules,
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
