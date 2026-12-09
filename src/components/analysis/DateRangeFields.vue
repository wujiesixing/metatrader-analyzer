<script setup lang="ts">
import { translate } from '../../i18n.ts'

const from = defineModel<string>('from', { required: true })
const to = defineModel<string>('to', { required: true })
</script>

<template>
  <label class="date-filter">
    {{ translate('开始日期') }}
    <input v-model="from" type="date" class="control-input" />
  </label>
  <label class="date-filter">
    {{ translate('结束日期') }}
    <input v-model="to" type="date" class="control-input" />
  </label>
</template>
