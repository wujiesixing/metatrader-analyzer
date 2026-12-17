import test from 'node:test'
import assert from 'node:assert/strict'
import { effectScope, nextTick } from 'vue'
import { createTradeWorkspace } from '../../src/composables/useTradeWorkspace.ts'
import { useBridgeConnections } from '../../src/composables/useBridgeConnections.ts'
import { isGroupId, reportAccountId, terminalAccountId } from '../../src/lib/metatrader/localAccounts.ts'
import { bridgeAddress, bridgeEndpoint } from '../../src/lib/metatrader/bridgeClient.ts'

const address = 'https://vps.example:8443'
const localBridgeAddress = 'http://127.0.0.1:8765'
const bridgeId = '03fd3881-7622-4f84-878c-6a5ebfad3510'
const a = { login: '123', server: 'Broker-A', label: 'Terminal A', id: 'a', status: 'ready', checkedAt: 10, platform: 'mt5' as const }
const b = { ...a, server: 'Broker-B', label: 'Terminal B', id: 'b' }
const connectionsKey = 'metatrader-analyzer-bridge-connections'
const remoteConnection = { host: 'vps.example', port: '8443', remember: true }
const localConnection = { host: '127.0.0.1', port: '8765', remember: true }

function browserStorage(items = new Map<string, string>()) {
  return { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => { items.set(key, value) } }
}

function liveAccount(terminal: typeof a, balance: number) {
  return {
    login: terminal.login,
    server: terminal.server,
    company: 'Broker',
    currency: 'USD',
    balance,
    equity: balance,
    profit: 0,
  }
}

function snapshot(terminal: typeof a, balance: number) {
  const table = (columns: string) => ({ columns: columns.split('|'), rows: [] })
  return {
    format: 'metatrader-analyzer-snapshot',
    version: 2, mode: 'full', ordersTotal: 0, dealsTotal: 0,
    platform: terminal.platform,
    capturedAt: '2026.12.04 09:00:00',
    account: liveAccount(terminal, balance),
    tables: {
      orders: table('Ticket|Position ID|Time|Time MSC|Symbol|Type|Volume|Price|State|Magic|Comment'),
      deals: table('Ticket|Order|Position ID|Time|Time MSC|Symbol|Type|Entry|Volume|Price|Profit|Commission|Swap|Fee|Magic|Comment'),
      positions: table('Ticket|Position ID|Time|Time MSC|Symbol|Type|Volume|Price|Market Price|Profit|Swap|Magic|Comment'),
    },
  }
}

test('统一地址只允许环回 HTTP 或外部 HTTPS，拒绝凭据和额外路径', () => {
  assert.equal(bridgeAddress(address + '/'), address)
  assert.equal(bridgeAddress('http://localhost:8766'), 'http://127.0.0.1:8766')
  assert.equal(bridgeAddress('http://[::1]:9180'), 'http://[::1]:9180')
  for (const invalid of ['http://vps.example:8443', 'https://127.0.0.1:8766', 'https://user:secret@vps.example', address + '/redirect', address + '?token=secret']) {
    assert.throws(() => bridgeAddress(invalid))
  }
})

test('域名、IPv4 和 IPv6 与端口组成 HTTPS 地址', () => {
  assert.equal(bridgeEndpoint('', ''), localBridgeAddress)
  assert.equal(bridgeEndpoint('127.0.0.1', ''), localBridgeAddress)
  assert.equal(bridgeEndpoint('::1', '9080'), 'http://[::1]:9080')
  assert.equal(bridgeEndpoint(' VPS.EXAMPLE ', '8443'), address)
  assert.equal(bridgeEndpoint('192.0.2.5', '443'), 'https://192.0.2.5')
  assert.equal(bridgeEndpoint('2001:db8::1', '8443'), 'https://[2001:db8::1]:8443')
  assert.equal(bridgeEndpoint('[2001:db8::1]', '8443'), 'https://[2001:db8::1]:8443')
  for (const host of ['https://vps.example', 'vps.example/other', 'user@vps.example', 'vps.example:8443', '127.1']) {
    assert.throws(() => bridgeEndpoint(host, '8443'))
  }
  for (const port of ['0', '65536', '1e3']) assert.throws(() => bridgeEndpoint('vps.example', port))
})

test('本机和 VPS 连接保存在同一个列表，移除一个不影响另一个', () => {
  const local = { address: localBridgeAddress, bridgeId, rememberPairingCode: true, pairingCode: 'a'.repeat(43) }
  const remote = { address, bridgeId, rememberPairingCode: true, pairingCode: 'b'.repeat(43) }
  const storage = browserStorage(new Map([
    [connectionsKey, JSON.stringify([local, remote])],
  ]))
  const connections = useBridgeConnections(storage)
  assert.equal(connections.profiles.value.length, 2)
  assert.ok(connections.isConnected(local))
  assert.ok(connections.isConnected(remote))
  connections.remove(local.address)
  assert.equal(useBridgeConnections(storage).hasPairingCode(local.address), false)
  assert.ok(useBridgeConnections(storage).hasPairingCode(remote.address))
})

test('连接按地址恢复，配对码按端口保存，取消记忆或移除时清除', async () => {
  const otherAddress = 'https://vps.example:9443'
  const firstCode = 'a'.repeat(43)
  const otherCode = 'b'.repeat(43)
  const storage = browserStorage(new Map([[connectionsKey, JSON.stringify([{ address, bridgeId, rememberPairingCode: false }])]]))
  const ports: string[] = []
  const fetchBefore = globalThis.fetch
  globalThis.fetch = async (input, options) => {
    const { origin, port } = new URL(String(input))
    const code = origin === address ? firstCode : otherCode
    assert.equal(new Headers(options?.headers).get('Authorization'), 'Bearer ' + code)
    ports.push(port)
    return Response.json({ bridgeId, protocol: 'metatrader-analyzer-bridge', version: 1, sources: [a, b] })
  }
  try {
    const firstVisit = useBridgeConnections(storage)
    assert.equal(firstVisit.profiles.value[0].address, address)
    assert.equal(firstVisit.hasPairingCode(address), false)
    await firstVisit.connect(address, firstCode)
    await assert.rejects(firstVisit.connect(otherAddress, ''), /请输入.*配对码/)
    await firstVisit.connect(otherAddress, otherCode)

    const reopened = useBridgeConnections(storage)
    await reopened.connect(address, '')
    await reopened.connect(otherAddress, '')
    assert.deepEqual(ports, ['8443', '9443', '8443', '9443'])

    reopened.setRememberPairingCode(address, false)
    assert.equal(reopened.hasPairingCode(address), true)
    const freshTab = useBridgeConnections(storage)
    assert.equal(freshTab.profiles.value.find((profile) => profile.address === address)?.rememberPairingCode, false)
    await assert.rejects(freshTab.connect(address, ''), /请输入.*配对码/)
    freshTab.remove(otherAddress)
    assert.equal(useBridgeConnections(storage).hasPairingCode(otherAddress), false)
    assert.ok(!storage.getItem(connectionsKey)?.includes(otherCode))
    assert.ok(!storage.getItem(connectionsKey)?.includes(firstCode))
  } finally {
    globalThis.fetch = fetchBefore
  }
})

test('另一个页面清除浏览器存储后，当前页面清除连接和会话配对码', async () => {
  const items = new Map<string, string>()
  const scope = effectScope()
  const windowBefore = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const fetchBefore = globalThis.fetch
  const bus = new EventTarget()
  Object.defineProperty(globalThis, 'window', { configurable: true, value: bus })
  globalThis.fetch = async () => Response.json({ bridgeId, protocol: 'metatrader-analyzer-bridge', version: 1, sources: [a] })
  try {
    const connections = scope.run(() => useBridgeConnections(browserStorage(items)))!
    await connections.connect(address, 'a'.repeat(43))
    assert.equal(connections.hasPairingCode(address), true)
    items.clear()
    bus.dispatchEvent(Object.assign(new Event('storage'), { key: null }))
    assert.equal(connections.profiles.value.length, 0)
    assert.equal(connections.hasPairingCode(address), false)
    await assert.rejects(connections.connect(address, ''), /请输入.*配对码/)
    await connections.connect(localBridgeAddress, 'b'.repeat(43))
    assert.deepEqual(connections.profiles.value.map((profile) => profile.address), [localBridgeAddress])
  } finally {
    scope.stop()
    globalThis.fetch = fetchBefore
    if (windowBefore) Object.defineProperty(globalThis, 'window', windowBefore)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})

test('过期的配对码会清除，输错新配对码不会覆盖已验证的配对码', async () => {
  const originalCode = 'a'.repeat(43)
  const newCode = 'b'.repeat(43)
  const storage = browserStorage()
  const remote = useBridgeConnections(storage)
  const fetchBefore = globalThis.fetch
  let accepted = 'Bearer ' + originalCode
  globalThis.fetch = async (_input, options) => new Headers(options?.headers).get('Authorization') === accepted
    ? Response.json({ bridgeId, protocol: 'metatrader-analyzer-bridge', version: 1, sources: [a] })
    : Response.json({ code: 'remote_key_invalid' }, { status: 401 })
  try {
    await remote.connect(address, originalCode)
    await assert.rejects(remote.connect(address, newCode), /配对码不正确/)
    assert.ok(storage.getItem(connectionsKey)?.includes(originalCode))
    accepted = 'Bearer ' + newCode
    await assert.rejects(remote.connect(address, ''), /配对码不正确/)
    assert.equal(remote.hasPairingCode(address), false)
    assert.ok(!storage.getItem(connectionsKey)?.includes(originalCode))
    await remote.connect(address, newCode)
    assert.equal(useBridgeConnections(storage).hasPairingCode(address), true)
  } finally {
    globalThis.fetch = fetchBefore
  }
})

test('远程同号异服独立读取，连接时只拉取实时账号，历史仅手动刷新且拒绝不符与过期快照', async () => {
  const storage = new Map<string, string>()
  const secret = 'a'.repeat(43)
  let accountA = { bridgeId, sourceId: a.id, captured: 200, platform: a.platform, snapshot: snapshot(a, 100) }
  const accountB = { bridgeId, sourceId: b.id, captured: 200, platform: b.platform, snapshot: snapshot(b, 200) }
  const paths: string[] = []
  const scope = effectScope()
  const fetchBefore = globalThis.fetch
  globalThis.fetch = async (input, options) => {
    assert.equal(options?.method, undefined)
    assert.equal(options?.redirect, 'error')
    assert.equal(new Headers(options?.headers).get('Authorization'), 'Bearer ' + secret)
    const url = new URL(String(input))
    assert.equal(url.origin, address)
    paths.push(url.pathname)
    if (url.pathname === '/v1/sources') {
      return Response.json({
        bridgeId,
        bridgeVersion: '1.4.0',
        protocol: 'metatrader-analyzer-bridge',
        version: 1,
        sources: [
          { ...a, account: liveAccount(a, 100) },
          { ...b, account: liveAccount(b, 200) },
        ],
      })
    }
    return Response.json(url.pathname.endsWith('/a/snapshot') ? accountA : accountB)
  }
  try {
    const workspace = scope.run(() => createTradeWorkspace({ storage: browserStorage(storage) }))!
    assert.equal(await workspace.loadBridgeAccounts({ ...remoteConnection, pairingCode: secret }), true)
    assert.deepEqual([...storage.keys()].filter((key) => storage.get(key)?.includes(secret)), [connectionsKey])
    // 2 个终端自动创建默认分组并选中该组，单次 /v1/sources 同时拿齐状态与实时结余（零额外请求）。
    assert.ok(isGroupId(workspace.activeAccountId.value))
    assert.equal(workspace.report.value?.balance, 300)
    assert.deepEqual(paths, ['/v1/sources'])
    assert.deepEqual(
      workspace.accountOptions.value.filter((item) => !item.isGroup).map((item) => item.id),
      [terminalAccountId(a), terminalAccountId(b)],
    )

    const currentBalance = () => workspace.report.value?.balance
    // 切换账户 0 网络请求，直接从合并缓存读取实时结余。
    await workspace.switchAccount(terminalAccountId(a))
    assert.deepEqual(paths, ['/v1/sources'])
    assert.equal(workspace.activeIdentity.value?.server, a.server)
    assert.equal(workspace.report.value, null)
    assert.equal(workspace.activeLiveAccount.value?.balance, 100)
    await workspace.refreshTerminal()
    assert.equal(currentBalance(), 100)

    await workspace.switchAccount(terminalAccountId(b))
    assert.equal(workspace.activeIdentity.value?.server, b.server)
    await workspace.refreshTerminal()
    assert.equal(currentBalance(), 200)

    await workspace.switchAccount(terminalAccountId(a))
    accountA = { ...accountA, captured: 210, snapshot: snapshot(b, 500) }
    await workspace.refreshTerminal()
    assert.match(workspace.activeRefreshError.value, /账户已变化/)
    assert.equal(currentBalance(), 100)
    accountA = { ...accountA, captured: 190, snapshot: snapshot(a, 800) }
    await workspace.refreshTerminal()
    assert.match(workspace.activeRefreshError.value, /更早/)
    assert.equal(currentBalance(), 100)
    accountA = { ...accountA, captured: 220, snapshot: snapshot(a, 120) }
    await workspace.refreshTerminal()
    assert.equal(workspace.activeRefreshError.value, '')
    assert.equal(currentBalance(), 120)
    assert.equal(workspace.activeBridgeSource.value?.sourceId, a.id)

    const reopened = scope.run(() => createTradeWorkspace({ storage: browserStorage(storage) }))!
    assert.equal(reopened.activeAccountId.value, terminalAccountId(a))
    assert.equal(reopened.report.value?.balance, 120)
    assert.equal(reopened.activeBridgeSource.value?.sourceId, a.id)
    accountA = { ...accountA, captured: 230, snapshot: snapshot(a, 140) }
    const requestsBeforeRefresh = paths.length
    await reopened.refreshTerminal()
    assert.deepEqual(paths.slice(requestsBeforeRefresh), ['/v1/sources/a/snapshot'])
    assert.equal(reopened.activeBridgeSource.value?.captured, 230)
    assert.equal(reopened.report.value?.balance, 140)
  } finally {
    globalThis.fetch = fetchBefore
    scope.stop()
  }
})

test('首账户暂不可读时保留全部可识别账户，重开后仍按终端顺序排列', async (t) => {
  const scope = effectScope()
  t.after(() => scope.stop())
  const items = new Map<string, string>()
  const storage = browserStorage(items)
  const key = 'metatrader-analyzer-accounts'
  const first = { ...a, label: 'MetaTrader 5-1', status: 'offline' }
  const last = { ...b, label: 'MetaTrader 5-10' }
  const blank = { ...a, id: 'blank', label: 'MetaTrader 5', status: 'not_signed_in', login: '', server: '' }
  const duplicate = { ...last, id: 'duplicate', label: 'MetaTrader 5-2', status: 'offline' }
  const paths: string[] = []
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const path = new URL(String(input)).pathname
    paths.push(path)
    if (path === '/v1/sources') return Response.json({
      bridgeId, bridgeVersion: '1.4.0', protocol: 'metatrader-analyzer-bridge', version: 1,
      sources: [first, { ...last, label: duplicate.label + ', ' + last.label, terminals: [duplicate, last], account: liveAccount(last, 200) }],
      pending: [blank],
    })
    if (path === '/v1/sources/a/snapshot') {
      const registered = JSON.parse(items.get(key)!)
      assert.deepEqual(registered.accounts.filter((item: { id: string }) => item.id !== 'local')
        .map((item: { id: string }) => item.id), [terminalAccountId(first), terminalAccountId(last)])
      return Response.json({ code: 'offline' }, { status: 409 })
    }
    assert.equal(path, '/v1/sources/b/snapshot')
    return Response.json({ bridgeId, sourceId: last.id, captured: 240, platform: last.platform, snapshot: snapshot(last, 200) })
  })
  const workspace = scope.run(() => createTradeWorkspace({ storage }))!
  workspace.terminalOpen.value = true
  assert.equal(await workspace.loadBridgeAccounts({ ...localConnection, pairingCode: 'a'.repeat(43), remember: false }), true)
  assert.equal(workspace.terminalOpen.value, false)
  assert.ok(isGroupId(workspace.activeAccountId.value))
  assert.deepEqual(paths, ['/v1/sources'])
  const expectedIds = [terminalAccountId(first), terminalAccountId(last)]
  assert.deepEqual(workspace.accountOptions.value.filter((item) => !item.isGroup).map(({ id }) => id), expectedIds)

  // 保存顺序与 IndexedDB 键顺序可能不同，账户排序不能依赖载入顺序。
  const saved = JSON.parse(items.get(key)!)
  items.set(key, JSON.stringify({ ...saved, accounts: saved.accounts.toReversed() }))
  const reopened = scope.run(() => createTradeWorkspace({ storage }))!
  assert.deepEqual(reopened.accountOptions.value.filter((item) => !item.isGroup).map(({ id }) => id), expectedIds)
  await reopened.switchAccount(terminalAccountId(last))
  assert.equal(reopened.activeAccountId.value, terminalAccountId(last))
  assert.equal(reopened.report.value, null)

  await workspace.switchAccount(terminalAccountId(first))
  await workspace.refreshTerminal()
  assert.match(workspace.activeRefreshError.value, /终端未运行/)

  await workspace.switchAccount(terminalAccountId(last))
  await workspace.refreshTerminal()
  assert.equal(workspace.report.value?.balance, 200)
})

test('同一账户的异常按终端显示，合并行不重复报警，恢复后只清除对应预警', async (t) => {
  const scope = effectScope()
  t.after(() => scope.stop())
  const left = { ...a, id: 't1', label: 'MT5-1', status: 'offline' }
  const right = { ...a, id: 't2', label: 'MT5-2', status: 'disconnected' }
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    bridgeId, protocol: 'metatrader-analyzer-bridge', version: 1,
    sources: [{ ...a, label: 'MT5-1, MT5-2', status: left.status, terminals: [left, right] }],
  }))
  const w = scope.run(() => createTradeWorkspace({ storage: browserStorage() }))!
  assert.ok(await w.loadBridgeAccounts({ ...localConnection, pairingCode: 'a'.repeat(43) }))
  await w.checkTerminalStatus()
  assert.equal(w.savedAccounts.value.length, 1)
  assert.equal(w.savedGroups.value.length, 0)
  assert.deepEqual(w.flatBridgeAlerts.value.map((item) => item.accountLabel), ['MT5 #123 · Broker-A', 'MT5 #123 · Broker-A'])
  assert.deepEqual(w.flatBridgeAlerts.value.map((item) => item.code), ['offline', 'disconnected'])
  assert.doesNotMatch(JSON.stringify(w.flatBridgeAlerts.value), /MT5-[12]/)
  left.status = 'ready'
  await w.checkTerminalStatus()
  assert.equal(w.activeBridgeWarning.value, '')
  assert.deepEqual(w.flatBridgeAlerts.value.map((item) => item.code), ['disconnected'])
})

test('本机多终端只读，手动切换后旧账户刷新不覆盖历史', async () => {
  const storage = browserStorage()
  const scope = effectScope()
  const code = 'c'.repeat(43)
  const realFetch = globalThis.fetch
  const changed = { ...a, login: '456' }
  let current = a
  globalThis.fetch = async (input, options) => {
    const url = new URL(String(input))
    assert.equal(url.origin, localBridgeAddress)
    assert.equal(new Headers(options?.headers).get('Authorization'), 'Bearer ' + code)
    assert.equal(options?.method, undefined)
    if (url.pathname === '/v1/sources')
      return Response.json({ bridgeId, protocol: 'metatrader-analyzer-bridge', version: 1, sources: [current, b] })
    if (url.pathname === '/v1/accounts') {
      return Response.json({
        bridgeId, protocol: 'metatrader-analyzer-bridge', version: 1,
        accounts: [
          { id: current.id, platform: current.platform, status: 'ready', captured: 230, account: liveAccount(current, 100) },
          { id: b.id, platform: b.platform, status: 'ready', captured: 230, account: liveAccount(b, 200) },
        ],
      })
    }
    if (url.pathname.endsWith('/account')) {
      const terminal = url.pathname.includes('/a/') ? current : b
      return Response.json({
        bridgeId, sourceId: terminal.id, platform: terminal.platform, captured: 230,
        account: liveAccount(terminal, terminal.id === a.id ? 100 : 200),
      })
    }
    const terminal = url.pathname.endsWith('/a/snapshot') ? current : b
    return Response.json({ bridgeId, sourceId: terminal.id, captured: 230, platform: terminal.platform,
      snapshot: snapshot(terminal, terminal.id === a.id ? 100 : 200) })
  }
  try {
    const workspace = scope.run(() => createTradeWorkspace({ storage }))!
    await workspace.loadBridgeAccounts({ ...localConnection, pairingCode: code })
    assert.equal(workspace.accountOptions.value.filter((item) => !item.isGroup).length, 2)
    await workspace.switchAccount(terminalAccountId(b))
    await workspace.refreshTerminal()
    assert.equal(workspace.report.value?.balance, 200)
    assert.equal(workspace.activeBridgeSource.value?.sourceId, b.id)
    await workspace.switchAccount(terminalAccountId(a))
    await workspace.refreshTerminal()
    assert.equal(workspace.report.value?.balance, 100)
    current = changed
    await workspace.refreshTerminal()
    assert.match(workspace.activeRefreshError.value, /账户已变化/)
    assert.equal(workspace.activeIdentity.value?.login, a.login)
    assert.equal(workspace.report.value?.balance, 100)

    await workspace.loadBridgeAccounts({ ...localConnection, pairingCode: '' })
    await workspace.switchAccount(terminalAccountId(changed))
    assert.equal(workspace.activeIdentity.value?.login, changed.login)
    assert.equal(workspace.activeRefreshError.value, '')
    assert.ok(workspace.accountOptions.value.some((account) => account.id === terminalAccountId(a)))
  } finally {
    globalThis.fetch = realFetch
    scope.stop()
  }
})

test('轮询区分当前桥接账户异常，取消共享或恢复后清除提示', async (t) => {
  const scope = effectScope()
  const fetchBefore = globalThis.fetch
  t.after(() => { scope.stop(); globalThis.fetch = fetchBefore })
  const code = 'e'.repeat(43)
  let sources = [a, b]
  let bridgeReachable = true
  let snapshotFailure: string | undefined
  const paths: string[] = []
  globalThis.fetch = async (input, options) => {
    const url = new URL(String(input))
    assert.equal(url.origin, localBridgeAddress)
    assert.equal(new Headers(options?.headers).get('Authorization'), 'Bearer ' + code)
    paths.push(url.pathname)
    if (!bridgeReachable) throw new TypeError('Failed to fetch')
    if (url.pathname === '/v1/sources')
      return Response.json({ bridgeId, protocol: 'metatrader-analyzer-bridge', version: 1, sources })
    if (url.pathname === '/v1/accounts') {
      return Response.json({
        bridgeId, protocol: 'metatrader-analyzer-bridge', version: 1,
        accounts: [{ id: a.id, platform: a.platform, status: 'ready', captured: 240, account: liveAccount(a, 100) }],
      })
    }
    if (url.pathname === '/v1/sources/a/account') {
      return Response.json({ bridgeId, sourceId: a.id, platform: a.platform, captured: 240, account: liveAccount(a, 100) })
    }
    assert.equal(url.pathname, '/v1/sources/a/snapshot')
    if (snapshotFailure) return Response.json({ code: snapshotFailure }, { status: 409 })
    return Response.json({ bridgeId, sourceId: a.id, platform: a.platform, captured: 240, snapshot: snapshot(a, 100) })
  }

  const workspace = scope.run(() => createTradeWorkspace({ storage: browserStorage() }))!
  await workspace.loadBridgeAccounts({ ...localConnection, pairingCode: code })
  await workspace.switchAccount(terminalAccountId(a))
  await workspace.refreshTerminal()
  const before = paths.length
  for (const [status, warning] of [
    ['offline', /终端未运行/],
    ['disconnected', /交易服务器断开/],
    ['not_signed_in', /终端尚未登录/],
    ['terminal_unavailable', /暂时无法读取终端/],
    ['mt5_ipc_unavailable', /工具 → 选项 → 社区.*与 Python 集成/],
  ] as const) {
    sources = [{ ...a, status }, b]
    await workspace.checkTerminalStatus()
    assert.match(workspace.activeBridgeWarning.value, warning)
  }
  sources = [b]
  await workspace.checkTerminalStatus()
  assert.equal(workspace.activeBridgeWarning.value, '')
  const binding = () => workspace.activeBridgeSource.value
  const report = () => workspace.report.value
  assert.equal(binding(), undefined)
  assert.equal(report()?.balance, 100)
  sources = [{ ...a, login: '456' }, b]
  await workspace.checkTerminalStatus()
  const replacement = terminalAccountId(sources[0])
  assert.deepEqual(workspace.savedGroups.value[0].accountIds, [replacement, terminalAccountId(b)])
  assert.equal(workspace.activeIdentity.value?.login, a.login)
  await workspace.switchAccount(replacement)
  assert.equal(binding()?.sourceId, a.id)
  assert.equal(report(), null)

  bridgeReachable = false
  await workspace.checkTerminalStatus()
  assert.match(workspace.activeBridgeWarning.value, /无法连接桥接/)
  bridgeReachable = true
  sources = [{ ...a, status: 'checking', checkedAt: 0, login: '456' }, b]
  await workspace.checkTerminalStatus()
  assert.match(workspace.activeBridgeWarning.value, /无法连接桥接/)
  sources = [a, b]
  await workspace.checkTerminalStatus()
  await workspace.switchAccount(terminalAccountId(a))
  assert.equal(workspace.activeBridgeWarning.value, '')
  assert.equal(workspace.activeIdentity.value?.login, a.login)
  assert.equal(workspace.activeBridgeSource.value?.captured, 240)
  assert.equal(workspace.report.value?.balance, 100)
  assert.deepEqual(paths.slice(before), Array(10).fill('/v1/sources'))

  sources = [b]
  snapshotFailure = 'remote_source_not_found'
  await workspace.refreshTerminal()
  assert.match(workspace.activeRefreshError.value, /终端已从.*移除/)
  await workspace.checkTerminalStatus()
  assert.equal(workspace.activeRefreshError.value, '')
  assert.equal(binding(), undefined)
  sources = [a, b]
  await workspace.checkTerminalStatus()

  snapshotFailure = 'disconnected'
  await workspace.refreshTerminal()
  assert.match(workspace.activeRefreshError.value, /交易服务器断开/)
  await workspace.checkTerminalStatus()
  assert.equal(workspace.activeRefreshError.value, '')

  snapshotFailure = 'history_unavailable'
  await workspace.refreshTerminal()
  await workspace.checkTerminalStatus()
  assert.match(workspace.activeRefreshError.value, /未能完整返回历史/)
  assert.equal(workspace.activeBridgeSource.value?.captured, 240)
  assert.equal(workspace.report.value?.balance, 100)
})

test('远程未绑定终端和已绑定账户的异常同时保留，状态检查不读取交易历史', async (t) => {
  const scope = effectScope()
  t.after(() => scope.stop())
  const blocked = { id: 'pending', label: 'MT5 Pending', platform: 'mt5', status: 'mt5_ipc_unavailable', checkedAt: 30 }
  let sources: typeof a[] = []
  let pending = [blocked]
  const paths: string[] = []
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const path = new URL(String(input)).pathname
    paths.push(path)
    if (path === '/v1/sources') {
      return Response.json({ bridgeId, protocol: 'metatrader-analyzer-bridge', version: 1, sources, pending })
    }
    if (path === '/v1/accounts') {
      return Response.json({
        bridgeId, protocol: 'metatrader-analyzer-bridge', version: 1,
        accounts: [{ id: a.id, platform: a.platform, status: 'ready', captured: 240, account: liveAccount(a, 100) }],
      })
    }
    if (path === '/v1/sources/a/account') {
      return Response.json({ bridgeId, sourceId: a.id, platform: a.platform, captured: 240, account: liveAccount(a, 100) })
    }
    assert.equal(path, '/v1/sources/a/snapshot')
    return Response.json({ bridgeId, sourceId: a.id, platform: a.platform, captured: 240, snapshot: snapshot(a, 100) })
  })

  const workspace = scope.run(() => createTradeWorkspace({ storage: browserStorage() }))!
  workspace.terminalOpen.value = true
  const connection = { ...remoteConnection, pairingCode: 'a'.repeat(43) }
  assert.equal(await workspace.loadBridgeAccounts(connection), false)
  assert.equal(workspace.terminalOpen.value, true)
  const [profile] = workspace.bridgeConnections.profiles.value
  const { label: _folder, ...pendingStatus } = blocked
  assert.deepEqual(workspace.bridgeConnections.terminalIssues(profile), [{ ...pendingStatus, accountLabel: 'MT5' }])
  assert.deepEqual(workspace.accountOptions.value, [])
  assert.deepEqual(paths, ['/v1/sources'])

  pending = [{ ...blocked, status: 'ready' }]
  assert.equal(await workspace.loadBridgeAccounts(connection), false)
  assert.match(workspace.terminalError.value, /正在检查部分终端/)
  assert.deepEqual(workspace.bridgeConnections.terminalIssues(profile), [])

  sources = [a, { ...b, status: 'disconnected' }]
  pending = [blocked]
  assert.equal(await workspace.loadBridgeAccounts(connection), true)
  assert.equal(workspace.terminalOpen.value, false)
  await workspace.switchAccount(terminalAccountId(a))
  await workspace.refreshTerminal()
  const checkFrom = paths.length
  sources = [{ ...a, status: 'account_mismatch' }, { ...b, status: 'disconnected' }]
  await workspace.checkTerminalStatus()
  assert.match(workspace.activeBridgeWarning.value, /账户已变化/)
  assert.deepEqual(workspace.bridgeConnections.terminalIssues(profile).map(({ status }) => status), [
    'account_mismatch', 'disconnected', 'mt5_ipc_unavailable',
  ])

  sources = [a, { ...b, status: 'checking' }]
  pending = []
  await workspace.checkTerminalStatus()
  assert.equal(workspace.activeBridgeWarning.value, '')
  assert.deepEqual(workspace.bridgeConnections.terminalIssues(profile).map(({ id, status }) => [id, status]), [[b.id, 'disconnected']])
  sources = [a, b]
  await workspace.checkTerminalStatus()
  assert.deepEqual(workspace.bridgeConnections.terminalIssues(profile), [])
  assert.equal(workspace.report.value?.balance, 100)
  assert.deepEqual(paths.slice(checkFrom), Array(3).fill('/v1/sources'))
})

test('重新获取终端账户不复用更改勾选前发出的状态轮询', async (t) => {
  const scope = effectScope()
  const fetchBefore = globalThis.fetch
  t.after(() => { scope.stop(); globalThis.fetch = fetchBefore })
  let finishPoll!: () => void
  const poll = new Promise<void>((resolve) => { finishPoll = resolve })
  let requests = 0
  globalThis.fetch = async () => {
    const request = ++requests
    if (request === 2) await poll
    return Response.json({
      bridgeId, protocol: 'metatrader-analyzer-bridge', version: 1,
      sources: request <= 2 ? [a, b] : [b],
    })
  }
  const w = scope.run(() => createTradeWorkspace({ storage: browserStorage() }))!
  await w.loadBridgeAccounts({ ...remoteConnection, pairingCode: 'a'.repeat(43) })
  const checking = w.checkTerminalStatus()
  const reconnect = w.loadBridgeAccounts({ ...remoteConnection, pairingCode: '' })
  finishPoll()
  await checking
  assert.ok(await reconnect)
  assert.equal(requests, 3)
  assert.deepEqual(w.savedGroups.value[0].accountIds, [terminalAccountId(b)])
  assert.match(w.notice.value, /移出 1 个/)
})

test('合并并发终端状态请求，忽略已切走账户的迟到响应', async (t) => {
  const scope = effectScope()
  const fetchBefore = globalThis.fetch
  t.after(() => { scope.stop(); globalThis.fetch = fetchBefore })
  let deferRoster = false
  let failSnapshot = false
  let resume: (() => void) | undefined
  let polls = 0
  const roster = (sources: unknown[]) => Response.json({ bridgeId, protocol: 'metatrader-analyzer-bridge', version: 1, sources })
  globalThis.fetch = async (input) => {
    const path = new URL(String(input)).pathname
    if (path === '/v1/sources') {
      if (!deferRoster) return roster([a, b])
      polls++
      await new Promise<void>((resolve) => { resume = resolve })
      return roster([{ ...a, status: 'disconnected' }, b])
    }
    if (path === '/v1/accounts') {
      return Response.json({
        bridgeId, protocol: 'metatrader-analyzer-bridge', version: 1,
        accounts: [
          { id: a.id, platform: a.platform, status: 'ready', captured: 240, account: liveAccount(a, 100) },
          { id: b.id, platform: b.platform, status: 'ready', captured: 240, account: liveAccount(b, 200) },
        ],
      })
    }
    if (path.endsWith('/account')) {
      const terminal = path.includes('/a/') ? a : b
      return Response.json({
        bridgeId, sourceId: terminal.id, platform: terminal.platform, captured: 240,
        account: liveAccount(terminal, terminal.id === a.id ? 100 : 200),
      })
    }
    const terminal = path === '/v1/sources/a/snapshot' ? a : b
    if (failSnapshot) return Response.json({ code: 'disconnected' }, { status: 409 })
    return Response.json({ bridgeId, sourceId: terminal.id, platform: terminal.platform, captured: 240,
      snapshot: snapshot(terminal, terminal.id === a.id ? 100 : 200) })
  }
  const workspace = scope.run(() => createTradeWorkspace({ storage: browserStorage() }))!
  await workspace.loadBridgeAccounts({ ...remoteConnection, pairingCode: 'f'.repeat(43) })
  await workspace.switchAccount(terminalAccountId(b))
  await workspace.refreshTerminal()
  await workspace.switchAccount(terminalAccountId(a))
  deferRoster = true
  const checkA = workspace.checkTerminalStatus()
  await workspace.switchAccount(terminalAccountId(b))
  const checkB = workspace.checkTerminalStatus()
  assert.equal(polls, 1)
  assert.ok(resume)
  resume()
  await Promise.all([checkA, checkB])
  assert.equal(workspace.activeBridgeWarning.value, '')
  assert.equal(workspace.report.value?.balance, 200)

  const earlierCheck = workspace.checkTerminalStatus()
  failSnapshot = true
  await workspace.refreshTerminal()
  const repeatedCheck = workspace.checkTerminalStatus()
  resume()
  await Promise.all([earlierCheck, repeatedCheck])
  assert.match(workspace.activeRefreshError.value, /交易服务器断开/)
  deferRoster = false
  await workspace.checkTerminalStatus()
  assert.equal(workspace.activeRefreshError.value, '')
})

test('同一个账户的报告与桥接历史独立保存，只有桥接历史保留连接和刷新', async () => {
  const scope = effectScope()
  const items = new Map<string, string>()
  const fetchBefore = globalThis.fetch
  globalThis.fetch = async (input) => {
    const path = new URL(String(input)).pathname
    if (path === '/v1/sources') return Response.json({ bridgeId, protocol: 'metatrader-analyzer-bridge', version: 1, sources: [a] })
    if (path === '/v1/sources/a/account') return Response.json({ bridgeId, sourceId: a.id, captured: 200, platform: a.platform, account: liveAccount(a, 100) })
    return Response.json({ bridgeId, sourceId: a.id, captured: 200, platform: a.platform, snapshot: snapshot(a, 100) })
  }
  const reportRows = [
    ['Trade History Report'],
    ['Account:', `${a.login} (USD, ${a.server}, real, Hedge)`],
    ['Positions'],
    ['Time', 'Position', 'Symbol', 'Type', 'Volume', 'Price', 'S / L', 'T / P', 'Time', 'Price', 'Commission', 'Swap', 'Profit'],
    ['2026.12.01 09:00:00', '321', 'EURUSD', 'buy', '0.10', '1.02', '', '', '2026.12.02 09:00:00', '1.03', '-1', '0', '10'],
  ]
  const html = `<html><body><table>${reportRows.map((row) =>
    '<tr>' + row.map((cell) => `<td>${cell}</td>`).join('') + '</tr>').join('')}</table></body></html>`
  try {
    const workspace = scope.run(() => createTradeWorkspace({ storage: browserStorage(items) }))!
    await workspace.loadBridgeAccounts({ ...remoteConnection, pairingCode: 'a'.repeat(43) })
    await workspace.loadFile(new File([html], 'history.html', { type: 'text/html' }))
    assert.equal(workspace.activeAccountId.value, reportAccountId(a))
    assert.equal(workspace.trades.value.length, 1)
    assert.equal(workspace.trades.value[0]?.net, 9)
    const activeBinding = () => workspace.activeBridgeSource.value
    assert.equal(activeBinding(), undefined)
    assert.equal(workspace.canRefreshTerminal.value, false)
    assert.match(workspace.accountOptions.value.find((item) => item.id === reportAccountId(a))?.detail ?? '', /导入的报告/)

    await workspace.switchAccount(terminalAccountId(a))
    assert.equal(activeBinding()?.sourceId, a.id)
    assert.equal(workspace.trades.value.length, 0)
    await workspace.refreshTerminal()
    assert.equal(workspace.report.value?.balance, 100)
    await workspace.switchAccount(reportAccountId(a))
    assert.equal(workspace.trades.value[0]?.net, 9)

    workspace.ruleName.value = 'Report strategy'
    workspace.rulePrefixes.value = ['Example']
    await workspace.addRule([workspace.activeAccountId.value])
    const key = 'metatrader-analyzer-accounts'
    const previous = JSON.parse(items.get(key)!).accounts.find((item: { id: string }) => item.id === reportAccountId(a))
    assert.ok(previous)
    const legacyId = terminalAccountId(a)
    const legacy = new Map(items)
    legacy.set(key, JSON.stringify({ accounts: [{ ...previous, id: legacyId }], activeId: legacyId }))
    const restored = scope.run(() => createTradeWorkspace({ storage: browserStorage(legacy) }))!
    assert.equal(restored.activeAccountId.value, legacyId)
    assert.equal(restored.trades.value[0]?.net, 9)
    await restored.loadBridgeAccounts({ ...remoteConnection, pairingCode: '' })
    assert.equal(restored.activeAccountId.value, legacyId)
    assert.equal(restored.activeBridgeSource.value?.sourceId, a.id)
    assert.equal(restored.trades.value.length, 0)
    await restored.switchAccount(reportAccountId(a))
    assert.equal(restored.trades.value[0]?.net, 9)
    assert.deepEqual(restored.rules.value, [{ name: 'Report strategy', prefixes: ['Example'] }])
  } finally {
    globalThis.fetch = fetchBefore
    scope.stop()
  }
})

test('单独或批量清除交易数据，保留已连接账户并删除仅导入的账户', async (t) => {
  const scope = effectScope()
  const fetchBefore = globalThis.fetch
  t.after(() => { scope.stop(); globalThis.fetch = fetchBefore })
  const items = new Map<string, string>()
  const baseStorage = browserStorage(items)
  let accountWrites = 0
  const storage = {
    ...baseStorage,
    setItem(key: string, value: string) {
      if (key === 'metatrader-analyzer-accounts') accountWrites++
      baseStorage.setItem(key, value)
    },
  }
  const openWorkspace = () => scope.run(() => createTradeWorkspace({ storage, confirm: () => true }))!
  const token = 'g'.repeat(43)
  let profit = 10
  let captured = 240
  const paths: string[] = []
  globalThis.fetch = async (input, options) => {
    const url = new URL(String(input))
    assert.equal(url.origin, address)
    assert.equal(new Headers(options?.headers).get('Authorization'), 'Bearer ' + token)
    paths.push(url.pathname)
    if (url.pathname === '/v1/sources') {
      return Response.json({ bridgeId, protocol: 'metatrader-analyzer-bridge', version: 1, sources: [a, b] })
    }
    if (url.pathname === '/v1/accounts') {
      return Response.json({
        bridgeId, protocol: 'metatrader-analyzer-bridge', version: 1,
        accounts: [{ id: a.id, platform: a.platform, status: 'ready', captured, account: liveAccount(a, 100 + profit) }],
      })
    }
    if (url.pathname === '/v1/sources/a/account') {
      return Response.json({ bridgeId, sourceId: a.id, platform: a.platform, captured, account: liveAccount(a, 100 + profit) })
    }
    assert.equal(url.pathname, '/v1/sources/a/snapshot')
    const value = snapshot(a, 100 + profit)
    return Response.json({
      bridgeId, sourceId: a.id, platform: a.platform, captured,
      snapshot: {
        ...value, dealsTotal: 2,
        tables: {
          ...value.tables,
          deals: {
            ...value.tables.deals,
            rows: [
              ['1', '31', '21', '2026.12.01 09:00:00', 0, 'EURUSD', 'buy', 'in', 0.1, 1.02, 0, 0, 0, 0, '', 'EA_Example'],
              ['2', '31', '22', '2026.12.02 09:00:00', 0, 'EURUSD', 'sell', 'out', 0.1, 1.03, profit, 0, 0, 0, '', ''],
            ],
          },
        },
      },
    })
  }
  const workspace = openWorkspace()
  await workspace.loadBridgeAccounts({ ...remoteConnection, pairingCode: token })
  const linkedId = terminalAccountId(a)
  await workspace.switchAccount(linkedId)
  await workspace.refreshTerminal()
  assert.equal(workspace.activeAccountId.value, linkedId, workspace.terminalError.value)
  assert.equal(workspace.trades.value[0]?.net, 10)
  workspace.account.value = 'My connected account'
  workspace.currency.value = 'EUR'
  workspace.initial.value = 2000
  workspace.ruleName.value = 'Example rule'
  workspace.rulePrefixes.value = ['EA_']
  await workspace.addRule([workspace.activeAccountId.value])
  await nextTick()

  const html = `
    <html><body><table>
      <tr><td>Trade History Report</td></tr>
      <tr><td>Account:</td><td>${b.login} (USD, ${b.server})</td></tr>
      <tr><th>Open Time</th><th>Close Time</th><th>Order</th><th>Symbol</th><th>Type</th><th>Volume</th><th>Profit</th></tr>
      <tr><td>2026.12.01 09:00:00</td><td>2026.12.02 09:00:00</td><td>42</td><td>EURUSD</td><td>buy</td><td>0.1</td><td>25</td></tr>
    </table></body></html>`
  await workspace.loadFile(new File([html.trim()], 'account-statement.html'))
  const fileId = reportAccountId(b)
  assert.equal(workspace.activeAccountId.value, fileId, workspace.error.value)
  const activeBinding = () => workspace.activeBridgeSource.value
  assert.equal(activeBinding(), undefined)
  assert.equal(workspace.canRefreshTerminal.value, false)
  assert.match(workspace.accountOptions.value.find((item) => item.id === fileId)?.detail ?? '', /导入的报告/)
  // 导入的报告永远排在已连接账户下面。
  const nonGroups = workspace.accountOptions.value.filter((item) => !item.isGroup).map((item) => item.id)
  assert.equal(nonGroups.at(-1), fileId)

  await workspace.switchAccount(linkedId)
  const { captured: _captured, snapshotEtag: _etag, snapshotSince: _since, historyCount: _count,
    lastFullSync: _full, ...binding } = activeBinding()!
  const assertClearedLinked = (w: ReturnType<typeof openWorkspace>, initial?: number) => {
    assert.equal(w.activeAccountId.value, linkedId)
    assert.deepEqual(w.activeBridgeSource.value, binding)
    assert.equal(w.connectedInTab.value, true)
    assert.equal(w.canRefreshTerminal.value, true)
    assert.equal(w.report.value, null)
    assert.deepEqual(w.trades.value, [])
    assert.equal(w.account.value, 'My connected account')
    assert.equal(w.currency.value, 'EUR')
    if (initial !== undefined) assert.equal(w.initial.value, initial)
    assert.deepEqual(w.rules.value, [{ name: 'Example rule', prefixes: ['EA_'] }])
    const linkedOption = w.accountOptions.value.find((item) => item.id === linkedId)
    assert.match(linkedOption?.detail ?? '', /Broker-A/)
    assert.doesNotMatch(linkedOption?.detail ?? '', /终端账户|导入的报告|Terminal A|vps\.example/)
  }
  const requestsBeforeClear = paths.length
  await workspace.removeAccount(linkedId)
  assertClearedLinked(workspace, 2000)
  assert.equal(paths.length, requestsBeforeClear)
  assert.ok(workspace.accountOptions.value.some((item) => item.id === fileId))

  const reopened = openWorkspace()
  assertClearedLinked(reopened, 2000)
  profit = 30
  captured = 250
  await reopened.refreshTerminal()
  assert.equal(reopened.trades.value[0]?.net, 30)
  assert.equal(reopened.rules.value[0]?.name, 'Example rule')
  assert.equal(reopened.currency.value, 'EUR')
  assert.equal(reopened.account.value, 'My connected account')
  assert.deepEqual(paths.slice(requestsBeforeClear), ['/v1/sources/a/snapshot'])

  await reopened.switchAccount(fileId)
  const beforeBulk = accountWrites
  await reopened.removeAllAccounts()
  assert.equal(accountWrites, beforeBulk + 1)
  assertClearedLinked(reopened)
  assert.deepEqual(reopened.savedAccounts.value.map((item) => item.id), [linkedId, terminalAccountId(b)])
  const restored = openWorkspace()
  assertClearedLinked(restored)
  assert.deepEqual(restored.accountOptions.value.filter((item) => !item.isGroup).map((item) => item.id), [linkedId, terminalAccountId(b)])
})

test('同交易账号和券商的 MT4 与 MT5 独立保存，并按 MT4 订单读取净额和现金流', async () => {
  const mt4 = { ...a, id: 'mt4', label: 'MetaTrader 4', platform: 'mt4' as const }
  const code = 'd'.repeat(43)
  const scope = effectScope()
  const fetchBefore = globalThis.fetch
  const order = {
    ticket: '2', type: 0, openTime: '2026.12.01 09:00:00', closeTime: '2026.12.02 09:00:00',
    symbol: 'EURUSD', volume: 0.1, openPrice: 1.02, closePrice: 1.03,
    profit: 10, commission: -1, swap: -1, magic: '101', comment: 'Strategy 101',
  }
  const mt4Snapshot = {
    format: 'metatrader-analyzer-snapshot', version: 2, platform: 'mt4', mode: 'full', historyTotal: 3, closedTotal: 2, capturedAt: '2026.12.04 09:00:00',
    account: { login: mt4.login, server: mt4.server, company: 'Broker', currency: 'USD', balance: 108, equity: 106, profit: -2 },
    orders: [
      { ...order, ticket: '1', type: 6, closeTime: '', symbol: '', volume: 0, openPrice: 0, closePrice: 0,
        profit: 100, commission: 0, swap: 0, magic: '', comment: 'Deposit' },
      order,
      { ...order, ticket: '3', type: 1, closeTime: '', profit: 0, commission: -1, swap: -1 },
    ],
  }
  globalThis.fetch = async (input) => {
    const path = new URL(String(input)).pathname
    if (path === '/v1/sources') {
      return Response.json({ bridgeId, protocol: 'metatrader-analyzer-bridge', version: 1, sources: [mt4, a] })
    }
    if (path === '/v1/accounts') {
      return Response.json({
        bridgeId, protocol: 'metatrader-analyzer-bridge', version: 1,
        accounts: [
          { id: mt4.id, platform: 'mt4', status: 'ready', captured: 240, account: mt4Snapshot.account },
          { id: a.id, platform: 'mt5', status: 'ready', captured: 240, account: liveAccount(a, 200) },
        ],
      })
    }
    if (path.endsWith('/account')) {
      const source = path.includes('/mt4/') ? mt4 : a
      return Response.json({
        bridgeId, sourceId: source.id, platform: source.platform, captured: 240,
        account: source.platform === 'mt4' ? mt4Snapshot.account : liveAccount(a, 200),
      })
    }
    const source = path === '/v1/sources/mt4/snapshot' ? mt4 : a
    return Response.json({ bridgeId, sourceId: source.id, platform: source.platform, captured: 240,
      snapshot: source.platform === 'mt4' ? mt4Snapshot : snapshot(a, 200) })
  }
  try {
    const workspace = scope.run(() => createTradeWorkspace({ storage: browserStorage() }))!
    await workspace.loadBridgeAccounts({ ...remoteConnection, pairingCode: code })
    assert.deepEqual(
      workspace.accountOptions.value.filter((item) => !item.isGroup).map(({ id }) => id),
      [terminalAccountId(mt4), terminalAccountId(a)],
    )
    assert.equal(workspace.terminalError.value, '')
    await workspace.switchAccount(terminalAccountId(mt4))
    await workspace.refreshTerminal()
    assert.equal(workspace.activeIdentity.value?.platform, 'mt4')
    assert.equal(workspace.report.value?.balance, 108)
    assert.equal(workspace.report.value?.cashflowNet, 100)
    assert.equal(workspace.report.value?.openPositions[0]?.net, -2)
    assert.equal(workspace.trades.value[0]?.net, 8)
    assert.equal(workspace.trades.value[0]?.comment, 'Strategy 101')
    assert.equal(workspace.trades.value[0]?.magic, '101')
    await workspace.switchAccount(terminalAccountId(a))
    await workspace.refreshTerminal()
    assert.equal(workspace.activeIdentity.value?.platform, 'mt5')
    assert.equal(workspace.report.value?.balance, 200)
  } finally {
    scope.stop()
    globalThis.fetch = fetchBefore
  }
})
