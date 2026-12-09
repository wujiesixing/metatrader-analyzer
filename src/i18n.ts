import { ref, watch } from 'vue'
import { english } from './messages.en.ts'

export type Language = 'zh' | 'en'
const languageKey = 'metatrader-analyzer-language'

function initialLanguage(): Language {
  if (typeof window === 'undefined') return 'zh'
  try {
    const saved = window.localStorage.getItem(languageKey)
    if (saved === 'zh' || saved === 'en') return saved
  } catch {}
  return window.navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en'
}

export const language = ref<Language>(initialLanguage())

export function translate(message: string, values: Record<string, string | number> = {}) {
  const text = language.value === 'en' && Object.hasOwn(english, message) ? english[message] : message
  return text.replace(/\{(\w+)\}/g, (placeholder, key: string) => String(values[key] ?? placeholder))
}

export function setLanguage(value: Language) {
  language.value = value
  try { window.localStorage.setItem(languageKey, value) } catch {}
}

if (typeof document !== 'undefined') {
  watch(language, (value) => {
    document.documentElement.lang = value === 'zh' ? 'zh-CN' : 'en'
  }, { immediate: true })
}
