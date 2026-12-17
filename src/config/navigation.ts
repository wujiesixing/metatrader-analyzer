import {
  LayoutDashboard,
  ArrowRightLeft,
  Wallet,
  Layers3,
  ChartNoAxesCombined,
  GitCompareArrows,
  Settings2,
} from 'lucide-vue-next'
import type { Component } from 'vue'
import type { PageId } from '../types/trading.ts'
interface NavSection {
  label: string
  items: { id: PageId; name: string; icon: Component }[]
}
export const nav: NavSection[] = [
  {
    label: '账户',
    items: [
      { id: 'dashboard', name: '总览', icon: LayoutDashboard },
      { id: 'trades', name: '交易记录', icon: ArrowRightLeft },
      { id: 'funds', name: '资金流水', icon: Wallet },
    ],
  },
  {
    label: '分析',
    items: [
      { id: 'analysis', name: '绩效', icon: ChartNoAxesCombined },
      { id: 'correlation', name: '相关性', icon: GitCompareArrows },
    ],
  },
  {
    label: '管理',
    items: [
      { id: 'strategies', name: '策略', icon: Layers3 },
      { id: 'settings', name: '设置', icon: Settings2 },
    ],
  },
]
export const titles: Record<PageId, [string, string]> = {
  dashboard: ['总览', '查看账户余额、收益和回撤。'],
  trades: ['交易记录', '筛选已平仓交易并导出当前结果。'],
  funds: ['资金流水', '核对入金、出金与账务调整。'],
  strategies: ['策略', '按开仓备注的前缀、后缀或完整内容归类 EA 策略。'],
  analysis: ['绩效', '按时间、品种和策略查看交易表现。'],
  correlation: ['相关性', '比较策略或品种的盈亏和开仓时段。'],
  settings: ['设置', '管理账户分组、参数和浏览器本地数据。'],
}
