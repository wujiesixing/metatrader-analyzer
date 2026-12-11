<script setup lang="ts">
import { ArrowUp, ArrowDown, ArrowUpDown } from 'lucide-vue-next'
import type { SortDirection } from '../composables/useTableSort.ts'

defineProps<{
  label: string
  active: boolean
  dir: SortDirection | null
  numeric?: boolean
}>()

defineEmits<{
  sort: []
}>()
</script>

<template>
  <th
    scope="col"
    :class="{ numeric, 'is-sorted': active }"
    :aria-sort="active ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'"
  >
    <button type="button" class="sort-th-btn" @click="$emit('sort')">
      <span>{{ label }}</span>
      <ArrowUp v-if="active && dir === 'asc'" :size="12" class="sort-icon active" aria-hidden="true" />
      <ArrowDown v-else-if="active && dir === 'desc'" :size="12" class="sort-icon active" aria-hidden="true" />
      <ArrowUpDown v-else :size="11" class="sort-icon" aria-hidden="true" />
    </button>
  </th>
</template>
