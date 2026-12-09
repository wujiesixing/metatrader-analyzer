import { getCurrentScope, onScopeDispose, reactive, ref } from 'vue'
import type { StorageAdapter } from '../types/trading.ts'
import { bridgeAddress, BridgeError, bridgeStatus, isPairingCode, listBridgeTerminals, readBridgeProfile, readBridgeSnapshot } from '../lib/metatrader/bridgeClient.ts'
import type { BridgeProfile, BridgeTerminal, BridgeTerminalHealth } from '../lib/metatrader/bridgeClient.ts'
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

interface BridgeRoster {
  sources: BridgeTerminal[]
  pending: BridgeTerminalHealth[]
  requestedAt: number
}

const storageKey = 'metatrader-analyzer-bridge-connections'

export function useBridgeConnections(storage?: StorageAdapter | null) {
  const profiles = ref(readProfiles() ?? [])
  const sessions = reactive(new Map<string, BridgeSession>())
  const terminalProblems = reactive(new Map<string, { bridgeId: string; terminals: BridgeTerminalHealth[] }>())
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
    if (profile) next.push(profile)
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

  function saveTerminalIssues({ address, bridgeId }: BridgeProfile, { sources, pending }: Pick<BridgeRoster, 'sources' | 'pending'>) {
    const previous = terminalProblems.get(address)
    const terminals = [...sources, ...pending].flatMap(({ id, label, platform, status, checkedAt }) => {
      if (status === 'ready') return []
      if (status === 'checking') {
        const lastIssue = previous?.bridgeId === bridgeId && previous.terminals.find((terminal) => terminal.id === id)
        return lastIssue ? [lastIssue] : []
      }
      return [{ id, label, platform, status, checkedAt }]
    })
    if (terminals.length) terminalProblems.set(address, { bridgeId, terminals })
    else terminalProblems.delete(address)
  }

  async function connect(input: string, pairingCode: string, rememberPairingCode = true) {
    const address = bridgeAddress(input)
    const previous = sessionFor(address)
    const entered = pairingCode.trim()
    const token = entered || previous?.token || ''
    try {
      const { bridgeId, sources, pending } = previous && !entered
        ? { bridgeId: previous.bridgeId, ...await roster({ address, bridgeId: previous.bridgeId }) }
        : await listBridgeTerminals(address, token)
      const profile = { address, bridgeId }
      sessions.set(address, { bridgeId, token })
      updateProfile(address, () => ({ ...profile, rememberPairingCode, pairingCode: rememberPairingCode ? token : undefined }))
      saveTerminalIssues(profile, { sources, pending })
      return { profile, sources, pending }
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

  async function roster(profile: BridgeProfile) {
    const { address, bridgeId } = profile
    const session = sessionFor(address)
    if (!session || session.bridgeId !== bridgeId) {
      throw new BridgeError(bridgeStatus('bridge_pairing_required'), 'bridge_pairing_required')
    }
    const pending = pendingRosters.get(address)
    if (pending?.session.bridgeId === bridgeId && pending.session.token === session.token) return pending.request
    const requestedAt = performance.now()
    const request = listBridgeTerminals(address, session.token).then((result) => {
      if (result.bridgeId !== bridgeId) {
        discardCode(address, session)
        throw new BridgeError(bridgeStatus('bridge_identity_changed'), 'bridge_identity_changed')
      }
      const currentSession = sessionFor(address)
      if (currentSession?.bridgeId === bridgeId && currentSession.token === session.token) saveTerminalIssues(profile, result)
      return { sources: result.sources, pending: result.pending, requestedAt }
    }).catch((error) => {
      if (error instanceof BridgeError && error.code === 'remote_key_invalid') discardCode(address, session)
      throw error
    }).finally(() => {
      if (pendingRosters.get(address)?.request === request) pendingRosters.delete(address)
    })
    pendingRosters.set(address, { session, request })
    return request
  }

  async function snapshot(profile: BridgeProfile, sourceId: string) {
    const session = sessionFor(profile.address)
    if (!session || session.bridgeId !== profile.bridgeId) {
      throw new BridgeError(translate('请重新连接桥接。'))
    }
    try {
      return await readBridgeSnapshot(profile, sourceId, session.token)
    } catch (error) {
      if (error instanceof BridgeError && error.code === 'remote_key_invalid') {
        discardCode(profile.address, session)
      }
      throw error
    }
  }

  return { profiles, connect, remove, hasPairingCode, setRememberPairingCode, isConnected, terminalIssues, roster, snapshot }
}
