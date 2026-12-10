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
  historyTotal?: number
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

function sameColumns(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((col, index) => col === b[index])
}

function maxTableCursor(columns: readonly string[], rows: readonly unknown[][]): number {
  const timeIdx = columns.indexOf('Time')
  if (timeIdx < 0) return 0
  let max = 0
  for (let i = 0; i < rows.length; i++) {
    const ts = parseTerminalUnixTime(rows[i]?.[timeIdx])
    if (ts > max) max = ts
  }
  return max
}

function isMt4ClosedOrder(order: Record<string, unknown>): boolean {
  const type = order.type
  if (type === 6 || type === 7) return true
  return typeof order.closeTime === 'string' && order.closeTime.length > 0
}

function maxMt4OrderCursor(orders: readonly Record<string, unknown>[]): number {
  let max = 0
  for (let i = 0; i < orders.length; i++) {
    const openTs = parseTerminalUnixTime(orders[i].openTime)
    const closeTs = parseTerminalUnixTime(orders[i].closeTime)
    if (openTs > max) max = openTs
    if (closeTs > max) max = closeTs
  }
  return max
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
  if (ordersColumns.indexOf('Ticket') < 0 || dealsColumns.indexOf('Ticket') < 0) return null
  return {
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
  if (snapshot.platform === 'mt5') {
    const tables = readMt5Tables(snapshot)
    if (!tables) return null
    const cursor = Math.max(
      maxTableCursor(tables.ordersColumns, tables.orders),
      maxTableCursor(tables.dealsColumns, tables.deals),
    )
    return {
      platform: 'mt5',
      ordersColumns: [...tables.ordersColumns],
      orders: tables.orders,
      dealsColumns: [...tables.dealsColumns],
      deals: tables.deals,
      positionsColumns: [...tables.positionsColumns],
      positions: tables.positions,
      cursor,
      ...(periodStart !== undefined ? { periodStart } : {}),
    }
  }

  if (snapshot.platform === 'mt4' && Array.isArray(snapshot.orders)) {
    const closedOrders: Record<string, unknown>[] = []
    const openOrders: Record<string, unknown>[] = []
    for (const item of snapshot.orders) {
      if (!isRecord(item) || typeof item.ticket !== 'string') return null
      if (isMt4ClosedOrder(item)) closedOrders.push(item)
      else openOrders.push(item)
    }
    const historyTotal = typeof snapshot.historyTotal === 'number' && Number.isSafeInteger(snapshot.historyTotal) && snapshot.historyTotal >= 0
      ? snapshot.historyTotal
      : undefined
    return {
      platform: 'mt4',
      closedOrders,
      openOrders,
      ...(historyTotal !== undefined ? { historyTotal } : {}),
      cursor: maxMt4OrderCursor(closedOrders),
      ...(periodStart !== undefined ? { periodStart } : {}),
    }
  }
  return null
}

function upsertRowsByTicket(
  columns: readonly string[],
  existing: readonly unknown[][],
  incoming: readonly unknown[][],
): unknown[][] {
  const ticketIdx = columns.indexOf('Ticket')
  const byTicket = new Map<string, unknown[]>()
  for (let i = 0; i < existing.length; i++) {
    const row = existing[i]
    const key = String(row[ticketIdx] ?? '')
    if (key) byTicket.set(key, row)
  }
  for (let i = 0; i < incoming.length; i++) {
    const row = incoming[i]
    const key = String(row[ticketIdx] ?? '')
    if (key) byTicket.set(key, row)
  }
  return [...byTicket.values()]
}

/**
 * 将桥接返回的增量快照安全合并至本地原始基线，返回标准全量结构的 snapshot 供统一解析引擎重建账本。
 * 如遇到结构变更、历史萎缩或任何无法安全合并的情况，返回 null 触发自动全量回退。
 */
export function mergeDeltaSnapshot(
  base: RawBridgeSnapshot,
  incoming: Record<string, unknown>,
): { merged: Record<string, unknown>; nextRaw: RawBridgeSnapshot } | null {
  if (incoming.platform !== base.platform) return null

  // 若服务端直接返回了全量快照（例如老版指标或未启用增量），直接采用新全量。
  if (incoming.mode !== 'delta') {
    const extracted = extractRawSnapshot(incoming)
    return extracted ? { merged: incoming, nextRaw: extracted } : null
  }

  if (base.platform === 'mt5') {
    const tables = readMt5Tables(incoming)
    if (!tables) return null
    if (
      !sameColumns(base.ordersColumns, tables.ordersColumns) ||
      !sameColumns(base.dealsColumns, tables.dealsColumns) ||
      !sameColumns(base.positionsColumns, tables.positionsColumns)
    ) {
      return null
    }
    const mergedOrders = upsertRowsByTicket(base.ordersColumns, base.orders, tables.orders)
    const mergedDeals = upsertRowsByTicket(base.dealsColumns, base.deals, tables.deals)
    const cursor = Math.max(
      base.cursor,
      maxTableCursor(tables.ordersColumns, tables.orders),
      maxTableCursor(tables.dealsColumns, tables.deals),
    )
    const merged: Record<string, unknown> = {
      format: incoming.format,
      version: incoming.version,
      platform: 'mt5',
      mode: 'full',
      capturedAt: incoming.capturedAt,
      account: incoming.account,
      tables: {
        orders: { columns: base.ordersColumns, rows: mergedOrders },
        deals: { columns: base.dealsColumns, rows: mergedDeals },
        positions: { columns: base.positionsColumns, rows: tables.positions },
      },
    }
    return {
      merged,
      nextRaw: {
        platform: 'mt5',
        ordersColumns: base.ordersColumns,
        orders: mergedOrders,
        dealsColumns: base.dealsColumns,
        deals: mergedDeals,
        positionsColumns: base.positionsColumns,
        positions: tables.positions,
        cursor,
        ...(base.periodStart !== undefined ? { periodStart: base.periodStart } : {}),
      },
    }
  }

  // MT4 增量合并：历史按 ticket upsert，未平仓持仓整体替换为最新快照。
  if (!Array.isArray(incoming.orders)) return null
  const byTicket = new Map<string, Record<string, unknown>>()
  for (const order of base.closedOrders) {
    if (typeof order.ticket === 'string') byTicket.set(order.ticket, order)
  }
  const nextOpen: Record<string, unknown>[] = []
  const incomingClosed: Record<string, unknown>[] = []
  for (const item of incoming.orders) {
    if (!isRecord(item) || typeof item.ticket !== 'string') return null
    if (isMt4ClosedOrder(item)) {
      byTicket.set(item.ticket, item)
      incomingClosed.push(item)
    } else {
      nextOpen.push(item)
    }
  }
  const mergedClosed = [...byTicket.values()]
  const historyTotal = typeof incoming.historyTotal === 'number' && Number.isSafeInteger(incoming.historyTotal) && incoming.historyTotal >= 0
    ? incoming.historyTotal
    : undefined

  // 检测 MT4 终端账户历史范围是否被缩小或发生异常缩减：若是，强制回退全量同步。
  if (historyTotal !== undefined) {
    if (base.historyTotal !== undefined && historyTotal < base.historyTotal) return null
    if (mergedClosed.length > historyTotal) return null
  }

  const cursor = Math.max(base.cursor, maxMt4OrderCursor(incomingClosed))
  const merged: Record<string, unknown> = {
    format: incoming.format,
    version: incoming.version,
    platform: 'mt4',
    mode: 'full',
    capturedAt: incoming.capturedAt,
    account: incoming.account,
    orders: [...mergedClosed, ...nextOpen],
    ...(historyTotal !== undefined ? { historyTotal } : {}),
  }
  return {
    merged,
    nextRaw: {
      platform: 'mt4',
      closedOrders: mergedClosed,
      openOrders: nextOpen,
      ...(historyTotal !== undefined ? { historyTotal } : {}),
      cursor,
      ...(base.periodStart !== undefined ? { periodStart: base.periodStart } : {}),
    },
  }
}

/**
 * 财务不变式对账：验证增量拼接重建的余额账本期初值与对账差额是否完全吻合，
 * 只要出现哪怕 0.01 的历史偏差，立刻返回 false 触发自动全量重同步。
 */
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
  if (base.periodStart !== undefined && mergedReport.periodStart !== undefined) {
    if (Math.abs(mergedReport.periodStart - base.periodStart) > 1e-4) {
      return false
    }
  }
  return true
}
