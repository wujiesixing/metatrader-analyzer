import test from 'node:test'
import assert from 'node:assert/strict'
import { parseSavedWorkspace } from '../../src/lib/workspaceValidation.ts'
import { parseRows } from '../../src/lib/reports/importer.ts'
import { readAccount, terminalAccountId } from '../../src/lib/metatrader/localAccounts.ts'
import type { Trade } from '../../src/types/trading.ts'
const sampleTrade = (id: string): Trade => ({
  id,
  time: '2025-01-02T12:00:00',
  symbol: 'EURUSD',
  direction: 'buy',
  volume: 0.1,
  profit: 10,
  commission: -1,
  swap: 0,
  net: 9,
  magic: '',
  strategy: '示例策略',
  comment: '示例策略',
})
const saved = () => ({
  trades: [sampleTrade('1'), sampleTrade('2')],
  initial: 1000,
  currency: 'USD',
  rules: [{ name: '测试EA', prefixes: ['EA_'] }],
  account: '测试账户',
  sourceMode: 'positions',
  report: null,
})
test('没有关联报告的账户快照可正常恢复', () => {
  const result = parseSavedWorkspace(saved())
  assert.ok(result)
  assert.equal(result.report, null)
  assert.deepEqual(result.rules[0].prefixes, ['EA_'])
  assert.equal(result.trades.length, 2)
})
test('前缀、后缀和精确匹配可单独或组合恢复，拒绝空规则及格式错误的条件', () => {
  const parseRule = (patterns: object) => parseSavedWorkspace({ ...saved(), rules: [{ name: 'EA', ...patterns }] })
  for (const patterns of [{ suffixes: ['_L'] }, { prefixes: [], suffixes: ['_L'] }, { exactMatches: ['GOLD'] },
    { prefixes: [' ', 'EA '], suffixes: [' END', '  '] },
    { prefixes: ['L_'], suffixes: ['_S'], exactMatches: ['EA'] }]) {
    assert.deepEqual(parseRule(patterns)?.rules, [{ name: 'EA', ...patterns }])
  }
  for (const patterns of [{}, { prefixes: [], suffixes: [] }, { suffixes: [''] }, { suffixes: null },
    { exactMatches: [] }, { exactMatches: [' '] }, { exactMatches: 'EA' }, { prefixes: ['EA'], exactMatches: [null] },
    { suffixes: '_L' }, { prefixes: ['EA'], suffixes: [42] }, { prefixes: 'EA', suffixes: ['_L'] }]) {
    assert.equal(parseRule(patterns), null)
  }
})
test('拒绝错误交易、账户参数和策略规则，不把未知JSON直接断言为模型', () => {
  assert.equal(parseSavedWorkspace(null), null)
  assert.equal(parseSavedWorkspace({ ...saved(), initial: '1000' }), null)
  assert.equal(parseSavedWorkspace({ ...saved(), currency: 'invalid' }), null)
  assert.equal(
    parseSavedWorkspace({
      ...saved(),
      trades: [{ ...saved().trades[0], net: '50' }],
    }),
    null,
  )
  assert.equal(
    parseSavedWorkspace({
      ...saved(),
      rules: [{ name: 'EA', prefixes: [''] }],
    }),
    null,
  )
})
test('验证嵌套报告数组，防止恢复后余额或未平仓组件崩溃', () => {
  const { report } = parseRows([
    ['时间', '品种', '类型', '利润'],
    ['2026.10.01', 'XAUUSD', 'buy', 50],
  ])
  const result = parseSavedWorkspace({ ...saved(), report })
  assert.ok(result)
  assert.equal(
    parseSavedWorkspace({
      ...saved(),
      report: { ...report, openPositions: null },
    }),
    null,
  )
  assert.equal(
    parseSavedWorkspace({
      ...saved(),
      report: {
        ...report,
        balanceCurve: [{ time: 'bad', balance: 'oops', drawdown: 0, cashFlow: 0 }],
      },
    }),
    null,
  )
})

function savedTester() {
  const { trades, report } = parseRows([
    ['Expert:', 'Example EA'],
    ['Initial Deposit:', 1000],
    ['Time', 'Deal', 'Symbol', 'Type', 'Entry', 'Volume', 'Price', 'Order', 'Profit', 'Balance'],
    ['2025.01.01 09:00:00', 1, '', 'balance', '', 0, 0, 0, 1000, 1000],
    ['2025.01.01 10:00:00', 2, 'EURUSD', 'buy', 'in', 0.1, 1.11, 20, 0, 1000],
    ['2025.01.02 11:00:00', 3, 'EURUSD', 'sell', 'out', 0.1, 1.12, 21, 10, 1010],
  ])
  return { ...saved(), trades, report }
}

test('旧回测快照恢复标识并保留交易、账本和策略', () => {
  const workspace = savedTester()
  const restored = readAccount({ id: 'file:legacy', workspace })
  assert.ok(restored)
  assert.deepEqual(restored.workspace, {
    ...workspace,
    report: { ...workspace.report, kind: 'backtest', platform: 'mt5' },
  })
  assert.equal(workspace.report.kind, undefined)
  assert.equal(workspace.report.platform, undefined)

  const mt4 = { ...workspace, report: { ...workspace.report, cashflows: [], platform: 'mt4' } }
  assert.equal(readAccount({ id: 'file:legacy-mt4', workspace: mt4 })?.workspace.report?.kind, 'backtest')
  const explicit = { ...mt4, report: { ...mt4.report, expert: undefined, kind: 'backtest' } }
  assert.deepEqual(readAccount({ id: 'file:marked', workspace: explicit })?.workspace, explicit)
})

test('缺少回测来源证据的旧快照继续正常恢复', () => {
  const workspace = savedTester()
  for (const report of [
    null,
    { ...workspace.report, expert: undefined },
    { ...workspace.report, initialDeposit: undefined },
    { ...workspace.report, cashflows: [] },
    { ...workspace.report, initialDeposit: 500 },
    { ...workspace.report, accountId: '123' },
  ]) {
    const input = { ...workspace, account: 'Example MT5 backtest', report }
    assert.deepEqual(readAccount({ id: 'file:unknown', workspace: input })?.workspace, input)
  }
  const identity = { login: '123', server: 'Example-Live', platform: 'mt5' } as const
  const id = terminalAccountId(identity)
  assert.deepEqual(readAccount({ id, identity, workspace })?.workspace, workspace)
  assert.deepEqual(readAccount({ id: 'local', workspace })?.workspace, workspace)
  assert.deepEqual(readAccount({ id: 'file:old', bridgeSource: {}, workspace })?.workspace, workspace)
})
