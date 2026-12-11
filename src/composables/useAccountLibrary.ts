import { computed, markRaw, reactive, ref } from 'vue'
import type { AccountGroup, SavedWorkspace, StorageAdapter, StrategyRule } from '../types/trading.ts'
import type { RawBridgeSnapshot } from '../lib/reports/snapshotMerge.ts'
import {
  canJoinGroup,
  createLocalAccountStorage,
  defaultAccountId,
  isGroupId,
  readAccount,
  readGroup,
  type LocalAccount,
  type StorageSaveOptions,
} from '../lib/metatrader/localAccounts.ts'
import { isRecord, isRule } from '../lib/workspaceValidation.ts'
import { translate } from '../i18n.ts'

const storageKey = 'metatrader-analyzer-accounts'

export function emptyWorkspace(): SavedWorkspace {
  return {
    trades: [],
    initial: 50000,
    currency: 'USD',
    rules: [],
    account: '本地账户',
    sourceMode: 'positions',
    report: null,
  }
}

function emptyAccount(): LocalAccount {
  return { id: defaultAccountId, workspace: emptyWorkspace() }
}

export function hasAccountData({ workspace }: LocalAccount) {
  return workspace.report !== null || workspace.trades.length > 0
}

export function canSelectAccount(account: LocalAccount) {
  return Boolean(account.bridgeSource) || hasAccountData(account)
}

export function browserLocalStorage(): StorageAdapter | undefined {
  try {
    return globalThis.localStorage
  } catch {
    return undefined
  }
}

/** 用 markRaw 包裹大体积只读历史数组与报告对象，避免 Vue 为上万笔交易递归建 Proxy。 */
function optimizeAccount(account: LocalAccount): LocalAccount {
  const { trades, report } = account.workspace
  return {
    ...account,
    workspace: {
      ...account.workspace,
      trades: markRaw(trades),
      report: report ? markRaw(report) : null,
    },
  }
}

export function useAccountLibrary(
  storage: StorageAdapter | null | undefined,
  onStorageError: (message: string) => void,
) {
  let database = createLocalAccountStorage()
  const accounts = reactive(new Map([[defaultAccountId, emptyAccount()]]))
  const groups = reactive(new Map<string, AccountGroup>())
  const dismissedBridgeGroups = reactive(new Set<string>())
  const globalRules = ref<StrategyRule[]>([])
  const rawSnapshots = new Map<string, RawBridgeSnapshot>()
  const activeId = ref(defaultAccountId)
  const activeGroup = computed(() => isGroupId(activeId.value) ? groups.get(activeId.value) ?? null : null)
  const active = computed(() => accounts.get(activeId.value) ?? accounts.get(defaultAccountId)!)
  const ready = ref(!database)

  function groupMembersFrom(
    group: AccountGroup,
    savedAccounts: ReadonlyMap<string, LocalAccount>,
  ) {
    return group.accountIds
      .map((id) => savedAccounts.get(id))
      .filter((item): item is LocalAccount => Boolean(item && canJoinGroup(item)))
  }

  function isValidGroup(
    group: AccountGroup | undefined,
    savedAccounts: ReadonlyMap<string, LocalAccount>,
  ) {
    return Boolean(group && groupMembersFrom(group, savedAccounts).length > 0)
  }

  function availableId(
    saved: ReadonlyMap<string, LocalAccount>,
    savedGroups: ReadonlyMap<string, AccountGroup>,
    preferredId?: string,
  ) {
    if (preferredId && isGroupId(preferredId)) {
      const preferredGroup = savedGroups.get(preferredId)
      if (isValidGroup(preferredGroup, saved)) return preferredGroup!.id
    }
    const preferred = preferredId && saved.get(preferredId)
    if (preferred && canSelectAccount(preferred)) return preferred.id
    const selectable = [...saved.values()].filter(canSelectAccount)
    const linked = selectable.find((item) => Boolean(item.bridgeSource))
    if (linked) return linked.id
    if (selectable[0]) return selectable[0].id
    const firstGroup = [...savedGroups.values()].find((group) => isValidGroup(group, saved))
    return firstGroup?.id ?? defaultAccountId
  }

  function restoreState(
    entries: LocalAccount[],
    groupEntries: AccountGroup[] = [],
    selectedId?: string,
    dismissed?: readonly string[],
    restoredGlobalRules?: readonly StrategyRule[],
  ) {
    for (const account of entries) accounts.set(account.id, optimizeAccount(account))
    for (const group of groupEntries) groups.set(group.id, group)
    if (dismissed) {
      dismissedBridgeGroups.clear()
      for (const address of dismissed) dismissedBridgeGroups.add(address)
    }
    if (restoredGlobalRules !== undefined) {
      globalRules.value = restoredGlobalRules.map((rule) => ({ name: rule.name, prefixes: [...rule.prefixes] }))
    }
    if (selectedId !== undefined) activeId.value = availableId(accounts, groups, selectedId)
  }

  function loadFallback() {
    try {
      const snapshot: unknown = JSON.parse(storage?.getItem(storageKey) ?? 'null')
      if (!isRecord(snapshot) || !Array.isArray(snapshot.accounts)) return
      const entries = snapshot.accounts.map(readAccount).filter((account): account is LocalAccount => account !== null)
      const groupEntries = Array.isArray(snapshot.groups)
        ? snapshot.groups.map(readGroup).filter((group): group is AccountGroup => group !== null)
        : []
      const dismissed = Array.isArray(snapshot.dismissedBridgeGroups)
        ? snapshot.dismissedBridgeGroups.filter((item): item is string => typeof item === 'string')
        : undefined
      const loadedGlobalRules = Array.isArray(snapshot.globalRules)
        ? snapshot.globalRules.filter(isRule)
        : undefined
      restoreState(
        entries,
        groupEntries,
        typeof snapshot.activeId === 'string' ? snapshot.activeId : defaultAccountId,
        dismissed,
        loadedGlobalRules,
      )
    } catch {}
  }

  function saveFallback(
    saved: ReadonlyMap<string, LocalAccount> = accounts,
    savedGroups: ReadonlyMap<string, AccountGroup> = groups,
    selectedId = activeId.value,
    dismissed: ReadonlySet<string> = dismissedBridgeGroups,
    savedGlobalRules: readonly StrategyRule[] = globalRules.value,
  ) {
    const payload: Record<string, unknown> = {
      accounts: [...saved.values()],
      activeId: selectedId,
    }
    if (savedGroups.size) payload.groups = [...savedGroups.values()]
    if (dismissed.size) payload.dismissedBridgeGroups = [...dismissed]
    if (savedGlobalRules.length) payload.globalRules = savedGlobalRules
    storage?.setItem(storageKey, JSON.stringify(payload))
  }

  function reportStorageError() {
    onStorageError(translate('未能写入浏览器存储，请检查可用空间。'))
  }

  function canPersist() {
    return Boolean(database || storage)
  }

  async function init() {
    if (!database) {
      loadFallback()
      return
    }
    try {
      const stored = await database.load()
      restoreState(
        stored.accounts,
        stored.groups,
        stored.activeId ?? defaultAccountId,
        stored.dismissedBridgeGroups,
        stored.globalRules,
      )
      for (const [id, raw] of stored.rawSnapshots) rawSnapshots.set(id, raw)
    } catch {
      database = null
      loadFallback()
      onStorageError(translate('无法打开本地账号库。当前仍可手动导入，请在关闭网页前备份。'))
    } finally {
      ready.value = true
    }
  }

  async function put(
    next: LocalAccount[],
    selectedId?: string,
    options: StorageSaveOptions = {},
  ) {
    const saved = new Map(accounts)
    for (const account of next) saved.set(account.id, account)
    const savedGroups = new Map(groups)
    for (const group of options.groups ?? []) savedGroups.set(group.id, group)
    for (const id of options.removedGroupIds ?? []) savedGroups.delete(id)
    const nextDismissed = options.dismissedBridgeGroups !== undefined
      ? new Set(options.dismissedBridgeGroups)
      : new Set(dismissedBridgeGroups)

    const mergedRawSnapshots = new Map<string, RawBridgeSnapshot | null>()
    if (!options.metaOnly) {
      for (const account of next) {
        if (options.rawSnapshots?.has(account.id)) {
          mergedRawSnapshots.set(account.id, options.rawSnapshots.get(account.id)!)
        } else if (rawSnapshots.has(account.id)) {
          mergedRawSnapshots.set(account.id, rawSnapshots.get(account.id)!)
        }
      }
    }
    const saveOptions: StorageSaveOptions = mergedRawSnapshots.size
      ? { ...options, rawSnapshots: mergedRawSnapshots }
      : options

    const nextGlobalRules = options.globalRules !== undefined ? options.globalRules : globalRules.value
    const selection = selectedId === undefined ? undefined : availableId(saved, savedGroups, selectedId)
    if (database) await database.save(next, selection, [], saveOptions)
    else saveFallback(saved, savedGroups, selection ?? activeId.value, nextDismissed, nextGlobalRules)

    for (const account of next) accounts.set(account.id, optimizeAccount(account))
    if (options.rawSnapshots) {
      for (const [id, raw] of options.rawSnapshots) {
        if (raw === null) rawSnapshots.delete(id)
        else rawSnapshots.set(id, raw)
      }
    }
    for (const group of options.groups ?? []) groups.set(group.id, group)
    for (const id of options.removedGroupIds ?? []) groups.delete(id)
    if (options.dismissedBridgeGroups !== undefined) {
      dismissedBridgeGroups.clear()
      for (const address of nextDismissed) dismissedBridgeGroups.add(address)
    }
    if (options.globalRules !== undefined) {
      globalRules.value = options.globalRules.map((rule) => ({ name: rule.name, prefixes: [...rule.prefixes] }))
    }
    if (selection !== undefined) activeId.value = selection
  }

  async function saveGlobalRules(nextRules: StrategyRule[]) {
    const cleaned = nextRules.map((rule) => ({ name: rule.name, prefixes: [...rule.prefixes] }))
    await put([], undefined, { globalRules: cleaned })
  }

  async function saveGroup(group: AccountGroup, selectAfter = false, clearDismissedBridge = false) {
    const nextDismissed = new Set(dismissedBridgeGroups)
    if (clearDismissedBridge && group.bridgeAddress) nextDismissed.delete(group.bridgeAddress)
    const dismissedChanged = nextDismissed.size !== dismissedBridgeGroups.size
    await put([], selectAfter ? group.id : undefined, {
      groups: [group],
      ...(dismissedChanged ? { dismissedBridgeGroups: [...nextDismissed] } : {}),
    })
  }

  async function deleteGroup(id: string, dismissBridge = true) {
    const target = groups.get(id)
    if (!target) return
    const nextDismissed = new Set(dismissedBridgeGroups)
    if (dismissBridge && target.bridgeAddress) nextDismissed.add(target.bridgeAddress)
    const nextGroups = new Map(groups)
    nextGroups.delete(id)
    const preferred = activeId.value === id ? target.accountIds[0] : activeId.value
    const selection = availableId(accounts, nextGroups, preferred)
    const dismissedChanged = nextDismissed.size !== dismissedBridgeGroups.size
    if (database) {
      await database.save([], selection, [], {
        removedGroupIds: [id],
        ...(dismissedChanged ? { dismissedBridgeGroups: [...nextDismissed] } : {}),
      })
    } else {
      saveFallback(accounts, nextGroups, selection, nextDismissed)
    }
    groups.delete(id)
    if (dismissedChanged) {
      dismissedBridgeGroups.clear()
      for (const address of nextDismissed) dismissedBridgeGroups.add(address)
    }
    activeId.value = selection
  }

  async function remove(ids: readonly string[], replacements: LocalAccount[] = []) {
    const removedSet = new Set(ids)
    const remaining = new Map(accounts)
    for (const id of ids) remaining.delete(id)
    for (const account of replacements) remaining.set(account.id, account)

    const updatedGroups: AccountGroup[] = []
    const removedGroupIds: string[] = []
    const remainingGroups = new Map(groups)
    for (const group of groups.values()) {
      const nextMembers = group.accountIds.filter((memberId) => !removedSet.has(memberId) && remaining.has(memberId))
      if (nextMembers.length === group.accountIds.length) continue
      if (nextMembers.length === 0) {
        removedGroupIds.push(group.id)
        remainingGroups.delete(group.id)
      } else {
        const updated = { ...group, accountIds: nextMembers, updatedAt: Date.now() }
        updatedGroups.push(updated)
        remainingGroups.set(group.id, updated)
      }
    }

    const selection = availableId(remaining, remainingGroups, activeId.value)
    if (database) {
      await database.save(replacements, selection, ids, {
        groups: updatedGroups,
        removedGroupIds,
      })
    } else {
      saveFallback(remaining, remainingGroups, selection)
    }

    if (ids.includes(defaultAccountId)) accounts.set(defaultAccountId, emptyAccount())
    for (const account of replacements) {
      accounts.set(account.id, optimizeAccount(account))
      if (account.workspace.report === null && !account.workspace.trades.length) {
        rawSnapshots.delete(account.id)
      }
    }
    for (const id of ids) {
      if (id !== defaultAccountId) accounts.delete(id)
      rawSnapshots.delete(id)
    }
    for (const group of updatedGroups) groups.set(group.id, group)
    for (const id of removedGroupIds) groups.delete(id)
    activeId.value = selection
  }

  function select(id: string) {
    if (id === activeId.value) return false
    if (isGroupId(id)) {
      if (!groups.has(id)) return false
    } else if (!accounts.has(id)) {
      return false
    }
    activeId.value = id
    if (database) void database.save([], id).catch(reportStorageError)
    else {
      try { saveFallback() } catch { reportStorageError() }
    }
    return true
  }

  function field<K extends keyof SavedWorkspace>(key: K) {
    const metaOnly = key !== 'trades' && key !== 'report'
    return computed<SavedWorkspace[K]>({
      get: () => active.value.workspace[key],
      set: (value) => {
        if (activeGroup.value || active.value.workspace[key] === value) return
        const storedValue = (key === 'trades' || key === 'report') && value && typeof value === 'object'
          ? markRaw(value as object) as SavedWorkspace[K]
          : value
        active.value.workspace[key] = storedValue
        if (database) void database.save([active.value], undefined, [], { metaOnly }).catch(reportStorageError)
        else {
          try { saveFallback() } catch { reportStorageError() }
        }
      },
    })
  }

  void init()
  return {
    accounts,
    groups,
    dismissedBridgeGroups,
    globalRules,
    rawSnapshots,
    activeId,
    activeGroup,
    active,
    ready,
    canPersist,
    put,
    saveGroup,
    saveGlobalRules,
    deleteGroup,
    remove,
    select,
    field,
  }
}
