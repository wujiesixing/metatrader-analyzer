import { computed, ref, watch, type Ref } from 'vue'
import { matchesPattern, type RuleField } from '../lib/analytics/strategyRules.ts'

type CommentCount = { value: string; count: number }
const pageSize = 80

export function useCommentPicker(
  comments: Readonly<Ref<readonly CommentCount[]>>,
  selected: Record<RuleField, Ref<string[]>>,
  claimed: (field: RuleField) => ReadonlySet<string>,
) {
  const query = ref('')
  const limit = ref(pageSize)
  function resetSearch() {
    query.value = ''
    limit.value = pageSize
  }
  watch(query, () => { limit.value = pageSize })
  const affixes = computed(() => {
    const options = []
    for (const field of ['prefixes', 'suffixes'] as const) {
      const values = selected[field].value
      const excluded = claimed(field)
      for (const value of query.value ? [query.value] : values) {
        let remarks = 0
        let count = 0
        for (const item of comments.value) {
          if (!matchesPattern(item.value, field, value)) continue
          remarks++
          count += item.count
        }
        const checked = values.includes(value)
        options.push({ field, value, remarks, count, checked, disabled: !checked && excluded.has(value) })
      }
    }
    return options
  })

  const exact = selected.exactMatches
  const selectedExact = computed(() => new Set(exact.value))
  // Exact matches use normalized full comments. Affixes above use the original
  // text, including any leading and trailing spaces.
  const fullComments = computed(() => {
    const counts = new Map<string, number>()
    for (const item of comments.value) {
      const value = item.value.trim()
      if (value) counts.set(value, (counts.get(value) ?? 0) + item.count)
    }
    return counts
  })
  const available = computed(() => {
    const excluded = claimed('exactMatches')
    // A saved exact condition must remain editable even after the trade history changes.
    const options = exact.value.filter((value) => !fullComments.value.has(value)).map((value) => ({ value, count: 0 }))
    for (const [value, count] of fullComments.value) {
      if (!excluded.has(value) || selectedExact.value.has(value)) options.push({ value, count })
    }
    return options
  })
  const results = computed(() => {
    const search = query.value.toLowerCase()
    return search ? available.value.filter((item) => item.value.toLowerCase().includes(search)) : available.value
  })
  const filtered = computed(() =>
    results.value.filter((item, index) => index < limit.value || selectedExact.value.has(item.value)),
  )
  const remaining = computed(() => results.value.length - filtered.value.length)
  function showMore() {
    limit.value = filtered.value.length + pageSize
  }
  const allFilteredSelected = computed(() =>
    filtered.value.length > 0 && filtered.value.every((item) => selectedExact.value.has(item.value)),
  )

  function toggleOne(field: RuleField, value: string) {
    const values = selected[field]
    if (values.value.includes(value)) values.value = values.value.filter((item) => item !== value)
    else if (!claimed(field).has(value)) values.value = [...values.value, value]
  }

  function toggleAllFiltered() {
    // The two custom pattern choices are never part of a bulk selection.
    const values = new Set(filtered.value.map((item) => item.value))
    exact.value = allFilteredSelected.value
      ? exact.value.filter((value) => !values.has(value))
      : [...new Set([...exact.value, ...values])]
  }

  return {
    query, resetSearch, affixes, filtered, remaining, showMore,
    selectedExact, allFilteredSelected, toggleOne, toggleAllFiltered,
  }
}
