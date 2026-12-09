import { computed, reactive, ref } from 'vue'
import type { SavedWorkspace, StorageAdapter } from '../types/trading.ts'
import {
  createLocalAccountStorage,
  defaultAccountId,
  readAccount,
  type LocalAccount,
} from '../lib/metatrader/localAccounts.ts'
import { isRecord } from '../lib/workspaceValidation.ts'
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

export function useAccountLibrary(
  storage: StorageAdapter | null | undefined,
  onStorageError: (message: string) => void,
) {
  let database = createLocalAccountStorage()
  const accounts = reactive(new Map([[defaultAccountId, emptyAccount()]]))
  const activeId = ref(defaultAccountId)
  const active = computed(() => accounts.get(activeId.value) ?? accounts.get(defaultAccountId)!)
  const ready = ref(!database)

  function availableId(saved: ReadonlyMap<string, LocalAccount>, preferredId?: string) {
    const preferred = preferredId && saved.get(preferredId)
    if (preferred && canSelectAccount(preferred)) return preferred.id
    return [...saved.values()].find(canSelectAccount)?.id ?? defaultAccountId
  }

  function restoreAccounts(entries: LocalAccount[], selectedId?: string) {
    for (const account of entries) accounts.set(account.id, account)
    if (selectedId !== undefined) activeId.value = availableId(accounts, selectedId)
  }

  function loadFallback() {
    try {
      const snapshot: unknown = JSON.parse(storage?.getItem(storageKey) ?? 'null')
      if (!isRecord(snapshot) || !Array.isArray(snapshot.accounts)) return
      const entries = snapshot.accounts.map(readAccount).filter((account): account is LocalAccount => account !== null)
      restoreAccounts(entries, typeof snapshot.activeId === 'string' ? snapshot.activeId : defaultAccountId)
    } catch {}
  }

  function saveFallback(saved: ReadonlyMap<string, LocalAccount> = accounts, selectedId = activeId.value) {
    storage?.setItem(storageKey, JSON.stringify({ accounts: [...saved.values()], activeId: selectedId }))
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
      restoreAccounts(stored.accounts, stored.activeId ?? defaultAccountId)
    } catch {
      database = null
      loadFallback()
      onStorageError(translate('无法打开本地账号库。当前仍可手动导入，请在关闭网页前备份。'))
    } finally {
      ready.value = true
    }
  }

  async function put(next: LocalAccount[], selectedId?: string) {
    const saved = new Map(accounts)
    for (const account of next) saved.set(account.id, account)
    const selection = selectedId === undefined ? undefined : availableId(saved, selectedId)
    if (database) await database.save(next, selection)
    else saveFallback(saved, selection)
    restoreAccounts(next, selection)
  }

  async function remove(ids: readonly string[], replacements: LocalAccount[] = []) {
    const remaining = new Map(accounts)
    for (const id of ids) remaining.delete(id)
    for (const account of replacements) remaining.set(account.id, account)
    const selection = availableId(remaining, activeId.value)
    if (database) await database.save(replacements, selection, ids)
    else saveFallback(remaining, selection)

    if (ids.includes(defaultAccountId)) accounts.set(defaultAccountId, emptyAccount())
    restoreAccounts(replacements)
    activeId.value = selection
    for (const id of ids) {
      if (id !== defaultAccountId) accounts.delete(id)
    }
  }

  function select(id: string) {
    if (id === activeId.value || !accounts.has(id)) return false
    activeId.value = id
    if (database) void database.save([], id).catch(reportStorageError)
    else {
      try { saveFallback() } catch { reportStorageError() }
    }
    return true
  }

  function field<K extends keyof SavedWorkspace>(key: K) {
    return computed<SavedWorkspace[K]>({
      get: () => active.value.workspace[key],
      set: (value) => {
        if (active.value.workspace[key] === value) return
        active.value.workspace[key] = value
        if (database) void database.save([active.value]).catch(reportStorageError)
        else {
          try { saveFallback() } catch { reportStorageError() }
        }
      },
    })
  }

  void init()
  return { accounts, activeId, active, ready, canPersist, put, remove, select, field }
}
