import test from 'node:test'
import assert from 'node:assert/strict'
import {
  listBridgeTerminals,
  rosterTotalBudgetMs,
  snapshotTotalBudgetMs,
} from '../../src/lib/metatrader/bridgeClient.ts'
import {
  minAccountRefreshSeconds,
  minHistoryRefreshMinutes,
} from '../../src/composables/useTradeWorkspace.ts'

test('网页沿用桥接返回的账户顺序，忽略终端目录名且无需提供目录名', async (t) => {
  const sources = [
    { id: 'mt5-10', label: 'MetaTrader 5-10', platform: 'mt5' },
    { id: 'mt5-2-a', label: 'MetaTrader 5-2', platform: 'mt5' },
    { id: 'mt4-10', label: 'MetaTrader 4-10', platform: 'mt4' },
    { id: 'mt5-2-b', label: 'METATRADER 5-2', platform: 'mt5' },
    { id: 'mt5-1', label: 'MetaTrader 5-1', platform: 'mt5' },
    { id: 'mt4-1', label: 'MetaTrader 4-1', platform: 'mt4' },
    { id: 'mt5', platform: 'mt5' },
  ].map((source, i) => ({ ...source, login: String(123 + i), server: 'Broker', status: 'ready', checkedAt: null }))
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    bridgeId: '03fd3881-7622-4f84-878c-6a5ebfad3510',
    protocol: 'metatrader-analyzer-bridge',
    version: 1,
    sources,
  }))

  const result = await listBridgeTerminals('https://bridge.example:8765', 'a'.repeat(43))
  assert.deepEqual(result.sources.map(({ id }) => id), sources.map(({ id }) => id))
  assert.ok(result.sources.every((source) => !('label' in source)))
  assert.deepEqual(result.pending, [])
})

test('桥接账户名册拒绝重复身份和不属于该账户的实时数据', async (t) => {
  const first = { id: 'a', label: 'MT5-1', platform: 'mt5', status: 'ready', checkedAt: 1, login: '123', server: 'Broker' }
  const sources: unknown[] = [first, { ...first, id: 'b', server: ' broker ' }]
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    bridgeId: '03fd3881-7622-4f84-878c-6a5ebfad3510', protocol: 'metatrader-analyzer-bridge', version: 1, sources,
  }))
  const read = () => listBridgeTerminals('https://bridge.example:8765', 'a'.repeat(43))
  await assert.rejects(read(), /终端列表格式不正确/)
  const account = { login: '456', server: first.server, company: '', currency: 'USD', balance: 1, equity: 1, profit: 0 }
  sources.splice(0, 2, { ...first, account })
  await assert.rejects(read(), /终端列表格式不正确/)
})

test('未绑定终端可以独立报告异常，并且与已绑定终端的标识不重复', async (t) => {
  const pending = { id: 'mt5-1', label: 'MT5-1', platform: 'mt5', status: 'mt5_ipc_unavailable', checkedAt: 10 }
  const sources: Array<typeof pending & { login: string; server: string }> = []
  const response = { bridgeId: '03fd3881-7622-4f84-878c-6a5ebfad3510', protocol: 'metatrader-analyzer-bridge', version: 1,
    sources, pending: [pending] }
  t.mock.method(globalThis, 'fetch', async () => Response.json(response))
  const address = 'https://bridge.example:8765'
  const code = 'a'.repeat(43)
  const { label: _folder, ...health } = pending
  assert.deepEqual((await listBridgeTerminals(address, code)).pending, [health])
  sources.push({ ...pending, status: 'ready', login: '123', server: 'Broker' })
  await assert.rejects(listBridgeTerminals(address, code), /终端列表格式不正确/)
})

test('桥接请求超时预算严格低于最小更新间隔，且远端瞬时 TLS/网络抖动自动重试恢复', async (t) => {
  assert.ok(rosterTotalBudgetMs < minAccountRefreshSeconds * 1000)
  assert.ok(snapshotTotalBudgetMs < minHistoryRefreshMinutes * 60_000)

  let attempts = 0
  t.mock.method(globalThis, 'fetch', async () => {
    attempts++
    if (attempts === 1) {
      await new Promise((resolve) => setTimeout(resolve, 230))
      throw new TypeError('Failed to fetch')
    }
    return Response.json({
      bridgeId: '03fd3881-7622-4f84-878c-6a5ebfad3510',
      bridgeVersion: '1.5.1',
      protocol: 'metatrader-analyzer-bridge',
      version: 1,
      sources: [],
    })
  })

  const result = await listBridgeTerminals('https://bridge.example:8765', 'a'.repeat(43))
  assert.equal(attempts, 2)
  assert.equal(result.bridgeVersion, '1.5.1')
})
