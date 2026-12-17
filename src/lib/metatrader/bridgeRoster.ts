import type { BridgeProfile, BridgeTerminal } from './bridgeClient.ts'
import type { AccountGroup } from '../../types/trading.ts'
import {
  copyBridgeRoute, terminalAccountId,
  type BridgeRoute, type LocalAccount, type SavedBridgeSource,
} from './localAccounts.ts'

// An account owns its history. A route only identifies where to fetch it.
export function routes(source: SavedBridgeSource | undefined): BridgeRoute[] {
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

export function bindRoute(previous: SavedBridgeSource | undefined, route: BridgeRoute, prefer = true): SavedBridgeSource {
  if (previous && !previous.detached) {
    const primary = previous.address === route.address
    const current = primary ? previous : previous.otherRoutes?.find((item) => item.address === route.address)
    if ((primary || !prefer) && current?.bridgeId === route.bridgeId && current.sourceId === route.sourceId &&
        current.bindingRevision === route.bindingRevision && current.terminalOrder === route.terminalOrder) return previous
    // Polling a second bridge must not change the primary route or its history validators.
    if (!primary && !prefer) {
      const others = (previous.otherRoutes ?? []).filter((item) => item.address !== route.address)
      return { ...previous, otherRoutes: [...others, route] }
    }
  }
  const others = routes(previous).filter((item) => item.address !== route.address)
  const same = previous && !previous.detached && previous.address === route.address &&
    previous.bridgeId === route.bridgeId && previous.sourceId === route.sourceId &&
    previous.bindingRevision === route.bindingRevision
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
  confirmedRemovals?: ReadonlySet<string>,
) {
  const terminals = new Map<string, { terminal: BridgeTerminal; order: number }>()
  // The bridge resolves terminal selection, including offline members and duplicate logins.
  sources.forEach((terminal, order) => {
    const id = terminalAccountId(terminal)
    terminals.set(id, { terminal, order })
  })

  const retained = new Map<string, number>()
  const previousIds = new Set<string>()
  const removed: LocalAccount[] = []
  for (const item of accounts) {
    const source = item.bridgeSource
    if (!source) continue
    const active = routes(source)
    const old = active.find((route) => route.address === profile.address)
    if (!old) continue
    previousIds.add(item.id)
    if (terminals.has(item.id)) continue
    if (confirmedRemovals && old.bridgeId === profile.bridgeId && !confirmedRemovals.has(old.sourceId)) {
      retained.set(item.id, old.terminalOrder ?? Number.MAX_SAFE_INTEGER)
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
  const memberIds = [...terminals.keys(), ...retained.keys()]
  if (retained.size) {
    const orderOf = (id: string) => retained.get(id) ?? terminals.get(id)!.order
    memberIds.sort((a, b) => orderOf(a) - orderOf(b))
  }
  const added = memberIds.filter((id) => !previousIds.has(id)).length
  return { terminals, memberIds, previousIds, removed, added }
}
