export interface CorrelationViewport {
  width: number
  height: number
  labelLeft: number
  labelBottom: number
  columnStart: number
  columnCount: number
  rowStart: number
  rowCount: number
}

const horizontalPadding = 40
const verticalPadding = 84

export function correlationLayout(names: readonly string[]) {
  const n = names.length
  const cell = n > 24 ? 44 : n > 12 ? 40 : 36
  const maxLength = names.reduce((longest, name) => Math.max(longest, name.length), 4)
  const labelLeft = Math.round(Math.min(360, Math.max(100, maxLength * 7.5)))
  const labelBottom = Math.round(Math.min(280, Math.max(110, maxLength * 5.8 + 56)))
  const plot = Math.max(n, 1) * cell
  return {
    n, cell, labelLeft, labelBottom,
    width: labelLeft + plot + horizontalPadding,
    height: labelBottom + plot + verticalPadding,
    cellFontSize: n > 24 ? 8 : n > 12 ? 9 : 10,
    axisFontSize: n > 40 ? 9 : 10,
    rotate: 55,
  }
}

export function correlationViewport(
  layout: ReturnType<typeof correlationLayout>,
  { clientWidth, clientHeight, scrollLeft, scrollTop }: Pick<HTMLElement, 'clientWidth' | 'clientHeight' | 'scrollLeft' | 'scrollTop'>,
): CorrelationViewport | null {
  const { n, cell } = layout
  const width = Math.min(layout.width, clientWidth)
  const height = Math.min(layout.height, clientHeight)
  if (!n || !width || !height) return null

  const labelLeft = width === layout.width ? layout.labelLeft :
    Math.min(layout.labelLeft, Math.floor(width * 0.4), Math.max(0, width - cell - horizontalPadding))
  const labelBottom = height === layout.height ? layout.labelBottom :
    Math.min(layout.labelBottom, Math.floor(height * 0.4), Math.max(0, height - cell - verticalPadding))
  const columnCount = Math.min(n, Math.max(1, Math.floor((width - labelLeft - horizontalPadding) / cell)))
  const rowCount = Math.min(n, Math.max(1, Math.floor((height - labelBottom - verticalPadding) / cell)))

  // Map both scroll endpoints to whole cells, including a partly filled last viewport.
  const scrollFraction = (offset: number, range: number) => range > 0 ? Math.max(0, Math.min(1, offset / range)) : 0
  return {
    width, height, labelLeft, labelBottom,
    columnStart: Math.round(scrollFraction(scrollLeft, layout.width - width) * (n - columnCount)),
    columnCount,
    rowStart: Math.round(scrollFraction(scrollTop, layout.height - height) * (n - rowCount)),
    rowCount,
  }
}
