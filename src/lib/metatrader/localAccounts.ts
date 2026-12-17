import { cloneRule } from '../analytics/classificationRules.ts'
import { toRaw } from 'vue'
import {
  isMetaTraderPlatform,
  type AccountGroup,
  type AccountReport,
  type MetaTraderPlatform,
  type SavedWorkspace,
  type ClassificationRule,
} from '../../types/trading.ts'
import type { RawBridgeSnapshot } from '../reports/snapshotMerge.ts'
import { isRecord, isRule, parseSavedWorkspace } from '../workspaceValidation.ts'
import { translate } from '../../i18n.ts'
import { bridgeAddress, readBridgeSource, type BridgeSource } from './bridgeClient.ts'

export interface AccountIdentity {
  login: string
  server: string
  platform?: MetaTraderPlatform
}

interface HistoryIndex {
  count: number
  hasData: boolean
  platform?: AccountReport['platform']
  kind?: AccountReport['kind']
  currency?: string
  server?: string
}

export interface LocalAccount {
  deferred?: HistoryIndex
  id: string
  identity?: AccountIdentity
  bridgeSource?: SavedBridgeSource
  workspace: SavedWorkspace
}

export interface BridgeRoute extends BridgeSource {
  bindingRevision?: string
  terminalOrder?: number
}

export interface SavedBridgeSource extends BridgeRoute {
  detached?: true
  otherRoutes?: BridgeRoute[]
  captured?: number
  lastFullSync?: number
  syncCursor?: string
  lastSync?: number
  historyCount?: number
}

export const defaultAccountId = 'local'
export const groupIdPrefix = 'group:'

export function isGroupId(id: string) {
  return id.startsWith(groupIdPrefix)
}

export function canJoinGroup(account: LocalAccount) {
  if (account.bridgeSource || account.deferred?.hasData) return true
  if (account.id === defaultAccountId && !account.workspace.report && !account.workspace.trades.length) return false
  return account.workspace.report !== null || account.workspace.trades.length > 0
}

export function identityOf(report: AccountReport | null): AccountIdentity | undefined {
  if (report?.kind === 'backtest') return undefined
  const login = report?.accountId?.trim()
  if (login) return { login, server: report?.server?.trim() || '', platform: report?.platform }
}

export function terminalAccountId({ login, server, platform }: AccountIdentity) {
  return (platform ?? 'terminal') + ':' + JSON.stringify([server.trim().toLowerCase(), login.trim()])
}

export function reportAccountId(identity: AccountIdentity) {
  return `file:${terminalAccountId(identity)}`
}

export function accountReference({ login, platform }: AccountIdentity) {
  return platform ? `${platform.toUpperCase()} #${login}` : `#${login}`
}

export function accountDisplay(identity: AccountIdentity) {
  return [accountReference(identity), identity.server].filter(Boolean).join(' · ')
}

/** The default name already includes platform and login. Keep both visible after a rename. */
export function accountDetail(item: LocalAccount) {
  const { identity, workspace } = item
  if (!identity) return workspace.report?.server ?? item.deferred?.server
  return savedAccountName(item) === accountReference(identity) ? identity.server : accountDisplay(identity)
}

export function backtestLabel(report: Pick<AccountReport, 'kind' | 'platform'> | null) {
  return report?.kind === 'backtest' && report.platform
    ? translate('{platform} 回测', { platform: report.platform.toUpperCase() })
    : ''
}

export function savedAccountName({ workspace, identity }: LocalAccount) {
  if (workspace.account && workspace.account !== '本地账户') return workspace.account
  return identity ? accountReference(identity) : translate('未命名数据')
}

export function accountLabel(item: LocalAccount) {
  const { workspace, identity } = item
  const name = savedAccountName(item)
  if (!identity) return [name, backtestLabel(item.deferred ?? workspace.report)].filter(Boolean).join(' · ')
  const login = accountReference(identity)
  const details = `${login} · ${identity.server || translate('服务器未知')}`
  return name && name !== login
    ? translate('{name}（{details}）', { name, details })
    : details
}

function restoreBacktestReport(workspace: SavedWorkspace): SavedWorkspace {
  const report = workspace.report
  if (!report || report.kind || !report.expert?.trim() ||
      report.initialDeposit === undefined || report.initialDeposit <= 0 ||
      report.account?.trim() || report.accountId?.trim() || report.server?.trim()) return workspace

  const openingBalance = report.cashflows[0]
  // 早期导入仅支持 MT5 回测。缺少平台时，额外核对报告初始入金与首笔余额成交。
  const platform = report.platform ?? (
    openingBalance?.direction === 'balance' && openingBalance.net === report.initialDeposit ? 'mt5' : undefined
  )
  return platform ? { ...workspace, report: { ...report, platform, kind: 'backtest' } } : workspace
}

// Copy only routing fields. In particular, an alternate route must not carry
// nested routes, snapshot validators or pairing credentials.
export function copyBridgeRoute({ address, bridgeId, sourceId, platform, terminalOrder, bindingRevision }: BridgeRoute): BridgeRoute {
  return {
    address, bridgeId, sourceId, platform,
    ...(bindingRevision ? { bindingRevision } : {}),
    ...(terminalOrder !== undefined ? { terminalOrder } : {}),
  }
}

function readBridgeRoute(value: unknown): BridgeRoute | undefined {
  const source = readBridgeSource(value)
  if (!source || !isRecord(value)) return
  const { terminalOrder, bindingRevision } = value
  return {
    ...source,
    ...(typeof bindingRevision === 'string' && bindingRevision.length <= 128 && bindingRevision ? { bindingRevision } : {}),
    ...(typeof terminalOrder === 'number' && Number.isInteger(terminalOrder) && terminalOrder >= 0 && terminalOrder < 100
      ? { terminalOrder } : {}),
  }
}

function readSavedBridgeSource(value: unknown): SavedBridgeSource | undefined {
  const source = readBridgeRoute(value)
  if (!source || !isRecord(value)) return
  const { captured, syncCursor, historyCount, lastFullSync, lastSync } = value
  if (captured !== undefined && (typeof captured !== 'number' || !Number.isSafeInteger(captured * 1000) || captured <= 0)) return
  const otherRoutes = Array.isArray(value.otherRoutes) ? value.otherRoutes.map(readBridgeRoute)
    .filter((route): route is BridgeRoute => route?.platform === source.platform && route.address !== source.address) : []
  return {
    ...source,
    ...(value.detached === true ? { detached: true } : otherRoutes.length ? { otherRoutes } : {}),
    ...(captured !== undefined ? { captured } : {}),
    ...(source.bindingRevision && typeof syncCursor === 'string' && typeof lastFullSync === 'number' && Number.isSafeInteger(lastFullSync) && lastFullSync > 0 ? { lastFullSync } : {}),
    ...(source.bindingRevision && typeof syncCursor === 'string' && typeof lastSync === 'number' && Number.isSafeInteger(lastSync) && lastSync > 0 ? { lastSync } : {}),
    ...(typeof syncCursor === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(syncCursor) ? { syncCursor } : {}),
    ...(typeof historyCount === 'number' && Number.isSafeInteger(historyCount) && historyCount >= 0 ? { historyCount } : {}),
  }
}

export function readGroup(value: unknown): AccountGroup | null {
  if (!isRecord(value) || typeof value.id !== 'string' || !isGroupId(value.id) || value.id.length <= groupIdPrefix.length) return null
  if (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 60) return null
  if (!Array.isArray(value.accountIds)) return null
  const accountIds = [...new Set(value.accountIds.filter((id): id is string =>
    typeof id === 'string' && id.length > 0 && !isGroupId(id) && id !== defaultAccountId,
  ))]
  let address: string | undefined
  if (value.bridgeAddress !== undefined) {
    if (typeof value.bridgeAddress !== 'string') return null
    try {
      address = bridgeAddress(value.bridgeAddress)
    } catch {
      return null
    }
  }
  let rules: AccountGroup['rules']
  if (value.rules !== undefined) {
    if (!Array.isArray(value.rules) || !value.rules.every(isRule)) return null
    if (value.rules.length) {
      rules = value.rules.map(cloneRule)
    }
  }
  const now = Date.now()
  const createdAt = typeof value.createdAt === 'number' && Number.isSafeInteger(value.createdAt) && value.createdAt > 0
    ? value.createdAt : now
  const updatedAt = typeof value.updatedAt === 'number' && Number.isSafeInteger(value.updatedAt) && value.updatedAt > 0
    ? value.updatedAt : createdAt
  return {
    id: value.id,
    name: value.name.trim(),
    accountIds,
    ...(rules ? { rules } : {}),
    ...(address ? { bridgeAddress: address } : {}),
    createdAt,
    updatedAt,
  }
}

export function readAccount(value: unknown): LocalAccount | null {
  if (!isRecord(value) || typeof value.id !== 'string') return null
  const workspace = parseSavedWorkspace(value.workspace)
  if (!workspace) return null
  const fileAccount = value.id.startsWith('file:')
  if (workspace.report?.kind === 'backtest' && !fileAccount) return null
  let identity: AccountIdentity | undefined
  if (value.identity !== undefined) {
    const input = value.identity
    if (
      !isRecord(input) || typeof input.login !== 'string' || !input.login.trim() ||
      typeof input.server !== 'string' || !input.server.trim() ||
      (input.platform !== undefined && !isMetaTraderPlatform(input.platform))
    ) return null
    identity = { login: input.login, server: input.server, platform: input.platform }
    if (value.id !== terminalAccountId(identity) && value.id !== reportAccountId(identity)) return null
  } else if (value.id !== defaultAccountId && !fileAccount) {
    return null
  }
  const bridgeSource = identity?.server && !fileAccount
    ? readSavedBridgeSource(value.bridgeSource)
    : undefined
  return {
    id: value.id,
    identity,
    ...(bridgeSource && bridgeSource.platform === identity?.platform ? { bridgeSource } : {}),
    workspace: fileAccount && value.bridgeSource === undefined ? restoreBacktestReport(workspace) : workspace,
  }
}

function requestResult<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function transactionComplete(transaction: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error ?? new Error(translate('本地数据已变化，请刷新页面。')))
  })
}

interface AccountHistoryRecord {
  id: string
  trades: SavedWorkspace['trades']
  report: SavedWorkspace['report']
  rawSnapshot?: RawBridgeSnapshot
}

interface StoredAccountMeta {
  revision?: string
  summary?: HistoryIndex
  id: string
  identity?: AccountIdentity
  bridgeSource?: SavedBridgeSource
  workspace: Omit<SavedWorkspace, 'trades' | 'report'> & Partial<Pick<SavedWorkspace, 'trades' | 'report'>>
}

export interface StorageSaveOptions {
  metaOnly?: boolean
  groups?: AccountGroup[]
  removedGroupIds?: readonly string[]
  globalRules?: ClassificationRule[]
  rawSnapshots?: ReadonlyMap<string, RawBridgeSnapshot | null>
}

/** 递归剥离 Vue Proxy，避免 IndexedDB structured clone 报错且免去全量 JSON.stringify/parse 开销。 */
function stripProxies<T>(value: T): T {
  const raw = toRaw(value)
  if (raw === null || typeof raw !== 'object') return raw
  if (Array.isArray(raw)) {
    const copy = new Array(raw.length)
    for (let i = 0; i < raw.length; i++) copy[i] = stripProxies(raw[i])
    return copy as T
  }
  const copy: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(raw)) {
    if (item !== undefined) copy[key] = stripProxies(item)
  }
  return copy as T
}

export function createLocalAccountStorage(factory = globalThis.indexedDB) {
  if (!factory) return null
  // A version is acknowledged only after the transaction has committed. A stale
  // tab must never overwrite a restore, deletion or a newer synchronization.
  const versions = new Map<string, string | undefined>()
  function checkVersion(store: IDBObjectStore, id: string) {
    const request = store.get(id)
    request.onsuccess = () => {
      const live = request.result as StoredAccountMeta | undefined
      if (Boolean(live) !== versions.has(id) || live?.revision !== versions.get(id)) store.transaction.abort()
    }
  }
  let connecting: Promise<IDBDatabase> | undefined
  function open() {
    connecting ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open('metatrader-analyzer-local', 2)
      request.onupgradeneeded = (event) => {
        const database = request.result
        const transaction = request.transaction
        if (!database.objectStoreNames.contains('accounts')) {
          database.createObjectStore('accounts', { keyPath: 'id' })
        }
        if (!database.objectStoreNames.contains('settings')) {
          database.createObjectStore('settings')
        }
        if (!database.objectStoreNames.contains('accountHistory')) {
          database.createObjectStore('accountHistory', { keyPath: 'id' })
        }
        if (!database.objectStoreNames.contains('groups')) {
          database.createObjectStore('groups', { keyPath: 'id' })
        }
        if (event.oldVersion > 0 && event.oldVersion < 2 && transaction) {
          const accountStore = transaction.objectStore('accounts')
          const historyStore = transaction.objectStore('accountHistory')
          const allRequest = accountStore.getAll()
          allRequest.onsuccess = () => {
            for (const row of allRequest.result as StoredAccountMeta[]) {
              if (!isRecord(row) || typeof row.id !== 'string' || !isRecord(row.workspace)) continue
              if ('trades' in row.workspace || 'report' in row.workspace) {
                const { trades = [], report = null, ...metaWorkspace } = row.workspace
                historyStore.put({ id: row.id, trades, report })
                accountStore.put({ ...row, workspace: metaWorkspace })
              }
            }
          }
        }
      }
      request.onsuccess = () => {
        const database = request.result
        database.onversionchange = () => {
          database.close()
          connecting = undefined
        }
        resolve(database)
      }
      request.onerror = () => reject(request.error)
      request.onblocked = () => reject(new Error(translate('本地数据库被另一个页面占用。')))
    })
    return connecting
  }

  async function load() {
    const database = await open()
    const transaction = database.transaction(['accounts', 'accountHistory', 'groups', 'settings'])
    const settings = transaction.objectStore('settings')
    const [rows, groupRows, activeId, storedGlobalRules] = await Promise.all([
      requestResult(transaction.objectStore('accounts').getAll()),
      requestResult(transaction.objectStore('groups').getAll()),
      requestResult(settings.get('activeAccount')),
      requestResult(settings.get('globalRules')),
    ])
    const merged: LocalAccount[] = []
    // After upgrading an unindexed database, read one record at a time. The first
    // successful metadata write records its count without rewriting its history.
    const rawSnapshots = new Map<string, RawBridgeSnapshot>()
    for (const row of rows as StoredAccountMeta[]) {
      if (!isRecord(row) || typeof row.id !== 'string' || !isRecord(row.workspace)) continue
      versions.set(row.id, row.revision)
      const summary = row.summary
      if (summary && Number.isSafeInteger(summary.count) && summary.count >= 0 && typeof summary.hasData === 'boolean') {
        const account = readAccount({ ...row, workspace: { ...row.workspace, trades: [], report: null } })
        if (account) merged.push(summary.hasData ? { ...account, deferred: summary } : account)
        continue
      }
      const { account, raw } = await loadHistory(row)
      if (!account) continue
      await save([account], undefined, [], { metaOnly: true })
      if (account.workspace.report || account.workspace.trades.length) {
        merged.push({ ...account, deferred: historyIndex(account), workspace: { ...account.workspace, trades: [], report: null } })
      } else {
        merged.push(account)
        if (raw) rawSnapshots.set(account.id, raw)
      }
    }
    const globalRules: ClassificationRule[] = Array.isArray(storedGlobalRules)
      ? storedGlobalRules.filter(isRule).map(cloneRule)
      : []
    return {
      accounts: merged,
      groups: groupRows.map(readGroup).filter((row): row is AccountGroup => row !== null),
      activeId: typeof activeId === 'string' ? activeId : undefined,
      globalRules,
      rawSnapshots,
    }
  }

  function historyIndex(account: LocalAccount): HistoryIndex {
    if (account.deferred) return account.deferred
    const { report, trades } = account.workspace
    return {
      hasData: Boolean(report || trades.length), count: trades.length,
      kind: report?.kind, platform: report?.platform, currency: report?.currency, server: report?.server,
    }
  }

  async function loadHistory(meta: StoredAccountMeta) {
    const db = await open()
    const tx = db.transaction(['accounts', 'accountHistory'])
    const [current, history] = await Promise.all([
      requestResult(tx.objectStore('accounts').get(meta.id)),
      requestResult<AccountHistoryRecord | undefined>(tx.objectStore('accountHistory').get(meta.id)),
    ])
    if (!current || current.revision !== versions.get(meta.id)) throw new Error(translate('本地数据已变化，请刷新页面。'))
    const account = readAccount({ ...meta, workspace: {
      ...meta.workspace, trades: history?.trades ?? meta.workspace.trades ?? [], report: history?.report ?? meta.workspace.report ?? null,
    } })
    const raw = history?.rawSnapshot
    if (meta.summary?.hasData && (!history || !account || history.trades.length !== meta.summary.count)) {
      throw new Error(translate('无法读取本地历史，请刷新页面。'))
    }
    return { account, raw: account?.bridgeSource?.syncCursor && raw?.platform === account.bridgeSource.platform ? raw : undefined }
  }

  async function save(
    accounts: LocalAccount[],
    activeId?: string,
    removedIds: readonly string[] = [],
    options: StorageSaveOptions = {},
  ) {
    const { metaOnly = false, groups = [], removedGroupIds = [], globalRules, rawSnapshots } = options
    const metaRecords: StoredAccountMeta[] = accounts.map((account) => {
      const rawAccount = toRaw(account)
      const { trades: _trades, report: _report, ...metaWorkspace } = toRaw(rawAccount.workspace)
      return stripProxies({
        id: rawAccount.id,
        revision: crypto.randomUUID(),
        summary: historyIndex(rawAccount),
        ...(rawAccount.identity ? { identity: rawAccount.identity } : {}),
        ...(rawAccount.bridgeSource ? { bridgeSource: rawAccount.bridgeSource } : {}),
        workspace: metaWorkspace,
      }) as StoredAccountMeta
    })
    const historyRecords: AccountHistoryRecord[] = metaOnly ? [] : accounts.filter(account => !account.deferred).map((account) => {
      const rawAccount = toRaw(account)
      const rawWorkspace = toRaw(rawAccount.workspace)
      const rawSnap = rawSnapshots?.get(rawAccount.id)
      return {
        id: rawAccount.id,
        trades: stripProxies(rawWorkspace.trades),
        report: stripProxies(rawWorkspace.report),
        ...(rawSnap ? { rawSnapshot: stripProxies(rawSnap) } : {}),
      }
    })
    const groupRecords: AccountGroup[] = groups.map((group) => stripProxies(group))

    const database = await open()
    const transaction = database.transaction(['accounts', 'accountHistory', 'groups', 'settings'], 'readwrite')
    const complete = transactionComplete(transaction)
    const accountStore = transaction.objectStore('accounts')
    const historyStore = transaction.objectStore('accountHistory')
    const groupStore = transaction.objectStore('groups')
    const settingsStore = transaction.objectStore('settings')
    try {
      for (const id of new Set([...metaRecords.map(row => row.id), ...removedIds])) checkVersion(accountStore, id)
      for (const meta of metaRecords) accountStore.put(meta)
      for (const history of historyRecords) historyStore.put(history)
      for (const id of removedIds) {
        accountStore.delete(id)
        historyStore.delete(id)
      }
      for (const group of groupRecords) groupStore.put(group)
      for (const id of removedGroupIds) groupStore.delete(id)
      if (activeId !== undefined) settingsStore.put(activeId, 'activeAccount')
      if (globalRules !== undefined) settingsStore.put(stripProxies(globalRules), 'globalRules')
    } catch (e) {
      transaction.abort()
      await complete.catch(() => {})
      throw e
    }
    await complete
    for (const row of metaRecords) versions.set(row.id, row.revision)
    for (const id of removedIds) versions.delete(id)
  }

  return { load, save, loadHistory }
}
