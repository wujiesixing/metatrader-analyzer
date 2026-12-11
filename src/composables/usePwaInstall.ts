import { computed, ref } from 'vue'

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[]
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>
  prompt(): Promise<void>
}

interface PwaEnv {
  userAgent: string
  maxTouchPoints: number
  standalone?: boolean
  matchMedia?: (query: string) => { matches: boolean; addEventListener?: (type: string, cb: () => void) => void }
}

export function isStandaloneDisplay(env?: PwaEnv): boolean {
  if (env) {
    if (env.standalone === true) return true
    return Boolean(
      env.matchMedia?.('(display-mode: standalone)').matches ||
      env.matchMedia?.('(display-mode: window-controls-overlay)').matches,
    )
  }
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false
  if ((navigator as Navigator & { standalone?: boolean }).standalone === true) return true
  return Boolean(
    window.matchMedia?.('(display-mode: standalone)').matches ||
    window.matchMedia?.('(display-mode: window-controls-overlay)').matches,
  )
}

export function isIosSafariBrowser(env?: PwaEnv): boolean {
  const ua = env?.userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '')
  const touchPoints = env?.maxTouchPoints ?? (typeof navigator !== 'undefined' ? navigator.maxTouchPoints ?? 0 : 0)
  const isIosDevice = /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1)
  if (!isIosDevice) return false
  // 排除 iOS 上非 Safari 壳浏览器（不支持直接通过分享菜单安装 PWA 或行为不同）。
  const isOtherIosBrowser = /CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo|MicroMessenger|QQ\//.test(ua)
  return !isOtherIosBrowser && /Safari/.test(ua)
}

export function createPwaInstallState() {
  const deferredPrompt = ref<BeforeInstallPromptEvent | null>(null)
  const installed = ref(false)
  const iosManual = ref(false)
  const iosGuideOpen = ref(false)
  const prompting = ref(false)

  const canInstall = computed(() =>
    !installed.value && (deferredPrompt.value !== null || iosManual.value),
  )

  function handleBeforeInstallPrompt(event: Event) {
    const promptEvent = event as BeforeInstallPromptEvent
    if (typeof promptEvent.prompt !== 'function') return
    promptEvent.preventDefault()
    deferredPrompt.value = promptEvent
  }

  function handleAppInstalled() {
    installed.value = true
    deferredPrompt.value = null
    iosGuideOpen.value = false
  }

  async function triggerInstall(): Promise<'accepted' | 'dismissed' | 'ios-guide' | 'unavailable'> {
    if (installed.value) return 'unavailable'
    const promptEvent = deferredPrompt.value
    if (promptEvent) {
      prompting.value = true
      try {
        await promptEvent.prompt()
        const choice = await promptEvent.userChoice
        if (choice.outcome === 'accepted') {
          deferredPrompt.value = null
        }
        return choice.outcome
      } catch {
        return 'dismissed'
      } finally {
        prompting.value = false
      }
    }
    if (iosManual.value) {
      iosGuideOpen.value = true
      return 'ios-guide'
    }
    return 'unavailable'
  }

  function closeIosGuide() {
    iosGuideOpen.value = false
  }

  return {
    deferredPrompt,
    installed,
    iosManual,
    iosGuideOpen,
    prompting,
    canInstall,
    handleBeforeInstallPrompt,
    handleAppInstalled,
    triggerInstall,
    closeIosGuide,
  }
}

const sharedPwaState = createPwaInstallState()
let initialized = false

export function initPwa(baseUrl = import.meta.env?.BASE_URL ?? '/') {
  if (initialized || typeof window === 'undefined') return
  initialized = true

  sharedPwaState.installed.value = isStandaloneDisplay()
  sharedPwaState.iosManual.value = !sharedPwaState.installed.value && isIosSafariBrowser()

  window.addEventListener('beforeinstallprompt', sharedPwaState.handleBeforeInstallPrompt)
  window.addEventListener('appinstalled', sharedPwaState.handleAppInstalled)

  const media = window.matchMedia?.('(display-mode: standalone)')
  media?.addEventListener?.('change', () => {
    if (isStandaloneDisplay()) sharedPwaState.handleAppInstalled()
  })

  if ('serviceWorker' in navigator) {
    const swUrl = baseUrl + 'sw.js'
    const register = () => {
      void navigator.serviceWorker.register(swUrl, { scope: baseUrl }).catch(() => {})
    }
    if (document.readyState === 'complete') register()
    else window.addEventListener('load', register, { once: true })
  }
}

export function usePwaInstall() {
  initPwa()
  return sharedPwaState
}
