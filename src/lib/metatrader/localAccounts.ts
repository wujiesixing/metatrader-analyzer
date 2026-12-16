import { toRaw } from 'vue'
import {
  isMetaTraderPlatform,
  type AccountGroup,
  type AccountReport,
  type MetaTraderPlatform,
  type SavedWorkspace,
  type StrategyRule,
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

export interface LocalAccount {
  id: string
  identity?: AccountIdentity
  bridgeSource?: SavedBridgeSource
  workspace: SavedWorkspace
}

export interface BridgeRoute extends BridgeSource {
  terminalLabel?: string
  terminalOrder?: number
}

export interface SavedBridgeSource extends BridgeRoute {
  detached?: true
  otherRoutes?: BridgeRoute[]
  captured?: number
  lastFullSync?: number
  snapshotSince?: number
  snapshotEtag?: string
  historyCount?: number
}

export const defaultAccountId = 'local'
export const groupIdPrefix = 'group:'

export function isGroupId(id: string) {
  return id.startsWith(groupIdPrefix)
}

export function canJoinGroup(account: LocalAccount) {
  if (account.bridgeSource) return true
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

export function backtestLabel(report: AccountReport | null) {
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
  if (!identity) return [name, backtestLabel(workspace.report)].filter(Boolean).join(' · ')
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
export function copyBridgeRoute({ address, bridgeId, sourceId, platform, terminalLabel, terminalOrder }: BridgeRoute): BridgeRoute {
  return {
    address, bridgeId, sourceId, platform,
    ...(terminalLabel !== undefined ? { terminalLabel } : {}),
    ...(terminalOrder !== undefined ? { terminalOrder } : {}),
  }
}

function readBridgeRoute(value: unknown): BridgeRoute | undefined {
  const source = readBridgeSource(value)
  if (!source || !isRecord(value)) return
  const { terminalLabel, terminalOrder } = value
  return {
    ...source,
    ...(typeof terminalLabel === 'string' && terminalLabel.length <= 80 ? { terminalLabel } : {}),
    ...(typeof terminalOrder === 'number' && Number.isInteger(terminalOrder) && terminalOrder >= 0 && terminalOrder < 100
      ? { terminalOrder } : {}),
  }
}

function readSavedBridgeSource(value: unknown): SavedBridgeSource | undefined {
  const source = readBridgeRoute(value)
  if (!source || !isRecord(value)) return
  const { captured, snapshotEtag, historyCount, lastFullSync, snapshotSince } = value
  if (captured !== undefined && (typeof captured !== 'number' || !Number.isSafeInteger(captured) || captured <= 0)) return
  const otherRoutes = Array.isArray(value.otherRoutes) ? value.otherRoutes.map(readBridgeRoute)
    .filter((route): route is BridgeRoute => route?.platform === source.platform && route.address !== source.address) : []
  return {
    ...source,
    ...(value.detached === true ? { detached: true } : otherRoutes.length ? { otherRoutes } : {}),
    ...(captured !== undefined ? { captured } : {}),
    ...(typeof lastFullSync === 'number' && Number.isSafeInteger(lastFullSync) && lastFullSync > 0 ? { lastFullSync } : {}),
    ...(typeof snapshotSince === 'number' && Number.isSafeInteger(snapshotSince) && snapshotSince > 0 ? { snapshotSince } : {}),
    ...(typeof snapshotEtag === 'string' && snapshotEtag.length > 0 && snapshotEtag.length <= 128 ? { snapshotEtag } : {}),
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
      rules = value.rules.map((rule) => ({ name: rule.name, prefixes: [...rule.prefixes] }))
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
    ...(typeof value.autoSyncMembers === 'boolean' ? { autoSyncMembers: value.autoSyncMembers } : {}),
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
    transaction.onabort = () => reject(transaction.error)
  })
}

interface AccountHistoryRecord {
  id: string
  trades: SavedWorkspace['trades']
  report: SavedWorkspace['report']
  rawSnapshot?: RawBridgeSnapshot
}

interface StoredAccountMeta {
  id: string
  identity?: AccountIdentity
  bridgeSource?: SavedBridgeSource
  workspace: Omit<SavedWorkspace, 'trades' | 'report'> & Partial<Pick<SavedWorkspace, 'trades' | 'report'>>
}

export interface StorageSaveOptions {
  metaOnly?: boolean
  groups?: AccountGroup[]
  removedGroupIds?: readonly string[]
  dismissedBridgeGroups?: readonly string[]
  globalRules?: StrategyRule[]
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
    const [rows, histories, groupRows, activeId, dismissed, storedGlobalRules] = await Promise.all([
      requestResult(transaction.objectStore('accounts').getAll()),
      requestResult(transaction.objectStore('accountHistory').getAll()),
      requestResult(transaction.objectStore('groups').getAll()),
      requestResult(settings.get('activeAccount')),
      requestResult(settings.get('dismissedBridgeGroups')),
      requestResult(settings.get('globalRules')),
    ])
    const historyById = new Map<string, AccountHistoryRecord>()
    const rawSnapshots = new Map<string, RawBridgeSnapshot>()
    for (const item of histories) {
      if (isRecord(item) && typeof item.id === 'string') {
        const record = item as unknown as AccountHistoryRecord
        historyById.set(item.id, record)
        if (record.rawSnapshot && isRecord(record.rawSnapshot) &&
            (record.rawSnapshot.platform === 'mt4' || record.rawSnapshot.platform === 'mt5')) {
          rawSnapshots.set(item.id, record.rawSnapshot)
        }
      }
    }
    const merged = rows.map((row: unknown) => {
      if (!isRecord(row) || typeof row.id !== 'string' || !isRecord(row.workspace)) return row
      if (Array.isArray(row.workspace.trades) && 'report' in row.workspace) return row
      const history = historyById.get(row.id)
      return {
        ...row,
        workspace: {
          ...row.workspace,
          trades: history?.trades ?? [],
          report: history?.report ?? null,
        },
      }
    })
    const dismissedBridgeGroups = Array.isArray(dismissed)
      ? dismissed.filter((item): item is string => typeof item === 'string')
      : []
    const globalRules: StrategyRule[] = Array.isArray(storedGlobalRules)
      ? storedGlobalRules.filter(isRule).map((rule) => ({ name: rule.name, prefixes: [...rule.prefixes] }))
      : []
    return {
      accounts: merged.map(readAccount).filter((row): row is LocalAccount => row !== null),
      groups: groupRows.map(readGroup).filter((row): row is AccountGroup => row !== null),
      activeId: typeof activeId === 'string' ? activeId : undefined,
      dismissedBridgeGroups,
      globalRules,
      rawSnapshots,
    }
  }

  async function save(
    accounts: LocalAccount[],
    activeId?: string,
    removedIds: readonly string[] = [],
    options: StorageSaveOptions = {},
  ) {
    const { metaOnly = false, groups = [], removedGroupIds = [], dismissedBridgeGroups, globalRules, rawSnapshots } = options
    const metaRecords: StoredAccountMeta[] = accounts.map((account) => {
      const rawAccount = toRaw(account)
      const { trades: _trades, report: _report, ...metaWorkspace } = toRaw(rawAccount.workspace)
      return stripProxies({
        id: rawAccount.id,
        ...(rawAccount.identity ? { identity: rawAccount.identity } : {}),
        ...(rawAccount.bridgeSource ? { bridgeSource: rawAccount.bridgeSource } : {}),
        workspace: metaWorkspace,
      }) as StoredAccountMeta
    })
    const historyRecords: AccountHistoryRecord[] = metaOnly ? [] : accounts.map((account) => {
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
      for (const meta of metaRecords) accountStore.put(meta)
      for (const history of historyRecords) historyStore.put(history)
      for (const id of removedIds) {
        accountStore.delete(id)
        historyStore.delete(id)
      }
      for (const group of groupRecords) groupStore.put(group)
      for (const id of removedGroupIds) groupStore.delete(id)
      if (activeId !== undefined) settingsStore.put(activeId, 'activeAccount')
      if (dismissedBridgeGroups !== undefined) settingsStore.put([...dismissedBridgeGroups], 'dismissedBridgeGroups')
      if (globalRules !== undefined) settingsStore.put(stripProxies(globalRules), 'globalRules')
    } catch (e) {
      transaction.abort()
      await complete.catch(() => {})
      throw e
    }
    await complete
  }

  return { load, save }
}
