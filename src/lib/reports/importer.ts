import * as XLSX from 'xlsx'
import type {
  Trade,
  LedgerRecord,
  AccountReport,
  ReportMetadata,
  ImportResult,
} from '../../types/trading.ts'
import { readBridgeSnapshot } from './bridgeSnapshot.ts'
import { mt4TesterRows } from './mt4TesterReport.ts'
import { language, translate } from '../../i18n.ts'
import { balanceChange, buildBalanceLedger, compareDeals, isExternalCashFlow, roundLedgerAmount } from './balanceLedger.ts'
import { confirmedOpeningTime } from '../analytics/openingOverlap.ts'
import type { SlippageDimension, SlippageRow, SlippageSide } from '../analytics/slippage.ts'
import { cleanTradeNumber } from './tradeNumbers.ts'
import { executionKinds } from '../../types/trading.ts'
import {
  combineExecutions, directExitEntries, execution, fillExecution, orderType, positive,
  type ExecutionOrder, type ExecutionPart,
} from './execution.ts'

const openingTimeHeaders = ['开仓时间', '开价时间', 'open time', 'opening time']
const aliases = {
  time: ['time', '时间', ...openingTimeHeaders],
  closeTime: ['close time', 'closing time', '平仓时间'],
  id: ['ticket', 'position', '持仓', '单号', 'deal', '成交'],
  orderId: ['order', '订单'],
  positionId: ['position id', '持仓编号'],
  timeMsc: ['time msc'],
  symbol: ['symbol', 'item', '品种', '交易品种', '交易商品'],
  direction: ['type', '类型', '方向'],
  volume: ['volume', 'size', 'lots', '交易量', '手数', '数量'],
  profit: ['profit', '利润', '盈利', '盈亏'],
  commission: ['commission', '手续费', '佣金'],
  swap: ['swap', '库存费', '隔夜利息'],
  fee: ['fee', '费用'],
  taxes: ['taxes', 'tax', '税费', '税金', '税'],
  magic: ['magic', 'magic number', '魔术号'],
  comment: ['comment', 'comments', '注释', '备注'],
  entry: ['entry', '趋势', '进出', '进入'],
  balance: ['balance', '结余', '余额'],
  price: ['price', 'open price', '价格', '价位', '开仓价'],
  reason: ['reason', '原因'],
  stopLimit: ['stop limit', 'stop limit price', '止损限价'],
  requestPrice: ['request price', '请求价'],
  point: ['point', '点大小'],
  tickSize: ['tick size'],
  tickProfit: ['tick value profit'],
  tickLoss: ['tick value loss'],
  openKind: ['opening order type', '开仓订单类型'],
  closeKind: ['closing order type', '平仓订单类型'],
  openReference: ['open reference', '开仓参考价'],
  closeReference: ['close reference', '平仓参考价'],
  openTrigger: ['open trigger', '开仓触发价'],
  closeTrigger: ['close trigger', '平仓触发价'],
  openPoint: ['open point', '开仓点大小'],
  closePoint: ['close point', '平仓点大小'],
  openAmount: ['open impact', '开仓滑点金额'],
  closeAmount: ['close impact', '平仓滑点金额'],
  impactCurrency: ['impact currency', '滑点币种'],
  closePrice: ['close price', '平仓价'],
  marketPrice: ['market price', '市场价位'],
  stopLoss: ['s / l', 's/l', '止损'],
  takeProfit: ['t / p', 't/p', '止盈'],
  status: ['state', 'status', '状态'],
}
type ColumnKey = keyof typeof aliases
type Columns = Partial<Record<ColumnKey, number>>
const columnKeys = new Map(Object.entries(aliases).flatMap(([key, names]) =>
  names.map((name) => [name, key as ColumnKey] as const),
))
type SectionKind = 'closed' | 'open' | 'deals' | 'orders' | 'other'
interface Section {
  kind: SectionKind
  columns: Columns
  identifiesOpeningTime: boolean
  rows: unknown[][]
}
const norm = (x: unknown) =>
  String(x ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
export function number(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN
  let s = String(v ?? '')
    .trim()
    .replace(/[\s$€¥£]/g, '')
    .replace(/−/g, '-')
  if (!s) return 0
  if (s.includes(',')) {
    if (/^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(s) && !/^[+-]?0,/.test(s)) {
      s = s.replace(/,/g, '')
    } else if (/^[+-]?(?:\d+|\d{1,3}(?:\.\d{3})+),\d+$/.test(s)) {
      s = s.replace(/\./g, '').replace(',', '.')
    }
  }
  return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(s) ? Number(s) : NaN
}
function optionalNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (!String(value ?? '').trim()) return null
  const parsed = number(value)
  return Number.isFinite(parsed) ? parsed : null
}
function validWallClock(time: string): string | null {
  const utc = new Date(time + 'Z')
  return Number.isFinite(utc.getTime()) && utc.toISOString().slice(0, 19) === time ? time : null
}
export function dateValue(v: unknown): string | null {
  const pad = (n: number) => String(n).padStart(2, '0')
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return null
    return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}T${pad(v.getHours())}:${pad(v.getMinutes())}:${pad(v.getSeconds())}`
  }
  if (typeof v === 'number') {
    const d = XLSX.SSF.parse_date_code(v)
    return d
      ? validWallClock(`${d.y}-${pad(d.m)}-${pad(d.d)}T${pad(d.H)}:${pad(d.M)}:${pad(d.S)}`)
      : null
  }
  const s = String(v ?? '')
    .trim()
    .replace(/^(\d{4})\.(\d{2})\.(\d{2})/, '$1-$2-$3')
    .replace(' ', 'T')
  const match = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2})(?::(\d{2}))?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.exec(s)
  if (!match) return null
  return validWallClock(`${match[1]}T${match[2] ?? '00:00'}:${match[3] ?? '00'}`)
}
function hasTimeOfDay(value: unknown) {
  if (value instanceof Date) return Boolean(value.getHours() || value.getMinutes() || value.getSeconds())
  if (typeof value === 'number') return !Number.isInteger(value)
  return typeof value === 'string' && /[T ]\d{2}:\d{2}/.test(value)
}

function columnsFor(row: unknown[]): Columns {
  const columns: Columns = {},
    times: number[] = [],
    prices: number[] = []
  row.forEach((v, i) => {
    const key = columnKeys.get(norm(v))
    if (!key) return
    if (columns[key] === undefined) columns[key] = i
    if (key === 'time') times.push(i)
    if (key === 'price') prices.push(i)
  })
  // MT5 历史持仓有两组时间与价位：第一组开仓，最后一组平仓。
  if (times.length > 1) columns.closeTime = times.at(-1)
  if (columns.time === undefined && columns.closeTime !== undefined)
    columns.time = columns.closeTime
  if (prices.length > 1) columns.closePrice = prices.at(-1)
  return columns
}
function mt4MetadataCells(row: unknown[]) {
  const first = row.find((cell) => String(cell ?? '').trim())
  // Transaction comments can contain labels but do not declare report metadata.
  if (first === undefined || /^\d+$/.test(String(first).trim())) return []
  const fields = row.flatMap((cell) => {
    if (typeof cell !== 'string') return [cell]
    const text = cell.trim()
    const labels = Array.from(text.matchAll(/(?:^|\s)(account|name|currency|leverage|company|server|date|账户|姓名|货币|杠杆|公司|服务器|日期)\s*[:：]\s*/gi))
    if (labels.length === 0 || labels[0].index !== 0 || !text.slice(labels[0][0].length).trim()) return [cell]
    return labels.flatMap((label, index) => [
      `${label[1]}:`,
      text.slice(label.index + label[0].length, labels[index + 1]?.index).trim(),
    ])
  })
  if (/^(account|账户)\s*[:：]/i.test(String(first).trim())) {
    const date = row.filter((cell) => String(cell ?? '').trim()).at(-1)
    if (/^\d{4}(?:[.\/-]\d{1,2}|\s+[a-z]+)[.\/\s-]\d{1,2},?\s+\d{1,2}:\d{2}/i.test(String(date ?? '').trim()))
      fields.push('Date:', date)
  }
  return fields
}

function metadataFor(rows: unknown[][], platform?: ReportMetadata['platform']): ReportMetadata {
  const textFields: Record<
    string,
    'account' | 'company' | 'date' | 'currency' | 'expert' | 'server'
  > = {
    账户: 'account',
    account: 'account',
    公司: 'company',
    company: 'company',
    日期: 'date',
    date: 'date',
    货币: 'currency',
    currency: 'currency',
    服务器: 'server',
    server: 'server',
    专家: 'expert',
    expert: 'expert',
  }
  const numericFields: Record<
    string,
    | 'balance'
    | 'equity'
    | 'floating'
    | 'net'
    | 'grossProfit'
    | 'grossLoss'
    | 'count'
    | 'factor'
    | 'sharpe'
    | 'initialDeposit'
  > = {
    结余: 'balance',
    balance: 'balance',
    净值: 'equity',
    equity: 'equity',
    '浮动 p/l': 'floating',
    'floating p/l': 'floating',
    总净盈利: 'net',
    'total net profit': 'net',
    毛利: 'grossProfit',
    'gross profit': 'grossProfit',
    毛损: 'grossLoss',
    'gross loss': 'grossLoss',
    交易总计: 'count',
    'total trades': 'count',
    盈利因子: 'factor',
    'profit factor': 'factor',
    夏普比率: 'sharpe',
    'sharpe ratio': 'sharpe',
    初始入金: 'initialDeposit',
    'initial deposit': 'initialDeposit',
  }
  const result: ReportMetadata = platform ? { platform } : {}
  // 汇总使用合并单元格，标签后跳过空格，读取第一个非空值。
  for (const input of rows) {
    const row = platform === 'mt4' ? mt4MetadataCells(input) : input
    for (let i = 0; i < row.length; i++) {
      const label = norm(row[i])
      if (!/[:：]$/.test(label)) continue
      const name = label.replace(/[:：]$/, '')
      const value = row.slice(i + 1).find((v) => String(v ?? '').trim() !== '')
      if (value === undefined) continue
      if (textFields[name]) result[textFields[name]] = String(value).trim()
      else if ((name === '期间' || name === 'period') && !result.date)
        result.date = String(value)
      else if (numericFields[name]) {
        const parsed = number(value)
        if (Number.isFinite(parsed)) result[numericFields[name]] = parsed
      } else if (
        ['盈利交易 (% 全部)', 'profit trades (% of total)'].includes(name)
      ) {
        const match = String(value).match(/(\d+)\s*\(([\d.]+)%\)/)
        if (match) {
          result.winningTrades = Number(match[1])
          result.winRate = Number(match[2])
        }
      }
    }
  }
  const accountText = result.account?.trim()
  const match = accountText?.match(/^(\d+)\s*\(([A-Z]{3}),\s*([^,)]+)/)
  if (match) {
    result.accountId = match[1]
    result.currency = match[2]
    result.server = match[3].trim()
  } else if (accountText) {
    result.accountId = (platform === 'mt4' ? /^([1-9]\d*)(?:\b|$)/ : /^(\d+)$/).exec(accountText)?.[1]
  }
  if (result.currency) result.currency = result.currency.toUpperCase()
  return result
}
function isTrade(record: LedgerRecord): record is LedgerRecord & Trade {
  return (
    record.symbol !== '' &&
    (record.direction === 'buy' || record.direction === 'sell')
  )
}

const mt4SectionKinds = new Map<string, SectionKind>([
  ['closed transactions', 'closed'], ['已平仓交易', 'closed'], ['已结交易', 'closed'], ['平仓交易', 'closed'],
  ['open trades', 'open'], ['未平仓交易', 'open'], ['未平仓头寸', 'open'], ['持仓交易', 'open'],
  ['working orders', 'other'], ['挂单', 'other'], ['工作订单', 'other'],
  ['summary', 'other'], ['trading statistics', 'other'], ['汇总', 'other'], ['总结', 'other'], ['交易统计', 'other'],
])

function rowHeading(row: unknown[]) {
  const cells = row.filter((cell) => String(cell ?? '').trim())
  return cells.length === 1 ? norm(cells[0]).replace(/\s*[:：]$/, '') : ''
}

function reportSource(rows: unknown[][]): Pick<ReportMetadata, 'platform' | 'kind'> {
  let mt5 = false
  let tester = false
  let backtest = false
  for (const row of rows) {
    const heading = rowHeading(row)
    if (mt4SectionKinds.get(heading) === 'closed' || mt4SectionKinds.get(heading) === 'open') return { platform: 'mt4' }
    if (['trade history report', '交易历史报告'].includes(heading)) mt5 = true
    if (['strategy tester report', '策略测试报告'].includes(heading)) tester = true
    if (tester && ['deals', '成交'].includes(heading)) backtest = true
    // MT4 statements identify the symbol as Item and order size as Size or Lots.
    if (row.length >= 6) {
      const cells = row.map(norm)
      if (cells.includes('item') && cells.includes('ticket') && cells.includes('open time') &&
          (cells.includes('size') || cells.includes('lots'))) return { platform: 'mt4' }
    }
  }
  if (backtest) return { platform: 'mt5', kind: 'backtest' }
  return mt5 ? { platform: 'mt5' } : {}
}
const ENTRY_IN = new Set(['in', '入', '入场'])
const ENTRY_INOUT = new Set(['in/out', '进出'])
const CASH_DIRECTIONS = new Set([
  'balance', 'credit', 'charge', 'correction', 'bonus', 'commission',
  'deposit', 'withdrawal', 'interest', 'dividend', 'dividend_franked', 'tax',
  'buy_canceled', 'sell_canceled', '结余', '余额', '信用', '入金', '出金', '手续费',
])
const filledStates = new Set(['filled', 'partial', 'partially filled', '已成交', '成交', '已执行', '部分成交', '已部分成交'])
type ReadCell = (key: ColumnKey) => unknown

function readOrder(
  type: NonNullable<ReturnType<typeof orderType>>, symbol: string, get: ReadCell, currency?: string,
): ExecutionOrder {
  const reason = norm(get('reason'))
  const kind = ['sl', 's/l', '止损', 'stop loss'].includes(reason) ? 'sl'
    : ['tp', 't/p', '止盈', 'take profit'].includes(reason) ? 'tp' : type.kind
  const field = (key: ColumnKey) => optionalNumber(get(key)) ?? undefined
  const comment = String(get('comment') ?? '')
  return {
    symbol, direction: type.direction, kind,
    positionId: String(get('positionId') ?? '').trim(),
    volume: optionalNumber(String(get('volume') ?? '').split('/')[0]) ?? undefined,
    filledVolume: 0,
    // For Stop Limit the trigger creates a limit order. Only that limit is a fill benchmark.
    reference: field(kind === 'stopLimit' ? 'stopLimit' : kind === 'market' ? 'requestPrice' : 'price'),
    trigger: kind === 'stopLimit' ? field('price') : undefined,
    point: field('point'), tickSize: field('tickSize'),
    tickProfit: field('tickProfit'), tickLoss: field('tickLoss'),
    currency: currency && /^[A-Z][A-Z0-9]{2,7}$/.test(currency) ? currency : undefined,
    comment: comment.trim() ? comment : '', magic: String(get('magic') ?? '').trim(),
  }
}

// Normalized MT4 tester operations and reports containing explicit order references.
function readReportedExecution(get: ReadCell, trade: LedgerRecord, closing: boolean) {
  const kind = executionKinds.find((item) => item === get(closing ? 'closeKind' : 'openKind'))
  if (!kind || !positive(trade.volume) || (!closing && (kind === 'sl' || kind === 'tp'))) return
  const side = closing ? (trade.direction === 'buy' ? 'sell' : 'buy') : trade.direction
  const result = execution(kind, optionalNumber(get(closing ? 'closeReference' : 'openReference')),
    closing ? trade.closePrice : trade.openPrice, side, optionalNumber(get(closing ? 'closePoint' : 'openPoint')))
  const trigger = optionalNumber(get(closing ? 'closeTrigger' : 'openTrigger'))
  if (positive(trigger)) result.trigger = trigger
  const amount = optionalNumber(get(closing ? 'closeAmount' : 'openAmount'))
  const currency = String(get('impactCurrency') ?? '')
  if (result.delta !== undefined && amount !== null && /^[A-Z][A-Z0-9]{2,7}$/.test(currency)) {
    result.amount = amount
    result.currency = currency
  }
  return result
}

const VOLUME_EPS = 1e-8
interface OpenLot {
  deal: LedgerRecord
  positionStart: LedgerRecord
  remaining: number
  closedVolume: number
  profit: number
  commission: number
  swap: number
  fee: number
  closeTime: string
  closeTimeMsc?: number
  closeAverage: WeightedPrice
  exits: ExecutionPart[]
}
interface WeightedPrice {
  reference: number | null
  offset: number
  volume: number
}
function emptyWeightedPrice(): WeightedPrice {
  return { reference: null, offset: 0, volume: 0 }
}
function addWeightedPrice(average: WeightedPrice, price: number | null | undefined, volume: number) {
  if (price === null || price === undefined || volume <= 0) return
  average.reference ??= price
  // Use differences from the first price so identical fills keep their exact quote.
  average.offset += (price - average.reference) * volume
  average.volume += volume
}
function averagePrice(average: WeightedPrice) {
  if (average.reference === null || average.volume <= 0) return null
  if (average.offset === 0) return average.reference
  return cleanTradeNumber(average.reference + average.offset / average.volume)
}
function entryKind(entry: string) {
  if (ENTRY_IN.has(entry)) return 'in' as const
  if (directExitEntries.has(entry) || entry === 'out by') return 'out' as const
  if (ENTRY_INOUT.has(entry)) return 'inout' as const
  return null
}
function share(amount: number, used: number, total: number) {
  return total > 0 ? (amount * used) / total : 0
}
function scaledDeal(
  deal: LedgerRecord,
  volume: number,
  profit: number,
  commission: number,
  swap: number,
  fee: number,
): LedgerRecord {
  return {
    ...deal,
    id: deal.positionId ? deal.id : deal.orderId || deal.id,
    volume: roundLedgerAmount(volume),
    profit: roundLedgerAmount(profit),
    commission: roundLedgerAmount(commission),
    swap: roundLedgerAmount(swap),
    fee: roundLedgerAmount(fee),
    net: roundLedgerAmount(profit + commission + swap + fee),
    comment: deal.comment,
    strategy: deal.comment.trim() || '未分配',
  }
}
/**
 * 策略测试报告没有历史持仓。按时间把开仓成交与反向平仓成交配成一笔持仓：
 * 同一持仓的部分平仓合并。只保留所有入场成交共有的开仓备注和 Magic。
 */
function pairDealPositions(deals: LedgerRecord[], ordersById: ReadonlyMap<string, ExecutionOrder>) {
  const queues = new Map<string, OpenLot[]>()
  const finished: OpenLot[] = []
  const closed: LedgerRecord[] = []
  const open: LedgerRecord[] = []
  const resolvedMetadata = new Set<LedgerRecord>()
  let hasUnmatchedClose = false
  const queueFor = (deal: LedgerRecord, direction: string) => {
    const instrument = deal.positionId ? 'position:' + deal.positionId : 'symbol:' + deal.symbol
    const key = instrument + '\0' + direction
    let queue = queues.get(key)
    if (!queue) {
      queue = []
      queues.set(key, queue)
    }
    return queue
  }
  const enqueue = (deal: LedgerRecord, volume: number) => {
    if (volume <= VOLUME_EPS) return
    const queue = queueFor(deal, deal.direction)
    const order = ordersById.get(deal.orderId)
    queue.push({
      deal: order ? { ...deal, comment: deal.comment || order.comment, magic: deal.magic || order.magic } : deal,
      positionStart: queue[0]?.positionStart ?? deal,
      remaining: volume,
      closedVolume: 0,
      profit: 0,
      commission: 0,
      swap: 0,
      fee: 0,
      closeTime: deal.time,
      closeAverage: emptyWeightedPrice(),
      exits: [],
    })
  }
  const opposite = (deal: LedgerRecord) => deal.direction === 'buy' ? 'sell' : 'buy'
  const addUnmatchedClose = (deal: LedgerRecord, volume?: number) => {
    const ratio = volume !== undefined && deal.volume > VOLUME_EPS ? volume / deal.volume : 1
    const record = scaledDeal({
      ...deal,
      direction: opposite(deal),
      openTime: '',
      openingTimeKnown: false,
      openPrice: null,
      closePrice: deal.openPrice,
      closeExecution: fillExecution(ordersById.get(deal.orderId), deal, volume ?? 0, true),
      comment: '',
      magic: '',
    }, volume ?? 0, deal.profit * ratio, deal.commission * ratio, deal.swap * ratio, (deal.fee || 0) * ratio)
    hasUnmatchedClose = true
    resolvedMetadata.add(record)
    closed.push(record)
  }
  const closeAgainst = (exit: LedgerRecord, volume: number, realizedVolume = exit.volume) => {
    const queue = queueFor(exit, opposite(exit))
    let left = volume
    while (left > VOLUME_EPS && queue.length) {
      const lot = queue[0]
      const used = Math.min(lot.remaining, left)
      lot.profit += share(exit.profit, used, realizedVolume)
      lot.commission += share(exit.commission, used, exit.volume)
      lot.swap += share(exit.swap, used, realizedVolume)
      lot.fee += share(exit.fee || 0, used, exit.volume)
      lot.closedVolume += used
      lot.remaining -= used
      lot.closeTime = exit.time
      lot.closeTimeMsc = exit.timeMsc
      addWeightedPrice(lot.closeAverage, exit.openPrice, used)
      lot.exits.push({ value: fillExecution(ordersById.get(exit.orderId), exit, used, true), volume: used })
      left -= used
      if (lot.remaining <= VOLUME_EPS) {
        lot.remaining = 0
        finished.push(lot)
        queue.shift()
      }
    }
    return left
  }
  const sorted = deals.filter(isTrade).sort(compareDeals)
  for (const deal of sorted) {
    const kind = entryKind(deal.entry)
    if (kind === 'in') enqueue(deal, deal.volume)
    else if (kind === 'out') {
      const left = closeAgainst(deal, deal.volume)
      if (left > VOLUME_EPS || deal.volume <= VOLUME_EPS) addUnmatchedClose(deal, left)
    } else if (kind === 'inout') {
      // MT5 reversals realize profit and swap on the closing portion only.
      const realized = Math.min(deal.volume, queueFor(deal, opposite(deal))
        .reduce((volume, lot) => volume + lot.remaining, 0))
      if (realized <= VOLUME_EPS) {
        // The reversal volume includes a new opening and cannot supply the closing volume on its own.
        addUnmatchedClose(deal)
        continue
      }
      const left = closeAgainst(deal, deal.volume, realized)
      if (left > VOLUME_EPS) {
        const ratio = deal.volume > 0 ? left / deal.volume : 1
        enqueue(
          {
            ...deal,
            volume: left,
            profit: 0,
            commission: deal.commission * ratio,
            swap: 0,
            fee: (deal.fee || 0) * ratio,
            entry: 'in',
          },
          left,
        )
      }
    }
  }
  for (const queue of queues.values())
    for (const lot of queue) {
      if (lot.closedVolume > VOLUME_EPS) finished.push(lot)
      if (lot.remaining > VOLUME_EPS) {
        const ratio =
          lot.deal.volume > 0 ? lot.remaining / lot.deal.volume : 1
        open.push(
          scaledDeal(
            { ...lot.deal, entry: 'in', closePrice: null },
            lot.remaining,
            lot.deal.profit * ratio,
            lot.deal.commission * ratio,
            lot.deal.swap * ratio,
            (lot.deal.fee || 0) * ratio,
          ),
        )
      }
    }
  const completedPositions = new Map<LedgerRecord, { record: LedgerRecord; closePriceVolume: number }[]>()
  for (const lot of finished) {
    if (lot.closedVolume <= VOLUME_EPS) continue
    const fully = lot.remaining <= VOLUME_EPS
    const ratio =
      fully || !(lot.deal.volume > 0) ? 1 : lot.closedVolume / lot.deal.volume
    const record = scaledDeal({
      ...lot.deal,
      time: lot.closeTime,
      timeMsc: lot.closeTimeMsc,
      closePrice: averagePrice(lot.closeAverage),
      openExecution: fillExecution(ordersById.get(lot.deal.orderId), lot.deal, lot.closedVolume, false),
      closeExecution: combineExecutions(lot.exits),
      entry: 'out',
      balance: null,
    }, fully ? lot.deal.volume : lot.closedVolume,
    lot.deal.profit * ratio + lot.profit,
    lot.deal.commission * ratio + lot.commission,
    lot.deal.swap * ratio + lot.swap,
    (lot.deal.fee || 0) * ratio + lot.fee)
    if (!record.positionId) {
      closed.push(record)
      continue
    }
    const lots = completedPositions.get(lot.positionStart) ?? []
    lots.push({ record, closePriceVolume: lot.closeAverage.volume })
    completedPositions.set(lot.positionStart, lots)
  }
  for (const fills of completedPositions.values()) {
    const lots = fills.map(({ record }) => record)
    const first = lots.reduce((earliest, lot) => lot.openTime < earliest.openTime ? lot : earliest)
    const last = lots.reduce((latest, lot) => compareDeals(lot, latest) > 0 ? lot : latest)
    const comment = lots.every((lot) => lot.comment === first.comment) ? first.comment : ''
    const magic = lots.every((lot) => lot.magic === first.magic) ? first.magic : ''
    const total = (key: 'volume' | 'profit' | 'commission' | 'swap' | 'fee') =>
      lots.reduce((sum, lot) => sum + (lot[key] ?? 0), 0)
    const openAverage = emptyWeightedPrice()
    const closeAverage = emptyWeightedPrice()
    for (const { record, closePriceVolume } of fills) {
      addWeightedPrice(openAverage, record.openPrice, record.volume)
      addWeightedPrice(closeAverage, record.closePrice, closePriceVolume)
    }
    const merged = scaledDeal({
      ...first, time: last.time, timeMsc: last.timeMsc, comment, magic,
      openPrice: averagePrice(openAverage), closePrice: averagePrice(closeAverage),
      openExecution: combineExecutions(lots.map((r) => ({ value: r.openExecution, volume: r.volume }))),
      closeExecution: combineExecutions(lots.map((r) => ({ value: r.closeExecution, volume: r.volume }))),
    }, total('volume'), total('profit'), total('commission'), total('swap'), total('fee'))
    resolvedMetadata.add(merged)
    closed.push(merged)
  }
  return { closed, open, resolvedMetadata, hasUnmatchedClose }
}

function attachPositionExecutions(
  positions: LedgerRecord[], deals: LedgerRecord[], orders: ReadonlyMap<string, ExecutionOrder>,
) {
  // When an export includes position IDs, pair the underlying fills without
  // replacing the report's own position prices, charges or realized P&L.
  const identified = deals.filter((deal) => deal.positionId && isTrade(deal))
  const byPosition = new Map<string, LedgerRecord | null>()
  if (identified.length) {
    for (const record of pairDealPositions(identified, orders).closed) {
      const id = record.positionId!
      byPosition.set(id, byPosition.has(id) ? null : record)
    }
  }
  for (const position of positions) {
    const id = position.positionId ?? position.id
    const match = byPosition.get(id)
    if (match !== undefined) {
      if (match && position.symbol === match.symbol && position.direction === match.direction &&
          Math.abs(position.volume - match.volume) <= VOLUME_EPS && position.time === match.time) {
        position.openExecution ??= match.openExecution
        position.closeExecution ??= match.closeExecution
      }
      continue
    }
    // Standard MT5 reports identify only the opening order by position ticket.
    // Never infer a closing order by matching the price, comment or time alone.
    position.openExecution ??= fillExecution(orders.get(position.id), position, position.volume, false)
  }
}

export function parseRows(rows: unknown[][], snapshot?: ReportMetadata): ImportResult {
  const tester = snapshot ? undefined : mt4TesterRows(rows, number)
  if (tester) rows = tester.rows
  const source = tester ? { platform: 'mt4', kind: 'backtest' } as const : reportSource(rows)
  const platform = snapshot?.platform ?? source.platform
  const mt4 = platform === 'mt4'
  const sections: Section[] = []
  let section: Section | null = null
  let mt4Section: SectionKind | undefined
  for (const row of rows) {
    const heading = rowHeading(row)
    const namedSection = mt4 ? mt4SectionKinds.get(heading) : undefined
    if (namedSection) {
      mt4Section = namedSection
      section = null
      continue
    }
    const columns = columnsFor(row)
    if (
      columns.symbol !== undefined &&
      columns.direction !== undefined &&
      columns.time !== undefined
    ) {
      const kind = mt4Section ?? (
        columns.entry !== undefined
          ? 'deals'
          : columns.marketPrice !== undefined && columns.profit !== undefined
            ? 'open'
            : columns.status !== undefined
              ? 'orders'
              : columns.profit !== undefined
                ? 'closed'
                : 'other')
      if (mt4 && kind === 'open' && columns.marketPrice === undefined) {
        // MT4's open trades table can label both the opening and current price as Price.
        columns.marketPrice = columns.closePrice
        delete columns.closePrice
      }
      const identifiesOpeningTime = kind === 'open' || kind === 'deals' ||
        (columns.closeTime !== undefined && columns.closeTime !== columns.time) ||
        openingTimeHeaders.includes(norm(row[columns.time]))
      section = { kind, columns, identifiesOpeningTime, rows: [] }
      sections.push(section)
      continue
    }
    // 分区标题终止当前表格，避免把没有盈利列的订单或未平仓误读成历史持仓。
    if ([
        '持仓',
        '订单',
        '成交',
        '工作订单',
        '结果',
        'positions',
        'orders',
        'deals',
        'working orders',
        'results',
      ].includes(heading)) {
      section = null
      continue
    }
    if (section) section.rows.push(row)
  }
  let skipped = 0
  const ordersById = new Map<string, ExecutionOrder>()
  const ambiguousIds = new Set<string>()
  const records: Record<Exclude<SectionKind, 'other' | 'orders'>, LedgerRecord[]> = {
    closed: [],
    open: [],
    deals: [],
  }
  for (const s of sections) {
    if (s.kind === 'other') continue
    for (const row of s.rows) {
      const get = (key: ColumnKey): unknown =>
        s.columns[key] === undefined ? undefined : row[s.columns[key]]
      const rawDirection = norm(get('direction')),
        symbol = String(get('symbol') ?? '').trim()
      if (s.kind === 'orders') {
        const id = String(get('orderId') ?? get('id') ?? '').trim()
        const type = orderType(rawDirection)
        if (!id || !symbol || !type || !filledStates.has(norm(get('status')))) continue
        if (ordersById.has(id)) ambiguousIds.add(id)
        ordersById.set(id, readOrder(type, symbol, get, snapshot?.currency))
        continue
      }
      const isTrade =
        symbol &&
        ['buy', 'sell', '买入', '卖出', '买', '卖'].includes(rawDirection)
      const isCash = (s.kind === 'deals' || (mt4 && s.kind === 'closed')) &&
        (CASH_DIRECTIONS.has(rawDirection) || rawDirection.startsWith('commission_'))
      if (!isTrade && !isCash) continue
      const rawOpenTime = get('time')
      const openTime = dateValue(rawOpenTime)
      const time = mt4 && s.kind === 'open' ? openTime
        : dateValue(get('closeTime') || (mt4 && s.kind === 'closed' && !isCash ? undefined : rawOpenTime))
      const openingUnknown = s.kind === 'closed' && String(rawOpenTime ?? '').trim() === ''
      const mt4Cash = mt4 && isCash
      const profitValue = get('profit')
      const rawVolume = get('volume')
      // MT5 can report a partially closed position as closed volume / initial volume.
      const volume =
        mt4Cash ? 0 : (!mt4 && s.kind === 'closed')
          ? number(String(rawVolume ?? '').split('/')[0])
          : number(rawVolume)
      const profit = number(profitValue),
        commission = number(get('commission')),
        swap = number(get('swap')),
        fee = number(get('fee')) + number(get('taxes'))
      if (
        !time ||
        (!openTime && !openingUnknown) ||
        (mt4Cash && !String(profitValue ?? '').trim()) ||
        ![volume, profit, commission, swap, fee].every(Number.isFinite)
      ) {
        skipped++
        continue
      }
      // Keep trade comment boundaries for literal prefix/suffix matching.
      // Whitespace-only report cells still mean the opening comment is absent.
      const rawComment = String(get('comment') ?? '')
      const comment = isCash
        ? rawComment.trim() || (mt4Cash ? String(get('volume') ?? '').trim() : '')
        : rawComment.trim() ? rawComment : ''
      const price = mt4Cash ? undefined : get('price'),
        closePrice = mt4Cash ? undefined : get('closePrice')
      const positionId = String(get('positionId') ?? '').trim()
      const timeMsc = get('timeMsc')
      const target = records[mt4Cash ? 'deals' : s.kind]
      target.push({
        id: String(
          get('id') ?? get('orderId') ?? `row-${target.length}`,
        ).trim(),
        orderId: String(get('orderId') ?? '').trim(),
        ...(positionId ? { positionId } : {}),
        ...(typeof timeMsc === 'number' ? { timeMsc } : {}),
        time,
        openTime: openTime ?? '',
        openingTimeKnown: Boolean(openTime && s.identifiesOpeningTime && hasTimeOfDay(rawOpenTime)),
        symbol,
        direction: isCash
          ? rawDirection
          : ['buy', '买入', '买'].includes(rawDirection)
            ? 'buy'
            : 'sell',
        volume,
        profit,
        commission,
        swap,
        fee,
        net: roundLedgerAmount(profit + commission + swap + fee),
        magic: String(get('magic') ?? '').trim(),
        strategy: comment.trim() || '未分配',
        comment,
        openPrice: optionalNumber(price),
        closePrice: optionalNumber(closePrice),
        marketPrice: optionalNumber(get('marketPrice')),
        entry: norm(get('entry')),
        balance: optionalNumber(get('balance')),
      })
      if (s.kind === 'closed' && !isCash && (get('openKind') || get('closeKind'))) {
        const trade = target[target.length - 1]
        trade.openExecution = readReportedExecution(get, trade, false)
        trade.closeExecution = readReportedExecution(get, trade, true)
      }
    }
  }
  // 历史持仓号对应开仓成交的订单号；退出订单号不同，不能拿止损/止盈备注识别 EA。
  for (const id of ambiguousIds) ordersById.delete(id)
  const openingByOrder = new Map<string, LedgerRecord>()
  for (const d of records.deals) {
    // Count raw fills once, before FIFO can split a deal across several trades.
    const order = ordersById.get(d.orderId)
    if (order && isTrade(d) && positive(d.volume)) order.filledVolume += d.volume
    if (entryKind(d.entry) === 'in' && !openingByOrder.has(d.orderId)) openingByOrder.set(d.orderId, d)
  }
  // MT5 桥接和策略测试报告没有历史持仓表，以成交还原已平仓记录。
  const openingCostsByPosition = new Map<string, number>()
  const openingsByPosition = new Map<string, LedgerRecord>()
  if (!mt4 && records.closed.length && ordersById.size) {
    attachPositionExecutions(records.closed, records.deals, ordersById)
  }
  const paired = !mt4 && !records.closed.length ? pairDealPositions(records.deals, ordersById) : undefined
  if (paired) {
    records.closed.push(...paired.closed)
    if (snapshot) {
      for (const lot of paired.open) {
        if (!lot.positionId) continue
        openingCostsByPosition.set(lot.positionId, (openingCostsByPosition.get(lot.positionId) ?? 0) + lot.net)
        if (!openingsByPosition.has(lot.positionId)) openingsByPosition.set(lot.positionId, lot)
      }
    } else {
      records.open.push(...paired.open)
    }
  }
  for (const t of [...records.closed, ...records.open]) {
    // Keep inferred exits unassigned and retain only the common metadata for merged positions.
    const source = paired?.resolvedMetadata.has(t) ? undefined :
      openingByOrder.get(t.id) ?? ordersById.get(t.id) ??
      (snapshot ? ordersById.get(t.orderId) ?? openingsByPosition.get(t.positionId ?? '') : undefined)
    if (!t.comment && source?.comment) {
      t.comment = source.comment
      t.strategy = source.comment.trim()
    }
    if (!t.magic && source?.magic) t.magic = source.magic
    const openingDeal = t.id ? openingByOrder.get(t.id) : undefined
    if (!paired && !t.openingTimeKnown && openingDeal?.openingTimeKnown &&
        openingDeal.symbol === t.symbol && openingDeal.direction === t.direction && openingDeal.time <= t.time) {
      t.openTime = openingDeal.time
      t.openingTimeKnown = true
    }
    if (t.openTime && t.time !== t.openTime)
      t.durationMinutes =
        (Date.parse(t.time + 'Z') - Date.parse(t.openTime + 'Z')) / 60000
  }
  // 有历史持仓时只统计持仓，成交仅用于补充策略和余额，避免重复计数与手续费。
  const dealMode = !mt4 && (!records.closed.length || paired?.hasUnmatchedClose === true)
  const trades = records.closed.filter(isTrade).sort(compareDeals)
  if (tester && (skipped || tester.unmatchedClosures))
    throw new Error(translate('MT4 策略测试报告有不完整的成交记录，请重新导出完整报告。'))
  if (!trades.length && !snapshot && !(mt4 && (records.open.length || records.deals.length)))
    throw new Error(
      translate('未找到已平仓交易。支持 MT4/MT5 的历史报告、策略测试报告和导入模板。'),
    )
  const report: AccountReport = {
    ...(snapshot ?? { ...metadataFor(rows, platform), ...source }),
    cashflows: [],
    cashflowNet: 0,
    openPositions: [],
    openingCosts: 0,
    closedNet: 0,
    closedProfit: 0,
    closedCommission: 0,
    closedSwap: 0,
    hasMagic: false,
    strategyMatched: 0,
  }
  // MT4 reports contain settled orders rather than separate opening and closing deals.
  const ledger = mt4
    ? buildBalanceLedger([...records.closed, ...records.deals], report.balance)
    : buildBalanceLedger(records.deals, snapshot?.balance)
  if (ledger) Object.assign(report, ledger)
  report.cashflows = records.deals.filter((t) => !isTrade(t)).sort(compareDeals)
  report.cashflowNet = roundLedgerAmount(report.cashflows.reduce((a, t) => a + t.net, 0))
  report.openPositions = records.open.filter(isTrade).map((t) => ({
    ...t,
    // MT5 has settled opening deals. MT4's open-order charges are part of floating P&L.
    openingCost:
      mt4 ? 0 : snapshot && t.positionId
        ? openingCostsByPosition.get(t.positionId) ?? 0
        : t.entry === 'in' ? t.net : openingByOrder.get(t.id)?.net || 0,
  }))
  report.openingCosts = roundLedgerAmount(
    report.openPositions.reduce((a, t) => a + t.openingCost, 0),
  )
  report.closedNet = roundLedgerAmount(trades.reduce((a, t) => a + t.net, 0))
  report.closedProfit = roundLedgerAmount(trades.reduce((a, t) => a + t.profit, 0))
  report.closedCommission = roundLedgerAmount(trades.reduce((a, t) => a + t.commission, 0))
  report.closedSwap = roundLedgerAmount(trades.reduce((a, t) => a + t.swap, 0))
  report.hasMagic = trades.some((t) => t.magic !== '')
  report.strategyMatched = trades.filter((t) => t.comment).length
  const initial = resolveAnalyticsInitial(report, 0)
  if (initial > 0) report.initial = initial
  return { trades, dealMode, skipped, report }
}

/** 从报告推导分析用起始资金。 */
export function resolveAnalyticsInitial(
  report: AccountReport | null | undefined,
  fallback = 50000,
): number {
  if (!report) return fallback
  if (report.initial !== undefined && report.initial > 0)
    return report.initial
  if (report.periodStart !== undefined && report.periodStart > 0)
    return report.periodStart
  const funded = report.balanceCurve?.find((point) => point.balance > 0 && (point.cashFlow ?? 0) > 0)?.balance
  if (funded !== undefined && funded > 0) return funded
  if (report.initialDeposit !== undefined && report.initialDeposit > 0) return report.initialDeposit
  const deposit = report.cashflows.find((c) => c.net > 0 && isExternalCashFlow(c))?.net
  if (deposit !== undefined && deposit > 0) return deposit
  if (report.balance !== undefined && Number.isFinite(report.balance)) {
    const inferred = roundLedgerAmount(
      report.balance -
        report.closedNet -
        report.cashflows.reduce((sum, entry) => sum + balanceChange(entry), 0) -
        report.openingCosts,
    )
    if (inferred > 0) return inferred
  }
  return fallback
}

/** 写回 report.initial，便于快照展示与后续保存。 */
export function syncReportInitial(report: AccountReport): AccountReport {
  const resolved = resolveAnalyticsInitial(report, 0)
  if (resolved > 0 && (report.initial === undefined || report.initial <= 0))
    return { ...report, initial: resolved }
  return report
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_, code: string) =>
      String.fromCodePoint(Number(code)),
    )
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) =>
      String.fromCodePoint(parseInt(code, 16)),
    )
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
}

function htmlCellText(value: string) {
  return decodeHtmlEntities(value.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, ''))
}

function htmlRows(text: string): unknown[][] {
  const rows: unknown[][] = []
  const merged = new Map<unknown[], Array<[number, number]>>()
  const rowPattern = /<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi
  const cellPattern = /<(td|th)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi
  for (const rowMatch of text.matchAll(rowPattern)) {
    const row: string[] = []
    for (const cellMatch of rowMatch[1].matchAll(cellPattern)) {
      if (/\bclass\s*=\s*["'][^"']*\bhidden\b/i.test(cellMatch[2]))
        continue
      const value = htmlCellText(cellMatch[3])
      const colspan = /\bcolspan\s*=\s*["']?(\d+)/i.exec(cellMatch[2])
      const span = colspan ? Math.min(Number(colspan[1]), 64) : 1
      if (span > 1) {
        const widths = merged.get(row) ?? []
        widths.push([row.length, span - 1])
        merged.set(row, widths)
      }
      row.push(value)
    }
    if (row.length) rows.push(row)
  }
  if (reportSource(rows).platform === 'mt4') {
    // MT4 collapses funding rows with colspan. Keep the amount at its Profit column.
    for (const [row, widths] of merged)
      for (const [index, blanks] of widths.reverse()) row.splice(index + 1, 0, ...Array<string>(blanks).fill(''))
    const heading = /<div\b[^>]*>\s*<b>([\s\S]*?)<\/b>\s*<\/div>\s*<br\b[^>]*>/i.exec(text)?.[1]
    const company = heading ? htmlCellText(heading).trim() : ''
    if (company) rows.unshift(['Company:', company])
  } else {
    const preamble = text.slice(0, /<table\b/i.exec(text)?.index ?? 0)
    const headings = Array.from(preamble.matchAll(/<div\b[^>]*>\s*<b>([\s\S]*?)<\/b>\s*<\/div>/gi),
      (match) => htmlCellText(match[1]).trim())
    if (['strategy tester report', '策略测试报告'].includes(norm(headings[0])) && headings[1])
      rows.unshift(['Expert:', headings[1]])
  }
  return rows
}

const htmlSniffBytes = 8192

function textEncoding(prefix: Uint8Array) {
  if (prefix[0] === 0xff && prefix[1] === 0xfe) return 'utf-16le'
  if (prefix[0] === 0xfe && prefix[1] === 0xff) return 'utf-16be'
  if (prefix[0] === 0x3c && prefix[1] === 0 && prefix[3] === 0) return 'utf-16le'
  if (prefix[0] === 0 && prefix[1] === 0x3c && prefix[2] === 0) return 'utf-16be'
}

/** 只解码开头，避免把整个 Excel 再变成一份字符串。 */
function readHtml(bytes: ArrayBuffer): string | undefined {
  const sample = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, htmlSniffBytes))
  const encoding = textEncoding(sample)
  const start = new TextDecoder(encoding).decode(sample)
  if (!/^\s*<(?:!doctype\s+html\b|html\b|head\b|body\b|table\b)/i.test(start)) return
  if (encoding) return new TextDecoder(encoding).decode(bytes)
  const charset = /<meta\b[^>]*\bcharset\s*=\s*["']?\s*([a-z\d._-]+)/i.exec(start)?.[1].toLowerCase()
  if (charset && !charset.startsWith('utf-16')) {
    const label = /^(?:cp|windows-?)936$/.test(charset) ? 'gbk'
      : /^(?:cp|windows-?)950$/.test(charset) ? 'big5' : charset
    try { return new TextDecoder(label).decode(bytes) } catch { /* Try the standard fallbacks. */ }
  }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch {
    // Some Chinese MT4 tester exports use GBK without declaring a charset.
    const decoder = new TextDecoder('gb18030')
    const prefix = decoder.decode(sample)
    if (/strategy tester report|策略测试报告/i.test(prefix) && /交易品种|起始资金/.test(prefix))
      return decoder.decode(bytes)
    return new TextDecoder('windows-1252').decode(bytes)
  }
}

export function importTerminalSnapshot(value: unknown): ImportResult {
  const { rows, metadata } = readBridgeSnapshot(value)
  const result = parseRows(rows, metadata)
  if (result.skipped) throw new Error(translate('终端返回了不完整的交易记录，请重新读取。'))
  return { ...result, sheet: translate('{platform} 交易历史', { platform: (metadata.platform ?? 'mt5').toUpperCase() }) }
}

const workbookReportKind = 'MetaTraderAnalyzer.ReportKind'
const workbookReportPlatform = 'MetaTraderAnalyzer.ReportPlatform'

export async function importFile(
  file: Pick<Blob, 'arrayBuffer'>,
): Promise<ImportResult> {
  const bytes = await file.arrayBuffer()
  const html = readHtml(bytes)
  if (html !== undefined) {
    return {
      ...parseRows(htmlRows(html)),
      sheet: 'HTML',
    }
  }
  const wb = XLSX.read(bytes, { type: 'array', cellDates: true })
  const properties = wb.Custprops as Record<string, unknown> | undefined
  const platform = properties?.[workbookReportPlatform]
  const backtest = properties?.[workbookReportKind] === 'backtest' &&
    (platform === 'mt4' || platform === 'mt5')
  const errors: string[] = []
  for (const name of wb.SheetNames)
    try {
      const result = parseRows(XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], {
        header: 1,
        defval: '',
      }))
      if (backtest && !result.report.platform && !result.report.accountId) {
        result.report.kind = 'backtest'
        result.report.platform = platform
      }
      return { ...result, sheet: name }
    } catch (e) {
      errors.push(e instanceof Error ? e.message : translate('文件解析失败'))
    }
  throw new Error(errors[0] || translate('无法识别文件内容'))
}
export function exportExcel(
  trades: readonly Trade[],
  name = translate('交易明细.xlsx'),
  backtestPlatform?: ReportMetadata['platform'],
  currencies?: ReadonlyMap<string, string>,
) {
  const wb = XLSX.utils.book_new()
  if (backtestPlatform) {
    wb.Custprops = {
      [workbookReportKind]: 'backtest',
      [workbookReportPlatform]: backtestPlatform,
    }
  }
  const includeAccount = trades.some((t) => Boolean(t.sourceAccountName))
  const headers = language.value === 'zh'
    ? [
        ...(includeAccount ? ['账户'] : []),
        '开仓时间', '平仓时间', '订单', '品种', '类型', '手数', '利润', '手续费', '库存费', '费用', 'Magic', '备注', '开仓价', '平仓价', '策略',
      ]
    : [
        ...(includeAccount ? ['Account'] : []),
        'Open Time', 'Close Time', 'Order', 'Symbol', 'Type', 'Volume', 'Profit', 'Commission', 'Swap', 'Fee', 'Magic', 'Comment', 'Price', 'Close Price', 'Strategy',
      ]
  const includeMappedSymbol = trades.some((t) => t.originalSymbol)
  if (includeMappedSymbol) headers.push(language.value === 'zh' ? '统一品种' : 'Mapped Symbol')
  if (currencies?.size) headers.push(translate('币种'))
  const numericCell = (value: number | null | undefined) => value == null ? '' : cleanTradeNumber(value)
  const rows = trades.map((t) => [
    ...(includeAccount ? [t.sourceAccountName ?? ''] : []),
    confirmedOpeningTime(t)?.replace('T', ' ') ?? '',
    t.time.replace('T', ' '),
    t.id, t.originalSymbol ?? t.symbol, t.direction, numericCell(t.volume || undefined),
    numericCell(t.profit), numericCell(t.commission), numericCell(t.swap), numericCell(t.fee || 0),
    t.magic, t.comment, numericCell(t.openPrice), numericCell(t.closePrice), t.strategy,
    ...(includeMappedSymbol ? [t.symbol] : []),
    ...(currencies?.size ? [currencies.get(t.sourceAccountId ?? '') ?? ''] : []),
  ])
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.aoa_to_sheet([headers, ...rows]),
    translate(backtestPlatform ? '回测交易' : '历史交易'),
  )
  XLSX.writeFile(wb, name)
}

export function exportCashflowsExcel(
  entries: readonly LedgerRecord[],
  name = translate('出入金记录.xlsx'),
) {
  const wb = XLSX.utils.book_new()
  const includeAccount = entries.some((entry) => Boolean(entry.sourceAccountName))
  const headers = language.value === 'zh'
    ? [
        ...(includeAccount ? ['账户'] : []),
        '时间', '类型', '订单 / 成交', '方向', '金额', '结余', '备注',
      ]
    : [
        ...(includeAccount ? ['Account'] : []),
        'Time', 'Type', 'Order / Deal', 'Direction', 'Amount', 'Balance', 'Comment',
      ]
  const numericCell = (value: number | null | undefined) => value == null ? '' : cleanTradeNumber(value)
  const kindLabel = (entry: LedgerRecord) => {
    if (!isExternalCashFlow(entry)) return translate('账务调整')
    return translate(entry.net > 0 ? '入金' : entry.net < 0 ? '出金' : '其他')
  }
  const rows = entries.map((entry) => [
    ...(includeAccount ? [entry.sourceAccountName ?? ''] : []),
    entry.time.replace('T', ' '),
    kindLabel(entry),
    entry.orderId || entry.id || '',
    entry.direction || '',
    numericCell(entry.net),
    numericCell(entry.balance),
    entry.comment || '',
  ])
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.aoa_to_sheet([headers, ...rows]),
    translate('出入金记录'),
  )
  XLSX.writeFile(wb, name)
}

export interface DimensionStatExportRow {
  name: string
  count: number
  net: number
  winRate: number
  factor: number
  expectancy: number
  dd: number
  recovery?: number
}

export function exportDimensionStatsExcel(
  rows: readonly DimensionStatExportRow[],
  options: {
    dimension: 'account' | 'strategy' | 'symbol'
    totalTrades: number
    filename?: string
  },
) {
  const wb = XLSX.utils.book_new()
  const { dimension, totalTrades } = options
  const zhDimLabel = dimension === 'account' ? '账户' : dimension === 'symbol' ? '品种' : '策略'
  const enDimLabel = dimension === 'account' ? 'Account' : dimension === 'symbol' ? 'Symbol' : 'Strategy'
  const sheetTitle = translate(
    dimension === 'account' ? '账户绩效明细' : dimension === 'symbol' ? '品种绩效明细' : '策略绩效明细',
  )
  const defaultFilename = translate(
    dimension === 'account' ? '账户绩效明细.xlsx' : dimension === 'symbol' ? '品种绩效明细.xlsx' : '策略绩效明细.xlsx',
  )
  const headers = language.value === 'zh'
    ? [zhDimLabel, '笔数', '笔数占比 (%)', '净盈亏', '胜率 (%)', '盈利因子', '单笔期望', '最大回撤', '恢复因子']
    : [enDimLabel, 'Trades', 'Trade Share (%)', 'Net P&L', 'Win Rate (%)', 'Profit Factor', 'Expectancy', 'Max Drawdown', 'Recovery Factor']

  const displayName = (name: string) => (name === '未分配' || name === '未知' ? translate(name) : name)
  const ratioCell = (value: number | undefined) =>
    value === undefined ? '' : Number.isFinite(value) ? cleanTradeNumber(value) : '∞'
  const sharePct = (count: number) => (totalTrades > 0 ? cleanTradeNumber(Math.round((count / totalTrades) * 10000) / 100) : 0)

  const body = rows.map((row) => [
    displayName(row.name),
    row.count,
    sharePct(row.count),
    cleanTradeNumber(row.net),
    cleanTradeNumber(row.winRate),
    ratioCell(row.factor),
    cleanTradeNumber(row.expectancy),
    cleanTradeNumber(row.dd),
    ratioCell(row.recovery),
  ])
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.aoa_to_sheet([headers, ...body]),
    sheetTitle,
  )
  XLSX.writeFile(wb, options.filename ?? defaultFilename)
}

export function exportSlippageExcel(
  rows: readonly SlippageRow[],
  dimension: SlippageDimension,
  side: SlippageSide = 'both',
) {
  const title = translate('滑点明细')
  const dimensionLabel = { account: '账户', strategy: '策略', month: '平仓月份', hour: '平仓时段' }
  const open = side !== 'close'
  const close = side !== 'open'
  const headers = [
    ...(dimension === 'symbol' ? [] : [dimensionLabel[dimension]]),
    '品种', ...(open ? ['开仓样本'] : []), ...(close ? ['平仓样本'] : []),
    ...(side === 'both' ? ['平均滑点'] : []),
    ...(open ? ['平均开仓滑点'] : []), ...(close ? ['平均平仓滑点'] : []), '最大不利滑点', '单位',
    '有利占比', '零滑点占比', '不利占比', '可估算样本', '金额覆盖率',
    '估算有利金额', '估算不利金额', '估算净影响', '币种',
  ].map(key => translate(key))
  const body = rows.map(row => {
    const point = row.point && row.point > 0 ? row.point : undefined
    const value = (delta?: number) => delta === undefined ? null : cleanTradeNumber(delta / (point ?? 1))
    const share = (count: number) => row.samples ? { t: 'n', v: count / row.samples, z: '0.00%' } : null
    const money = (amount?: number) => amount === undefined || !row.currency ? null : cleanTradeNumber(amount)
    const label = row.label === '未分配' || row.label === '未知' ? translate(row.label) : row.label
    return [
      ...(dimension === 'symbol' ? [] : [label]),
      row.symbol, ...(open ? [row.openings] : []), ...(close ? [row.closings] : []),
      ...(side === 'both' ? [value(row.avg)] : []),
      ...(open ? [value(row.avgOpen)] : []), ...(close ? [value(row.avgClose)] : []), value(row.worst),
      translate(point ? '点' : '价差'), share(row.favorable), share(row.flat), share(row.adverse),
      row.priced, share(row.priced), money(row.favorableAmount), money(row.adverseAmount), money(row.amount),
      row.currency === null ? translate('多币种') : row.currency || null,
    ]
  })
  const sheet = XLSX.utils.aoa_to_sheet([headers, ...body])
  sheet['!cols'] = headers.map((header, index) => ({ wch: Math.max(index === 0 ? 24 : 16, header.length + 2) }))
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, sheet, title)
  XLSX.writeFile(wb, title + '.xlsx')
}
