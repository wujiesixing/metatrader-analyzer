<script setup lang="ts">
import { translate } from "../i18n.ts"

import { computed, ref } from 'vue'
import {
  Layers3,
  ChevronRight,
  X,
  Plus,
  LayoutGrid,
  List,
  Pencil,
  Check,
  RefreshCw,
} from 'lucide-vue-next'
import CommentPrefixPicker from '../components/CommentPrefixPicker.vue'
import { useTradeWorkspace } from '../composables/useTradeWorkspace.ts'

const {
  rules,
  ruleName,
  rulePrefixes,
  editingRuleName,
  isGroupView,
  groupAggregation,
  switchAccount,
  canRefreshTerminal,
  busy,
  refreshingTerminal,
  hasNewActivity,
  refreshTerminal,
  money,
  signed,
  fmt,
  pct,
  compactSigned,
  compactMoney,
  compactNum,
  compactPct,
  compactCount,
  strategyStats,
  addRule,
  viewStrategy,
  startEditRule,
  cancelEditRule,
  removeRule,
  claimedComments,
} = useTradeWorkspace()

const viewMode = ref<'cards' | 'list'>('cards')

const excludeComments = computed(() =>
  claimedComments(editingRuleName.value || ''),
)

const isEditing = computed(() => !!editingRuleName.value)
const refreshLabel = computed(() =>
  isGroupView.value ? translate('刷新组内历史') : translate('刷新交易历史'),
)
</script>

<template>
  <section class="panel form-panel">
    <h2>
      {{
        isGroupView
          ? (isEditing ? translate('编辑分组策略规则') : translate('添加分组策略规则'))
          : (isEditing ? translate('编辑策略规则') : translate('添加策略规则'))
      }}
    </h2>
    <p>
      {{
        isGroupView
          ? translate('分组规则优先于成员账户自身规则，且仅在当前分组视图生效。规则按保存顺序匹配。')
          : translate('选取开仓备注来归类策略。规则按保存顺序匹配。')
      }}
    </p>
    <form class="inline-form" @submit.prevent="addRule">
      <label
        >{{ translate('策略名称') }}<input
          v-model="ruleName"
          :placeholder="translate('例如：黄金区间突破')"
          required
      /></label>
      <CommentPrefixPicker
        v-model="rulePrefixes"
        :exclude="excludeComments"
      />
      <button
        class="button primary"
        type="submit"
        :disabled="!ruleName.trim() || !rulePrefixes.length"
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
    <div v-if="rules.length" class="table-wrap rule-table-wrap">
      <table class="rule-check-table">
        <thead>
          <tr>
            <th>{{ translate('策略名称') }}</th>
            <th>{{ translate('备注条数') }}</th>
            <th>{{ translate('备注明细') }}</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="r in rules"
            :key="'row-' + r.name"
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
            <td class="rule-row-actions">
              <button
                type="button"
                class="icon-button"
                :title="translate('编辑')"
                :aria-label="translate('编辑规则')"
                @click="startEditRule(r)"
              >
                <Pencil :size="15" />
              </button>
              <button
                type="button"
                class="icon-button"
                :title="translate('删除')"
                :aria-label="translate('删除规则')"
                @click="removeRule(r.name)"
              >
                <X :size="15" />
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <div v-if="isGroupView && groupAggregation?.memberSummaries.length" class="group-member-links-row">
      <span class="subtle">{{ translate('切换编辑成员账户规则：') }}</span>
      <div class="group-member-chips">
        <button
          v-for="member in groupAggregation.memberSummaries"
          :key="member.id"
          type="button"
          class="button compact-button"
          @click="switchAccount(member.id)"
        >
          {{ member.name }}<ChevronRight :size="14" />
        </button>
      </div>
    </div>
  </section>

  <div class="results-toolbar">
    <span class="results-count" :title="translate('{count} 个策略', { count: strategyStats.length })"
      >{{ translate('{count} 个策略', { count: compactCount(strategyStats.length) }) }}</span
    >
    <div class="toolbar-right-actions">
      <button
        v-if="canRefreshTerminal"
        type="button"
        class="button compact-button refresh-history-button"
        :class="{ 'has-new-activity': hasNewActivity }"
        :disabled="busy || refreshingTerminal"
        :title="hasNewActivity ? translate('检测到账户结余或成交变动，点击同步最新交易历史') : undefined"
        @click="refreshTerminal()"
      >
        <RefreshCw :size="14" :class="{ spin: refreshingTerminal }" />{{ refreshLabel }}
        <span v-if="hasNewActivity" class="activity-dot" :aria-label="translate('有新交易')" />
      </button>
      <div class="view-toggle" role="group" :aria-label="translate('视图切换')">
        <button
          type="button"
          class="view-toggle-btn"
          :class="{ active: viewMode === 'cards' }"
          :aria-pressed="viewMode === 'cards'"
          :title="translate('卡片视图')"
          :aria-label="translate('卡片视图')"
          @click="viewMode = 'cards'"
        >
          <LayoutGrid :size="16" />
        </button>
        <button
          type="button"
          class="view-toggle-btn"
          :class="{ active: viewMode === 'list' }"
          :aria-pressed="viewMode === 'list'"
          :title="translate('列表视图')"
          :aria-label="translate('列表视图')"
          @click="viewMode = 'list'"
        >
          <List :size="16" />
        </button>
      </div>
    </div>
  </div>

  <div v-if="viewMode === 'cards'" class="strategy-cards">
    <section
      class="panel strategy-card"
      v-for="s in strategyStats"
      :key="s.name"
    >
      <div class="panel-title">
        <h2><Layers3 :size="18" />{{ s.name === '未分配' ? translate(s.name) : s.name }}</h2>
        <span class="tag" :title="translate('{count} 笔', { count: s.count })"
          >{{ translate('{count} 笔', { count: compactCount(s.count) }) }}</span
        >
      </div>
      <strong :class="s.net >= 0 ? 'positive' : 'negative'" :title="signed(s.net)">{{
        compactSigned(s.net)
      }}</strong>
      <div class="strategy-metrics">
        <span
          >{{ translate('胜率') }}<b :title="pct(s.winRate)">{{ compactPct(s.winRate) }}</b></span
        ><span
          >{{ translate('盈利因子') }}<b :title="fmt(s.factor)">{{ compactNum(s.factor) }}</b></span
        ><span
          >{{ translate('最大回撤') }}<b :title="money(s.dd)">{{ compactMoney(s.dd) }}</b></span
        >
      </div>
      <button class="button full" @click="viewStrategy(s.name)">
        {{ translate('查看策略分析') }}<ChevronRight :size="14" />
      </button>
    </section>
  </div>

  <section v-else class="panel strategy-list-panel">
    <div class="table-wrap">
      <table class="strategy-list-table">
        <thead>
          <tr>
            <th>{{ translate('策略') }}</th>
            <th>{{ translate('笔数') }}</th>
            <th>{{ translate('净盈亏') }}</th>
            <th>{{ translate('胜率') }}</th>
            <th>{{ translate('盈利因子') }}</th>
            <th>{{ translate('最大回撤') }}</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="s in strategyStats" :key="s.name">
            <td>
              <b class="strategy-list-name"
                ><Layers3 :size="14" />{{ s.name === '未分配' ? translate(s.name) : s.name }}</b
              >
            </td>
            <td>{{ s.count }}</td>
            <td :class="s.net >= 0 ? 'positive' : 'negative'">
              {{ signed(s.net) }}
            </td>
            <td>{{ pct(s.winRate) }}</td>
            <td>{{ fmt(s.factor) }}</td>
            <td>{{ money(s.dd) }}</td>
            <td>
              <button class="button" @click="viewStrategy(s.name)">
                {{ translate('查看分析') }}<ChevronRight :size="14" />
              </button>
            </td>
          </tr>
          <tr v-if="!strategyStats.length">
            <td colspan="7" class="empty">{{ translate('暂无策略数据，请先导入交易报告。') }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
