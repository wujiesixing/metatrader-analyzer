import { isRecord } from '../workspaceValidation.ts'
import {
  extractRawSnapshot, historyNarrowed, mergeDeltaSnapshot, recordAnchor, retainExecutionSpecs,
  verifyDeltaReconciliation, type RawBridgeSnapshot,
} from './snapshotMerge.ts'

export interface SyncInput {
  snapshot: Record<string, unknown>
  base?: RawBridgeSnapshot
}

// Conversion, overlap reconciliation and import all use the same logic inside and outside a Worker.
export async function prepareSync({ snapshot, base }: SyncInput) {
  const account = snapshot.account
  if (!isRecord(account)) return null
  if (base) retainExecutionSpecs(base, snapshot)
  if (snapshot.mode === 'full' && snapshot.positionsUnchanged) {
    if (!base || base.platform !== snapshot.platform) return null
    if (base.platform === 'mt5') {
      const tables = snapshot.tables
      if (!isRecord(tables) || !isRecord(tables.positions)) return null
      tables.positions.rows = base.positions
    } else {
      if (!Array.isArray(snapshot.orders)) return null
      snapshot.orders = snapshot.orders.concat(base.openOrders)
    }
  }
  const delta = snapshot.mode === 'delta'
  const body = delta && base ? mergeDeltaSnapshot(base, snapshot) : null
  const raw = delta ? body?.nextRaw : extractRawSnapshot(snapshot)
  if (!raw) return null
  if (base && !delta && historyNarrowed(base, raw)) return { narrowed: true as const }
  const { importTerminalSnapshot } = await import('./importer.ts')
  const parsed = importTerminalSnapshot(body?.merged ?? snapshot)
  const report = parsed.report
  if (!report || (base && delta && !verifyDeltaReconciliation(base, report, account.credit))) return null
  recordAnchor(raw, report, account.credit)
  return { narrowed: false as const, raw, parsed }
}
