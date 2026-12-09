import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createServer as createViteServer, resolveConfig } from 'vite'
import { version } from '../../package.json'
import { bridgePackageNames } from '../../src/lib/metatrader/bridgeDownloads.ts'

test('production website needs all four production downloads and a matching Windows checksum', async (t) => {
  const publicDir = await mkdtemp(join(tmpdir(), 'metatrader-analyzer-downloads-'))
  t.after(() => rm(publicDir, { recursive: true, force: true }))
  const downloads = join(publicDir, 'bridge-downloads')
  await mkdir(downloads)
  const packages = bridgePackageNames()
  const windowsSha256 = createHash('sha256').update('fixture').digest('hex')
  const manifestPath = join(downloads, 'manifest.json')
  const build = () => resolveConfig({ publicDir, logLevel: 'silent' }, 'build', 'production')

  await writeFile(manifestPath, JSON.stringify({ version, profile: 'development', ...packages, windowsSha256 }))
  await assert.rejects(build, /must match production release/)

  await writeFile(manifestPath, JSON.stringify({ version, profile: 'production', ...packages, windowsSha256 }))
  await assert.rejects(build, /Missing bridge package/)
  await Promise.all(Object.values(packages).map((name) => writeFile(join(downloads, name), 'fixture')))

  assert.equal((await build()).base, '/metatrader-analyzer/')

  await writeFile(join(downloads, packages.windows), 'changed fixture')
  await assert.rejects(build, /does not match the SHA-256/)
})

test('development Python download includes the exact compiled MT4 reader', async () => {
  const publicDir = await mkdtemp(join(tmpdir(), 'metatrader-analyzer-fallback-'))
  try {
    const vite = await createViteServer({
      publicDir,
      server: { middlewareMode: true, watch: null, ws: false },
      optimizeDeps: { noDiscovery: true, include: [] },
      logLevel: 'silent',
    })
    const server = createServer(vite.middlewares)
    try {
      await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
      const address = server.address()
      assert(address && typeof address === 'object')
      const response = await fetch(`http://127.0.0.1:${address.port}/bridge-downloads/${bridgePackageNames().python}`)
      assert.equal(response.status, 200)
      const script = await response.text()
      assert.match(script, /^DEFAULT_PAGE = DEVELOPMENT_PAGE$/m)
      const encoded = /^MT4_READER_BASE64 = "([A-Za-z0-9+/=]+)"$/m.exec(script)?.[1]
      assert(encoded)
      const reader = await readFile(new URL('../../bridge/mt4/MetaTraderAnalyzerReader.ex4', import.meta.url))
      assert.deepEqual(Buffer.from(encoded, 'base64'), reader)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await vite.close()
    }
  } finally {
    await rm(publicDir, { recursive: true, force: true })
  }
})
