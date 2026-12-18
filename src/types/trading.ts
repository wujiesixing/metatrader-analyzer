import type { Ref } from 'vue'

export type PageId =
  | 'dashboard'
  | 'trades'
  | 'funds'
  | 'strategies'
  | 'symbols'
  | 'analysis'
  | 'correlation'
  | 'slippage'
  | 'settings'
export type Direction = 'buy' | 'sell'
export type CorrelationKey = 'strategy' | 'symbol' | 'strategySymbol' | 'account' | 'accountStrategy'
export type CorrelationMethod = 'spearman' | 'pearson' | 'direction'
export type CorrelationPeriod = 'day' | 'week' | 'month'
export type CorrelationView = 'pnl' | 'opening'
export function minimumSharedPeriods(method: CorrelationMethod) {
  return method === 'direction' ? 1 : 3
}
export const openingWindowChoices = [1, 5, 15, 60, 240, 1440] as const
export interface CorrelationOptions {
  method: CorrelationMethod
  period: CorrelationPeriod
  minimumSamples: number
}
export interface OpeningOverlapOptions {
  windowMinutes: (typeof openingWindowChoices)[number]
  minimumWindows: number
  includeOppositeDirections: boolean
}

/** 统计函数所需的最小输入，便于独立验证算法。 */
export interface TradeOutcome {
  time: string
  net: number
}
export const executionKinds = ['market', 'stop', 'limit', 'stopLimit', 'sl', 'tp', 'mixed'] as const
export type ExecutionKind = (typeof executionKinds)[number]

/** One side of a closed trade. A positive delta is a better fill for the trader. */
export interface Execution {
  kind: ExecutionKind
  reference?: number
  trigger?: number
  delta?: number
  point?: number
  amount?: number
  currency?: string
}

/** 已平仓持仓；时间是报告服务器时间，不进行时区换算。 */
export interface Trade extends TradeOutcome {
  id: string
  symbol: string
  /** Only present on an analysis row when a symbol rule renamed the broker's instrument. */
  originalSymbol?: string
  direction: Direction
  volume: number
  profit: number
  commission: number
  swap: number
  fee?: number
  magic: string
  strategy: string
  /** Strategy before a classification rule grouped it with other strategies. */
  originalStrategy?: string
  comment: string
  openTime?: string
  /** Whether the source identified an opening time with a clock. */
  openingTimeKnown?: boolean
  openPrice?: number | null
  closePrice?: number | null
  openExecution?: Execution
  closeExecution?: Execution
  marketPrice?: number | null
  durationMinutes?: number
  /** 仅在账户组汇总视图中填充，标识所属成员账户。 */
  sourceAccountId?: string
  sourceAccountName?: string
}
/** 成交账本也包含 balance 等非交易方向，不可直接作为已平仓持仓统计。 */
export interface LedgerRecord extends Omit<Trade, 'direction'> {
  direction: string
  orderId: string
  positionId?: string
  timeMsc?: number
  entry: string
  balance: number | null
  openTime: string
}
export interface OpenPosition extends Trade {
  openTime: string
  openingCost: number
}
export interface BalancePoint {
  time: string
  balance: number
  drawdown: number
  /** 该时点出入金净额；交易成交为 0 */
  cashFlow: number
}
export type MetaTraderPlatform = 'mt4' | 'mt5'

export function isMetaTraderPlatform(value: unknown): value is MetaTraderPlatform {
  return value === 'mt4' || value === 'mt5'
}

export interface ReportMetadata {
  platform?: MetaTraderPlatform
  kind?: 'backtest'
  account?: string
  accountId?: string
  company?: string
  server?: string
  currency?: string
  date?: string
  balance?: number
  equity?: number
  floating?: number
  net?: number
  grossProfit?: number
  grossLoss?: number
  count?: number
  factor?: number
  sharpe?: number
  winningTrades?: number
  winRate?: number
  /** 策略测试报告中的专家顾问名称；历史报告通常没有。 */
  expert?: string
  /** 策略测试报告的初始入金；有成交结余时仍以账本为准。 */
  initialDeposit?: number
}
export interface AccountReport extends ReportMetadata {
  /** 分析用起始资金（曲线 / KPI）；账户从 0 入金时取首笔入金后结余。 */
  initial?: number
  /** 报告期间起始余额（首笔成交前），用于账本核对，可为 0。 */
  periodStart?: number
  balanceCurve?: BalancePoint[]
  balanceSource?: 'reported' | 'reconstructed'
  ledgerEndBalance?: number
  ledgerChange?: number
  reconciliationDifference?: number
  cashflows: LedgerRecord[]
  cashflowNet: number
  openPositions: OpenPosition[]
  openingCosts: number
  closedNet: number
  closedProfit: number
  closedCommission: number
  closedSwap: number
  hasMagic: boolean
  strategyMatched: number
}
export interface ImportResult {
  trades: Trade[]
  dealMode: boolean
  skipped: number
  report: AccountReport
  sheet?: string
}
export type RuleKind = 'strategy' | 'symbol'
export interface ClassificationRule {
  name: string
  /** By default a rule classifies opening comments into strategies. */
  kind?: RuleKind
  /** Shared only by the targets selected together in one rule editor. */
  assignmentId?: string
  /** Any one condition on the source value is sufficient. */
  prefixes?: string[]
  suffixes?: string[]
  exactMatches?: string[]
}
export interface InstrumentStrategySelection {
  /** 空数组表示选取当前条件下的全部选项。 */
  symbols: string[]
  strategies: string[]
}
export interface TradeFilters extends InstrumentStrategySelection {
  from: string
  to: string
  outcome: 'win' | 'loss' | 'flat' | ''
  slippageSide: 'both' | 'open' | 'close'
  direction: Direction | ''
  weekday: number | ''
  /** 账户组视图下按成员账户 ID 多选筛选；空数组表示全部成员。 */
  accounts?: string[]
}
export interface LiveAccountWatermark {
  historyCount?: number
  openCount?: number
}
export interface LiveAccountSnapshot {
  login: string
  server: string
  company: string
  currency: string
  balance: number
  equity: number
  floating: number
  credit?: number
  margin?: number
  freeMargin?: number
  captured: number
  watermark?: LiveAccountWatermark
}
export interface AccountGroup {
  id: string
  name: string
  accountIds: string[]
  rules?: ClassificationRule[]
  /** Only automatic groups have an address. Their membership follows that connection. */
  bridgeAddress?: string
  createdAt: number
  updatedAt: number
}
export type CorrelationFilters = Pick<TradeFilters, 'from' | 'to' | 'symbols' | 'strategies'>
export interface GroupValue {
  name: string
  value: number
}
export interface TradeMetrics {
  count: number
  net: number
  winRate: number
  wins: number
  losses: number
  breakEven: number
  factor: number
  dd: number
  sharpe?: number
  avgWin: number
  avgLoss: number
  expectancy: number
  curve: BalancePoint[]
  recovery?: number
}
export interface SimulationResult {
  steps: number
  lines: number[][]
  lossProbability: number
  median: number
  dd95: number
}
export interface KpiItem {
  label: string
  value: string
  fullValue?: string
  detail?: string
  fullDetail?: string
  second?: string
  fullSecond?: string
  color: 'blue' | 'green' | 'red' | 'amber'
}
export interface SavedWorkspace {
  trades: Trade[]
  initial: number
  currency: string
  rules: ClassificationRule[]
  account: string
  sourceMode: 'positions' | 'deals'
  report: AccountReport | null
}
export interface StorageAdapter {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem?(key: string): void
}
export interface WorkspaceOptions {
  storage?: StorageAdapter | null
  confirm?: (message: string) => boolean
  print?: () => void
}
export interface WorkspaceState {
  sourceMode: Ref<SavedWorkspace['sourceMode']>
  report: Ref<AccountReport | null>
  trades: Ref<Trade[]>
  initial: Ref<number>
  currency: Ref<string>
  rules: Ref<ClassificationRule[]>
  account: Ref<string>
  page: Ref<PageId>
  mobile: Ref<boolean>
  uploadOpen: Ref<boolean>
  busy: Ref<boolean>
  error: Ref<string>
  notice: Ref<string>
  search: Ref<string>
  currentPage: Ref<number>
  drawdown: Ref<boolean>
  /** 绩效图把当前策略各自画成一条线，而不是合并成一条。 */
  splitStrategies: Ref<boolean>
  /** 绩效图把当前交易品种各自画成一条线，而不是合并成一条。 */
  splitSymbols: Ref<boolean>
  /** 账户组视图下，绩效图把各成员账户各自画成一条线。 */
  splitAccounts: Ref<boolean>
  performanceMode: Ref<'growth' | 'balance'>
  corrBy: Ref<CorrelationKey>
  corrView: Ref<CorrelationView>
  corrFilters: Ref<CorrelationFilters>
  corrSettings: Ref<CorrelationOptions>
  openingSettings: Ref<OpeningOverlapOptions>
  ruleName: Ref<string>
  filters: Ref<TradeFilters>
}
