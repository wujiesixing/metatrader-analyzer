import type { AccountIdentity } from './localAccounts.ts'
import { isRecord } from '../workspaceValidation.ts'
import { translate } from '../../i18n.ts'
import {
  isMetaTraderPlatform,
  type LiveAccountSnapshot,
  type LiveAccountWatermark,
  type MetaTraderPlatform,
} from '../../types/trading.ts'

export interface BridgeProfile {
  address: string
  bridgeId: string
}

export interface BridgeSource extends BridgeProfile {
  sourceId: string
  platform: MetaTraderPlatform
}

interface BridgeBinding extends BridgeSource {
  captured: number
}

export interface BridgeTerminalHealth {
  id: string
  label: string
  status: BridgeTerminalStatus
  checkedAt: number | null
  platform: MetaTraderPlatform
  readerVersion?: string
  readerOutdated?: boolean
}

export type BridgeTerminal = BridgeTerminalHealth & AccountIdentity & {
  account?: LiveAccountSnapshot
  terminals?: BridgeTerminalHealth[]
}

export const defaultBridgeHost = '127.0.0.1'
export const defaultBridgePort = '8765'
const sourceId = /^[a-z0-9][a-z0-9_-]{0,31}$/
const bridgeId = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const accessKey = /^[A-Za-z0-9_-]{43}$/
const semver = /^[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}$/
const route = '/v1/sources'
const maxResponseBytes = 34 * 1024 * 1024

const terminalStatuses = [
  'ready', 'checking', 'offline', 'disconnected', 'not_signed_in', 'terminal_unavailable',
  'mt4_indicator_required', 'mt5_ipc_unavailable', 'account_mismatch', 'terminal_mismatch', 'history_unavailable',
] as const

export type BridgeTerminalStatus = typeof terminalStatuses[number]

const errors: Record<string, string> = {
  bridge_unavailable: '无法连接桥接。请确认桥接正在运行，并检查网络连接。',
  bridge_timeout: '连接桥接超时，请检查网络连接或稍后重试。',
  bridge_identity_changed: '桥接或终端身份已变化。请重新连接。',
  bridge_pairing_required: '请重新连接桥接。',
  bridge_response_invalid: '桥接返回的终端列表格式不正确。',
  remote_key_invalid: '配对码不正确。请复制 MetaTrader Analyzer Bridge 显示的配对码。',
  remote_rate_limited: '配对码尝试次数过多，请稍后再试。',
  remote_origin_forbidden: 'MetaTrader Analyzer Bridge 未允许当前网页地址。',
  remote_source_not_found: '这个终端已从 MetaTrader Analyzer Bridge 移除。',
  offline: '终端未运行。请在桥接所在电脑上启动终端。',
  disconnected: '终端已与交易服务器断开。请检查终端的网络连接。',
  not_signed_in: '终端尚未登录。请在终端登录要读取的账户。',
  terminal_unavailable: '桥接暂时无法读取终端。请检查终端是否正常运行。',
  mt4_reader_outdated: '请更新 MT4 读取器，移除图表上的旧指标并手动挂载新版。',
  mt4_indicator_required: '请确认 MT4 已登录，并在图表上加载只读读取器，再获取账户。',
  mt5_ipc_unavailable: '无法初始化 MT5 的 Python 接口。请在该 MT5 终端打开「工具 → 选项 → 社区」，检查「与 Python 集成」是否已启用，再重试。',
  account_mismatch: '终端账户已变化，确认新账号后将在下次账户刷新时同步。',
  terminal_mismatch: '终端的安装或数据目录与登记信息不同。请在 MetaTrader Analyzer Bridge 重新绑定。',
  history_unavailable: '终端未能完整返回历史或持仓。请重新读取。',
}

export function bridgeStatus(status: string) {
  return translate(status === 'ready' ? '终端运行中' : status === 'checking' ? '正在检查终端状态…' :
    errors[status] ?? '交易数据暂时不可用。')
}

function historyFailure(data: Record<string, unknown>) {
  const stages: Record<string, string> = {
    orders: '历史订单',
    deals: '历史成交',
    positions: '当前持仓',
    orders_total: '历史订单总数',
    deals_total: '历史成交总数',
  }
  const { stage, expected, received, sdkCode } = data
  if (stage === 'conversion') return translate('MT5 历史数据转换失败，已保留原数据。')
  if (typeof stage !== 'string' || !Object.hasOwn(stages, stage)) return bridgeStatus('history_unavailable')
  const item = translate(stages[stage])
  if ((stage === 'orders' || stage === 'deals') &&
      typeof expected === 'number' && Number.isSafeInteger(expected) && expected >= 0 &&
      typeof received === 'number' && Number.isSafeInteger(received) && received >= 0) {
    return translate('MT5 {item}数量不一致，终端共 {expected} 条，读到 {received} 条。已保留原数据，请稍后重试。', {
      item, expected, received,
    })
  }
  const detail = typeof sdkCode === 'number' && Number.isSafeInteger(sdkCode) && sdkCode < 0 ? ` (SDK ${sdkCode})` : ''
  return translate('MT5 {item}读取失败{detail}。已保留原数据，请稍后重试。', { item, detail })
}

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

export class BridgeError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message)
  }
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
  return { ...profile, sourceId: value.sourceId, platform: value.platform }
}

function readBridgeBinding(value: unknown): BridgeBinding | undefined {
  const source = readBridgeSource(value)
  if (!source || !isRecord(value) || typeof value.captured !== 'number' ||
      !Number.isSafeInteger(value.captured) || value.captured <= 0) return
  return { ...source, captured: value.captured }
}

function isTerminalHealth(value: unknown, maxLabelLength = 80): value is BridgeTerminalHealth {
  return isRecord(value) && isMetaTraderPlatform(value.platform) && typeof value.id === 'string' && sourceId.test(value.id) &&
    typeof value.label === 'string' && value.label.length <= maxLabelLength &&
    terminalStatuses.some((status) => status === value.status) &&
    (value.checkedAt === null || (typeof value.checkedAt === 'number' && Number.isSafeInteger(value.checkedAt)))
}

function isTerminal(value: unknown): value is BridgeTerminal {
  if (!isRecord(value) || !isTerminalHealth(value, 8200)) return false
  const { terminals } = value
  return typeof value.login === 'string' && /^[1-9][0-9]{0,18}$/.test(value.login) &&
    typeof value.server === 'string' && !!value.server.trim() && value.server.length <= 255 &&
    (terminals === undefined || (Array.isArray(terminals) && terminals.length >= 2 && terminals.length <= 100 &&
      terminals.every((row) => isTerminalHealth(row) && row.platform === value.platform)))
}

function compareTerminalLabels(left: BridgeTerminalHealth, right: BridgeTerminalHealth) {
  // Match the desktop's natural directory-name order. Equal labels keep the bridge's order.
  const leftParts = left.label.toLowerCase().split(/([0-9]+)/)
  const rightParts = right.label.toLowerCase().split(/([0-9]+)/)
  for (let index = 0; index < Math.min(leftParts.length, rightParts.length); index++) {
    const leftPart = leftParts[index]
    const rightPart = rightParts[index]
    if (leftPart === rightPart) continue
    if (index % 2 === 0) return leftPart < rightPart ? -1 : 1
    const leftNumber = BigInt(leftPart)
    const rightNumber = BigInt(rightPart)
    if (leftNumber !== rightNumber) return leftNumber < rightNumber ? -1 : 1
  }
  return leftParts.length - rightParts.length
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

function readLiveAccount(value: unknown, captured: number, watermark?: unknown): LiveAccountSnapshot | undefined {
  if (!isRecord(value) || typeof value.login !== 'string' || !/^[1-9][0-9]{0,18}$/.test(value.login) ||
      typeof value.server !== 'string' || !value.server.trim() || value.server.length > 255 ||
      typeof value.company !== 'string' || typeof value.currency !== 'string' || !value.currency.trim() ||
      !finiteNumber(value.balance) || !finiteNumber(value.equity) || !finiteNumber(value.profit)) return
  const parsedWatermark = readWatermark(watermark)
  return {
    login: value.login,
    server: value.server.trim(),
    company: value.company,
    currency: value.currency.trim().toUpperCase(),
    balance: value.balance,
    equity: value.equity,
    floating: value.profit,
    ...(finiteNumber(value.credit) ? { credit: value.credit } : {}),
    ...(finiteNumber(value.margin) ? { margin: value.margin } : {}),
    ...(finiteNumber(value.freeMargin) ? { freeMargin: value.freeMargin } : {}),
    captured,
    ...(parsedWatermark ? { watermark: parsedWatermark } : {}),
  }
}

async function bridgeRequest(
  address: string,
  fullPath: string,
  key: string,
  { timeoutMs, ifNoneMatch }: { timeoutMs?: number; ifNoneMatch?: string } = {},
) {
  if (!isPairingCode(key)) throw new BridgeError(translate('请输入桥接显示的配对码。'))
  const endpoint = bridgeAddress(address)
  const local = endpoint.startsWith('http:')
  const headers: Record<string, string> = { Authorization: 'Bearer ' + key }
  if (ifNoneMatch) headers['If-None-Match'] = ifNoneMatch
  const options: RequestInit & { targetAddressSpace?: 'loopback' } = {
    headers,
    credentials: 'omit',
    mode: 'cors',
    cache: 'no-store',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(timeoutMs ?? (local ? 60_000 : 30_000)),
    ...(local ? { targetAddressSpace: 'loopback' } as const : {}),
  }
  let response: Response
  try {
    response = await fetch(endpoint + fullPath, options)
  } catch (err) {
    if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      throw new BridgeError(translate('连接桥接超时，请检查网络连接或稍后重试。'), 'bridge_timeout')
    }
    throw new BridgeError(translate(local
      ? '连接本机桥接失败。请确认桥接已启动、配置了当前网页地址，并批准浏览器的本机网络访问。'
      : '连接 MetaTrader Analyzer Bridge 失败。请确认程序已启动，并检查端口、防火墙、证书和允许的网页地址。'), 'bridge_unavailable')
  }
  const headerVersion = parseBridgeVersion(response.headers.get('x-bridge-version'))
  if (response.status === 304) {
    return { status: 304 as const, headers: response.headers, data: null, bridgeVersion: headerVersion }
  }
  const data = await responseJson(response)
  const bridgeVersion = (isRecord(data) ? parseBridgeVersion(data.bridgeVersion) : undefined) ?? headerVersion
  if (!response.ok) {
    const code = isRecord(data) && typeof data.code === 'string' ? data.code : undefined
    if (code === 'history_unavailable' && isRecord(data)) throw new BridgeError(historyFailure(data), code)
    throw new BridgeError(translate(code && Object.hasOwn(errors, code) ? errors[code] : '连接桥接失败。'),
      code ?? (response.status >= 500 ? 'bridge_unavailable' : undefined))
  }
  return { status: response.status, headers: response.headers, data, bridgeVersion }
}

// 账户状态查询总预算严格低于最小自动更新间隔（30s）；历史快照总预算严格低于最小更新间隔（60s）。
export const rosterTotalBudgetMs = 28_000
export const snapshotTotalBudgetMs = 55_000
const rosterRetryMinRemainingMs = 6_000
const snapshotRetryMinRemainingMs = 15_000
const transientRetryDelayMs = 400
const transientMinElapsedMs = 200

async function bridgeRequestWithBudget(
  address: string,
  fullPath: string,
  key: string,
  {
    totalBudgetMs,
    firstAttemptTimeoutMs,
    minRetryRemainingMs,
    ifNoneMatch,
  }: {
    totalBudgetMs: number
    firstAttemptTimeoutMs: number
    minRetryRemainingMs: number
    ifNoneMatch?: string
  },
) {
  const local = address.startsWith('http:')
  const startedAt = Date.now()
  const deadline = startedAt + totalBudgetMs
  try {
    return await bridgeRequest(address, fullPath, key, {
      timeoutMs: Math.min(firstAttemptTimeoutMs, totalBudgetMs),
      ifNoneMatch,
    })
  } catch (err) {
    const isTimeout = err instanceof BridgeError && err.code === 'bridge_timeout'
    const isRemoteDrop = !local && err instanceof BridgeError && err.code === 'bridge_unavailable'
    const elapsed = Date.now() - startedAt
    const remaining = deadline - Date.now() - transientRetryDelayMs
    // 远端 TLS/网络抖动（如 4s/10s 握手超时）或单次超时后，若剩余预算充足则自动重试 1 次，总耗时不超过最小更新间隔。
    if ((!isTimeout && !isRemoteDrop) || (isRemoteDrop && elapsed < transientMinElapsedMs) || remaining < minRetryRemainingMs) {
      throw err
    }
    await new Promise((resolve) => setTimeout(resolve, transientRetryDelayMs))
    return await bridgeRequest(address, fullPath, key, {
      timeoutMs: Math.max(minRetryRemainingMs, deadline - Date.now()),
      ifNoneMatch,
    })
  }
}

export async function listBridgeTerminals(address: string, token: string) {
  const local = address.startsWith('http:')
  const result = await bridgeRequestWithBudget(address, route, token, {
    totalBudgetMs: rosterTotalBudgetMs,
    firstAttemptTimeoutMs: local ? 16_000 : 18_000,
    minRetryRemainingMs: rosterRetryMinRemainingMs,
  })
  const { data: value, bridgeVersion } = result
  if (!isRecord(value) || value.protocol !== 'metatrader-analyzer-bridge' ||
      value.version !== 1 || typeof value.bridgeId !== 'string' || !bridgeId.test(value.bridgeId) ||
      !Array.isArray(value.sources) || value.sources.length > 100 ||
      !value.sources.every(isTerminal)) {
    throw new BridgeError(bridgeStatus('bridge_response_invalid'), 'bridge_response_invalid')
  }
  const pending = value.pending === undefined ? [] : value.pending
  const terminalCount = value.sources.reduce((count, item) => count + (item.terminals?.length ?? 1), 0)
  const identities = new Set(value.sources.map((item) => JSON.stringify([item.platform, item.server.trim().toLowerCase(), item.login])))
  if (!Array.isArray(pending) || pending.length + terminalCount > 100 || identities.size !== value.sources.length ||
    !pending.every((item) => isTerminalHealth(item)) ||
    new Set([...value.sources, ...pending].map(({ id }) => id)).size !== value.sources.length + pending.length) {
    throw new BridgeError(bridgeStatus('bridge_response_invalid'), 'bridge_response_invalid')
  }
  const normalizedSources: BridgeTerminal[] = value.sources.map((raw) => {
    const item = raw as unknown as Record<string, unknown>
    const checkedAt = typeof item.checkedAt === 'number' && item.checkedAt > 0
      ? item.checkedAt : Math.floor(Date.now() / 1000)
    const live = raw.status === 'ready' ? readLiveAccount(item.account, checkedAt, item.watermark) : undefined
    if (live && (live.login !== raw.login || live.server.toLowerCase() !== raw.server.trim().toLowerCase())) {
      throw new BridgeError(bridgeStatus('bridge_response_invalid'), 'bridge_response_invalid')
    }
    return {
      id: raw.id,
      label: raw.label,
      platform: raw.platform,
      login: raw.login,
      server: raw.server,
      status: raw.status,
      checkedAt: raw.checkedAt,
      ...(raw.terminals ? { terminals: raw.terminals } : {}),
      ...(typeof item.readerVersion === 'string' ? { readerVersion: item.readerVersion } : {}),
      ...(item.readerOutdated === true ? { readerOutdated: true } : {}),
      ...(live ? { account: live } : {}),
    }
  })
  return {
    bridgeId: value.bridgeId,
    bridgeVersion,
    sources: normalizedSources.sort((a, b) => compareTerminalLabels(a.terminals?.[0] ?? a, b.terminals?.[0] ?? b)),
    pending: pending.sort(compareTerminalLabels),
  }
}

export async function readBridgeSnapshot(
  profile: BridgeProfile,
  terminalId: string,
  token: string,
  options: { ifNoneMatch?: string; since?: number } = {},
) {
  if (!sourceId.test(terminalId)) throw new BridgeError(translate('终端标识不正确。'))
  const { ifNoneMatch, since } = options
  const query = since !== undefined && Number.isSafeInteger(since) && since > 0 ? `?since=${since}` : ''
  const { status, headers, data: value, bridgeVersion } = await bridgeRequestWithBudget(
    profile.address,
    route + '/' + terminalId + '/snapshot' + query,
    token,
    {
      totalBudgetMs: snapshotTotalBudgetMs,
      firstAttemptTimeoutMs: snapshotTotalBudgetMs,
      minRetryRemainingMs: snapshotRetryMinRemainingMs,
      ifNoneMatch,
    },
  )
  const etag = headers.get('etag') || undefined
  if (status === 304) {
    const capturedHeader = Number(headers.get('x-bridge-captured'))
    const captured = Number.isSafeInteger(capturedHeader) && capturedHeader > 0 ? capturedHeader : undefined
    return { notModified: true as const, etag: etag ?? ifNoneMatch, captured, bridgeVersion }
  }
  const binding = isRecord(value) && readBridgeBinding({ ...value, address: profile.address })
  if (!binding || !isRecord(value) || binding.bridgeId !== profile.bridgeId || binding.sourceId !== terminalId ||
      !isRecord(value.snapshot) || value.snapshot.platform !== binding.platform) {
    throw new BridgeError(bridgeStatus('bridge_identity_changed'), 'bridge_identity_changed')
  }
  return { notModified: false as const, binding, snapshot: value.snapshot, etag, bridgeVersion }
}
