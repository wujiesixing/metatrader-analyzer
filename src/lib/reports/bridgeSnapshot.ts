import { isMetaTraderPlatform, type ReportMetadata } from '../../types/trading.ts'
import { isRecord } from '../workspaceValidation.ts'
import { translate } from '../../i18n.ts'

const tableFields = {
  orders: {
    text: ['Ticket', 'Position ID', 'Time', 'Symbol', 'Type', 'State', 'Magic', 'Comment'],
    numbers: ['Time MSC', 'Volume', 'Price'],
  },
  deals: {
    text: ['Ticket', 'Order', 'Position ID', 'Time', 'Symbol', 'Type', 'Entry', 'Magic', 'Comment'],
    numbers: ['Time MSC', 'Volume', 'Price', 'Profit', 'Commission', 'Swap', 'Fee'],
  },
  positions: {
    text: ['Ticket', 'Position ID', 'Time', 'Symbol', 'Type', 'Magic', 'Comment'],
    numbers: ['Time MSC', 'Volume', 'Price', 'Market Price', 'Profit', 'Swap'],
  },
} as const

export const snapshotVersion = 2
const bridgeFormat = 'metatrader-analyzer-snapshot'

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function tableRows(name: keyof typeof tableFields, value: unknown): unknown[][] {
  const failure = () => new Error(translate('MetaTrader Analyzer Bridge 返回的交易数据不完整，请重新读取。'))
  if (!isRecord(value) || !Array.isArray(value.columns) || !Array.isArray(value.rows)) {
    throw failure()
  }
  const { columns, rows } = value
  if (!columns.every((column) => typeof column === 'string') ||
      new Set(columns).size !== columns.length) {
    throw failure()
  }
  const { text, numbers } = tableFields[name]
  const textIndices = text.map((field) => columns.indexOf(field))
  const numberIndices = numbers.map((field) => columns.indexOf(field))
  if ([...textIndices, ...numberIndices].includes(-1)) throw failure()
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== columns.length ||
        !textIndices.every((index) => typeof row[index] === 'string') ||
        !numberIndices.every((index) => finite(row[index]))) {
      throw failure()
    }
  }
  return [[name], columns, ...rows]
}

const mt4Types = { 0: 'buy', 1: 'sell', 6: 'balance', 7: 'credit' } as const
const terminalTime = /^\d{4}\.\d{2}\.\d{2} \d{2}:\d{2}:\d{2}$/

function mt4Rows(value: unknown): unknown[][] {
  const failure = () => new Error(translate('MetaTrader Analyzer Bridge 返回的交易数据不完整，请重新读取。'))
  if (!Array.isArray(value)) throw failure()
  const shared = ['Ticket', 'Open Time', 'Type', 'Size', 'Item', 'Price']
  const costs = ['Commission', 'Taxes', 'Swap', 'Profit', 'Comment', 'Magic']
  const closed: unknown[][] = [['Closed Transactions'], [...shared, 'Close Time', 'Close Price', ...costs]]
  const open: unknown[][] = [['Open Trades'], [...shared, 'Market Price', ...costs]]
  const seen = new Set<string>()
  for (const order of value) {
    if (!isRecord(order) || typeof order.ticket !== 'string' || !/^[1-9]\d{0,18}$/.test(order.ticket) ||
        seen.has(order.ticket) || typeof order.type !== 'number' || !Object.hasOwn(mt4Types, order.type) ||
        typeof order.openTime !== 'string' || !terminalTime.test(order.openTime) ||
        typeof order.closeTime !== 'string' || (order.closeTime !== '' && !terminalTime.test(order.closeTime)) ||
        typeof order.symbol !== 'string' || typeof order.comment !== 'string' || typeof order.magic !== 'string' ||
        !finite(order.volume) || !finite(order.openPrice) || !finite(order.closePrice) ||
        !finite(order.commission) || !finite(order.swap) || !finite(order.profit)) throw failure()
    seen.add(order.ticket)
    const type = mt4Types[order.type as keyof typeof mt4Types]
    const position = [order.ticket, order.openTime, type, order.volume, order.symbol, order.openPrice]
    const expenses = [order.commission, 0, order.swap, order.profit, order.comment, order.magic]
    if (type === 'buy' || type === 'sell') {
      if (!order.symbol.trim() || order.volume <= 0) throw failure()
      if (order.closeTime) closed.push([...position, order.closeTime, order.closePrice, ...expenses])
      else open.push([...position, order.closePrice, ...expenses])
    } else {
      closed.push([...position, order.closeTime || order.openTime, order.closePrice, ...expenses])
    }
  }
  return [...closed, ...open]
}

export function readBridgeSnapshot(value: unknown) {
  if (!isRecord(value) || value.format !== bridgeFormat) {
    throw new Error(translate('MetaTrader Analyzer Bridge 的响应格式不正确。'))
  }
  if (value.version !== snapshotVersion || !isMetaTraderPlatform(value.platform)) {
    throw new Error(translate('请更新 MetaTrader Analyzer Bridge，使版本与网页匹配。'))
  }
  const { account, capturedAt, platform, tables } = value
  if (!isRecord(account) || typeof account.login !== 'string' ||
      !/^[1-9]\d*$/.test(account.login) ||
      typeof account.server !== 'string' || !account.server.trim() ||
      typeof account.company !== 'string' ||
      typeof account.currency !== 'string' || !account.currency.trim() ||
      !finite(account.balance) || !finite(account.equity) || !finite(account.profit) ||
      typeof capturedAt !== 'string' || !capturedAt.trim()) {
    throw new Error(translate('MetaTrader Analyzer Bridge 返回的账户信息不完整，请重新读取。'))
  }
  const metadata: ReportMetadata = {
    platform,
    account: account.login,
    accountId: account.login,
    server: account.server.trim(),
    company: account.company,
    currency: account.currency.trim().toUpperCase(),
    balance: account.balance,
    equity: account.equity,
    floating: account.profit,
    date: capturedAt,
  }
  if (platform === 'mt4') return { metadata, rows: mt4Rows(value.orders) }
  if (!isRecord(tables)) throw new Error(translate('MetaTrader Analyzer Bridge 返回的交易数据不完整，请重新读取。'))
  return {
    metadata,
    rows: [
      ...tableRows('orders', tables.orders),
      ...tableRows('deals', tables.deals),
      ...tableRows('positions', tables.positions),
    ],
  }
}
