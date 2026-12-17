<script setup lang="ts">
import { translate } from '../i18n.ts'
import type { RuleField } from '../lib/analytics/classificationRules.ts'

defineProps<{ field: RuleField; value: string }>()
const labels = { prefixes: '前缀', suffixes: '后缀' }
</script>

<template>
  <span v-if="field === 'exactMatches'" class="tag rule-remark-chip" :title="value">{{ value }}</span>
  <span v-else class="tag rule-pattern" :class="field" :title="value">
    <b>{{ translate(labels[field]) }}</b>
    <span>{{ value === value.trim() ? value : '「' + value + '」' }}</span>
  </span>
</template>
