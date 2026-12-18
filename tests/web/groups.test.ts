import { wireRoster, wireSync } from './bridgeFixtures.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { effectScope, nextTick, ref, watch } from 'vue'
import { version as currentAppVersion } from '../../package.json'
import { createTradeWorkspace } from '../../src/composables/useTradeWorkspace.ts'
import { useViewPreferences } from '../../src/composables/useViewPreferences.ts'
import { aggregateAccountGroup, mergeMemberBalanceCurves } from '../../src/lib/analytics/groupAggregation.ts'
import { isGroupId, terminalAccountId, type LocalAccount } from '../../src/lib/metatrader/localAccounts.ts'
import { computeTimeWeightedReturn } from '../../src/lib/analytics/twr.ts'
import { parseRows } from '../../src/lib/reports/importer.ts'
import type { AccountGroup, LiveAccountSnapshot } from '../../src/types/trading.ts'

const bridgeA = 'https://vps1.example:8443'
const bridgeB = 'https://vps2.example:8443'
const bridgeIdA = '11111111-1111-4111-8111-111111111111'
const bridgeIdB = '22222222-2222-4222-8222-222222222222'
const codeA = 'a'.repeat(43)
const codeB = 'b'.repeat(43)

function browserStorage(items = new Map<string, string>()) {
  return { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => { items.set(key, value) } }
}

function mt5Snapshot(login: string, server: string, balance: number, dealsRows: unknown[][] = []) {
  const table = (columns: string, rows: unknown[][] = []) => ({ columns: columns.split('|'), rows })
  return {
    format: 'metatrader-analyzer-snapshot',
    version: 2, mode: 'full', ordersTotal: 0, dealsTotal: dealsRows.length,
    platform: 'mt5' as const,
    capturedAt: '2026.12.05 10:00:00',
    account: { login, server, company: 'Broker', currency: 'USD', balance, equity: balance + 5, profit: 5 },
    tables: {
      orders: table('Ticket|Position ID|Time|Time MSC|Symbol|Type|Volume|Price|State|Magic|Comment'),
      deals: table(
        'Ticket|Order|Position ID|Time|Time MSC|Symbol|Type|Entry|Volume|Price|Profit|Commission|Swap|Fee|Magic|Comment',
        dealsRows,
      ),
      positions: table('Ticket|Position ID|Time|Time MSC|Symbol|Type|Volume|Price|Market Price|Profit|Swap|Magic|Comment'),
    },
  }
}

test('默认每分钟更新账户、每十分钟同步历史，后台标签页暂停两者', async (t) => {
  const scope = effectScope()
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const tab = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: tab })
  t.after(() => {
    scope.stop()
    if (original) Object.defineProperty(globalThis, 'document', original)
    else Reflect.deleteProperty(globalThis, 'document')
  })
  const timers = t.mock.method(globalThis, 'setInterval', () => 1)
  let clock = Date.now()
  t.mock.method(Date, 'now', () => clock)
  const paths: string[] = []
  const first = { id: 't1', label: 'MT5-1', platform: 'mt5' as const, login: '101', server: 'A', status: 'ready', checkedAt: 10 }
  const second = { ...first, id: 't2', label: 'MT5-2', login: '102' }
  let sources = [first]
  t.mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    const path = new URL(input).pathname
    paths.push(path)
    if (path.endsWith('/sync')) {
      return Response.json(wireSync({ bridgeId: bridgeIdA, sourceId: 't1', platform: 'mt5', captured: 400,
        snapshot: mt5Snapshot('101', 'A', 1000, []) }, { cursor: new Headers(init?.headers).get('X-Sync-Cursor') ?? undefined }))
    }
    return Response.json(wireRoster({
      bridgeId: bridgeIdA,
      sources,
    }))
  })
  const storage = browserStorage()
  const w = scope.run(() => createTradeWorkspace({ storage, confirm: () => true }))!
  await w.loadBridgeAccounts({ host: 'vps1.example', port: '8443', pairingCode: codeA, remember: true })
  assert.equal(timers.mock.calls.length, 2)
  const [historyTick, historyInterval] = timers.mock.calls[1].arguments
  assert.ok(historyTick)
  assert.equal(historyInterval, 600_000)
  const [tick, interval] = timers.mock.calls[0].arguments
  assert.ok(tick)
  assert.equal(interval, 60_000)
  paths.length = 0
  sources = [first, second]
  tick()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(paths, [])
  clock += 60_000
  tab.visibilityState = 'hidden'
  tick()
  historyTick()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(paths, [])
  assert.equal(w.savedGroups.value.length, 0)
  tab.visibilityState = 'visible'
  tick()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(paths, ['/v2/sources'])
  assert.deepEqual(w.savedGroups.value[0].accountIds, [first, second].map(terminalAccountId))
  assert.equal(w.activeAccountId.value, terminalAccountId(first))
  tick()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(paths, ['/v2/sources'])
  clock += 600_000
  historyTick()
  await new Promise<void>((resolve, reject) => {
    const deadline = performance.now() + 5000
    function check() {
      if (!w.refreshingTerminal.value) return resolve()
      if (performance.now() > deadline) return reject(new Error('History refresh timed out'))
      setTimeout(check, 10)
    }
    check()
  })
  assert.deepEqual(paths, ['/v2/sources', '/v2/accounts/t1/sync'])
  historyTick()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(paths, ['/v2/sources', '/v2/accounts/t1/sync'])
})

test('连接首次获取至少两个不同账户时建组，自动组禁止手动改名、编辑成员和删除', async (t) => {
  const scope = effectScope()
  const fetchBefore = globalThis.fetch
  t.after(() => { scope.stop(); globalThis.fetch = fetchBefore })

  let terminals = [
    { id: 't1', label: 'MT5-1', platform: 'mt5' as const, login: '101', server: 'Broker-A', status: 'ready', checkedAt: 10 },
  ]
  globalThis.fetch = async (input, init) => {
    const path = new URL(String(input)).pathname
    if (path === '/v2/sources') {
      return Response.json(wireRoster({
        bridgeId: bridgeIdA,
        bridgeVersion: '1.5.0',
        sources: terminals.map((item, idx) => ({
          ...item,
          account: { login: item.login, server: item.server, company: 'Broker', currency: 'USD', balance: 1000 + idx * 500, equity: 1000 + idx * 500, profit: 0 },
        })),
      }))
    }
    return Response.json({ code: 'route_not_found' }, { status: 404 })
  }

  const w = scope.run(() => createTradeWorkspace({ storage: browserStorage(), confirm: () => true }))!
  await w.loadBridgeAccounts({ host: 'vps1.example', port: '8443', pairingCode: codeA, remember: true })
  assert.equal(w.savedGroups.value.length, 0)
  assert.equal(w.isGroupView.value, false)
  assert.equal(w.activeAccountId.value, terminalAccountId(terminals[0]))

  // 扩展为 2 个终端：自动建组并选中。
  terminals = [
    ...terminals,
    { id: 't2', label: 'MT5-2', platform: 'mt5' as const, login: '102', server: 'Broker-A', status: 'ready', checkedAt: 10 },
  ]
  await w.loadBridgeAccounts({ host: 'vps1.example', port: '8443', pairingCode: '', remember: true })
  assert.equal(w.savedGroups.value.length, 1)
  assert.equal(w.isGroupView.value, true)
  const autoGroupId = w.savedGroups.value[0].id
  assert.equal(w.activeAccountId.value, autoGroupId)
  assert.equal(w.savedGroups.value[0].name, 'vps1.example')
  assert.equal(w.report.value?.balance, 2500)

  const ids = terminals.map(terminalAccountId)
  assert.equal(w.savedGroups.value[0].bridgeAddress, bridgeA)
  w.account.value = '不能改名'
  assert.equal(await w.updateGroup(autoGroupId, { name: '改名', accountIds: [ids[0]] }), null)
  assert.equal(await w.deleteGroup(autoGroupId), false)
  assert.equal(w.account.value, 'vps1.example')
  assert.deepEqual(w.savedGroups.value[0].accountIds, ids)
  const manual = await w.createGroup({ name: '我的组合', accountIds: ids })
  assert.ok(manual && !manual.bridgeAddress)
  const edited = await w.updateGroup(manual.id, { name: '自选', accountIds: [ids[1]] })
  assert.equal(edited?.name, '自选')
  assert.deepEqual(edited?.accountIds, [ids[1]])

  await w.loadBridgeAccounts({ host: 'vps1.example', port: '8443', pairingCode: '', remember: true })
  assert.equal(w.activeAccountId.value, autoGroupId)
  assert.deepEqual(w.savedGroups.value.find((g) => g.id === manual.id)?.accountIds, [ids[1]])
  assert.equal(await w.deleteGroup(manual.id), true)
  assert.deepEqual(w.savedGroups.value.map((g) => g.id), [autoGroupId])
  assert.equal(w.savedAccounts.value.length, 2)
})

test('账户刷新自动同步成员，保留手动组和历史，交易历史刷新不改变分组', async (t) => {
  const scope = effectScope()
  const previousFetch = globalThis.fetch
  t.after(() => { scope.stop(); globalThis.fetch = previousFetch })
  const a = { id: 'a', label: 'MT5-1', platform: 'mt5' as const, login: '101', server: 'Broker', status: 'ready', checkedAt: 10 }
  const b = { ...a, id: 'b', label: 'MT5-2', login: '102' }
  const c = { ...a, id: 'c', label: 'MT5-3', login: '103' }
  let sources = [a, b]
  const paths: string[] = []
  let unavailable = false
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input))
    assert.equal(url.origin, bridgeA)
    paths.push(url.pathname)
    if (unavailable) return Response.json({ code: 'bridge_unavailable' }, { status: 503 })
    if (url.pathname === '/v2/sources') {
      return Response.json(wireRoster({ bridgeId: bridgeIdA, sources }))
    }
    const terminal = url.pathname.includes('/a/') ? a : b
    return Response.json(wireSync({ bridgeId: bridgeIdA, sourceId: terminal.id, platform: terminal.platform, captured: 400,
      snapshot: mt5Snapshot(terminal.login, terminal.server, 1000) }, { cursor: new Headers(init?.headers).get('X-Sync-Cursor') ?? undefined }))
  }
  const storage = browserStorage()
  const open = () => scope.run(() => createTradeWorkspace({ storage }))!
  const w = open()
  const connect = () => w.loadBridgeAccounts({ host: 'vps1.example', port: '8443', pairingCode: codeA, remember: false })
  assert.ok(await connect())
  const groupId = w.activeAccountId.value
  const ids = () => w.settingsGroups.value.find((g) => g.id === groupId)?.accountIds
  await w.refreshTerminal()
  sources = [b, c]
  await w.refreshTerminal(true)
  assert.deepEqual(ids(), [a, b].map(terminalAccountId))
  assert.equal(w.savedAccounts.value.length, 2)
  const manual = await w.createGroup({ name: '自选', accountIds: [terminalAccountId(a)], selectAfter: true })
  assert.ok(manual)
  paths.length = 0
  assert.equal(await w.refreshGroupMembers(manual.id), false)
  assert.deepEqual(paths, [])
  await w.checkTerminalStatus()
  assert.deepEqual(paths, ['/v2/sources'])
  assert.deepEqual(ids(), [b, c].map(terminalAccountId))
  assert.match(w.notice.value, /新增 1 个，移出 1 个/)
  assert.equal(w.activeAccountId.value, manual.id)
  assert.deepEqual(w.activeGroup.value?.accountIds, [terminalAccountId(a)])
  assert.equal(w.savedAccounts.value.find((account) => account.id === terminalAccountId(a))?.detached, true)
  const previousNotice = w.notice.value
  const write = t.mock.method(storage, 'setItem')
  await w.checkTerminalStatus()
  assert.equal(write.mock.callCount(), 0)
  assert.equal(w.notice.value, previousNotice)
  assert.ok(await w.refreshGroupMembers(groupId))
  assert.match(w.notice.value, /成员无变化/)
  unavailable = true
  await w.checkTerminalStatus()
  assert.deepEqual(ids(), [b, c].map(terminalAccountId))
  assert.equal(await w.refreshGroupMembers(groupId), false)
  assert.ok(w.notice.value)
  assert.deepEqual(ids(), [b, c].map(terminalAccountId))
  unavailable = false
  sources = []
  await w.checkTerminalStatus()
  assert.deepEqual(ids(), [])
  assert.ok(!w.accountOptions.value.some((o) => o.id === groupId))
  sources = [a, b]
  await w.checkTerminalStatus()
  assert.deepEqual(ids(), [a, b].map(terminalAccountId))
  sources = [a, c]
  assert.ok(await w.refreshGroupMembers(groupId))
  assert.deepEqual(ids(), [a, c].map(terminalAccountId))
  const reopened = open()
  assert.deepEqual(reopened.settingsGroups.value.find((g) => g.id === groupId)?.accountIds, [a, c].map(terminalAccountId))
  paths.length = 0
  assert.equal(await reopened.refreshGroupMembers(groupId), false)
  assert.equal(reopened.terminalOpen.value, true)
  assert.equal(reopened.terminalPrefillAddress.value, bridgeA)
  assert.deepEqual(paths, [])
})

test('远程换号时放弃迟到的旧历史，切回原账号后恢复原历史，不把配对码写进账户库', async (t) => {
  const scope = effectScope()
  t.after(() => scope.stop())
  const original = { id: 'old', label: 'MT5-1', platform: 'mt5' as const, login: '101', server: 'A', status: 'ready', checkedAt: 10 }
  const replacement = { ...original, id: 'new', server: 'B' }
  const second = { ...original, id: 'second', label: 'MT5-10', login: '102' }
  let current = original
  let finishRead!: (response: Response) => void
  const late = new Promise<Response>((resolve) => { finishRead = resolve })
  const reads: string[] = []
  function history(balance: number, captured: number) {
    return Response.json(wireSync({ bridgeId: bridgeIdA, sourceId: original.id, platform: original.platform, captured,
      snapshot: mt5Snapshot(original.login, original.server, balance) }, { cursor: captured === 400 ? undefined : 'c400' }))
  }
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname
    if (path === '/v2/sources') {
      return Response.json(wireRoster({ bridgeId: bridgeIdA, sources: [current, second] }))
    }
    reads.push(path)
    return reads.length === 1 ? history(1000, 400) : late
  })
  const storage = browserStorage()
  const w = scope.run(() => createTradeWorkspace({ storage }))!
  await w.loadBridgeAccounts({ host: 'vps1.example', port: '8443', pairingCode: codeA, remember: true })
  const groupId = w.activeAccountId.value
  await w.switchAccount(terminalAccountId(original))
  await w.refreshTerminal()
  const pending = w.refreshTerminal()
  await new Promise((resolve) => setImmediate(resolve))
  current = replacement
  await w.checkTerminalStatus()
  finishRead(history(9000, 410))
  await pending
  const report = () => w.report.value
  const binding = () => w.activeBridgeSource.value
  assert.equal(report()?.balance, 1000)
  assert.equal(binding(), undefined)
  assert.deepEqual(w.savedGroups.value[0].accountIds, [replacement, second].map(terminalAccountId))
  await w.switchAccount(terminalAccountId(replacement))
  assert.equal(report(), null)
  assert.equal(binding()?.sourceId, replacement.id)
  current = original
  await w.checkTerminalStatus()
  assert.equal(w.savedGroups.value[0].id, groupId)
  assert.deepEqual(w.savedGroups.value[0].accountIds, [original, second].map(terminalAccountId))
  await w.switchAccount(terminalAccountId(original))
  assert.equal(report()?.balance, 1000)
  assert.equal(binding()?.sourceId, original.id)
  assert.deepEqual(reads, ['/v2/accounts/old/sync', '/v2/accounts/old/sync'])
  assert.equal(storage.getItem('metatrader-analyzer-accounts')!.includes(codeA), false)
})

test('更新成员后手动读取历史，409 显示失败环节，保留对应账户的历史并继续同步其他成员', async (t) => {
  const scope = effectScope()
  t.after(() => scope.stop())
  const a = { id: 'a', label: 'MT5-1', platform: 'mt5' as const, login: '101', server: 'Broker', status: 'ready', checkedAt: 10 }
  const b = { ...a, id: 'b', label: 'MT5-2', login: '102' }
  let sources = [a, b]
  const reads: string[] = []
  let failure: Record<string, unknown> | undefined
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    if (url.pathname === '/v2/sources') {
      return Response.json(wireRoster({ bridgeId: bridgeIdA, sources }))
    }
    const source = sources.find((s) => url.pathname === '/v2/accounts/' + s.id + '/sync')!
    reads.push(source.id)
    if (source.login === a.login && failure) {
      return Response.json({ code: 'history_unavailable', ...failure }, { status: 409 })
    }
    return Response.json(wireSync({ bridgeId: bridgeIdA, sourceId: source.id, platform: source.platform, captured: 400,
      snapshot: mt5Snapshot(source.login, source.server, 1234) }, { cursor: new Headers(init?.headers).get('X-Sync-Cursor') ?? undefined }))
  })
  const w = scope.run(() => createTradeWorkspace({ storage: browserStorage() }))!
  assert.ok(await w.loadBridgeAccounts({ host: 'vps1.example', port: '8443', pairingCode: codeA, remember: true }))
  const group = w.activeAccountId.value
  await w.refreshTerminal()
  sources = [{ ...a, id: 'rebound' }, b]
  reads.length = 0
  assert.ok(await w.refreshGroupMembers(group))
  failure = { stage: 'deals', expected: 7, received: 6 }
  await w.refreshTerminal()
  assert.deepEqual(reads, ['rebound', 'b'])
  assert.match(w.activeRefreshError.value, /历史成交.*7.*6/)
  await w.switchAccount(terminalAccountId(a))
  failure = { stage: 'positions', sdkCode: -10005 }
  await w.refreshTerminal()
  assert.match(w.activeRefreshError.value, /当前持仓.*-10005/)
  assert.equal(w.report.value?.balance, 1234)
  failure = undefined
  await w.refreshTerminal()
  assert.equal(w.activeRefreshError.value, '')
})

test('移除空账户需确认，保留连接，重新获取后恢复。移除连接只解散自动组', async (t) => {
  const scope = effectScope()
  const previousFetch = globalThis.fetch
  t.after(() => { scope.stop(); globalThis.fetch = previousFetch })
  const a = { id: 'a', label: 'MT5-1', platform: 'mt5' as const, login: '101', server: 'Broker', status: 'ready', checkedAt: 10 }
  const b = { ...a, id: 'b', label: 'MT5-2', login: '102' }
  const idA = terminalAccountId(a), idB = terminalAccountId(b)
  globalThis.fetch = async (input, init) => new URL(String(input)).pathname === '/v2/sources'
    ? Response.json(wireRoster({ bridgeId: bridgeIdA, sources: [a, b] }))
    : Response.json(wireSync({ bridgeId: bridgeIdA, sourceId: b.id, platform: b.platform, captured: 400,
        snapshot: mt5Snapshot(b.login, b.server, 1500) }, { cursor: new Headers(init?.headers).get('X-Sync-Cursor') ?? undefined }))
  let approved = false
  const storage = browserStorage()
  const open = () => scope.run(() => createTradeWorkspace({ storage, confirm: () => approved }))!
  let w = open()
  const connect = () => w.loadBridgeAccounts({ host: 'vps1.example', port: '8443', pairingCode: codeA, remember: true })
  assert.ok(await connect())
  const auto = w.activeAccountId.value
  const manual = await w.createGroup({ name: '我的组合', accountIds: [idA, idB] })
  assert.ok(manual)
  const members = (id: string) => w.savedGroups.value.find((g) => g.id === id)?.accountIds
  assert.equal(w.savedAccounts.value.find((account) => account.id === idA)?.action, 'forget')
  await w.removeAccount(idA)
  assert.deepEqual(members(auto), [idA, idB])
  approved = true
  await w.removeAccount(idA)
  w = open()
  assert.deepEqual(members(auto), [idB])
  assert.deepEqual(members(manual.id), [idB])
  assert.equal(w.savedAccounts.value.length, 1)
  assert.ok(w.bridgeConnections.hasPairingCode(bridgeA))
  assert.ok(await connect())
  assert.deepEqual(members(auto), [idA, idB])
  assert.deepEqual(members(manual.id), [idB])
  await w.switchAccount(idB)
  await w.refreshTerminal()
  assert.equal(w.savedAccounts.value.find((account) => account.id === idB)?.action, 'clear')
  await w.switchAccount(auto)
  const [profile] = w.bridgeConnections.profiles.value
  approved = false
  assert.equal(await w.removeBridgeConnection(profile), false)
  assert.ok(w.bridgeConnections.hasPairingCode(bridgeA))
  approved = true
  assert.ok(await w.removeBridgeConnection(profile))
  w = open()
  assert.equal(w.bridgeConnections.profiles.value.length, 0)
  assert.deepEqual(w.savedGroups.value.map((g) => g.id), [manual.id])
  assert.notEqual(w.activeAccountId.value, auto)
  assert.deepEqual(members(manual.id), [idB])
  await w.switchAccount(idB)
  assert.equal(w.report.value?.balance, 1500)
  assert.equal(w.canRefreshTerminal.value, false)
  assert.equal(w.savedAccounts.value.find((account) => account.id === idB)?.action, 'delete')
})

test('跨浏览器恢复按连接合并自动组，成员取自实际账户绑定，手动组保持独立', async (t) => {
  const scope = effectScope()
  const fetchBefore = globalThis.fetch
  t.after(() => { scope.stop(); globalThis.fetch = fetchBefore })
  const a = { id: 'a', label: 'MT5-1', platform: 'mt5' as const, login: '101', server: 'Broker', status: 'ready', checkedAt: 10 }
  const b = { ...a, id: 'b', label: 'MT5-2', login: '102' }
  const c = { ...a, id: 'c', label: 'MT5-3', login: '103' }
  globalThis.fetch = async () => Response.json(wireRoster({
    bridgeId: bridgeIdA, sources: [a, b, c],
  }))
  const items = new Map<string, string>()
  const open = () => scope.run(() => createTradeWorkspace({ storage: browserStorage(items), confirm: () => true }))!
  const w = open()
  assert.ok(await w.loadBridgeAccounts({ host: 'vps1.example', port: '8443', pairingCode: codeA, remember: true }))
  const autoId = w.activeAccountId.value
  const saved = JSON.parse(items.get('metatrader-analyzer-accounts')!)
  const account = saved.accounts.find((item: LocalAccount) => item.id === terminalAccountId(a))
  const auto = { ...saved.groups[0], id: 'group:another-browser', accountIds: [account.id] }
  const manual = { id: 'group:manual', name: 'Manual', accountIds: [account.id] }
  assert.ok(await w.restoreBackup(new Blob([JSON.stringify({
    version: 4, activeId: auto.id, accounts: [account], groups: [auto, manual],
  })])))
  const restored = open()
  assert.equal(restored.activeAccountId.value, autoId)
  assert.equal(restored.savedGroups.value.length, 2)
  assert.deepEqual(restored.savedGroups.value.find((group) => group.id === autoId)?.accountIds, [a, b, c].map(terminalAccountId))
  assert.deepEqual(restored.savedGroups.value.find((group) => group.id === manual.id)?.accountIds, [account.id])
})

test('重连按平台、服务器和账号对比，换号、换终端、缩组和清空均保留历史与独立分组', async (t) => {
  const scope = effectScope()
  const previousFetch = globalThis.fetch
  t.after(() => { scope.stop(); globalThis.fetch = previousFetch })
  const a = { id: 'a', label: 'MT5-1', platform: 'mt5' as const, login: '101', server: 'Broker-A', status: 'ready', checkedAt: 10 }
  const b = { ...a, id: 'b', label: 'MT5-2', login: '102' }
  const c = { ...a, server: 'Broker-B' }
  const idA = terminalAccountId(a), idB = terminalAccountId(b), idC = terminalAccountId(c)
  let sources = [a, b]
  let checking = false
  let historyUnavailable = false
  const reads: string[] = []
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input))
    if (url.pathname === '/v2/sources') {
      const pending = checking ? [{ ...a, id: 'pending', status: 'checking' }] : []
      return Response.json(wireRoster({ bridgeId: bridgeIdA, sources, pending, complete: !checking }))
    }
    reads.push(url.pathname)
    if (historyUnavailable) return Response.json({ code: 'history_unavailable' }, { status: 409 })
    assert.equal(new Headers(init?.headers).has('X-Sync-Cursor'), false)
    assert.equal(url.search, '')
    const terminal = sources.find((s) => url.pathname === '/v2/accounts/' + s.id + '/sync')!
    return Response.json(wireSync({
      bridgeId: bridgeIdA, sourceId: terminal.id, platform: terminal.platform, captured: 400,
      snapshot: mt5Snapshot(terminal.login, terminal.server, 1234),
    }, { cursor: new Headers(init?.headers).get('X-Sync-Cursor') ?? undefined }))
  }
  const storage = browserStorage()
  const open = () => scope.run(() => createTradeWorkspace({ storage, confirm: () => true }))!
  let w = open()
  const connect = () => w.loadBridgeAccounts({ host: 'vps1.example', port: '8443', pairingCode: codeA, remember: true })
  assert.ok(await connect())
  const group = w.savedGroups.value[0].id
  const custom = await w.createGroup({ name: '保留组', accountIds: [idA, idB] })
  await w.switchAccount(idA)
  await w.refreshTerminal()
  assert.equal(w.report.value?.balance, 1234)
  sources = [c, b]
  assert.ok(await connect())
  assert.match(w.notice.value, /新增 1 个，移出 1 个/)
  const members = (id: string) => w.savedGroups.value.find((item) => item.id === id)?.accountIds
  assert.deepEqual(members(group), [idC, idB])
  assert.deepEqual(members(custom!.id), [idA, idB])
  await w.switchAccount(idC)
  assert.equal(w.report.value, null)
  w = open()
  await w.switchAccount(idA)
  assert.equal(w.report.value?.balance, 1234)
  assert.equal(w.canRefreshTerminal.value, false)
  await w.refreshTerminal()
  assert.equal(reads.length, 1)
  sources = [{ ...a, id: 'new', server: 'broker-a' }]
  assert.ok(await connect())
  assert.deepEqual(members(group), [idA])
  assert.equal(w.savedGroups.value.find((item) => item.id === group)?.name, 'vps1.example')
  await w.switchAccount(idA)
  assert.equal(w.report.value?.balance, 1234)
  assert.equal(w.activeBridgeSource.value?.syncCursor, undefined)
  await w.refreshTerminal()
  assert.deepEqual(reads, ['/v2/accounts/a/sync', '/v2/accounts/new/sync'])
  historyUnavailable = true
  await w.refreshTerminal()
  assert.ok(w.activeRefreshError.value)
  assert.equal(w.report.value?.balance, 1234)
  historyUnavailable = false
  sources = [{ ...a, id: 'dup', label: 'MT5-1, MT5-10' }]
  assert.ok(await connect())
  assert.doesNotMatch(w.notice.value, /账户已变化/)
  assert.deepEqual(members(group), [idA])
  await w.switchAccount(idA)
  assert.equal(w.activeBridgeSource.value?.sourceId, 'dup')
  assert.doesNotMatch(JSON.stringify(w.activeBridgeSource.value), /MT5-1/)
  assert.doesNotMatch(storage.getItem('metatrader-analyzer-accounts')!, /MT5-1, MT5-10/)
  sources = []
  checking = true
  await w.checkTerminalStatus()
  assert.deepEqual(members(group), [idA])
  checking = false
  assert.ok(await w.refreshGroupMembers(group))
  assert.match(w.notice.value, /移出 1 个/)
  assert.deepEqual(w.settingsGroups.value.find(item => item.id === group)?.accountIds, [])
  assert.equal(await connect(), false)
  assert.match(w.terminalError.value, /暂无共享终端/)
  assert.equal(members(group), undefined)
  assert.deepEqual(members(custom!.id), [idA, idB])
  await w.switchAccount(custom!.id)
  assert.equal(w.canRefreshTerminal.value, false)
  const count = reads.length
  await w.refreshTerminal()
  assert.equal(reads.length, count)
  sources = [a, b]
  assert.ok(await connect())
  assert.deepEqual(members(group), [idA, idB])
})

test('同一账户可在两个连接中共享一份数据，移出一个连接后仍能使用另一条路由', async (t) => {
  const scope = effectScope()
  const previousFetch = globalThis.fetch
  t.after(() => { scope.stop(); globalThis.fetch = previousFetch })
  const a = { id: 'a', label: 'MT5-1', platform: 'mt5' as const, login: '101', server: 'Broker', status: 'ready', checkedAt: 10 }
  const b = { ...a, id: 'b', label: 'MT5-2', login: '102' }
  const c = { ...a, id: 'c', label: 'MT4-1', platform: 'mt4' as const }
  let share = true
  globalThis.fetch = async (input, init) => {
    const first = new URL(String(input)).origin === bridgeA
    return Response.json(wireRoster({
      bridgeId: first ? bridgeIdA : bridgeIdB,
      sources: first ? [a, b] : share ? [c, { ...a, id: 'other' }] : [c],
    }))
  }
  const storage = browserStorage()
  const open = () => scope.run(() => createTradeWorkspace({ storage }))!
  let w = open()
  const connect = (host: string) => w.loadBridgeAccounts({ host, port: '8443', pairingCode: codeA, remember: true })
  assert.ok(await connect('vps1.example'))
  assert.ok(await connect('vps2.example'))
  assert.equal(w.savedAccounts.value.length, 3)
  w = open()
  await w.switchAccount(terminalAccountId(a))
  assert.equal(w.activeBridgeSource.value?.address, bridgeA)
  await w.checkTerminalStatus()
  assert.equal(w.activeBridgeSource.value?.address, bridgeA)
  share = false
  await w.checkTerminalStatus()
  assert.match(w.notice.value, /移出 1 个/)
  await w.switchAccount(terminalAccountId(a))
  assert.equal(w.activeBridgeSource.value?.address, bridgeA)
  assert.equal(w.activeBridgeSource.value?.sourceId, a.id)
  assert.ok(await connect('vps1.example'))
  assert.doesNotMatch(w.notice.value, /账户已变化/)
  assert.deepEqual(w.savedGroups.value.find((g) => g.name === 'vps2.example')?.accountIds, [terminalAccountId(c)])
})

test('自动组限定连接，手动组与单账户依次重试并分别记住单账号和整条连接的异常', async (t) => {
  const scope = effectScope()
  t.after(() => scope.stop())
  const a = { id: 'a', label: 'MT5-1', platform: 'mt5' as const, login: '101', server: 'Broker', status: 'ready', checkedAt: 10 }
  const b = { ...a, id: 'b', label: 'MT5-2', login: '102' }
  const ids = [terminalAccountId(a), terminalAccountId(b)]
  const reads: string[] = []
  const failures = new Set<string>()
  const validators = new Map<string, string | null>()
  let unreachable = false
  let shorter = false
  let disconnected = false
  let delayA = false
  let removeA = false
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    const first = url.origin === bridgeA
    const bridgeId = first ? bridgeIdA : bridgeIdB
    const connection = first ? 'A' : 'B'
    const balance = first ? 100 : 200
    const terminal = [a, b].find((item) => url.pathname === '/v2/accounts/' + item.id + '/sync')
    const key = connection + (terminal?.id ?? '')
    reads.push(key)
    if (!terminal) {
      assert.equal(url.pathname, '/v2/sources')
      if (first && delayA) await new Promise((resolve) => setTimeout(resolve, 15))
      const sources = (first && removeA ? [b] : [a, b]).map((item) => ({
        ...item, status: first && disconnected && item === a ? 'disconnected' : 'ready',
        account: mt5Snapshot(item.login, item.server, balance).account,
      }))
      return Response.json(wireRoster({ bridgeId, sources }))
    }
    validators.set(key, new Headers(init?.headers).get('X-Sync-Cursor'))
    if (first && unreachable) return Response.json({ code: 'bridge_unavailable' }, { status: 503 })
    if (failures.has(key)) return Response.json({ code: 'history_unavailable' }, { status: 409 })
    const rows = !first && shorter ? [] : [
      ['1', '1', '1', '2026.02.05 09:00:00', 0, 'EURUSD', 'buy', 'in', 0.1, 1.1, 0, 0, 0, 0, '', ''],
      ['2', '1', '1', '2026.02.05 10:00:00', 0, 'EURUSD', 'sell', 'out', 0.1, 1.2, 10, 0, 0, 0, '', ''],
    ]
    return Response.json(wireSync({
      bridgeId, sourceId: terminal.id, platform: 'mt5', captured: 400,
      snapshot: mt5Snapshot(terminal.login, terminal.server, balance, rows),
    }, { cursor: new Headers(init?.headers).get('X-Sync-Cursor') ?? undefined }))
  })
  const w = scope.run(() => createTradeWorkspace({ storage: browserStorage() }))!
  assert.ok(await w.loadBridgeAccounts({ host: 'vps1.example', port: '8443', pairingCode: codeA, remember: true }))
  const groupA = w.activeAccountId.value
  assert.ok(await w.loadBridgeAccounts({ host: 'vps2.example', port: '8443', pairingCode: codeB, remember: true }))
  const groupB = w.activeAccountId.value
  assert.deepEqual(reads.splice(0), ['A', 'B'])
  assert.equal(w.savedAccounts.value.length, 2)
  await w.refreshLiveAccount()
  await w.refreshTerminal()
  assert.deepEqual(reads.splice(0), ['B', 'Ba', 'Bb'])
  await w.switchAccount(groupA)
  failures.add('Aa')
  await w.refreshLiveAccount()
  await w.refreshTerminal()
  assert.deepEqual(reads.splice(0), ['A', 'Aa', 'Ab'])
  assert.ok(w.activeRefreshError.value)
  await w.switchAccount(ids[0])
  await w.refreshTerminal()
  assert.deepEqual(reads.splice(0), ['Ba'])
  assert.equal(w.report.value?.balance, 200)
  await w.switchAccount(ids[1])
  await w.refreshTerminal()
  assert.deepEqual(reads.splice(0), ['Ab'])
  failures.clear()
  await w.switchAccount(groupA)
  await w.refreshTerminal()
  assert.deepEqual(reads.splice(0), ['Aa', 'Ab'])
  assert.equal(validators.get('Aa'), null)
  assert.equal(w.activeRefreshError.value, '')

  const manual = await w.createGroup({ name: '跨连接', accountIds: ids, selectAfter: true })
  assert.ok(manual)
  failures.add('Aa')
  await w.refreshTerminal()
  assert.deepEqual(reads.splice(0), ['Aa', 'Ba', 'Ab'])
  assert.equal(w.activeRefreshError.value, '')
  assert.equal(validators.get('Ba'), null)
  await w.switchAccount(ids[0])
  failures.add('Ba')
  await w.refreshTerminal()
  assert.deepEqual(reads.splice(0), ['Ba', 'Aa'])
  assert.ok(w.activeRefreshError.value)
  assert.equal(w.report.value?.balance, 200)
  failures.clear()
  await w.refreshTerminal()
  assert.deepEqual(reads.splice(0), ['Aa'])
  assert.equal(w.report.value?.balance, 100)
  await w.switchAccount(groupB)
  shorter = true
  await w.refreshTerminal()
  assert.deepEqual(reads.splice(0), ['Ba', 'Bb'])
  assert.match(w.activeRefreshError.value, /历史范围缩小/)
  await w.switchAccount(ids[0])
  assert.equal(w.report.value?.balance, 100)
  assert.equal(w.trades.value.length, 1)
  shorter = false
  await w.switchAccount(groupB)
  await w.refreshTerminal()
  reads.length = 0

  await w.switchAccount(ids[0])
  unreachable = true
  await w.refreshTerminal()
  assert.deepEqual(reads.splice(0), ['Aa', 'Ba'])
  await w.switchAccount(ids[1])
  await w.refreshTerminal()
  assert.deepEqual(reads.splice(0), ['Bb'])
  unreachable = false
  delayA = true
  await w.checkTerminalStatus()
  assert.deepEqual(reads.splice(0).sort(), ['A', 'B'])
  assert.equal(w.activeLiveAccount.value?.balance, 100)
  await w.refreshTerminal()
  assert.deepEqual(reads.splice(0), ['Ab'])
  await w.switchAccount(ids[0])
  disconnected = true
  await w.refreshLiveAccount()
  assert.deepEqual(reads.splice(0), ['A', 'B'])
  assert.equal(w.activeLiveAccount.value?.balance, 200)
  await w.refreshLiveAccount()
  assert.deepEqual(reads.splice(0), ['B'])
  await w.switchAccount(groupA)
  await w.refreshLiveAccount()
  assert.deepEqual(reads.splice(0), ['A'])

  // The slow connection drops this member after the other has supplied a fresh balance.
  disconnected = false
  await w.refreshLiveAccount()
  await w.switchAccount(ids[0])
  assert.equal(w.activeLiveAccount.value?.balance, 100)
  removeA = true
  await w.checkTerminalStatus()
  assert.equal(w.activeLiveAccount.value?.balance, 200)
  assert.equal(w.activeBridgeSource.value?.address, bridgeB)
  assert.deepEqual(w.savedGroups.value.find((g) => g.id === groupA)?.accountIds, [ids[1]])
  assert.deepEqual(w.savedGroups.value.find((g) => g.id === manual.id)?.accountIds, ids)
})

test('支持同一账户加入多个组、导入历史与回测报告自由进组、跨组自定义后保留成员并支持 v4 备份恢复', async (t) => {
  const scope = effectScope()
  const storage = browserStorage()
  t.after(() => scope.stop())
  const w = scope.run(() => createTradeWorkspace({ storage, confirm: () => true }))!

  const makeHtml = (account: string, profit: number, isBacktest = false) => isBacktest
    ? `<html><body><table>
        <tr><td>Strategy Tester Report</td></tr>
        <tr><td>Symbol:</td><td>EURUSD</td></tr>
        <tr><td>Initial Deposit:</td><td>1000</td></tr>
        <tr><th>#</th><th>Time</th><th>Type</th><th>Order</th><th>Size</th><th>Price</th><th>S/L</th><th>T/P</th><th>Profit</th><th>Balance</th></tr>
        <tr><td>1</td><td>2026.01.01 10:00</td><td>buy</td><td>1</td><td>0.1</td><td>1.1</td><td>0</td><td>0</td><td></td><td></td></tr>
        <tr><td>2</td><td>2026.01.02 10:00</td><td>close</td><td>1</td><td>0.1</td><td>1.2</td><td>0</td><td>0</td><td>${profit}</td><td>${1000 + profit}</td></tr>
      </table></body></html>`
    : `<html><body><table>
        <tr><td>Trade History Report</td></tr>
        <tr><td>Account:</td><td>${account}</td></tr>
        <tr><th>Open Time</th><th>Close Time</th><th>Order</th><th>Symbol</th><th>Type</th><th>Volume</th><th>Profit</th><th>Comment</th></tr>
        <tr><td>2026.01.01 09:00:00</td><td>2026.01.02 09:00:00</td><td>10</td><td>EURUSD</td><td>buy</td><td>0.1</td><td>${profit}</td><td>Alpha_1</td></tr>
      </table></body></html>`

  await w.loadFile(new File([makeHtml('201 (USD, Broker-R1)', 50)], 'r1.html', { type: 'text/html' }))
  const r1 = w.activeAccountId.value
  await w.loadFile(new File([makeHtml('202 (USD, Broker-R2)', 80)], 'r2.html', { type: 'text/html' }))
  const r2 = w.activeAccountId.value
  await w.loadFile(new File([makeHtml('203 (USD, Broker-BT)', 99, true)], 'bt.html', { type: 'text/html' }))
  const bt = w.activeAccountId.value

  // 普通历史报告与回测报告均可编入分组。
  const eligibleIds = w.groupEligibleAccounts.value.map((item) => item.id)
  assert.ok(eligibleIds.includes(r1))
  assert.ok(eligibleIds.includes(r2))
  assert.ok(eligibleIds.includes(bt))

  const g1 = await w.createGroup({ name: '组合一', accountIds: [r1, r2, bt], selectAfter: true })
  assert.ok(g1)
  assert.deepEqual(g1.accountIds, [r1, r2, bt])
  assert.equal(w.isGroupView.value, true)
  assert.equal(w.stats.value.net, 229)

  // 同一个账户可以同时加入多个分组。
  const g2 = await w.createGroup({ name: '组合二', accountIds: [r1] })
  assert.ok(g2)
  assert.equal(w.savedGroups.value.length, 2)
  assert.ok(w.savedGroups.value.every((g) => g.accountIds.includes(r1)))

  // v4 备份恢复：保留组与成员。
  const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const originalCreateURL = URL.createObjectURL
  let exportedBlob: Blob | undefined
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { createElement: () => ({ href: '', download: '', click() {} }) },
  })
  URL.createObjectURL = (blob) => { exportedBlob = blob as Blob; return originalCreateURL(blob) }
  try {
    w.downloadBackup('all')
  } finally {
    URL.createObjectURL = originalCreateURL
    if (documentDescriptor) Object.defineProperty(globalThis, 'document', documentDescriptor)
    else Reflect.deleteProperty(globalThis, 'document')
  }
  assert.ok(exportedBlob)
  const payload = JSON.parse(await exportedBlob.text())
  assert.equal(payload.version, 4)
  assert.equal(payload.groups.length, 2)
  assert.equal(payload.activeId, g1.id)

  const fresh = scope.run(() => createTradeWorkspace({ storage: browserStorage(), confirm: () => true }))!
  assert.equal(await fresh.restoreBackup(exportedBlob), true)
  assert.equal(fresh.savedGroups.value.length, 2)
  assert.equal(fresh.activeAccountId.value, g1.id)
  assert.equal(fresh.stats.value.net, 229)
})

test('Forward-Fill 联合余额曲线准确剔除跨账户出入金，计算组合 TWR 与多币种标记', () => {
  const accountA: LocalAccount = {
    id: 'mt5:["broker","1"]',
    identity: { login: '1', server: 'Broker', platform: 'mt5' },
    workspace: {
      account: '账户 A',
      initial: 1000,
      currency: 'USD',
      rules: [{ name: '策略一', prefixes: ['EA_'] }],
      sourceMode: 'positions',
      ...parseRows([
        ['Ticket', 'Position ID', 'Time', 'Symbol', 'Type', 'Entry', 'Volume', 'Price', 'Profit', 'Balance', 'Comment'],
        ['1', '', '2026.01.01 08:00:00', '', 'balance', '', 0, 0, 1000, 1000, 'Deposit'],
        ['2', '10', '2026.01.02 09:00:00', 'EURUSD', 'buy', 'in', 1, 1.1, 0, 1000, 'EA_1'],
        ['3', '10', '2026.01.02 10:00:00', 'EURUSD', 'sell', 'out', 1, 1.2, 100, 1100, ''],
      ]),
    },
  }
  const accountB: LocalAccount = {
    id: 'mt5:["broker","2"]',
    identity: { login: '2', server: 'Broker', platform: 'mt5' },
    workspace: {
      account: '账户 B',
      initial: 2000,
      currency: 'EUR',
      rules: [{ name: '策略一', prefixes: ['BOT_'] }],
      sourceMode: 'positions',
      ...parseRows([
        ['Ticket', 'Position ID', 'Time', 'Symbol', 'Type', 'Entry', 'Volume', 'Price', 'Profit', 'Balance', 'Comment'],
        ['4', '', '2026.01.03 08:00:00', '', 'balance', '', 0, 0, 2000, 2000, 'Deposit'],
        ['5', '20', '2026.01.04 09:00:00', 'XAUUSD', 'buy', 'in', 1, 2000, 0, 2000, 'BOT_2'],
        ['6', '20', '2026.01.04 10:00:00', 'XAUUSD', 'sell', 'out', 1, 2310, 310, 2310, ''],
      ]),
    },
  }

  const merged = mergeMemberBalanceCurves([accountA, accountB])
  assert.ok(merged)
  assert.equal(merged.periodStart, 0)
  // Day 1: +1000 deposit -> 1000
  // Day 2: +100 profit -> 1100 (R = +10%)
  // Day 3: +2000 deposit on B -> 3100 (cashflow=2000, R = 0%)
  // Day 4: +310 profit on B -> 3410 (R = 310/3100 = +10%)
  // Total TWR = 1.1 * 1.1 - 1 = 21%
  const twr = computeTimeWeightedReturn([
    { timestamp: merged.balanceCurve[0].time, equity: merged.periodStart, cashFlow: 0 },
    ...merged.balanceCurve.map((p) => ({ timestamp: p.time, equity: p.balance, cashFlow: p.cashFlow })),
  ])
  assert.ok(Math.abs(twr.totalReturn - 0.21) < 1e-6, `Expected 21% TWR, got ${twr.totalReturn}`)

  const live = new Map<string, LiveAccountSnapshot>([
    [accountA.id, { login: '1', server: 'Broker', company: 'B', currency: 'USD', balance: 1150, equity: 1160, floating: 10, captured: 500 }],
    [accountB.id, { login: '2', server: 'Broker', company: 'B', currency: 'EUR', balance: 2310, equity: 2300, floating: -10, captured: 500 }],
  ])
  const group: AccountGroup = { id: 'group:mix', name: '混合组', accountIds: [accountA.id, accountB.id], createdAt: 1, updatedAt: 1 }
  const agg = aggregateAccountGroup(group, [accountA, accountB], live)
  assert.equal(agg.mixedCurrency, true)
  assert.deepEqual(agg.currencies, ['USD', 'EUR'])
  assert.equal(agg.report?.balance, 3460)
  assert.equal(agg.report?.equity, 3460)
  assert.equal(agg.report?.floating, 0)
  // 各成员先按各自规则归类，均命中同名「策略一」。
  assert.deepEqual(agg.trades.map((trade) => trade.strategy), ['策略一', '策略一'])
})

test('多桥接平铺异常提醒 + 组内手动刷新跨桥接并发且支持 历史未变化 + 账户维度相关性', async (t) => {
  const scope = effectScope()
  const fetchBefore = globalThis.fetch
  t.after(() => { scope.stop(); globalThis.fetch = fetchBefore })

  let bridgeBOffline = false
  let unchangedCount = 0
  const termA = { id: 'a1', label: 'MT5-VPS1', platform: 'mt5' as const, login: '1001', server: 'S1', status: 'ready', checkedAt: 10 }
  const termB = { id: 'b1', label: 'MT5-VPS2', platform: 'mt5' as const, login: '2001', server: 'S2', status: 'ready', checkedAt: 10 }
  const termBad = { id: 'a2', label: 'MT4-VPS1', platform: 'mt4' as const, login: '', server: '', status: 'mt4_indicator_required', checkedAt: 10 }

  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input))
    const cursor = new Headers(init?.headers).get('X-Sync-Cursor') ?? undefined
    if (url.origin === bridgeB && bridgeBOffline) throw new TypeError('Failed to fetch')

    if (url.pathname === '/v2/sources') {
      return url.origin === bridgeA
        ? Response.json(wireRoster({
            bridgeId: bridgeIdA, bridgeVersion: '1.3.0',
            sources: [{
              ...termA,
              account: { login: termA.login, server: termA.server, company: 'B', currency: 'USD', balance: 1500, equity: 1505, profit: 5 },
              watermark: { historyCount: 10 },
            }],
            pending: [termBad],
          }))
        : Response.json(wireRoster({
            bridgeId: bridgeIdB, bridgeVersion: currentAppVersion,
            sources: [{
              ...termB,
              account: { login: termB.login, server: termB.server, company: 'B', currency: 'USD', balance: 1500, equity: 1505, profit: 5 },
              watermark: { historyCount: 10 },
            }],
          }))
    }
    if (url.pathname.endsWith('/sync')) {
      const ver = url.origin === bridgeA ? '1.3.0' : currentAppVersion
      const target = url.origin === bridgeA ? termA : termB
      const dealRows = [1, 2, 3, 4, 5].flatMap((day) => [
        [String(day * 2 - 1), String(day), String(day), `2026.02.0${day} 09:00:00`, 0, 'EURUSD', 'buy', 'in', 0.1, 1.1, 0, 0, 0, 0, '', 'StratA'],
        [String(day * 2), String(day), String(day), `2026.02.0${day} 10:00:00`, 0, 'EURUSD', 'sell', 'out', 0.1, 1.2, day * 10, 0, 0, 0, '', ''],
      ])
      const payload = wireSync({
        bridgeId: url.origin === bridgeA ? bridgeIdA : bridgeIdB,
        bridgeVersion: ver,
        sourceId: target.id, platform: target.platform, captured: 400,
        snapshot: mt5Snapshot(target.login, target.server, 1500, dealRows),
      }, { cursor })
      if (cursor) {
        unchangedCount++
        return Response.json({ ...payload, capturedAtMs: 405000, history: { mode: 'unchanged' }, positions: { mode: 'unchanged' } })
      }
      return Response.json(payload)
    }
    return Response.json({ code: 'route_not_found' }, { status: 404 })
  }

  const storage = browserStorage()
  const w = scope.run(() => createTradeWorkspace({ storage, confirm: () => true }))!
  await w.loadBridgeAccounts({ host: 'vps1.example', port: '8443', pairingCode: codeA, remember: true })
  await w.loadBridgeAccounts({ host: 'vps2.example', port: '8443', pairingCode: codeB, remember: true })
  const idA = terminalAccountId(termA)
  const idB = terminalAccountId(termB)

  // 创建跨桥接组合并选中。
  const combo = await w.createGroup({ name: '双VPS组合', accountIds: [idA, idB], selectAfter: true })
  assert.ok(combo && isGroupId(w.activeAccountId.value))

  // 手动同步组内全部历史（第 1 次全量，第 2 次全部命中 历史未变化）。
  await w.refreshTerminal()
  assert.equal(w.trades.value.length, 10)
  assert.equal(w.report.value?.balance, 3000)

  await w.refreshTerminal()
  assert.equal(unchangedCount, 2)

  // 相关性页支持按账户维度分组。
  w.page.value = 'correlation'
  w.corrBy.value = 'account'
  await nextTick()
  assert.equal(w.corrLayout.value.n, 2)

  // 模拟 VPS2 离线 + VPS1 下 MT4 异常：全部平铺在 flatBridgeAlerts。
  bridgeBOffline = true
  await w.checkTerminalStatus()
  const alerts = w.flatBridgeAlerts.value
  assert.equal(alerts.length, 2)
  assert.ok(alerts.some((item) => item.kind === 'terminal' && item.host === 'vps1.example:8443' && item.accountLabel === 'MT4'))
  assert.ok(alerts.some((item) => item.kind === 'connection' && item.host === 'vps2.example:8443' && item.code === 'bridge_unavailable'))

  // VPS1 版本为 1.3.0（低于 1.4.1），默认开启更新提醒；支持单条关闭与设置总开关。
  assert.equal(w.bridgeUpdateNoticeEnabled.value, true)
  assert.equal(w.outdatedBridgeNotices.value.length, 1)
  assert.equal(w.visibleOutdatedBridgeNotices.value.length, 1)
  assert.equal(w.outdatedBridgeNotices.value[0].host, 'vps1.example:8443')
  assert.equal(w.outdatedBridgeNotices.value[0].currentVersion, '1.3.0')

  // 支持点击叉子关闭某条断线警告和版本提醒，关闭后 visible 列表隐藏。
  assert.equal(w.visibleBridgeAlerts.value.length, 2)
  w.dismissBridgeAlert(w.visibleBridgeAlerts.value[0])
  assert.equal(w.visibleBridgeAlerts.value.length, 1)
  w.dismissOutdatedBridge(w.visibleOutdatedBridgeNotices.value[0])
  assert.equal(w.visibleOutdatedBridgeNotices.value.length, 0)

  // 断线恢复后再发生断线时，已关闭记录会被清理并重新提醒。
  bridgeBOffline = false
  await w.checkTerminalStatus()
  bridgeBOffline = true
  await w.checkTerminalStatus()
  assert.ok(w.visibleBridgeAlerts.value.some((item) => item.host === 'vps2.example:8443'))

  w.bridgeUpdateNoticeEnabled.value = false
  await nextTick()
  assert.equal(w.outdatedBridgeNotices.value.length, 0)

  // 快桥接先更新，慢桥接不阻塞其他账户，也不触发历史同步。
  const originalFetch = globalThis.fetch
  let release!: () => void
  const slow = new Promise<void>((resolve) => { release = resolve })
  let historyCalls = 0
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input))
    if (url.pathname.endsWith('/sync')) historyCalls++
    if (url.origin === bridgeB) await slow
    const response = await originalFetch(input, init)
    if (url.origin !== bridgeA) return response
    const data = await response.json()
    data.accounts[0].live.balance = 2000
    return Response.json(data)
  }
  const pending = w.checkTerminalStatus()
  try {
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(w.liveAccounts.get(idA)?.balance, 2000)
    assert.equal(w.liveAccounts.get(idB)?.balance, 1500)
  } finally {
    release()
    await pending
  }
  assert.equal(historyCalls, 0)

  // 校验自动更新开关与间隔配置（默认均开启，账户数据默认 60s 最小 30s；交易历史默认 10m 最小 1m）。
  assert.equal(w.accountAutoRefreshEnabled.value, true)
  assert.equal(w.historyAutoRefreshEnabled.value, true)
  assert.equal(w.accountRefreshSeconds.value, 60)
  assert.equal(w.historyRefreshMinutes.value, 10)
  w.accountAutoRefreshEnabled.value = false
  w.historyAutoRefreshEnabled.value = false
  w.accountRefreshSeconds.value = 10
  w.historyRefreshMinutes.value = 0
  await nextTick()
  assert.equal(w.accountAutoRefreshEnabled.value, false)
  assert.equal(w.historyAutoRefreshEnabled.value, false)
  assert.equal(w.accountRefreshSeconds.value, 30)
  assert.equal(w.historyRefreshMinutes.value, 1)
  w.accountRefreshSeconds.value = 45
  w.historyRefreshMinutes.value = 5
  await nextTick()
  assert.equal(w.accountRefreshSeconds.value, 45)
  assert.equal(w.historyRefreshMinutes.value, 5)

  // 重开工作区后自动更新关闭状态与间隔配置保持持久化。
  const reopenScope = effectScope()
  t.after(() => reopenScope.stop())
  const reopened = reopenScope.run(() => createTradeWorkspace({ storage, confirm: () => true }))!
  assert.equal(reopened.accountAutoRefreshEnabled.value, false)
  assert.equal(reopened.historyAutoRefreshEnabled.value, false)
  assert.equal(reopened.accountRefreshSeconds.value, 45)
  assert.equal(reopened.historyRefreshMinutes.value, 5)
})

test('账户组支持独立配置策略规则：组规则优先、成员规则兜底，不污染成员且支持 v4 备份恢复', async (t) => {
  const scope = effectScope()
  const storage = browserStorage()
  t.after(() => scope.stop())
  const w = scope.run(() => createTradeWorkspace({ storage, confirm: () => true }))!

  const makeHtml = (account: string, comments: string[]) => `<html><body><table>
    <tr><td>Trade History Report</td></tr>
    <tr><td>Account:</td><td>${account}</td></tr>
    <tr><th>Open Time</th><th>Close Time</th><th>Order</th><th>Symbol</th><th>Type</th><th>Volume</th><th>Profit</th><th>Comment</th></tr>
    ${comments.map((comment, idx) =>
      `<tr><td>2026.01.0${idx + 1} 09:00:00</td><td>2026.01.0${idx + 1} 10:00:00</td><td>${idx + 1}</td><td>EURUSD</td><td>buy</td><td>0.1</td><td>10</td><td>${comment}</td></tr>`,
    ).join('')}
  </table></body></html>`

  await w.loadFile(new File([makeHtml('301 (USD, Broker-1)', ['GOLD_A', 'MEMBER_ONLY'])], 'a.html', { type: 'text/html' }))
  const accA = w.activeAccountId.value
  w.ruleName.value = '成员黄金'
  w.rulePrefixes.value = ['GOLD_']
  await w.addRule([w.activeAccountId.value])
  w.ruleName.value = '成员专属'
  w.rulePrefixes.value = ['MEMBER_']
  await w.addRule([w.activeAccountId.value])

  await w.loadFile(new File([makeHtml('302 (USD, Broker-2)', ['GOLD_B'])], 'b.html', { type: 'text/html' }))
  const accB = w.activeAccountId.value

  const grp = await w.createGroup({ name: '黄金大组', accountIds: [accA, accB], selectAfter: true })
  assert.ok(grp)

  // 未配分组规则前：accA 用自身规则（成员黄金 / 成员专属），accB 用原备注（GOLD_B）。
  assert.deepEqual(w.resolved.value.map((trade) => trade.strategy).sort(), ['GOLD_B', '成员专属', '成员黄金'])

  // 在分组视图直接配置分组策略规则：覆盖 GOLD_，未覆盖的 MEMBER_ 仍回退成员自身规则。
  w.ruleName.value = '组级黄金聚合'
  w.rulePrefixes.value = ['GOLD_']
  await w.addRule([w.activeAccountId.value])
  assert.equal(w.rules.value.length, 1)
  assert.deepEqual(w.resolved.value.map((trade) => trade.strategy).sort(), ['成员专属', '组级黄金聚合', '组级黄金聚合'])
  assert.equal(w.archivedGroups.value.length, 1)

  // 切回成员单账户：成员自身规则毫发无损，完全隔离！
  await w.switchAccount(accA)
  assert.deepEqual(w.rules.value.map((r) => r.name), ['成员黄金', '成员专属'])
  assert.deepEqual(w.resolved.value.map((trade) => trade.strategy).sort(), ['成员专属', '成员黄金'])

  // 重新打开工作空间：分组规则已持久化。
  const reopened = scope.run(() => createTradeWorkspace({ storage, confirm: () => true }))!
  await reopened.switchAccount(grp.id)
  assert.deepEqual(reopened.rules.value, [{ name: '组级黄金聚合', prefixes: ['GOLD_'] }])
  assert.deepEqual(reopened.resolved.value.map((trade) => trade.strategy).sort(), ['成员专属', '组级黄金聚合', '组级黄金聚合'])

  // v4 备份恢复：分组策略规则完整保留。
  const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const originalCreateURL = URL.createObjectURL
  let exportedBlob: Blob | undefined
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { createElement: () => ({ href: '', download: '', click() {} }) },
  })
  URL.createObjectURL = (blob) => { exportedBlob = blob as Blob; return originalCreateURL(blob) }
  try {
    reopened.downloadBackup('current')
  } finally {
    URL.createObjectURL = originalCreateURL
    if (documentDescriptor) Object.defineProperty(globalThis, 'document', documentDescriptor)
    else Reflect.deleteProperty(globalThis, 'document')
  }
  assert.ok(exportedBlob)
  const fresh = scope.run(() => createTradeWorkspace({ storage: browserStorage(), confirm: () => true }))!
  assert.equal(await fresh.restoreBackup(exportedBlob), true)
  assert.equal(fresh.activeAccountId.value, grp.id)
  assert.deepEqual(fresh.rules.value, [{ name: '组级黄金聚合', prefixes: ['GOLD_'] }])
  assert.deepEqual(fresh.resolved.value.map((trade) => trade.strategy).sort(), ['成员专属', '组级黄金聚合', '组级黄金聚合'])

  await fresh.removeGroupRules(grp.id)
  assert.deepEqual(fresh.rules.value, [])
  assert.deepEqual(fresh.resolved.value.map((trade) => trade.strategy).sort(), ['GOLD_B', '成员专属', '成员黄金'])
})

test('绩效与滑点的显示选择跨分组、报告、路由和重新打开的页面共用，缺少选项时回退到首项', async (t) => {
  const scope = effectScope()
  t.after(() => scope.stop())
  const storage = browserStorage()
  const open = () => scope.run(() => createTradeWorkspace({ storage, confirm: () => true }))!
  const w = open()
  const csv = 'Open Time,Close Time,Order,Symbol,Type,Volume,Profit,Comment\n2026.01.01 10:00,2026.01.02 10:00,1,EURUSD,buy,0.1,20,EA'
  await w.loadFile(new File([csv], 'one.csv', { type: 'text/csv' }))
  const report = w.activeAccountId.value
  const first = await w.createGroup({ name: '组合一', accountIds: [report], selectAfter: true })
  const second = await w.createGroup({ name: '组合二', accountIds: [report] })
  assert.ok(first && second)
  w.navigateTo('analysis')
  w.performanceSplit.value = 'strategy'
  w.performanceMode.value = 'drawdown'
  w.navigateTo('slippage')
  w.slippageSplit.value = 'hour'
  await w.switchAccount(report)
  assert.equal(w.slippageSplit.value, 'hour')
  w.navigateTo('analysis')
  assert.equal(w.performanceSplit.value, 'strategy')
  assert.equal(w.performanceMode.value, 'drawdown')
  const restored = open()
  assert.equal(restored.performanceSplit.value, 'strategy')
  assert.equal(restored.performanceMode.value, 'drawdown')
  assert.equal(restored.slippageSplit.value, 'hour')

  await restored.switchAccount(second.id)
  restored.performanceSplit.value = 'account'
  restored.slippageSplit.value = 'account'
  restored.performanceMode.value = 'balance'
  await restored.switchAccount(report)
  assert.equal(restored.performanceSplit.value, 'none')
  assert.equal(restored.slippageSplit.value, 'symbol')
  assert.equal(restored.performanceMode.value, 'balance')
  const single = open()
  assert.equal(single.performanceSplit.value, 'none')
  assert.equal(single.slippageSplit.value, 'symbol')
  await single.switchAccount(first.id)
  assert.equal(single.performanceSplit.value, 'account')
  assert.equal(single.slippageSplit.value, 'account')

  // 用户在回退后主动选择首项时，应覆盖先前的分组偏好。
  await single.switchAccount(report)
  single.performanceSplit.value = 'none'
  single.slippageSplit.value = 'symbol'
  await single.switchAccount(second.id)
  assert.equal(single.performanceSplit.value, 'none')
  assert.equal(single.slippageSplit.value, 'symbol')
  assert.equal(single.performanceMode.value, 'balance')
})

test('按账户拆分时，同名报告的曲线、图例和明细各自独立，筛选后名称不变', async (t) => {
  const scope = effectScope()
  t.after(() => scope.stop())
  const w = scope.run(() => createTradeWorkspace({ storage: browserStorage(), confirm: () => true }))!
  const accountIds: string[] = []
  for (const profit of [10, 20]) {
    const csv = 'Open Time,Close Time,Order,Symbol,Type,Volume,Profit,Comment\n' +
      `2026.01.01 10:00,2026.01.02 10:00,${profit},EURUSD,buy,0.1,${profit},EA`
    await w.loadFile(new File([csv], `${profit}.csv`, { type: 'text/csv' }))
    w.account.value = 'Report'
    accountIds.push(w.activeAccountId.value)
  }
  assert.ok(await w.createGroup({ name: '同名报告', accountIds, selectAfter: true }))
  w.navigateTo('analysis')
  w.performanceSplit.value = 'account'
  w.performanceMode.value = 'balance'
  const lines = () => w.balanceOption.value.series as { name: string; data: number[] }[]
  const details = w.accountStats.value
  assert.equal(new Set(lines().map(line => line.name)).size, 2)
  assert.deepEqual(lines().map(line => [line.name, line.data[0]]),
    details.map(row => [row.name, w.initial.value + row.net]))
  w.filters.value.accounts = [details[1].key]
  assert.deepEqual(lines().map(line => line.name), [details[1].name])
})

test('首次打开分组时，相关性维度和资金流水筛选的首次修改立即生效', async (t) => {
  const scope = effectScope()
  t.after(() => scope.stop())
  const prefs = scope.run(() => useViewPreferences(ref('new-group'), ref('correlation'), ref(true), browserStorage()))!
  const changes: string[] = []
  scope.run(() => watch(prefs.corrBy, value => changes.push(value), { immediate: true }))
  await nextTick()
  prefs.corrBy.value = 'account'
  await nextTick()
  assert.deepEqual(changes, ['strategySymbol', 'account'])
  scope.run(() => watch(() => prefs.fundsFilters.value.search, value => changes.push(value)))
  prefs.fundsFilters.value.search = 'deposit'
  await nextTick()
  assert.equal(changes.at(-1), 'deposit')
})

test('无效的图表选择使用首项，且无法写入当前不可选的维度', (t) => {
  const scope = effectScope()
  t.after(() => scope.stop())
  const storage = browserStorage(new Map([
    ['metatrader-analyzer-performance-split', 'missing'],
    ['metatrader-analyzer-performance-view', 'missing'],
    ['metatrader-analyzer-slippage-split', 'missing'],
  ]))
  const w = scope.run(() => createTradeWorkspace({ storage }))!
  assert.equal(w.performanceSplit.value, 'none')
  assert.equal(w.performanceMode.value, 'growth')
  assert.equal(w.slippageSplit.value, 'symbol')
  w.performanceSplit.value = 'symbol'
  w.slippageSplit.value = 'month'
  w.performanceSplit.value = 'account'
  w.slippageSplit.value = 'account'
  assert.equal(w.performanceSplit.value, 'symbol')
  assert.equal(w.slippageSplit.value, 'month')
  w.corrBy.value = 'accountStrategy'
  assert.equal(w.corrBy.value, 'strategySymbol')
})

test('每个组、账户、报告的每页筛选条件独立保留，切换页面、切换账号或重开页面均不重置', async (t) => {
  const scope = effectScope()
  const storage = browserStorage()
  t.after(() => scope.stop())
  const w = scope.run(() => createTradeWorkspace({ storage, confirm: () => true }))!

  const makeHtml = (account: string, symbols: [string, string]) => `<html><body><table>
    <tr><td>Trade History Report</td></tr>
    <tr><td>Account:</td><td>${account}</td></tr>
    <tr><th>Open Time</th><th>Close Time</th><th>Order</th><th>Symbol</th><th>Type</th><th>Volume</th><th>Profit</th><th>Comment</th></tr>
    <tr><td>2026.01.01 09:00:00</td><td>2026.01.02 09:00:00</td><td>1</td><td>${symbols[0]}</td><td>buy</td><td>0.1</td><td>10</td><td>S1</td></tr>
    <tr><td>2026.01.03 09:00:00</td><td>2026.01.04 09:00:00</td><td>2</td><td>${symbols[1]}</td><td>sell</td><td>0.1</td><td>20</td><td>S2</td></tr>
  </table></body></html>`

  await w.loadFile(new File([makeHtml('401 (USD, Broker-A)', ['EURUSD', 'XAUUSD'])], 'a.html', { type: 'text/html' }))
  const accA = w.activeAccountId.value
  await w.loadFile(new File([makeHtml('402 (USD, Broker-B)', ['GBPUSD', 'USDJPY'])], 'b.html', { type: 'text/html' }))
  const accB = w.activeAccountId.value
  const grp = await w.createGroup({ name: '多页筛选组', accountIds: [accA, accB], selectAfter: true })
  assert.ok(grp)

  // 在组视图下为四页分别设置不同筛选条件。
  w.navigateTo('analysis')
  const metrics = ['name', 'net'] as const
  w.useTableSort('performance:strategy', metrics).toggleSort('net', 'desc')
  w.filters.value = { ...w.filters.value, from: '2026-01-01', symbols: ['EURUSD'] }
  w.performanceSplit.value = 'account'

  w.navigateTo('trades')
  w.filters.value = { ...w.filters.value, direction: 'sell', symbols: ['XAUUSD'] }
  w.search.value = 'S2'

  w.navigateTo('funds')
  w.fundsFilters.value = { from: '2026-01-01', to: '2026-01-31', accounts: [accA], search: 'dep' }

  w.navigateTo('correlation')
  w.corrFilters.value = { from: '2026-01-01', to: '2026-01-10', symbols: ['EURUSD'], strategies: [] }
  w.corrBy.value = 'account'

  // 切回各页：每一页独立保留，互不干扰。
  w.navigateTo('analysis')
  assert.deepEqual(w.filters.value.symbols, ['EURUSD'])
  assert.equal(w.filters.value.direction, '')
  assert.equal(w.performanceSplit.value, 'account')

  w.navigateTo('trades')
  assert.deepEqual(w.filters.value.symbols, ['XAUUSD'])
  assert.equal(w.filters.value.direction, 'sell')
  assert.equal(w.search.value, 'S2')

  // 切换到单账户 A 并设置其独立筛选条件。
  await w.switchAccount(accA)
  w.navigateTo('trades')
  assert.equal(w.useTableSort('performance:strategy', metrics).ariaSort('net'), 'descending')
  assert.deepEqual(w.filters.value.symbols, [])
  assert.equal(w.search.value, '')
  w.filters.value = { ...w.filters.value, from: '2026-01-02', symbols: ['EURUSD'] }
  w.search.value = 'A-only'
  w.fundsFilters.value = { from: '2026-01-05', to: '', accounts: [], search: 'wire' }

  // 切回组视图：组内每页的筛选条件完好无损。
  await w.switchAccount(grp.id)
  w.navigateTo('analysis')
  assert.deepEqual(w.filters.value.symbols, ['EURUSD'])
  assert.equal(w.performanceSplit.value, 'account')
  w.navigateTo('trades')
  assert.deepEqual(w.filters.value.symbols, ['XAUUSD'])
  assert.equal(w.search.value, 'S2')
  assert.deepEqual(w.fundsFilters.value, { from: '2026-01-01', to: '2026-01-31', accounts: [accA], search: 'dep' })
  assert.equal(w.corrBy.value, 'account')
  assert.equal(w.corrFilters.value.to, '2026-01-10')

  // 模拟刷新浏览器重新初始化工作空间：每个组与账户的每页筛选均从 storage 完整恢复。
  await nextTick()
  const reopened = scope.run(() => createTradeWorkspace({ storage, confirm: () => true }))!
  assert.equal(reopened.activeAccountId.value, grp.id)
  reopened.navigateTo('trades')
  assert.deepEqual(reopened.filters.value.symbols, ['XAUUSD'])
  assert.equal(reopened.search.value, 'S2')
  assert.deepEqual(reopened.fundsFilters.value, { from: '2026-01-01', to: '2026-01-31', accounts: [accA], search: 'dep' })
  assert.equal(reopened.corrBy.value, 'account')

  await reopened.switchAccount(accA)
  reopened.navigateTo('trades')
  assert.deepEqual(reopened.filters.value.symbols, ['EURUSD'])
  assert.equal(reopened.search.value, 'A-only')
  assert.equal(reopened.fundsFilters.value.search, 'wire')
  reopened.navigateTo('analysis')
  assert.equal(reopened.useTableSort('performance:strategy', metrics).ariaSort('net'), 'descending')
})

test('前缀、后缀和完整备注按分组、账号、全局依次匹配并支持 v4 备份恢复', async (t) => {
  const scope = effectScope()
  const storage = browserStorage()
  t.after(() => scope.stop())
  const w = scope.run(() => createTradeWorkspace({ storage, confirm: () => true }))!

  const makeHtml = (account: string, comments: string[]) => `<html><body><table>
    <tr><td>Trade History Report</td></tr>
    <tr><td>Account:</td><td>${account}</td></tr>
    <tr><th>Open Time</th><th>Close Time</th><th>Order</th><th>Symbol</th><th>Type</th><th>Volume</th><th>Profit</th><th>Comment</th></tr>
    ${comments.map((comment, idx) =>
      `<tr><td>2026.01.0${idx + 1} 09:00:00</td><td>2026.01.0${idx + 1} 10:00:00</td><td>${idx + 1}</td><td>BTCUSD</td><td>buy</td><td>0.1</td><td>10</td><td>${comment}</td></tr>`,
    ).join('')}
  </table></body></html>`

  await w.loadFile(new File([makeHtml('501 (USD, Broker-1)', ['BTCUSD_RB2_07_FIXED', 'DE40_B_FIXED'])], 'a.html', { type: 'text/html' }))
  const accA = w.activeAccountId.value
  await w.loadFile(new File([makeHtml('502 (USD, Broker-2)', ['BTCUSD_RB2_11_NEW', 'DE40_E_FIXED'])], 'b.html', { type: 'text/html' }))
  const accB = w.activeAccountId.value

  // 新建默认全局，直接汇总所有账户的开仓备注。
  assert.deepEqual(w.ruleTargets.value, ['global'])
  assert.equal(w.ruleValueCounts.value.length, 4)

  // 添加全局公共前缀规则（一次配置，所有账户含未来新版本 BTCUSD_RB2_11_NEW 自动命中）
  w.ruleName.value = 'BTC突破系列'
  w.rulePrefixes.value = ['BTCUSD_RB2_']
  await w.addRule()
  assert.deepEqual(w.ruleTargets.value, ['global'])
  w.ruleName.value = '固定系列'
  w.ruleSuffixes.value = ['_FIXED']
  await w.addRule()

  // 单账户 B（未配专属规则）直接命中全局规则
  assert.deepEqual(w.resolved.value.map((trade) => trade.strategy), ['BTC突破系列', '固定系列'])

  // BTC 同时命中两条全局规则，以先保存的为准。账户规则可以覆盖全局后缀。
  await w.switchAccount(accA)
  assert.deepEqual(w.resolved.value.map((trade) => trade.strategy), ['BTC突破系列', '固定系列'])
  w.ruleName.value = 'A专属德指'
  w.ruleExactMatches.value = ['DE40_B_FIXED']
  await w.addRule([w.activeAccountId.value])
  assert.deepEqual(w.resolved.value.map((trade) => trade.strategy), ['BTC突破系列', 'A专属德指'])

  // 账户组视图：分组专属 > 成员专属 > 全局通用
  const grp = await w.createGroup({ name: '多账号组合', accountIds: [accA, accB], selectAfter: true })
  assert.ok(grp)
  assert.deepEqual(
    w.resolved.value.map((trade) => trade.strategy).sort(),
    ['A专属德指', 'BTC突破系列', 'BTC突破系列', '固定系列'],
  )
  w.ruleName.value = '组级统一BTC'
  w.rulePrefixes.value = ['BTCUSD_RB2_07']
  w.ruleSuffixes.value = ['_11_NEW']
  await w.addRule([w.activeAccountId.value])
  assert.deepEqual(
    w.resolved.value.map((trade) => trade.strategy).sort(),
    ['A专属德指', '固定系列', '组级统一BTC', '组级统一BTC'],
  )

  // 刷新重开 + v4 全量备份恢复均完整保留 globalRules
  const reopened = scope.run(() => createTradeWorkspace({ storage, confirm: () => true }))!
  assert.equal(reopened.globalRules.value.length, 2)
  assert.deepEqual(reopened.globalRules.value[1].suffixes, ['_FIXED'])
  assert.deepEqual(reopened.rules.value[0].suffixes, ['_11_NEW'])

  const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const originalCreateURL = URL.createObjectURL
  let exportedBlob: Blob | undefined
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { createElement: () => ({ href: '', download: '', click() {} }) },
  })
  URL.createObjectURL = (blob) => { exportedBlob = blob as Blob; return originalCreateURL(blob) }
  try {
    reopened.downloadBackup('all')
  } finally {
    URL.createObjectURL = originalCreateURL
    if (documentDescriptor) Object.defineProperty(globalThis, 'document', documentDescriptor)
    else Reflect.deleteProperty(globalThis, 'document')
  }
  assert.ok(exportedBlob)
  const fresh = scope.run(() => createTradeWorkspace({ storage: browserStorage(), confirm: () => true }))!
  assert.equal(await fresh.restoreBackup(exportedBlob), true)
  assert.equal(fresh.globalRules.value.length, 2)
  assert.deepEqual(fresh.globalRules.value, reopened.globalRules.value)
  assert.deepEqual(fresh.rules.value, reopened.rules.value)
  assert.deepEqual(
    fresh.resolved.value.map((trade) => trade.strategy).sort(),
    ['A专属德指', '固定系列', '组级统一BTC', '组级统一BTC'],
  )

  await fresh.clearGlobalRules()
  assert.equal(fresh.globalRules.value.length, 0)
})
