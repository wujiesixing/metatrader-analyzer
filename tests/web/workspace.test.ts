import { wireRoster } from './bridgeFixtures.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { effectScope, nextTick, ref } from 'vue'
import type { StorageAdapter, Trade } from '../../src/types/trading.ts'
import { createTradeWorkspace } from '../../src/composables/useTradeWorkspace.ts'
import { compareNullableNumber, compareText, createTableSort } from '../../src/composables/useTableSort.ts'
import { createPwaInstallState, isIosSafariBrowser, isStandaloneDisplay, type BeforeInstallPromptEvent } from '../../src/composables/usePwaInstall.ts'
import { pageToPath, parsePageFromPath } from '../../src/lib/router.ts'
import { correlationLayout, correlationViewport } from '../../src/lib/analytics/correlationViewport.ts'
import { visibleLineIndices } from '../../src/lib/analytics/splitTooltip.ts'
import { parseRows } from '../../src/lib/reports/importer.ts'
import { language, setLanguage, translate } from '../../src/i18n.ts'

function setup() {
  const values = new Map<string, string>(),
    scope = effectScope()
  const storage: StorageAdapter = {
    getItem: (key) => values.get(key) || null,
    setItem: (key, value) => values.set(key, value),
  }
  const workspace = scope.run(() =>
    createTradeWorkspace({ storage, confirm: () => true }),
  )
  assert.ok(workspace)
  return { workspace, scope, values, storage }
}

test('账户品种规则同时处理历史和持仓，候选项始终取原名，未命中和交易数值保持原样', async (t) => {
  const { workspace: w, scope } = setup()
  t.after(() => scope.stop())
  const { trades, report } = parseRows([
    ['时间', '品种', '类型', '利润'],
    ['2026.01.02', 'XAUUSD.m', 'buy', 10],
    ['2026.01.03', 'EURUSD', 'sell', -5],
  ])
  w.trades.value = trades
  w.report.value = { ...report, openPositions: [
    { ...trades[0], symbol: 'GOLD', openTime: trades[0].time, openingCost: 0 },
  ] }
  w.navigateTo('symbols')
  w.rulePrefixes.value = ['XAUUSD.']
  w.ruleExactMatches.value = ['GOLD']
  w.ruleName.value = 'XAUUSD'
  await w.addRule([w.activeAccountId.value])
  assert.deepEqual(w.symbols.value, ['EURUSD', 'XAUUSD'])
  assert.equal(w.resolvedOpen.value[0].symbol, 'XAUUSD')
  assert.equal(w.resolvedOpen.value[0].originalSymbol, 'GOLD')
  assert.equal(w.report.value.openPositions[0].symbol, 'GOLD')
  assert.deepEqual(w.resolved.value.map((trade) => trade.net), trades.map((trade) => trade.net))
  w.ruleTargets.value = [w.activeAccountId.value]
  assert.deepEqual(w.ruleValueCounts.value.map((row) => row.value).sort(), ['EURUSD', 'GOLD', 'XAUUSD.m'])
  await w.removeRule(w.ruleTables.value.current[0])
  assert.deepEqual(w.symbols.value, ['EURUSD', 'XAUUSD.m'])
  assert.equal(w.resolvedOpen.value[0].symbol, 'GOLD')
})

test('前缀、后缀和精确匹配分别判断，命中任一项即可，编辑后保留同层规则顺序', async (t) => {
  const { workspace: w, scope } = setup()
  t.after(() => scope.stop())
  const trade = (comment: string, i: number): Trade => ({
    id: String(i), time: '2026-01-02T12:00:00', symbol: 'EURUSD', direction: 'buy', volume: 1,
    commission: 0, swap: 0, profit: 1, net: 1, magic: '', strategy: '原始', comment,
  })
  w.trades.value = ['EA_FIXED', 'BTC_FIXED', '_FIXED_EXTRA', 'x_fixed', '止盈组', '', 'EA_NEW'].map(trade)
  const { report } = parseRows([['时间', '品种', '类型', '利润'], ['2026.01.02', 'EURUSD', 'buy', 1]])
  w.report.value = { ...report, openPositions: [{ ...trade('OPEN_FIXED', 8), openTime: '2026-01-02T12:00:00', openingCost: 0 }] }
  w.ruleName.value = '固定'
  w.ruleSuffixes.value = ['_FIXED', '_FIXED', '组', '']
  await w.addRule([w.activeAccountId.value])
  assert.deepEqual(w.rules.value, [{ name: '固定', suffixes: ['_FIXED', '组'] }])
  assert.equal(w.resolvedOpen.value[0].strategy, '固定')
  w.ruleTargets.value = [w.activeAccountId.value]
  assert.ok(w.ruleValueCounts.value.some((item) => item.value === 'OPEN_FIXED'))
  assert.ok(w.claimedPatterns('suffixes').has('_FIXED'))
  assert.ok(!w.claimedPatterns('prefixes').has('_FIXED'))
  w.ruleName.value = '系列'
  w.rulePrefixes.value = ['EA_']
  await w.addRule([w.activeAccountId.value])
  const assigned = () => w.resolved.value.map((item) => item.strategy)
  assert.deepEqual(assigned(), ['固定', '固定', '原始', '原始', '固定', '原始', '系列'])
  w.ruleName.value = '系列'
  w.ruleSuffixes.value = ['_NEW']
  await w.addRule([w.activeAccountId.value])
  assert.deepEqual(w.rules.value[1], { name: '系列', prefixes: ['EA_'] })
  w.cancelEditRule()
  w.openRuleEditor(w.ruleTables.value.current[0])
  assert.deepEqual(w.rulePrefixes.value, [])
  assert.deepEqual(w.ruleSuffixes.value, ['_FIXED', '组'])
  assert.equal(w.claimedPatterns('suffixes').size, 0)
  w.ruleName.value = '组合'
  w.rulePrefixes.value = ['止盈']
  w.ruleSuffixes.value = ['_FIXED']
  w.ruleExactMatches.value = [' _FIXED_EXTRA ', '_FIXED_EXTRA', '']
  await w.addRule([w.activeAccountId.value])
  assert.deepEqual(assigned(), ['组合', '组合', '组合', '原始', '组合', '原始', '系列'])
  assert.equal(w.ruleLabel(w.rules.value[0]), '前缀「止盈」 · 后缀「_FIXED」 · _FIXED_EXTRA')
  assert.equal(w.trades.value[0].strategy, '原始')
  w.openRuleEditor(w.ruleTables.value.current[0])
  assert.deepEqual(w.ruleSuffixes.value, ['_FIXED'])
  assert.deepEqual(w.ruleExactMatches.value, ['_FIXED_EXTRA'])
  assert.equal(w.claimedPatterns('exactMatches').size, 0)
  w.cancelEditRule()
  assert.deepEqual(w.ruleSuffixes.value, [])
  assert.deepEqual(w.rulePrefixes.value, [])
  assert.deepEqual(w.ruleExactMatches.value, [])
  w.ruleTargets.value = [w.activeAccountId.value]
  assert.ok(w.claimedPatterns('exactMatches').has('_FIXED_EXTRA'))

  w.trades.value = ['BOT_1', 'BOT_10', 'ABOT_1', 'bot_1', ' BOT_1 '].map(trade)
  w.ruleName.value = '完整'
  w.ruleExactMatches.value = ['BOT_1', 'OPEN_FIXED']
  await w.addRule([w.activeAccountId.value])
  assert.deepEqual(assigned(), ['完整', '原始', '原始', '原始', '完整'])
  assert.equal(w.resolvedOpen.value[0].strategy, '组合', '精确匹配不抢先前的规则')
  await w.removeRule(w.ruleTables.value.current[0])
  assert.equal(w.resolvedOpen.value[0].strategy, '完整')
  assert.deepEqual(w.rules.value[1], { name: '完整', exactMatches: ['BOT_1', 'OPEN_FIXED'] })
})

test('前后缀的首尾和连续空格在保存、编辑和实际归类时有效，空串无效', async (t) => {
  const { workspace: w, scope } = setup()
  t.after(() => scope.stop())
  const comments = ['EA X', 'EAX', 'Y END', 'YEND', ' EA', 'B ', 'A  B', 'A B', 'X', '']
  const { trades } = parseRows([
    ['时间', '持仓', '品种', '类型', '利润', '备注'],
    ...comments.map((comment, i) => ['2025.01.01 10:00:00', i + 1, 'EURUSD', 'buy', 1, comment]),
  ])
  assert.deepEqual(trades.map((trade) => trade.comment), comments)
  w.trades.value = trades
  w.ruleTargets.value = ['global']
  w.rulePrefixes.value = ['EA ', 'A  ', ' ', 'EA ', '']
  w.ruleSuffixes.value = [' END', ' ']
  assert.equal(w.ruleName.value, 'EA')
  await w.addRule()
  w.openRuleEditor(w.ruleTables.value.current[0])
  assert.deepEqual(w.rulePrefixes.value, ['EA ', 'A  ', ' '])
  assert.deepEqual(w.ruleSuffixes.value, [' END', ' '])
  w.ruleName.value = '有空格'
  await w.addRule()
  assert.deepEqual(w.resolved.value.filter((trade) => trade.strategy === '有空格').map((trade) => trade.comment),
    ['EA X', 'Y END', ' EA', 'B ', 'A  B'])
})

test('策略新建默认全局，清空归属不能保存，重名保留草稿，保存、重置和删除后恢复全局', async (t) => {
  const { workspace: w, scope } = setup()
  t.after(() => scope.stop())
  assert.deepEqual(w.ruleTargets.value, ['global'])
  w.ruleTargets.value = []
  w.ruleName.value = '黄金'
  w.rulePrefixes.value = ['AU_']
  await w.addRule()
  assert.deepEqual(w.globalRules.value, [])
  w.ruleTargets.value = ['global']
  await w.addRule()
  assert.deepEqual(w.ruleTargets.value, ['global'])
  assert.equal(w.ruleName.value, '')
  w.ruleName.value = '黄金'
  w.ruleSuffixes.value = ['_USD']
  await w.addRule()
  assert.match(w.ruleError.value, /同名/)
  assert.deepEqual(w.ruleTargets.value, ['global'])
  assert.deepEqual(w.ruleSuffixes.value, ['_USD'])
  w.cancelEditRule()
  assert.equal(w.ruleError.value, '')
  assert.deepEqual(w.ruleTargets.value, ['global'])
  assert.deepEqual(w.ruleSuffixes.value, [])
  w.openRuleEditor(w.ruleTables.value.current[0])
  assert.deepEqual(w.ruleTargets.value, ['global'])
  assert.deepEqual(w.rulePrefixes.value, ['AU_'])
  w.ruleName.value = '黄金系列'
  await w.addRule()
  assert.deepEqual(w.globalRules.value, [{ name: '黄金系列', prefixes: ['AU_'] }])
  assert.equal(w.originalRule.value, undefined)
  w.openRuleEditor(w.ruleTables.value.current[0])
  await w.removeRule(w.ruleTables.value.current[0])
  assert.equal(w.originalRule.value, undefined)
  assert.deepEqual(w.ruleTargets.value, ['global'])
})

test('汇总数字按语言缩写，并保留可查看的完整金额', (t) => {
  const { workspace: w, scope } = setup()
  const previousLanguage = language.value
  t.after(() => {
    setLanguage(previousLanguage)
    scope.stop()
  })
  w.currency.value = 'USD'
  setLanguage('zh')
  assert.equal(w.compactSigned(535.32), '+$535.32')
  assert.equal(w.compactMoney(222386.57), '$22.24万')
  assert.equal(w.money(222386.57), 'US$222,386.57')
  assert.equal(w.compactMoney(0.00000123), '$0.00000123')
  assert.equal(w.compactCount(1474), '1,474')
  assert.equal(w.compactPct(123456), '12.35万%')
  assert.equal(w.compactNum(undefined), '—')
  assert.match(w.compactMoney(1.234e24), /1\.234E24/)

  setLanguage('en')
  assert.equal(w.compactMoney(-222386.57), '-$222.4K')
  assert.equal(w.compactNum(2200000), '2.2M')
  assert.equal(w.compactCount(12345), '12.35K')
  assert.equal(w.money(222386.57), '$222,386.57')
})

test('重置相关性恢复两种指标的默认设置和筛选', () => {
  const { workspace: w, scope } = setup()
  try {
    const pnlDefaults = { ...w.corrSettings.value }
    const openingDefaults = { ...w.openingSettings.value }
    w.corrView.value = 'opening'
    w.corrBy.value = 'symbol'
    w.corrSettings.value = { method: 'pearson', period: 'week', minimumSamples: 12 }
    w.openingSettings.value = { windowMinutes: 240, minimumWindows: 10, includeOppositeDirections: false }
    w.corrFilters.value = { from: '2026-02-02', to: '2026-02-04', symbols: ['EURUSD'], strategies: ['Alpha'] }
    w.filters.value.symbols = ['XAUUSD']

    w.resetCorrelationSettings()

    assert.deepEqual(w.corrFilters.value, { from: '', to: '', symbols: [], strategies: [] })
    assert.equal(w.corrView.value, 'pnl')
    assert.equal(w.corrBy.value, 'strategySymbol')
    assert.deepEqual(w.corrSettings.value, pnlDefaults)
    assert.deepEqual(w.openingSettings.value, openingDefaults)
    assert.deepEqual(w.filters.value.symbols, ['XAUUSD'])
  } finally {
    scope.stop()
  }
})

test('品种图表把导入的名称作为文本显示', () => {
  const { workspace: w, scope } = setup()
  try {
    const symbol = '<b>EURUSD</b>'
    for (const [option, params] of [
      [w.symbolShareOption.value, { name: symbol, value: 1 }],
      [w.symbolSideOption.value, [{ name: symbol, value: 1 }]],
    ] as const) {
      const tooltip = Array.isArray(option.tooltip) ? option.tooltip[0] : option.tooltip
      const formatter = tooltip?.formatter
      assert.equal(typeof formatter, 'function')
      const html = (formatter as (params: unknown) => string)(params)
      assert.match(html, /&lt;b&gt;EURUSD&lt;\/b&gt;/)
    }
  } finally {
    scope.stop()
  }
})
test('326 个分组的相关性画布适配视口，滚动到底仍可查看最后一行和列', () => {
  const layout = correlationLayout(Array.from({ length: 326 }, (_, index) => `Group ${index} · XAUUSD`))
  const clientWidth = 1200
  const clientHeight = 720
  const first = correlationViewport(layout, { clientWidth, clientHeight, scrollLeft: 0, scrollTop: 0 })
  assert.ok(first)
  assert.deepEqual([first.width, first.height], [clientWidth, clientHeight])
  assert.deepEqual([first.columnStart, first.rowStart], [0, 0])
  assert.ok(first.columnCount < layout.n && first.rowCount < layout.n)
  const last = correlationViewport(layout, {
    clientWidth, clientHeight, scrollLeft: layout.width - clientWidth, scrollTop: layout.height - clientHeight,
  })
  assert.ok(last)
  assert.equal(last.columnStart + last.columnCount, 326)
  assert.equal(last.rowStart + last.rowCount, 326)
})

test('相关性窗口偏移后，数值和详情仍对应原矩阵的同一行列', async () => {
  const { workspace: w, scope } = setup()
  try {
    const fixture = (name: string, i: number, net: number, open = '09:00:00'): Trade => ({
      id: `${name}-${i}`, time: `2025-02-0${i}T12:00:00`, openTime: `2025-02-0${i}T${open}`,
      openingTimeKnown: true, symbol: 'EURUSD', direction: 'buy', volume: 1, profit: net,
      commission: 0, swap: 0, net, magic: '', strategy: name, comment: name,
    })
    w.trades.value = [1, 2, 3].flatMap((i) => [
      fixture('Alpha', i, i), fixture('Beta', i, i), fixture('Gamma', i, 4 - i, i === 1 ? '09:00:00' : '10:00:00'),
    ])
    w.corrSettings.value.minimumSamples = 3
    w.openingSettings.value.minimumWindows = 1
    w.corrBy.value = 'strategy'
    w.page.value = 'correlation'
    const viewport = {
      width: 300, height: 240, labelLeft: 100, labelBottom: 110,
      columnStart: 1, columnCount: 2, rowStart: 2, rowCount: 1,
    }
    for (const view of ['pnl', 'opening'] as const) {
      w.corrView.value = view
      await nextTick()
      const option = w.createCorrOption(viewport)
      const { xAxis, yAxis, visualMap } = option
      assert.ok(visualMap && !Array.isArray(visualMap) && typeof visualMap.formatter === 'function')
      const scaleValue = visualMap.formatter(0.4567)
      assert.equal(scaleValue, view === 'pnl' ? '0.46' : '45.7%')
      assert.ok(xAxis && !Array.isArray(xAxis) && 'data' in xAxis)
      assert.ok(yAxis && !Array.isArray(yAxis) && 'data' in yAxis)
      assert.deepEqual(xAxis.data, ['Beta', 'Gamma'])
      assert.deepEqual(yAxis.data, ['Gamma'])
      const series = Array.isArray(option.series) ? option.series[0] : option.series
      assert.equal(series?.type, 'heatmap')
      assert.ok(series?.type === 'heatmap' && series.data)
      const cellFormatter = series.label?.formatter
      assert.equal(typeof cellFormatter, 'function')
      assert.equal((cellFormatter as (params: unknown) => string)({ value: [0, 0, 0.4567, 3, 1] }), scaleValue)
      assert.equal(series.data.length, 2)
      const cell = series.data[0] as { value: number[] }
      assert.deepEqual(cell.value.slice(0, 2), [0, 0])
      assert.ok(Math.abs(cell.value[2] - (view === 'pnl' ? -1 : 0.2)) < 1e-12)
      assert.equal(cell.value[3], view === 'pnl' ? 3 : 5)
      const formatter = option.tooltip && !Array.isArray(option.tooltip) ? option.tooltip.formatter : undefined
      assert.equal(typeof formatter, 'function')
      const tooltip = (formatter as (params: unknown) => string)(cell)
      assert.match(tooltip, /Beta \/ Gamma/)
      assert.ok(tooltip.includes(view === 'pnl' ? translate('共同交易日 {count} 天', { count: 3 }) :
        translate('匹配窗口 {matching} / 活跃并集 {active}', { matching: 1, active: 5 })))
      // 对角线（Gamma / Gamma，即 series.data[1]）自身不计入相关性。
      const diagonal = series.data[1] as { value: number[] }
      assert.equal(diagonal.value[4], 0)
      assert.equal((cellFormatter as (params: unknown) => string)(diagonal), '—')
      const diagTooltip = (formatter as (params: unknown) => string)(diagonal)
      assert.match(diagTooltip, /同一分组，不参与相关性计算/)
    }
  } finally {
    scope.stop()
  }
})

test('相关性联动品种与策略，按指标范围筛选后再汇总', async () => {
  const { workspace: w, scope } = setup()
  try {
    const fixture = (name: string, symbol: string, day: number, net: number, hour = '09'): Trade => ({
      id: `${name}-${symbol}-${day}-${hour}`, time: `2026-02-0${day}T12:00:00`,
      openTime: `2026-02-0${day}T${hour}:00:00`, openingTimeKnown: true,
      symbol, direction: 'buy', volume: 1, profit: net, commission: 0, swap: 0,
      net, magic: '', strategy: name, comment: `${name} entry`,
    })
    w.trades.value = [1, 2, 3].flatMap((day) => [
      fixture('Alpha', 'EURUSD', day, day), fixture('Beta', 'EURUSD', day, 2 * day),
      fixture('Alpha', 'XAUUSD', day, -4 * day, '10'), fixture('Gamma', 'EURUSD', day, -day, '11'),
    ])
    w.report.value = {
      cashflows: [], cashflowNet: 0, openingCosts: 0, closedNet: 0,
      closedProfit: 0, closedCommission: 0, closedSwap: 0, hasMagic: false, strategyMatched: 0,
      openPositions: [
        { ...fixture('Beta', 'EURUSD', 2, 0, '10'), strategy: '未分配', openingCost: 0, openTime: '2026-02-02T10:00:00' },
        { ...fixture('Delta', 'GBPUSD', 2, 0), openingCost: 0, openTime: '2026-02-02T09:00:00' },
      ],
    }
    w.rules.value = [{ name: 'Beta', prefixes: ['Beta'] }]
    w.filters.value.symbols = ['XAUUSD']
    w.corrBy.value = 'strategy'
    w.corrSettings.value.minimumSamples = 3
    w.openingSettings.value.minimumWindows = 1
    w.page.value = 'correlation'
    await nextTick()
    assert.equal(w.corrLayout.value.n, 3)
    assert.deepEqual(w.corrFilterFacets.value, {
      symbols: ['EURUSD', 'XAUUSD'], strategies: ['Alpha', 'Beta', 'Gamma'],
    })
    w.corrFilters.value.symbols = ['XAUUSD']
    await nextTick()
    assert.deepEqual(w.corrFilterFacets.value.strategies, ['Alpha'])
    w.corrFilters.value = { ...w.corrFilters.value, symbols: [], strategies: ['Beta'] }
    await nextTick()
    assert.deepEqual(w.corrFilterFacets.value.symbols, ['EURUSD'])

    const pair = () => {
      const option = w.createCorrOption({
        width: 300, height: 240, labelLeft: 100, labelBottom: 110,
        columnStart: 0, columnCount: 2, rowStart: 0, rowCount: 2,
      })
      const { xAxis, series } = option
      assert.ok(xAxis && !Array.isArray(xAxis) && 'data' in xAxis)
      assert.deepEqual(xAxis.data, ['Alpha', 'Beta'])
      const heatmap = Array.isArray(series) ? series[0] : series
      assert.ok(heatmap?.type === 'heatmap' && heatmap.data)
      assert.equal(heatmap.data.length, 4)
      return (heatmap.data[1] as { value: number[] }).value
    }
    w.corrFilters.value = { ...w.corrFilters.value, symbols: ['EURUSD'], strategies: ['Alpha', 'Beta'] }
    for (const method of ['spearman', 'pearson', 'direction'] as const) {
      w.corrSettings.value.method = method
      await nextTick()
      assert.equal(w.corrLayout.value.n, 2)
      const [x, y, coefficient, samples, available] = pair()
      assert.deepEqual([x, y, samples, available], [1, 0, 3, 1])
      assert.ok(Math.abs(coefficient - 1) < 1e-12)
    }
    w.corrView.value = 'opening'
    await nextTick()
    assert.equal(w.corrLayout.value.n, 2)
    assert.deepEqual(w.openingCoverage.value, { known: 7, total: 7 })
    assert.deepEqual(pair(), [1, 0, 3 / 4, 4, 1])

    w.resetCorrelationFilters()
    await nextTick()
    assert.equal(w.corrLayout.value.n, 4)
    assert.deepEqual(w.corrFilterFacets.value, {
      symbols: ['EURUSD', 'GBPUSD', 'XAUUSD'], strategies: ['Alpha', 'Beta', 'Delta', 'Gamma'],
    })
    w.corrFilters.value.symbols = ['GBPUSD']
    await nextTick()
    assert.deepEqual(w.corrFilterFacets.value.strategies, ['Delta'])
    w.corrFilters.value.strategies = ['Delta']
    await nextTick()
    assert.deepEqual(w.openingCoverage.value, { known: 1, total: 1 })
    w.corrView.value = 'pnl'
    await nextTick()
    assert.deepEqual(w.corrFilters.value, { from: '', to: '', symbols: [], strategies: [] })
    assert.equal(w.corrLayout.value.n, 3)
    assert.deepEqual(w.filters.value.symbols, ['XAUUSD'])
  } finally {
    scope.stop()
  }
})

test('相关性日期含首尾当天，按当前指标使用平仓或已确认的开仓时间', async () => {
  const { workspace: w, scope } = setup()
  try {
    const trade = (strategy: string, symbol: string, time: string, openTime: string, net: number): Trade => ({
      id: `${strategy}-${time}`, strategy, symbol, time, openTime, openingTimeKnown: true,
      direction: 'buy', volume: 1, profit: net, net, commission: 0, swap: 0, magic: '', comment: strategy,
    })
    w.trades.value = [
      ...[1, 2, 3, 4, 5].flatMap((day) => {
        const close = `2026-02-0${day}T23:59:59`
        return [
          trade('Alpha', 'EURUSD', close, '2026-01-31T12:00:00', day),
          trade('Beta', 'EURUSD', close, '2026-01-31T12:00:00', day * 2),
        ]
      }),
      trade('Gamma', 'USDJPY', '2026-02-05T12:00:00', '2026-02-02T00:00:00', 4),
      {
        ...trade('Unknown', 'XAUUSD', '2026-02-03T12:00:00', '2026-02-03T12:00:00', 3),
        openingTimeKnown: undefined,
      },
    ]
    w.report.value = {
      cashflows: [], cashflowNet: 0, openingCosts: 0, closedNet: 0,
      closedProfit: 0, closedCommission: 0, closedSwap: 0, hasMagic: false, strategyMatched: 0,
      openPositions: [{
        ...trade('Delta', 'GBPUSD', '2026-02-06T12:00:00', '2026-02-04T23:59:59', 0),
        openTime: '2026-02-04T23:59:59', openingCost: 0,
      }],
    }
    w.page.value = 'correlation'
    w.corrBy.value = 'strategy'
    w.corrSettings.value.minimumSamples = 4
    w.corrFilters.value.from = '2026-02-02'
    w.corrFilters.value.to = '2026-02-04'
    await nextTick()
    assert.deepEqual(w.corrFilterFacets.value, {
      symbols: ['EURUSD', 'XAUUSD'], strategies: ['Alpha', 'Beta', 'Unknown'],
    })
    assert.deepEqual(w.unavailableCorrelation.value, { count: 3, minimum: 4 })

    w.corrFilters.value.symbols = ['EURUSD']
    w.corrView.value = 'opening'
    await nextTick()
    assert.deepEqual(w.corrFilters.value, { from: '2026-02-02', to: '2026-02-04', symbols: [], strategies: [] })
    assert.deepEqual(w.corrFilterFacets.value, {
      symbols: ['GBPUSD', 'USDJPY'], strategies: ['Delta', 'Gamma'],
    })
    assert.deepEqual(w.openingCoverage.value, { known: 2, total: 2 })
    assert.equal(w.corrLayout.value.n, 2)
  } finally {
    scope.stop()
  }
})

test('切换页面共享策略规则与筛选，交易数据变化仍可保存恢复', async () => {
  const { workspace: w, scope, values, storage } = setup()
  try {
    w.ruleName.value = '突破EA'
    w.rulePrefixes.value = ['区间']
    w.trades.value = Array.from({ length: 30 }, (_, index) => ({
      id: String(index + 1),
      time: `2026-01-${String((index % 27) + 1).padStart(2, '0')}T12:00:00`,
      symbol: index % 2 === 0 ? 'XAUUSD' : 'EURUSD',
      direction: 'buy' as const,
      volume: 0.1,
      profit: 10,
      commission: 0,
      swap: 0,
      net: 10,
      magic: '',
      strategy: '未分配',
      comment: '区间样本',
    }))
    await w.addRule([w.activeAccountId.value])
    w.viewStrategy('突破EA')
    assert.equal(w.page.value, 'analysis')
    assert.ok(w.stats.value.count > 0)
    assert.ok(w.activeTrades.value.every((t) => t.strategy === '突破EA'))
    const count = w.stats.value.count
    w.navigateTo('trades')
    assert.equal(w.stats.value.count, count)
    assert.equal(w.rows.value.length, 20)
    w.filters.value.symbols = ['XAUUSD']
    await nextTick()
    assert.ok(w.tableTrades.value.every((t) => t.symbol === 'XAUUSD'))
    assert.ok(
      w.filterFacets.value.strategies.every((s) =>
        w.resolved.value.some(
          (t) => t.symbol === 'XAUUSD' && t.strategy === s,
        ),
      ),
    )
    assert.equal(w.currentPage.value, 1)
    assert.equal(
      JSON.parse(values.get('metatrader-analyzer-accounts') || 'null').accounts[0].workspace.rules[0].name,
      '突破EA',
    )
    const restored = scope.run(() =>
      createTradeWorkspace({ storage, confirm: () => true }),
    )
    assert.ok(restored)
    assert.equal(restored.rules.value[0].name, '突破EA')
    await w.removeAccount(w.activeAccountId.value)
    assert.equal(w.trades.value.length, 0)
    assert.deepEqual(w.rules.value, [])
    assert.deepEqual(JSON.parse(values.get('metatrader-analyzer-accounts') || 'null').accounts, [])
  } finally {
    scope.stop()
  }
})
test('连接账户在切换列表与已保存数据中始终排在导入报告上方', async () => {
  const { workspace: w, scope } = setup()
  try {
    const html = `<html><body><table>
      <tr><td>Trade History Report</td></tr>
      <tr><td>Account:</td><td>999 (USD, Broker-Report)</td></tr>
      <tr><th>Open Time</th><th>Close Time</th><th>Order</th><th>Symbol</th><th>Type</th><th>Volume</th><th>Profit</th></tr>
      <tr><td>2026.01.01 09:00:00</td><td>2026.01.02 09:00:00</td><td>1</td><td>EURUSD</td><td>buy</td><td>0.1</td><td>15</td></tr>
    </table></body></html>`
    await w.loadFile(new File([html], 'report.html', { type: 'text/html' }))
    const reportId = w.activeAccountId.value
    const fetchBefore = globalThis.fetch
    globalThis.fetch = async (input) => {
      const url = new URL(String(input))
      assert.equal(url.pathname, '/v2/sources')
      return Response.json(wireRoster({
        bridgeId: '03fd3881-7622-4f84-878c-6a5ebfad3510',
        sources: [{
          id: 'a', platform: 'mt5', login: '123', server: 'Broker-Live', status: 'ready', checkedAt: 10,
          account: { currency: 'USD', balance: 500, equity: 500, profit: 0 },
        }],
      }))
    }
    try {
      await w.loadBridgeAccounts({ host: '127.0.0.1', port: '8765', pairingCode: 'a'.repeat(43), remember: true })
    } finally {
      globalThis.fetch = fetchBefore
    }
    const linkedId = w.activeAccountId.value
    assert.deepEqual(w.accountOptions.value.map((item) => item.id), [linkedId, reportId])
    assert.deepEqual(w.savedAccounts.value.map((item) => item.id), [linkedId, reportId])
  } finally {
    scope.stop()
  }
})
test('账户账本曲线和筛选后曲线保持不同的分析口径', () => {
  const { workspace: w, scope } = setup()
  try {
    w.initial.value = 1000
    w.report.value = {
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
      initial: 1000,
      balanceCurve: [
        { time: '2026-10-01T12:00:00', balance: 1234, drawdown: 0, cashFlow: 0 },
      ],
    }
    assert.equal(w.displayedBalance.value, 1234)
    w.initial.value = 2000
    // 结余展示纯净值，不再随手动起始资金平移
    assert.equal(w.displayedBalance.value, 1234)
    w.navigateTo('analysis')
    assert.equal(w.usesLedger.value, false)
    // 分析页结余同样展示账本纯净值
    assert.equal(w.displayedBalance.value, 1234)
    w.report.value = null
    assert.ok(
      Math.abs(
        w.displayedBalance.value - (w.initial.value + w.stats.value.net),
      ) < 1e-8,
    )
  } finally {
    scope.stop()
  }
})
test('账户夏普按实际入金后的余额计算，筛选交易时切回交易曲线', () => {
  const { workspace: w, scope } = setup()
  try {
    const { report, trades } = parseRows([
      ['Ticket', 'Position ID', 'Time', 'Symbol', 'Type', 'Entry', 'Volume', 'Price', 'Profit', 'Balance'],
      ['1', '', '2026.01.05 08:00:00', '', 'balance', '', 0, 0, 1000, 1000],
      ['2', '2', '2026.01.05 09:00:00', 'EURUSD', 'buy', 'in', 1, 100, 0, 1000],
      ['3', '2', '2026.01.05 10:00:00', 'EURUSD', 'sell', 'out', 1, 200, 100, 1100],
      ['4', '', '2026.01.06 08:00:00', '', 'balance', '', 0, 0, 900, 2000],
      ['5', '5', '2026.01.06 09:00:00', 'EURUSD', 'buy', 'in', 1, 100, 0, 2000],
      ['6', '5', '2026.01.06 10:00:00', 'EURUSD', 'sell', 'out', 1, 210, 110, 2110],
    ])
    w.trades.value = trades
    w.report.value = report
    w.initial.value = 1000
    // 10%, 5.5% -> mean 7.75%, population deviation 2.25%.
    assert.equal(w.stats.value.sharpe, 54.68)
    assert.equal(w.growthPct.value, 16.05)
    w.navigateTo('analysis')
    w.filters.value = { ...w.filters.value, from: '2026-01-06' }
    assert.equal(w.growthPct.value, 5.5)
    assert.equal(w.stats.value.sharpe, undefined)
    w.filters.value = { ...w.filters.value, from: '', symbols: ['EURUSD'] }
    assert.equal(w.growthPct.value, 21)
    assert.equal(w.stats.value.sharpe, undefined)
  } finally {
    scope.stop()
  }
})

test('绩效单选规则且按同一维度拆分时，曲线和明细使用原名，筛选与合计保留归类', async (t) => {
  const { workspace: w, scope } = setup()
  t.after(() => scope.stop())
  w.trades.value = parseRows([
    ['时间', '品种', '类型', '利润', '备注'],
    ['2026.01.01', 'GOLD', 'buy', 10, 'EA_A'],
    ['2026.01.01', 'XAUUSD.m', 'sell', -20, 'B_FIX'],
    ['2026.01.02', 'XAUUSD', 'buy', 30, 'EA_A'],
    ['2026.01.03', 'EURUSD', 'buy', 40, 'Other'],
  ]).trades
  w.rules.value = [
    { name: 'EA_A', prefixes: ['EA_'], suffixes: ['_FIX'] },
    { kind: 'symbol', name: 'XAUUSD', exactMatches: ['GOLD', 'XAUUSD.m'] },
  ]
  w.navigateTo('analysis')
  w.initial.value = 1000
  w.performanceMode.value = 'balance'
  w.performanceSplit.value = 'strategy'
  const lines = () => w.balanceOption.value.series as { name: string; data: number[]; showSymbol: boolean }[]
  const names = () => lines().map(line => line.name)
  assert.deepEqual(names(), ['EA_A', 'Other'])
  w.filters.value = { ...w.filters.value, strategies: ['Other', 'EA_A'] }
  assert.deepEqual(names(), ['Other', 'EA_A'])
  w.filters.value = { ...w.filters.value, strategies: ['Other'] }
  assert.equal(w.performanceDetail.value, undefined)
  assert.deepEqual(names(), ['Other'])

  w.filters.value = { ...w.filters.value, strategies: ['EA_A'], symbols: ['XAUUSD'] }
  await nextTick()
  assert.deepEqual(w.filterFacets.value.strategies, ['EA_A'])
  assert.deepEqual(w.filterFacets.value.symbols, ['XAUUSD'])
  assert.equal(w.stats.value.net, 20)
  assert.deepEqual(lines().map(s => [s.name, s.data]), [['B_FIX', [980, 980]], ['EA_A', [1010, 1040]]])
  assert.deepEqual(w.strategyStats.value.map(s => [s.name, s.count, s.net]), [['B_FIX', 1, -20], ['EA_A', 2, 40]])
  assert.deepEqual(w.symbolStats.value.map(s => s.name), ['XAUUSD'])
  w.performanceMode.value = 'growth'
  assert.deepEqual(names(), ['B_FIX', 'EA_A'])
  w.drawdown.value = true
  assert.deepEqual(lines().map(s => s.data), [[-20, -20], [0, 0]])

  w.performanceSplit.value = 'symbol'
  assert.deepEqual(names(), ['GOLD', 'XAUUSD', 'XAUUSD.m'])
  assert.deepEqual(w.symbolStats.value.map(s => [s.name, s.net]), [['GOLD', 10], ['XAUUSD', 30], ['XAUUSD.m', -20]])
  assert.deepEqual(w.strategyStats.value.map(s => s.name), ['EA_A'])
  assert.equal(w.stats.value.net, 20)
  w.filters.value = { ...w.filters.value, from: '2026-01-02' }
  assert.deepEqual(names(), ['XAUUSD'])
  assert.equal(lines()[0].showSymbol, true)
  assert.deepEqual(w.performanceDetail.value, { dimension: 'symbol', name: 'XAUUSD' })
  w.filters.value = { ...w.filters.value, from: '', strategies: [], symbols: ['XAUUSD', 'EURUSD'] }
  assert.deepEqual(names(), ['XAUUSD', 'EURUSD'])
  w.filters.value = { ...w.filters.value, symbols: ['XAUUSD'] }
  w.performanceSplit.value = 'none'
  assert.equal(w.performanceDetail.value, undefined)
  assert.deepEqual(w.symbolStats.value.map(s => [s.name, s.count]), [['XAUUSD', 3]])
  assert.equal(w.trades.value[1].strategy, 'B_FIX')
  assert.equal(w.trades.value[1].symbol, 'XAUUSD.m')
})

test('绩效分析拆分策略时同图分色、各自从起始资金累计', () => {
  const { workspace: w, scope } = setup()
  const trade = (id: string, strategy: string, time: string, net: number): Trade => ({
    id,
    time,
    symbol: 'XAUUSD',
    direction: 'buy',
    volume: 0.1,
    profit: net,
    commission: 0,
    swap: 0,
    net,
    magic: '',
    strategy,
    comment: strategy,
  })
  try {
    w.initial.value = 50000
    w.trades.value = [
      trade('1', '甲', '2026-01-02T10:00:00', 100),
      trade('2', '乙', '2026-01-03T10:00:00', -40),
    ]
    w.navigateTo('analysis')
    w.filters.value = { ...w.filters.value, strategies: ['甲', '乙'] }
    w.splitStrategies.value = true
    w.drawdown.value = false
    w.performanceMode.value = 'balance'
    const linesOf = (series: unknown) => {
      assert.ok(Array.isArray(series))
      return series as {
        name?: string
        data?: number[]
        lineStyle?: { color?: string }
      }[]
    }
    const balance = linesOf(w.balanceOption.value.series)
    assert.deepEqual(visibleLineIndices(w.balanceOption.value.series), [0, 1])
    assert.deepEqual(visibleLineIndices(w.balanceOption.value.series, { 甲: false }), [1])
    assert.deepEqual(
      balance.map((s) => s.name),
      ['甲', '乙'],
    )
    assert.notEqual(balance[0].lineStyle?.color, balance[1].lineStyle?.color)
    assert.deepEqual(balance[0].data, [50100, 50100])
    assert.deepEqual(balance[1].data, [50000, 49960])
    w.performanceMode.value = 'growth'
    const growth = linesOf(w.balanceOption.value.series)
    assert.deepEqual(growth[0].data, [0.2, 0.2])
    assert.deepEqual(growth[1].data, [0, -0.08])
    w.drawdown.value = true
    const drawdown = linesOf(w.balanceOption.value.series)
    assert.deepEqual(drawdown[0].data, [0, 0])
    assert.deepEqual(drawdown[1].data, [0, -40])
    assert.deepEqual(w.analysisDateSpan.value, {
      min: '2026-01-02',
      max: '2026-01-03',
    })
    w.filters.value = { ...w.filters.value, from: '2026-01-03', to: '2026-01-03' }
    assert.equal(w.stats.value.count, 1)
    assert.equal(w.activeTrades.value[0]?.strategy, '乙')
    assert.deepEqual(visibleLineIndices(w.balanceOption.value.series), [0], '拆分后只剩一条线')
    assert.deepEqual(w.analysisDateSpan.value, {
      min: '2026-01-02',
      max: '2026-01-03',
    })

    // 切换为按品种拆分时与按策略互斥，且各自从起始资金累计。
    w.trades.value = [
      { ...trade('1', '甲', '2026-01-02T10:00:00', 200), symbol: 'XAUUSD' },
      { ...trade('2', '乙', '2026-01-03T10:00:00', -50), symbol: 'EURUSD' },
    ]
    w.filters.value = { ...w.filters.value, from: '', to: '', strategies: [], symbols: [] }
    w.drawdown.value = false
    w.performanceMode.value = 'balance'
    w.performanceSplit.value = 'symbol'
    assert.equal(w.splitSymbols.value, true)
    assert.equal(w.splitStrategies.value, false)
    const symbolLines = linesOf(w.balanceOption.value.series)
    assert.deepEqual(
      symbolLines.map((s) => s.name),
      ['EURUSD', 'XAUUSD'],
    )
    assert.deepEqual(symbolLines[0].data, [50000, 49950])
    assert.deepEqual(symbolLines[1].data, [50200, 50200])

    w.performanceSplit.value = 'none'
    assert.deepEqual(visibleLineIndices(w.balanceOption.value.series), [0], '余额图不计入出入金散点和基线')
    w.performanceMode.value = 'growth'
    assert.deepEqual(visibleLineIndices(w.balanceOption.value.series), [0, 1], '合计成长图有成长线和趋势线')

    // 校验品种/策略/账户三维度统计（含单笔期望与恢复因子）。
    w.trades.value = [
      { ...trade('1', '甲', '2026-01-02T10:00:00', 200), symbol: 'XAUUSD', sourceAccountId: 'acc1', sourceAccountName: '账户一' },
      { ...trade('2', '乙', '2026-01-03T10:00:00', -50), symbol: 'EURUSD', sourceAccountId: 'acc2', sourceAccountName: '账户二' },
    ]
    assert.deepEqual(w.symbolStats.value.map((s) => [s.name, s.net, s.expectancy]), [['EURUSD', -50, -50], ['XAUUSD', 200, 200]])
    assert.deepEqual(w.accountStats.value.map((s) => [s.key, s.name, s.net]), [['acc2', '账户二', -50], ['acc1', '账户一', 200]])
    assert.deepEqual(w.strategyStats.value.map((s) => [s.name, s.net]), [['甲', 200], ['乙', -50]])
  } finally {
    scope.stop()
  }
})

test('表格与拆分维度独立记录排序，重新打开后继续三态切换，取消后不再恢复', () => {
  const data = new Map<string, string>()
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  }
  const useTableSort = createTableSort(storage)
  const dimension = ref('strategy')
  const metrics = ['name', 'net'] as const
  const table = useTableSort(() => `performance:${dimension.value}`, metrics)
  table.toggleSort('net', 'desc')
  dimension.value = 'symbol'
  assert.equal(table.sortKey.value, null)
  table.toggleSort('name', 'asc')
  dimension.value = 'strategy'
  assert.equal(table.ariaSort('net'), 'descending')
  assert.equal(useTableSort('trades', ['net']).sortKey.value, null)

  const reopen = () => createTableSort(storage)('performance:symbol', metrics)
  const first = reopen()
  assert.equal(first.ariaSort('name'), 'ascending')
  first.toggleSort('name', 'asc')
  const second = reopen()
  assert.equal(second.ariaSort('name'), 'descending')
  second.toggleSort('name', 'asc')
  assert.equal(reopen().sortKey.value, null)
  assert.equal(data.size, 1)
  assert.equal(createTableSort(storage)('performance:strategy', metrics).ariaSort('net'), 'descending')
})

test('排序列暂时隐藏时使用默认顺序，列恢复后重新应用排序', () => {
  const showOpen = ref(true)
  const useTableSort = createTableSort()
  const table = useTableSort('slippage:symbol', () => showOpen.value ? ['avgOpen', 'worst'] : ['worst'])
  table.toggleSort('avgOpen')
  showOpen.value = false
  assert.equal(table.sortKey.value, null)
  assert.equal(table.sortDir.value, null)
  showOpen.value = true
  assert.equal(table.ariaSort('avgOpen'), 'descending')
  showOpen.value = false
  table.toggleSort('worst', 'asc')
  showOpen.value = true
  assert.equal(table.ariaSort('worst'), 'ascending')
})

test('忽略损坏或失效的排序记录，浏览器禁用存储时仍可在当前会话复用排序', () => {
  for (const raw of ['{', '{"key":"unknown","dir":"asc"}', '{"key":"net","dir":"invalid"}']) {
    const table = createTableSort({ getItem: () => raw, setItem() {} })('funds', ['net'])
    assert.equal(table.sortKey.value, null)
    assert.equal(table.sortDir.value, null)
  }
  const denied = () => { throw new Error('Storage disabled') }
  const useTableSort = createTableSort({ getItem: denied, setItem: denied, removeItem: denied })
  useTableSort('trades', ['net']).toggleSort('net')
  assert.equal(useTableSort('trades', ['net']).ariaSort('net'), 'descending')
})

test('通用表头排序支持三态切换（正序/倒序/恢复默认）、缺失值置底、自然数字序与无限值', () => {
  const { sortKey, sortDir, toggleSort, ariaSort } = createTableSort()('performance:strategy', ['name', 'net'])
  assert.equal(sortKey.value, null)
  assert.equal(sortDir.value, null)
  assert.equal(ariaSort('net'), 'none')

  // 默认降序的列：第 1 次降序 → 第 2 次升序 → 第 3 次恢复未排序。
  toggleSort('net', 'desc')
  assert.equal(sortKey.value, 'net')
  assert.equal(sortDir.value, 'desc')
  assert.equal(ariaSort('net'), 'descending')

  toggleSort('net', 'desc')
  assert.equal(sortDir.value, 'asc')
  assert.equal(ariaSort('net'), 'ascending')

  toggleSort('net', 'desc')
  assert.equal(sortKey.value, null)
  assert.equal(sortDir.value, null)
  assert.equal(ariaSort('net'), 'none')

  // 默认升序的列：第 1 次升序 → 第 2 次降序 → 第 3 次恢复未排序。
  toggleSort('name', 'asc')
  assert.equal(sortKey.value, 'name')
  assert.equal(sortDir.value, 'asc')
  toggleSort('name', 'asc')
  assert.equal(sortDir.value, 'desc')
  toggleSort('name', 'asc')
  assert.equal(sortKey.value, null)
  assert.equal(sortDir.value, null)

  const nums: Array<number | null | undefined> = [10, null, Infinity, -5, undefined, 0]
  assert.deepEqual(
    [...nums].sort((a, b) => compareNullableNumber(a, b, 'desc')),
    [Infinity, 10, 0, -5, null, undefined],
  )
  assert.deepEqual(
    [...nums].sort((a, b) => compareNullableNumber(a, b, 'asc')),
    [-5, 0, 10, Infinity, null, undefined],
  )

  const texts = ['EA_10', '', 'EA_2', 'EA_1']
  assert.deepEqual(
    [...texts].sort((a, b) => compareText(a, b, 'asc')),
    ['EA_1', 'EA_2', 'EA_10', ''],
  )
})

test('缩写数与原数保持同币种风格：仅达到缩写门槛才允许点击切换', (t) => {
  const { workspace: w, scope } = setup()
  const prev = language.value
  t.after(() => {
    setLanguage(prev)
    scope.stop()
  })
  w.currency.value = 'USD'
  setLanguage('zh')
  // 未缩写数值（< 10,000）：compact 与 narrow 原数完全一致，不触发切换。
  assert.equal(w.compactMoney(5500), '$5,500')
  assert.equal(w.narrowMoney(5500), '$5,500')
  assert.equal(w.compactCount(1214), '1,214')
  assert.equal(w.count(1214), '1,214')
  // 达到缩写门槛（>= 10,000）：显示「万」，原数保留同符号精确数字供点击切换。
  assert.equal(w.compactMoney(33950.12), '$3.395万')
  assert.equal(w.narrowMoney(33950.12), '$33,950.12')
  assert.equal(w.compactSigned(-33950.12), '-$3.395万')
  assert.equal(w.narrowSigned(-33950.12), '-$33,950.12')

  setLanguage('en')
  assert.equal(w.compactMoney(33950.12), '$33.95K')
  assert.equal(w.narrowMoney(33950.12), '$33,950.12')
  assert.equal(w.compactCount(15234), '15.23K')
  assert.equal(w.count(15234), '15,234')
})

test('PWA 安装状态检测：支持 Chromium 唤起原生安装、iOS Safari 引导与已安装自动隐藏', async () => {
  // 1. Chromium 桌面/安卓环境：收到 beforeinstallprompt 后显示安装按钮，唤起 prompt 并响应结果。
  const state = createPwaInstallState()
  assert.equal(state.canInstall.value, false)

  let prevented = false
  let prompted = 0
  const fakeEvent = {
    platforms: ['web'],
    preventDefault() { prevented = true },
    async prompt() { prompted++ },
    userChoice: Promise.resolve({ outcome: 'accepted' as const, platform: 'web' }),
  } as unknown as BeforeInstallPromptEvent

  state.handleBeforeInstallPrompt(fakeEvent)
  assert.equal(prevented, true)
  assert.equal(state.canInstall.value, true)

  const outcome = await state.triggerInstall()
  assert.equal(prompted, 1)
  assert.equal(outcome, 'accepted')
  assert.equal(state.canInstall.value, false)

  state.handleAppInstalled()
  assert.equal(state.installed.value, true)
  assert.equal(await state.triggerInstall(), 'unavailable')

  // 2. iOS Safari 环境检测：未安装时展示按钮并弹出添加主屏幕引导；iOS Chrome 与独立模式不误判。
  assert.equal(isIosSafariBrowser({
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    maxTouchPoints: 5,
  }), true)
  assert.equal(isIosSafariBrowser({
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.0.0 Mobile/15E148 Safari/604.1',
    maxTouchPoints: 5,
  }), false)
  assert.equal(isStandaloneDisplay({
    userAgent: 'Mozilla/5.0',
    maxTouchPoints: 0,
    matchMedia: (q) => ({ matches: q === '(display-mode: standalone)' }),
  }), true)

  const iosState = createPwaInstallState()
  iosState.iosManual.value = true
  assert.equal(iosState.canInstall.value, true)
  assert.equal(await iosState.triggerInstall(), 'ios-guide')
  assert.equal(iosState.iosGuideOpen.value, true)
  iosState.closeIosGuide()
  assert.equal(iosState.iosGuideOpen.value, false)
})

test('History 路由兼容根路径与 GitHub Pages 子路径并安全兜底未知路径', () => {
  assert.equal(pageToPath('dashboard', '/'), '/')
  assert.equal(pageToPath('analysis', '/'), '/analysis')
  assert.equal(pageToPath('slippage'), '/slippage')
  assert.equal(parsePageFromPath('/slippage/'), 'slippage')
  assert.equal(pageToPath('slippage', '/metatrader-analyzer/'), '/metatrader-analyzer/slippage')
  assert.equal(parsePageFromPath('/metatrader-analyzer/slippage', '/metatrader-analyzer/'), 'slippage')
  assert.equal(pageToPath('symbols', '/metatrader-analyzer/'), '/metatrader-analyzer/symbols')
  assert.equal(parsePageFromPath('/metatrader-analyzer/symbols', '/metatrader-analyzer/'), 'symbols')
  assert.equal(pageToPath('settings', '/metatrader-analyzer/'), '/metatrader-analyzer/settings')
  assert.equal(pageToPath('dashboard', '/metatrader-analyzer/'), '/metatrader-analyzer/')

  assert.equal(parsePageFromPath('/', '/'), 'dashboard')
  assert.equal(parsePageFromPath('/dashboard', '/'), 'dashboard')
  assert.equal(parsePageFromPath('/trades', '/'), 'trades')
  assert.equal(parsePageFromPath('/metatrader-analyzer', '/metatrader-analyzer/'), 'dashboard')
  assert.equal(parsePageFromPath('/metatrader-analyzer/', '/metatrader-analyzer/'), 'dashboard')
  assert.equal(parsePageFromPath('/metatrader-analyzer/correlation', '/metatrader-analyzer/'), 'correlation')
  assert.equal(parsePageFromPath('/metatrader-analyzer/strategies/', '/metatrader-analyzer/'), 'strategies')
  assert.equal(parsePageFromPath('/metatrader-analyzer/unknown-path', '/metatrader-analyzer/'), 'dashboard')
})
