<script setup lang="ts">
import { translate } from "../i18n.ts"

import { computed, ref, watch } from 'vue'
import { Upload, Download, Trash2, Plus, Pencil, Check, Layers3, RefreshCw, Eraser } from 'lucide-vue-next'
import AppSelect from '../components/AppSelect.vue'
import CompactValue from '../components/CompactValue.vue'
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
  count,
  compactCount,
  downloadBackup,
  restoreBackup,
  backupCount,
  savedAccounts,
  settingsGroups: savedGroups,
  groupEligibleAccounts,
  isGroupView,
  activeGroup,
  refreshGroupMembers,
  updatingGroupId,
  createGroup,
  updateGroup,
  deleteGroup,
  switchAccount,
  hasActiveAccount,
  removeAccount,
  removeAllAccounts,
  bridgeUpdateNoticeEnabled,
  accountAutoRefreshEnabled,
  historyAutoRefreshEnabled,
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
const clearableCount = computed(() => savedAccounts.value.filter((item) => item.action !== 'forget').length)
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

function startCreateGroup() {
  groupEditorMode.value = 'create'
  editingGroupId.value = ''
  groupFormName.value = ''
  groupFormMemberIds.value = []
}

function startEditGroup(group: (typeof savedGroups.value)[number]) {
  if (group.bridgeAddress) return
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

watch([savedGroups, groupEligibleAccounts], ([groups, accounts]) => {
  if (!isSelectingGroup.value) return
  if (!accounts.length || (editingGroupId.value && !groups.some((group) => group.id === editingGroupId.value && !group.bridgeAddress))) {
    cancelGroupEditor()
    return
  }
  const valid = new Set(accounts.map(({ id }) => id))
  groupFormMemberIds.value = groupFormMemberIds.value.filter((id) => valid.has(id))
})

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

  <section v-else-if="isGroupView && activeGroup && !activeGroup.bridgeAddress" class="panel form-panel">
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
          {{ translate('自动组随账户刷新同步成员，也可手动更新。手动组可自由组合账户和报告。') }}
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
          <Trash2 :size="14" />{{ translate('清除全部数据') }}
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
                <button v-if="group.memberCount" type="button" class="member-link-button" @click="switchAccount(group.id)">
                  <Layers3 :size="14" aria-hidden="true" />
                  <b>{{ group.name }}</b>
                </button>
                <b v-else>{{ group.name }}</b>
                <span class="tag">{{ translate(group.bridgeAddress ? '自动组' : '手动组') }}</span>
                <span v-if="group.current" class="tag">{{ translate('当前') }}</span>
              </div>
              <div v-if="group.bridgeAddress" class="subtle saved-data-detail">
                {{ endpointHost(group.bridgeAddress) }}
              </div>
            </td>
            <td class="rule-remarks-cell">
              <div class="rule-remarks-wrap">
                <span v-for="(memberName, index) in group.memberNames" :key="group.accountIds[index]" class="tag rule-remark-chip">
                  {{ memberName }}
                </span>
              </div>
            </td>
            <td class="saved-data-count">{{ group.memberCount }}</td>
            <td class="table-actions-cell">
              <div v-if="group.bridgeAddress" class="table-actions-group">
                <button
                  type="button"
                  class="table-action-btn update-members"
                  :aria-label="translate('更新 {host} 的成员', { host: endpointHost(group.bridgeAddress) })"
                  :aria-busy="updatingGroupId === group.id"
                  :disabled="busy"
                  @click="refreshGroupMembers(group.id)"
                >
                  <RefreshCw :size="14" :class="{ spin: updatingGroupId === group.id }" aria-hidden="true" />
                  {{ translate('更新成员') }}
                </button>
              </div>
              <div v-else class="table-actions-group">
                <button
                  type="button"
                  class="table-action-btn"
                  :title="translate('编辑分组')"
                  :aria-label="translate('编辑分组 {name}', { name: group.name })"
                  :disabled="busy"
                  @click="startEditGroup(group)"
                >
                  <Pencil :size="15" />
                </button>
                <button
                  type="button"
                  class="table-action-btn danger"
                  :title="translate('删除分组')"
                  :aria-label="translate('删除分组 {name}', { name: group.name })"
                  :disabled="busy"
                  @click="deleteGroup(group.id)"
                >
                  <Trash2 :size="15" />
                </button>
              </div>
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
                <span v-if="!item.detached" class="tag">{{ translate(item.linked ? '连接账户' : '导入的报告') }}</span>
                <span v-if="item.backtest" class="tag">{{ item.backtest }}</span>
                <span v-if="item.current" class="tag">{{ translate('当前') }}</span>
                <span v-for="gName in item.groupNames" :key="gName" class="tag group-badge">
                  {{ gName }}
                </span>
              </div>
              <div v-if="item.detail" class="subtle saved-data-detail">{{ item.detail }}</div>
            </td>
            <td>{{ item.currency }}</td>
            <td class="saved-data-count">
              <CompactValue :compact="compactCount(item.count)" :full="count(item.count)" />
            </td>
            <td class="table-actions-cell" @click.stop>
              <div class="table-actions-group">
                <button
                  type="button"
                  class="table-action-btn danger"
                  :title="translate(item.action === 'clear' ? '清除数据' : item.action === 'forget' ? '移除本地记录' : '删除')"
                  :aria-label="translate(item.action === 'clear' ? '清除 {name} 的数据' : item.action === 'forget' ? '移除 {name} 的本地记录' : '删除 {name}', { name: item.name })"
                  :disabled="busy"
                  @click="removeAccount(item.id)"
                >
                  <Eraser v-if="item.action === 'clear'" :size="15" aria-hidden="true" />
                  <Trash2 v-else :size="15" aria-hidden="true" />
                </button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-else class="saved-data-empty">{{ translate('暂无已保存的数据。') }}</p>
  </section>

  <section class="panel form-panel">
    <h2>{{ translate('自动更新与提醒') }}</h2>
    <p>{{ translate('自动更新仅在标签页可见且已连接终端时生效，导入的报告不参与更新。关闭后仍可在顶部手动点击更新。') }}</p>
    <div class="auto-refresh-list">
      <div class="setting-row">
        <div class="setting-row-info">
          <span class="setting-row-title">{{ translate('自动更新账户数据') }}</span>
          <span class="setting-row-desc">{{ translate('定时检查在线状态、余额与净值（最小 30 秒）') }}</span>
        </div>
        <div class="setting-row-controls">
          <label class="interval-field" :class="{ disabled: !accountAutoRefreshEnabled }">
            <span>{{ translate('每') }}</span>
            <input
              class="control-input compact-number-input"
              type="number"
              inputmode="numeric"
              :min="minAccountRefreshSeconds"
              step="1"
              :disabled="!accountAutoRefreshEnabled"
              :aria-label="translate('账户数据更新间隔（秒，最小 30）')"
              :value="accountRefreshSeconds"
              @change="changeAccountRefreshSeconds"
              @keydown.enter.prevent="commitNumberInput"
            />
            <span class="interval-unit">{{ translate('秒') }}</span>
          </label>
          <button
            type="button"
            role="switch"
            class="switch-control"
            :aria-checked="accountAutoRefreshEnabled"
            :aria-label="translate('自动更新账户数据')"
            :title="translate('自动更新账户数据')"
            @click="accountAutoRefreshEnabled = !accountAutoRefreshEnabled"
          >
            <span class="switch-track" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div class="setting-row">
        <div class="setting-row-info">
          <span class="setting-row-title">{{ translate('自动更新交易历史数据') }}</span>
          <span class="setting-row-desc">{{ translate('定时增量同步已平仓交易记录（最小 1 分钟）') }}</span>
        </div>
        <div class="setting-row-controls">
          <label class="interval-field" :class="{ disabled: !historyAutoRefreshEnabled }">
            <span>{{ translate('每') }}</span>
            <input
              class="control-input compact-number-input"
              type="number"
              inputmode="numeric"
              :min="minHistoryRefreshMinutes"
              step="1"
              :disabled="!historyAutoRefreshEnabled"
              :aria-label="translate('交易历史数据更新间隔（分钟，最小 1）')"
              :value="historyRefreshMinutes"
              @change="changeHistoryRefreshMinutes"
              @keydown.enter.prevent="commitNumberInput"
            />
            <span class="interval-unit">{{ translate('分钟') }}</span>
          </label>
          <button
            type="button"
            role="switch"
            class="switch-control"
            :aria-checked="historyAutoRefreshEnabled"
            :aria-label="translate('自动更新交易历史数据')"
            :title="translate('自动更新交易历史数据')"
            @click="historyAutoRefreshEnabled = !historyAutoRefreshEnabled"
          >
            <span class="switch-track" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div class="setting-row">
        <div class="setting-row-info">
          <span class="setting-row-title">{{ translate('桥接程序版本更新提醒') }}</span>
          <span class="setting-row-desc">{{ translate('桥接程序版本不是最新时，在网页顶部提醒更新') }}</span>
        </div>
        <div class="setting-row-controls">
          <button
            type="button"
            role="switch"
            class="switch-control"
            :aria-checked="bridgeUpdateNoticeEnabled"
            :aria-label="translate('桥接程序版本不是最新时，在网页顶部提醒更新')"
            :title="translate('桥接程序版本更新提醒')"
            @click="bridgeUpdateNoticeEnabled = !bridgeUpdateNoticeEnabled"
          >
            <span class="switch-track" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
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
  margin-bottom: 0;
}
.saved-data-header-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.saved-data-name {
  white-space: nowrap;
}
.saved-data-name .archived-account-cell {
  flex-wrap: nowrap;
}
.saved-data-detail {
  margin-top: 3px;
  white-space: nowrap;
}
.saved-data-count {
  text-align: right;
  white-space: nowrap;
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
.group-list-table td:first-child .archived-account-cell {
  flex-wrap: nowrap;
}
.group-list-table .rule-remarks-cell {
  min-width: 340px;
  white-space: normal;
}
.group-list-table .rule-remarks-wrap {
  min-width: 320px;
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
</style>
