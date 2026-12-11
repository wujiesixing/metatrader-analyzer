<script setup lang="ts">
import { translate } from "../../i18n.ts"

import { nextTick, ref } from 'vue'
import { CalendarRange } from 'lucide-vue-next'
import CompactValue from '../CompactValue.vue'
import type { PnlHeatCell, PnlHeatmap } from '../../lib/analytics/statistics.ts'
import { useTradeWorkspace } from '../../composables/useTradeWorkspace.ts'

defineProps<{
  data: PnlHeatmap
}>()
const { signed, narrowSigned, pct, compactSigned, compactPct } = useTradeWorkspace()

const monthLabels = [
  '一月',
  '二月',
  '三月',
  '四月',
  '五月',
  '六月',
  '七月',
  '八月',
  '九月',
  '十月',
  '十一月',
  '十二月',
]

const tip = ref<{
  x: number
  y: number
  title: string
  amount: string
  pct: string
  trades: string
} | null>(null)
const tipElement = ref<HTMLDivElement | null>(null)

function tone(profit: number | null, rate: number | null) {
  const v = profit ?? (rate !== null ? rate : null)
  if (v === null || v === 0) return 'empty'
  return v > 0 ? 'positive' : 'negative'
}

function pctText(rate: number | null, compact = false) {
  if (rate === null) return ''
  const p = Math.round(rate * 10000) / 100
  return (p > 0 ? '+' : '') + (compact ? compactPct(p) : pct(p))
}

function showTip(
  e: MouseEvent,
  title: string,
  profit: number | null,
  rate: number | null,
  trades: number,
) {
  if (profit === null && rate === null && trades === 0) {
    tip.value = null
    return
  }
  tip.value = {
    x: e.clientX + 12,
    y: e.clientY + 12,
    title,
    amount: profit === null ? '—' : signed(profit),
    pct: rate === null ? '—' : pctText(rate),
    trades: translate('{count} 笔', { count: trades }),
  }
  const shown = tip.value
  void nextTick(() => {
    if (tip.value === shown) moveTip(e)
  })
}

function tipPosition(pointer: number, size: number, viewport: number) {
  const gap = 12
  return pointer + gap + size <= viewport - gap
    ? pointer + gap
    : Math.max(gap, pointer - gap - size)
}

function moveTip(e: MouseEvent) {
  if (!tip.value || !tipElement.value) return
  const { clientWidth, clientHeight } = document.documentElement
  tip.value.x = tipPosition(e.clientX, tipElement.value.offsetWidth, clientWidth)
  tip.value.y = tipPosition(e.clientY, tipElement.value.offsetHeight, clientHeight)
}

function hideTip() {
  tip.value = null
}

function cellTitle(year: number, cell: PnlHeatCell) {
  return translate('{year} 年 {month}', { year, month: translate(monthLabels[cell.month - 1]) })
}

function hasData(cell: PnlHeatCell) {
  return cell.profit !== null || cell.returnRate !== null
}
</script>

<template>
  <section class="panel monthly-table pnl-heat-panel">
    <div class="panel-title">
      <h2><CalendarRange :size="17" />{{ translate('每月盈亏') }}</h2>
      <span class="subtle">{{ translate('已平仓利润 · 时间加权收益率') }}</span>
    </div>
    <div class="month-matrix-wrap">
      <table class="pnl-heat">
        <thead>
          <tr>
            <th class="heat-year">{{ translate('年份') }}</th>
            <th v-for="label in monthLabels" :key="label">{{ translate(label) }}</th>
            <th>{{ translate('总计') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in data.years" :key="row.year">
            <th class="heat-year">{{ row.year }}</th>
            <td
              v-for="cell in row.months"
              :key="cell.month"
              :class="['heat-cell', tone(cell.profit, cell.returnRate)]"
              @mouseenter="
                showTip(
                  $event,
                  cellTitle(row.year, cell),
                  cell.profit,
                  cell.returnRate,
                  cell.trades,
                )
              "
              @mousemove="moveTip"
              @mouseleave="hideTip"
            >
              <template v-if="hasData(cell)">
                <div class="heat-amt">
                  <CompactValue
                    v-if="cell.profit !== null"
                    :compact="compactSigned(cell.profit)"
                    :full="narrowSigned(cell.profit)"
                  />
                  <template v-else>—</template>
                </div>
                <div v-if="cell.returnRate !== null" class="heat-pct">
                  <CompactValue
                    :compact="pctText(cell.returnRate, true)"
                    :full="pctText(cell.returnRate, false)"
                  />
                </div>
              </template>
              <span v-else class="heat-empty">-</span>
            </td>
            <td
              :class="[
                'heat-cell',
                'heat-total',
                tone(row.profitTotal, row.returnTotal),
              ]"
              @mouseenter="
                showTip(
                  $event,
                  translate('{year} 年总计', { year: row.year }),
                  row.profitTotal,
                  row.returnTotal,
                  row.tradesTotal,
                )
              "
              @mousemove="moveTip"
              @mouseleave="hideTip"
            >
              <div class="heat-amt">
                <CompactValue :compact="compactSigned(row.profitTotal)" :full="narrowSigned(row.profitTotal)" />
              </div>
              <div class="heat-pct">
                <CompactValue :compact="pctText(row.returnTotal, true)" :full="pctText(row.returnTotal, false)" />
              </div>
            </td>
          </tr>
          <tr v-if="data.years.length" class="matrix-total">
            <th class="heat-year">{{ translate('总计') }}</th>
            <td v-for="n in 12" :key="n" class="heat-cell empty">
              <span class="heat-empty">-</span>
            </td>
            <td
              :class="[
                'heat-cell',
                'heat-total',
                tone(data.grandProfit, data.grandReturn),
              ]"
              @mouseenter="
                showTip(
                  $event,
                  translate('全部总计'),
                  data.grandProfit,
                  data.grandReturn,
                  data.grandTrades,
                )
              "
              @mousemove="moveTip"
              @mouseleave="hideTip"
            >
              <div class="heat-amt">
                <CompactValue :compact="compactSigned(data.grandProfit)" :full="narrowSigned(data.grandProfit)" />
              </div>
              <div class="heat-pct">
                <CompactValue :compact="pctText(data.grandReturn, true)" :full="pctText(data.grandReturn, false)" />
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <Teleport to="body">
      <div
        v-if="tip"
        ref="tipElement"
        class="pnl-heat-tip"
        :style="{ left: tip.x + 'px', top: tip.y + 'px' }"
      >
        <div class="tip-title">{{ tip.title }}</div>
        <div class="tip-row">
          <span class="tip-dot profit"></span>{{ translate('利润金额') }} {{ tip.amount }}
        </div>
        <div class="tip-row">
          <span class="tip-dot pct"></span>{{ translate('收益率') }} {{ tip.pct }}
        </div>
        <div class="tip-row muted">
          <span class="tip-dot"></span>{{ translate('交易次数') }} {{ tip.trades }}
        </div>
      </div>
    </Teleport>
  </section>
</template>
