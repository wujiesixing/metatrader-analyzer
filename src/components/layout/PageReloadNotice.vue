<script setup lang="ts">
import { computed } from 'vue'
import { useTradeWorkspace } from '../../composables/useTradeWorkspace.ts'
import { translate } from '../../i18n.ts'

const { bridgeConnections, busy, pageReloadRequired, reloadPage } = useTradeWorkspace()
const temporaryPairing = computed(() => bridgeConnections.profiles.value.some((profile) =>
  !profile.rememberPairingCode && bridgeConnections.isConnected(profile)))
</script>

<template>
  <div v-if="pageReloadRequired" class="page-reload-notice">
    <div role="alert">
      <p>{{ translate('网页资源加载失败。网页可能已更新，请刷新网页后重试。') }}</p>
      <p v-if="temporaryPairing">{{ translate('刷新后需重新输入未记住的配对码。') }}</p>
    </div>
    <button class="button" type="button" :disabled="busy" @click="reloadPage">
      {{ translate('刷新网页') }}
    </button>
  </div>
</template>
