<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { X } from 'lucide-vue-next'
import { translate } from '../../i18n.ts'
import { useTradeWorkspace } from '../../composables/useTradeWorkspace.ts'
import { bridgePackageNames } from '../../lib/metatrader/bridgeDownloads.ts'
import {
  bridgeAddress, bridgeEndpoint, bridgeStatus, bridgeTerminalLabel, defaultBridgeHost, defaultBridgePort,
} from '../../lib/metatrader/bridgeClient.ts'
import type { BridgeProfile, BridgeTerminal } from '../../lib/metatrader/bridgeClient.ts'
import { isRecord } from '../../lib/workspaceValidation.ts'
import AppSelect from '../AppSelect.vue'
import mt4Reader from '../../../bridge/mt4/MetaTraderAnalyzerReader.ex4?url'

const { terminalOpen, activeBridgeSource, terminalError, busy, bridgeConnections, loadBridgeAccount } = useTradeWorkspace()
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
const pairingCode = ref('')
const rememberCode = ref(true)
const connecting = ref(false)
const profile = ref<BridgeProfile>()
const terminals = ref<BridgeTerminal[]>([])
const selected = ref('')
const waiting = computed(() => connecting.value || busy.value)
const selectedTerminal = computed(() => terminals.value.find((item) => item.id === selected.value))
const profiles = computed(() => [
  { value: '', label: translate('新连接') },
  ...bridgeConnections.profiles.value.map((item) => ({ value: item.address, label: new URL(item.address).host })),
])
const options = computed(() => terminals.value.map((item) => ({
  value: item.id,
  label: item.label,
  detail: [bridgeTerminalLabel(item.status), item.platform.toUpperCase(), item.login && '#' + item.login, item.server]
    .filter(Boolean).join(' · '),
})))

function resetRoster() {
  profile.value = undefined
  terminals.value = []
  selected.value = ''
  terminalError.value = ''
}

watch(address, () => {
  pairingCode.value = ''
  rememberCode.value = saved.value?.rememberPairingCode ?? true
  resetRoster()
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
  setEndpoint(activeBridgeSource.value?.address)
  rememberCode.value = saved.value?.rememberPairingCode ?? true
  pairingCode.value = ''
  resetRoster()
  try {
    const response = await fetch(downloadBase + 'manifest.json', { cache: 'no-cache' })
    if (!response.ok) return
    const manifest: unknown = await response.json()
    if (!isRecord(manifest)) return
    const { version } = manifest
    if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) return
    const files = bridgePackageNames(version)
    if (!Object.entries(files).every(([platform, file]) => manifest[platform] === file)) return
    downloads.value = downloadOptions.map(({ platform, label }) => ({ label, file: files[platform] }))
  } catch {}
}, { immediate: true })

function close() {
  if (!waiting.value) terminalOpen.value = false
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
  if (waiting.value) return
  terminalError.value = ''
  connecting.value = true
  try {
    const connected = await bridgeConnections.connect(bridgeEndpoint(host.value, port.value), pairingCode.value, rememberCode.value)
    pairingCode.value = ''
    const sameBridge = profile.value?.bridgeId === connected.profile.bridgeId && profile.value.address === connected.profile.address
    profile.value = connected.profile
    terminals.value = connected.sources
    const initial = activeBridgeSource.value
    const preferred = initial?.address === connected.profile.address && initial.bridgeId === connected.profile.bridgeId
      ? connected.sources.find((item) => item.id === initial.sourceId) : undefined
    if (!sameBridge || !selectedTerminal.value) {
      selected.value = preferred?.id ?? connected.sources.find((item) => item.status === 'ready')?.id ??
        connected.sources[0]?.id ?? ''
    }
  } catch (error) {
    resetRoster()
    terminalError.value = error instanceof Error ? error.message : translate('连接桥接失败。')
  } finally {
    connecting.value = false
  }
}

function read() {
  const terminal = selectedTerminal.value
  if (profile.value && terminal?.status === 'ready')
    void loadBridgeAccount(profile.value, terminal.id, terminal)
}

function forget() {
  if (!saved.value || waiting.value) return
  bridgeConnections.remove(saved.value.address)
  setEndpoint()
  pairingCode.value = ''
  rememberCode.value = true
  resetRoster()
}
</script>

<template>
  <div v-if="terminalOpen" class="modal-overlay" @keydown.esc.prevent="close">
    <section class="modal terminal-dialog" role="dialog" aria-modal="true" aria-labelledby="terminal-dialog-title" data-select-boundary>
      <button class="modal-close icon-button" :disabled="waiting" :aria-label="translate('关闭终端连接')" @click="close">
        <X :size="20" />
      </button>
      <h2 id="terminal-dialog-title">{{ translate('连接 MT4/MT5') }}</h2>
      <p>{{ translate('在运行终端的电脑上打开 MetaTrader Analyzer Bridge，勾选要读取的终端，再启动桥接。') }}</p>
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
          :disabled="waiting" :label="translate('已保存的连接')" @update:model-value="setEndpoint(String($event))" />
        <div class="terminal-endpoint">
          <label>
            {{ translate('域名 / IP') }}
            <input v-model.trim="host" :placeholder="defaultBridgeHost" autocomplete="off" spellcheck="false"
              maxlength="255" :disabled="waiting" @paste="pasteEndpoint" />
          </label>
          <label>
            {{ translate('端口') }}
            <input v-model.trim="port" :placeholder="defaultBridgePort" inputmode="numeric" pattern="[0-9]{1,5}" maxlength="5"
              :disabled="waiting" />
          </label>
        </div>
        <label>
          {{ translate('配对码') }}
          <input v-model="pairingCode" type="password" autocomplete="off" maxlength="43" :disabled="waiting"
            :placeholder="bridgeConnections.hasPairingCode(address) ? translate('留空以沿用现有配对码') : undefined" />
        </label>
        <label class="terminal-remember-code">
          <input type="checkbox" :checked="rememberCode" :disabled="waiting" @change="changeRemember" />
          {{ translate('记住配对码') }}
        </label>
        <div class="terminal-connection-actions">
          <button type="submit" class="button" :class="{ primary: !profile }" :disabled="waiting">
            {{ translate(connecting ? '正在获取终端账户…' : profile ? '刷新终端账户' : '获取终端账户') }}
          </button>
          <button v-if="saved" class="button" type="button" :disabled="waiting" @click="forget">
            {{ translate('移除连接') }}
          </button>
        </div>
      </form>
      <div v-if="profile && terminals.length" class="terminal-connection-form">
        <AppSelect :model-value="selected" :options="options" :searchable="options.length > 4" :disabled="waiting"
          :label="translate('选择账户')" @update:model-value="selected = String($event)" />
        <p v-if="selectedTerminal" role="status">{{ bridgeStatus(selectedTerminal.status) }}</p>
        <button type="button" class="button primary" :disabled="waiting || selectedTerminal?.status !== 'ready'" @click="read">
          {{ translate(busy ? '正在读取交易历史…' : '读取账户') }}
        </button>
      </div>
      <p v-else-if="profile" role="status">{{ translate('暂无共享终端。请在 MetaTrader Analyzer Bridge 中勾选终端，再获取终端账户。') }}</p>
      <p v-if="terminalError" class="error" role="alert">{{ terminalError }}</p>
    </section>
  </div>
</template>
