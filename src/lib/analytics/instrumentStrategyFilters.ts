import type { InstrumentStrategySelection, Trade } from '../../types/trading.ts'

type InstrumentStrategy = Pick<Trade, 'symbol' | 'strategy'>

export function instrumentStrategyScope(selection: InstrumentStrategySelection) {
  const symbols = new Set(selection.symbols)
  const strategies = new Set(selection.strategies)
  return {
    symbol: (trade: InstrumentStrategy) => !symbols.size || symbols.has(trade.symbol),
    strategy: (trade: InstrumentStrategy) => !strategies.size || strategies.has(trade.strategy),
  }
}

export function collectInstrumentStrategyFacets() {
  const symbols = new Set<string>()
  const strategies = new Set<string>()
  const ordered = (values: Set<string>) => [...values].sort((a, b) => a.localeCompare(b, 'zh'))
  return {
    add(trade: InstrumentStrategy, matchesSymbol: boolean, matchesStrategy: boolean) {
      if (matchesStrategy) symbols.add(trade.symbol)
      if (matchesSymbol) strategies.add(trade.strategy)
    },
    values(): InstrumentStrategySelection {
      return { symbols: ordered(symbols), strategies: ordered(strategies) }
    },
  }
}

export function pruneInstrumentStrategyFilters<T extends InstrumentStrategySelection>(
  selection: T,
  facets: InstrumentStrategySelection,
): T {
  if (!selection.symbols.length && !selection.strategies.length) return selection
  const availableSymbols = new Set(facets.symbols)
  const availableStrategies = new Set(facets.strategies)
  const symbols = selection.symbols.filter((symbol) => availableSymbols.has(symbol))
  const strategies = selection.strategies.filter((strategy) => availableStrategies.has(strategy))
  return symbols.length === selection.symbols.length && strategies.length === selection.strategies.length
    ? selection
    : { ...selection, symbols, strategies }
}
