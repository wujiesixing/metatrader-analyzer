import { isMetaTraderPlatform, type AccountReport, type MetaTraderPlatform, type SavedWorkspace } from '../../types/trading.ts'
import { isRecord, parseSavedWorkspace } from '../workspaceValidation.ts'
import { translate } from '../../i18n.ts'
import { readBridgeSource, type BridgeSource } from './bridgeClient.ts'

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

export interface SavedBridgeSource extends BridgeSource {
  captured?: number
  terminalLabel?: string
  terminalOrder?: number
}

export const defaultAccountId = 'local'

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

function readSavedBridgeSource(value: unknown): SavedBridgeSource | undefined {
  const source = readBridgeSource(value)
  if (!source || !isRecord(value)) return
  const { captured, terminalLabel, terminalOrder } = value
  if (captured !== undefined && (typeof captured !== 'number' || !Number.isSafeInteger(captured) || captured <= 0)) return
  return {
    ...source,
    ...(captured !== undefined ? { captured } : {}),
    ...(typeof terminalLabel === 'string' && terminalLabel.length <= 80 ? { terminalLabel } : {}),
    ...(typeof terminalOrder === 'number' && Number.isInteger(terminalOrder) && terminalOrder >= 0 && terminalOrder < 100
      ? { terminalOrder } : {}),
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

export function createLocalAccountStorage(factory = globalThis.indexedDB) {
  if (!factory) return null
  let connecting: Promise<IDBDatabase> | undefined
  function open() {
    connecting ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open('metatrader-analyzer-local', 1)
      request.onupgradeneeded = () => {
        request.result.createObjectStore('accounts', { keyPath: 'id' })
        request.result.createObjectStore('settings')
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
    const transaction = database.transaction(['accounts', 'settings'])
    const settings = transaction.objectStore('settings')
    const [rows, activeId] = await Promise.all([
      requestResult(transaction.objectStore('accounts').getAll()),
      requestResult(settings.get('activeAccount')),
    ])
    return {
      accounts: rows.map(readAccount).filter((row): row is LocalAccount => row !== null),
      activeId: typeof activeId === 'string' ? activeId : undefined,
    }
  }

  async function save(accounts: LocalAccount[], activeId?: string, removedIds: readonly string[] = []) {
    // Vue proxies cannot be passed through IndexedDB's structured clone algorithm.
    const records = accounts.map((account) => JSON.parse(JSON.stringify(account)) as LocalAccount)
    const database = await open()
    const transaction = database.transaction(['accounts', 'settings'], 'readwrite')
    const complete = transactionComplete(transaction)
    const accountStore = transaction.objectStore('accounts')
    try {
      for (const account of records) accountStore.put(account)
      for (const id of removedIds) accountStore.delete(id)
      if (activeId !== undefined)
        transaction.objectStore('settings').put(activeId, 'activeAccount')
    } catch (e) {
      transaction.abort()
      await complete.catch(() => {})
      throw e
    }
    await complete
  }

  return { load, save }
}
