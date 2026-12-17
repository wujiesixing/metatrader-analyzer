import test from 'node:test'
import assert from 'node:assert/strict'
import type { SeriesOption } from 'echarts'
import { focusSplitRow, hitsVisibleLine, nearestSplitLine, splitTooltip, visibleLineIndices } from '../../src/lib/analytics/splitTooltip.ts'

test('固定提示只统计有数据且图例选中的折线，保留原始下标', () => {
  const options: SeriesOption[] = [
    { name: 'A', type: 'line', data: [0, 1] },
    { name: '入金', type: 'scatter', data: [50] },
    { name: '空', type: 'line', data: [] },
    { name: 'B', type: 'line', data: [1, 2] },
  ]
  assert.deepEqual(visibleLineIndices(options), [0, 3])
  assert.deepEqual(visibleLineIndices(options, { A: false }), [3])
  assert.deepEqual(visibleLineIndices(options, { A: false, B: false }), [])
  assert.deepEqual(visibleLineIndices(options[0]), [0])
  assert.deepEqual(visibleLineIndices(undefined), [])
})

test('拆分提示按当日数值降序，保留同值顺序、颜色和原始序列编号', () => {
  const data = [[-2, 8], [10, -4], [0, -4], [-10, 1]]
  const { formatter } = splitTooltip((value) => value + '%')
  assert.equal(typeof formatter, 'function')
  const render = formatter as (items: unknown[]) => string
  const rows = data.map((values, seriesIndex) => ({
    seriesIndex, seriesName: '<EA> ' + seriesIndex, color: '#00ff00', name: '2026-12-10', value: values[0],
  }))
  const order = (html: string) => [...html.matchAll(/data-series-index="(\d+)"/g)].map((m) => Number(m[1]))
  const first = render(rows)
  assert.deepEqual(order(first), [1, 2, 0, 3])
  assert.deepEqual(rows.map((row) => row.seriesIndex), [0, 1, 2, 3])
  assert.match(first, /2026-12-10/)
  assert.match(first, /--line-color:#00ff00[^>]*><span>&lt;EA&gt; 1<\/span><strong>10%/)
  assert.doesNotMatch(first, /<EA>/)
  const next = rows.map((item, i) => ({ ...item, name: '2026-12-11', value: data[i][1] }))
  assert.deepEqual(order(render(next)), [0, 3, 1, 2])
  assert.deepEqual(order(render(next.slice(1))), [3, 1, 2])
})

test('同一日期上下移动、相邻日期之间交叉、单个点和重合线均按图上距离定位', () => {
  const lines = [
    { seriesIndex: 3, center: [50, 30], before: [0, 90], after: [100, 90] },
    { seriesIndex: 8, center: [50, 50], before: [0, 50], after: [100, 50] },
  ]
  assert.equal(nearestSplitLine([50, 32], lines), 3)
  assert.equal(nearestSplitLine([50, 49], lines), 8)
  assert.equal(nearestSplitLine([30, 54], lines), 3)
  assert.equal(nearestSplitLine([70, 54], lines), 3)
  assert.equal(nearestSplitLine([70, 50], lines), 8)
  assert.equal(nearestSplitLine([0, 4], [{ seriesIndex: 2, center: [0, 8] }]), 2)
  assert.equal(nearestSplitLine([50, 30], [lines[0], { ...lines[0], seriesIndex: 7 }]), 3)
  assert.equal(nearestSplitLine([10, 10], []), undefined)
})

test('固定后可转到同一天的其他线或斜线中段，空白、填充区、隐藏线和断点不算命中', () => {
  const chart = { convertToPixel: (_finder: unknown, [i, v]: number[]) => [i * 100, 100 - v] } as Parameters<typeof hitsVisibleLine>[0]
  const series: SeriesOption[] = [
    { type: 'line', data: [90, 10, 90], areaStyle: {} },
    { type: 'line', data: [40, 40, 40] },
    { type: 'line', data: [80, 80, 80] },
    { type: 'line', data: [70, NaN, 70] },
  ]
  const hit = (i: number, x: number, y: number, tolerance = 5) =>
    hitsVisibleLine(chart, series, [0, 1, 3], i, [x, y], tolerance)
  assert.ok(hit(1, 100, 90))
  assert.ok(hit(1, 100, 60))
  assert.ok(hit(0, 40, 42))
  assert.ok(hit(1, 140, 58))
  assert.ok(hit(2, 200, 10))
  assert.ok(!hit(0, 0, 95))
  assert.ok(!hit(1, 100, 20))
  assert.ok(!hit(1, 100, 30))
  assert.ok(!hit(1, 100, 52))
  assert.ok(hit(1, 100, 52, 10))
})

test('高亮切换时只滚动提示列表，重复定位同一行不抢占手动滚动', () => {
  const rows = Array.from({ length: 25 }, (_, i) => {
    const classes = new Set<string>()
    return { offsetTop: i * 24, offsetHeight: 24, classes,
      classList: { add: (key: string) => classes.add(key), remove: (key: string) => classes.delete(key) } }
  })
  const active = () => rows.find((row) => row.classes.has('is-nearest'))
  const list = {
    clientHeight: 216, scrollTop: 0,
    querySelector(selector: string) {
      if (selector === '.is-nearest') return active()
      return rows[Number(selector.match(/"(\d+)"/)?.[1])]
    },
  } as unknown as HTMLElement
  focusSplitRow(list, 15)
  assert.equal(active(), rows[15])
  assert.equal(list.scrollTop, 264)
  list.scrollTop = 80
  focusSplitRow(list, 15)
  assert.equal(list.scrollTop, 80)
  focusSplitRow(list, 0)
  assert.equal(active(), rows[0])
  assert.equal(rows[15].classes.size, 0)
  assert.equal(list.scrollTop, 0)
})
