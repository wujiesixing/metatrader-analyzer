import { computed, shallowReactive, toValue, type MaybeRefOrGetter } from 'vue'
import type { StorageAdapter } from '../types/trading.ts'

export type SortDirection = 'asc' | 'desc'
type SortSelection = { key: string; dir: SortDirection }
const storagePrefix = 'metatrader-analyzer-table-sort:'

/** 只按表格记忆排序。同一工作空间内即使浏览器禁止持久化，切换账户和页面也能保留。 */
export function createTableSort(storage?: StorageAdapter | null) {
  const selections = shallowReactive(new Map<string, SortSelection | null>())

  function read(table: string): SortSelection | null {
    if (selections.has(table)) return selections.get(table) ?? null
    try {
      const raw = storage?.getItem(storagePrefix + table)
      const saved = raw && JSON.parse(raw)
      if (typeof saved?.key === 'string' && (saved.dir === 'asc' || saved.dir === 'desc')) {
        return { key: saved.key, dir: saved.dir }
      }
    } catch {}
    return null
  }

  return function useTableSort<K extends string>(
    table: MaybeRefOrGetter<string>,
    visibleKeys: MaybeRefOrGetter<readonly K[]>,
  ) {
    const selected = computed(() => read(toValue(table)))
    // 账户、费用、开平仓等列可能暂时隐藏，列恢复时再应用原来的排序。
    const sortKey = computed(() => {
      const key = selected.value?.key
      return key ? toValue(visibleKeys).find(item => item === key) ?? null : null
    })
    const sortDir = computed(() => sortKey.value ? selected.value?.dir ?? null : null)

    function toggleSort(key: K, initialDir: SortDirection = 'desc') {
      const id = toValue(table)
      let dir: SortDirection | null = initialDir
      if (sortKey.value === key) {
        const reverse = initialDir === 'desc' ? 'asc' : 'desc'
        dir = sortDir.value === initialDir ? reverse : null
      }
      const next = dir ? { key, dir } : null
      selections.set(id, next)
      try {
        if (!next && storage?.removeItem) storage.removeItem(storagePrefix + id)
        else storage?.setItem(storagePrefix + id, JSON.stringify(next))
      } catch {}
    }

    function ariaSort(key: K): 'ascending' | 'descending' | 'none' {
      if (sortKey.value !== key || !sortDir.value) return 'none'
      return sortDir.value === 'asc' ? 'ascending' : 'descending'
    }

    return { sortKey, sortDir, toggleSort, ariaSort }
  }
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
