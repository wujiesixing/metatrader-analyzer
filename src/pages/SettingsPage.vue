<script setup lang="ts">
import { translate } from "../i18n.ts"

import { computed, ref } from 'vue'
import { Upload, Download, Trash2, Plus, Pencil, Check, Layers3 } from 'lucide-vue-next'
import AppSelect from '../components/AppSelect.vue'
import {
  minAccountRefreshSeconds,
  minHistoryRefreshMinutes,
  useTradeWorkspace,
} from '../composables/useTradeWorkspace.ts'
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
  archivedGroups,
  removeAccountRules,
  removeGroupRules,
  ruleLabel,
  bridgeUpdateNoticeEnabled,
  accountRefreshSeconds,
  historyRefreshMinutes,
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

// --- 数据与分组统一面板：新建 / 编辑分组模式（直接在同一张数据表上勾选，无重复列表、无内部滚动条） ---
const groupEditorMode = ref<'idle' | 'create' | 'edit'>('idle')
const editingGroupId = ref('')
const groupFormName = ref('')
const groupFormMemberIds = ref<string[]>([])
const isSelectingGroup = computed(() => groupEditorMode.value !== 'idle')
const hasArchivedRules = computed(() => archivedGroups.value.length > 0 || archivedAccounts.value.length > 0)

function startCreateGroup() {
  groupEditorMode.value = 'create'
  editingGroupId.value = ''
  groupFormName.value = ''
  groupFormMemberIds.value = []
}

function startEditGroup(group: (typeof savedGroups.value)[number]) {
  groupEditorMode.value = 'edit'
  editingGroupId.value = group.id
  groupFormName.value = group.name
  groupFormMemberIds.value = [...group.accountIds]
}

function cancelGroupEditor() {
  groupEditorMode.value = 'idle'
  editingGroupId.value = ''
  groupFormName.value = ''
  groupFormMemberIds.value = []
}

function toggleGroupMember(id: string, joinable: boolean) {
  if (!joinable) return
  if (groupFormMemberIds.value.includes(id)) {
    groupFormMemberIds.value = groupFormMemberIds.value.filter((item) => item !== id)
  } else {
    groupFormMemberIds.value = [...groupFormMemberIds.value, id]
  }
}

async function submitGroupForm() {
  const name = groupFormName.value.trim()
  if (!name || !groupFormMemberIds.value.length || busy.value) return
  if (groupEditorMode.value === 'edit' && editingGroupId.value) {
    await updateGroup(editingGroupId.value, { name, accountIds: groupFormMemberIds.value })
  } else {
    await createGroup({ name, accountIds: groupFormMemberIds.value })
  }
  cancelGroupEditor()
}

function endpointHost(address: string) {
  try {
    return new URL(address).host
  } catch {
    return address
  }
}

function changeAccountRefreshSeconds(event: Event) {
  const input = event.currentTarget as HTMLInputElement
  const parsed = Math.floor(input.valueAsNumber)
  const next = Number.isFinite(parsed) && parsed >= minAccountRefreshSeconds
    ? parsed
    : accountRefreshSeconds.value
  accountRefreshSeconds.value = next
  input.value = String(next)
}

function changeHistoryRefreshMinutes(event: Event) {
  const input = event.currentTarget as HTMLInputElement
  const parsed = Math.floor(input.valueAsNumber)
  const next = Number.isFinite(parsed) && parsed >= minHistoryRefreshMinutes
    ? parsed
    : historyRefreshMinutes.value
  historyRefreshMinutes.value = next
  input.value = String(next)
}

function commitNumberInput(event: KeyboardEvent) {
  (event.currentTarget as HTMLInputElement).blur()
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

  <section class="panel form-panel" aria-labelledby="saved-data-heading">
    <div class="saved-data-heading">
      <div>
        <h2 id="saved-data-heading">{{ translate('数据与分组') }}</h2>
        <p class="panel-lead">
          {{ translate('同一个账户可加入多个分组，也支持把导入的普通历史报告编入分组；删除分组不会删除成员数据。') }}
        </p>
      </div>
      <div class="saved-data-header-actions">
        <button
          v-if="groupEligibleAccounts.length && !isSelectingGroup"
          type="button"
          class="button primary"
          :disabled="busy"
          @click="startCreateGroup"
        >
          <Plus :size="15" />{{ translate('新建分组') }}
        </button>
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
    </div>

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

    <form v-if="isSelectingGroup" class="group-inline-bar" @submit.prevent="submitGroupForm">
      <div class="group-inline-bar-head">
        <strong>{{ groupEditorMode === 'edit' ? translate('编辑分组') : translate('新建分组') }}</strong>
        <span class="subtle">{{ translate('请在下方数据列表中勾选成员（已选 {count} 项）', { count: groupFormMemberIds.length }) }}</span>
      </div>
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
          <Check :size="15" />
          {{ groupEditorMode === 'edit' ? translate('保存分组修改') : translate('创建分组') }}
        </button>
        <button
          type="button"
          class="button"
          :disabled="busy"
          @click="cancelGroupEditor"
        >
          {{ translate('取消') }}
        </button>
      </div>
    </form>

    <div v-if="savedAccounts.length" class="table-wrap saved-data-table">
      <table>
        <thead>
          <tr>
            <th v-if="isSelectingGroup" scope="col" class="select-col">{{ translate('选入') }}</th>
            <th scope="col">{{ translate('数据名称') }}</th>
            <th scope="col">{{ translate('币种') }}</th>
            <th scope="col" class="saved-data-count">{{ translate('交易笔数') }}</th>
            <th scope="col" :aria-label="translate('数据操作')"></th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="item in savedAccounts"
            :key="item.id"
            :class="{
              'selectable-row': isSelectingGroup && item.joinable,
              'selected-member-row': isSelectingGroup && groupFormMemberIds.includes(item.id),
              'non-joinable-row': isSelectingGroup && !item.joinable,
            }"
            @click="isSelectingGroup && item.joinable ? toggleGroupMember(item.id, item.joinable) : undefined"
          >
            <td v-if="isSelectingGroup" class="select-col" @click.stop>
              <input
                type="checkbox"
                :checked="groupFormMemberIds.includes(item.id)"
                :disabled="busy || !item.joinable"
                :aria-label="translate('勾选 {name}', { name: item.name })"
                @change="toggleGroupMember(item.id, item.joinable)"
              />
            </td>
            <td class="saved-data-name">
              <div class="archived-account-cell">
                <b>{{ item.name }}</b>
                <span class="tag">{{ translate(item.linked ? '连接账户' : '导入的报告') }}</span>
                <span v-if="item.backtest" class="tag">{{ item.backtest }}</span>
                <span v-if="item.current" class="tag">{{ translate('当前') }}</span>
                <span v-for="gName in item.groupNames" :key="gName" class="tag group-badge">
                  {{ gName }}
                </span>
              </div>
              <div v-if="item.detail" class="subtle saved-data-detail">{{ item.detail }}</div>
            </td>
            <td>{{ item.currency }}</td>
            <td class="saved-data-count" :title="item.count.toLocaleString()">{{ compactCount(item.count) }}</td>
            <td class="saved-data-action" @click.stop>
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
    <h2>{{ translate('自动更新与提醒') }}</h2>
    <p>{{ translate('自动更新仅在标签页可见且已连接终端时生效，导入的报告不参与更新。') }}</p>
    <div class="settings-grid refresh-settings-grid">
      <label>
        {{ translate('账户数据更新间隔（秒，最小 30）') }}
        <input
          class="control-input"
          type="number"
          inputmode="numeric"
          :min="minAccountRefreshSeconds"
          step="1"
          :value="accountRefreshSeconds"
          @change="changeAccountRefreshSeconds"
          @keydown.enter.prevent="commitNumberInput"
        />
      </label>
      <label>
        {{ translate('交易历史数据更新间隔（分钟，最小 1）') }}
        <input
          class="control-input"
          type="number"
          inputmode="numeric"
          :min="minHistoryRefreshMinutes"
          step="1"
          :value="historyRefreshMinutes"
          @change="changeHistoryRefreshMinutes"
          @keydown.enter.prevent="commitNumberInput"
        />
      </label>
    </div>
    <label class="settings-toggle-row">
      <input type="checkbox" v-model="bridgeUpdateNoticeEnabled" />
      <span>{{ translate('桥接程序版本不是最新时，在网页顶部提醒更新') }}</span>
    </label>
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

  <section v-if="hasArchivedRules" class="panel form-panel">
    <h2>{{ translate('已保存的策略规则') }}</h2>
    <p>{{ translate('按分组或平台、券商服务器与账号保存规则，更新账户历史时继续使用。') }}</p>
    <div class="table-wrap archived-rules-table">
      <table>
        <thead>
          <tr>
            <th>{{ translate('分组 / 账号') }}</th>
            <th>{{ translate('规则数') }}</th>
            <th>{{ translate('规则明细') }}</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="g in archivedGroups" :key="g.id">
            <td>
              <div class="archived-account-cell">
                <b>{{ g.label }}</b>
                <span class="tag">{{ translate('账户组') }}</span>
                <span v-if="g.current" class="tag">{{ translate('当前') }}</span>
              </div>
            </td>
            <td>{{ g.rules.length }}</td>
            <td class="archived-rules-detail">
              <div class="rule-remarks-wrap">
                <span v-for="r in g.rules" :key="r.name" class="tag">{{ r.name }} · {{ ruleLabel(r) }}</span>
              </div>
            </td>
            <td class="archived-rules-actions">
              <button
                type="button"
                class="button danger"
                :title="translate('删除该分组规则')"
                :aria-label="translate('删除该分组规则')"
                :disabled="busy"
                @click="removeGroupRules(g.id)"
              >
                <Trash2 :size="14" />
              </button>
            </td>
          </tr>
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
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px 16px;
  margin-bottom: 14px;
}
.saved-data-heading h2,
.saved-data-empty {
  margin-bottom: 0;
}
.panel-lead {
  margin-top: 4px;
}
.saved-data-header-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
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
  min-width: 200px;
  white-space: normal;
  overflow-wrap: break-word;
}
.saved-data-name b {
  white-space: nowrap;
}
.saved-data-detail {
  margin-top: 3px;
  overflow-wrap: break-word;
}
.saved-data-count,
.saved-data-action {
  text-align: right;
  white-space: nowrap;
}
.saved-data-action .button {
  padding: 6px 9px;
}
.saved-data-empty {
  color: var(--muted);
}
.group-list-table {
  margin-bottom: 14px;
}
.group-list-table td:first-child {
  white-space: nowrap;
}
.group-list-table .rule-remarks-cell {
  min-width: 220px;
  white-space: normal;
}
.group-inline-bar {
  margin-bottom: 14px;
  padding: 12px 14px;
  border-radius: 8px;
  border: 1px solid rgba(129, 228, 201, 0.32);
  background: rgba(129, 228, 201, 0.06);
}
.group-inline-bar-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 12px;
  margin-bottom: 10px;
}
.select-col {
  width: 48px;
  text-align: center;
  white-space: nowrap;
}
.selectable-row {
  cursor: pointer;
}
.selected-member-row {
  background: rgba(129, 228, 201, 0.08);
}
.non-joinable-row {
  opacity: 0.55;
}
.group-badge {
  background: rgba(118, 152, 255, 0.14);
  border-color: rgba(118, 152, 255, 0.3);
  color: #9cb6ff;
}
@media (max-width: 720px) {
  .saved-data-table table,
  .saved-data-table tbody {
    display: block;
    width: 100%;
  }
  .saved-data-table thead {
    display: none;
  }
  .saved-data-table tbody tr {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 12px;
    padding: 12px;
    border-bottom: 1px solid var(--border);
  }
  .saved-data-table tbody tr:last-child {
    border-bottom: 0;
  }
  .saved-data-table tbody td {
    display: block;
    border: 0;
    padding: 0;
    min-width: 0;
  }
  .saved-data-table .select-col {
    width: auto;
    flex: 0 0 auto;
  }
  .saved-data-table .saved-data-name {
    flex: 1 1 calc(100% - 36px);
    min-width: 0;
  }
  .saved-data-table .saved-data-count {
    text-align: left;
    color: var(--muted);
  }
  .saved-data-table .saved-data-action {
    margin-left: auto;
  }
  .group-list-table tbody td:first-child {
    flex: 1 1 auto;
  }
  .group-list-table .rule-remarks-cell {
    order: 4;
    flex: 1 1 100%;
    min-width: 0;
  }
  .group-list-table .saved-data-count {
    order: 2;
  }
  .group-list-table .rule-row-actions {
    order: 3;
    margin-left: auto;
  }
}
</style>
