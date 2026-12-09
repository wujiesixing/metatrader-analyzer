<script setup lang="ts">
import { Check } from 'lucide-vue-next'
import { useTradeWorkspace } from '../../composables/useTradeWorkspace.ts'
import PageReloadNotice from './PageReloadNotice.vue'

const { notice, pageReloadRequired, uploadOpen, terminalOpen } = useTradeWorkspace()
</script>

<template>
  <PageReloadNotice v-if="pageReloadRequired && !uploadOpen && !terminalOpen" class="toast" />
  <div v-else-if="notice" class="toast" role="status">
    <Check :size="17" />{{ notice }}
  </div>
</template>
