import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'
import { createSSRApp, effectScope, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createTradeWorkspace } from '../../src/composables/useTradeWorkspace.ts'

const chunkUrl = 'https://wujiesixing.github.io/metatrader-analyzer/assets/importer-previous.js'
const chunkFailure = `Failed to fetch dynamically imported module: ${chunkUrl}`

test('Vite 分块加载错误会提示手动刷新，常规错误保持原样', async (t) => {
  const scope = effectScope()
  const browserWindow = new EventTarget()
  const reload = t.mock.fn()
  const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const locationDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'location')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: browserWindow })
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { reload } })
  t.after(() => {
    scope.stop()
    if (windowDescriptor) Object.defineProperty(globalThis, 'window', windowDescriptor)
    else Reflect.deleteProperty(globalThis, 'window')
    if (locationDescriptor) Object.defineProperty(globalThis, 'location', locationDescriptor)
    else Reflect.deleteProperty(globalThis, 'location')
  })
  const workspace = scope.run(() => createTradeWorkspace({ storage: null }))!
  const announce = (payload: Error) => browserWindow.dispatchEvent(Object.assign(
    new Event('vite:preloadError', { cancelable: true }), { payload },
  ))

  const unrelated = new TypeError('Failed to fetch')
  assert.equal(announce(unrelated), true)
  await assert.rejects(workspace.loadPageModule(() => Promise.reject(unrelated)), (error) => error === unrelated)
  assert.equal(workspace.pageReloadRequired.value, false)

  assert.equal(announce(new TypeError(chunkFailure)), true)
  assert.equal(workspace.pageReloadRequired.value, true)
  assert.equal(reload.mock.callCount(), 0)
  workspace.busy.value = true
  workspace.reloadPage()
  assert.equal(reload.mock.callCount(), 0)
  workspace.busy.value = false
  workspace.reloadPage()
  assert.equal(reload.mock.callCount(), 1)

  workspace.pageReloadRequired.value = false
  scope.stop()
  announce(new Error('Unable to preload CSS for /assets/old.css'))
  assert.equal(workspace.pageReloadRequired.value, false)
})

test('刷新已缓存的桥接账户遇到旧版导入分块时保留数据并显示网页刷新按钮', async (t) => {
  const scope = effectScope()
  const server = await createServer({
    server: { middlewareMode: true, hmr: false, watch: null, ws: false },
    appType: 'custom',
    logLevel: 'silent',
    plugins: [{
      name: 'test-missing-importer-chunk',
      enforce: 'pre',
      load(id) {
        if (id.endsWith('/src/lib/reports/importer.ts')) return `throw new TypeError(${JSON.stringify(chunkFailure)})`
      },
    }],
  })
  t.after(async () => { scope.stop(); await server.close() })
  const { createTradeWorkspace, provideTradeWorkspace } = (await server.ssrLoadModule('/src/composables/useTradeWorkspace.ts')) as
    typeof import('../../src/composables/useTradeWorkspace.ts')
  const { default: StatusToast } = await server.ssrLoadModule('/src/components/layout/StatusToast.vue')
  const { default: ImportDialog } = await server.ssrLoadModule('/src/components/import/ImportDialog.vue')
  const { setLanguage } = await server.ssrLoadModule('/src/i18n.ts')
  const id = 'mt5:["example-live","123"]'
  const account = {
    id,
    identity: { login: '123', server: 'Example-Live', platform: 'mt5' },
    bridgeSource: {
      sourceId: 'a', platform: 'mt5', address: 'http://127.0.0.1:8765',
      bridgeId: '03fd3881-7622-4f84-878c-6a5ebfad3510', captured: 240,
    },
    workspace: { trades: [], report: null, rules: [], account: 'Linked account', currency: 'USD', initial: 5000, sourceMode: 'deals' },
  }
  const original = JSON.stringify({ accounts: [account], activeId: id })
  const storage = new Map([
    ['metatrader-analyzer-accounts', original],
    ['metatrader-analyzer-bridge-connections', JSON.stringify([{
      ...account.bridgeSource, rememberPairingCode: true, pairingCode: 'a'.repeat(43),
    }])],
  ])
  const workspace = scope.run(() => createTradeWorkspace({ storage: {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => { storage.set(key, value) },
  } }))!
  const request = t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('Failed to fetch') })
  await workspace.refreshTerminal()
  assert.equal(request.mock.callCount(), 0)
  assert.equal(workspace.pageReloadRequired.value, true)
  assert.equal(workspace.activeRefreshError.value, '')
  assert.equal(workspace.busy.value, false)
  assert.equal(workspace.activeAccountId.value, id)
  assert.equal(storage.get('metatrader-analyzer-accounts'), original)

  workspace.bridgeConnections.setRememberPairingCode(account.bridgeSource.address, false)
  const render = () => renderToString(createSSRApp({
    setup() {
      provideTradeWorkspace(workspace)
      return () => [h(StatusToast), h(ImportDialog)]
    },
  }))
  const html = await render()
  assert.match(html, /请刷新网页后重试/)
  assert.match(html, /<button[^>]*>\s*刷新网页\s*<\/button>/)
  assert.match(html, /重新输入未记住的配对码/)
  assert.doesNotMatch(html, /importer-previous\.js|Failed to fetch/)

  setLanguage('en')
  workspace.uploadOpen.value = true
  const modal = await render()
  assert.match(modal, /role="dialog".*<button[^>]*>\s*Reload page\s*<\/button>/s)
  assert.ok(!modal.includes('class="page-reload-notice toast"'))
})
