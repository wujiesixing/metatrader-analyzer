import test from 'node:test'
import assert from 'node:assert/strict'
import { effectScope } from 'vue'
import { canCopyRule, emptyWorkspace } from '../../src/composables/useAccountLibrary.ts'
import { createTradeWorkspace } from '../../src/composables/useTradeWorkspace.ts'
import { terminalAccountId } from '../../src/lib/metatrader/localAccounts.ts'
import type { StrategyRule } from '../../src/types/trading.ts'

const rule = { name: '突破', prefixes: ['EA_', 'SCALP_'] }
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
    sourceId: login, snapshotEtag: '"unchanged"', terminalOrder: Number(login),
  }
  return { id, identity, bridgeSource }
}
const a = linked('1').id
const b = linked('2').id

function fixture(source: string, otherRules: StrategyRule[] = []) {
  const scope = effectScope()
  const key = 'metatrader-analyzer-accounts'
  const trades = [{
    id: 'trade', time: '2026-01-01T10:00:00', symbol: 'XAUUSD', direction: 'buy',
    volume: 1, strategy: 'original', magic: '', comment: 'EA_beta', net: 3, profit: 3, commission: 0, swap: 0,
  }]
  const rules = (id: string) => id === source ? [rule] : id === b ? otherRules : []
  const accounts = [linked('1'), linked('2'), { id: report }].map((item) => ({
    ...item, workspace: { ...emptyWorkspace(), trades, rules: rules(item.id) },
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
  const open = () => scope.run(() => createTradeWorkspace({ storage }))!
  const w = open()
  const get = (id: string, app = w) => id === global ? app.globalRules.value :
    [...app.archivedAccounts.value, ...app.archivedGroups.value].find((entry) => entry.id === id)?.rules ?? []
  return { w, get, open, saved: () => saved, writes: () => writes, fail: () => { fail = true }, stop: () => scope.stop() }
}

test('全局双向仅可移动，非全局可跨账户、分组、报告复制或移动，每次只写入一次', async (t) => {
  const scopes = [global, a, b, auto, manual, report]
  for (const from of scopes) {
    for (const to of scopes) {
      if (from === to) continue
      const localOnly = from !== global && to !== global
      assert.equal(canCopyRule(from, to), localOnly)
      for (const mode of ['move', 'copy'] as const) {
        const f = fixture(from)
        t.after(f.stop)
        const original = f.saved()
        const result = await f.w.transferRule(from, to, rule, mode)
        if (!localOnly && mode === 'copy') {
          assert.match(result, /只能移动/)
          assert.equal(f.writes(), 0)
          assert.equal(f.saved(), original)
          assert.deepEqual(f.get(from), [rule])
          assert.deepEqual(f.get(to), [])
          continue
        }
        assert.equal(result, '')
        assert.equal(f.writes(), 1)
        const reopened = f.open()
        for (const app of [f.w, reopened]) {
          assert.deepEqual(f.get(from, app), mode === 'copy' ? [rule] : [])
          assert.deepEqual(f.get(to, app), [rule])
          assert.equal(app.activeAccountId.value, a)
          assert.equal(app.trades.value[0].net, 3)
          assert.equal(app.activeBridgeSource.value?.snapshotEtag, '"unchanged"')
          assert.deepEqual(app.savedGroups.value.find((g) => g.id === auto)?.accountIds, [a, b])
          assert.deepEqual(app.savedGroups.value.find((g) => g.id === manual)?.accountIds, [a, report])
        }
        if (mode === 'copy') assert.notEqual(f.get(from)[0].prefixes, f.get(to)[0].prefixes)
      }
    }
  }
})

test('移动后立即重算归类，自动组专属规则不会影响单个账户', async (t) => {
  const f = fixture(global)
  t.after(f.stop)
  const { w } = f
  const classified = () => w.resolved.value.map((trade) => trade.strategy)
  assert.deepEqual(classified(), [rule.name])
  assert.equal(await w.transferRule(global, auto, rule, 'move'), '')
  assert.deepEqual(classified(), ['original'])
  await w.switchAccount(auto)
  assert.deepEqual(classified(), [rule.name, rule.name])
  assert.equal(await w.transferRule(auto, a, rule, 'move'), '')
  assert.deepEqual(classified().sort(), ['original', rule.name].sort())
  assert.equal(await w.transferRule(a, b, rule, 'copy'), '')
  assert.deepEqual(classified(), [rule.name, rule.name])
  await w.switchAccount(a)
  w.removeRule(rule.name)
  assert.deepEqual(classified(), ['original'])
  await w.switchAccount(b)
  assert.deepEqual(classified(), [rule.name])
})

test('同名、前缀被占用、来源变更、目标失效或存储写入失败都不会删除原规则', async (t) => {
  for (const existing of [{ name: rule.name, prefixes: ['other'] }, { name: '其他', prefixes: ['EA'] }]) {
    const f = fixture(a, [existing])
    t.after(f.stop)
    for (const mode of ['copy', 'move'] as const) {
      assert.match(await f.w.transferRule(a, b, rule, mode), /同名|匹配/)
      assert.deepEqual(f.get(a), [rule])
      assert.deepEqual(f.get(b), [existing])
      assert.equal(f.writes(), 0)
    }
  }
  const f = fixture(manual)
  t.after(f.stop)
  const original = f.saved()
  assert.match(await f.w.transferRule(manual, a, { ...rule, prefixes: ['changed'] }, 'move'), /原规则已变更/)
  assert.match(await f.w.transferRule(manual, 'missing', rule, 'move'), /其他作用域/)
  assert.match(await f.w.transferRule(manual, manual, rule, 'move'), /其他作用域/)
  f.fail()
  assert.match(await f.w.transferRule(manual, global, rule, 'move'), /未能保存/)
  assert.equal(f.saved(), original)
  assert.equal(f.w.busy.value, false)
  assert.deepEqual(f.get(manual), [rule])
  assert.deepEqual(f.get(global), [])
})
