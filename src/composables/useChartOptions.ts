import { computed } from 'vue'
import { format } from 'echarts/core'
import type { EChartsOption } from 'echarts'
import type { WorkspaceState, GroupValue } from '../types/trading.ts'
import type { useTradeAnalytics } from './useTradeAnalytics.ts'
import { useCorrelationMatrix } from './useCorrelationMatrix.ts'
import { correlationLayout, type CorrelationViewport } from '../lib/analytics/correlationViewport.ts'
import { group, exploratorySampleThreshold, metrics, monthlyMatrix } from '../lib/analytics/statistics.ts'
import { roundLedgerAmount } from '../lib/reports/balanceLedger.ts'
import { translate } from '../i18n.ts'
import {
  computeTimeWeightedReturn,
  equitySeriesFromTrades,
  formatNum,
  round2,
} from '../lib/analytics/twr.ts'

export function useChartOptions(
  state: WorkspaceState & ReturnType<typeof useTradeAnalytics>,
) {
  const {
    stats,
    page,
    report,
    initial,
    drawdown,
    splitStrategies,
    splitSymbols,
    splitAccounts,
    performanceMode,
    activeTrades,
    filters,
    resolved,
    resolvedOpen,
    twrResult,
    equitySeries,
    usesAccountLedger,
    twrMonthMatrix,
    money,
    compactMoney,
    compactNum,
    compactPct,
  } = state
  const tickDigits = (value: number) => Math.abs(value) < 0.01 ? 8 : 2
  const amountTick = (value: number) => compactNum(value, tickDigits(value), 1000)
  const tooltipSize = 'max-width:min(380px,calc(100% - 12px),calc(100vw - 24px));box-sizing:border-box;white-space:normal;overflow-wrap:anywhere;'
  // satisfies 检查图表配置，同时保留轴类型字面量，组合配置时不丢失类型信息。
  const base = {
    backgroundColor: 'transparent',
    textStyle: {
      fontFamily: 'Inter, PingFang SC, sans-serif',
      color: '#8792a8',
    },
    tooltip: {
      trigger: 'axis',
      backgroundColor: '#20293a',
      borderColor: '#344158',
      textStyle: { color: '#edf1fa' },
      confine: true,
      extraCssText: tooltipSize,
      valueFormatter: (v) =>
        typeof v === 'number' && Number.isFinite(v)
          ? formatNum(v, tickDigits(v))
          : String(v ?? ''),
    },
    grid: { left: 65, right: 24, top: 22, bottom: 40 },
    xAxis: {
      type: 'category',
      axisLine: { lineStyle: { color: '#2a3344' } },
      axisTick: { show: false },
      axisLabel: { color: '#7c889f', fontSize: 10 },
    },
    yAxis: {
      type: 'value',
      axisLabel: {
        color: '#7c889f',
        fontSize: 10,
        formatter: amountTick,
      },
      splitLine: { lineStyle: { color: '#232b3c', type: 'dashed' } },
    },
  } satisfies EChartsOption
  const hasEquityLedger = computed(() =>
    Boolean(report.value?.balanceCurve?.length),
  )
  const usesLedger = computed(
    () => page.value === 'dashboard' && hasEquityLedger.value,
  )
  const equityLabels = computed(() => ({
    equity: translate('结余'),
    deposit: translate('入金'),
    withdrawal: translate('出金'),
  }))

  const equityCurve = computed(() => equitySeries.value.map((point) => ({
    time: point.timestamp,
    balance: point.equity,
  })))
  const displayCurve = computed(() => equityCurve.value)
  const displayedBalance = computed(() => {
    if (page.value === 'dashboard' && report.value?.balance !== undefined) return report.value.balance
    if (page.value === 'analysis' && (splitStrategies.value || splitSymbols.value || splitAccounts.value)) return roundLedgerAmount(initial.value + stats.value.net)
    return equityCurve.value.at(-1)?.balance ?? initial.value
  })
  const twrGrowthLabel = computed(() =>
    translate(usesAccountLedger.value ? '余额时间加权收益率' : '已平仓收益率'),
  )
  const monthMatrix = computed(() => monthlyMatrix(activeTrades.value))

  /** 剔除起始后出入金的累计交易利润 */
  function twrProfitAmounts(
    periods: { equity: number; cashFlow: number }[],
  ): number[] {
    const startEquity = periods[0]?.equity ?? 0
    let cumCf = 0
    return periods.map((p, i) => {
      if (i > 0) cumCf += p.cashFlow
      return roundLedgerAmount(p.equity - startEquity - cumCf)
    })
  }

  function growthTooltipHtml(
    date: string,
    pct: number,
    profit: number | undefined,
    label = '收益',
  ) {
    const profitLine =
      profit === undefined
        ? ''
        : `<br/><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#35c99c;margin-right:6px"></span>${translate('利润金额 {value}', { value: `${profit > 0 ? '+' : ''}${money(profit)}` })}`
    return [
      `<div style="margin-bottom:4px">${format.encodeHTML(date)}</div>`,
      `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#7698ff;margin-right:6px"></span>${translate(label)} ${formatNum(pct)}%`,
      profitLine,
    ].join('')
  }

  function cashflowMarkers(
    axisMin: number,
    axisMax: number,
  ) {
    const deposits: { value: [number, number]; net: number; date: string }[] = []
    const withdrawals: typeof deposits = []
    equitySeries.value.forEach((point, index) => {
      const net = point.cashFlow
      const date = point.timestamp.slice(0, 10)
      if (net > 0) deposits.push({ value: [index, axisMin], net, date })
      else if (net < 0) withdrawals.push({ value: [index, axisMax], net, date })
    })
    return { deposits, withdrawals }
  }

  function balanceAxis(balances: readonly number[], start: number, paddingRatio = 0.08) {
    let low = start
    let high = start
    for (const balance of balances) {
      low = Math.min(low, balance)
      high = Math.max(high, balance)
    }
    const magnitude = Math.max(Math.abs(low), Math.abs(high))
    const floor = magnitude ? Math.min(1, magnitude * 0.01) : 1
    const padding = Math.max((high - low) * paddingRatio, floor, 1e-8)
    return { axisMin: low - padding, axisMax: high + padding }
  }

  function balanceTicks(min: number, max: number, compact = amountTick) {
    // In a narrow range, compact notation can make adjacent ticks look identical.
    return max - min < Math.max(Math.abs(min), Math.abs(max)) * 0.1
      ? (value: number) => formatNum(value, 8)
      : compact
  }

  const strategyColors = [
    '#7698ff',
    '#35c99c',
    '#f0b429',
    '#ed7180',
    '#c084fc',
    '#22d3ee',
    '#fb923c',
    '#a3e635',
    '#f472b6',
    '#38bdf8',
    '#2dd4bf',
    '#e879f9',
  ]

  /** 当前筛选结果里的每个策略、品种或账户一条线，数值都从同一起始资金单独累计。 */
  function splitSeriesOption(
    kind: 'growth' | 'balance' | 'drawdown',
    by: 'strategy' | 'symbol' | 'account',
  ): EChartsOption | null {
    const groups = new Map<string, typeof activeTrades.value>()
    for (const trade of activeTrades.value) {
      const groupName =
        by === 'account'
          ? (trade.sourceAccountName || '未分配')
          : by === 'symbol'
            ? (trade.symbol || '未知')
            : trade.strategy
      const list = groups.get(groupName)
      if (list) list.push(trade)
      else groups.set(groupName, [trade])
    }
    const picked =
      by === 'strategy'
        ? filters.value.strategies
        : by === 'symbol'
          ? filters.value.symbols
          : []
    const names = (
      picked.length
        ? picked
        : [...groups.keys()].sort((a, b) => a.localeCompare(b, 'zh'))
    ).filter((name) => groups.has(name))
    if (!names.length) return null
    const start = initial.value
    const lines = names.map((name, index) => {
      const trades = groups.get(name) ?? []
      const values = new Map<string, number>()
      if (kind === 'growth') {
        for (const period of computeTimeWeightedReturn(equitySeriesFromTrades(trades, start)).periods) {
          const day = period.timestamp.slice(0, 10)
          if (/^\d{4}-\d{2}-\d{2}$/.test(day)) values.set(day, round2((period.index - 1) * 100))
        }
      } else {
        for (const point of metrics(trades, start).curve) {
          values.set(point.time.slice(0, 10), kind === 'drawdown' ? -point.drawdown || 0 : point.balance)
        }
      }
      return {
        name: name === '未分配' ? translate(name) : name,
        color: strategyColors[index % strategyColors.length],
        values,
      }
    })
    const days = [
      ...new Set(lines.flatMap((line) => [...line.values.keys()])),
    ].sort()
    const fallback = kind === 'balance' ? start : 0
    let low = fallback
    let high = fallback
    const seriesData = lines.map((line) => {
      let last = fallback
      return days.map((day) => {
        const value = line.values.get(day)
        if (value !== undefined) last = value
        low = Math.min(low, last)
        high = Math.max(high, last)
        return last
      })
    })
    let yMin: number
    let yMax: number
    if (kind === 'drawdown') {
      const pad = low ? Math.max(Math.abs(low) * 0.06, 1e-8) : 1
      yMin = low - pad
      yMax = 0
    } else if (kind === 'balance') {
      // 各策略都从同一起始资金出发，差额通常远小于起始资金，按数据范围缩放才能分开。
      const { axisMin, axisMax } = balanceAxis([low, high], start, 0.12)
      yMin = axisMin
      yMax = axisMax
    } else {
      const pad = Math.max((high - low) * 0.08, 0.1)
      yMin = low - pad
      yMax = high + pad
    }
    return {
      ...base,
      legend: {
        type: 'scroll',
        top: 0,
        left: 8,
        right: 8,
        icon: 'circle',
        itemWidth: 8,
        itemHeight: 8,
        textStyle: { color: '#8b95a8', fontSize: 11 },
        pageIconColor: '#8b95a8',
        pageTextStyle: { color: '#8b95a8' },
      },
      grid: { ...base.grid, top: 42, right: 28 },
      tooltip: {
        ...base.tooltip,
        // 悬停时不接收鼠标，点击才能落到图表上并固定提示。
        enterable: false,
        extraCssText: tooltipSize + 'max-height:320px;overflow-y:auto;overscroll-behavior:contain;padding:0;',
        formatter: (params) => {
          const list = Array.isArray(params) ? params : [params]
          const first = list[0] as { name?: unknown } | undefined
          const date = format.encodeHTML(String(first?.name ?? ''))
          const rows = list.map((item) => {
            const raw = item?.value
            const value = typeof raw === 'number' ? raw : Number(raw ?? 0)
            const text =
              kind === 'growth' ? `${formatNum(value)}%` : money(value)
            const color =
              typeof item?.color === 'string' ? item.color : '#7698ff'
            const name = format.encodeHTML(String(item?.seriesName ?? ''))
            return `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${color};margin-right:6px"></span>${name} ${text}`
          })
          // 日期贴在滚动容器顶部，背景盖住内边距，滚上去的策略不会露在日期上面。
          return (
            `<div style="position:sticky;top:0;z-index:1;background:#20293a;padding:8px 12px 6px">${date}</div>` +
            `<div style="padding:2px 12px 8px">${rows.join('<br/>')}</div>`
          )
        },
      },
      xAxis: { ...base.xAxis, data: days },
      yAxis: {
        ...base.yAxis,
        min: yMin,
        max: yMax,
        axisLabel: {
          color: '#7c889f',
          fontSize: 10,
          formatter: kind === 'growth' ? compactPct : balanceTicks(yMin, yMax, compactMoney),
        },
      },
      series: lines.map((line, index) => ({
        name: line.name,
        type: 'line' as const,
        showSymbol: false,
        data: seriesData[index],
        lineStyle: { color: line.color, width: 2 },
        itemStyle: { color: line.color },
      })),
    }
  }

  const balanceOption = computed<EChartsOption>(() => {
    if (page.value === 'analysis' && (splitStrategies.value || splitSymbols.value || splitAccounts.value)) {
      const split = splitSeriesOption(
        drawdown.value
          ? 'drawdown'
          : performanceMode.value === 'growth'
            ? 'growth'
            : 'balance',
        splitAccounts.value ? 'account' : splitSymbols.value ? 'symbol' : 'strategy',
      )
      if (split) return split
    }
    // 回撤专图（图二）：0 在顶部，红色面积向下
    if (page.value === 'analysis' && drawdown.value) {
      const curve = stats.value.curve
      const times = curve.map((t) => t.time.slice(0, 10))
      const ddNeg = curve.map((t) => -t.drawdown || 0)
      const peaks = curve.map((t) => t.balance + t.drawdown)
      const minDd = ddNeg.reduce((min, value) => Math.min(min, value), 0)
      const pad = minDd ? Math.max(Math.abs(minDd) * 0.06, 1e-8) : 1
      return {
        ...base,
        grid: { ...base.grid, top: 22, right: 36 },
        tooltip: {
          ...base.tooltip,
          formatter: (params) => {
            const p = Array.isArray(params) ? params[0] : params
            const idx = typeof p?.dataIndex === 'number' ? p.dataIndex : -1
            const date = idx >= 0 ? times[idx] : String(p?.name ?? '')
            const amt =
              typeof p?.value === 'number' ? p.value : Number(p?.value ?? 0)
            const peak = idx >= 0 ? peaks[idx] : 0
            const pct =
              peak > 0 ? round2((Math.abs(amt) / peak) * 100) : 0
            return [
              `<div style="margin-bottom:4px">${format.encodeHTML(date)}</div>`,
              `<span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:#ed7180;margin-right:6px"></span>${translate('回撤 {amount} ({percent}%)', { amount: money(amt), percent: formatNum(pct) })}`,
            ].join('')
          },
        },
        xAxis: { ...base.xAxis, data: times },
        yAxis: {
          ...base.yAxis,
          min: minDd - pad,
          max: 0,
          axisLabel: {
            color: '#7c889f',
            fontSize: 10,
            formatter: compactMoney,
          },
        },
        series: [
          {
            name: translate('回撤'),
            type: 'line',
            showSymbol: false,
            data: ddNeg,
            lineStyle: { color: '#ed7180', width: 2 },
            areaStyle: {
              origin: 'end',
              color: {
                type: 'linear',
                x: 0,
                y: 0,
                x2: 0,
                y2: 1,
                colorStops: [
                  { offset: 0, color: '#ed718066' },
                  { offset: 1, color: '#ed718012' },
                ],
              },
            },
          },
        ],
      }
    }

    // 分析页成长：与总览收益曲线同能力（利润金额 tooltip）+ 趋势线
    if (page.value === 'analysis' && performanceMode.value === 'growth') {
      const periods = twrResult.value.periods
      const times = periods.map((t) => t.timestamp.slice(0, 10))
      const growth = periods.map((t) => round2((t.index - 1) * 100))
      const profits = twrProfitAmounts(periods)
      const growthLabel = translate('成长')
      const n = growth.length
      const trend =
        n > 1
          ? growth.map((_, i) => round2((growth[n - 1] * i) / (n - 1)))
          : growth
      return {
        ...base,
        grid: { ...base.grid, right: 48 },
        tooltip: {
          ...base.tooltip,
          formatter: (params) => {
            const list = Array.isArray(params) ? params : [params]
            const p =
              list.find((x) => x.seriesName === growthLabel) ?? list[0]
            const idx = typeof p?.dataIndex === 'number' ? p.dataIndex : -1
            const pct =
              typeof p?.value === 'number' ? p.value : Number(p?.value ?? 0)
            return growthTooltipHtml(
              idx >= 0 ? times[idx] : String(p?.name ?? ''),
              pct,
              idx >= 0 ? profits[idx] : undefined,
              '成长',
            )
          },
        },
        xAxis: { ...base.xAxis, data: times },
        yAxis: {
          ...base.yAxis,
          axisLabel: {
            color: '#7c889f',
            fontSize: 10,
            formatter: compactPct,
          },
        },
        series: [
          {
            name: growthLabel,
            type: 'line',
            showSymbol: false,
            data: growth,
            lineStyle: { color: '#7698ff', width: 2 },
            areaStyle: {
              color: {
                type: 'linear',
                x: 0,
                y: 0,
                x2: 0,
                y2: 1,
                colorStops: [
                  { offset: 0, color: '#587cff44' },
                  { offset: 1, color: '#587cff02' },
                ],
              },
            },
          },
          {
            name: translate('趋势'),
            type: 'line',
            showSymbol: false,
            data: trend,
            lineStyle: { color: '#56617b', width: 1, type: 'dashed' },
            tooltip: { show: false },
          },
        ],
      }
    }

    // 结余：与总览净值曲线同能力（起始靠左、出入金节点）
    const curve = equityCurve.value
    const times = curve.map((t) => t.time.slice(0, 10))
    const balances = curve.map((t) => t.balance)
    const start = curve[0]?.balance ?? initial.value
    const { axisMin, axisMax } = balanceAxis(balances, start)
    const { deposits, withdrawals } = cashflowMarkers(axisMin, axisMax)
    const { equity, deposit, withdrawal } = equityLabels.value

    return {
      ...base,
      grid: { ...base.grid, top: 22, right: 36 },
      tooltip: {
        ...base.tooltip,
        formatter: (params) => {
          const list = Array.isArray(params) ? params : [params]
          const p =
            list.find(
              (x) => x.seriesName === deposit || x.seriesName === withdrawal,
            ) ??
            list.find((x) => x.seriesName === equity) ??
            list[0]
          const idx = typeof p?.dataIndex === 'number' ? p.dataIndex : -1
          const date = idx >= 0 ? times[idx] : String(p?.name ?? '')
          if (p?.seriesName === deposit || p?.seriesName === withdrawal) {
            const raw = p.data as { net?: number; date?: string } | undefined
            const net = Number(raw?.net ?? 0)
            return `${format.encodeHTML(raw?.date ?? date)}<br/>${p.seriesName} ${money(Math.abs(net))}`
          }
          const bal =
            typeof p?.value === 'number' ? p.value : Number(p?.value ?? 0)
          return `${format.encodeHTML(date)}<br/>${translate('余额 {value}', { value: money(bal) })}`
        },
      },
      xAxis: {
        ...base.xAxis,
        data: times,
      },
      yAxis: {
        ...base.yAxis,
        min: axisMin,
        max: axisMax,
        axisLabel: { ...base.yAxis.axisLabel, formatter: balanceTicks(axisMin, axisMax) },
      },
      series: [
        {
          name: equity,
          type: 'line',
          showSymbol: false,
          data: balances,
          lineStyle: { color: '#7698ff', width: 2 },
          areaStyle: {
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: '#587cff44' },
                { offset: 1, color: '#587cff02' },
              ],
            },
          },
          markLine: {
            symbol: 'none',
            label: {
              formatter: translate('起始'),
              color: '#7c889f',
              position: 'insideStartTop',
              distance: 8,
            },
            lineStyle: { color: '#56617b', type: 'dashed' },
            data: [{ yAxis: start }],
          },
        },
        {
          name: deposit,
          type: 'scatter',
          data: deposits,
          symbol: 'triangle',
          symbolSize: 11,
          itemStyle: { color: '#35c99c' },
          z: 10,
          tooltip: { trigger: 'item' },
        },
        {
          name: withdrawal,
          type: 'scatter',
          data: withdrawals,
          symbol: 'triangle',
          symbolSize: 11,
          symbolRotate: 180,
          itemStyle: { color: '#ed7180' },
          z: 10,
          tooltip: { trigger: 'item' },
        },
      ],
    }
  })
  function bars(items: GroupValue[], horizontal = false): EChartsOption {
    const data = items.map((x) => {
      const value = x.value
      return {
        value,
        itemStyle: {
          color: value >= 0 ? '#35c99c' : '#ed7180',
          borderRadius: horizontal ? [0, 3, 3, 0] : [3, 3, 0, 0],
        },
      }
    })
    return {
      ...base,
      grid: { left: horizontal ? 85 : 55, right: 18, top: 15, bottom: 32 },
      xAxis: horizontal
        ? { ...base.yAxis }
        : { ...base.xAxis, data: items.map((x) => x.name) },
      yAxis: horizontal
        ? {
            ...base.xAxis,
            type: 'category',
            data: items.map((x) => x.name),
            inverse: true,
          }
        : { ...base.yAxis },
      series: [
        {
          type: 'bar',
          barMaxWidth: 28,
          data,
        },
      ],
    }
  }
  const months = computed(() =>
    group(activeTrades.value, (t) => t.time.slice(0, 7)),
  )
  const monthlyOption = computed(() => bars(months.value))
  const symbolOption = computed(() =>
    bars(
      group(activeTrades.value, (t) => t.symbol).sort(
        (a, b) => b.value - a.value,
      ),
      true,
    ),
  )

  /** 账户收益曲线（TWR %） */
  const returnOption = computed<EChartsOption>(() => {
    const periods = twrResult.value.periods
    const times = periods.map((t) => t.timestamp.slice(0, 10))
    const growth = periods.map((t) => round2((t.index - 1) * 100))
    const profits = twrProfitAmounts(periods)
    return {
      ...base,
      tooltip: {
        ...base.tooltip,
        formatter: (params) => {
          const p = Array.isArray(params) ? params[0] : params
          const idx = typeof p?.dataIndex === 'number' ? p.dataIndex : -1
          const pct =
            typeof p?.value === 'number' ? p.value : Number(p?.value ?? 0)
          return growthTooltipHtml(
            idx >= 0 ? times[idx] : String(p?.name ?? ''),
            pct,
            idx >= 0 ? profits[idx] : undefined,
            '收益',
          )
        },
      },
      xAxis: { ...base.xAxis, data: times },
      yAxis: {
        ...base.yAxis,
        axisLabel: {
          color: '#7c889f',
          fontSize: 10,
          formatter: compactPct,
        },
      },
      series: [
        {
          name: translate('收益'),
          type: 'line',
          showSymbol: false,
          data: growth,
          lineStyle: { color: '#7698ff', width: 2 },
          areaStyle: {
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: '#587cff44' },
                { offset: 1, color: '#587cff02' },
              ],
            },
          },
        },
      ],
    }
  })

  /** 账户净值曲线（不含回撤）+ 出入金节点 */
  const equityCleanOption = computed<EChartsOption>(() => {
    const curve = equityCurve.value
    const times = curve.map((t) => t.time.slice(0, 10))
    const balances = curve.map((t) => t.balance)
    const start = curve[0]?.balance ?? initial.value
    const { axisMin, axisMax } = balanceAxis(balances, start)
    const { deposits, withdrawals } = cashflowMarkers(axisMin, axisMax)
    const { equity, deposit, withdrawal } = equityLabels.value

    return {
      ...base,
      grid: { ...base.grid, right: 36 },
      tooltip: {
        ...base.tooltip,
        formatter: (params) => {
          const list = Array.isArray(params) ? params : [params]
          const p =
            list.find((x) => x.seriesName === deposit || x.seriesName === withdrawal) ??
            list.find((x) => x.seriesName === equity) ??
            list[0]
          const idx = typeof p?.dataIndex === 'number' ? p.dataIndex : -1
          const date = idx >= 0 ? times[idx] : String(p?.name ?? '')
          if (p?.seriesName === deposit || p?.seriesName === withdrawal) {
            const raw = p.data as { net?: number; date?: string } | undefined
            const net = Number(raw?.net ?? 0)
            return `${format.encodeHTML(raw?.date ?? date)}<br/>${p.seriesName} ${money(Math.abs(net))}`
          }
          const bal =
            typeof p?.value === 'number' ? p.value : Number(p?.value ?? 0)
          return `${format.encodeHTML(date)}<br/>${translate('余额 {value}', { value: money(bal) })}`
        },
      },
      xAxis: {
        ...base.xAxis,
        data: times,
      },
      yAxis: {
        ...base.yAxis,
        min: axisMin,
        max: axisMax,
        axisLabel: { ...base.yAxis.axisLabel, formatter: balanceTicks(axisMin, axisMax) },
      },
      series: [
        {
          name: equity,
          type: 'line',
          showSymbol: false,
          data: balances,
          lineStyle: { color: '#7698ff', width: 2 },
          areaStyle: {
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: '#587cff44' },
                { offset: 1, color: '#587cff02' },
              ],
            },
          },
          markLine: {
            symbol: 'none',
            label: {
              formatter: translate('起始'),
              color: '#7c889f',
              position: 'insideStartTop',
              distance: 8,
            },
            lineStyle: { color: '#56617b', type: 'dashed' },
            data: [{ yAxis: start }],
          },
        },
        {
          name: deposit,
          type: 'scatter',
          data: deposits,
          symbol: 'triangle',
          symbolSize: 11,
          itemStyle: { color: '#35c99c' },
          z: 10,
          tooltip: { trigger: 'item' },
        },
        {
          name: withdrawal,
          type: 'scatter',
          data: withdrawals,
          symbol: 'triangle',
          symbolSize: 11,
          symbolRotate: 180,
          itemStyle: { color: '#ed7180' },
          z: 10,
          tooltip: { trigger: 'item' },
        },
      ],
    }
  })

  /** 通用占比环形图；tooltip 显示交易次数 */
  function buildSharePieOption(
    extractor: (trade: (typeof activeTrades.value)[number]) => string,
    centerUnitLabel: string,
  ): EChartsOption {
    const counts = new Map<string, number>()
    for (const t of activeTrades.value) {
      const label = extractor(t)
      counts.set(label, (counts.get(label) || 0) + 1)
    }
    const rows = [...counts]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count)
    const total = rows.reduce((a, r) => a + r.count, 0) || 1
    const palette = [
      '#7698ff',
      '#35c99c',
      '#ed7180',
      '#f0b429',
      '#a78bfa',
      '#38bdf8',
      '#fb7185',
      '#4ade80',
      '#f97316',
      '#94a3b8',
    ]
    return {
      tooltip: {
        ...base.tooltip,
        trigger: 'item',
        formatter: (params) => {
          const p = Array.isArray(params) ? params[0] : params
          const count = Number(p?.value ?? 0)
          const pct = total ? (count / total) * 100 : 0
          return `${format.encodeHTML(p?.name ?? '')}<br/>${translate('占比 {percent}%', { percent: formatNum(pct) })}<br/>${translate('交易次数 {count}', { count })}`
        },
      },
      legend: {
        type: 'scroll',
        bottom: 4,
        textStyle: { color: '#8792a8', fontSize: 10 },
      },
      series: [
        {
          type: 'pie',
          radius: ['52%', '72%'],
          center: ['50%', '42%'],
          label: { show: false },
          data: rows.map((r, i) => ({
            name: r.name,
            value: r.count,
            itemStyle: { color: palette[i % palette.length] },
          })),
        },
      ],
      graphic: [
        {
          type: 'text',
          left: 'center',
          top: '34%',
          style: {
            text: compactNum(rows.length, 0, 1000),
            fontSize: 26,
            fontWeight: 600,
            fill: '#edf1fa',
          },
        },
        {
          type: 'text',
          left: 'center',
          top: '48%',
          style: { text: translate(centerUnitLabel), fontSize: 12, fill: '#8792a8' },
        },
      ],
    }
  }

  /** 通用多空交易分布（蝴蝶图） */
  function buildSideButterflyOption(
    extractor: (trade: (typeof activeTrades.value)[number]) => string,
    leftMargin: number,
    maxRows = 12,
  ): EChartsOption {
    const map = new Map<string, { buy: number; sell: number }>()
    for (const t of activeTrades.value) {
      const label = extractor(t)
      const row = map.get(label) || { buy: 0, sell: 0 }
      if (t.direction === 'buy') row.buy++
      else row.sell++
      map.set(label, row)
    }
    const rows = [...map]
      .map(([name, v]) => ({ name, ...v, total: v.buy + v.sell }))
      .sort((a, b) => b.total - a.total)
      .slice(0, maxRows)
    const names = rows.map((r) => r.name)
    const shortLabel = translate('空单')
    const longLabel = translate('多单')
    return {
      ...base,
      legend: {
        data: [shortLabel, longLabel],
        top: 0,
        textStyle: { color: '#8792a8' },
      },
      grid: { left: leftMargin, right: 28, top: 36, bottom: 28 },
      tooltip: {
        ...base.tooltip,
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        formatter: (params) => {
          const list = Array.isArray(params) ? params : [params]
          const name = format.encodeHTML(String(list[0]?.name ?? ''))
          const sell = Math.abs(Number(list.find((p) => p.seriesName === shortLabel)?.value ?? 0))
          const buy = Number(list.find((p) => p.seriesName === longLabel)?.value ?? 0)
          return `${name}<br/>${shortLabel} ${sell}<br/>${longLabel} ${buy}`
        },
      },
      xAxis: {
        type: 'value',
        minInterval: 1,
        axisLabel: {
          color: '#7c889f',
          fontSize: 10,
          formatter: (v: number) => compactNum(Math.abs(v), 0, 1000),
        },
        splitLine: { lineStyle: { color: '#232b3c', type: 'dashed' } },
      },
      yAxis: {
        type: 'category',
        data: names,
        inverse: true,
        axisLabel: {
          color: '#7c889f',
          fontSize: 10,
          width: Math.max(56, leftMargin - 14),
          overflow: 'truncate',
          ellipsis: '…',
        },
        axisTick: { show: false },
        axisLine: { lineStyle: { color: '#2a3344' } },
      },
      series: [
        {
          name: shortLabel,
          type: 'bar',
          stack: 'side',
          barMaxWidth: 14,
          data: rows.map((r) => -r.sell),
          itemStyle: {
            color: {
              type: 'linear',
              x: 1,
              y: 0,
              x2: 0,
              y2: 0,
              colorStops: [
                { offset: 0, color: '#ed7180' },
                { offset: 1, color: '#ed718055' },
              ],
            },
            borderRadius: [3, 0, 0, 3],
          },
        },
        {
          name: longLabel,
          type: 'bar',
          stack: 'side',
          barMaxWidth: 14,
          data: rows.map((r) => r.buy),
          itemStyle: {
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 1,
              y2: 0,
              colorStops: [
                { offset: 0, color: '#35c99c55' },
                { offset: 1, color: '#35c99c' },
              ],
            },
            borderRadius: [0, 3, 3, 0],
          },
        },
      ],
    }
  }

  /** 品种分布百分比；tooltip 显示交易次数 */
  const symbolShareOption = computed<EChartsOption>(() =>
    buildSharePieOption((t) => t.symbol, '交易品种'),
  )

  /** 各品种多空交易分布（蝴蝶图） */
  const symbolSideOption = computed<EChartsOption>(() =>
    buildSideButterflyOption((t) => t.symbol, 78, 14),
  )
  const { corrMatrix, corrPending, corrFilterFacets } = useCorrelationMatrix(state, resolved, resolvedOpen)
  const openingCoverage = computed(() => corrMatrix.value?.view === 'opening' ? corrMatrix.value.coverage : null)
  const unavailableCorrelation = computed(() => {
    const result = corrMatrix.value
    if (result?.view !== 'pnl' || result.names.length < 2) return null
    let count = 0
    for (const [x, y, value, samples] of result.data) {
      if (x >= y) continue
      if (value !== null) return null
      count = Math.max(count, samples)
    }
    return { count, minimum: result.options.minimumSamples }
  })
  const corrLabels = computed(() => {
    const matrix = corrMatrix.value
    return matrix?.names.map((name) => {
      if ((matrix.grouping === 'strategy' || matrix.grouping === 'account') && name === '未分配') return translate(name)
      if (matrix.grouping === 'strategySymbol') {
        const [strategy, symbol]: [string, string] = JSON.parse(name)
        return `${strategy === '未分配' ? translate(strategy) : strategy} · ${symbol}`
      }
      if (matrix.grouping === 'accountStrategy') {
        const [accountName, strategy]: [string, string] = JSON.parse(name)
        return `${accountName === '未分配' ? translate(accountName) : accountName} · ${strategy === '未分配' ? translate(strategy) : strategy}`
      }
      return name
    }) ?? []
  })

  const corrLayout = computed(() => correlationLayout(corrLabels.value))

  const corrCellIndices = computed(() => {
    const result = corrMatrix.value
    if (!result) return new Uint32Array()
    const n = result.names.length
    const indices = new Uint32Array(n * n)
    for (const [index, cell] of result.data.entries()) {
      const x = Array.isArray(cell) ? cell[0] : cell.x
      const y = Array.isArray(cell) ? cell[1] : cell.y
      indices[y * n + x] = index + 1
    }
    return indices
  })

  function createCorrOption(viewport: CorrelationViewport): EChartsOption {
    const c = corrMatrix.value
    if (!c) return {}
    const layout = corrLayout.value
    const names = corrLabels.value
    const { rowStart, rowCount, columnStart, columnCount, labelLeft, labelBottom } = viewport
    const indices = corrCellIndices.value
    const cellIndex = (x: number, y: number) => indices[(y + rowStart) * layout.n + x + columnStart] - 1
    const percentage = c.view === 'opening' || c.options.method === 'direction'
    const cellDigits = percentage ? 1 : 2
    const display = (value: number, digits: number) => percentage ? `${formatNum(value * 100, digits)}%` : formatNum(value, digits)
    const cellData = (x: number, y: number, value: number | null, samples: number) => ({
      value: [x, y, value ?? 0, samples, value === null ? 0 : 1],
      ...(value === null ? { itemStyle: { color: '#1b2635' } } : {}),
    })
    const data: ReturnType<typeof cellData>[] = []
    for (let y = 0; y < rowCount; y++) {
      for (let x = 0; x < columnCount; x++) {
        const cell = c.data[cellIndex(x, y)]
        if (Array.isArray(cell)) data.push(cellData(x, y, cell[2], cell[3]))
        else if (cell) data.push(cellData(x, y, cell.value, cell.active))
      }
    }
    return {
      ...base,
      animation: false,
      tooltip: {
        ...base.tooltip,
        trigger: 'item',
        position: 'top',
        formatter: (params) => {
          const item = Array.isArray(params) ? params[0] : params
          if (!item) return ''
          const [x, y, value, samples, available] = heatmapValues(item.value)
          const gx = x + columnStart
          const gy = y + rowStart
          if (gx === gy) {
            return [
              `${format.encodeHTML(names[gx])} · —`,
              translate('同一分组，不参与相关性计算'),
            ].join('<br/>')
          }
          const label = `${format.encodeHTML(names[gx])} / ${format.encodeHTML(names[gy])}`
          const lines = [`${label} · ${available ? display(value, cellDigits + 1) : '—'}`]
          if (c.view === 'opening') {
            const cell = c.data[cellIndex(x, y)]
            if (!cell) return lines[0]
            lines.push(translate('匹配窗口 {matching} / 活跃并集 {active}', { matching: cell.matching, active: cell.active }))
            lines.push(translate('两组活跃窗口 {left} / {right}', { left: cell.left, right: cell.right }))
            if (!cell.sharedDateRange) {
              lines.push(translate('两组缺少重合的已知开仓日期范围'))
            } else if (!available) {
              lines.push(translate('每组至少需要 {count} 个活跃窗口', { count: c.options.minimumWindows }))
            }
          } else {
            const { method, period, minimumSamples } = c.options
            const sampleLabel = method === 'direction' ? '盈亏方向可比周期 {count} 个' : {
              day: '共同交易日 {count} 天',
              week: '共同交易周 {count} 个',
              month: '共同交易月 {count} 个',
            }[period]
            lines.push(translate(sampleLabel, { count: samples }))
            if (method === 'direction' && available) {
              const same = Math.round(value * samples)
              lines.push(translate('同盈同亏 {same} 个，一盈一亏 {opposite} 个', { same, opposite: samples - same }))
            }
            if (samples < minimumSamples) {
              lines.push(translate(method === 'direction' ? '至少需要 {count} 个可比周期' : '至少需要 {count} 个共同周期', { count: minimumSamples }))
            } else if (!available) {
              lines.push(translate('至少一组的净盈亏无波动'))
            } else if (samples < exploratorySampleThreshold) {
              lines.push(translate('样本较少，仅供探索'))
            }
          }
          return lines.join('<br/>')
        },
      },
      grid: {
        left: labelLeft,
        top: 24,
        width: columnCount * layout.cell,
        height: rowCount * layout.cell,
      },
      xAxis: {
        ...base.xAxis,
        data: names.slice(columnStart, columnStart + columnCount),
        axisLabel: {
          rotate: layout.rotate,
          color: '#8792a8',
          fontSize: layout.axisFontSize,
          interval: 0,
          hideOverlap: false,
          width: labelBottom,
          overflow: 'truncate',
          ellipsis: '…',
        },
      },
      yAxis: {
        type: 'category',
        data: names.slice(rowStart, rowStart + rowCount),
        inverse: true,
        axisLabel: {
          color: '#8792a8',
          fontSize: layout.axisFontSize,
          width: Math.max(0, labelLeft - 16),
          overflow: 'truncate',
          ellipsis: '…',
        },
        axisTick: { show: false },
      },
      visualMap: {
        dimension: 2,
        min: percentage ? 0 : -1,
        max: 1,
        calculable: true,
        orient: 'horizontal',
        left: 'center',
        bottom: 8,
        formatter: (value: unknown) => display(Number(value), cellDigits),
        inRange: { color: percentage ? ['#222c41', '#35c99c'] : ['#ed7180', '#222c41', '#35c99c'] },
        textStyle: { color: '#8792a8' },
      },
      series: [
        {
          type: 'heatmap',
          progressive: 300,
          progressiveThreshold: 1000,
          data,
          label: {
            show: true,
            formatter: (p) => {
              const [, , coefficient, , available] = heatmapValues(p.value)
              return available ? display(coefficient, cellDigits) : '—'
            },
            color: '#eef2fa',
            fontSize: layout.cellFontSize,
          },
          itemStyle: {
            borderWidth: 1,
            borderColor: '#171d2b',
          },
        },
      ],
    }
  }
  return {
    usesLedger,
    hasEquityLedger,
    displayCurve,
    equityCurve,
    displayedBalance,
    balanceOption,
    returnOption,
    equityCleanOption,
    symbolShareOption,
    symbolSideOption,
    twrGrowthLabel,
    twrMonthMatrix,
    monthMatrix,
    months,
    monthlyOption,
    symbolOption,
    createCorrOption,
    corrLayout,
    corrPending,
    corrFilterFacets,
    openingCoverage,
    unavailableCorrelation,
  }
}

function heatmapValues(value: unknown): [number, number, number, number, number] {
  if (
    Array.isArray(value) &&
    value.length === 5 &&
    value.every((v) => typeof v === 'number')
  )
    return [value[0], value[1], value[2], value[3], value[4]]
  return [0, 0, 0, 0, 0]
}
