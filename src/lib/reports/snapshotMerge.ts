import type { AccountReport } from '../../types/trading.ts'
import { isRecord } from '../workspaceValidation.ts'

export const DELTA_OVERLAP_SECONDS = 86_400

export interface RawMt5Snapshot {
  platform: 'mt5'
  ordersColumns: string[]
  orders: unknown[][]
  dealsColumns: string[]
  deals: unknown[][]
  positionsColumns: string[]
  positions: unknown[][]
  cursor: number
  periodStart?: number
}

export interface RawMt4Snapshot {
  platform: 'mt4'
  closedOrders: Record<string, unknown>[]
  openOrders: Record<string, unknown>[]
  historyTotal: number
  cursor: number
  periodStart?: number
}

export type RawBridgeSnapshot = RawMt5Snapshot | RawMt4Snapshot

/** 将终端时间格式 `YYYY.MM.DD HH:MM:SS` 解析为无时区偏移的 Unix 秒数。 */
export function parseTerminalUnixTime(text: unknown): number {
  if (typeof text !== 'string') return 0
  const m = /^(\d{4})\.(\d{2})\.(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(text.trim())
  if (!m) return 0
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]))
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0
}

/** 计算下一次增量请求的 since 游标（回退 24 小时重叠窗口防同秒漏单或时钟偏移）。 */
export function nextDeltaSince(raw: RawBridgeSnapshot | undefined): number | undefined {
  if (!raw || !Number.isSafeInteger(raw.cursor) || raw.cursor <= 0) return undefined
  return Math.max(1, raw.cursor - DELTA_OVERLAP_SECONDS)
}

export function fullSyncDue(lastFullSync: number | undefined, now = Date.now()) {
  return !lastFullSync || lastFullSync > now || now - lastFullSync >= 86_400_000
}

function sameColumns(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((col, index) => col === b[index])
}

function isMt4ClosedOrder(order: Record<string, unknown>): boolean {
  const type = order.type
  if (type === 6 || type === 7) return true
  return typeof order.closeTime === 'string' && order.closeTime.length > 0
}

function readMt5Tables(snapshot: Record<string, unknown>) {
  const tables = snapshot.tables
  if (!isRecord(tables)) return null
  const { orders, deals, positions } = tables
  if (!isRecord(orders) || !isRecord(deals) || !isRecord(positions)) return null
  if (
    !Array.isArray(orders.columns) || !Array.isArray(orders.rows) ||
    !Array.isArray(deals.columns) || !Array.isArray(deals.rows) ||
    !Array.isArray(positions.columns) || !Array.isArray(positions.rows)
  ) return null
  const ordersColumns = orders.columns as string[]
  const dealsColumns = deals.columns as string[]
  const positionsColumns = positions.columns as string[]
  let cursor = 0
  for (const table of [orders, deals, positions]) {
    const columns = table.columns as string[]
    const ticket = columns.indexOf('Ticket')
    const time = columns.indexOf('Time')
    if (ticket < 0 || time < 0) return null
    const seen = new Set<string>()
    for (const row of table.rows as unknown[][]) {
      if (!Array.isArray(row) || row.length !== columns.length || typeof row[ticket] !== 'string' ||
          !row[ticket].trim() || seen.has(row[ticket])) return null
      const timestamp = parseTerminalUnixTime(row[time])
      if (!timestamp) return null
      if (table !== positions) cursor = Math.max(cursor, timestamp)
      seen.add(row[ticket])
    }
  }
  return {
    cursor,
    ordersColumns,
    orders: orders.rows as unknown[][],
    dealsColumns,
    deals: deals.rows as unknown[][],
    positionsColumns,
    positions: positions.rows as unknown[][],
  }
}

export function extractRawSnapshot(
  snapshot: Record<string, unknown>,
  periodStart?: number,
): RawBridgeSnapshot | null {
  if (snapshot.mode !== 'full' || snapshot.since !== undefined) return null
  if (snapshot.platform === 'mt5') {
    const tables = readMt5Tables(snapshot)
    if (!tables) return null
    if (snapshot.ordersTotal !== tables.orders.length || snapshot.dealsTotal !== tables.deals.length) return null
    return {
      platform: 'mt5',
      ordersColumns: [...tables.ordersColumns],
      orders: tables.orders,
      dealsColumns: [...tables.dealsColumns],
      deals: tables.deals,
      positionsColumns: [...tables.positionsColumns],
      positions: tables.positions,
      cursor: tables.cursor,
      ...(periodStart !== undefined ? { periodStart } : {}),
    }
  }

  if (snapshot.platform === 'mt4' && Array.isArray(snapshot.orders)) {
    let cursor = 0
    const closedOrders: Record<string, unknown>[] = []
    const openOrders: Record<string, unknown>[] = []
    const seen = new Set<string>()
    for (const item of snapshot.orders) {
      if (!isRecord(item) || typeof item.ticket !== 'string' || !item.ticket || seen.has(item.ticket)) return null
      seen.add(item.ticket)
      if (!parseTerminalUnixTime(item.openTime) || (item.closeTime && !parseTerminalUnixTime(item.closeTime))) return null
      if (isMt4ClosedOrder(item)) {
        cursor = Math.max(cursor, mt4Time(item))
        closedOrders.push(item)
      } else openOrders.push(item)
    }
    const historyTotal = snapshot.historyTotal
    if (typeof historyTotal !== 'number' || !Number.isSafeInteger(historyTotal) ||
        historyTotal < closedOrders.length || snapshot.closedTotal !== closedOrders.length) return null
    return {
      platform: 'mt4',
      closedOrders,
      openOrders,
      historyTotal,
      cursor,
      ...(periodStart !== undefined ? { periodStart } : {}),
    }
  }
  return null
}

// Rows in the overlap are authoritative, including removals. Older tickets may
// reappear when a pending order placed before the boundary is filled later.
function replaceWindow<T>(
  previous: T[], incoming: T[], since: number, time: (row: T) => number, key: (row: T) => unknown,
) {
  const rows = new Map<unknown, T>()
  for (const row of previous) if (time(row) < since) rows.set(key(row), row)
  for (const row of incoming) rows.set(key(row), row)
  return [...rows.values()]
}

function rowTime(columns: string[]) {
  const index = columns.indexOf('Time')
  return (row: unknown[]) => parseTerminalUnixTime(row[index])
}

function mt4Time(order: Record<string, unknown>) {
  return Math.max(parseTerminalUnixTime(order.openTime), parseTerminalUnixTime(order.closeTime))
}

function lostHistory<T>(
  before: T[], after: T[], full: boolean, oldTime: (row: T) => number, newTime = oldTime,
) {
  if (!before.length) return false
  if (!after.length || (full && after.length < before.length)) return true
  let earliest = Infinity
  for (const row of before) earliest = Math.min(earliest, oldTime(row))
  return !after.some((row) => newTime(row) <= earliest)
}

export function historyNarrowed(before: RawBridgeSnapshot, after: RawBridgeSnapshot, full = true) {
  if (before.platform === 'mt4' && after.platform === 'mt4') {
    return lostHistory(before.closedOrders, after.closedOrders, full, mt4Time)
  }
  if (before.platform === 'mt5' && after.platform === 'mt5') {
    for (const name of ['orders', 'deals'] as const) {
      const key = name === 'orders' ? 'ordersColumns' : 'dealsColumns'
      const oldTime = rowTime(before[key])
      const newTime = rowTime(after[key])
      if (lostHistory(before[name], after[name], full, oldTime, newTime)) return true
    }
    return false
  }
  return true
}

export function mergeDeltaSnapshot(
  base: RawBridgeSnapshot,
  incoming: Record<string, unknown>,
): { merged: Record<string, unknown>; nextRaw: RawBridgeSnapshot } | null {
  const since = nextDeltaSince(base)
  if (!since || incoming.platform !== base.platform || incoming.mode !== 'delta' || incoming.since !== since) return null
  const merged: Record<string, unknown> = { ...incoming, mode: 'full' }
  delete merged.since
  if (base.platform === 'mt5') {
    const tables = readMt5Tables(incoming)
    if (!tables || incoming.dealsTotal === undefined || incoming.ordersTotal === undefined ||
        !sameColumns(base.ordersColumns, tables.ordersColumns) ||
        !sameColumns(base.dealsColumns, tables.dealsColumns) ||
        !sameColumns(base.positionsColumns, tables.positionsColumns)) return null
    const replace = (columns: string[], old: unknown[][], rows: unknown[][]) => {
      const ticket = columns.indexOf('Ticket')
      return { columns, rows: replaceWindow(old, rows, since, rowTime(columns), (row) => row[ticket]) }
    }
    merged.tables = {
      orders: replace(base.ordersColumns, base.orders, tables.orders),
      deals: replace(base.dealsColumns, base.deals, tables.deals),
      positions: { columns: tables.positionsColumns, rows: tables.positions },
    }
  } else {
    if (!Array.isArray(incoming.orders) || incoming.closedTotal === undefined ||
        typeof incoming.historyTotal !== 'number' || incoming.historyTotal < base.historyTotal) return null
    const tickets = new Set<string>()
    for (const item of incoming.orders) {
      if (!isRecord(item) || typeof item.ticket !== 'string' || tickets.has(item.ticket)) return null
      tickets.add(item.ticket)
    }
    merged.orders = replaceWindow(base.closedOrders, incoming.orders, since, mt4Time, (row) => row.ticket)
  }

  const nextRaw = extractRawSnapshot(merged, base.periodStart)
  if (!nextRaw || historyNarrowed(base, nextRaw, false)) return null
  return { merged, nextRaw }
}

// A missing or changed opening balance invalidates the merged ledger.
export function verifyDeltaReconciliation(
  base: RawBridgeSnapshot,
  mergedReport: AccountReport,
): boolean {
  if (
    mergedReport.reconciliationDifference !== undefined &&
    Math.abs(mergedReport.reconciliationDifference) > 1e-4
  ) {
    return false
  }
  if (base.periodStart !== undefined) {
    if (mergedReport.periodStart === undefined) return false
    if (Math.abs(mergedReport.periodStart - base.periodStart) > 1e-4) {
      return false
    }
  }
  return true
}
