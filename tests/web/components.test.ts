import { wireRoster } from './bridgeFixtures.ts'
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
    const { setLanguage } = await server.ssrLoadModule('/src/i18n.ts')
    const { createTradeWorkspace, provideTradeWorkspace } =
      (await server.ssrLoadModule(
        '/src/composables/useTradeWorkspace.ts',
      )) as typeof import('../../src/composables/useTradeWorkspace.ts')
    const ids = {
      DashboardPage: 'dashboard',
      AnalysisPage: 'analysis',
      TradesPage: 'trades',
      FundsPage: 'funds',
      RulesPage: 'strategies',
      CorrelationPage: 'correlation',
      SlippagePage: 'slippage',
      SettingsPage: 'settings',
    }
    for (const [name, id] of [...Object.entries(ids), ['RulesPage', 'symbols']]) {
      const { default: Page } = await server.ssrLoadModule(
        `/src/pages/${name}.vue`,
      )
      const warnings: string[] = []
      const createPageApp = () => createSSRApp({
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
          if (id === 'analysis') {
            w.rules.value = [{ name: '组合', prefixes: ['示例'] }]
            w.filters.value.strategies = ['组合']
            w.performanceSplit.value = 'strategy'
          }
          if (id === 'symbols' || id === 'trades') {
            w.rules.value = [
              { kind: 'symbol', name: '汇总欧元', exactMatches: ['EURUSD'] },
              { name: '仅策略页显示', prefixes: ['EA_'] },
            ]
          }
          if (id === 'trades') {
            w.trades.value = [...w.trades.value, {
              ...w.trades.value[0], id: '2', openPrice: null, closePrice: 1.23456789, volume: 0,
            }]
          }
          if (id === 'slippage' || id === 'trades') {
            w.trades.value[0].openExecution = { kind: 'stop', reference: 3747.8, point: 0.01, delta: -0.03 }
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
      const app = createPageApp()
      app.config.warnHandler = (m) => warnings.push(m)
      const html = await renderToString(app)
      assert.ok(html.length > 100, `${name} rendered content`)
      assert.deepEqual(warnings, [], `${name} rendered without warnings`)
      if (id === 'strategies' || id === 'symbols') {
        assert.match(html, /<form class="filters panel rule-editor"/)
        assert.match(html, /归属 · 全局通用/)
        assert.match(html, /<button\b[^>]*disabled[^>]*>\s*重置\s*<\/button>/)
      }
      if (id === 'strategies') {
        assert.match(html, /class="saved-data-empty">尚未添加策略规则。/)
        assert.match(html, /<button\b[^>]*type="submit"[^>]*disabled/)
        assert.match(html, /新建规则\s*<\/button>/)
        assert.doesNotMatch(html, /<table|当前生效策略|其他策略/)
      }
      if (id === 'symbols') {
        assert.match(html, /品种名称/)
        assert.match(html, /当前生效品种/)
        assert.match(html, /汇总欧元/)
        assert.doesNotMatch(html, /策略名称|当前生效策略|仅策略页显示/)
      }
      if (id === 'dashboard' || id === 'analysis') {
        assert.doesNotMatch(html, /account-strip|已筛选|slippage-panel/)
      }
      if (id === 'analysis') {
        assert.match(html, /原始策略/)
        assert.match(html, /class="strategy-list-name">示例策略</)
        assert.match(html, /取消筛选/)
        assert.doesNotMatch(html, /仅看此策略/)
      }
      if (id === 'slippage') {
        assert.match(html, /kpi-grid slippage-kpis/)
        assert.ok(html.indexOf('slippage-kpis') < html.indexOf('slippage-panel'))
        assert.match(html, /滑点明细/)
        assert.match(html, /滑点覆盖率/)
        assert.match(html, /1 \/ 2 个样本/)
        assert.match(html, /金额覆盖率/)
        assert.match(html, /0 \/ 1 个样本/)
        assert.match(html, /估算有利金额/)
        assert.match(html, /估算不利金额/)
        assert.match(html, /平均滑点/)
        assert.match(html, /搜索品种/)
        assert.match(html, /统计范围/)
        assert.match(html, /零滑点占比/)
        assert.match(html, /平均开仓滑点/)
        assert.match(html, /-3 点/)
        assert.doesNotMatch(html, /terminal-refresh-panel|上次加载|组内最早加载时间/)
        setLanguage('en')
        const english = await renderToString(createPageApp())
        setLanguage('zh')
        assert.match(english, />1 \/ 2 samples</)
        assert.match(english, />0 \/ 1 sample</)
        assert.match(english, />1 sample</)
        assert.match(english, />0 samples</)
      }
      if (id === 'correlation') {
        const reset = html.match(/<button\b[^>]*aria-label="重置相关性设置"[^>]*>/)?.[0]
        assert.ok(reset)
        assert.doesNotMatch(reset, /\bdisabled\b/)
      }
      if (id === 'trades') {
        assert.doesNotMatch(html, /滑点|开仓类型|挂单价|触发价|参考价|估算影响/)
        assert.match(html, /title="原始品种：EURUSD"><b>汇总欧元<\/b>/)
        assert.match(html, /净盈亏/)
        assert.match(html, /平仓星期/)
        assert.match(html, /<td class="numeric">3747\.83<\/td><td class="numeric">3753\.21<\/td>/)
        assert.match(html, /<td class="numeric">—<\/td><td class="numeric">1\.23456789<\/td>/)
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

    const { default: RulesPage } = await server.ssrLoadModule('/src/pages/RulesPage.vue')
    const rule = { name: '突破', prefixes: ['EA_'], suffixes: ['_FIXED'], exactMatches: ['EA1'] }
    const rulesHtml = await renderToString(createSSRApp({
      setup() {
        const w = provideTradeWorkspace(createTradeWorkspace({ storage: {
          getItem: (key: string) => key === 'metatrader-analyzer-accounts'
            ? JSON.stringify({
              accounts: [{ ...linked, workspace: { ...linked.workspace, rules: [{ name: '账户策略', prefixes: ['A_'] }] } }],
              groups: [{ id: 'group:demo', name: '实盘组合', accountIds: [id], rules: [{ name: '组策略', suffixes: ['_RB'] }] }],
              activeId: id, globalRules: [rule],
            }) : null,
          setItem() {},
        } }))
        w.ruleName.value = '精确测试'
        w.ruleExactMatches.value = ['The Gold Reaper 8008']
        return () => h(RulesPage)
      },
    }))
    assert.doesNotMatch(rulesHtml, /role="tablist"|更改规则作用域|复制|移动|全部规则|仅当前/)
    assert.equal(rulesHtml.match(/class="table-wrap saved-data-table rule-table-wrap"/g)?.length, 2)
    assert.doesNotMatch(rulesHtml, /<h3|saved-data-empty/)
    assert.equal(rulesHtml.match(/新建规则\s*<\/button>/g)?.length, 1)
    const tables = [...rulesHtml.matchAll(/<table\b.*?<\/table>/gs)].map(([table]) => table)
    assert.equal(tables.length, 2)
    assert.match(tables[0], /<thead><tr><th scope="col">当前生效策略<\/th>/)
    assert.match(tables[1], /<thead><tr><th scope="col">其他策略<\/th>/)
    const ownerCells = [...rulesHtml.matchAll(/<td class="rule-owner-cell">(.*?)<\/td>/gs)].map(([, cell]) => cell)
    assert.equal(ownerCells.length, 3)
    const ownerClasses = ownerCells.map((cell) => cell.match(/<span class="([^"]+)"/)?.[1].split(' ').sort())
    assert.deepEqual(ownerClasses, [
      ['rule-remark-chip', 'tag'],
      ['global-rule', 'rule-remark-chip', 'tag'],
      ['group-rule', 'rule-remark-chip', 'tag'],
    ])
    assert.match(ownerCells[0], /title="[^"]*Example-Live[^"]*">Example linked account<\/span>/)
    assert.match(ownerCells[1], />全局<\/span>/)
    assert.match(ownerCells[2], />实盘组合<\/span>/)
    assert.doesNotMatch(ownerCells.join(''), />(账户|分组|报告)<\/span>/)
    assert.match(tables[0], /账户策略.*突破/s)
    assert.match(tables[1], /组策略/)
    const form = rulesHtml.match(/<form.*?<\/form>/s)?.[0] ?? ''
    assert.match(form, /归属.*?匹配条件.*?策略名称/s)
    assert.doesNotMatch(form, /所属分组|所属账户/)
    assert.match(form, /<form class="filters panel rule-editor" aria-label="新建规则"/)
    assert.match(form, /新建规则\s*<\/button>/)
    assert.match(form, /归属 · 全局通用/)
    assert.equal(form.match(/class="app-select-trigger"/g)?.length, 2)
    assert.doesNotMatch(form, /inline-editor|inline-form|清除筛选/)
    assert.ok(rulesHtml.indexOf(form) < rulesHtml.indexOf('当前生效策略'))
    assert.match(rulesHtml, /重置\s*<\/button>/)
    assert.equal(rulesHtml.match(/class="comment-picker app-select/g)?.length, 1)
    assert.match(rulesHtml, /匹配条件 · The Gold Reaper 8008/)
    const saveButton = rulesHtml.match(/<button\b[^>]*type="submit"[^>]*>/)?.[0]
    assert.ok(saveButton && !saveButton.includes('disabled'), '只选完整备注时也能保存')
    assert.match(rulesHtml, /<td class="saved-data-count">3<\/td>/)
    const cells = [...rulesHtml.matchAll(/<td class="rule-remarks-cell">(.*?)<\/td>/gs)]
    assert.equal(cells.length, 3)
    const globalPatterns = cells[1][1]
    assert.match(globalPatterns, /rule-pattern prefixes".*?<b>前缀<\/b>\s*<span>EA_<\/span>/s)
    assert.match(globalPatterns, /rule-pattern suffixes".*?<b>后缀<\/b>\s*<span>_FIXED<\/span>/s)
    assert.match(globalPatterns, /class="tag rule-remark-chip"[^>]*>EA1<\/span>/)
    assert.doesNotMatch(globalPatterns, /精确匹配|rule-pattern exactMatches/)
    const fetchBefore = globalThis.fetch
    globalThis.fetch = async () => Response.json(wireRoster({
      bridgeId: linked.bridgeSource.bridgeId,
      sources: [
        { id: 'a', label: 'MT5-1', platform: 'mt5', status: 'disconnected', login: '123', server: 'Example-Live', checkedAt: 3 },
      ],
      pending: [{ id: 'b', label: 'MT5-2', platform: 'mt5', status: 'mt5_ipc_unavailable', checkedAt: 3 }],
    }))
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
