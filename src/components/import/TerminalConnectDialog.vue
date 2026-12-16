<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { X } from 'lucide-vue-next'
import { translate } from '../../i18n.ts'
import { useTradeWorkspace } from '../../composables/useTradeWorkspace.ts'
import { bridgePackageNames } from '../../lib/metatrader/bridgeDownloads.ts'
import {
  bridgeAddress, bridgeEndpoint, bridgeStatus, defaultBridgeHost, defaultBridgePort,
} from '../../lib/metatrader/bridgeClient.ts'
import { isRecord } from '../../lib/workspaceValidation.ts'
import AppSelect from '../AppSelect.vue'
import PageReloadNotice from '../layout/PageReloadNotice.vue'
import mt4Reader from '../../../bridge/mt4/MetaTraderAnalyzerReader.ex4?url'

const {
  terminalOpen,
  terminalPrefillAddress,
  activeBridgeSource,
  terminalError,
  busy,
  accountsReady,
  bridgeConnections,
  loadBridgeAccounts,
  removeBridgeConnection,
} = useTradeWorkspace()
const downloadBase = import.meta.env.BASE_URL + 'bridge-downloads/'
const downloadOptions = [
  { platform: 'windows', label: 'Windows 64 位' },
  { platform: 'mac', label: 'macOS（Wine 试用）' },
  { platform: 'linux', label: 'Linux（Wine 试用）' },
  { platform: 'python', label: 'Python 脚本' },
] as const
const downloads = ref([{ label: 'Python 脚本', file: bridgePackageNames().python }])
const pageAddress = globalThis.location?.origin && new URL(import.meta.env.BASE_URL, globalThis.location.origin).href

const host = ref(defaultBridgeHost)
const port = ref(defaultBridgePort)
const address = computed(() => {
  try { return bridgeEndpoint(host.value, port.value) } catch { return '' }
})
const saved = computed(() => bridgeConnections.profiles.value.find((item) => item.address === address.value))
const terminalWarnings = computed(() => bridgeConnections.terminalIssues(saved.value))
const pairingCode = ref('')
const rememberCode = ref(true)
const connecting = ref(false)
const profiles = computed(() => [
  { value: '', label: translate('新连接') },
  ...bridgeConnections.profiles.value.map((item) => ({ value: item.address, label: new URL(item.address).host })),
])

watch(address, () => {
  pairingCode.value = ''
  rememberCode.value = saved.value?.rememberPairingCode ?? true
  terminalError.value = ''
})
watch(() => saved.value?.rememberPairingCode, (enabled) => {
  if (enabled !== undefined) rememberCode.value = enabled
})

function setEndpoint(value?: string) {
  const url = value ? new URL(value) : undefined
  host.value = url?.hostname ?? defaultBridgeHost
  port.value = url ? url.port || (url.protocol === 'http:' ? '80' : '443') : defaultBridgePort
}

watch(terminalOpen, async (open) => {
  if (!open) return
  setEndpoint(terminalPrefillAddress.value || activeBridgeSource.value?.address)
  terminalPrefillAddress.value = ''
  rememberCode.value = saved.value?.rememberPairingCode ?? true
  pairingCode.value = ''
  terminalError.value = ''
  try {
    const response = await fetch(downloadBase + 'manifest.json', { cache: 'no-cache' })
    if (!response.ok) return
    const manifest: unknown = await response.json()
    if (!isRecord(manifest)) return
    const { version } = manifest
    if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) return
    const files = bridgePackageNames()
    if (!Object.entries(files).every(([platform, file]) => manifest[platform] === file)) return
    downloads.value = downloadOptions.map(({ platform, label }) => ({ label, file: files[platform] }))
  } catch {}
}, { immediate: true })

function close() {
  if (!busy.value) terminalOpen.value = false
}

function pasteEndpoint(event: ClipboardEvent) {
  const value = event.clipboardData?.getData('text').trim()
  if (!value) return
  const combined = /^(\[[^\]]+\]|[^:\s]+):(\d+)$/.exec(value)
  try {
    const pasted = combined
      ? bridgeEndpoint(combined[1], combined[2])
      : /^https?:\/\//i.test(value) ? bridgeAddress(value) : undefined
    if (!pasted) return
    event.preventDefault()
    setEndpoint(pasted)
  } catch {}
}

function changeRemember(event: Event) {
  if (!(event.target instanceof HTMLInputElement)) return
  rememberCode.value = event.target.checked
  if (saved.value) bridgeConnections.setRememberPairingCode(saved.value.address, rememberCode.value)
}

async function connect() {
  if (busy.value || connecting.value || !accountsReady.value) return
  connecting.value = true
  try {
    const registered = await loadBridgeAccounts({
      host: host.value,
      port: port.value,
      pairingCode: pairingCode.value,
      remember: rememberCode.value,
    })
    if (registered) pairingCode.value = ''
  } finally {
    connecting.value = false
  }
}

async function forget() {
  if (!saved.value || busy.value) return
  if (!await removeBridgeConnection(saved.value)) return
  setEndpoint()
  pairingCode.value = ''
  rememberCode.value = true
  terminalError.value = ''
}
</script>

<template>
  <div v-if="terminalOpen" class="modal-overlay" @keydown.esc.prevent="close">
    <section class="modal terminal-dialog" role="dialog" aria-modal="true" aria-labelledby="terminal-dialog-title" data-select-boundary>
      <button class="modal-close icon-button" :disabled="busy" :aria-label="translate('关闭终端连接')" @click="close">
        <X :size="20" />
      </button>
      <h2 id="terminal-dialog-title">{{ translate('连接 MT4/MT5') }}</h2>
      <p>{{ translate('在终端所在电脑打开 MetaTrader Analyzer Bridge，勾选终端并启动桥接。切换账号后会自动共享新账号。') }}</p>
      <p>{{ translate('桥接会自动安装 MT4 只读读取器。首次连接前，请在一张 MT4 图表上手动挂载读取器。') }}</p>
      <p v-if="pageAddress">{{ translate('桥接允许连接的网页地址填') }} <code>{{ pageAddress }}</code></p>
      <div class="terminal-downloads" :aria-label="translate('下载 MetaTrader Analyzer Bridge')">
        <a v-for="download in downloads" :key="download.file" :href="downloadBase + download.file" :download="download.file">
          {{ translate(download.label) }}
        </a>
        <a :href="mt4Reader" download="MetaTraderAnalyzerReader.ex4">{{ translate('MT4 读取器') }}</a>
      </div>

      <form class="terminal-connection-form" @submit.prevent="connect">
        <AppSelect v-if="bridgeConnections.profiles.value.length" :model-value="saved?.address ?? ''" :options="profiles"
          :disabled="busy" :label="translate('已保存的连接')" @update:model-value="setEndpoint(String($event))" />
        <div class="terminal-endpoint">
          <label>
            {{ translate('域名 / IP') }}
            <input v-model.trim="host" :placeholder="defaultBridgeHost" autocomplete="off" spellcheck="false"
              maxlength="255" :disabled="busy" @paste="pasteEndpoint" />
          </label>
          <label>
            {{ translate('端口') }}
            <input v-model.trim="port" :placeholder="defaultBridgePort" inputmode="numeric" pattern="[0-9]{1,5}" maxlength="5"
              :disabled="busy" />
          </label>
        </div>
        <label>
          {{ translate('配对码') }}
          <input v-model="pairingCode" type="password" autocomplete="off" maxlength="43" :disabled="busy"
            :placeholder="bridgeConnections.hasPairingCode(address) ? translate('留空以沿用现有配对码') : undefined" />
        </label>
        <label class="terminal-remember-code">
          <input type="checkbox" :checked="rememberCode" :disabled="busy" @change="changeRemember" />
          {{ translate('记住配对码') }}
        </label>
        <div class="terminal-connection-actions">
          <button type="submit" class="button primary" :disabled="busy || !accountsReady">
            {{ translate(connecting ? '正在获取终端账户…' : '获取终端账户') }}
          </button>
          <button v-if="saved" class="button danger" type="button" :disabled="busy" @click="forget">
            {{ translate('移除连接') }}
          </button>
        </div>
      </form>
      <PageReloadNotice class="error" />
      <p v-if="terminalError" class="error" role="alert">{{ terminalError }}</p>
      <ul v-if="terminalWarnings.length" class="error terminal-warnings" role="alert">
        <li v-for="terminal in terminalWarnings" :key="terminal.id">
          <strong>{{ terminal.accountLabel }}</strong> · {{ bridgeStatus(terminal.status) }}
        </li>
      </ul>
    </section>
  </div>
</template>
