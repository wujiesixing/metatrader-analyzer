import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { version } from './package.json'
import { bridgePackageNames } from './src/lib/metatrader/bridgeDownloads.ts'

const packages = bridgePackageNames()
const pythonDownload = `bridge-downloads/${packages.python}`
const packageCommand = 'Build the production downloads with `python scripts/package_bridge.py` before building the website.'

function validateReleaseDownloads(publicDir: string) {
  if (!publicDir) throw new Error(packageCommand)
  const downloads = resolve(publicDir, 'bridge-downloads')
  const expected = { version, profile: 'production', ...packages }
  let manifest: unknown
  try {
    manifest = JSON.parse(readFileSync(resolve(downloads, 'manifest.json'), 'utf8'))
  } catch (error) {
    throw new Error(packageCommand, { cause: error })
  }
  if (!manifest || typeof manifest !== 'object' || Object.keys(manifest).length !== Object.keys(expected).length + 1 ||
      Object.entries(expected).some(([key, value]) => (manifest as Record<string, unknown>)[key] !== value)) {
    throw new Error(`The bridge manifest must match production release ${version}. ${packageCommand}`)
  }
  for (const name of Object.values(packages)) {
    const file = statSync(resolve(downloads, name), { throwIfNoEntry: false })
    if (!file?.isFile() || !file.size) throw new Error(`Missing bridge package ${name}. ${packageCommand}`)
  }
  const windowsSha256 = createHash('sha256').update(readFileSync(resolve(downloads, packages.windows))).digest('hex')
  if ((manifest as Record<string, unknown>).windowsSha256 !== windowsSha256) {
    throw new Error(`The Windows bridge package does not match the SHA-256 in the manifest. ${packageCommand}`)
  }
}

function standaloneBridge() {
  const source = readFileSync(new URL('./bridge/local/standalone.py', import.meta.url), 'utf8')
  const modules: string[] = JSON.parse(readFileSync(new URL('./bridge/local/standalone_modules.json', import.meta.url), 'utf8'))
  const shared = modules.map((module) => readFileSync(new URL('./bridge/' + module, import.meta.url), 'utf8')
    .replace(/^from bridge\.[\w.]+ import (?:\([^)]*\))?[^\r\n]*\r?\n/gm, '')).join('\n\n')
  const imports = /^# Shared bridge imports for the source checkout\.\r?\n[\s\S]*?^# End shared bridge imports\.\r?\n/m
  if (!imports.test(source)) throw new Error('Missing shared bridge import block in the standalone bridge.')
  const readerMarker = 'MT4_READER_BASE64 = ""'
  if (!source.includes(readerMarker)) throw new Error('Missing MT4 reader payload marker in the standalone bridge.')
  const reader = readFileSync(new URL('./bridge/mt4/MetaTraderAnalyzerReader.ex4', import.meta.url)).toString('base64')
  const script = source.replace(imports, () => shared).replace(readerMarker, `MT4_READER_BASE64 = "${reader}"`)
  const license = readFileSync(new URL('./LICENSE', import.meta.url), 'utf8')
    .trimEnd().split(/\r?\n/).map((line) => line ? '# ' + line : '#').join('\n')
  return license + '\n\n' + script
}

export default defineConfig(({ command, isPreview }) => ({
  base: command === 'build' || isPreview ? '/metatrader-analyzer/' : '/',
  worker: { format: 'es' },
  plugins: [vue(), {
    name: 'standalone-bridge-download',
    configResolved(config) {
      if (config.command === 'build') validateReleaseDownloads(config.publicDir)
    },
    configureServer(server) {
      server.middlewares.use(server.config.base + pythonDownload, (_request, response, next) => {
        const publicDir = server.config.publicDir
        if (publicDir && existsSync(resolve(publicDir, pythonDownload))) return next()
        response.setHeader('Content-Type', 'text/x-python; charset=utf-8')
        response.end(standaloneBridge())
      })
    },
  }],
}))
