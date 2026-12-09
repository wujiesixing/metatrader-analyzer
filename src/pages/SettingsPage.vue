<script setup lang="ts">
import { translate } from "../i18n.ts"

import { computed, ref } from 'vue'
import { Upload, Download, Trash2 } from 'lucide-vue-next'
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
</script>

<template>
  <section v-if="hasActiveAccount" class="panel form-panel">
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
      {{ translate('JSON 备份包含交易历史、资金流水、策略规则和账户设置。换浏览器恢复后，桥接账户可用原配对码重新连接。') }}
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
</style>
