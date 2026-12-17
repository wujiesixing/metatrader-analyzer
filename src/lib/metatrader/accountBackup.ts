import { cloneRule } from '../analytics/classificationRules.ts'
import type { AccountGroup, ClassificationRule } from '../../types/trading.ts'
import { isRecord, isRule } from '../workspaceValidation.ts'
import { copyBridgeRoute, readAccount, readGroup, type LocalAccount } from './localAccounts.ts'

function backupRoute(route: Parameters<typeof copyBridgeRoute>[0]) {
  const { bindingRevision: _revision, ...saved } = copyBridgeRoute(route)
  return saved
}

export interface AccountBackup {
  accounts: LocalAccount[]
  groups: AccountGroup[]
  globalRules: ClassificationRule[]
  activeId: string
}

/** 导出备份时按白名单剥离一切非账户字段，确保配对码等连接凭据绝不会被写入 JSON 备份。 */
export function sanitizeAccountForBackup(account: LocalAccount): LocalAccount {
  const { bridgeSource } = account
  return {
    id: account.id,
    ...(account.identity ? { identity: { ...account.identity } } : {}),
    ...(bridgeSource
      ? {
          bridgeSource: {
            ...backupRoute(bridgeSource),
            ...(bridgeSource.detached ? { detached: true } : {}),
            ...(bridgeSource.otherRoutes ? { otherRoutes: bridgeSource.otherRoutes.map(backupRoute) } : {}),
            ...(bridgeSource.captured !== undefined ? { captured: bridgeSource.captured } : {}),
          },
        }
      : {}),
    workspace: account.workspace,
  }
}

export function readAccountBackup(value: unknown): AccountBackup | null {
  if (!isRecord(value)) return null
  const rawAccounts = value.version === 2
    ? [value.account]
    : value.version === 3 || value.version === 4
      ? value.accounts
      : undefined
  if (!Array.isArray(rawAccounts) || !rawAccounts.length) return null

  const accounts: LocalAccount[] = []
  const ids = new Set<string>()
  for (const raw of rawAccounts) {
    const account = readAccount(raw)
    if (!account || !isRecord(raw) || ids.has(account.id) ||
        (raw.bridgeSource !== undefined && !account.bridgeSource)) return null
    ids.add(account.id)
    accounts.push(sanitizeAccountForBackup(account))
  }

  const groups: AccountGroup[] = []
  const groupIds = new Set<string>()
  if (value.version === 4 && value.groups !== undefined) {
    if (!Array.isArray(value.groups)) return null
    for (const raw of value.groups) {
      const group = readGroup(raw)
      if (!group || groupIds.has(group.id)) return null
      groupIds.add(group.id)
      groups.push(group)
    }
  }

  const globalRules: ClassificationRule[] = []
  if (value.version === 4 && value.globalRules !== undefined) {
    if (!Array.isArray(value.globalRules) || !value.globalRules.every(isRule)) return null
    for (const rule of value.globalRules) {
      globalRules.push(cloneRule(rule))
    }
  }

  const activeId = value.version === 2 ? accounts[0].id : value.activeId
  if (typeof activeId !== 'string' || (!ids.has(activeId) && !groupIds.has(activeId))) return null
  return { accounts, groups, globalRules, activeId }
}
