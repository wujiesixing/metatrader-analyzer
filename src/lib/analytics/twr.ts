/**
 * 分段时间加权收益率（TWR）。
 * R_i = (equity_i - equity_{i-1} - cash_flow_i) / (equity_{i-1} + cash_flow_i)
 * 出入金记在期初基数上，从收益中剔除。
 */

export interface EquityObservation {
  /** ISO 或报告时间字符串 */
  timestamp: string
  /** 当期结算净值 / 余额 */
  equity: number
  /** 当期出入金净额：入金为正、出金为负；无变动为 0 */
  cashFlow: number
}

export interface TwrPeriod {
  timestamp: string
  equity: number
  cashFlow: number
  /** 单期真实收益率 R_i */
  periodReturn: number
  /** 累积净值指数，初始为 1 */
  index: number
}

export interface TwrResult {
  periods: TwrPeriod[]
  /** index_final - 1 */
  totalReturn: number
  /** 归一化净值曲线，便于画图（index 与相对起点的收益%） */
  curve: { time: string; index: number; returnPct: number }[]
}

const EPS = 1e-12

function finite(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n)
}

/**
 * 计算时间加权收益与归一化净值指数。
 * 至少需要 1 个观测点；单点时 totalReturn = 0、index = 1。
 */
export function computeTimeWeightedReturn(
  observations: readonly EquityObservation[],
): TwrResult {
  if (!Array.isArray(observations) || observations.length === 0) {
    return { periods: [], totalReturn: 0, curve: [] }
  }

  const ordered = [...observations].sort((a, b) =>
    String(a.timestamp).localeCompare(String(b.timestamp)),
  )

  const periods: TwrPeriod[] = []
  let index = 1

  for (let i = 0; i < ordered.length; i++) {
    const cur = ordered[i]
    const equity = finite(cur.equity) ? cur.equity : 0
    const cashFlow = finite(cur.cashFlow) ? cur.cashFlow : 0
    let periodReturn = 0

    if (i > 0) {
      const prevEquity = finite(ordered[i - 1].equity) ? ordered[i - 1].equity : 0
      const denom = prevEquity + cashFlow
      if (denom > EPS) {
        periodReturn = Math.max(-1, (equity - denom) / denom)
      }
      if (!Number.isFinite(periodReturn)) periodReturn = 0
      index = index * (1 + periodReturn)
      if (!Number.isFinite(index) || index < 0) index = 0
    }

    periods.push({
      timestamp: String(cur.timestamp),
      equity,
      cashFlow,
      periodReturn,
      index,
    })
  }

  const last = periods[periods.length - 1]
  const totalReturn = last ? last.index - 1 : 0

  return {
    periods,
    totalReturn: Number.isFinite(totalReturn) ? totalReturn : 0,
    curve: periods.map((p) => ({
      time: p.timestamp,
      index: p.index,
      returnPct: (p.index - 1) * 100,
    })),
  }
}

/** 使用账本标记的资金流构建 TWR 输入序列。 */
export function equitySeriesFromBalanceCurve(
  curve: readonly { time: string; balance: number; cashFlow: number }[],
): EquityObservation[] {
  return curve.map(({ time, balance, cashFlow }) => ({ timestamp: time, equity: balance, cashFlow }))
}

/** Retain the opening balance so the first event in a selected period counts. */
export function balanceSeriesInRange(
  series: readonly EquityObservation[],
  opening: number,
  from = '',
  to = '',
): EquityObservation[] {
  const points: EquityObservation[] = []
  for (const point of series) {
    const day = point.timestamp.slice(0, 10)
    if (from && day < from) opening = point.equity
    else if (!to || day <= to) points.push(point)
  }
  return points.length ? [{ timestamp: points[0].timestamp, equity: opening, cashFlow: 0 }, ...points] : []
}

/** 无账本时：用已平仓盈亏累加构造净值序列（无出入金）。 */
export function equitySeriesFromTrades(
  trades: readonly { time: string; net: number }[],
  initialEquity: number,
): EquityObservation[] {
  const start =
    Number.isFinite(initialEquity) && initialEquity > 0 ? initialEquity : 0
  const ordered = [...trades].sort((a, b) => a.time.localeCompare(b.time))
  if (!ordered.length) {
    return start > 0
      ? [{ timestamp: 'start', equity: start, cashFlow: 0 }]
      : []
  }
  const series: EquityObservation[] = [
    { timestamp: ordered[0].time, equity: start, cashFlow: 0 },
  ]
  let equity = start
  for (const t of ordered) {
    equity += finite(t.net) ? t.net : 0
    series.push({ timestamp: t.time, equity, cashFlow: 0 })
  }
  return series
}

export function round2(n: number): number {
  if (!Number.isFinite(n)) return 0
  const magnitude = Math.abs(n)
  if (magnitude >= Number.MAX_SAFE_INTEGER / 100) return n
  const [digits, exponent = '0'] = magnitude.toString().split('e')
  const cents = Math.round(Number(`${digits}e${Number(exponent) + 2}`))
  return cents === 0 ? 0 : Math.sign(n) * cents / 100
}

/** 最多两位小数；整数不补 .00（如 150 → "150"，0.39 → "0.39"）。 */
export function formatNum(n: number, maxDigits = 2): string {
  if (!Number.isFinite(n)) return '0'
  return String(Number(n.toFixed(maxDigits)))
}

export interface TwrMonthCell {
  month: number
  /** 该月 TWR（小数，如 0.05 = 5%）；无数据为 null */
  value: number | null
}
export interface TwrYearRow {
  year: number
  months: TwrMonthCell[]
  /** 年内各月 TWR 连乘 − 1 */
  total: number
}
export interface TwrMonthlyMatrix {
  years: TwrYearRow[]
  /** 全样本 TWR */
  grandTotal: number
}

/** 按年×月计算分段 TWR，用于成长明细表。 */
export function monthlyTwrMatrix(source: readonly EquityObservation[] | TwrResult): TwrMonthlyMatrix {
  const { periods, totalReturn } = 'periods' in source ? source : computeTimeWeightedReturn(source)
  const monthReturn = new Map<string, number>()
  for (const period of periods) {
    const key = period.timestamp.slice(0, 7)
    if (/^\d{4}-(0[1-9]|1[0-2])$/.test(key)) {
      monthReturn.set(key, (monthReturn.get(key) ?? 1) * (1 + period.periodReturn))
    }
  }
  const years = [...new Set([...monthReturn.keys()].map((k) => Number(k.slice(0, 4))))].sort(
    (a, b) => a - b,
  )
  const rows: TwrYearRow[] = years.map((year) => {
    const months: TwrMonthCell[] = Array.from({ length: 12 }, (_, i) => {
      const key = `${year}-${String(i + 1).padStart(2, '0')}`
      return {
        month: i + 1,
        value: monthReturn.has(key) ? monthReturn.get(key)! - 1 : null,
      }
    })
    const total =
      months.reduce((idx, m) => idx * (1 + (m.value ?? 0)), 1) - 1
    return { year, months, total }
  })

  return {
    years: rows,
    grandTotal: totalReturn,
  }
}
