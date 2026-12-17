import { language, translate } from '../../i18n.ts'
import { prepareSync, type SyncInput } from './prepareSync.ts'

export function processSync(input: SyncInput, signal?: AbortSignal) {
  signal?.throwIfAborted()
  if (typeof Worker === 'undefined') return prepareSync(input)
  const worker = new Worker(new URL('./sync.worker.ts', import.meta.url), { type: 'module' })
  return new Promise<Awaited<ReturnType<typeof prepareSync>>>((resolve, reject) => {
    const cancel = () => reject(signal?.reason)
    signal?.addEventListener('abort', cancel, { once: true })
    const finish = () => {
      signal?.removeEventListener('abort', cancel)
      signal?.removeEventListener('abort', finish)
      worker.terminate()
    }
    worker.onmessage = ({ data }) => {
      finish()
      if (data.error) reject(new Error(data.error))
      else resolve(data.value)
    }
    worker.onerror = worker.onmessageerror = () => { finish(); reject(new Error(translate('MetaTrader Analyzer Bridge 返回的交易数据不完整，请重新读取。'))) }
    signal?.addEventListener('abort', finish, { once: true })
    try { worker.postMessage({ ...input, language: language.value }) } catch (err) { finish(); reject(err) }
  })
}
