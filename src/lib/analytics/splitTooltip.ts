import { format } from 'echarts/core'
import type { ECharts, EChartsOption, TooltipComponentOption } from 'echarts'

type Point = readonly number[]
type Line = { seriesIndex: number; center: Point; before?: Point; after?: Point }

// Preserve the original indices for ECharts highlight actions after legend filtering.
export function visibleLineIndices(
  series: EChartsOption['series'],
  selected: Readonly<Record<string, boolean>> = {},
) {
  const items = Array.isArray(series) ? series : series ? [series] : []
  return items.flatMap((item, index) =>
    item.type === 'line' && item.data?.length && selected[String(item.name)] !== false ? [index] : [],
  )
}

// Compare distances in chart pixels, including the segments between date markers.
function distanceSquared([x, y]: Point, [x0, y0]: Point, end?: Point) {
  const dx = end ? end[0] - x0 : 0
  const dy = end ? end[1] - y0 : 0
  const lengthSquared = dx * dx + dy * dy
  const t = lengthSquared
    ? Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / lengthSquared))
    : 0
  return (x - x0 - t * dx) ** 2 + (y - y0 - t * dy) ** 2
}

function lineDistanceSquared(point: Point, line: Line) {
  return Math.min(
    distanceSquared(point, line.center, line.before),
    distanceSquared(point, line.center, line.after),
  )
}

export function nearestSplitLine(point: Point, lines: readonly Line[]) {
  let nearest: number | undefined
  let best = Infinity
  for (const line of lines) {
    const distance = lineDistanceSquared(point, line)
    if (distance < best) {
      nearest = line.seriesIndex
      best = distance
    }
  }
  return nearest
}

// Use the same segments for hover and click. The filled area under a line is
// not a hit, and the pointer may be between two category markers.
function projectLine(
  chart: Pick<ECharts, 'convertToPixel'>,
  series: EChartsOption['series'],
  seriesIndex: number,
  dataIndex: number,
): Line | undefined {
  const item = Array.isArray(series) ? series[seriesIndex] : series
  if (item?.type !== 'line') return
  const data = item.data
  function pixel(index: number) {
    const value = data?.[index]
    if (typeof value === 'number' && Number.isFinite(value)) {
      return chart.convertToPixel({ gridIndex: 0 }, [index, value])
    }
  }
  const center = pixel(dataIndex)
  if (center) return { seriesIndex, center, before: pixel(dataIndex - 1), after: pixel(dataIndex + 1) }
}

export function hitsVisibleLine(
  chart: Pick<ECharts, 'convertToPixel'>,
  series: EChartsOption['series'],
  visible: readonly number[],
  index: number,
  point: Point,
  tolerance: number,
) {
  return visible.some((seriesIndex) => {
    const line = projectLine(chart, series, seriesIndex, index)
    return line && lineDistanceSquared(point, line) <= tolerance ** 2
  })
}

export function focusSplitRow(list: HTMLElement, seriesIndex: number) {
  const previous = list.querySelector('.is-nearest')
  const row = list.querySelector<HTMLElement>('[data-series-index="' + seriesIndex + '"]')
  if (!row || previous === row) return
  previous?.classList.remove('is-nearest')
  row.classList.add('is-nearest')
  // Only scroll the list. The date and the surrounding page stay in place.
  list.scrollTop = Math.max(0, row.offsetTop + (row.offsetHeight - list.clientHeight) / 2)
}

export function splitTooltip(formatValue: (value: number) => string): TooltipComponentOption {
  return {
    renderMode: 'html',
    enterable: false,
    hideDelay: 0,
    transitionDuration: 0,
    formatter(params) {
      const items = Array.isArray(params) ? params : [params]
      const date = format.encodeHTML(String(items[0]?.name ?? ''))
      const rows = items.map((item, index) => ({
        seriesIndex: item.seriesIndex ?? index,
        name: format.encodeHTML(String(item.seriesName ?? '')),
        value: typeof item.value === 'number' ? item.value : Number(item.value),
        color: typeof item.color === 'string' && /^#[\da-f]{6}$/i.test(item.color) ? item.color : '#7698ff',
      }))
      rows.sort((a, b) => b.value - a.value)
      return '<div class="split-tip-date">' + date + '</div><div class="split-tip-list">' +
        rows.map((row) =>
          '<div class="split-tip-row" data-series-index="' + row.seriesIndex + '" style="--line-color:' + row.color + '">' +
          '<span>' + row.name + '</span><strong>' + format.encodeHTML(formatValue(row.value)) + '</strong></div>',
        ).join('') + '</div>'
    },
  }
}

// ECharts reuses the HTML while moving vertically on one date. Its position
// callback still runs for each move, so only project the visible lines once.
export function splitTooltipPosition(
  chart: Pick<ECharts, 'convertToPixel'>,
  series: EChartsOption['series'],
): TooltipComponentOption['position'] {
  let projection: { list: HTMLElement; width: number; height: number; lines: Line[] } | undefined

  return (point, params, el, _rect, { viewSize: [width, height], contentSize: [w, h] }) => {
    const list = el && 'querySelector' in el ? el.querySelector<HTMLElement>('.split-tip-list') : null
    if (list) {
      if (projection?.list !== list || projection.width !== width || projection.height !== height) {
        const lines: Line[] = []
        for (const { seriesIndex, dataIndex } of Array.isArray(params) ? params : [params]) {
          if (seriesIndex == null) continue
          const line = projectLine(chart, series, seriesIndex, dataIndex)
          if (line) lines.push(line)
        }
        projection = { list, width, height, lines }
      }
      const nearest = nearestSplitLine(point, projection.lines)
      if (nearest !== undefined) focusSplitRow(list, nearest)
    }
    const [x, y] = point
    const left = x + w + 16 <= width || x < width / 2 ? x + 16 : x - w - 16
    return [left, h > height / 2 ? (height - h) / 2 : y - h / 2]
  }
}
