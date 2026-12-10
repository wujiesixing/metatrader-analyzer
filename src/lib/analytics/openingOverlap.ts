import type { OpeningOverlapOptions, Trade } from '../../types/trading.ts'

export const defaultOpeningOverlapOptions: Readonly<OpeningOverlapOptions> = {
  windowMinutes: 5,
  minimumWindows: 30,
  includeOppositeDirections: true,
}

export type OpeningTrade = Pick<
  Trade,
  'time' | 'openTime' | 'openingTimeKnown' | 'strategy' | 'symbol' | 'direction' | 'sourceAccountName'
> & {
  stillOpen?: boolean
}

export function confirmedOpeningTime(
  trade: Pick<OpeningTrade, 'time' | 'openTime' | 'openingTimeKnown' | 'stillOpen'>,
): string | undefined {
  if (!trade.openTime || trade.openingTimeKnown === false) return undefined
  const parsed = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2}))?$/.exec(trade.openTime)
  if (!parsed) return undefined
  const time = `${parsed[1]}T${parsed[2]}:${parsed[3] ?? '00'}`
  const date = new Date(time + 'Z')
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 19) !== time) return undefined

  // Old single-time reports could copy the settlement date into the opening field.
  if (trade.openingTimeKnown !== true &&
      (time.endsWith('T00:00:00') || (!trade.stillOpen && time === trade.time.replace(' ', 'T')))) return undefined
  return time
}

export interface OpeningOverlapCell {
  x: number
  y: number
  value: number | null
  matching: number
  active: number
  left: number
  right: number
  sharedDateRange: boolean
}

interface WindowSeries {
  masks: Map<number, number>
  firstDay: number
  lastDay: number
}

export function openingOverlap(
  trades: readonly OpeningTrade[],
  group: (trade: OpeningTrade) => string,
  options: OpeningOverlapOptions = defaultOpeningOverlapOptions,
) {
  const { windowMinutes, minimumWindows, includeOppositeDirections } = options
  const requiredWindows = Number.isSafeInteger(minimumWindows)
    ? Math.max(1, minimumWindows)
    : defaultOpeningOverlapOptions.minimumWindows
  const windowsPerDay = 1440 / windowMinutes
  const groups = new Map<string, WindowSeries>()
  let known = 0
  for (const trade of trades) {
    const name = group(trade)
    let series = groups.get(name)
    if (!series) {
      series = { masks: new Map(), firstDay: Infinity, lastDay: -Infinity }
      groups.set(name, series)
    }
    const time = confirmedOpeningTime(trade)
    if (!time) continue
    known++
    // Treat the report's wall clock as UTC solely for fixed-width window arithmetic.
    const window = Math.floor(Date.parse(time + 'Z') / (windowMinutes * 60_000))
    const day = Math.floor(window / windowsPerDay)
    const mask = trade.direction === 'buy' ? 1 : 2
    series.masks.set(window, (series.masks.get(window) ?? 0) | mask)
    series.firstDay = Math.min(series.firstDay, day)
    series.lastDay = Math.max(series.lastDay, day)
  }

  const names = [...groups.keys()].sort()
  const series = names.map((name) => groups.get(name)!)
  const data: OpeningOverlapCell[] = []
  for (let x = 0; x < series.length; x++) {
    for (let y = x; y < series.length; y++) {
      if (x === y) {
        const size = series[x].masks.size
        data.push({
          x,
          y,
          value: null,
          left: size,
          right: size,
          active: size,
          matching: size,
          sharedDateRange: size > 0,
        })
        continue
      }
      const a = series[x]
      const b = series[y]
      const firstDay = Math.max(a.firstDay, b.firstDay)
      const lastDay = Math.min(a.lastDay, b.lastDay)
      const sharedDateRange = firstDay <= lastDay
      let left = 0
      let right = 0
      let commonWindows = 0
      let matching = 0
      if (sharedDateRange) {
        const start = firstDay * windowsPerDay
        const end = (lastDay + 1) * windowsPerDay
        for (const [window, directions] of a.masks) {
          if (window < start || window >= end) continue
          left++
          const other = b.masks.get(window)
          if (other === undefined) continue
          commonWindows++
          if (includeOppositeDirections || (directions & other) !== 0) matching++
        }
        for (const window of b.masks.keys()) {
          if (window >= start && window < end) right++
        }
      }
      const active = left + right - commonWindows
      const value = left >= requiredWindows && right >= requiredWindows && active > 0 ? matching / active : null
      data.push({ x, y, value, left, right, active, matching, sharedDateRange })
      if (x !== y) data.push({ x: y, y: x, value, left: right, right: left, active, matching, sharedDateRange })
    }
  }
  return { names, data, coverage: { known, total: trades.length } }
}
