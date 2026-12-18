import test from 'node:test'
import assert from 'node:assert/strict'
import { effectScope } from 'vue'
import { emptyWorkspace } from '../../src/composables/useAccountLibrary.ts'
import { createTradeWorkspace } from '../../src/composables/useTradeWorkspace.ts'
import { terminalAccountId } from '../../src/lib/metatrader/localAccounts.ts'
import type { AccountBackup } from '../../src/lib/metatrader/accountBackup.ts'
import type { ClassificationRule } from '../../src/types/trading.ts'

const rule = { name: '突破', prefixes: ['EA_', 'SCALP_'], suffixes: ['_LONG', '_SHORT'], exactMatches: ['GOLD_1'] }
const global = 'global'
const auto = 'group:auto'
const manual = 'group:manual'
const report = 'file:report'
const address = 'https://bridge.example:8443'

function linked(login: string) {
  const identity = { login, server: 'Broker', platform: 'mt5' as const }
  const id = terminalAccountId(identity)
  const bridgeSource = {
    platform: 'mt5', address, bridgeId: '03fd3881-7622-4f84-878c-6a5ebfad3510',
    sourceId: login, syncCursor: 'unchanged', terminalOrder: Number(login),
  }
  return { id, identity, bridgeSource }
}
const a = linked('1').id
const b = linked('2').id

function fixture(source: string, otherRules: ClassificationRule[] = [], secondSymbol?: string) {
  const scope = effectScope()
  const key = 'metatrader-analyzer-accounts'
  const trades = [{
    id: 'trade', time: '2026-01-01T10:00:00', symbol: 'XAUUSD', direction: 'buy',
    volume: 1, strategy: 'original', magic: '', comment: 'EA_beta', net: 3, profit: 3, commission: 0, swap: 0,
  }]
  const rules = (id: string) => id === source ? [rule] : id === b ? otherRules : []
  const accounts = [linked('1'), linked('2'), { id: report }].map((item) => ({
    ...item, workspace: {
      ...emptyWorkspace(),
      trades: item.id === b && secondSymbol ? [{ ...trades[0], symbol: secondSymbol, comment: '' }] : trades,
      rules: rules(item.id),
    },
  }))
  const groups = [
    { id: auto, name: '自动', bridgeAddress: address, accountIds: [a, b], rules: rules(auto) },
    { id: manual, name: '手动', accountIds: [a, report], rules: rules(manual) },
  ]
  let fail = false
  let writes = 0
  let saved = JSON.stringify({ accounts, groups, globalRules: rules(global), activeId: a })
  const storage = {
    getItem: (name: string) => name === key ? saved : null,
    setItem(name: string, value: string) {
      if (name !== key) return
      if (fail) throw new Error('Storage full')
      writes++
      saved = value
    },
  }
  const open = () => scope.run(() => createTradeWorkspace({ storage, confirm: () => true }))!
  const w = open()
  const get = (id: string, app = w) => id === global ? app.globalRules.value :
    [...app.archivedAccounts.value, ...app.archivedGroups.value].find((entry) => entry.id === id)?.rules ?? []
  return { w, get, open, saved: () => saved, writes: () => writes, fail: () => { fail = true }, stop: () => scope.stop() }
}

test('账户组按成员规则展开绩效，沿用原始策略与品种且不重复计算同名成员', async (t) => {
  const f = fixture(a, [{ kind: 'symbol', name: 'XAUUSD', exactMatches: ['GOLD'] }], 'GOLD')
  t.after(f.stop)
  const { w } = f
  await w.switchAccount(auto)
  w.navigateTo('analysis')
  w.performanceSplit.value = 'symbol'
  w.filters.value = { ...w.filters.value, symbols: ['XAUUSD'] }
  assert.deepEqual(w.symbolStats.value.map(s => [s.name, s.count]), [['GOLD', 1], ['XAUUSD', 1]])
  assert.equal(w.stats.value.count, 2)
  w.performanceSplit.value = 'strategy'
  w.filters.value = { ...w.filters.value, strategies: [rule.name] }
  assert.deepEqual(w.strategyStats.value.map(s => [s.name, s.net]), [['original', 3]])
  assert.deepEqual(w.activeTrades.value.map(t => t.sourceAccountId), [a])
  w.performanceSplit.value = 'account'
  assert.equal(w.performanceDetail.value, undefined)
  assert.deepEqual(w.accountStats.value.map(s => s.key), [a])
})

test('品种与同名策略分别归类，分组、筛选、搜索、持久化和恢复均保留原始品种', async (t) => {
  const f = fixture(global, [], 'GOLD')
  t.after(f.stop)
  const { w } = f
  w.navigateTo('symbols')
  assert.deepEqual(w.ruleTargets.value, [global])
  w.ruleTargets.value = [a, auto, manual]
  assert.deepEqual(w.ruleValueCounts.value, [{ value: 'XAUUSD', count: 2 }, { value: 'GOLD', count: 1 }])
  w.ruleTargets.value = [global]
  assert.equal(w.claimedPatterns('exactMatches').size, 0)
  w.ruleName.value = rule.name
  w.ruleExactMatches.value = ['XAUUSD', 'GOLD', 'GOLD_1']
  await w.addRule()
  assert.equal(w.ruleError.value, '')
  assert.equal(w.ruleTables.value.current.length, 1)
  assert.equal(w.ruleTables.value.current[0].rule.kind, 'symbol')
  assert.equal(w.resolved.value[0].strategy, rule.name)
  assert.equal(w.resolved.value[0].symbol, rule.name)
  assert.equal(w.trades.value[0].symbol, 'XAUUSD')
  w.openRuleEditor(w.ruleTables.value.current[0])
  w.navigateTo('strategies')
  assert.equal(w.originalRule.value, undefined)
  assert.deepEqual(w.ruleExactMatches.value, [])
  assert.deepEqual(w.ruleTables.value.current.map((row) => row.rule), [rule])

  const restored = f.open()
  await restored.switchAccount(auto)
  assert.deepEqual(restored.symbols.value, [rule.name])
  assert.deepEqual(restored.filterFacets.value.symbols, [rule.name])
  assert.deepEqual(restored.corrFilterFacets.value.symbols, [rule.name])
  assert.deepEqual(restored.symbolStats.value.map(({ name, count }) => [name, count]), [[rule.name, 2]])
  restored.navigateTo('trades')
  restored.search.value = 'gold'
  assert.equal(restored.tableTrades.value.length, 1)
  assert.equal(restored.tableTrades.value[0].originalSymbol, 'GOLD')
  assert.equal(restored.tableTrades.value[0].strategy, 'original')
  restored.search.value = rule.name
  assert.equal(restored.tableTrades.value.length, 2)
  const snapshot: AccountBackup = JSON.parse(f.saved())
  snapshot.accounts = snapshot.accounts.filter((entry) => entry.workspace.trades.length)
  assert.deepEqual(snapshot.accounts.map((entry) => entry.workspace.trades[0].symbol), ['XAUUSD', 'GOLD', 'XAUUSD'])
  assert.equal(f.saved().includes('originalSymbol'), false)
  const backup = (rules: ClassificationRule[]) => new Blob([JSON.stringify({
    version: 4, ...snapshot, globalRules: rules,
  })]) as File
  restored.navigateTo('symbols')
  await restored.clearGlobalRules()
  assert.deepEqual(restored.globalRules.value, [rule])
  assert.deepEqual(restored.symbols.value, ['GOLD', 'XAUUSD'])
  assert.ok(await restored.restoreBackup(backup(snapshot.globalRules.filter((r) => r.kind === 'symbol'))))
  assert.equal(restored.globalRules.value.length, 2)
  assert.deepEqual(restored.symbols.value, [rule.name])
})

test('品种规则按分组、成员、全局的优先级生效，编辑和删除后立即重算，不对统一名重复套用规则', async (t) => {
  const f = fixture(a, [{ kind: 'symbol', name: 'GOLD', suffixes: ['.m'] }], 'XAUUSD.m')
  t.after(f.stop)
  const { w } = f
  w.navigateTo('symbols')
  w.rulePrefixes.value = ['XAU']
  await w.addRule([global])
  w.ruleExactMatches.value = ['GOLD']
  w.ruleName.value = '不应二次匹配'
  await w.addRule([global])
  assert.deepEqual(w.symbols.value, ['XAU'])
  await w.switchAccount(auto)
  assert.deepEqual(w.symbols.value, ['GOLD', 'XAU'])
  w.rulePrefixes.value = ['XAU']
  w.ruleName.value = '黄金'
  await w.addRule([auto, manual])
  assert.deepEqual(w.symbols.value, ['黄金'])
  const row = w.ruleTables.value.current[0]
  assert.deepEqual(new Set(row.ids), new Set([auto, manual]))
  w.openRuleEditor(row)
  w.ruleName.value = 'XAUUSD'
  await w.addRule()
  assert.deepEqual(w.symbols.value, ['XAUUSD'])
  await w.removeRule(w.ruleTables.value.current[0])
  assert.deepEqual(w.symbols.value, ['GOLD', 'XAU'])
  assert.deepEqual(f.get(a), [rule])
})

test('编辑归属跨全局、自动组、手动组、账户和报告，单次提交不改交易与当前账户', async (t) => {
  const scopes = [global, a, b, auto, manual, report]
  for (const from of scopes) {
    for (const to of scopes) {
      if (from === to) continue
      const f = fixture(from)
      t.after(f.stop)
      const { w } = f
      w.openRuleEditor({ ids: [from], rule })
      w.ruleTargets.value = [to]
      await w.addRule()
      assert.equal(w.ruleError.value, '')
      assert.equal(w.originalRule.value, undefined)
      assert.equal(f.writes(), 1)
      for (const app of [w, f.open()]) {
        assert.deepEqual(f.get(from, app), [])
        assert.deepEqual(f.get(to, app), [rule])
        assert.equal(app.activeAccountId.value, a)
        assert.equal(app.trades.value[0].net, 3)
        assert.equal(app.activeBridgeSource.value?.syncCursor, 'unchanged')
        assert.deepEqual(app.savedGroups.value.find((g) => g.id === auto)?.accountIds, [a, b])
        assert.deepEqual(app.savedGroups.value.find((g) => g.id === manual)?.accountIds, [a, report])
      }
    }
  }
})

test('多选账户和报告只显示一行，重载可回显、改名和取消部分归属', async (t) => {
  const f = fixture(global)
  t.after(f.stop)
  const { w } = f
  assert.deepEqual(w.ruleTargets.value, [global])
  w.ruleTargets.value = [a, b, report]
  assert.deepEqual(w.ruleValueCounts.value, [{ value: 'EA_beta', count: 3 }])
  w.ruleSuffixes.value = ['_beta']
  assert.equal(w.ruleName.value, '_beta')
  w.rulePrefixes.value = ['Another']
  assert.equal(w.ruleName.value, '_beta')
  await w.addRule()
  assert.deepEqual(w.ruleTargets.value, [global])
  assert.equal(f.writes(), 1)
  assert.equal(w.ruleTables.value.current.length, 2)
  assert.equal(w.ruleTables.value.other.length, 0)
  assert.notEqual(f.get(a)[0].suffixes, f.get(b)[0].suffixes)
  const restored = f.open()
  const row = restored.ruleTables.value.current[0]
  assert.deepEqual(new Set(row.ids), new Set([a, b, report]))
  restored.openRuleEditor(row)
  assert.deepEqual(restored.ruleTargets.value, row.ids)
  assert.equal(restored.claimedPatterns('suffixes').size, 0)
  restored.ruleName.value = '新策略'
  restored.ruleTargets.value = [b, report]
  await restored.addRule()
  assert.equal(f.writes(), 2)
  assert.deepEqual(f.get(a, restored), [])
  assert.equal(f.get(b, restored)[0].name, '新策略')
  assert.equal(f.get(report, restored)[0].name, '新策略')
  assert.deepEqual(restored.ruleTables.value.current.map((r) => r.rule.name), [rule.name])
  assert.equal(restored.ruleTables.value.other.length, 1)
  await restored.switchAccount(b)
  assert.deepEqual(restored.ruleTables.value.current.map((r) => r.rule.name), ['新策略', rule.name])
  assert.equal(restored.ruleTables.value.other.length, 0)
  await restored.removeRule(restored.ruleTables.value.current[0])
  assert.deepEqual(f.get(b, restored), [])
  assert.deepEqual(f.get(report, restored), [])
  assert.deepEqual(f.get(global, restored), [rule])
})

test('多选分组去重成员，列表按当前归属切换，成员归类优先级不变', async (t) => {
  const f = fixture(a)
  t.after(f.stop)
  const { w } = f
  w.ruleTargets.value = [auto, manual]
  assert.deepEqual(w.ruleValueCounts.value, [{ value: 'EA_beta', count: 3 }])
  w.rulePrefixes.value = ['EA_']
  assert.equal(w.ruleName.value, 'EA_')
  w.ruleName.value = '组内'
  w.ruleSuffixes.value = ['_alpha']
  assert.equal(w.ruleName.value, '组内')
  await w.addRule()
  assert.deepEqual(w.ruleTables.value.current.map((r) => r.rule.name), [rule.name])
  assert.deepEqual(w.ruleTables.value.other.map((r) => r.rule.name), ['组内'])
  await w.switchAccount(auto)
  assert.deepEqual(w.ruleTables.value.current.map((r) => r.rule.name), ['组内'])
  assert.deepEqual(w.ruleTables.value.other.map((r) => r.rule.name), [rule.name])
  assert.deepEqual(w.resolved.value.map((x) => x.strategy), ['组内', '组内'])
  w.openRuleEditor(w.ruleTables.value.current[0])
  assert.deepEqual(new Set(w.ruleTargets.value), new Set([manual, auto]))
  w.ruleTargets.value = [global]
  await w.addRule()
  assert.equal(f.get(auto).length, 0)
  assert.equal(f.get(manual).length, 0)
  assert.deepEqual(w.resolved.value.map((x) => x.strategy).sort(), ['组内', rule.name].sort())
})

test('分组、成员、报告混选，备注不重复，持久化后仍作为一条规则整体编辑', async (t) => {
  const f = fixture('unused')
  t.after(f.stop)
  const { w } = f
  w.ruleTargets.value = [auto, manual, a, report]
  assert.deepEqual(w.ruleValueCounts.value, [{ value: 'EA_beta', count: 3 }])
  w.rulePrefixes.value = ['EA_']
  await w.addRule()
  assert.equal(f.writes(), 1)
  const restored = f.open()
  const row = restored.ruleTables.value.current[0]
  assert.deepEqual(new Set(row.ids), new Set([a, auto, manual, report]))
  assert.equal(restored.ruleTables.value.current.length, 1)
  assert.equal(restored.ruleTables.value.other.length, 0)
  await restored.switchAccount(b)
  assert.equal(restored.ruleTables.value.current.length, 0)
  assert.equal(restored.ruleTables.value.other.length, 1)
  await restored.switchAccount(auto)
  assert.equal(restored.ruleTables.value.current.length, 1)
  assert.equal(restored.ruleTables.value.other.length, 0)
  restored.openRuleEditor(restored.ruleTables.value.current[0])
  assert.deepEqual(new Set(restored.ruleTargets.value), new Set(row.ids))
  restored.ruleTargets.value = [manual, b]
  restored.ruleName.value = '新组合'
  await restored.addRule()
  const reopened = f.open()
  for (const id of [a, auto, report]) assert.deepEqual(f.get(id, reopened), [])
  for (const id of [manual, b]) assert.equal(f.get(id, reopened)[0].name, '新组合')
  assert.equal(reopened.ruleTables.value.other.length, 1)
  await reopened.removeRule(reopened.ruleTables.value.other[0])
  assert.deepEqual(f.open().ruleTables.value, { current: [], other: [] })
})

test('独立创建的同名同条件规则不会合并，精确匹配不自动命名，手填名称不覆盖', async (t) => {
  const f = fixture('unused')
  t.after(f.stop)
  const { w } = f
  for (const id of [a, b]) {
    w.ruleTargets.value = [id]
    w.ruleExactMatches.value = ['EA_beta']
    assert.equal(w.ruleName.value, '')
    w.ruleName.value = '自定义'
    w.rulePrefixes.value = ['EA_']
    assert.equal(w.ruleName.value, '自定义')
    await w.addRule()
  }
  assert.deepEqual(w.ruleTables.value.current[0].ids, [a])
  assert.deepEqual(w.ruleTables.value.other[0].ids, [b])
  w.openRuleEditor(w.ruleTables.value.other[0])
  w.ruleName.value = '  '
  w.ruleSuffixes.value = ['_X']
  assert.equal(w.ruleName.value, '_X')
  await w.addRule()
  assert.equal(f.get(a)[0].name, '自定义')
  assert.equal(f.get(b)[0].name, '_X')
})

test('任一目标同名或冲突、来源变更、目标失效或存储失败都不部分写入', async (t) => {
  for (const existing of [
    { name: rule.name, prefixes: ['other'] },
    { name: '其他', prefixes: ['EA'] },
    { name: '其他', suffixes: ['LONG'] },
    { name: '其他', exactMatches: ['GOLD_1'] },
    { name: '其他', prefixes: ['GOLD_'] },
    { name: '其他', suffixes: ['_1'] },
  ]) {
    const f = fixture(a, [existing])
    t.after(f.stop)
    f.w.openRuleEditor({ ids: [a], rule })
    f.w.ruleTargets.value = [report, b]
    await f.w.addRule()
    assert.match(f.w.ruleError.value, /同名|匹配/)
    assert.equal(f.w.originalRule.value?.rule.name, rule.name)
    assert.deepEqual(f.get(a), [rule])
    assert.deepEqual(f.get(b), [existing])
    assert.deepEqual(f.get(report), [])
    assert.equal(f.writes(), 0)
  }
  const f = fixture(manual)
  t.after(f.stop)
  const original = f.saved()
  for (const field of ['prefixes', 'suffixes', 'exactMatches']) {
    f.w.openRuleEditor({ ids: [manual], rule: { ...rule, [field]: ['changed'] } })
    await f.w.addRule([a])
    assert.match(f.w.ruleError.value, /原规则已变更/)
  }
  f.w.openRuleEditor({ ids: [manual], rule })
  for (const ids of [['missing'], [a, global], [manual, global], [a, manual, 'missing']]) {
    await f.w.addRule(ids)
    assert.match(f.w.ruleError.value, /有效的分组或账户/)
  }
  f.fail()
  await f.w.addRule([a, b])
  assert.match(f.w.ruleError.value, /未能保存/)
  assert.equal(f.saved(), original)
  assert.equal(f.w.busy.value, false)
  assert.deepEqual(f.get(manual), [rule])
  assert.deepEqual(f.get(a), [])
})

test('后缀与同文本前缀不冲突，纯后缀规则改为全局后仍可归类', async (t) => {
  const f = fixture(a, [{ name: '其他', prefixes: ['_LONG'], suffixes: ['EA_'] }])
  t.after(f.stop)
  f.w.openRuleEditor({ ids: [a], rule })
  await f.w.addRule([a, b])
  assert.equal(f.w.ruleError.value, '')
  f.w.ruleName.value = '尾部'
  f.w.ruleSuffixes.value = ['_beta']
  await f.w.addRule([a])
  const suffix = { name: '尾部', suffixes: ['_beta'] }
  f.w.openRuleEditor({ ids: [a], rule: suffix })
  f.w.ruleTargets.value = [global]
  await f.w.addRule()
  const reopened = f.open()
  assert.deepEqual(reopened.globalRules.value, [suffix])
  await reopened.switchAccount(report)
  assert.equal(reopened.resolved.value[0].strategy, '尾部')
})
