import type { StrategyRule, Trade } from '../../types/trading.ts'

export const ruleFields = ['prefixes', 'suffixes', 'exactMatches'] as const
export type RuleField = (typeof ruleFields)[number]
export type RuleConditions = Pick<StrategyRule, RuleField>
export type RuleAssignment = { ids: string[]; rule: StrategyRule }

export function cloneRule(rule: StrategyRule): StrategyRule {
  const copy: StrategyRule = { name: rule.name }
  if (rule.assignmentId) copy.assignmentId = rule.assignmentId
  for (const field of ruleFields) {
    if (rule[field]) copy[field] = [...rule[field]]
  }
  return copy
}

export function sameRule(a: StrategyRule, b: StrategyRule) {
  return a.name === b.name && a.assignmentId === b.assignmentId && ruleFields.every((field) => {
    const left = a[field] ?? []
    const right = b[field] ?? []
    return left.length === right.length && left.every((value, i) => value === right[i])
  })
}

// Group only assignments made together. Independent copies, including same-name
// rules and differing versions after a partial backup restore, stay independent.
export function collectAssignments(scopes: readonly { id: string; current: boolean; rules: readonly StrategyRule[] }[]) {
  const rows: RuleAssignment[] = []
  const shared = new Map<string, RuleAssignment>()
  // Visit the active scope first so shared rules follow its matching order.
  const ordered = [...scopes].sort((a, b) => Number(b.current) - Number(a.current))
  for (const { id, rules } of ordered) {
    for (const rule of rules) {
      const key = rule.assignmentId && JSON.stringify([rule.assignmentId, rule.name, ...ruleFields.map((f) => rule[f])])
      const row = key && shared.get(key)
      if (row) row.ids.push(id)
      else {
        const assignment = { ids: [id], rule }
        rows.push(assignment)
        if (key) shared.set(key, assignment)
      }
    }
  }
  return rows
}

export function ruleConditionCount(rule: RuleConditions) {
  return ruleFields.reduce((count, field) => count + (rule[field]?.length ?? 0), 0)
}

export function matchesPattern(comment: string, field: 'prefixes' | 'suffixes', pattern: string) {
  return field === 'prefixes' ? comment.startsWith(pattern) : comment.endsWith(pattern)
}

export function matchesRule(comment: string, rule: StrategyRule) {
  return ruleFields.some((field) => field === 'exactMatches'
    ? rule.exactMatches?.includes(comment.trim())
    : rule[field]?.some((value) => matchesPattern(comment, field, value)))
}

/** The first matching rule wins, in scope priority and then saved order. */
export function classifyWithRules<T extends Trade>(trade: T, ...layers: readonly (readonly StrategyRule[])[]): T {
  const comment = trade.comment
  if (!comment) return trade
  for (const layer of layers) {
    for (const rule of layer) {
      if (matchesRule(comment, rule)) {
        return { ...trade, strategy: rule.name }
      }
    }
  }
  return trade
}

export function countOpeningComments(lists: readonly (readonly Trade[])[]) {
  const counts = new Map<string, number>()
  for (const trades of lists) {
    for (const trade of trades) {
      const comment = trade.comment
      if (comment) counts.set(comment, (counts.get(comment) ?? 0) + 1)
    }
  }
  return [...counts.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
}
