import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { effectScope } from 'vue'
import { createTradeWorkspace, type TradeWorkspace } from '../../src/composables/useTradeWorkspace.ts'
import { reportAccountId, terminalAccountId, type LocalAccount } from '../../src/lib/metatrader/localAccounts.ts'
import { parseRows } from '../../src/lib/reports/importer.ts'

const accountsKey = 'metatrader-analyzer-accounts'
const connectionsKey = 'metatrader-analyzer-bridge-connections'
const identity = { login: '123', server: 'Example-Live', platform: 'mt5' } as const
const bridgeSource = {
  address: 'https://example.invalid:8765',
  bridgeId: '03fd3881-7622-4f84-878c-6a5ebfad3510',
  sourceId: 'terminal-a',
  captured: 250,
  platform: identity.platform,
}
const pairingCode = 'z'.repeat(43)

function fileAccount(id: string, backtest = false): LocalAccount {
  const { trades, report } = parseRows(backtest ? [
    ['Strategy Tester Report'], ['Expert:', 'Example EA'], ['Symbol:', 'EURUSD'], ['Initial Deposit:', 1000],
    ['#', 'Time', 'Type', 'Order', 'Size', 'Price', 'S/L', 'T/P', 'Profit', 'Balance'],
    [1, '2026.01.01 10:00:00', 'buy', 1, 0.1, 1.2, 0, 0],
    [2, '2026.01.02 11:00:00', 'close', 1, 0.1, 1.21, 0, 0, 12, 1012],
  ] : [
    ['Trade History Report'], ['Open Time', 'Close Time', 'Order', 'Symbol', 'Type', 'Volume', 'Profit'],
    ['2026.01.01 10:00:00', '2026.01.02 11:00:00', '1', 'EURUSD', 'buy', 0.1, 7],
  ])
  return {
    id,
    workspace: {
      account: backtest ? 'Example EA' : 'Example report', trades, report, initial: 1000, currency: 'USD',
      sourceMode: 'positions', rules: [{ name: 'Example rule', prefixes: ['Example'] }],
    },
  }
}

function clearedLinked(): LocalAccount {
  return {
    id: terminalAccountId(identity), identity, bridgeSource,
    workspace: {
      account: 'Example terminal', trades: [], report: null, initial: 3500, currency: 'EUR',
      sourceMode: 'deals', rules: [{ name: 'Terminal rule', prefixes: ['Terminal'] }],
    },
  }
}

function backup(value: unknown) {
  return new Blob([JSON.stringify(value)], { type: 'application/json' })
}

function setup(t: TestContext, accounts: LocalAccount[] = [], activeId = accounts[0]?.id, rememberCode = false) {
  const items = new Map([[accountsKey, JSON.stringify({ accounts, activeId })]])
  if (rememberCode) items.set(connectionsKey, JSON.stringify([{
    address: bridgeSource.address, bridgeId: bridgeSource.bridgeId, rememberPairingCode: true, pairingCode,
  }]))
  const state = { allowOverwrite: false, confirmations: 0, writes: 0, failWrite: false }
  const scope = effectScope()
  t.after(() => scope.stop())
  const workspace = scope.run(() => createTradeWorkspace({
    storage: {
      getItem: (key) => items.get(key) ?? null,
      setItem(key, value) {
        if (key === accountsKey) {
          state.writes++
          if (state.failWrite) throw new Error('Simulated storage write failure')
        }
        items.set(key, value)
      },
    },
    confirm: () => { state.confirmations++; return state.allowOverwrite },
  }))!
  const persisted = () => JSON.parse(items.get(accountsKey)!) as { accounts: LocalAccount[]; activeId?: string }
  return { workspace, state, persisted }
}

function captureBackup(workspace: TradeWorkspace, scope: 'current' | 'all') {
  const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const originalCreateURL = URL.createObjectURL
  const anchor = { href: '', download: '', click() {} }
  let blob: Blob | undefined
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { createElement: () => anchor },
  })
  URL.createObjectURL = (value) => {
    assert.ok(value instanceof Blob)
    blob = value
    return originalCreateURL(value)
  }
  try {
    workspace.downloadBackup(scope)
    assert.ok(blob)
    assert.match(anchor.download, /\.json$/)
    return blob
  } finally {
    URL.createObjectURL = originalCreateURL
    if (documentDescriptor) Object.defineProperty(globalThis, 'document', documentDescriptor)
    else Reflect.deleteProperty(globalThis, 'document')
  }
}

test('单个和全部备份实际导出与恢复，保留来源与账户设置，无配对码', async (t) => {
  const report = fileAccount('file:example-report')
  const tester = fileAccount('file:example-backtest', true)
  const linked = clearedLinked()
  const accounts = [report, tester, linked]
  const source = setup(t, accounts, tester.id, true)
  assert.equal(source.workspace.bridgeConnections.hasPairingCode(bridgeSource.address), true)

  const current = captureBackup(source.workspace, 'current')
  const currentData = JSON.parse(await current.text())
  assert.equal(currentData.version, 3)
  assert.deepEqual(currentData.accounts.map((item: LocalAccount) => item.id), [tester.id])
  assert.equal(currentData.activeId, tester.id)
  const single = setup(t)
  assert.equal(await single.workspace.restoreBackup(current), true)
  assert.equal(single.workspace.report.value?.kind, 'backtest')
  assert.equal(single.workspace.report.value?.platform, 'mt4')
  assert.equal(single.workspace.trades.value[0]?.net, 12)

  const all = captureBackup(source.workspace, 'all')
  const allText = await all.text()
  const allData = JSON.parse(allText)
  assert.equal(allData.version, 3)
  assert.deepEqual(allData.accounts.map((item: LocalAccount) => item.id).sort(), accounts.map((item) => item.id).sort())
  assert.equal(allData.activeId, tester.id)
  assert.ok(!allText.includes(pairingCode))
  assert.doesNotMatch(allText, /"pairingCode"|"rememberPairingCode"/)

  const unrelated = fileAccount('file:unrelated')
  const target = setup(t, [unrelated])
  assert.equal(await target.workspace.restoreBackup(all), true)
  assert.equal(target.state.confirmations, 0)
  assert.equal(target.state.writes, 1)
  assert.equal(target.persisted().activeId, tester.id)
  assert.deepEqual(new Set(target.workspace.accountOptions.value.map((item) => item.id)),
    new Set([...accounts, unrelated].map((item) => item.id)))
  assert.deepEqual(target.persisted().accounts.find((item) => item.id === unrelated.id)?.workspace,
    JSON.parse(JSON.stringify(unrelated.workspace)))
  target.workspace.switchAccount(report.id)
  assert.equal(target.workspace.report.value?.kind, undefined)
  assert.equal(target.workspace.trades.value[0]?.net, 7)
  target.workspace.switchAccount(linked.id)
  assert.deepEqual(target.workspace.activeBridgeSource.value, bridgeSource)
  assert.equal(target.workspace.bridgeConnections.hasPairingCode(bridgeSource.address), false)
  assert.equal(target.workspace.report.value, null)
  assert.deepEqual(target.workspace.trades.value, [])
  assert.equal(target.workspace.account.value, linked.workspace.account)
  assert.equal(target.workspace.currency.value, linked.workspace.currency)
  assert.equal(target.workspace.initial.value, linked.workspace.initial)
  assert.deepEqual(target.workspace.rules.value, linked.workspace.rules)
})

test('恢复 V2 同一账户须确认覆盖，旧报告和桥接账户各自保存', async (t) => {
  const linked = clearedLinked()
  const unrelated = fileAccount('file:unrelated')
  const { workspace, state, persisted } = setup(t, [linked, unrelated])
  const previous = {
    ...linked, bridgeSource: { ...bridgeSource, captured: 100 },
    workspace: { ...linked.workspace, rules: [] },
  }
  const v2 = backup({ version: 2, account: previous })
  const before = persisted()
  assert.equal(await workspace.restoreBackup(v2), false)
  assert.equal(state.confirmations, 1)
  assert.equal(state.writes, 0)
  assert.deepEqual(persisted(), before)
  assert.deepEqual(workspace.rules.value, linked.workspace.rules)

  state.allowOverwrite = true
  assert.equal(await workspace.restoreBackup(v2), true)
  assert.equal(state.confirmations, 2)
  assert.equal(workspace.activeBridgeSource.value?.captured, 100)
  assert.deepEqual(persisted().accounts.find((item) => item.id === unrelated.id), before.accounts[1])

  const legacy = fileAccount(linked.id)
  const legacyReport = {
    ...legacy, identity, workspace: {
      ...legacy.workspace, report: { ...legacy.workspace.report!, accountId: identity.login, server: identity.server },
    },
  }
  assert.equal(await workspace.restoreBackup(backup({ version: 2, account: legacyReport })), true)
  assert.equal(state.confirmations, 2)
  assert.equal(workspace.activeAccountId.value, reportAccountId(identity))
  assert.equal(workspace.activeBridgeSource.value, undefined)
  assert.equal(workspace.trades.value[0]?.net, 7)
  assert.equal(persisted().accounts.find((item) => item.id === linked.id)?.bridgeSource?.captured, 100)
})

test('多账号备份有无效记录、重复 ID 或写入失败时不恢复任何条目', async (t) => {
  const existing = fileAccount('file:existing')
  const report = fileAccount('file:another')
  const linked = clearedLinked()
  const { workspace, state, persisted } = setup(t, [existing])
  const before = persisted()
  const bundle = (accounts: unknown[]) => backup({ version: 3, accounts, activeId: report.id })
  const invalid = [
    { ...linked, workspace: { ...linked.workspace, initial: 0 } },
    report,
    { ...linked, bridgeSource: { ...bridgeSource, address: 'invalid origin' } },
  ]
  for (const item of invalid) {
    assert.equal(await workspace.restoreBackup(bundle([report, item])), false)
    assert.equal(state.writes, 0)
    assert.deepEqual(workspace.accountOptions.value.map((item) => item.id), [existing.id])
    assert.deepEqual(persisted(), before)
  }

  state.failWrite = true
  assert.equal(await workspace.restoreBackup(bundle([report, linked])), false)
  assert.equal(state.writes, 1)
  assert.deepEqual(workspace.accountOptions.value.map((item) => item.id), [existing.id])
  assert.deepEqual(persisted(), before)
  assert.equal(workspace.activeAccountId.value, existing.id)
})

test('IndexedDB 账户库加载完成前不读取或恢复备份', async (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB')
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    value: { open: () => ({}) },
  })
  try {
    const { workspace, state } = setup(t)
    let reads = 0
    assert.equal(workspace.accountsReady.value, false)
    assert.equal(await workspace.restoreBackup({ async text() { reads++; return '{}' } }), false)
    assert.equal(reads, 0)
    assert.equal(state.confirmations, 0)
    assert.equal(state.writes, 0)
  } finally {
    if (original) Object.defineProperty(globalThis, 'indexedDB', original)
    else Reflect.deleteProperty(globalThis, 'indexedDB')
  }
})
