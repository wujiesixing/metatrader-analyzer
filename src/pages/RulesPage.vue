<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { Check, Pencil, Trash2 } from 'lucide-vue-next'
import { translate } from '../i18n.ts'
import AppSelect, { type SelectOption } from '../components/AppSelect.vue'
import RulePatternPicker from '../components/RulePatternPicker.vue'
import RulePatternTag from '../components/RulePatternTag.vue'
import { useTradeWorkspace } from '../composables/useTradeWorkspace.ts'
import { ruleConditionCount, ruleFields } from '../lib/analytics/classificationRules.ts'
import { isGroupId } from '../lib/metatrader/localAccounts.ts'

const {
  ruleTables, archivedAccounts, archivedGroups, accountOptions, settingsGroups,
  originalRule, ruleTargets, ruleError, symbolRules,
  ruleName, rulePrefixes, ruleSuffixes, ruleExactMatches,
  openRuleEditor, cancelEditRule, addRule, removeRule, busy, accountsReady,
} = useTradeWorkspace()

const owners = computed(() => new Map([
  ...archivedGroups.value.map((group) => [group.id, { name: group.label, label: group.label }] as const),
  ...archivedAccounts.value.map((item) => [item.id, { name: item.name, label: item.label }] as const),
]))
const targetOptions = computed<SelectOption[]>(() => {
  const options: SelectOption[] = [
    { value: 'global', label: translate('全局通用') },
    ...settingsGroups.value.map((item) => ({
      value: item.id, label: item.name, detail: item.detail, section: translate('账户组'),
    })),
    ...accountOptions.value.filter((item) => !item.isGroup).map((item) => ({
      value: item.id, label: item.name, detail: item.detail,
      section: translate(item.linked ? '连接账户' : '导入的报告'),
    })),
  ]
  // Rules may outlive their trading data. Keep the original targets editable.
  for (const id of originalRule.value?.ids ?? []) {
    const owner = owners.value.get(id)
    if (owner && !options.some((option) => option.value === id)) {
      options.push({ value: id, label: owner.label })
    }
  }
  return options
})
const tables = computed(() => [
  { id: 'current', heading: translate(symbolRules.value ? '当前生效品种' : '当前生效策略'), rows: ruleTables.value.current },
  { id: 'other', heading: translate(symbolRules.value ? '其他品种' : '其他策略'), rows: ruleTables.value.other },
].filter((table) => table.rows.length))
const disabled = computed(() => busy.value || !accountsReady.value)
const hasConditions = computed(() => rulePrefixes.value.length || ruleSuffixes.value.length || ruleExactMatches.value.length)
const canSave = computed(() => !disabled.value && ruleTargets.value.length && ruleName.value.trim() && hasConditions.value)
const canReset = computed(() =>
  originalRule.value || ruleTargets.value[0] !== 'global' || ruleName.value || hasConditions.value,
)

const editor = ref<HTMLFormElement>()
watch(originalRule, (rule) => {
  if (rule) editor.value?.scrollIntoView({ block: 'nearest' })
}, { flush: 'post' })
onBeforeUnmount(cancelEditRule)
</script>

<template>
  <form
    ref="editor" class="filters panel rule-editor"
    :aria-label="translate(originalRule ? '编辑规则' : '新建规则')" @submit.prevent="addRule()"
  >
    <AppSelect
      v-model="ruleTargets" class="rule-targets" multiple searchable exclusive-value="global"
      :label="translate('归属')" placeholder="请选择目标" search-placeholder="搜索分组、账户或服务器"
      :options="targetOptions" :panel-min-width="388" :max-tags="1" :disabled="disabled"
    />
    <RulePatternPicker
      v-model:prefixes="rulePrefixes"
      v-model:suffixes="ruleSuffixes"
      v-model:exact-matches="ruleExactMatches"
      :disabled="disabled || !ruleTargets.length"
    />
    <label>
      {{ translate(symbolRules ? '品种名称' : '策略名称') }}
      <input
        v-model="ruleName" class="control-input" :placeholder="translate(symbolRules ? '例如：XAUUSD' : '例如：黄金区间突破')"
        :disabled="disabled" required
      />
    </label>
    <div class="rule-form-actions">
      <button class="button primary" type="submit" :disabled="!canSave">
        <Check :size="14" />{{ translate(originalRule ? '更新规则' : '新建规则') }}
      </button>
      <button class="button" type="button" :disabled="disabled || !canReset" @click="cancelEditRule">
        {{ translate(originalRule ? '取消' : '重置') }}
      </button>
    </div>
    <p v-if="ruleError" role="alert" class="error">{{ ruleError }}</p>
  </form>

  <section class="panel form-panel" aria-labelledby="rules-heading">
    <div class="editor-heading">
      <div>
        <h2 id="rules-heading">{{ translate(symbolRules ? '品种规则' : '策略规则') }}</h2>
        <p class="panel-lead">{{ translate(symbolRules
          ? '例如，将 GOLD 和 XAUUSD.m 统一为 XAUUSD。原始品种名称会保留。'
          : '全局规则对所有账户和分组生效。编辑规则可调整归属。') }}</p>
      </div>
    </div>
    <div v-for="table in tables" :key="table.id" class="table-wrap saved-data-table rule-table-wrap">
      <table class="rule-check-table" :aria-label="table.heading">
        <thead>
          <tr>
            <th scope="col">{{ table.heading }}</th>
            <th scope="col">{{ translate('所属') }}</th>
            <th scope="col">{{ translate('匹配条件') }}</th>
            <th scope="col" class="saved-data-count">{{ translate('条件数') }}</th>
            <th scope="col" :aria-label="translate('规则操作')"></th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="row in table.rows"
            :key="JSON.stringify([row.ids, row.rule.name])"
            :class="{ editing: originalRule?.rule.name === row.rule.name && originalRule.ids.includes(row.ids[0]) }"
          >
            <td><b>{{ row.rule.name }}</b></td>
            <td class="rule-owner-cell">
              <div class="rule-remarks-wrap">
                <span
                  v-for="id in row.ids" :key="id" class="tag rule-remark-chip"
                  :class="{ 'global-rule': id === 'global', 'group-rule': isGroupId(id) }"
                  :title="owners.get(id)?.label"
                >{{ id === 'global' ? translate('全局') : owners.get(id)?.name }}</span>
              </div>
            </td>
            <td class="rule-remarks-cell">
              <div class="rule-remarks-wrap">
                <template v-for="field in ruleFields" :key="field">
                  <RulePatternTag v-for="value in row.rule[field]" :key="value" :field="field" :value="value" />
                </template>
              </div>
            </td>
            <td class="saved-data-count">{{ ruleConditionCount(row.rule) }}</td>
            <td class="table-actions-cell">
              <div class="table-actions-group">
                <button
                  type="button" class="table-action-btn" :title="translate('编辑')"
                  :aria-label="translate('编辑规则') + ' · ' + row.rule.name"
                  :disabled="disabled || !!originalRule" @click="openRuleEditor(row)"
                >
                  <Pencil :size="15" />
                </button>
                <button
                  type="button" class="table-action-btn danger" :title="translate('删除')"
                  :aria-label="translate('删除规则') + ' · ' + row.rule.name"
                  :disabled="disabled" @click="removeRule(row)"
                >
                  <Trash2 :size="15" />
                </button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-if="!tables.length" class="saved-data-empty">{{ translate(symbolRules ? '尚未添加品种规则。' : '尚未添加策略规则。') }}</p>
  </section>
</template>
