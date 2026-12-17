import assert from 'node:assert/strict'
import test from 'node:test'
import { nextTick, ref } from 'vue'
import { useCommentPicker } from '../../src/composables/useCommentPicker.ts'
import type { RuleField } from '../../src/lib/analytics/strategyRules.ts'

function setup(excluded: Partial<Record<RuleField, string[]>> = {}) {
  const comments = ref([
    { value: 'EA_1', count: 4 }, { value: 'EA_10', count: 3 },
    { value: 'X_EA_1', count: 2 }, { value: 'Other', count: 1 },
  ])
  const selected = { prefixes: ref<string[]>([]), suffixes: ref<string[]>([]), exactMatches: ref<string[]>([]) }
  const picker = useCommentPicker(comments, selected, (field) => new Set(excluded[field]))
  return { comments, ...selected, ...picker }
}

test('输入已有完整备注时，前缀、后缀依次出现，三种同文本条件可独立勾选', () => {
  const p = setup()
  p.query.value = 'EA_1'
  assert.deepEqual(p.affixes.value.map(({ field, value, remarks, count }) => [field, value, remarks, count]), [
    ['prefixes', 'EA_1', 2, 7], ['suffixes', 'EA_1', 2, 6],
  ])
  p.toggleOne('prefixes', 'EA_1')
  p.toggleOne('suffixes', 'EA_1')
  p.toggleOne('exactMatches', 'EA_1')
  assert.ok(p.affixes.value.every((option) => option.checked))
  assert.deepEqual(p.exactMatches.value, ['EA_1'])
  p.toggleOne('prefixes', 'EA_1')
  assert.deepEqual(p.prefixes.value, [])
  assert.deepEqual(p.suffixes.value, ['EA_1'])
  assert.deepEqual(p.exactMatches.value, ['EA_1'])
  p.query.value = ''
  assert.deepEqual(p.affixes.value.map((option) => option.field), ['suffixes'])
  p.comments.value = []
  assert.deepEqual(p.filtered.value, [{ value: 'EA_1', count: 0 }])
  p.toggleOne('exactMatches', 'EA_1')
  assert.deepEqual(p.filtered.value, [])
})

test('自定义前后缀逐字保留空格，匹配笔数和已占用状态按原文判断', () => {
  const p = setup({ prefixes: ['EA'], suffixes: ['USD'] })
  p.comments.value = [
    { value: 'EA  USD', count: 3 }, { value: 'EA USD', count: 2 }, { value: 'EAUSD', count: 1 },
    { value: ' EAUSD ', count: 4 },
  ]
  for (const [field, value, count] of [
    ['prefixes', 'EA ', 5], ['suffixes', ' USD', 5], ['prefixes', 'EA  ', 3],
    ['suffixes', '  USD', 3], ['prefixes', ' ', 4], ['suffixes', ' ', 4],
  ] as const) {
    p.query.value = value
    const option = p.affixes.value.find((item) => item.field === field)!
    assert.equal(option.value, value)
    assert.equal(option.count, count)
    assert.equal(option.disabled, false)
    p.toggleOne(field, option.value)
  }
  p.resetSearch()
  assert.equal(p.affixes.value.length, 6)
  assert.ok(p.affixes.value.every((item) => item.checked))
  assert.deepEqual(p.filtered.value.find((item) => item.value === 'EAUSD'), { value: 'EAUSD', count: 5 })
})

test('全选与取消只处理筛选的完整备注，不修改前后缀或其他已选项', () => {
  const p = setup({ prefixes: ['EA_1'], exactMatches: ['X_EA_1'] })
  p.query.value = 'EA_1'
  assert.deepEqual(p.affixes.value.map((option) => option.disabled), [true, false])
  p.toggleOne('suffixes', 'EA_1')
  p.toggleOne('exactMatches', 'Other')
  p.query.value = 'ea'
  assert.deepEqual(p.affixes.value.map((option) => option.count), [0, 0])
  p.toggleAllFiltered()
  assert.deepEqual(p.exactMatches.value, ['Other', 'EA_1', 'EA_10'])
  assert.ok(p.allFilteredSelected.value)
  p.toggleAllFiltered()
  assert.deepEqual(p.exactMatches.value, ['Other'])
  assert.deepEqual(p.prefixes.value, [])
  assert.deepEqual(p.suffixes.value, ['EA_1'])
})

test('超出首屏的完整备注可以继续加载、检索和取消勾选', async () => {
  const p = setup()
  p.comments.value = Array.from({ length: 173 }, (_, i) => ({ value: 'BOT_' + i, count: 1 }))
  assert.equal(p.filtered.value.length, 80)
  p.toggleAllFiltered()
  assert.equal(p.exactMatches.value.length, 80)
  p.toggleAllFiltered()
  p.showMore()
  assert.equal(p.filtered.value.length, 160)
  p.showMore()
  assert.equal(p.remaining.value, 0)
  assert.equal(p.filtered.value.at(-1)?.value, 'BOT_172')
  p.toggleOne('exactMatches', 'BOT_172')
  p.resetSearch()
  assert.equal(p.filtered.value.length, 81)
  assert.equal(p.filtered.value.at(-1)?.value, 'BOT_172')
  p.toggleOne('exactMatches', 'BOT_172')
  assert.equal(p.filtered.value.length, 80)
  p.showMore()
  p.query.value = 'BOT_1'
  await nextTick()
  assert.equal(p.filtered.value.length, 80)
  assert.equal(p.remaining.value, 4)
  p.query.value = 'BOT_172'
  await nextTick()
  assert.deepEqual(p.filtered.value, [{ value: 'BOT_172', count: 1 }])
})
