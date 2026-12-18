export const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

// 选项顺序同时决定首次打开或已选项不可用时的默认值。
export const performanceDimensions = [
  { value: 'none', label: '合计', title: undefined },
  { value: 'account', label: '按账户', title: '每条线从起始资金单独累计该成员账户的已平仓盈亏' },
  { value: 'strategy', label: '按策略', title: '每条线从起始资金单独累计该策略的已平仓盈亏' },
  { value: 'symbol', label: '按品种', title: '每条线从起始资金单独累计该品种的已平仓盈亏' },
] as const

export const performanceViews = [
  { value: 'growth', label: '收益率' },
  { value: 'balance', label: '结余' },
  { value: 'drawdown', label: '回撤' },
] as const

export const slippageDimensions = [
  { value: 'symbol', label: '按品种', title: '品种', search: '搜索品种' },
  { value: 'strategy', label: '按策略', title: '策略', search: '搜索策略或品种' },
  { value: 'account', label: '按账户', title: '账户', search: '搜索账户或品种' },
  { value: 'month', label: '按月', title: '平仓月份', search: '搜索月份或品种' },
  { value: 'hour', label: '按小时', title: '平仓时段', search: '搜索时段或品种' },
] as const
