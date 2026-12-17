import { translate } from '../../i18n.ts'
import { isRecord } from '../workspaceValidation.ts'

export class BridgeError extends Error {
  constructor(message: string, readonly code?: string, readonly retryAfter?: number, readonly retryFull = false) {
    super(message)
  }
}

const errors: Record<string, string> = {
  bridge_protocol_mismatch: '请更新 MetaTrader Analyzer Bridge，使版本与网页匹配。',
  bridge_busy: '桥接正在同步其他账户，请稍后重试。',
  history_too_large: '终端历史超出本次同步容量。已保留原数据。',
  sync_storage_failed: '浏览器暂存同步数据失败。请检查可用空间，原数据已保留。',
  bridge_cancelled: '已取消本次同步。',
  bridge_unavailable: '无法连接桥接。请确认桥接正在运行，并检查网络连接。',
  bridge_timeout: '连接桥接超时，请检查网络连接或稍后重试。',
  bridge_identity_changed: '桥接或终端身份已变化。请重新连接。',
  bridge_pairing_required: '请重新连接桥接。',
  bridge_response_invalid: '桥接返回的终端列表格式不正确。',
  remote_key_invalid: '配对码不正确。请复制 MetaTrader Analyzer Bridge 显示的配对码。',
  remote_rate_limited: '配对码尝试次数过多，请稍后再试。',
  remote_origin_forbidden: 'MetaTrader Analyzer Bridge 未允许当前网页地址。',
  remote_source_not_found: '这个终端已从 MetaTrader Analyzer Bridge 移除。',
  offline: '终端未运行。请在桥接所在电脑上启动终端。',
  disconnected: '终端已与交易服务器断开。请检查终端的网络连接。',
  not_signed_in: '终端尚未登录。请在终端登录要读取的账户。',
  terminal_unavailable: '桥接暂时无法读取终端。请检查终端是否正常运行。',
  mt4_reader_outdated: '请更新 MT4 读取器，移除图表上的旧指标并手动挂载新版。',
  mt4_indicator_required: '请确认 MT4 已登录，并在图表上加载只读读取器，再获取账户。',
  mt5_ipc_unavailable: '无法初始化 MT5 的 Python 接口。请在该 MT5 终端打开「工具 → 选项 → 社区」，检查「与 Python 集成」是否已启用，再重试。',
  account_mismatch: '终端账户已变化，确认新账号后将在下次账户刷新时同步。',
  terminal_mismatch: '终端的安装或数据目录与登记信息不同。请在 MetaTrader Analyzer Bridge 重新绑定。',
  history_unavailable: '终端未能完整返回历史或持仓。请重新读取。',
}

export function bridgeStatus(status: string) {
  return translate(status === 'ready' ? '终端运行中' : status === 'checking' ? '正在检查终端状态…' :
    Object.hasOwn(errors, status) ? errors[status] : '交易数据暂时不可用。')
}

function historyFailure(data: Record<string, unknown>) {
  const stages: Record<string, string> = {
    orders: '历史订单',
    deals: '历史成交',
    positions: '当前持仓',
    orders_total: '历史订单总数',
    deals_total: '历史成交总数',
  }
  const { stage, expected, received, sdkCode } = data
  if (stage === 'conversion') return translate('MT5 历史数据转换失败，已保留原数据。')
  if (typeof stage !== 'string' || !Object.hasOwn(stages, stage)) return bridgeStatus('history_unavailable')
  const item = translate(stages[stage])
  if ((stage === 'orders' || stage === 'deals') &&
      typeof expected === 'number' && Number.isSafeInteger(expected) && expected >= 0 &&
      typeof received === 'number' && Number.isSafeInteger(received) && received >= 0) {
    return translate('MT5 {item}数量不一致，终端共 {expected} 条，读到 {received} 条。已保留原数据，请稍后重试。', {
      item, expected, received,
    })
  }
  const detail = typeof sdkCode === 'number' && Number.isSafeInteger(sdkCode) && sdkCode < 0 ? ` (SDK ${sdkCode})` : ''
  return translate('MT5 {item}读取失败{detail}。已保留原数据，请稍后重试。', { item, detail })
}

export function bridgeFailure(code: string) {
  return new BridgeError(bridgeStatus(code), code)
}

export function bridgeResponseError(data: unknown, status: number, retryAfter?: number) {
  const code = isRecord(data) && typeof data.code === 'string' ? data.code :
    status === 503 && retryAfter !== undefined ? 'bridge_busy' : status >= 500 ? 'bridge_unavailable' : undefined
  const retryFull = isRecord(data) && data.type === 'error' && data.retryFull === true
  if (code === 'history_unavailable' && isRecord(data)) {
    return new BridgeError(historyFailure(isRecord(data.details) ? data.details : data), code, retryAfter, retryFull)
  }
  const message = code && Object.hasOwn(errors, code) ? bridgeStatus(code) : translate('连接桥接失败。')
  return new BridgeError(message, code, retryAfter, retryFull)
}
