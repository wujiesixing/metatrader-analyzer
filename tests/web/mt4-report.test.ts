import assert from 'node:assert/strict'
import test from 'node:test'
import * as XLSX from 'xlsx'
import { importFile, parseRows } from '../../src/lib/reports/importer.ts'

const closedHeader = ['Ticket', 'Open Time', 'Type', 'Size', 'Item', 'Price', 'S / L', 'T / P', 'Close Time', 'Price', 'Commission', 'Taxes', 'Swap', 'Profit', 'Comments']
const openHeader = ['Ticket', 'Open Time', 'Type', 'Size', 'Item', 'Price', 'S / L', 'T / P', '', 'Price', 'Commission', 'Taxes', 'Swap', 'Profit', 'Comment']
const closedOrder = ['5013', '2026.01.04 09:30', 'buy', '0.20', 'EURUSD', '1.20', '', '', '2026.01.05 12:00', '1.21', '-3', '-2', '-1', '100', 'Stratégie A']
const openOrder = ['5014', '2026.01.05 13:30', 'sell', '0.20', 'EURUSD', '1.22', '', '', '', '1.20', '-2', '0', '-1', '30', 'Stratégie B']

function tableRow(row: readonly unknown[]) {
  return '<tr>' + row.map((cell) => `<td>${cell ?? ''}</td>`).join('') + '</tr>'
}

test('MT4 HTML 识别合并资金行、双价格和报告分区，按已结净额重建余额', async () => {
  const html = `<!DOCTYPE HTML><html><head><meta http-equiv="Content-Type" content="text/html; charset=windows-1252"></head>
  <body><div align=center><div><b>Courtage Démo</b></div><br><table>
  <tr><td colspan=2><b>Account: 91001</b></td><td colspan=5><b>Name: Étienne Sample</b></td><td colspan=2><b>Currency: EUR</b></td><td colspan=2><b>Leverage: 1:100</b></td><td colspan=4><b>2026.01.05 20:20</b></td></tr>
  <tr><td colspan=15><b>Closed Transactions:</b></td></tr>
  ${tableRow(closedHeader)}
  <tr><td>5011</td><td>2026.01.03 08:05</td><td>balance</td><td colspan=10>Dépôt</td><td>1&nbsp;000.00</td><td></td></tr>
  <tr><td>5012</td><td>2026.01.03 09:05</td><td>credit</td><td colspan=10>Crédit</td><td>50.00</td><td></td></tr>
  ${tableRow(closedOrder)}
  <tr><td>5015</td><td>2026.01.05 14:05</td><td>balance</td><td colspan=10>Withdrawal</td><td>-20.00</td><td></td></tr>
  <tr><td colspan=12>Closed P/L:</td><td colspan=3>94</td></tr>
  <tr><td colspan=15>Open Trades:</td></tr>
  ${tableRow(openHeader)}
  ${tableRow(openOrder)}
  <tr><td colspan=15>Working Orders:</td></tr>
  ${tableRow(closedHeader)}
  ${tableRow(closedOrder.map((cell, index) => index === 0 ? '5016' : cell))}
  <tr><td colspan=15>Summary:</td></tr>
  <tr><td colspan=2>Balance:</td><td colspan=2>1074</td><td colspan=4>Equity:</td><td>1151</td></tr>
  <tr><td colspan=8>Floating P/L:</td><td>27</td></tr>
  <tr><td colspan=15>Details:</td></tr>
  <tr><td colspan=2>Total Net Profit:</td><td>94</td></tr>
  </table></div></body></html>`
  const { trades, report, skipped, dealMode } = await importFile(new Blob([Uint8Array.from(Buffer.from(html, 'latin1'))]))
  assert.equal(report.platform, 'mt4')
  assert.equal(report.kind, undefined)
  assert.equal(report.accountId, '91001')
  assert.equal(report.server, undefined)
  assert.equal(report.currency, 'EUR')
  assert.equal(report.company, 'Courtage Démo')
  assert.equal(report.date, '2026.01.05 20:20')
  assert.equal(report.floating, 27)
  assert.equal(report.equity, 1151)
  assert.equal(report.net, 94)
  assert.equal(skipped, 0)
  assert.equal(dealMode, false)
  assert.equal(trades.length, 1)
  assert.equal(trades[0].id, '5013')
  assert.equal(trades[0].comment, 'Stratégie A')
  assert.equal(trades[0].openTime, '2026-01-04T09:30:00')
  assert.equal(trades[0].openingTimeKnown, true)
  assert.equal(trades[0].time, '2026-01-05T12:00:00')
  assert.equal(trades[0].openPrice, 1.2)
  assert.equal(trades[0].closePrice, 1.21)
  assert.equal(trades[0].fee, -2)
  assert.equal(trades[0].net, 94)
  assert.equal(report.closedNet, 94)
  assert.equal(report.openPositions.length, 1)
  assert.equal(report.openPositions[0].marketPrice, 1.2)
  assert.equal(report.openPositions[0].net, 27)
  assert.equal(report.openingCosts, 0)
  assert.deepEqual(report.cashflows.map(({ direction, net, comment }) => [direction, net, comment]), [
    ['balance', 1000, 'Dépôt'], ['credit', 50, 'Crédit'], ['balance', -20, 'Withdrawal'],
  ])
  assert.equal(report.periodStart, 0)
  assert.equal(report.initial, 1000)
  assert.equal(report.ledgerEndBalance, 1074)
  assert.deepEqual(report.balanceCurve?.map(({ balance, cashFlow }) => [balance, cashFlow]), [
    [1000, 1000], [1000, 0], [1094, 0], [1074, -20],
  ])
})

test('保留 MT4 工作簿中展开的报表布局，当前持仓可单独导入', async () => {
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['账户: 91002  货币: usd  服务器: Example-Broker'],
    ['已平仓交易：'], closedHeader,
    ['未平仓交易：'], openHeader, openOrder,
    ['工作订单：'], closedHeader, closedOrder,
    ['汇总：'], ['余额：', 1000],
  ]), 'Account statement')
  const bytes = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' })
  const { trades, report } = await importFile(new Blob([bytes]))
  assert.equal(report.platform, 'mt4')
  assert.equal(report.accountId, '91002')
  assert.equal(report.currency, 'USD')
  assert.equal(report.server, 'Example-Broker')
  assert.equal(trades.length, 0)
  assert.equal(report.openPositions[0].id, '5014')
})

test('MT4 桥接行用平仓记录计算已结净额，空平仓时间计入无效行', () => {
  const result = parseRows([
    ['Closed Transactions'], closedHeader, closedOrder,
    closedOrder.map((cell, index) => index === 0 ? '5016' : index === 8 ? '' : cell),
    ['Open Trades'], openHeader, openOrder,
  ], { platform: 'mt4', accountId: '91003', server: 'Sample', currency: 'USD', balance: 2094 })
  assert.equal(result.report.platform, 'mt4')
  assert.equal(result.trades.length, 1)
  assert.equal(result.skipped, 1)
  assert.equal(result.report.periodStart, 2000)
  assert.equal(result.report.balanceCurve?.[0].balance, 2094)
  assert.equal(result.report.openPositions[0].net, 27)
})

test('MT4 回测导入无编码声明的 GBK HTML，按订单匹配开平仓并保留结余顺序', async () => {
  const gbk = (hex: string) => Buffer.from(hex, 'hex').toString('latin1')
  // GBK bytes for 交易品种, 起始资金, 总净盈利 and 交易单总计.
  const labels = ['bdbbd2d7c6b7d6d6', 'c6f0cabcd7cabdf0', 'd7dcbebbd3afc0fb', 'bdbbd2d7b5a5d7dcbcc6'].map(gbk)
  // 时间, 类型, 订单, 手数, 价格, 止损, 止盈, 盈利, 余额.
  const header = ['#', ...['cab1bce4', 'c0e0d0cd', 'b6a9b5a5', 'cad6cafd', 'bcdbb8f1', 'd6b9cbf0', 'd6b9d3af', 'd3afc0fb', 'd3e0b6ee'].map(gbk)]
  const open = '2026.01.04 09:30'
  const close = '2026.01.05 12:00'
  const html = `<html><body><div><b>Strategy Tester Report</b></div>
    <div><b>Example EA</b></div><div><b>Example build</b></div><br>
    <table>${tableRow([labels[0], 'EURUSD (Example instrument)'])}
    ${tableRow([labels[1], '1000', labels[2], '15'])}
    ${tableRow([labels[3], '2'])}</table>
    <table>${tableRow(header)}
    ${tableRow([1, open, 'buy stop', 42, 1, 1.2, 0, 0])}
    ${tableRow([2, open, 'buy', 42, 1, 1.2, 0, 0])}
    ${tableRow([3, open, 'sell', 19, 0.5, 1.2, 0, 0])}
    ${tableRow([4, open, 'sell stop', 21, 0.5, 1.199, 0, 0])}
    ${tableRow([5, open, 'delete', 21, 0.5, 1.199, 0, 0])}
    ${tableRow([7, close, 's/l', 19, 0.5, 1.201, 0, 0, -5, 1015])}
    ${tableRow([6, close, 't/p', 42, 1, 1.201, 0, 0, 20, 1020])}
    </table></body></html>`
  const { trades, report, skipped } = await importFile(new Blob([Uint8Array.from(Buffer.from(html, 'latin1'))]))
  assert.equal(skipped, 0)
  assert.equal(report.platform, 'mt4')
  assert.equal(report.kind, 'backtest')
  assert.equal(report.expert, 'Example EA')
  assert.equal(report.count, 2)
  assert.equal(report.initial, 1000)
  assert.equal(report.closedNet, report.net)
  assert.equal(report.net, 15)
  assert.equal(report.openPositions.length, 0)
  assert.deepEqual(report.balanceCurve?.map((point) => point.balance), [1020, 1015])
  assert.equal(report.reconciliationDifference, 0)
  assert.deepEqual(trades.map(({ id, symbol, direction, volume, openTime, time, openPrice, closePrice }) =>
    [id, symbol, direction, volume, openTime, time, openPrice, closePrice]), [
    ['42', 'EURUSD', 'buy', 1, '2026-01-04T09:30:00', '2026-01-05T12:00:00', 1.2, 1.201],
    ['19', 'EURUSD', 'sell', 0.5, '2026-01-04T09:30:00', '2026-01-05T12:00:00', 1.2, 1.201],
  ])
})

test('MT4 回测有无法配对的平仓时拒绝保存不完整的交易历史', () => {
  assert.throws(() => parseRows([
    ['Strategy Tester Report'], ['Symbol:', 'EURUSD'],
    ['#', 'Time', 'Type', 'Order', 'Size', 'Price', 'S/L', 'T/P', 'Profit', 'Balance'],
    [1, '2026.01.04 09:30', 'buy', 42, 1, 1.2, 0, 0],
    [2, '2026.01.04 13:30', 'close', 42, 1, 1.21, 0, 0, 10, 1010],
    [3, '2026.01.04 15:30', 'close', 43, 1, 1.21, 0, 0, 10, 1020],
  ]), /incomplete trade records|不完整的成交记录/)
})
