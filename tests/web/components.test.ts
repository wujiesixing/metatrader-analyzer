import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'vite'
import { createSSRApp, h } from 'vue'
import type { PageId } from '../../src/types/trading.ts'
import { renderToString } from 'vue/server-renderer'

// Render the real Vue components without a browser, network listener or database.
test('所有功能页面、共享布局和导入弹窗可渲染且没有缺失组件或状态警告', async () => {
  const server = await createServer({
    server: { middlewareMode: true, hmr: false, watch: null, ws: false },
    appType: 'custom',
    logLevel: 'error',
  })
  try {
    const { createTradeWorkspace, provideTradeWorkspace } =
      (await server.ssrLoadModule(
        '/src/composables/useTradeWorkspace.ts',
      )) as typeof import('../../src/composables/useTradeWorkspace.ts')
    const ids = {
      DashboardPage: 'dashboard',
      AnalysisPage: 'analysis',
      TradesPage: 'trades',
      FundsPage: 'funds',
      StrategiesPage: 'strategies',
      CorrelationPage: 'correlation',
      SettingsPage: 'settings',
    }
    for (const [name, id] of Object.entries(ids)) {
      const { default: Page } = await server.ssrLoadModule(
        `/src/pages/${name}.vue`,
      )
      const warnings: string[] = []
      const app = createSSRApp({
        setup() {
          const w = provideTradeWorkspace(
            createTradeWorkspace({ storage: null, confirm: () => true }),
          )
          w.page.value = id as PageId
          w.trades.value = [
            {
              id: '1',
              time: '2026-10-01T00:00:00',
              symbol: 'EURUSD',
              direction: 'buy',
              volume: 0.30000000000000004,
              openPrice: 3747.8299999999995,
              closePrice: 3753.21,
              profit: 10,
              commission: 0,
              swap: 0,
              net: 10,
              magic: '',
              strategy: '示例策略',
              comment: '示例策略',
            },
          ]
          if (id === 'trades') {
            w.trades.value = [...w.trades.value, {
              ...w.trades.value[0], id: '2', openPrice: null, closePrice: 1.23456789, volume: 0,
            }]
          }
          if (id === 'dashboard')
            w.report.value = {
              closedProfit: 50,
              closedCommission: 0,
              closedSwap: 0,
              initial: 50000,
              balance: 50050,
              equity: 50060,
              floating: 10,
              net: 50,
              closedNet: 50,
              openingCosts: 0,
              cashflowNet: 0,
              hasMagic: false,
              strategyMatched: 1,
              reconciliationDifference: 0,
              balanceCurve: [
                { time: '2026-10-01T00:00:00', balance: 50050, drawdown: 0, cashFlow: 0 },
              ],
              openPositions: [
                {
                  ...w.trades.value[0],
                  openTime: w.trades.value[0].time,
                  openingCost: 0,
                  openPrice: 100,
                  marketPrice: 101,
                },
              ],
              cashflows: [
                {
                  ...w.trades.value[0],
                  net: 1,
                  direction: 'balance',
                  orderId: '',
                  entry: '',
                  balance: 50050,
                  openTime: w.trades.value[0].time,
                  comment: '调整',
                },
              ],
            }
          return () => h(Page)
        },
      })
      app.config.warnHandler = (m) => warnings.push(m)
      const html = await renderToString(app)
      assert.ok(html.length > 100, `${name} rendered content`)
      assert.deepEqual(warnings, [], `${name} rendered without warnings`)
      if (id === 'correlation') {
        const reset = html.match(/<button\b[^>]*aria-label="重置相关性设置"[^>]*>/)?.[0]
        assert.ok(reset)
        assert.doesNotMatch(reset, /\bdisabled\b/)
      }
      if (id === 'trades') {
        assert.match(html, /<td>3747\.83 \/ 3753\.21<\/td>/)
        assert.match(html, /<td>— \/ 1\.23456789<\/td>/)
        assert.match(html, /<td class="numeric">0\.3<\/td>/)
        assert.match(html, /<td class="numeric">—<\/td>/)
        assert.doesNotMatch(html, /3747\.8299999999995|0\.30000000000000004/)
      }
    }
    for (const name of [
      'layout/AppSidebar',
      'layout/AppTopbar',
      'layout/PageHeading',
      'layout/DataNotice',
      'layout/LocalDataNotice',
      'layout/StatusToast',
      'import/ImportDialog',
      'import/TerminalConnectDialog',
    ]) {
      const { default: Component } = await server.ssrLoadModule(`/src/components/${name}.vue`)
      const warnings: string[] = []
      const app = createSSRApp({
        setup() {
          const w = provideTradeWorkspace(
            createTradeWorkspace({ storage: null, confirm: () => true }),
          )
          w.uploadOpen.value = true
          w.terminalOpen.value = true
          w.notice.value = '验证'
          w.sourceMode.value = 'deals'
          return () => h(Component)
        },
      })
      app.config.warnHandler = (m) => warnings.push(m)
      const html = await renderToString(app)
      assert.ok(html.length > 20)
      assert.deepEqual(warnings, [], name)
      if (name === 'layout/AppSidebar') {
        assert.match(html, />MetaTrader Analyzer<\/span>/)
        assert.match(html, /class="[^"]*\baccount-picker-empty\b/)
        assert.match(html, /<button[^>]+class="app-select-trigger"[^>]+disabled[^>]+aria-expanded="false"/)
        assert.match(html, /<span class="(?=[^"]*\bplaceholder\b)(?=[^"]*\bselect-text\b)[^"]*"><span>暂无账户或报告<\/span>/)
      }
      if (name === 'layout/PageHeading') assert.doesNotMatch(html, /backtest-tag/)
      if (name === 'layout/AppTopbar') {
        assert.match(html, /href="https:\/\/github\.com\/wujiesixing\/metatrader-analyzer"/)
      }
      if (name === 'layout/LocalDataNotice') assert.match(html, /<dt\b[^>]*>MetaTrader Analyzer Bridge<\/dt>/)
      if (name === 'import/TerminalConnectDialog') {
        assert.match(html, /MetaTrader Analyzer Bridge/)
        assert.match(html, /href="[^"]*\/bridge-downloads\/MetaTraderAnalyzerBridge\.py"/)
        assert.match(html, /获取终端账户/)
        assert.doesNotMatch(html, /选择账户|读取账户/)
      }
    }

    const { default: PageHeading } = await server.ssrLoadModule('/src/components/layout/PageHeading.vue')
    const { default: AppSidebar } = await server.ssrLoadModule('/src/components/layout/AppSidebar.vue')
    const { parseRows } = await server.ssrLoadModule('/src/lib/reports/importer.ts')
    const { setLanguage } = await server.ssrLoadModule('/src/i18n.ts')
    const report = parseRows([
      ['Strategy Tester Report'], ['Symbol:', 'EURUSD'], ['Initial Deposit:', 1000],
      ['#', 'Time', 'Type', 'Order', 'Size', 'Price', 'S/L', 'T/P', 'Profit', 'Balance'],
      [1, '2026.01.04 09:30', 'buy', 4, 1, 1.2, 0, 0],
      [2, '2026.01.04 12:30', 'close', 4, 1, 1.21, 0, 0, 5, 1005],
    ]).report
    for (const [language, label, origin] of [
      ['zh', 'MT4 回测', '导入的报告'], ['en', 'MT4 Backtest', 'Imported report'],
    ] as const) {
      setLanguage(language)
      const app = createSSRApp({
        setup() {
          const w = provideTradeWorkspace(createTradeWorkspace({ storage: null }))
          w.page.value = 'correlation'
          w.report.value = report
          return () => [h(AppSidebar), h(PageHeading)]
        },
      })
      const html = await renderToString(app)
      assert.doesNotMatch(html, /backtest-tag/)
      assert.ok(!html.includes(`<span class="tag">${origin}</span>`))
      assert.equal(html.match(/<small>([^<]*)<\/small>/)?.[1], `${label} · ${origin}`)
    }

    setLanguage('zh')
    const id = 'mt5:["example-live","123"]'
    const linked = {
      id,
      identity: { login: '123', server: 'Example-Live', platform: 'mt5' },
      bridgeSource: {
        sourceId: 'a', platform: 'mt5', address: 'http://127.0.0.1:8765',
        bridgeId: '03fd3881-7622-4f84-878c-6a5ebfad3510', captured: 240,
      },
      workspace: { trades: [], report: null, rules: [], account: 'Example linked account', currency: 'USD', initial: 5000, sourceMode: 'deals' },
    }
    const browserData = JSON.stringify({ accounts: [linked], activeId: id })
    const { default: DashboardPage } = await server.ssrLoadModule('/src/pages/DashboardPage.vue')
    const { default: TradesPage } = await server.ssrLoadModule('/src/pages/TradesPage.vue')
    const app = createSSRApp({
      setup() {
        provideTradeWorkspace(createTradeWorkspace({ storage: {
          getItem: (key: string) => key === 'metatrader-analyzer-accounts' ? browserData : null,
          setItem() {},
        } }))
        return () => [h(AppSidebar), h(PageHeading), h(DashboardPage), h(TradesPage)]
      },
    })
    const html = await renderToString(app)
    assert.match(html.match(/<small>([^<]*)<\/small>/)?.[1] ?? '', /MT5 #123 · Example-Live/)
    assert.ok(/aria-label="更新账户数据"/.test(html), 'Top status bar offers manual refresh icon for account data')
    assert.ok(/aria-label="更新交易历史数据"/.test(html), 'Top status bar offers manual refresh icon for trade history')
    assert.ok(!html.includes('<span class="tag">导入的报告</span>'))

    const { default: StrategiesPage } = await server.ssrLoadModule('/src/pages/StrategiesPage.vue')
    const { default: RuleTransferDialog } = await server.ssrLoadModule('/src/components/RuleTransferDialog.vue')
    const rule = { name: '突破', prefixes: ['EA_'] }
    const rulesHtml = await renderToString(createSSRApp({
      setup() {
        provideTradeWorkspace(createTradeWorkspace({ storage: {
          getItem: (key: string) => key === 'metatrader-analyzer-accounts'
            ? JSON.stringify({ accounts: [linked], activeId: id, globalRules: [rule] }) : null,
          setItem() {},
        } }))
        return () => [h(StrategiesPage), h(RuleTransferDialog, { sourceId: 'global', sourceLabel: '全局通用规则', rule })]
      },
    }))
    assert.match(rulesHtml, /更改「突破」的作用域/)
    assert.match(rulesHtml, /来自「全局通用规则」/)
    assert.match(rulesHtml, /目标作用域 · 请选择目标/)
    assert.match(rulesHtml, /移动/)
    assert.doesNotMatch(rulesHtml, /复制/)

    const fetchBefore = globalThis.fetch
    globalThis.fetch = async () => Response.json({
      bridgeId: linked.bridgeSource.bridgeId, protocol: 'metatrader-analyzer-bridge', version: 1,
      sources: [
        { id: 'a', label: 'MT5-1', platform: 'mt5', status: 'disconnected', login: '123', server: 'Example-Live', checkedAt: 3 },
      ],
      pending: [{ id: 'b', label: 'MT5-2', platform: 'mt5', status: 'mt5_ipc_unavailable', checkedAt: 3 }],
    })
    try {
      const profiles = JSON.stringify([{ ...linked.bridgeSource, rememberPairingCode: true, pairingCode: 'f'.repeat(43) }])
      const warningsApp = createSSRApp({
        async setup() {
          const w = provideTradeWorkspace(createTradeWorkspace({ storage: {
            getItem: (key: string) => key === 'metatrader-analyzer-accounts' ? browserData
              : key === 'metatrader-analyzer-bridge-connections' ? profiles : null,
            setItem() {},
          } }))
          await w.checkTerminalStatus()
          return () => h(PageHeading)
        },
      })
      const warningsHtml = await renderToString(warningsApp)
      assert.match(warningsHtml, /MT5 #123 · Example-Live/)
      assert.doesNotMatch(warningsHtml, /MT5-[12]/)
      assert.match(warningsHtml, /交易服务器断开/)
      assert.match(warningsHtml, /MT5<\/strong> · .*工具 → 选项 → 社区.*与 Python 集成/)
      assert.doesNotMatch(warningsHtml, /每分钟自动刷新/)
    } finally {
      globalThis.fetch = fetchBefore
    }

    // 验证账户组视图下所有 7 个页面 SSR 渲染无任何组件或状态警告。
    const secondLinked = {
      ...linked,
      id: 'mt5:["example-live","456"]',
      identity: { login: '456', server: 'Example-Live', platform: 'mt5' },
      bridgeSource: { ...linked.bridgeSource, sourceId: 'b' },
      workspace: { ...linked.workspace, account: 'Second linked account' },
    }
    const groupData = JSON.stringify({
      accounts: [linked, secondLinked],
      groups: [{
        id: 'group:test-group',
        name: '测试分组',
        accountIds: [linked.id, secondLinked.id],
        createdAt: 1000,
        updatedAt: 1000,
      }],
      activeId: 'group:test-group',
    })
    for (const [name, pageId] of Object.entries(ids)) {
      const { default: Page } = await server.ssrLoadModule(`/src/pages/${name}.vue`)
      const warnings: string[] = []
      const groupApp = createSSRApp({
        setup() {
          const w = provideTradeWorkspace(createTradeWorkspace({
            storage: {
              getItem: (key: string) => key === 'metatrader-analyzer-accounts' ? groupData : null,
              setItem() {},
            },
          }))
          w.page.value = pageId as PageId
          return () => h(Page)
        },
      })
      groupApp.config.warnHandler = (m) => warnings.push(m)
      const groupHtml = await renderToString(groupApp)
      assert.ok(groupHtml.length > 50, `Group view ${name} rendered content`)
      assert.deepEqual(warnings, [], `Group view ${name} rendered without warnings`)
      if (name === 'SettingsPage') {
        assert.match(groupHtml, /手动组/)
        assert.match(groupHtml, /aria-label="编辑分组 测试分组"/)
        assert.match(groupHtml, /aria-label="删除分组 测试分组"/)
        const data = JSON.parse(groupData)
        data.groups[0].bridgeAddress = linked.bridgeSource.address
        const autoHtml = await renderToString(createSSRApp({
          setup() {
            provideTradeWorkspace(createTradeWorkspace({ storage: {
              getItem: (key) => key === 'metatrader-analyzer-accounts' ? JSON.stringify(data) : null,
              setItem() {},
            } }))
            return () => h(Page)
          },
        }))
        assert.match(autoHtml, /自动组/)
        assert.doesNotMatch(groupHtml, /class="table-action-btn update-members"/)
        assert.match(autoHtml, /aria-label="更新 127.0.0.1:8765 的成员"/)
        assert.match(autoHtml, /class="table-action-btn update-members"/)
        assert.doesNotMatch(autoHtml, /当前分组设置|删除当前分组|编辑分组 测试分组|删除分组 测试分组/)
        const remove = autoHtml.match(/<button\b[^>]*aria-label="移除 Example linked account 的本地记录"[^>]*>/)?.[0]
        assert.ok(remove)
        assert.doesNotMatch(remove, /\bdisabled\b/)
      }
    }
  } finally {
    await server.close()
  }
})
