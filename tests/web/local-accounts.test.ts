import test from 'node:test'
import assert from 'node:assert/strict'
import { effectScope } from 'vue'
import * as XLSX from 'xlsx'
import { createTradeWorkspace } from '../../src/composables/useTradeWorkspace.ts'
import { reportAccountId } from '../../src/lib/metatrader/localAccounts.ts'

function workbookFile(rows: unknown[][], name: string) {
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows))
  return new File([XLSX.write(workbook, { type: 'array', bookType: 'xlsx' })], name)
}

function report(server: string, profit: number, embeddedServer = true) {
  const rows = [
    ['账户:', embeddedServer ? `123 (USD, ${server})` : '123'],
    ['服务器:', server],
    ['货币:', 'USD'],
    ['时间', '品种', '类型', '手数', '盈利', '备注'],
    ['2026-01-02 13:00:00', 'XAUUSD', 'sell', 0.5, profit, 'EA_demo'],
  ]
  return workbookFile(rows, `${server}.xlsx`)
}

test('同号异服的 Excel 数据分别保存，更新历史时保留同一账号的设置和规则', async () => {
  const scope = effectScope()
  const w = scope.run(() => createTradeWorkspace({ storage: null, confirm: () => true }))!
  try {
    assert.equal(w.trades.value.length, 0)
    assert.equal(w.accountOptions.value.length, 0)
    await w.loadFile(report('Broker-A', 30))
    const a = reportAccountId({ login: '123', server: 'Broker-A' })
    const b = reportAccountId({ login: '123', server: 'Broker-B' })
    assert.equal(w.activeAccountId.value, a)
    assert.match(w.accountOptions.value[0]?.detail ?? '', /(?:^| · )导入的报告(?: · |$)/)
    w.account.value = '账户甲'
    w.ruleName.value = '策略甲'
    w.rulePrefixes.value = ['EA_']
    await w.addRule([w.activeAccountId.value])
    await w.loadFile(report('Broker-B', 55, false))
    assert.equal(w.activeAccountId.value, b)
    assert.equal(w.rules.value.length, 0)
    assert.equal(w.trades.value[0].net, 55)
    assert.equal(w.accountOptions.value.length, 2)

    await w.loadFile(report('broker-a', 42))
    assert.equal(w.activeAccountId.value, a)
    assert.equal(w.accountOptions.value.length, 2)
    assert.equal(w.account.value, '账户甲')
    assert.equal(w.rules.value[0].name, '策略甲')
    assert.equal(w.trades.value[0].net, 42)

    await w.removeAccount(a)
    assert.equal(w.activeAccountId.value, b)
    assert.equal(w.rules.value.length, 0)
    assert.deepEqual(w.accountOptions.value.map((item) => item.id), [b])
    assert.equal(w.trades.value[0].net, 55)
  } finally {
    scope.stop()
  }
})

test('旧清空条目从切换列表移除，逐项和批量删除都能保存', async () => {
  const snapshots = new Map<string, string>()
  let confirmed = false
  let failWrite = false
  const storage = {
    getItem: (key: string) => snapshots.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (failWrite) throw new Error('Simulated storage failure')
      snapshots.set(key, value)
    },
  }
  const scope = effectScope()
  const openWorkspace = () => scope.run(() => createTradeWorkspace({ storage, confirm: () => confirmed }))!
  try {
    const w = openWorkspace()
    await w.loadFile(report('Broker-A', 30))
    const a = w.activeAccountId.value
    await w.loadFile(report('Broker-B', 55))
    const b = w.activeAccountId.value
    const key = 'metatrader-analyzer-accounts'
    const stored = JSON.parse(snapshots.get(key)!)
    const cleared = {
      id: 'file:old-cleared',
      workspace: { ...stored.accounts[0].workspace, account: 'Old cleared report', report: null, trades: [] },
    }
    snapshots.set(key, JSON.stringify({ accounts: [...stored.accounts, cleared], activeId: cleared.id }))
    const reopened = openWorkspace()
    assert.deepEqual(reopened.accountOptions.value.map((item) => item.id), [a, b])
    assert.equal(reopened.activeAccountId.value, a)
    assert.ok(reopened.savedAccounts.value.some((item) => item.id === cleared.id))

    await reopened.removeAccount(b)
    assert.equal(reopened.savedAccounts.value.length, 3)
    confirmed = true
    failWrite = true
    await reopened.removeAccount(b)
    assert.equal(reopened.savedAccounts.value.length, 3)

    failWrite = false
    await reopened.removeAccount(b)
    assert.equal(reopened.activeAccountId.value, a)
    assert.deepEqual(openWorkspace().accountOptions.value.map((item) => item.id), [a])
    await reopened.removeAllAccounts()
    assert.equal(reopened.activeAccountId.value, 'local')
    assert.deepEqual(reopened.savedAccounts.value, [])
    assert.deepEqual(openWorkspace().accountOptions.value, [])
  } finally {
    scope.stop()
  }
})

test('浏览器备用存储保留不同服务器的账户历史和活动账户', async () => {
  const snapshots = new Map<string, string>()
  const storage = {
    getItem: (key: string) => snapshots.get(key) ?? null,
    setItem: (key: string, value: string) => { snapshots.set(key, value) },
  }
  const scope = effectScope()
  try {
    const w = scope.run(() => createTradeWorkspace({ storage }))!
    await w.loadFile(report('Broker-A', 30))
    await w.loadFile(report('Broker-B', 55))

    const reopened = scope.run(() => createTradeWorkspace({ storage }))!
    assert.equal(reopened.activeIdentity.value?.server, 'Broker-B')
    assert.equal(reopened.trades.value[0]?.net, 55)
    reopened.switchAccount(reportAccountId({ login: '123', server: 'Broker-A' }))
    assert.equal(reopened.activeIdentity.value?.server, 'Broker-A')
    assert.equal(reopened.trades.value[0]?.net, 30)
  } finally {
    scope.stop()
  }
})

test('MT4/MT5 回测与同账号的账户历史独立保存，重新打开仍标记回测', async () => {
  const snapshots = new Map<string, string>()
  const storage = {
    getItem: (key: string) => snapshots.get(key) ?? null,
    setItem: (key: string, value: string) => { snapshots.set(key, value) },
  }
  const scope = effectScope()
  const account = ['Account:', '123 (USD, Broker-A-Fake)']
  const open = '2026.01.02 10:00'
  const close = '2026.01.02 13:00'
  const filename = 'Example EA.xlsx'
  const mt4ClosedHeader = ['Ticket', 'Open Time', 'Type', 'Size', 'Item', 'Price', 'Close Time', 'Close Price', 'Profit']
  const mt5ClosedHeader = ['Position', 'Time', 'Type', 'Volume', 'Symbol', 'Price', 'Close Time', 'Close Price', 'Profit']
  const testerHeader = ['#', 'Time', 'Type', 'Order', 'Size', 'Price', 'S/L', 'T/P', 'Profit', 'Balance']
  const dealsHeader = ['Time', 'Deal', 'Symbol', 'Type', 'Entry', 'Size', 'Price', 'Order', 'Profit', 'Balance']
  const cases = [
    {
      platform: 'mt4',
      live: [account, ['Closed Transactions:'], mt4ClosedHeader, [13, open, 'buy', 0.1, 'EURUSD', 1.2, close, 1.21, 6]],
      backtest: [
        ['Strategy Tester Report'], account, ['Symbol:', 'EURUSD'], ['Initial Deposit:', 1000],
        testerHeader, [1, open, 'buy', 13, 0.1, 1.2, 0, 0], [2, close, 't/p', 13, 0.1, 1.21, 0, 0, 17, 1017],
      ],
      liveNet: 6,
      testNet: 17,
    },
    {
      platform: 'mt5',
      live: [['Trade History Report'], account, mt5ClosedHeader, [13, open, 'buy', 0.1, 'EURUSD', 1.2, close, 1.21, 8]],
      backtest: [
        ['Strategy Tester Report'], account, ['Expert:', 'Example EA'], ['Initial Deposit:', 1000],
        ['Deals'], dealsHeader, [open, 1, 'EURUSD', 'buy', 'in', 0.1, 1.2, 13, 0, 1000],
        [close, 2, 'EURUSD', 'sell', 'out', 0.1, 1.21, 14, 23, 1023],
      ],
      liveNet: 8,
      testNet: 23,
    },
  ] as const
  try {
    const workspace = scope.run(() => createTradeWorkspace({ storage }))!
    const imported: Array<{ id: string; live: string; testNet: number; liveNet: number; platform: string }> = []
    for (const example of cases) {
      const liveId = reportAccountId({ login: '123', server: 'Broker-A-Fake', platform: example.platform })
      await workspace.loadFile(workbookFile(example.live.map((row) => [...row]), filename))
      assert.equal(workspace.activeAccountId.value, liveId, workspace.error.value)
      assert.equal(workspace.trades.value[0]?.net, example.liveNet)
      assert.equal(workspace.accountOptions.value.find((option) => option.id === liveId)?.backtest, '')
      workspace.ruleName.value = 'Live strategy'
      workspace.rulePrefixes.value = ['Live']
      await workspace.addRule([workspace.activeAccountId.value])
      assert.equal(workspace.rules.value.length, 1)

      await workspace.loadFile(workbookFile(example.backtest.map((row) => [...row]), filename))
      const id = workspace.activeAccountId.value
      assert.notEqual(id, liveId, workspace.error.value)
      assert.equal(workspace.activeIdentity.value, undefined)
      assert.equal(workspace.canRefreshTerminal.value, false)
      assert.equal(workspace.report.value?.kind, 'backtest')
      assert.equal(workspace.report.value?.platform, example.platform)
      assert.equal(workspace.trades.value[0]?.net, example.testNet)
      assert.equal(workspace.rules.value.length, 0)
      const option = workspace.accountOptions.value.find((option) => option.id === id)
      assert.equal(option?.backtest, `${example.platform.toUpperCase()} 回测`)
      assert.equal(option?.detail, `${example.platform.toUpperCase()} 回测 · 导入的报告`)
      imported.push({ id, live: liveId, platform: example.platform, testNet: example.testNet, liveNet: example.liveNet })
    }

    const reopened = scope.run(() => createTradeWorkspace({ storage }))!
    assert.equal(reopened.activeAccountId.value, imported.at(-1)?.id)
    assert.equal(reopened.accountOptions.value.filter((option) => option.backtest).length, 2)
    for (const saved of imported) {
      reopened.switchAccount(saved.live)
      assert.equal(reopened.trades.value[0]?.net, saved.liveNet)
      assert.equal(reopened.rules.value[0]?.name, 'Live strategy')
      assert.equal(reopened.accountOptions.value.find((option) => option.id === saved.live)?.backtest, '')
      assert.match(reopened.accountOptions.value.find((option) => option.id === saved.live)?.detail ?? '', /(?:^| · )导入的报告(?: · |$)/)
      reopened.switchAccount(saved.id)
      assert.equal(reopened.report.value?.kind, 'backtest')
      assert.equal(reopened.report.value?.platform, saved.platform)
      assert.equal(reopened.trades.value[0]?.net, saved.testNet)
      assert.match(reopened.accountOptions.value.find((option) => option.id === saved.id)?.backtest ?? '', /回测|backtest/i)
    }
  } finally {
    scope.stop()
  }
})
