import type { AccountIdentity } from './localAccounts.ts'
import { isRecord } from '../workspaceValidation.ts'
import { translate } from '../../i18n.ts'
import {
  isMetaTraderPlatform,
  type LiveAccountSnapshot,
  type LiveAccountWatermark,
  type MetaTraderPlatform,
} from '../../types/trading.ts'
import { BridgeError, bridgeFailure, bridgeResponseError } from './bridgeError.ts'
import { decodeSync, isToken, readIdentity, type SyncOptions, validateSyncHeader } from './syncDecoder.ts'
import { readSyncStream, sweepSyncStages } from './syncStream.ts'

export { BridgeError, bridgeStatus } from './bridgeError.ts'

export interface BridgeProfile {
  address: string
  bridgeId: string
}

export interface BridgeSource extends BridgeProfile {
  bindingRevision?: string
  sourceId: string
  platform: MetaTraderPlatform
}

export interface BridgeTerminalHealth {
  id: string
  status: BridgeTerminalStatus
  checkedAt: number | null
  platform: MetaTraderPlatform
  readerVersion?: string
  readerOutdated?: boolean
}

export type BridgeTerminal = BridgeTerminalHealth & AccountIdentity & {
  bindingRevision: string
  account?: LiveAccountSnapshot
  terminals?: BridgeTerminalHealth[]
}

export const defaultBridgeHost = '127.0.0.1'
export const defaultBridgePort = '8765'
const sourceId = /^[a-z0-9][a-z0-9_-]{0,31}$/
const bridgeId = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const accessKey = /^[A-Za-z0-9_-]{43}$/
const semver = /^[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}$/
const maxResponseBytes = 4 * 1024 * 1024

const terminalStatuses = [
  'ready', 'checking', 'offline', 'disconnected', 'not_signed_in', 'terminal_unavailable',
  'mt4_indicator_required', 'mt5_ipc_unavailable', 'account_mismatch', 'terminal_mismatch', 'history_unavailable',
] as const

export type BridgeTerminalStatus = typeof terminalStatuses[number]

export function parseBridgeVersion(value: unknown): string | undefined {
  return typeof value === 'string' && semver.test(value.trim()) ? value.trim() : undefined
}

export function isBridgeVersionOutdated(reported: string | undefined, latest: string): boolean {
  if (!semver.test(latest)) return false
  if (!reported || !semver.test(reported)) return true
  const currentParts = reported.split('.').map(Number)
  const latestParts = latest.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    if (currentParts[i] !== latestParts[i]) return currentParts[i] < latestParts[i]
  }
  return false
}

function invalidAddress() {
  return new BridgeError(translate('请输入有效的域名或 IP 和端口。'))
}

function isLoopback(host: string) {
  return host === 'localhost' || host === '[::1]' || /^127\.(?:\d{1,3}\.){2}\d{1,3}$/.test(host)
}

export function bridgeEndpoint(host: string, port: string) {
  const input = host.trim() || defaultBridgeHost
  const hostname = input.toLowerCase() === 'localhost' ? defaultBridgeHost : input
  const enteredPort = port.trim() || defaultBridgePort
  if (/[\s/\\?#@%]/.test(hostname) || !/^[0-9]{1,5}$/.test(enteredPort) ||
      Number(enteredPort) < 1 || Number(enteredPort) > 65535) throw invalidAddress()
  const authority = hostname.includes(':') && !hostname.startsWith('[') ? '[' + hostname + ']' : hostname
  let url: URL
  try {
    url = new URL('https://' + authority + ':' + enteredPort)
  } catch {
    throw invalidAddress()
  }
  const ipv4 = /^(?:\d{1,3}\.){3}\d{1,3}$/.test(url.hostname)
  if ((ipv4 && url.hostname !== hostname) ||
      (!url.hostname.startsWith('[') && !url.hostname.split('.').every(
        (label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label),
      )) || url.hostname.length > 253) throw invalidAddress()
  const scheme = isLoopback(url.hostname) ? 'http:' : 'https:'
  return new URL(scheme + '//' + url.hostname + ':' + enteredPort).origin
}

export function bridgeAddress(input: string) {
  try {
    const url = new URL(input.trim())
    if ((url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password &&
        url.pathname === '/' && !url.search && !url.hash) {
      const port = url.port || (url.protocol === 'http:' ? '80' : '443')
      const address = bridgeEndpoint(url.hostname, port)
      if (new URL(address).protocol === url.protocol) return address
    }
  } catch {}
  throw invalidAddress()
}

export function isPairingCode(value: unknown): value is string {
  return typeof value === 'string' && accessKey.test(value)
}

export function readBridgeProfile(value: unknown): BridgeProfile | undefined {
  if (!isRecord(value) || typeof value.address !== 'string' || typeof value.bridgeId !== 'string' ||
      !bridgeId.test(value.bridgeId)) return
  try {
    return { address: bridgeAddress(value.address), bridgeId: value.bridgeId }
  } catch {}
}

export function readBridgeSource(value: unknown): BridgeSource | undefined {
  const profile = readBridgeProfile(value)
  if (!profile || !isRecord(value) || !isMetaTraderPlatform(value.platform) ||
      typeof value.sourceId !== 'string' || !sourceId.test(value.sourceId)) return
  return { ...profile, sourceId: value.sourceId, platform: value.platform,
    ...(isToken(value.bindingRevision) ? { bindingRevision: value.bindingRevision } : {}) }
}

async function responseJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) return null
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const chunks: string[] = []
  let length = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > maxResponseBytes) throw new Error('Response too large')
      chunks.push(decoder.decode(value, { stream: true }))
    }
    chunks.push(decoder.decode())
    return JSON.parse(chunks.join(''))
  } catch {
    void reader.cancel().catch(() => {})
    throw new BridgeError(translate('桥接的响应无效或过大。'))
  } finally {
    reader.releaseLock()
  }
}

function finiteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function readWatermark(value: unknown): LiveAccountWatermark | undefined {
  if (!isRecord(value)) return
  const result: LiveAccountWatermark = {}
  if (typeof value.historyCount === 'number' && Number.isSafeInteger(value.historyCount) && value.historyCount >= 0) {
    result.historyCount = value.historyCount
  }
  if (typeof value.openCount === 'number' && Number.isSafeInteger(value.openCount) && value.openCount >= 0) {
    result.openCount = value.openCount
  }
  return result.historyCount !== undefined || result.openCount !== undefined ? result : undefined
}

function invalidRoster(): never {
  throw bridgeFailure('bridge_response_invalid')
}

function health(row: unknown, ids: Set<string>): BridgeTerminalHealth {
  if (!isRecord(row)) invalidRoster()
  const { id, platform, checkedAtMs, readerVersion, readerOutdated } = row
  const status = terminalStatuses.find(name => row.status === name)
  if (!isMetaTraderPlatform(platform) || !status || typeof id !== 'string' || !sourceId.test(id) ||
      ids.has(id) || ids.size >= 100 || (checkedAtMs !== null &&
        (!finiteNumber(checkedAtMs) || !Number.isSafeInteger(checkedAtMs) || checkedAtMs < 0))) invalidRoster()
  ids.add(id)
  return {
    id, platform, status, checkedAt: checkedAtMs === null ? null : checkedAtMs / 1000,
    ...(typeof readerVersion === 'string' ? { readerVersion } : {}),
    ...(readerOutdated === true ? { readerOutdated } : {}),
  }
}

function readRoster(value: Record<string, unknown>) {
  const { accounts, pending, complete, rosterRevision, baseRosterRevision, removedAccountIds } = value
  if (typeof value.bridgeId !== 'string' || !bridgeId.test(value.bridgeId) ||
      !Array.isArray(accounts) || accounts.length > 100 || !Array.isArray(pending) ||
      typeof complete !== 'boolean' || !isToken(rosterRevision) ||
      (baseRosterRevision !== undefined && !isToken(baseRosterRevision))) invalidRoster()
  const terminalIds = new Set<string>()
  const accountIds = new Set<string>()
  const identities = new Set<string>()
  const sources: BridgeTerminal[] = accounts.map((row: unknown) => {
    if (!isRecord(row)) invalidRoster()
    const identity = readIdentity(row)
    const { accountId, bindingRevision, currency, live } = row
    if (!identity || typeof accountId !== 'string' || !sourceId.test(accountId) ||
        accountIds.has(accountId) || !isToken(bindingRevision) || !Array.isArray(row.health) ||
        !row.health.length || !(currency === null || typeof currency === 'string' && currency.trim())) invalidRoster()
    const { login, server, platform } = identity
    const key = JSON.stringify([platform, server.toLowerCase(), login])
    if (identities.has(key)) invalidRoster()
    identities.add(key)
    accountIds.add(accountId)
    const terminals = row.health.map(item => health(item, terminalIds))
    if (terminals.some(terminal => terminal.platform !== platform)) invalidRoster()
    const best = terminals.find(terminal => terminal.status === 'ready') ?? terminals[0]
    const source: BridgeTerminal = { ...best, id: accountId, login, server, bindingRevision, terminals }
    if (live !== null) {
      if (!isRecord(live) || !currency || best.status !== 'ready' || !finiteNumber(live.sampledAtMs) ||
          !Number.isSafeInteger(live.sampledAtMs) || live.sampledAtMs <= 0 || !finiteNumber(live.balance) ||
          !finiteNumber(live.equity) || !finiteNumber(live.floating)) invalidRoster()
      const watermark = readWatermark(live.watermark)
      source.account = {
        login, server, company: '', currency: currency.trim().toUpperCase(),
        balance: live.balance, equity: live.equity, floating: live.floating, captured: live.sampledAtMs / 1000,
        ...(finiteNumber(live.credit) ? { credit: live.credit } : {}),
        ...(watermark ? { watermark } : {}),
      }
    }
    return source
  })
  let removed: string[] | undefined
  if (removedAccountIds !== undefined) {
    if (!baseRosterRevision || !Array.isArray(removedAccountIds) || removedAccountIds.length > 100 ||
        removedAccountIds.some(id => typeof id !== 'string' || !sourceId.test(id) || accountIds.has(id)) ||
        new Set(removedAccountIds).size !== removedAccountIds.length) invalidRoster()
    removed = removedAccountIds
  }
  return {
    bridgeId: value.bridgeId, sources, pending: pending.map(item => health(item, terminalIds)),
    rosterRevision, complete, baseRosterRevision, removedAccountIds: removed,
  }
}

export const rosterTotalBudgetMs = 28_000
export const snapshotTotalBudgetMs = 300_000

interface RequestOptions {
  budget: number
  headers: Record<string, string>
  signal?: AbortSignal
  syncHeader?: (header: Record<string, unknown>) => void
}

async function bridgeRequest(address: string, path: string, key: string, request: RequestOptions) {
  if (!isPairingCode(key)) throw new BridgeError(translate('请输入桥接显示的配对码。'))
  const endpoint = bridgeAddress(address)
  const local = endpoint.startsWith('http:')
  const controller = new AbortController()
  const cancel = () => controller.abort()
  let idle: ReturnType<typeof setTimeout> | undefined
  const total = setTimeout(cancel, request.budget)
  function progress(timeout = 30_000) {
    controller.signal.throwIfAborted()
    clearTimeout(idle)
    idle = setTimeout(cancel, timeout)
  }
  const options: RequestInit & { targetAddressSpace?: 'loopback' } = {
    headers: { Authorization: 'Bearer ' + key, ...request.headers },
    credentials: 'omit', mode: 'cors', cache: 'no-store', redirect: 'error',
    referrerPolicy: 'no-referrer', signal: controller.signal,
    ...(local ? { targetAddressSpace: 'loopback' } as const : {}),
  }
  try {
    request.signal?.throwIfAborted()
    request.signal?.addEventListener('abort', cancel, { once: true })
    if (request.syncHeader) progress(40_000) // 10 seconds to queue, then 30 seconds for the first frame
    const response = await fetch(endpoint + path, options)
    const version = parseBridgeVersion(response.headers.get('x-bridge-version'))
    if (!response.ok) {
      if (response.status === 404 && version && !version.startsWith('2.')) throw bridgeFailure('bridge_protocol_mismatch')
      const delay = response.headers.get('retry-after')
      const retryAfter = delay && /^\d{1,6}$/.test(delay) ? Number(delay) : undefined
      throw bridgeResponseError(await responseJson(response), response.status, retryAfter)
    }
    const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
    const data = type === 'application/x-ndjson' && response.body && request.syncHeader
      ? await readSyncStream(response.body, request.syncHeader, progress, controller.signal)
      : await responseJson(response)
    controller.signal.throwIfAborted()
    if (!isRecord(data)) throw bridgeFailure('bridge_response_invalid')
    if (data.protocol !== 2) throw bridgeFailure('bridge_protocol_mismatch')
    return { data, bridgeVersion: parseBridgeVersion(data.bridgeVersion) ?? version }
  } catch (err) {
    if (request.signal?.aborted) throw bridgeFailure('bridge_cancelled')
    if (controller.signal.aborted || err instanceof Error && ['TimeoutError', 'AbortError'].includes(err.name)) {
      throw bridgeFailure('bridge_timeout')
    }
    if (err instanceof BridgeError) throw err
    throw new BridgeError(translate(local
      ? '连接本机桥接失败。请确认桥接已启动、配置了当前网页地址，并批准浏览器的本机网络访问。'
      : '连接 MetaTrader Analyzer Bridge 失败。请确认程序已启动，并检查端口、防火墙、证书和允许的网页地址。'), 'bridge_unavailable')
  } finally {
    clearTimeout(total)
    clearTimeout(idle)
    request.signal?.removeEventListener('abort', cancel)
  }
}

export async function listBridgeTerminals(address: string, token: string, rosterRevision?: string) {
  void sweepSyncStages()
  const local = address.startsWith('http:')
  const headers: Record<string, string> = {}
  if (isToken(rosterRevision)) headers['X-Roster-Revision'] = rosterRevision
  const send = (budget: number) => bridgeRequest(address, '/v2/sources', token, { budget, headers })
  const start = performance.now()
  const { data, bridgeVersion } = await send(local ? 16_000 : 18_000).catch(async error => {
    const elapsed = performance.now() - start
    const retryable = error instanceof BridgeError &&
      (error.code === 'bridge_timeout' || (!local && error.code === 'bridge_unavailable' && elapsed >= 200))
    if (!retryable || rosterTotalBudgetMs - elapsed < 6_400) throw error
    await new Promise(resolve => setTimeout(resolve, 400))
    const remaining = rosterTotalBudgetMs - (performance.now() - start)
    if (remaining <= 0) throw error
    return send(remaining)
  })
  return { ...readRoster(data), bridgeVersion }
}

export async function readBridgeSnapshot(profile: BridgeProfile, terminalId: string, token: string, options: SyncOptions = {}) {
  if (!sourceId.test(terminalId)) throw new BridgeError(translate('终端标识不正确。'))
  if (options.retry) options = { ...options, cursor: undefined, full: true }
  const headers: Record<string, string> = { 'X-Sync-Mode': options.full ? 'full' : 'auto' }
  if (options.retry) headers['X-Sync-Retry'] = '1'
  if (options.cursor !== undefined) {
    if (!isToken(options.cursor)) throw bridgeFailure('history_unavailable')
    headers['X-Sync-Cursor'] = options.cursor
  }
  const syncHeader = (header: Record<string, unknown>) => validateSyncHeader(header, profile.bridgeId, terminalId, options)
  const { data, bridgeVersion } = await bridgeRequest(profile.address, '/v2/accounts/' + terminalId + '/sync', token, {
    headers, syncHeader, budget: snapshotTotalBudgetMs, signal: options.signal,
  })
  const header = syncHeader(data)
  const result = decodeSync(header, data)
  return {
    binding: { address: profile.address, bridgeId: profile.bridgeId, sourceId: terminalId, platform: header.identity.platform,
      captured: result.captured, bindingRevision: header.bindingRevision },
    bridgeVersion, bindingRevision: header.bindingRevision, verifiedScope: header.verifiedScope,
    snapshot: result.snapshot, nextCursor: result.nextCursor,
  }
}
