import { isRecord } from '../workspaceValidation.ts'
import { readAccount, type LocalAccount } from './localAccounts.ts'

interface AccountBackup {
  accounts: LocalAccount[]
  activeId: string
}

export function readAccountBackup(value: unknown): AccountBackup | null {
  if (!isRecord(value)) return null
  const rawAccounts = value.version === 2 ? [value.account] : value.version === 3 ? value.accounts : undefined
  if (!Array.isArray(rawAccounts) || !rawAccounts.length) return null

  const accounts: LocalAccount[] = []
  const ids = new Set<string>()
  for (const raw of rawAccounts) {
    const account = readAccount(raw)
    if (!account || !isRecord(raw) || ids.has(account.id) ||
        (raw.bridgeSource !== undefined && !account.bridgeSource)) return null
    ids.add(account.id)
    accounts.push(account)
  }
  const activeId = value.version === 2 ? accounts[0].id : value.activeId
  if (typeof activeId !== 'string' || !ids.has(activeId)) return null
  return { accounts, activeId }
}
