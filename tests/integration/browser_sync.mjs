// Optional offline integration test. Requires Playwright, Edge and the Python test dependencies.
// Run from the repository root with node tests/integration/browser_sync.mjs.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? 'msedge', headless: true })
const server = await createServer({ server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' })
try {
  await server.listen()
  const url = server.resolvedUrls.local[0]
  for (const stream of [false, true]) {
    const sample = JSON.parse(execFileSync('python', ['-B', '-m', 'tests.python.bridge_sync_fixture', ...(stream ? ['--stream'] : [])]))
    const context = await browser.newContext()
    const tab = await context.newPage()
    tab.on('pageerror', error => console.error(error.message))
    await context.route('**/*', route => {
      if (route.request().url() === url) return route.fulfill({ contentType: 'text/html', body: '<html></html>' })
      if (route.request().url().startsWith(url)) return route.continue()
      return route.abort()
    })
    await tab.goto(url)
    const result = await tab.evaluate(async ({ sources, sync }) => {
      const { createTradeWorkspace } = await import('/src/composables/useTradeWorkspace.ts')
      const { createLocalAccountStorage } = await import('/src/lib/metatrader/localAccounts.ts')
      const w = createTradeWorkspace({ confirm: () => true })
      while (!w.accountsReady.value) await new Promise(done => setTimeout(done, 10))
      w.accountAutoRefreshEnabled.value = w.historyAutoRefreshEnabled.value = false
      let requests = 0
      const fetch = window.fetch
      window.fetch = async (input, init) => {
        if (!String(input).startsWith('https://bridge.example:8765/')) return fetch(input, init)
        if (input.endsWith('/v2/sources')) return Response.json(sources)
        requests++
        return typeof sync === 'string'
          ? new Response(sync, { headers: { 'Content-Type': 'application/x-ndjson' } })
          : Response.json(sync)
      }
      const ok = await w.loadBridgeAccounts({ host: 'bridge.example', port: '8765', remember: false, pairingCode: 'a'.repeat(43) })
      if (!ok || requests) throw new Error(w.terminalError.value || 'unexpected history read')
      await w.refreshTerminal()
      if (w.activeRefreshError.value) throw new Error(w.activeRefreshError.value)
      w.navigateTo('quality')
      const quality = w.filtered.value.length
      const store = createLocalAccountStorage()
      const { accounts } = await store.load()
      const meta = accounts.find(item => item.id === w.activeAccountId.value)
      const { account, raw } = await store.loadHistory({ ...meta, summary: meta.deferred })
      // A report with a distinct data-set ID remains unopened during export.
      await store.save([{ id: 'file:second', workspace: account.workspace }])
      const reopened = createTradeWorkspace({ confirm: () => true })
      while (!reopened.accountsReady.value) await new Promise(done => setTimeout(done, 10))
      let archive
      const saveBlob = URL.createObjectURL
      URL.createObjectURL = blob => { archive = blob; return 'blob:preview' }
      HTMLAnchorElement.prototype.click = () => {}
      await reopened.downloadBackup('all')
      URL.createObjectURL = saveBlob
      const content = await archive.text()
      const backup = JSON.parse(content)
      if (/syncCursor|bindingRevision|pairingCode|rawSnapshot/.test(content) ||
          backup.accounts.length !== 2 || backup.accounts.some(row => row.workspace.trades.length !== account.workspace.trades.length)) {
        throw new Error('Backup incomplete or contains transient data')
      }
      await w.removeAccount(meta.id)
      if (w.filtered.value.length) throw new Error('Cleared trades still visible on execution quality page')
      let staleRejected = false
      try { await store.save([account]) } catch { staleRejected = true }
      const next = await createLocalAccountStorage().load()
      const finalWorkspace = createTradeWorkspace({ confirm: () => true })
      while (!finalWorkspace.accountsReady.value) await new Promise(done => setTimeout(done, 10))
      if (!await finalWorkspace.restoreBackup(archive) || finalWorkspace.activeBridgeSource.value?.syncCursor ||
          finalWorkspace.trades.value.length !== account.workspace.trades.length) throw new Error('Restore lost history or accepted a cursor')
      finalWorkspace.navigateTo('quality')
      if (finalWorkspace.filtered.value.length !== quality) throw new Error('Restore lost execution quality data')
      return {
        requests, index: meta.deferred?.count, deferred: !meta.workspace.trades.length,
        count: account.workspace.trades.length, raw: raw?.deals?.length, balance: account.workspace.report?.balance,
        quality, staleRejected, cleared: !next.accounts.find(it => it.id === meta.id)?.deferred,
      }
    }, sample)
    const count = stream ? 1001 : 1
    assert.deepEqual(result, { requests: 1, index: count, deferred: true, count, raw: 1 + 2 * count, balance: 100 + count * 10,
      quality: count, staleRejected: true, cleared: true })
    console.log(stream ? 'NDJSON' : 'JSON', result)
    await context.close()
  }
} finally {
  await browser.close()
  await server.close()
}
