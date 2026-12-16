import type { BridgeProfile, BridgeTerminal } from './bridgeClient.ts'
import type { AccountGroup } from '../../types/trading.ts'
import {
  copyBridgeRoute, terminalAccountId,
  type BridgeRoute, type LocalAccount, type SavedBridgeSource,
} from './localAccounts.ts'

// An account owns its history. A route only identifies where to fetch it.
function routes(source: SavedBridgeSource | undefined): BridgeRoute[] {
  if (!source || source.detached) return []
  return [source, ...(source.otherRoutes ?? [])].map(copyBridgeRoute)
}

/** Rebuild read-only membership from account routes when opening storage or restoring a backup. */
export function withConnectionMembers(group: AccountGroup, accounts: Iterable<LocalAccount>): AccountGroup {
  if (!group.bridgeAddress) return group
  const members: { id: string; order: number }[] = []
  for (const account of accounts) {
    const route = routes(account.bridgeSource).find((item) => item.address === group.bridgeAddress)
    if (route) members.push({ id: account.id, order: route.terminalOrder ?? Number.MAX_SAFE_INTEGER })
  }
  members.sort((a, b) => a.order - b.order)
  return { ...group, accountIds: members.map(({ id }) => id) }
}

export function bindRoute(previous: SavedBridgeSource | undefined, route: BridgeRoute): SavedBridgeSource {
  const others = routes(previous).filter((item) => item.address !== route.address)
  const same = previous && !previous.detached && previous.address === route.address &&
    previous.bridgeId === route.bridgeId && previous.sourceId === route.sourceId
  // Never send a validator or request a delta from a different terminal.
  return {
    ...(same ? previous : { captured: previous?.captured }),
    ...route,
    ...(others.length ? { otherRoutes: others } : {}),
  }
}

export function reconcileRoster(
  profile: BridgeProfile,
  sources: readonly BridgeTerminal[],
  accounts: Iterable<LocalAccount>,
) {
  const terminals = new Map<string, { terminal: BridgeTerminal; order: number }>()
  const unidentified = new Set<string>()
  sources.forEach((terminal, order) => {
    if (!terminal.login || !terminal.server.trim()) {
      unidentified.add(terminal.id)
      return
    }
    const id = terminalAccountId(terminal)
    const first = terminals.get(id)
    if (!first || (first.terminal.status !== 'ready' && terminal.status === 'ready')) {
      terminals.set(id, { terminal, order: first?.order ?? order })
    }
  })

  const previousIds = new Set<string>()
  const unresolved: string[] = []
  const removed: LocalAccount[] = []
  for (const item of accounts) {
    const source = item.bridgeSource
    if (!source) continue
    const active = routes(source)
    const old = active.find((route) => route.address === profile.address)
    if (!old) continue
    previousIds.add(item.id)
    if (terminals.has(item.id)) continue
    // An offline local terminal may temporarily omit its login. It is still checked.
    if (old.bridgeId === profile.bridgeId && unidentified.has(old.sourceId)) {
      unresolved.push(item.id)
      continue
    }
    const [next, ...others] = active.filter((route) => route.address !== profile.address)
    const bridgeSource: SavedBridgeSource = next
      ? {
          ...(source.address === profile.address ? { captured: source.captured } : source),
          ...next, otherRoutes: others.length ? others : undefined,
        }
      : { ...old, terminalOrder: undefined, detached: true, captured: source.captured }
    removed.push({ ...item, bridgeSource })
  }
  const memberIds = [...terminals.keys(), ...unresolved]
  const added = memberIds.filter((id) => !previousIds.has(id)).length
  return { terminals, memberIds, previousIds, removed, added }
}
