<script setup lang="ts">
import type { KpiItem } from '../../types/trading.ts'
import CompactValue from '../CompactValue.vue'
defineProps<{ items: KpiItem[] }>()
</script>
<template>
  <div class="kpi-grid">
    <article v-for="k in items" :key="k.label" :class="['kpi', k.color]">
      <span class="kpi-label">{{ k.label }}</span>
      <strong><CompactValue :compact="k.value" :full="k.fullValue ?? k.value" /></strong>
      <span v-if="k.second" class="negative">
        <CompactValue :compact="k.second" :full="k.fullSecond ?? k.second" />
      </span>
      <small v-else-if="k.detail">
        <CompactValue :compact="k.detail" :full="k.fullDetail ?? k.detail" />
      </small>
    </article>
  </div>
</template>
