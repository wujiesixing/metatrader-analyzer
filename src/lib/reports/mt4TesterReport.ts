import { orderType } from './execution.ts'

const columns = [
  ['#'], ['time', '时间'], ['type', '类型'], ['order', '订单'],
  ['size', 'lots', '手数', '交易量'], ['price', '价格'],
  ['s/l', 's / l', '止损'], ['t/p', 't / p', '止盈'],
  ['profit', '获利', '盈利', '利润'], ['balance', '余额', '结余'],
]

const fieldLabels = new Map([
  ['symbol', 'Symbol'], ['交易品种', 'Symbol'], ['品种', 'Symbol'],
  ['period', 'Period'], ['时间周期', 'Period'], ['周期', 'Period'],
  ['initial deposit', 'Initial Deposit'], ['起始资金', 'Initial Deposit'], ['初始入金', 'Initial Deposit'],
  ['total net profit', 'Total Net Profit'], ['总净盈利', 'Total Net Profit'],
  ['gross profit', 'Gross Profit'], ['总获利', 'Gross Profit'], ['毛利', 'Gross Profit'],
  ['gross loss', 'Gross Loss'], ['总亏损', 'Gross Loss'], ['毛损', 'Gross Loss'],
  ['profit factor', 'Profit Factor'], ['盈利比', 'Profit Factor'], ['盈利因子', 'Profit Factor'],
  ['total trades', 'Total Trades'], ['交易单总计', 'Total Trades'], ['交易总计', 'Total Trades'],
  ['profit trades (% of total)', 'Profit Trades (% of total)'],
  ['盈利交易(%占总百分比)', 'Profit Trades (% of total)'],
  ['expert', 'Expert'], ['expert advisor', 'Expert'], ['专家', 'Expert'],
  ['account', 'Account'], ['账户', 'Account'], ['currency', 'Currency'], ['货币', 'Currency'],
  ['server', 'Server'], ['服务器', 'Server'], ['company', 'Company'], ['公司', 'Company'],
  ['date', 'Date'], ['日期', 'Date'],
])

const closeKinds = new Set([
  'close', 'close at stop', 'close by', 's/l', 't/p', '平仓', '止损', '止盈',
])

interface Opening {
  time: unknown
  direction: 'buy' | 'sell'
  volume: number
  price: unknown
  pending?: { kind: 'stop' | 'limit'; price: unknown }
  sl: unknown
  tp: unknown
}

const text = (value: unknown) => String(value ?? '').trim()
const label = (value: unknown) => text(value).toLowerCase().replace(/\s*[:：]$/, '')

/** Convert the Strategy Tester's operation table to input for the common MT4 ledger. */
export function mt4TesterRows(
  rows: unknown[][],
  parseNumber: (value: unknown) => number,
): { rows: unknown[][]; unmatchedClosures: number } | undefined {
  const header = rows.findIndex((row) => columns.every((aliases, index) => aliases.includes(label(row[index]))))
  if (header < 0) return
  const fields = new Map<string, unknown>()
  for (const row of rows.slice(0, header)) {
    for (let index = 0; index < row.length; index++) {
      const field = fieldLabels.get(label(row[index]))
      if (!field) continue
      const value = row.slice(index + 1).find((cell) => text(cell))
      if (value !== undefined) fields.set(field, value)
    }
  }
  const symbol = text(fields.get('Symbol')).split(/[\s(]/, 1)[0]
  if (!symbol) return
  fields.delete('Symbol')

  // Operation number is chronological even when a copied Results table was sorted.
  const events = rows.slice(header + 1)
    .filter((row) => /^\d+$/.test(text(row[0])))
    .sort((a, b) => Number(a[0]) - Number(b[0]))
  const seenSequences = new Set<number>()
  const openings = new Map<string, Opening>()
  const pending = new Map<string, NonNullable<Opening['pending']> & { direction: Opening['direction'] }>()
  const closed: unknown[][] = []
  let unmatchedClosures = 0
  for (const [sequence, time, type, order, size, price, sl, tp, profit, balance] of events) {
    const kind = label(type)
    const ticket = text(order)
    const typeInfo = orderType(kind)
    const direction = typeInfo?.kind === 'market' ? typeInfo.direction : undefined
    if (typeInfo?.kind === 'stop' || typeInfo?.kind === 'limit') {
      pending.set(ticket, { direction: typeInfo.direction, kind: typeInfo.kind, price })
      continue
    }
    if (['delete', 'expired', '删除', '到期'].includes(kind)) {
      pending.delete(ticket)
      continue
    }
    if (kind === 'modify' || kind === '修改') {
      const placed = pending.get(ticket)
      if (placed) placed.price = price
      const active = openings.get(ticket)
      if (active) {
        active.sl = sl
        active.tp = tp
      }
      continue
    }
    const isClose = closeKinds.has(kind)
    const hasResult = Boolean(text(profit) || text(balance))
    if (!direction && !isClose && !hasResult) continue
    const volume = parseNumber(size)
    const serial = Number(sequence)
    if (!/^[1-9]\d*$/.test(ticket) || !(volume > 0 && Number.isFinite(volume)) ||
        seenSequences.has(serial)) {
      unmatchedClosures++
      continue
    }
    seenSequences.add(serial)
    if (direction) {
      if (hasResult || openings.has(ticket)) {
        unmatchedClosures++
        continue
      }
      const placed = pending.get(ticket)
      pending.delete(ticket)
      openings.set(ticket, { time, direction, volume, price, sl, tp,
        pending: placed?.direction === direction ? placed : undefined })
      continue
    }
    const opening = openings.get(ticket)
    if (!isClose || !opening || volume > opening.volume + 1e-8
        || !text(profit) || !Number.isFinite(parseNumber(profit))) {
      unmatchedClosures++
      continue
    }
    const reason = kind === 's/l' || kind === '止损' ? 'sl' : kind === 't/p' || kind === '止盈' ? 'tp' : ''
    closed.push([ticket, opening.time, opening.direction, volume, symbol, opening.price,
      time, price, profit, balance, serial, opening.pending?.kind ?? 'market', opening.pending?.price,
      reason, reason ? opening[reason] : undefined])
    opening.volume -= volume
    if (opening.volume <= 1e-8) openings.delete(ticket)
  }

  const lastBalance = closed.at(-1)?.[9]
  if (text(lastBalance) && Number.isFinite(parseNumber(lastBalance))) fields.set('Balance', lastBalance)
  return {
    rows: [
      ...Array.from(fields, ([field, value]) => [field + ':', value]),
      ['Closed Transactions:'],
      ['Ticket', 'Open Time', 'Type', 'Size', 'Item', 'Price', 'Close Time', 'Close Price', 'Profit', 'Balance', 'Time Msc',
        'Opening Order Type', 'Open Reference', 'Closing Order Type', 'Close Reference'],
      ...closed,
      ['Open Trades:'],
      ['Ticket', 'Open Time', 'Type', 'Size', 'Item', 'Price', 'Profit'],
      ...Array.from(openings, ([ticket, opening]) =>
        [ticket, opening.time, opening.direction, opening.volume, symbol, opening.price, '']),
    ],
    unmatchedClosures,
  }
}
