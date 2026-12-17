import { isMetaTraderPlatform } from '../../types/trading.ts'
import { snapshotVersion } from '../reports/bridgeSnapshot.ts'
import { isRecord } from '../workspaceValidation.ts'
import { bridgeFailure } from './bridgeError.ts'

export interface SyncOptions {
  cursor?: string
  full?: boolean
  retry?: boolean
  signal?: AbortSignal
}

export function isToken(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value)
}

export function readIdentity(value: unknown) {
  if (!isRecord(value)) return
  const { platform, login, server } = value
  if (!isMetaTraderPlatform(platform) || typeof login !== 'string' || !/^[1-9]\d{0,18}$/.test(login) ||
      typeof server !== 'string' || !server.trim() || server.length > 255) return
  return { platform, login, server: server.trim() }
}

function invalid(): never {
  throw bridgeFailure('history_unavailable')
}

export function validateSyncHeader(data: Record<string, unknown>, bridgeId: string, id: string, request: SyncOptions) {
  const { verifiedScope, bindingRevision } = data
  if (data.protocol !== 2) throw bridgeFailure('bridge_protocol_mismatch')
  const identity = readIdentity(data.identity)
  if (data.bridgeId !== bridgeId || data.accountId !== id || !identity) throw bridgeFailure('bridge_identity_changed')
  if (data.baseCursor !== (request.cursor ?? null) || !isToken(data.batchId) || !isToken(bindingRevision) ||
      (verifiedScope !== 'window' && verifiedScope !== 'full') ||
      (verifiedScope === 'window' && (!request.cursor || request.full))) invalid()
  return { identity, verifiedScope, bindingRevision, hasBase: !!request.cursor } as const
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function count(value: unknown): value is number {
  return finite(value) && Number.isSafeInteger(value) && value >= 0
}

function date(value: unknown): value is number {
  return count(value) && value > 0 && value < 253402300800000
}

function stamp(ms: number) {
  return new Date(ms).toISOString().slice(0, 19).replaceAll('-', '.').replace('T', ' ')
}

function positiveOrNull(value: unknown) {
  return value === null || finite(value) && value > 0
}

function rowsOf(value: unknown, schema: string, length: number, seen = new Set<string>()): unknown[][] {
  if (!isRecord(value) || value.schema !== schema || !Array.isArray(value.rows)) invalid()
  for (const row of value.rows) {
    if (!Array.isArray(row) || row.length !== length || typeof row[0] !== 'string' ||
        !/^[1-9]\d{0,19}$/.test(row[0]) || seen.has(row[0])) invalid()
    seen.add(row[0])
  }
  return value.rows
}

function specifications(specs: unknown) {
  const values = new Map<string, unknown[]>()
  if (!isRecord(specs)) invalid()
  if (specs.mode === 'unchanged' && specs.values === undefined) return values
  if (specs.mode !== 'replace' || !isRecord(specs.values)) invalid()
  for (const [id, params] of Object.entries(specs.values)) {
    if (!isToken(id) || !Array.isArray(params) || params.length !== 4 || !params.every(positiveOrNull)) invalid()
    values.set(id, params)
  }
  return values
}

const columns = {
  orders: ['Ticket', 'Position ID', 'Time', 'Time MSC', 'Symbol', 'Type', 'Volume', 'Price', 'State',
    'Magic', 'Comment', 'Reason', 'Stop Limit', 'Request Price', 'Time Done MSC',
    'Point', 'Tick Size', 'Tick Value Profit', 'Tick Value Loss'],
  deals: ['Ticket', 'Order', 'Position ID', 'Time', 'Time MSC', 'Symbol', 'Type', 'Entry', 'Volume',
    'Price', 'Profit', 'Commission', 'Swap', 'Fee', 'Magic', 'Comment'],
  positions: ['Ticket', 'Position ID', 'Time', 'Time MSC', 'Symbol', 'Type', 'Volume', 'Price',
    'Market Price', 'Profit', 'Swap', 'Magic', 'Comment'],
}

function text(v: unknown): v is string { return typeof v === 'string' }

function positionRows(positions: Record<string, unknown>, mt5: boolean, seen?: Set<string>) {
  if (positions.mode === 'unchanged') return []
  const rows = rowsOf(positions, 'positions.1', 13, seen)
  for (const [ticket, id, time, symbol, direction, volume, price, market, profit, commission, swap, magic, comment] of rows) {
    if (!text(id) || !date(time) || !text(symbol) || !symbol.trim() || (direction !== 'buy' && direction !== 'sell') ||
        !finite(volume) || volume <= 0 || !finite(price) || !finite(market) || !finite(profit) ||
        (mt5 ? commission !== null : !finite(commission) || ticket !== id) || !finite(swap) ||
        !text(magic) || !text(comment)) invalid()
  }
  return rows
}

/** Both transports end here. Convert the validated compact wire tables into
 * the report importer's private layout, releasing compact rows as we go. */
export function decodeSync(header: ReturnType<typeof validateSyncHeader>, data: Record<string, unknown>) {
  const { identity, verifiedScope, hasBase } = header
  const { platform, login, server } = identity
  const { capturedAtMs, nextCursor, history, check, positions } = data
  if (!date(capturedAtMs) || !isToken(nextCursor) || !isRecord(history) || !isRecord(check) || !isRecord(positions)) invalid()
  const { currency, balance, credit, equity, floating } = check
  if (!text(currency) || !currency.trim() || ![balance, credit, equity, floating].every(finite)) invalid()
  const { mode, fromMs, toExclusiveMs } = history
  const historyUnchanged = mode === 'unchanged'
  const positionsUnchanged = positions.mode === 'unchanged'
  if ((historyUnchanged || positionsUnchanged) && !hasBase) invalid()
  if (historyUnchanged) {
    if ('orders' in history || 'deals' in history || 'closed' in history) invalid()
  } else if (mode !== (verifiedScope === 'full' ? 'replaceAll' : 'replaceWindow')) invalid()
  if (positionsUnchanged) {
    if ('rows' in positions || 'schema' in positions) invalid()
  } else if (positions.mode !== 'replace') invalid()
  let from = 0
  let to = Infinity
  if (mode === 'replaceWindow') {
    if (!count(fromMs) || !count(toExclusiveMs) || toExclusiveMs <= fromMs) invalid()
    from = fromMs
    to = toExclusiveMs
  } else if (fromMs !== undefined || toExclusiveMs !== undefined) invalid()
  function inWindow(ms: unknown): ms is number {
    return date(ms) && ms >= from && ms < to
  }
  function validTotal(total: unknown, actual: number) {
    return count(total) && (mode === 'replaceAll' ? total === actual : total >= actual)
  }
  const specs = specifications(data.specs)
  const snapshot: Record<string, unknown> = {
    format: 'metatrader-analyzer-snapshot', version: snapshotVersion, platform, capturedAt: stamp(capturedAtMs),
    mode: mode === 'replaceAll' ? 'full' : 'delta', historyUnchanged, positionsUnchanged,
    ...(mode === 'replaceWindow' ? { since: from / 1000, fromMs, toExclusiveMs } : {}),
    account: { login, server, company: '', currency: currency.trim().toUpperCase(), balance, credit, equity, profit: floating },
  }
  if (platform === 'mt5') {
    if ('closed' in history) invalid()
    const orders = historyUnchanged ? [] : rowsOf(history.orders, 'mt5.orders.1', 15)
    const deals = historyUnchanged ? [] : rowsOf(history.deals, 'mt5.deals.1', 15)
    const open = positionRows(positions, true)
    const { ordersTotal, dealsTotal } = check
    if (!validTotal(ordersTotal, orders.length) || !validTotal(dealsTotal, deals.length)) invalid()
    const refSymbols = new Map<string, string>()
    for (const [i, row] of orders.entries()) {
      const [ticket, id, time, done, symbol, type, state, volume, price, stop, request, reason, magic, comment, ref] = row
      if (!date(time) || !inWindow(done) || !text(symbol) || ![id, type, state, reason, magic, comment].every(text) ||
          !finite(volume) || !finite(price) || !positiveOrNull(stop) || !positiveOrNull(request)) invalid()
      let params: unknown[] = [null, null, null, null]
      if (ref !== null) {
        if (!text(ref) || !specs.has(ref) || refSymbols.has(ref) && refSymbols.get(ref) !== symbol) invalid()
        refSymbols.set(ref, symbol)
        params = specs.get(ref)!
      }
      orders[i] = [ticket, id, stamp(time), time, symbol, type, volume, price, state, magic, comment,
        reason, stop, request, done, ...params]
    }
    for (const [i, row] of deals.entries()) {
      const [ticket, order, id, time, symbol, type, entry, volume, price, profit, commission, swap, fee, magic, comment] = row
      if (!inWindow(time) || ![order, id, symbol, type, entry, magic, comment].every(text) ||
          ![volume, price, profit, commission, swap, fee].every(finite)) invalid()
      deals[i] = [ticket, order, id, stamp(time), time, symbol, type, entry, volume, price, profit,
        commission, swap, fee, magic, comment]
    }
    for (const [i, row] of open.entries()) {
      const [ticket, id, time, symbol, direction, volume, price, market, profit, , swap, magic, comment] = row
      open[i] = [ticket, id, stamp(time as number), time, symbol, direction, volume, price, market, profit, swap, magic, comment]
    }
    Object.assign(snapshot, { ordersTotal, dealsTotal, countSource: check.countSource, tables: {
      orders: { columns: columns.orders, rows: orders },
      deals: { columns: columns.deals, rows: deals },
      positions: { columns: columns.positions, rows: open },
    } })
  } else {
    if ('orders' in history || 'deals' in history) invalid()
    const seen = new Set<string>()
    const closed = historyUnchanged ? [] : rowsOf(history.closed, 'mt4.closed.1', 13, seen)
    const open = positionRows(positions, false, seen)
    const { historyTotal, closedTotal } = check
    if (!count(historyTotal) || !count(closedTotal) || historyTotal < closedTotal || !validTotal(closedTotal, closed.length)) invalid()
    const orders = []
    for (const [ticket, type, start, end, symbol, volume, openPrice, closePrice, profit, commission, swap, magic, comment] of closed) {
      const cash = type === 6 || type === 7
      if (!cash && (type !== 0 && type !== 1 || !date(start) || !date(end) || !text(symbol) ||
          !symbol.trim() || !finite(volume) || volume <= 0) || start !== null && !date(start) ||
          end !== null && !date(end) || !inWindow(end ?? start) || ![symbol, magic, comment].every(text) ||
          ![volume, openPrice, closePrice, profit, commission, swap].every(finite)) invalid()
      orders.push({ ticket, type, openTime: stamp((start ?? end) as number), closeTime: end ? stamp(end) : '',
        symbol, volume, openPrice, closePrice, profit, commission, swap, magic, comment })
    }
    for (const [ticket, , time, symbol, direction, volume, openPrice, closePrice, profit, commission, swap, magic, comment] of open) {
      orders.push({ ticket, type: direction === 'buy' ? 0 : 1, openTime: stamp(time as number), closeTime: '',
        symbol, volume, openPrice, closePrice, profit, commission, swap, magic, comment })
    }
    Object.assign(snapshot, { historyTotal, closedTotal, orders })
  }
  return { snapshot, nextCursor, captured: capturedAtMs / 1000 }
}
