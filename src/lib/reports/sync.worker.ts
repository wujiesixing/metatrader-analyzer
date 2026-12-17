import { language, type Language } from '../../i18n.ts'
import { prepareSync, type SyncInput } from './prepareSync.ts'

self.onmessage = async ({ data }: MessageEvent<SyncInput & { language: Language }>) => {
  language.value = data.language
  try {
    self.postMessage({ value: await prepareSync(data) })
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) })
  }
}
