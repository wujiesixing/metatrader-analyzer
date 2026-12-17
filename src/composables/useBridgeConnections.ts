import { computed, getCurrentScope, onScopeDispose, reactive, ref } from 'vue'
import { version as latestBridgeVersion } from '../../package.json'
import type { StorageAdapter } from '../types/trading.ts'
import {
  bridgeAddress,
  BridgeError,
  bridgeStatus,
  isBridgeVersionOutdated,
  isPairingCode,
  listBridgeTerminals,
  readBridgeProfile,
  readBridgeSnapshot,
} from '../lib/metatrader/bridgeClient.ts'
import type {
  BridgeProfile,
  BridgeTerminal,
  BridgeTerminalHealth,
  BridgeTerminalStatus,
} from '../lib/metatrader/bridgeClient.ts'
import { accountDisplay } from '../lib/metatrader/localAccounts.ts'
import { isRecord } from '../lib/workspaceValidation.ts'
import { translate } from '../i18n.ts'

interface SavedProfile extends BridgeProfile {
  rememberPairingCode: boolean
  pairingCode?: string
}

interface BridgeSession {
  bridgeId: string
  token: string
}

export interface BridgeRoster {
  bridgeVersion?: string
  sources: BridgeTerminal[]
  pending: BridgeTerminalHealth[]
  requestedAt: number
  complete: boolean
  rosterRevision: string
  baseRosterRevision?: string
  removedAccountIds?: string[]
}

interface TerminalIssue extends Omit<BridgeTerminalHealth, 'status'> {
  status: BridgeTerminalStatus | 'mt4_reader_outdated'
  accountLabel: string
}

interface ConnectionIssue {
  bridgeId: string
  code: string
  message: string
  checkedAt: number
}

export interface FlatBridgeAlert {
  key: string
  kind: 'connection' | 'terminal'
  address: string
  host: string
  bridgeId: string
  terminalId?: string
  accountLabel?: string
  code: string
  message: string
}

export interface OutdatedBridgeNotice {
  address: string
  host: string
  currentVersion: string
  latestVersion: string
}

export function isConnectionFailure(error: unknown): error is BridgeError & { code: string } {
  return error instanceof BridgeError && [
    'bridge_unavailable', 'bridge_timeout', 'bridge_identity_changed', 'bridge_pairing_required',
    'remote_key_invalid', 'remote_rate_limited', 'remote_origin_forbidden',
  ].includes(error.code ?? '')
}

const storageKey = 'metatrader-analyzer-bridge-connections'

export function useBridgeConnections(storage?: StorageAdapter | null) {
  const profiles = ref(readProfiles() ?? [])
  const sessions = reactive(new Map<string, BridgeSession>())
  const terminalProblems = reactive(new Map<string, { bridgeId: string; terminals: TerminalIssue[] }>())
  const terminalHealthMap = reactive(new Map<string, { bridgeId: string; byId: Map<string, BridgeTerminalStatus> }>())
  const connectionIssues = reactive(new Map<string, ConnectionIssue>())
  const bridgeVersions = reactive(new Map<string, { bridgeId: string; version: string }>())
  const rosterBases = new Map<string, string>()
  function confirmRoster(profile: BridgeProfile, revision?: string) {
    if (revision) rosterBases.set(profile.address + '|' + profile.bridgeId, revision)
    else rosterBases.delete(profile.address + '|' + profile.bridgeId)
  }
  const pendingRosters = new Map<string, { session: BridgeSession; request: Promise<BridgeRoster> }>()

  function readProfiles(): SavedProfile[] | undefined {
    if (!storage) return
    try {
      const raw = storage.getItem(storageKey)
      if (raw === null) return
      const saved: unknown = JSON.parse(raw)
      if (!Array.isArray(saved)) return []
      return saved.flatMap((value: unknown) => {
        const profile = readBridgeProfile(value)
        if (!profile || !isRecord(value) || typeof value.rememberPairingCode !== 'boolean') return []
        const rememberPairingCode = value.rememberPairingCode
        const pairingCode = rememberPairingCode && isPairingCode(value.pairingCode) ? value.pairingCode : undefined
        return [{ ...profile, rememberPairingCode, pairingCode }]
      })
    } catch {}
  }

  if (storage && typeof window !== 'undefined' && getCurrentScope()) {
    const syncProfiles = (event: StorageEvent) => {
      if (event.key !== storageKey && event.key !== null) return
      const saved = readProfiles() ?? []
      profiles.value = saved
      for (const [address, session] of sessions) {
        if (!saved.some((profile) => profile.address === address && profile.bridgeId === session.bridgeId)) {
          sessions.delete(address)
        }
      }
      for (const [address, problems] of terminalProblems) {
        if (!saved.some((profile) => profile.address === address && profile.bridgeId === problems.bridgeId)) {
          terminalProblems.delete(address)
        }
      }
      for (const [address, health] of terminalHealthMap) {
        if (!saved.some((profile) => profile.address === address && profile.bridgeId === health.bridgeId)) {
          terminalHealthMap.delete(address)
        }
      }
      for (const [address, issue] of connectionIssues) {
        if (!saved.some((profile) => profile.address === address && profile.bridgeId === issue.bridgeId)) {
          connectionIssues.delete(address)
        }
      }
      for (const [address, info] of bridgeVersions) {
        if (!saved.some((profile) => profile.address === address && profile.bridgeId === info.bridgeId)) {
          bridgeVersions.delete(address)
        }
      }
    }
    window.addEventListener('storage', syncProfiles)
    onScopeDispose(() => window.removeEventListener('storage', syncProfiles))
  }

  function updateProfile(address: string, update: (current?: SavedProfile) => SavedProfile | undefined) {
    const current = readProfiles() ?? profiles.value
    const previous = current.find((profile) => profile.address === address)
    const profile = update(previous)
    if (profile === previous) return
    const next = current.filter((item) => item.address !== address)
    if (profile) next.splice(previous ? current.indexOf(previous) : next.length, 0, profile)
    profiles.value = next
    try { storage?.setItem(storageKey, JSON.stringify(next)) } catch {}
  }

  function sessionFor(address: string): BridgeSession | undefined {
    const profile = profiles.value.find((item) => item.address === address)
    if (!profile) return
    if (profile.pairingCode) return { bridgeId: profile.bridgeId, token: profile.pairingCode }
    const session = sessions.get(address)
    if (session?.bridgeId === profile.bridgeId) return session
  }

  function discardCode(address: string, session: BridgeSession) {
    const current = sessions.get(address)
    if (current?.bridgeId === session.bridgeId && current.token === session.token) sessions.delete(address)
    updateProfile(address, (profile) => profile?.bridgeId === session.bridgeId && profile.pairingCode === session.token
      ? { ...profile, pairingCode: undefined }
      : profile)
  }

  function recordBridgeVersion(profile: BridgeProfile, reported: string | undefined) {
    if (reported) {
      bridgeVersions.set(profile.address, { bridgeId: profile.bridgeId, version: reported })
      return
    }
    const existing = bridgeVersions.get(profile.address)
    if (!existing || existing.bridgeId !== profile.bridgeId) {
      bridgeVersions.set(profile.address, { bridgeId: profile.bridgeId, version: '' })
    }
  }

  function saveTerminalIssues({ address, bridgeId }: BridgeProfile, { sources, pending }: Pick<BridgeRoster, 'sources' | 'pending'>) {
    connectionIssues.delete(address)
    const previous = terminalProblems.get(address)
    const byId = new Map(sources.map((source) => [source.id, source.status]))
    const terminals: TerminalIssue[] = []
    function record(row: BridgeTerminalHealth, accountLabel: string) {
      const { id, checkedAt, platform, readerVersion, readerOutdated } = row
      // An old reader can publish a live balance but cannot serve v2 history.
      const status = row.status === 'ready' && platform === 'mt4' && readerOutdated
        ? 'mt4_reader_outdated' : row.status
      if (status === 'ready') return
      if (status === 'checking') {
        const last = previous?.bridgeId === bridgeId && previous.terminals.find((item) =>
          item.id === id && item.accountLabel === accountLabel)
        if (last) terminals.push(last)
        return
      }
      terminals.push({
        id, accountLabel, platform, status, checkedAt,
        ...(readerVersion !== undefined ? { readerVersion } : {}),
        ...(readerOutdated ? { readerOutdated } : {}),
      })
    }
    for (const source of sources) {
      for (const row of source.terminals ?? [source]) record(row, accountDisplay(source))
    }
    for (const row of pending) record(row, row.platform.toUpperCase())
    terminalHealthMap.set(address, { bridgeId, byId })
    if (terminals.length) terminalProblems.set(address, { bridgeId, terminals })
    else terminalProblems.delete(address)
  }

  function recordConnectionIssue({ address, bridgeId }: BridgeProfile, code: string, message?: string) {
    terminalProblems.delete(address)
    terminalHealthMap.delete(address)
    connectionIssues.set(address, {
      bridgeId,
      code,
      message: message || bridgeStatus(code),
      checkedAt: Math.floor(Date.now() / 1000),
    })
  }

  async function connect(input: string, pairingCode: string, rememberPairingCode = true) {
    const address = bridgeAddress(input)
    // A poll started before the user changed the selection cannot confirm the new roster.
    const poll = pendingRosters.get(address)
    if (poll) await poll.request.catch(() => undefined)
    const previous = sessionFor(address)
    const entered = pairingCode.trim()
    const token = entered || previous?.token || ''
    try {
      const result = previous && !entered
        ? { bridgeId: previous.bridgeId, ...await roster({ address, bridgeId: previous.bridgeId }) }
        : await listBridgeTerminals(address, token)
      const { bridgeId, bridgeVersion, sources, pending } = result
      const profile = { address, bridgeId }
      sessions.set(address, { bridgeId, token })
      updateProfile(address, () => ({ ...profile, rememberPairingCode, pairingCode: rememberPairingCode ? token : undefined }))
      recordBridgeVersion(profile, bridgeVersion)
      saveTerminalIssues(profile, { sources, pending })
      return { profile, ...result }
    } catch (error) {
      if (previous?.token === token && error instanceof BridgeError && error.code === 'remote_key_invalid') {
        discardCode(address, previous)
      }
      throw error
    }
  }

  function setRememberPairingCode(address: string, rememberPairingCode: boolean) {
    updateProfile(address, (profile) => {
      if (!profile) return
      const session = sessions.get(address)
      const code = profile.pairingCode ?? (session?.bridgeId === profile.bridgeId ? session.token : undefined)
      if (code) sessions.set(address, { bridgeId: profile.bridgeId, token: code })
      return { ...profile, rememberPairingCode, pairingCode: rememberPairingCode ? code : undefined }
    })
  }

  function remove(address: string) {
    sessions.delete(address)
    terminalProblems.delete(address)
    terminalHealthMap.delete(address)
    connectionIssues.delete(address)
    bridgeVersions.delete(address)
    updateProfile(address, () => undefined)
  }

  function hasPairingCode(address: string) {
    return !!sessionFor(address)
  }

  function isConnected(binding: BridgeProfile) {
    return sessionFor(binding.address)?.bridgeId === binding.bridgeId
  }

  function terminalIssues(profile: BridgeProfile | undefined) {
    if (!profile || !isConnected(profile)) return []
    const problems = terminalProblems.get(profile.address)
    return problems?.bridgeId === profile.bridgeId ? problems.terminals : []
  }

  function terminalStatus(binding: BridgeProfile & { sourceId: string }): BridgeTerminalStatus | 'connection_error' | 'unauthenticated' | undefined {
    if (!isConnected(binding)) return 'unauthenticated'
    const conn = connectionIssues.get(binding.address)
    if (conn && conn.bridgeId === binding.bridgeId) return 'connection_error'
    const health = terminalHealthMap.get(binding.address)
    if (health?.bridgeId === binding.bridgeId) return health.byId.get(binding.sourceId)
    return undefined
  }

  /** 所有已保存桥接的连接异常与终端异常，平铺列出，不折叠隐藏。 */
  const allAlerts = computed<FlatBridgeAlert[]>(() => {
    const alerts: FlatBridgeAlert[] = []
    const ordered = [...profiles.value].sort((a, b) => a.address.localeCompare(b.address))
    for (const profile of ordered) {
      const host = new URL(profile.address).host
      const issue = connectionIssues.get(profile.address)
      if (issue && issue.bridgeId === profile.bridgeId) {
        alerts.push({
          key: `conn:${profile.address}`,
          kind: 'connection',
          address: profile.address,
          host,
          bridgeId: profile.bridgeId,
          code: issue.code,
          message: issue.message,
        })
        continue
      }
      if (!isConnected(profile)) continue
      const problems = terminalProblems.get(profile.address)
      if (problems && problems.bridgeId === profile.bridgeId) {
        for (const terminal of problems.terminals) {
          alerts.push({
            key: `term:${profile.address}:${terminal.id}`,
            kind: 'terminal',
            address: profile.address,
            host,
            bridgeId: profile.bridgeId,
            terminalId: terminal.id,
            accountLabel: terminal.accountLabel,
            code: terminal.status,
            message: bridgeStatus(terminal.status),
          })
        }
      }
    }
    return alerts
  })

  /** 所有版本号低于当前网页最新版的已通信桥接。 */
  const outdatedBridges = computed<OutdatedBridgeNotice[]>(() => {
    const notices: OutdatedBridgeNotice[] = []
    const ordered = [...profiles.value].sort((a, b) => a.address.localeCompare(b.address))
    for (const profile of ordered) {
      const info = bridgeVersions.get(profile.address)
      if (!info || info.bridgeId !== profile.bridgeId) continue
      if (isBridgeVersionOutdated(info.version || undefined, latestBridgeVersion)) {
        notices.push({
          address: profile.address,
          host: new URL(profile.address).host,
          currentVersion: info.version,
          latestVersion: latestBridgeVersion,
        })
      }
    }
    return notices
  })

  async function roster(profile: BridgeProfile) {
    const { address, bridgeId } = profile
    const session = sessionFor(address)
    if (!session || session.bridgeId !== bridgeId) {
      throw new BridgeError(bridgeStatus('bridge_pairing_required'), 'bridge_pairing_required')
    }
    const pending = pendingRosters.get(address)
    if (pending?.session.bridgeId === bridgeId && pending.session.token === session.token) return pending.request
    const requestedAt = performance.now()
    const request = listBridgeTerminals(address, session.token, rosterBases.get(address + '|' + bridgeId)).then((result) => {
      if (result.bridgeId !== bridgeId) {
        discardCode(address, session)
        recordConnectionIssue(profile, 'bridge_identity_changed')
        throw new BridgeError(bridgeStatus('bridge_identity_changed'), 'bridge_identity_changed')
      }
      const currentSession = sessionFor(address)
      if (currentSession?.bridgeId === bridgeId && currentSession.token === session.token) {
        recordBridgeVersion(profile, result.bridgeVersion)
        saveTerminalIssues(profile, result)
      }
      else throw new BridgeError(bridgeStatus('bridge_cancelled'), 'bridge_cancelled')
      return { ...result, requestedAt }
    }).catch((error) => {
      if (sessionFor(address)?.token !== session.token || sessionFor(address)?.bridgeId !== bridgeId) throw error
      const code = error instanceof BridgeError && error.code ? error.code : 'bridge_unavailable'
      if (code === 'remote_key_invalid') discardCode(address, session)
      if (profiles.value.some((item) => item.address === address && item.bridgeId === bridgeId)) {
        recordConnectionIssue(profile, code, error instanceof Error ? error.message : undefined)
      }
      throw error
    }).finally(() => {
      if (pendingRosters.get(address)?.request === request) pendingRosters.delete(address)
    })
    pendingRosters.set(address, { session, request })
    return request
  }

  async function checkAllConnections(
    onResult: (profile: BridgeProfile, result: BridgeRoster | string) => void | Promise<void>,
    addresses?: ReadonlySet<string>,
  ) {
    await Promise.all(profiles.value.map(async ({ address, bridgeId }) => {
      if (addresses && !addresses.has(address)) return
      const profile = { address, bridgeId }
      const session = sessionFor(profile.address)
      if (!session || session.bridgeId !== profile.bridgeId) {
        recordConnectionIssue(profile, 'bridge_pairing_required')
        await onResult(profile, 'bridge_pairing_required')
        return
      }
      let result: BridgeRoster
      try {
        result = await roster(profile)
      } catch (error) {
        await onResult(profile, error instanceof BridgeError && error.code ? error.code : 'bridge_unavailable')
        return
      }
      const current = sessionFor(profile.address)
      if (current?.bridgeId === profile.bridgeId && current.token === session.token) await onResult(profile, result)
    }))
  }

  async function snapshot(
    profile: BridgeProfile,
    sourceId: string,
    options: Parameters<typeof readBridgeSnapshot>[3] = {},
  ) {
    const session = sessionFor(profile.address)
    if (!session || session.bridgeId !== profile.bridgeId) {
      throw new BridgeError(translate('请重新连接桥接。'))
    }
    try {
      const result = await readBridgeSnapshot(profile, sourceId, session.token, options)
      if (sessionFor(profile.address)?.token === session.token && sessionFor(profile.address)?.bridgeId === profile.bridgeId) {
        connectionIssues.delete(profile.address)
        recordBridgeVersion(profile, result.bridgeVersion)
      } else throw new BridgeError(bridgeStatus('bridge_cancelled'), 'bridge_cancelled')
      return result
    } catch (error) {
      if (sessionFor(profile.address)?.token === session.token && isConnectionFailure(error)) {
        recordConnectionIssue(profile, error.code, error.message)
        if (error.code === 'remote_key_invalid') discardCode(profile.address, session)
      }
      throw error
    }
  }

  return {
    profiles,
    connect,
    remove,
    hasPairingCode,
    setRememberPairingCode,
    isConnected,
    terminalIssues,
    terminalStatus,
    connectionIssues,
    bridgeVersions,
    allAlerts,
    outdatedBridges,
    roster,
    confirmRoster,
    checkAllConnections,
    snapshot,
  }
}
