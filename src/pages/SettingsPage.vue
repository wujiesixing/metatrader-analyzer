<script setup lang="ts">
import { translate } from "../i18n.ts"

import { computed, ref } from 'vue'
import { Upload, Download, Trash2, Plus, Pencil, Check, Layers3 } from 'lucide-vue-next'
import AppSelect from '../components/AppSelect.vue'
import { useTradeWorkspace } from '../composables/useTradeWorkspace.ts'
import { isCurrency } from '../lib/workspaceValidation.ts'

const {
  initial,
  currency,
  account,
  money,
  compactCount,
  downloadBackup,
  restoreBackup,
  backupCount,
  savedAccounts,
  savedGroups,
  groupEligibleAccounts,
  isGroupView,
  activeGroup,
  createGroup,
  updateGroup,
  deleteGroup,
  switchAccount,
  hasActiveAccount,
  removeAccount,
  removeAllAccounts,
  archivedAccounts,
  removeAccountRules,
  ruleLabel,
  busy,
  report,
} = useTradeWorkspace()

const backupFile = ref<HTMLInputElement | null>(null)
function restoreFromInput(event: Event) {
  const input = event.currentTarget
  if (!(input instanceof HTMLInputElement)) return
  const file = input.files?.[0]
  input.value = ''
  if (file) void restoreBackup(file)
}
const clearableCount = computed(() => savedAccounts.value.filter((item) => !item.linked || item.hasData).length)
const currencyOptions = computed(() =>
  [...new Set(['USD', 'EUR', 'CNY', 'GBP', 'JPY', currency.value, report.value?.currency])]
    .filter(isCurrency)
    .map((value) => ({ value, label: value })),
)
const accountName = computed({
  get: () => account.value === '本地账户' ? '' : account.value,
  set: (name) => { account.value = name },
})

// --- 账户组新建 / 编辑状态 ---
const editingGroupId = ref('')
const groupFormName = ref('')
const groupFormMemberIds = ref<string[]>([])
const isEditingGroup = computed(() => Boolean(editingGroupId.value))

const eligibleLinked = computed(() => groupEligibleAccounts.value.filter((item) => item.linked))
const eligibleReports = computed(() => groupEligibleAccounts.value.filter((item) => !item.linked))

function toggleGroupMember(id: string) {
  if (groupFormMemberIds.value.includes(id)) {
    groupFormMemberIds.value = groupFormMemberIds.value.filter((item) => item !== id)
  } else {
    groupFormMemberIds.value = [...groupFormMemberIds.value, id]
  }
}

function startEditGroup(group: (typeof savedGroups.value)[number]) {
  editingGroupId.value = group.id
  groupFormName.value = group.name
  groupFormMemberIds.value = [...group.accountIds]
}

function cancelEditGroup() {
  editingGroupId.value = ''
  groupFormName.value = ''
  groupFormMemberIds.value = []
}

function endpointHost(address: string) {
  try {
    return new URL(address).host
  } catch {
    return address
  }
}

async function submitGroupForm() {
  const name = groupFormName.value.trim()
  if (!name || !groupFormMemberIds.value.length || busy.value) return
  if (editingGroupId.value) {
    await updateGroup(editingGroupId.value, { name, accountIds: groupFormMemberIds.value })
  } else {
    await createGroup({ name, accountIds: groupFormMemberIds.value })
  }
  cancelEditGroup()
}
</script>

<template>
  <section v-if="hasActiveAccount && !isGroupView" class="panel form-panel">
    <h2>{{ translate('账户设置') }}</h2>
    <p>
      {{ translate('起始资金由导入报告自动推算：成交账本期间起始大于 0 时用之，否则取首笔入金后的结余；仍无法推算时才使用默认值。不可手动修改。币种切换仅改变显示，不换算汇率；备份恢复会带回当时保存的起始资金。') }}
    </p>
    <div class="settings-grid">
      <label
        >{{ translate('账户名称') }}<input
          class="control-input"
          v-model="accountName"
          maxlength="40"
          :disabled="busy"
      /></label>
      <label
        >{{ translate('起始资金') }}<input
          type="text"
          readonly
          class="control-input readonly-field"
          :value="money(initial)"
          :title="money(initial)"
      /></label>
      <AppSelect
        :label="translate('账户币种')"
        v-model="currency"
        :options="currencyOptions"
        :disabled="busy"
      />
    </div>
  </section>

  <section v-else-if="isGroupView && activeGroup" class="panel form-panel">
    <h2>{{ translate('当前分组设置') }}</h2>
    <p>{{ translate('汇总数据由组内成员实时计算，删除分组不会删除成员账户及其交易历史。') }}</p>
    <div class="inline-form">
      <label>
        {{ translate('分组名称') }}
        <input
          class="control-input"
          v-model="accountName"
          maxlength="60"
          :disabled="busy"
        />
      </label>
      <button
        type="button"
        class="button danger"
        :disabled="busy"
        @click="deleteGroup(activeGroup.id)"
      >
        <Trash2 :size="14" />{{ translate('删除当前分组') }}
      </button>
    </div>
  </section>

  <section class="panel form-panel" aria-labelledby="account-groups-heading">
    <h2 id="account-groups-heading">{{ translate('账户组管理') }}</h2>
    <p>
      {{ translate('把多个连接账户或导入的历史报告归为一组以查看汇总收益、结余和跨账户相关性。同一个账户可加入多个分组；删除分组不会删除成员数据。') }}
    </p>

    <div v-if="savedGroups.length" class="table-wrap saved-data-table group-list-table">
      <table>
        <thead>
          <tr>
            <th scope="col">{{ translate('分组名称') }}</th>
            <th scope="col">{{ translate('组成员') }}</th>
            <th scope="col" class="saved-data-count">{{ translate('成员数') }}</th>
            <th scope="col" :aria-label="translate('分组操作')"></th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="group in savedGroups"
            :key="group.id"
            :class="{ editing: editingGroupId === group.id }"
          >
            <td>
              <div class="archived-account-cell">
                <button type="button" class="member-link-button" @click="switchAccount(group.id)">
                  <Layers3 :size="14" aria-hidden="true" />
                  <b>{{ group.name }}</b>
                </button>
                <span v-if="group.current" class="tag">{{ translate('当前') }}</span>
              </div>
              <div v-if="group.bridgeAddress" class="subtle saved-data-detail">
                {{ endpointHost(group.bridgeAddress) }}
              </div>
            </td>
            <td class="rule-remarks-cell">
              <div class="rule-remarks-wrap">
                <span v-for="memberName in group.memberNames" :key="memberName" class="tag rule-remark-chip">
                  {{ memberName }}
                </span>
              </div>
            </td>
            <td class="saved-data-count">{{ group.memberCount }}</td>
            <td class="rule-row-actions">
              <button
                type="button"
                class="icon-button"
                :title="translate('编辑分组')"
                :aria-label="translate('编辑分组 {name}', { name: group.name })"
                :disabled="busy"
                @click="startEditGroup(group)"
              >
                <Pencil :size="15" />
              </button>
              <button
                type="button"
                class="icon-button"
                :title="translate('删除分组')"
                :aria-label="translate('删除分组 {name}', { name: group.name })"
                :disabled="busy"
                @click="deleteGroup(group.id)"
              >
                <Trash2 :size="15" />
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <form v-if="groupEligibleAccounts.length" class="group-editor-form" @submit.prevent="submitGroupForm">
      <h3>{{ isEditingGroup ? translate('编辑分组') : translate('新建分组') }}</h3>
      <div class="inline-form">
        <label>
          {{ translate('分组名称') }}
          <input
            v-model="groupFormName"
            class="control-input"
            maxlength="60"
            :placeholder="translate('例如：实盘组合 / VPS-1')"
            :disabled="busy"
            required
          />
        </label>
        <button
          type="submit"
          class="button primary"
          :disabled="busy || !groupFormName.trim() || !groupFormMemberIds.length"
        >
          <Check v-if="isEditingGroup" :size="16" />
          <Plus v-else :size="16" />
          {{ isEditingGroup ? translate('保存分组修改') : translate('创建分组') }}
        </button>
        <button
          v-if="isEditingGroup"
          type="button"
          class="button"
          :disabled="busy"
          @click="cancelEditGroup"
        >
          {{ translate('取消编辑') }}
        </button>
      </div>

      <div class="group-member-picker">
        <template v-if="eligibleLinked.length">
          <div class="group-picker-section">{{ translate('连接账户') }}</div>
          <label
            v-for="item in eligibleLinked"
            :key="item.id"
            class="group-picker-item"
            :class="{ checked: groupFormMemberIds.includes(item.id) }"
          >
            <input
              type="checkbox"
              :checked="groupFormMemberIds.includes(item.id)"
              :disabled="busy"
              @change="toggleGroupMember(item.id)"
            />
            <span class="group-picker-info">
              <b>{{ item.name }}</b>
              <small v-if="item.detail">{{ item.detail }}</small>
            </span>
            <span class="tag">{{ item.currency }}</span>
          </label>
        </template>
        <template v-if="eligibleReports.length">
          <div class="group-picker-section">{{ translate('导入的报告') }}</div>
          <label
            v-for="item in eligibleReports"
            :key="item.id"
            class="group-picker-item"
            :class="{ checked: groupFormMemberIds.includes(item.id) }"
          >
            <input
              type="checkbox"
              :checked="groupFormMemberIds.includes(item.id)"
              :disabled="busy"
              @change="toggleGroupMember(item.id)"
            />
            <span class="group-picker-info">
              <b>{{ item.name }}</b>
              <small v-if="item.detail">{{ item.detail }}</small>
            </span>
            <span class="tag">{{ item.currency }}</span>
          </label>
        </template>
      </div>
    </form>
    <p v-else class="saved-data-empty">{{ translate('连接终端或导入历史报告后可创建分组。') }}</p>
  </section>

  <section class="panel form-panel" aria-labelledby="saved-data-heading">
    <div class="saved-data-heading">
      <h2 id="saved-data-heading">{{ translate('已保存的数据') }}</h2>
      <button
        v-if="clearableCount > 1"
        type="button"
        class="button danger"
        :disabled="busy"
        @click="removeAllAccounts"
      >
        {{ translate('清除全部数据') }}
      </button>
    </div>
    <div v-if="savedAccounts.length" class="table-wrap saved-data-table">
      <table>
        <thead>
          <tr>
            <th scope="col">{{ translate('数据名称') }}</th>
            <th scope="col" class="saved-data-count">{{ translate('交易笔数') }}</th>
            <th scope="col" :aria-label="translate('数据操作')"></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="item in savedAccounts" :key="item.id">
            <td class="saved-data-name">
              <div class="archived-account-cell">
                <b>{{ item.name }}</b>
                <span class="tag">{{ translate(item.linked ? '连接账户' : '导入的报告') }}</span>
                <span v-if="item.current" class="tag">{{ translate('当前') }}</span>
              </div>
              <div v-if="item.detail" class="subtle saved-data-detail">{{ item.detail }}</div>
            </td>
            <td class="saved-data-count" :title="item.count.toLocaleString()">{{ compactCount(item.count) }}</td>
            <td class="saved-data-action">
              <button
                type="button"
                class="button danger"
                :aria-label="translate(item.linked ? '清除 {name} 的数据' : '删除 {name}', { name: item.name })"
                :disabled="busy || (item.linked && !item.hasData)"
                @click="removeAccount(item.id)"
              >
                <Trash2 :size="14" aria-hidden="true" />{{ translate(item.linked ? '清除数据' : '删除') }}
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-else class="saved-data-empty">{{ translate('暂无已保存的数据。') }}</p>
  </section>
  <section class="panel form-panel">
    <h2>{{ translate('备份与恢复') }}</h2>
    <p>
      {{ translate('JSON 备份包含交易历史、资金流水、策略规则、账户分组和账户设置。换浏览器恢复后，桥接账户可用原配对码重新连接。') }}
    </p>
    <p>
      {{ translate('恢复时添加新条目。覆盖已有条目前会先确认。') }}
    </p>
    <div class="inline-form">
      <button type="button" class="button" :disabled="busy || !hasActiveAccount" @click="downloadBackup('current')">
        <Download :size="16" />{{ translate('备份当前数据') }}
      </button>
      <button v-if="backupCount > 1 || (!hasActiveAccount && backupCount > 0)" type="button" class="button"
        :disabled="busy" @click="downloadBackup('all')">
        <Download :size="16" />{{ translate('备份全部数据') }}
      </button>
      <button type="button" class="button" :disabled="busy" @click="backupFile?.click()">
        <Upload :size="16" />{{ translate('恢复备份') }}
      </button>
      <input ref="backupFile" hidden type="file" accept=".json" :disabled="busy" @change="restoreFromInput" />
    </div>
  </section>
  <section v-if="archivedAccounts.length" class="panel form-panel">
    <h2>{{ translate('已保存的账号规则') }}</h2>
    <p>{{ translate('按平台、券商服务器和账号保存规则，更新账户历史时继续使用。') }}</p>
    <div class="table-wrap archived-rules-table">
      <table>
        <thead>
          <tr>
            <th>{{ translate('账号') }}</th>
            <th>{{ translate('规则数') }}</th>
            <th>{{ translate('规则明细') }}</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="a in archivedAccounts" :key="a.id">
            <td>
              <div class="archived-account-cell">
                <b>{{ a.label }}</b>
                <span v-if="a.current" class="tag">{{ translate('当前') }}</span>
              </div>
            </td>
            <td>{{ a.rules.length }}</td>
            <td class="archived-rules-detail">
              <div class="rule-remarks-wrap">
                <span v-for="r in a.rules" :key="r.name" class="tag">{{ r.name }} · {{ ruleLabel(r) }}</span>
              </div>
            </td>
            <td class="archived-rules-actions">
              <button
                type="button"
                class="button danger"
                :title="translate('删除该账号规则')"
                :aria-label="translate('删除该账号规则')"
                :disabled="busy"
                @click="removeAccountRules(a.id)"
              >
                <Trash2 :size="14" />
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
  <details class="panel form-panel methodology">
    <summary>{{ translate('统计口径') }}</summary>
    <p>
      {{ translate('净盈亏由利润、手续费、库存费和费用相加得到。最大回撤按已平仓盈亏累计曲线计算。夏普用日收益率均值除以总体标准差，按 √252 年化。') }}
    </p>
    <p>
      {{ translate('日期区间收益按期初余额计算，出入金从收益中剔除。账户净值来自报告快照。按品种或策略筛选时，曲线按所选已平仓交易累计。') }}
    </p>
  </details>
</template>

<style scoped>
.saved-data-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
  margin-bottom: 12px;
}
.saved-data-heading h2,
.saved-data-empty {
  margin-bottom: 0;
}
.saved-data-table {
  border: 1px solid var(--border);
  border-radius: 7px;
}
.saved-data-table th,
.saved-data-table td {
  padding: 9px 12px;
}
.saved-data-table th {
  border-top: 0;
}
.saved-data-table tbody tr:last-child td {
  border-bottom: 0;
}
.saved-data-name {
  width: 100%;
  white-space: normal;
  overflow-wrap: anywhere;
}
.saved-data-detail {
  margin-top: 3px;
}
.saved-data-count,
.saved-data-action {
  text-align: right;
}
.saved-data-action .button {
  padding: 6px 9px;
}
.saved-data-empty {
  color: var(--muted);
}
.group-list-table {
  margin-top: 12px;
  margin-bottom: 16px;
}
.group-editor-form {
  margin-top: 14px;
  padding-top: 14px;
  border-top: 1px solid var(--border);
}
.group-editor-form h3 {
  margin: 0 0 10px;
  font-size: 13px;
  font-weight: 600;
}
.group-member-picker {
  display: grid;
  gap: 6px;
  margin-top: 12px;
  max-height: 280px;
  overflow-y: auto;
  padding: 8px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--control-bg);
}
.group-picker-section {
  font-size: 11px;
  font-weight: 600;
  color: var(--muted);
  padding: 4px 6px 2px;
}
.group-picker-item {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 10px;
  padding: 7px 9px;
  border-radius: 6px;
  border: 1px solid transparent;
  cursor: pointer;
  color: inherit;
}
.group-picker-item:hover {
  background: rgba(255, 255, 255, 0.04);
}
.group-picker-item.checked {
  background: rgba(129, 228, 201, 0.09);
  border-color: rgba(129, 228, 201, 0.3);
}
.group-picker-info {
  display: grid;
  flex: 1 1 auto;
  min-width: 0;
  gap: 2px;
}
.group-picker-info b,
.group-picker-info small {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
