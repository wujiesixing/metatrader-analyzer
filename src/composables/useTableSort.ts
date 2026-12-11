import { ref } from 'vue'

export type SortDirection = 'asc' | 'desc'

/** 三态表头排序：首次点击按 initialDir 排序，再次点击切反向，第三次点击恢复默认未排序状态。 */
export function useTableSort<K extends string>() {
  const sortKey = ref<K | null>(null)
  const sortDir = ref<SortDirection | null>(null)
  let columnInitialDir: SortDirection = 'desc'

  function toggleSort(key: K, initialDir: SortDirection = 'desc') {
    if (sortKey.value !== key) {
      sortKey.value = key
      sortDir.value = initialDir
      columnInitialDir = initialDir
      return
    }
    if (sortDir.value === columnInitialDir) {
      sortDir.value = columnInitialDir === 'desc' ? 'asc' : 'desc'
      return
    }
    sortKey.value = null
    sortDir.value = null
  }

  function ariaSort(key: K): 'ascending' | 'descending' | 'none' {
    if (sortKey.value !== key || !sortDir.value) return 'none'
    return sortDir.value === 'asc' ? 'ascending' : 'descending'
  }

  return { sortKey, sortDir, toggleSort, ariaSort }
}

/** 缺失值（null / undefined / NaN）在正序和倒序下始终排在末尾；支持 Infinity（如盈利因子 ∞）。 */
export function compareNullableNumber(
  a: number | null | undefined,
  b: number | null | undefined,
  dir: SortDirection,
): number {
  const aMissing = a === null || a === undefined || Number.isNaN(a)
  const bMissing = b === null || b === undefined || Number.isNaN(b)
  if (aMissing && bMissing) return 0
  if (aMissing) return 1
  if (bMissing) return -1
  if (a === b) return 0
  return dir === 'asc' ? (a < b ? -1 : 1) : (a > b ? -1 : 1)
}

/** 空字符串始终排在末尾，非空字符串按自然数字顺序比较。 */
export function compareText(
  a: string | null | undefined,
  b: string | null | undefined,
  dir: SortDirection,
): number {
  const aText = (a ?? '').trim()
  const bText = (b ?? '').trim()
  if (!aText && !bText) return 0
  if (!aText) return 1
  if (!bText) return -1
  const cmp = aText.localeCompare(bText, 'zh', { numeric: true, sensitivity: 'base' })
  return dir === 'asc' ? cmp : -cmp
}
