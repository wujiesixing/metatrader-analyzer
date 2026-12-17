<script setup lang="ts">
import { translate } from '../../i18n.ts'

defineProps<{ byClose?: boolean }>()
const from = defineModel<string>('from', { required: true })
const to = defineModel<string>('to', { required: true })
</script>

<template>
  <label class="date-filter">
    {{ translate(byClose ? '平仓起始日' : '开始日期') }}
    <input v-model="from" type="date" class="control-input" />
  </label>
  <label class="date-filter">
    {{ translate(byClose ? '平仓截止日' : '结束日期') }}
    <input v-model="to" type="date" class="control-input" />
  </label>
</template>
