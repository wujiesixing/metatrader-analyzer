import type { ClassificationRule, RuleKind, Trade } from '../../types/trading.ts'

export function ruleKind(rule: ClassificationRule): RuleKind {
  return rule.kind ?? 'strategy'
}

export function sameRuleName(a: ClassificationRule, b: ClassificationRule) {
  return ruleKind(a) === ruleKind(b) && a.name === b.name
}

export const ruleFields = ['prefixes', 'suffixes', 'exactMatches'] as const
export type RuleField = (typeof ruleFields)[number]
export type RuleConditions = Pick<ClassificationRule, RuleField>
export type RuleAssignment = { ids: string[]; rule: ClassificationRule }

export function cloneRule(rule: ClassificationRule): ClassificationRule {
  const copy: ClassificationRule = { name: rule.name }
  if (rule.kind) copy.kind = rule.kind
  if (rule.assignmentId) copy.assignmentId = rule.assignmentId
  for (const field of ruleFields) {
    if (rule[field]) copy[field] = [...rule[field]]
  }
  return copy
}

export function sameRule(a: ClassificationRule, b: ClassificationRule) {
  return sameRuleName(a, b) && a.assignmentId === b.assignmentId && ruleFields.every((field) => {
    const left = a[field] ?? []
    const right = b[field] ?? []
    return left.length === right.length && left.every((value, i) => value === right[i])
  })
}

// Group only assignments made together. Independent copies, including same-name
// rules and differing versions after a partial backup restore, stay independent.
export function collectAssignments(scopes: readonly { id: string; current: boolean; rules: readonly ClassificationRule[] }[]) {
  const rows: RuleAssignment[] = []
  const shared = new Map<string, RuleAssignment>()
  // Visit the active scope first so shared rules follow its matching order.
  const ordered = [...scopes].sort((a, b) => Number(b.current) - Number(a.current))
  for (const { id, rules } of ordered) {
    for (const rule of rules) {
      const key = rule.assignmentId && JSON.stringify([rule.assignmentId, ruleKind(rule), rule.name, ...ruleFields.map((f) => rule[f])])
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

export function matchesPattern(value: string, field: 'prefixes' | 'suffixes', pattern: string) {
  return field === 'prefixes' ? value.startsWith(pattern) : value.endsWith(pattern)
}

export function matchesRule(value: string, rule: ClassificationRule) {
  return ruleFields.some((field) => field === 'exactMatches'
    ? rule.exactMatches?.includes(value.trim())
    : rule[field]?.some((pattern) => matchesPattern(value, field, pattern)))
}

/** Resolve each field independently against the original data, in scope and saved order. */
export function createTradeClassifier(...layers: readonly (readonly ClassificationRule[])[]) {
  const rules = layers.flat()
  const strategies = rules.filter((rule) => ruleKind(rule) === 'strategy')
  const symbols = rules.filter((rule) => ruleKind(rule) === 'symbol')
  const names = new Map<string, string>()
  return <T extends Trade>(trade: T): T => {
    const original = trade.originalSymbol ?? trade.symbol
    let symbol = original
    if (symbols.length && original) {
      if (!names.has(original)) {
        names.set(original, symbols.find((rule) => matchesRule(original, rule))?.name ?? original)
      }
      symbol = names.get(original)!
    }
    const strategy = trade.comment && strategies.find((rule) => matchesRule(trade.comment, rule))?.name
    if (!strategy && symbol === trade.symbol) return trade
    return {
      ...trade,
      ...(strategy && { strategy, originalStrategy: trade.originalStrategy ?? trade.strategy }),
      ...(symbol !== trade.symbol && { symbol, originalSymbol: original }),
    }
  }
}

export function countRuleValues(kind: RuleKind, lists: readonly (readonly Trade[])[]) {
  const counts = new Map<string, number>()
  for (const trades of lists) {
    for (const trade of trades) {
      const value = kind === 'symbol' ? trade.originalSymbol ?? trade.symbol : trade.comment
      if (value) counts.set(value, (counts.get(value) ?? 0) + 1)
    }
  }
  return [...counts.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
}
