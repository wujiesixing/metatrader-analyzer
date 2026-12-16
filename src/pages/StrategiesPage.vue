<script setup lang="ts">
import { translate } from "../i18n.ts"

import { computed, ref } from 'vue'
import {
  ArrowRightLeft,
  Plus,
  Pencil,
  Check,
  Trash2,
} from 'lucide-vue-next'
import RuleTransferDialog from '../components/RuleTransferDialog.vue'
import type { StrategyRule } from '../types/trading.ts'
import CommentPrefixPicker from '../components/CommentPrefixPicker.vue'
import { canCopyRule } from '../composables/useAccountLibrary.ts'
import { useTradeWorkspace } from '../composables/useTradeWorkspace.ts'

const {
  rules,
  globalRules,
  archivedAccounts,
  archivedGroups,
  ruleName,
  rulePrefixes,
  editingRuleName,
  isGroupView,
  activeAccountId,
  accountOptions,
  hasActiveAccount,
  busy,
  addRule,
  startEditRule,
  cancelEditRule,
  removeRule,
  removeAccountRules,
  removeGroupRules,
  clearGlobalRules,
  switchAccount,
  ruleLabel,
  claimedComments,
} = useTradeWorkspace()

// 默认优先管理全局通用规则（一次配置，全账户与分组自动共用）；「全部规则」总览集中管理全站规则。
const ruleScope = ref<'global' | 'current' | 'all'>('global')

const activeRules = computed(() => (ruleScope.value === 'global' ? globalRules.value : rules.value))
const collections = computed(() => [
  {
    id: 'global', label: translate('全局通用规则'), rules: globalRules.value, current: false,
    badge: translate('全局'), removeLabel: translate('删除全部全局规则'), remove: clearGlobalRules,
  },
  ...archivedGroups.value.map((group) => ({
    ...group, badge: translate('账户组'), removeLabel: translate('删除该分组规则'),
    remove: () => removeGroupRules(group.id),
  })),
  ...archivedAccounts.value.map((item) => ({
    ...item, badge: translate(item.linked ? '账户' : '报告'), removeLabel: translate('删除该账号规则'),
    remove: () => removeAccountRules(item.id),
  })),
].filter((item) => item.rules.length))
const totalSavedRuleCount = computed(() => collections.value.reduce((n, item) => n + item.rules.length, 0))

function transferLabel(sourceId: string) {
  const canCopy = accountOptions.value.some((item) => canCopyRule(sourceId, item.id))
  return translate(canCopy ? '复制或移动' : '移动')
}

const transfer = ref<{ sourceId: string; sourceLabel: string; rule: StrategyRule }>()
function openTransfer(sourceId: string, rule: StrategyRule) {
  const source = collections.value.find((item) => item.id === sourceId)
  if (busy.value || !source) return
  transfer.value = {
    sourceId, sourceLabel: source.label,
    rule: { name: rule.name, prefixes: [...rule.prefixes] },
  }
}

const excludeComments = computed(() =>
  ruleScope.value === 'all' ? new Set<string>() : claimedComments(editingRuleName.value || '', ruleScope.value),
)

const isEditing = computed(() => !!editingRuleName.value)

function switchRuleScope(scope: 'global' | 'current' | 'all') {
  if (ruleScope.value === scope) return
  cancelEditRule()
  ruleScope.value = scope
}

function submitRule() {
  if (ruleScope.value === 'all') return
  addRule(ruleScope.value)
}

async function editSavedScope(id: string) {
  if (id === 'global') return switchRuleScope('global')
  await switchAccount(id)
  if (activeAccountId.value === id) switchRuleScope('current')
}

const formHeading = computed(() => {
  if (ruleScope.value === 'all') return translate('全部已保存的策略规则')
  if (ruleScope.value === 'global') {
    return isEditing.value ? translate('编辑全局通用规则') : translate('添加全局通用规则')
  }
  if (isGroupView.value) {
    return isEditing.value ? translate('编辑分组策略规则') : translate('添加分组策略规则')
  }
  return isEditing.value ? translate('编辑当前账户规则') : translate('添加当前账户规则')
})

const scopeDescription = computed(() => {
  if (ruleScope.value === 'all') {
    return translate('点击作用域名称编辑规则，点击规则可更改作用域。')
  }
  if (ruleScope.value === 'global') {
    return translate('全局规则对所有账户和分组自动生效。可勾选完整备注，也可直接输入公共前缀（如 BTCUSD_RB2_）自动匹配同系列 EA。')
  }
  if (isGroupView.value) {
    return translate('分组专属规则优先于成员账户规则和全局规则，仅在当前分组视图生效。')
  }
  return translate('账户专属规则优先于全局规则，仅对当前账户生效。')
})
</script>

<template>
  <section class="panel form-panel">
    <div class="rule-panel-header">
      <h2>{{ formHeading }}</h2>
      <div class="rule-scope-tabs" role="tablist" :aria-label="translate('规则作用域')">
        <button
          type="button"
          role="tab"
          class="rule-scope-tab"
          :class="{ active: ruleScope === 'global' }"
          :aria-selected="ruleScope === 'global'"
          @click="switchRuleScope('global')"
        >
          {{ translate('全局通用') }}
          <span class="rule-scope-count">{{ globalRules.length }}</span>
        </button>
        <button
          type="button"
          role="tab"
          class="rule-scope-tab"
          :class="{ active: ruleScope === 'current' }"
          :aria-selected="ruleScope === 'current'"
          :disabled="!hasActiveAccount && !rules.length"
          @click="switchRuleScope('current')"
        >
          {{ translate(isGroupView ? '仅当前分组' : '仅当前账户') }}
          <span class="rule-scope-count">{{ rules.length }}</span>
        </button>
        <button
          type="button"
          role="tab"
          class="rule-scope-tab"
          :class="{ active: ruleScope === 'all' }"
          :aria-selected="ruleScope === 'all'"
          @click="switchRuleScope('all')"
        >
          {{ translate('全部规则') }}
          <span class="rule-scope-count">{{ totalSavedRuleCount }}</span>
        </button>
      </div>
    </div>
    <p>{{ scopeDescription }}</p>

    <template v-if="ruleScope !== 'all'">
      <form class="inline-form" @submit.prevent="submitRule">
        <label
          >{{ translate('策略名称') }}<input
            v-model="ruleName"
            :placeholder="translate('例如：黄金区间突破')"
            required
        /></label>
        <CommentPrefixPicker
          v-model="rulePrefixes"
          :exclude="excludeComments"
          :scope="ruleScope"
        />
        <button
          class="button primary"
          type="submit"
          :disabled="busy || !ruleName.trim() || !rulePrefixes.length || (ruleScope === 'current' && !hasActiveAccount)"
        >
          <Check v-if="isEditing" :size="16" />
          <Plus v-else :size="16" />
          {{ isEditing ? translate('更新规则') : translate('保存规则') }}
        </button>
        <button
          v-if="isEditing"
          class="button"
          type="button"
          @click="cancelEditRule"
        >
          {{ translate('取消编辑') }}
        </button>
      </form>
      <div v-if="activeRules.length" class="table-wrap rule-table-wrap">
        <table class="rule-check-table">
          <thead>
            <tr>
              <th>{{ translate('策略名称') }}</th>
              <th>{{ translate('前缀条数') }}</th>
              <th>{{ translate('匹配前缀') }}</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="r in activeRules"
              :key="ruleScope + ':' + r.name"
              :class="{ editing: editingRuleName === r.name }"
            >
              <td><b>{{ r.name }}</b></td>
              <td>{{ r.prefixes.length }}</td>
              <td class="rule-remarks-cell">
                <div class="rule-remarks-wrap">
                  <span
                    v-for="m in r.prefixes"
                    :key="m"
                    class="tag rule-remark-chip"
                    >{{ m }}</span
                  >
                </div>
              </td>
              <td class="table-actions-cell">
                <div class="table-actions-group">
                  <button
                    type="button"
                    class="table-action-btn rule-transfer-action"
                    :aria-label="translate('更改「{name}」的作用域', { name: r.name })"
                    :disabled="busy || isEditing"
                    @click="openTransfer(ruleScope === 'global' ? 'global' : activeAccountId, r)"
                  >
                    <ArrowRightLeft :size="14" />
                    {{ transferLabel(ruleScope === 'global' ? 'global' : activeAccountId) }}
                  </button>
                  <button
                    type="button"
                    class="table-action-btn"
                    :title="translate('编辑')"
                    :aria-label="translate('编辑规则')"
                    @click="startEditRule(r)"
                  >
                    <Pencil :size="15" />
                  </button>
                  <button
                    type="button"
                    class="table-action-btn danger"
                    :title="translate('删除')"
                    :aria-label="translate('删除规则')"
                    @click="removeRule(r.name, ruleScope)"
                  >
                    <Trash2 :size="15" />
                  </button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <template v-else>
      <div v-if="collections.length" class="table-wrap archived-rules-table">
        <table>
          <thead>
            <tr>
              <th>{{ translate('作用域 / 账号') }}</th>
              <th>{{ translate('规则数') }}</th>
              <th>{{ translate('规则明细') }}</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in collections" :key="item.id">
              <td>
                <div class="archived-account-cell">
                  <button type="button" class="member-link-button" :disabled="busy" @click="editSavedScope(item.id)">
                    <b>{{ item.label }}</b>
                  </button>
                  <span class="tag">{{ item.badge }}</span>
                  <span v-if="item.current" class="tag">{{ translate('当前') }}</span>
                </div>
              </td>
              <td>{{ item.rules.length }}</td>
              <td class="archived-rules-detail">
                <div class="rule-remarks-wrap">
                  <button
                    v-for="r in item.rules" :key="r.name" type="button" class="tag rule-transfer-chip"
                    :disabled="busy"
                    :aria-label="translate('更改「{name}」的作用域', { name: r.name })"
                    :title="transferLabel(item.id)"
                    @click="openTransfer(item.id, r)"
                  >
                    <span>{{ r.name }} · {{ ruleLabel(r) }}</span>
                    <ArrowRightLeft :size="13" />
                  </button>
                </div>
              </td>
              <td class="table-actions-cell">
                <button
                  type="button" class="table-action-btn danger" :disabled="busy"
                  :title="item.removeLabel" :aria-label="item.removeLabel" @click="item.remove()"
                >
                  <Trash2 :size="15" />
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else class="subtle">{{ translate('暂无已保存的策略规则。') }}</p>
    </template>
  </section>
  <RuleTransferDialog v-if="transfer" v-bind="transfer" @close="transfer = undefined" />
</template>
