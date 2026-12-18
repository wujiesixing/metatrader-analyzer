import { computed, ref, watch, type Ref } from 'vue'
import { translate } from '../i18n.ts'
import {
  cloneRule, countRuleValues, ruleConditionCount, ruleKind,
  type RuleAssignment, type RuleConditions, type RuleField,
} from '../lib/analytics/classificationRules.ts'
import { isGroupId } from '../lib/metatrader/localAccounts.ts'
import type { RuleKind, ClassificationRule } from '../types/trading.ts'
import type { useAccountLibrary } from './useAccountLibrary.ts'

export function useRuleEditor(
  library: ReturnType<typeof useAccountLibrary>,
  kind: Readonly<Ref<RuleKind>>,
  busy: Ref<boolean>,
  refreshingHistoryIds: ReadonlySet<string>,
  notify: (message: string) => void,
  confirm: (message: string) => boolean,
) {
  const originalRule = ref<RuleAssignment>()
  const ruleTargets = ref<string[]>(['global'])
  const ruleName = ref('')
  const rulePrefixes = ref<string[]>([])
  const ruleSuffixes = ref<string[]>([])
  const ruleExactMatches = ref<string[]>([])
  const ruleError = ref('')
  const symbolRules = computed(() => kind.value === 'symbol')
  watch(kind, cancelEditRule, { flush: 'sync' })

  watch([ruleTargets, ruleName, rulePrefixes, ruleSuffixes, ruleExactMatches],
    () => { ruleError.value = '' }, { flush: 'sync' })
  for (const field of [rulePrefixes, ruleSuffixes]) {
    watch(field, (values, previous) => {
      if (ruleName.value.trim()) return
      const added = values.find((value) => !previous.includes(value))
      if (added) ruleName.value = added.trim()
    }, { flush: 'sync' })
  }

  function cancelEditRule() {
    originalRule.value = undefined
    ruleTargets.value = ['global']
    ruleName.value = ''
    rulePrefixes.value = []
    ruleSuffixes.value = []
    ruleExactMatches.value = []
  }

  function openRuleEditor({ ids, rule }: RuleAssignment) {
    originalRule.value = { ids: [...ids], rule: cloneRule(rule) }
    ruleTargets.value = [...ids]
    ruleName.value = rule.name
    rulePrefixes.value = [...(rule.prefixes ?? [])]
    ruleSuffixes.value = [...(rule.suffixes ?? [])]
    ruleExactMatches.value = [...(rule.exactMatches ?? [])]
  }

  const ruleValueCounts = computed(() => {
    // An account can be selected directly and through several groups.
    const ids = ruleTargets.value.includes('global') ? library.accounts.keys() :
      new Set(ruleTargets.value.flatMap((id) => isGroupId(id) ? library.groups.get(id)?.accountIds ?? [] : [id]))
    return countRuleValues(kind.value, [...ids].flatMap((id) => {
      const workspace = library.accounts.get(id)?.workspace
      return workspace ? [workspace.trades, workspace.report?.openPositions ?? []] : []
    }))
  })

  function claimedPatterns(field: RuleField) {
    const source = originalRule.value
    const claimed = new Set<string>()
    for (const id of ruleTargets.value) {
      for (const rule of library.rulesFor(id) ?? []) {
        if (ruleKind(rule) !== kind.value) continue
        if (source?.ids.includes(id) && rule.name === source.rule.name) continue
        for (const value of rule[field] ?? []) claimed.add(value)
      }
    }
    return claimed
  }

  async function write(ids: string[], rule?: ClassificationRule, source?: RuleAssignment) {
    if (busy.value || !library.ready.value ||
        [...ids, ...(source?.ids ?? [])].some((id) => refreshingHistoryIds.has(id))) {
      return translate('请稍后重试。')
    }
    busy.value = true
    try {
      return await library.saveRuleChange(ids, rule, source)
    } catch {
      return translate('未能保存规则变更。')
    } finally {
      busy.value = false
    }
  }

  async function addRule(ids = ruleTargets.value) {
    const unique = (items: string[]) => [...new Set(items.filter(Boolean))]
    const prefixes = unique(rulePrefixes.value)
    const suffixes = unique(ruleSuffixes.value)
    const exactMatches = unique(ruleExactMatches.value.map((item) => item.trim()))
    const next: ClassificationRule = {
      name: ruleName.value.trim(),
      ...(symbolRules.value && { kind: 'symbol' }),
      ...(prefixes.length && { prefixes }),
      ...(suffixes.length && { suffixes }),
      ...(exactMatches.length && { exactMatches }),
    }
    if (!ids.length || !next.name || !ruleConditionCount(next)) return
    const source = originalRule.value
    const problem = await write(ids, next, source)
    if (kind.value !== ruleKind(next)) return
    ruleError.value = problem
    if (problem) return
    cancelEditRule()
    notify(translate(symbolRules.value
      ? source ? '品种规则已更新' : '品种规则已保存'
      : source ? '策略规则已更新' : '策略规则已保存'))
  }

  async function removeRule(source: RuleAssignment) {
    if (source.ids.length > 1 && !confirm(translate('从 {count} 个对象中删除规则「{name}」？', {
      count: source.ids.length, name: source.rule.name,
    }))) return
    const problem = await write([], undefined, source)
    if (problem) notify(problem)
    else if (originalRule.value?.rule.name === source.rule.name &&
      originalRule.value.ids.some((id) => source.ids.includes(id))) cancelEditRule()
  }

  function ruleLabel({ prefixes = [], suffixes = [], exactMatches = [] }: RuleConditions) {
    return [
      prefixes.length === 1 ? translate('前缀「{value}」', { value: prefixes[0] })
        : prefixes.length && translate('前缀 {count} 条', { count: prefixes.length }),
      suffixes.length === 1 ? translate('后缀「{value}」', { value: suffixes[0] })
        : suffixes.length && translate('后缀 {count} 条', { count: suffixes.length }),
      exactMatches.length === 1 ? exactMatches[0]
        : exactMatches.length && translate(symbolRules.value ? '{count} 个品种' : '{count} 条备注', { count: exactMatches.length }),
    ].filter(Boolean).join(' · ')
  }

  return {
    originalRule, ruleTargets, ruleName, ruleError,
    rulePrefixes, ruleSuffixes, ruleExactMatches, ruleValueCounts, symbolRules,
    openRuleEditor, cancelEditRule, addRule, removeRule, claimedPatterns, ruleLabel,
  }
}
