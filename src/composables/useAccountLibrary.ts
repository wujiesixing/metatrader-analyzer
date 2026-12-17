import { cloneRule, matchesPattern, matchesRule, ruleFields, ruleKind, sameRule, sameRuleName, type RuleAssignment } from '../lib/analytics/classificationRules.ts'
import { computed, markRaw, reactive, ref } from 'vue'
import type { AccountGroup, SavedWorkspace, StorageAdapter, ClassificationRule } from '../types/trading.ts'
import type { RawBridgeSnapshot } from '../lib/reports/snapshotMerge.ts'
import { withConnectionMembers } from '../lib/metatrader/bridgeRoster.ts'
import {
  accountLabel,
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
const ruleConflict = {
  prefixes: '前缀「{value}」已由「{name}」匹配。',
  suffixes: '后缀「{value}」已由「{name}」匹配。',
  exactMatches: '完整备注「{value}」已由「{name}」匹配。',
}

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

export function hasAccountData({ workspace, deferred }: LocalAccount) {
  return Boolean(deferred?.hasData) || workspace.report !== null || workspace.trades.length > 0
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
  const globalRules = ref<ClassificationRule[]>([])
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
    restoredGlobalRules?: readonly ClassificationRule[],
  ) {
    for (const account of entries) accounts.set(account.id, optimizeAccount(account))
    for (const group of groupEntries) groups.set(group.id, withConnectionMembers(group, entries))
    if (restoredGlobalRules !== undefined) {
      globalRules.value = restoredGlobalRules.map(cloneRule)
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
      const loadedGlobalRules = Array.isArray(snapshot.globalRules)
        ? snapshot.globalRules.filter(isRule)
        : undefined
      restoreState(
        entries,
        groupEntries,
        typeof snapshot.activeId === 'string' ? snapshot.activeId : defaultAccountId,
        loadedGlobalRules,
      )
    } catch {}
  }

  function saveFallback(
    saved: ReadonlyMap<string, LocalAccount> = accounts,
    savedGroups: ReadonlyMap<string, AccountGroup> = groups,
    selectedId = activeId.value,
    savedGlobalRules: readonly ClassificationRule[] = globalRules.value,
  ) {
    const payload: Record<string, unknown> = {
      accounts: [...saved.values()],
      activeId: selectedId,
    }
    if (savedGroups.size) payload.groups = [...savedGroups.values()]
    if (savedGlobalRules.length) payload.globalRules = savedGlobalRules
    storage?.setItem(storageKey, JSON.stringify(payload))
  }

  function reportStorageError() {
    onStorageError(translate('未能写入浏览器存储，请检查可用空间。'))
  }

  function canPersist() {
    return Boolean(database || storage)
  }

  const pendingReads = new Map<string, Promise<void>>()
  const loadingHistory = ref(0)
  async function ensureHistory(id: string) {
    const ids = groups.get(id)?.accountIds ?? [id]
    for (const key of ids) {
      let item = accounts.get(key)
      while (item?.deferred && database) {
        const current = item
        let read = pendingReads.get(key)
        if (!read) {
          loadingHistory.value++
          read = database.loadHistory({ ...current, summary: current.deferred }).then(({ account, raw }) => {
            if (accounts.get(key) !== current) return
            if (!account) throw new Error(translate('无法读取本地历史，请刷新页面。'))
            if (raw) rawSnapshots.set(key, raw)
            accounts.set(key, optimizeAccount(account))
          }).finally(() => {
            pendingReads.delete(key)
            loadingHistory.value--
          })
          pendingReads.set(key, read)
        }
        await read
        item = accounts.get(key)
      }
    }
  }
  async function backupEntry(item: LocalAccount) {
    if (!item.deferred) return item
    if (!database) throw new Error(translate('无法读取本地历史，请刷新页面。'))
    const { account } = await database.loadHistory({ ...item, summary: item.deferred })
    if (!account || accounts.get(item.id) !== item) throw new Error(translate('本地数据已变化，请刷新页面。'))
    return account
  }

  async function ensureAll() {
    for (const id of accounts.keys()) await ensureHistory(id)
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
        stored.globalRules,
      )
      for (const [id, raw] of stored.rawSnapshots) rawSnapshots.set(id, raw)
      try { await ensureHistory(activeId.value) } catch { onStorageError(translate('无法读取本地历史，请刷新页面。')) }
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
    else saveFallback(saved, savedGroups, selection ?? activeId.value, nextGlobalRules)

    for (const account of next) accounts.set(account.id, optimizeAccount(account))
    if (options.rawSnapshots) {
      for (const [id, raw] of options.rawSnapshots) {
        if (raw === null) rawSnapshots.delete(id)
        else rawSnapshots.set(id, raw)
      }
    }
    for (const group of options.groups ?? []) groups.set(group.id, group)
    for (const id of options.removedGroupIds ?? []) groups.delete(id)
    if (options.globalRules !== undefined) {
      globalRules.value = options.globalRules.map(cloneRule)
    }
    if (selection !== undefined) activeId.value = selection
    if (selection !== undefined || options.groups?.length) await ensureHistory(activeId.value)
  }

  function rulesFor(id: string) {
    if (id === 'global') return globalRules.value
    if (isGroupId(id)) {
      const group = groups.get(id)
      return group && (group.rules ?? [])
    }
    return accounts.get(id)?.workspace.rules
  }

  function ruleChangeProblem(ids: string[], next?: ClassificationRule, source?: RuleAssignment) {
    if (source) {
      for (const id of source.ids) {
        const matches = rulesFor(id)?.filter((item) => sameRuleName(item, source.rule))
        if (matches?.length !== 1 || !sameRule(matches[0], source.rule)) {
          return translate('原规则已变更，请重新选择。')
        }
      }
    }
    if (!next) return source?.ids.length && !ids.length ? '' : translate('原规则已变更，请重新选择。')
    if (!ids.length || (ids.includes('global') && ids.length !== 1)) return translate('请选择有效的分组或账户。')

    for (const id of ids) {
      const destination = rulesFor(id)
      const retained = source?.ids.includes(id)
      if (!destination ||
          (!retained && id !== 'global' && !isGroupId(id) && !canSelectAccount(accounts.get(id)!))) {
        return translate('请选择有效的分组或账户。')
      }
      function conflict(message: string) {
        if (ids.length < 2) return message
        const target = groups.get(id)?.name ?? accountLabel(accounts.get(id)!)
        return translate('「{target}」：{message}', { target, message })
      }
      for (const existing of destination) {
        if (ruleKind(existing) !== ruleKind(next)) continue
        if (retained && existing.name === source?.rule.name) continue
        if (existing.name === next.name) return conflict(translate('目标已有同名规则，请先重命名。'))
        for (const field of ruleFields) {
          const occupied = next[field]?.find((pattern) => {
            if (retained && source?.rule[field]?.includes(pattern)) return false
            if (!source || retained) return existing[field]?.includes(pattern)
            return field === 'exactMatches'
              ? matchesRule(pattern, existing)
              : existing[field]?.some((value) => matchesPattern(pattern, field, value))
          })
          if (occupied) {
            const message = field === 'exactMatches' && ruleKind(next) === 'symbol'
              ? '品种「{value}」已由「{name}」匹配。' : ruleConflict[field]
            return conflict(translate(message, { value: occupied, name: existing.name }))
          }
        }
      }
    }
    return ''
  }

  // Validate every target before changing anything. A single metadata transaction
  // replaces the retained entries in place, removes deselected ones and adds new ones.
  async function saveRuleChange(
    targetIds: string[], rule?: ClassificationRule, source?: RuleAssignment,
  ) {
    const ids = [...new Set(targetIds)]
    const problem = ruleChangeProblem(ids, rule, source)
    if (problem) return problem

    const next = rule && cloneRule(rule)
    if (next) {
      if (ids.length > 1) next.assignmentId = source?.rule.assignmentId ?? crypto.randomUUID()
      else delete next.assignmentId
    }
    const updates: LocalAccount[] = []
    const changedGroups: AccountGroup[] = []
    const options: StorageSaveOptions = { metaOnly: true, groups: changedGroups }
    const targets = new Set(ids)
    for (const id of new Set([...(source?.ids ?? []), ...ids])) {
      const rules = [...rulesFor(id)!]
      const index = source?.ids.includes(id) ? rules.findIndex((item) => sameRuleName(item, source.rule)) : -1
      if (next && targets.has(id)) {
        if (index >= 0) rules[index] = cloneRule(next)
        else rules.push(cloneRule(next))
      } else if (index >= 0) rules.splice(index, 1)
      if (id === 'global') options.globalRules = rules
      else if (isGroupId(id)) {
        changedGroups.push({ ...groups.get(id)!, rules: rules.length ? rules : undefined, updatedAt: Date.now() })
      } else {
        const current = accounts.get(id)!
        updates.push({ ...current, workspace: { ...current.workspace, rules } })
      }
    }
    await put(updates, undefined, options)
    return ''
  }

  async function saveGlobalRules(nextRules: ClassificationRule[]) {
    const cleaned = nextRules.map(cloneRule)
    await put([], undefined, { globalRules: cleaned })
  }

  async function saveGroup(group: AccountGroup, selectAfter = false) {
    const current = groups.get(group.id)
    // Group analysis rules are independent of the connection's roster.
    const next = current?.bridgeAddress
      ? { ...current, rules: group.rules, updatedAt: group.updatedAt } : group
    await put([], selectAfter ? group.id : undefined, { groups: [next] })
  }

  async function deleteGroup(id: string) {
    const target = groups.get(id)
    if (!target || target.bridgeAddress) return
    const preferred = activeId.value === id ? target.accountIds[0] : activeId.value
    await put([], preferred, { removedGroupIds: [id] })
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
      if (!nextMembers.length && !group.bridgeAddress) {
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
    await ensureHistory(selection)
  }

  function select(id: string) {
    if (id === activeId.value) return false
    if (isGroupId(id)) {
      if (!isValidGroup(groups.get(id), accounts)) return false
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
    globalRules,
    rawSnapshots,
    ensureHistory,
    ensureAll,
    backupEntry,
    loadingHistory,
    activeId,
    activeGroup,
    active,
    ready,
    canPersist,
    put,
    saveGroup,
    saveGlobalRules,
    rulesFor,
    saveRuleChange,
    deleteGroup,
    remove,
    select,
    field,
  }
}
