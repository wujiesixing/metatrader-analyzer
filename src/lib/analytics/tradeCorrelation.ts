import type { CorrelationKey, CorrelationOptions, OpeningOverlapOptions, Trade } from '../../types/trading.ts'
import { correlation } from './statistics.ts'
import { openingOverlap, type OpeningTrade } from './openingOverlap.ts'

export type PnlTrade = Pick<Trade, 'time' | 'net' | 'strategy' | 'symbol' | 'sourceAccountName'>

export type TradeCorrelationRequest = { grouping: CorrelationKey } & (
  | { view: 'pnl'; trades: readonly PnlTrade[]; options: CorrelationOptions }
  | { view: 'opening'; trades: readonly OpeningTrade[]; options: OpeningOverlapOptions }
)

export function tradeCorrelation(request: TradeCorrelationRequest) {
  const { grouping } = request
  const group = (trade: Pick<Trade, 'strategy' | 'symbol' | 'sourceAccountName'>) => {
    if (grouping === 'strategySymbol') return JSON.stringify([trade.strategy, trade.symbol])
    if (grouping === 'account') return trade.sourceAccountName || '未分配'
    if (grouping === 'accountStrategy') return JSON.stringify([trade.sourceAccountName || '未分配', trade.strategy])
    return trade[grouping]
  }
  if (request.view === 'opening') {
    return { view: request.view, grouping, options: request.options, ...openingOverlap(request.trades, group, request.options) }
  }
  return { view: request.view, grouping, options: request.options, ...correlation(request.trades, group, request.options) }
}

export type TradeCorrelationResult = ReturnType<typeof tradeCorrelation>
