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

export type RawBridgeSnapshot = (RawMt5Snapshot | RawMt4Snapshot) & {
  balance?: number
  currency?: string
  ledgerChange?: number
  credit?: number
  creditFlow?: number
}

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
    const getTime = rowTime(columns)
    for (const row of table.rows as unknown[][]) {
      if (!Array.isArray(row) || row.length !== columns.length || typeof row[ticket] !== 'string' ||
          !row[ticket].trim() || seen.has(row[ticket])) return null
      const timestamp = getTime(row)
      if (!timestamp) return null
      if (table !== positions) cursor = Math.max(cursor, Math.floor(timestamp))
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

function rowTime(columns: string[]) {
  const done = columns.indexOf('Time Done MSC')
  const msc = columns.indexOf('Time MSC')
  const time = columns.indexOf('Time')
  return (row: unknown[]) => {
    const tick = row[done] || row[msc]
    return typeof tick === 'number' && tick > 0 ? tick / 1000 : parseTerminalUnixTime(row[time])
  }
}

function mt4Time(order: Record<string, unknown>) {
  return parseTerminalUnixTime(order.closeTime) || parseTerminalUnixTime(order.openTime)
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
  if (incoming.platform !== base.platform || incoming.mode !== 'delta') return null
  const unchanged = incoming.historyUnchanged === true
  const positionsSame = incoming.positionsUnchanged === true
  const start = typeof incoming.fromMs === 'number' ? incoming.fromMs / 1000 : incoming.since
  const end = typeof incoming.toExclusiveMs === 'number' ? incoming.toExclusiveMs / 1000 : Infinity
  if (!unchanged && (typeof start !== 'number' || !(start >= 0 && start < end) ||
    (incoming.fromMs === undefined && start !== nextDeltaSince(base)) ||
    (base.cursor && (start > base.cursor || end <= base.cursor)))) return null

  // Keep rows outside the half-open replacement window. extractRawSnapshot rejects
  // cross-boundary duplicates, including a ticket shifted out of the saved range.
  function splice<T>(old: T[], batch: T[], time: (row: T) => number) {
    if (unchanged) return batch.length ? null : old
    const inside = (row: T) => time(row) >= (start as number) && time(row) < end
    if (!batch.every(inside)) return null
    return old.filter((row) => !inside(row)).concat(batch)
  }
  const merged: Record<string, unknown> = { ...incoming, mode: 'full' }
  delete merged.since
  if (base.platform === 'mt5') {
    const tables = readMt5Tables(incoming)
    if (!tables || !sameColumns(base.ordersColumns, tables.ordersColumns) ||
        !sameColumns(base.dealsColumns, tables.dealsColumns) ||
        !sameColumns(base.positionsColumns, tables.positionsColumns)) return null
    const orders = splice(base.orders, tables.orders, rowTime(base.ordersColumns))
    const deals = splice(base.deals, tables.deals, rowTime(base.dealsColumns))
    if (!orders || !deals) return null
    merged.tables = {
      orders: { columns: base.ordersColumns, rows: orders },
      deals: { columns: base.dealsColumns, rows: deals },
      positions: { columns: base.positionsColumns, rows: positionsSame ? base.positions : tables.positions },
    }
  } else {
    if (!Array.isArray(incoming.orders) || !incoming.orders.every(isRecord) ||
        typeof incoming.historyTotal !== 'number' || incoming.historyTotal < base.historyTotal) return null
    const closed = splice(base.closedOrders, incoming.orders.filter(isMt4ClosedOrder), mt4Time)
    if (!closed) return null
    merged.orders = closed.concat(positionsSame ? base.openOrders : incoming.orders.filter((r) => !isMt4ClosedOrder(r)))
  }

  const nextRaw = extractRawSnapshot(merged, base.periodStart)
  if (!nextRaw || historyNarrowed(base, nextRaw)) return null
  return { merged, nextRaw }
}

// A historical fill keeps its original conversion values across overlap reads.
// Changes to actual order fields and newly available specifications are accepted.
export function retainExecutionSpecs(base: RawBridgeSnapshot, incoming: Record<string, unknown>) {
  if (base.platform !== 'mt5' || incoming.platform !== 'mt5' || incoming.historyUnchanged) return
  const tables = readMt5Tables(incoming)
  if (!tables || !sameColumns(base.ordersColumns, tables.ordersColumns)) return
  const fields = tables.ordersColumns
  const start = fields.indexOf('Point')
  const ticket = fields.indexOf('Ticket')
  if (start < 0) return
  const prior = new Map(base.orders.map(row => [row[ticket], row]))
  for (const row of tables.orders) {
    const old = prior.get(row[ticket])
    if (!old || !old[start] || !old[start+1] || !old[start+2] || !old[start+3]) continue
    if (row.slice(0, start).every((value, index) => old[index] === value)) {
      for (let i = start; i < start + 4; i++) row[i] = old[i]
    }
  }
}

function creditFlow(report: AccountReport) {
  return report.cashflows.reduce((sum, entry) =>
    entry.direction === 'credit' || entry.direction === '信用' ? sum + entry.net : sum, 0)
}

export function recordAnchor(raw: RawBridgeSnapshot, report: AccountReport, credit: unknown) {
  raw.periodStart = report.periodStart
  raw.balance = report.balance
  raw.currency = report.currency
  raw.ledgerChange = report.ledgerChange ?? 0
  raw.credit = typeof credit === 'number' ? credit : undefined
  raw.creditFlow = creditFlow(report)
}

// A reconstructed opening balance is not independent proof. Compare movements
// since the last committed sample with the terminal's new balance and credit.
export function verifyDeltaReconciliation(
  base: RawBridgeSnapshot,
  mergedReport: AccountReport,
  credit?: unknown,
): boolean {
  if (
    mergedReport.reconciliationDifference !== undefined &&
    Math.abs(mergedReport.reconciliationDifference) > 1e-4
  ) {
    return false
  }
  if (base.currency && mergedReport.currency !== base.currency) return false
  if (base.balance !== undefined && base.ledgerChange !== undefined) {
    const expected = base.balance + (mergedReport.ledgerChange ?? 0) - base.ledgerChange
    if (mergedReport.balance === undefined || Math.abs(expected - mergedReport.balance) > 1e-4) return false
  }
  if (base.credit !== undefined && base.creditFlow !== undefined && typeof credit === 'number' &&
      Math.abs(base.credit + creditFlow(mergedReport) - base.creditFlow - credit) > 1e-4) return false
  if (base.periodStart !== undefined) {
    if (mergedReport.periodStart === undefined) return false
    if (Math.abs(mergedReport.periodStart - base.periodStart) > 1e-4) {
      return false
    }
  }
  return true
}
