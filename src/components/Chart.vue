<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, watch } from 'vue'
import type { ECharts, EChartsOption } from 'echarts'
import { useTradeWorkspace } from '../composables/useTradeWorkspace.ts'
import { hitsVisibleLine, splitTooltipPosition, visibleLineIndices } from '../lib/analytics/splitTooltip.ts'

const { loadPageModule } = useTradeWorkspace()
const props = withDefaults(
  defineProps<{
    option: EChartsOption
    height?: number
    /** 指定像素宽；用于大矩阵，避免被父级压成 100% */
    width?: number
    /** 多条折线可见时点击绘图区固定提示，点击折线更新，点击空白处取消。 */
    pinTooltip?: boolean
    mergeOptions?: boolean
  }>(),
  { height: 300, pinTooltip: false },
)
const el = ref<HTMLDivElement | null>(null)
let chart: ECharts | undefined,
  observer: ResizeObserver | undefined,
  pinned: { dataIndex: number; y: number } | null = null
let visibleLines: number[] = []
const legendEvents = ['legendselectchanged', 'legendselected', 'legendunselected', 'legendselectall', 'legendinverseselect']

function categoryCount() {
  const axis = props.option.xAxis
  const first = Array.isArray(axis) ? axis[0] : axis
  const data =
    first && typeof first === 'object' && 'data' in first ? first.data : undefined
  return Array.isArray(data) ? data.length : 0
}

function unpinTooltip() {
  if (!chart) return
  if (pinned) {
    pinned = null
    chart.dispatchAction({ type: 'hideTip' })
    chart.setOption({
      tooltip: {
        triggerOn: 'mousemove',
        alwaysShowContent: false,
        enterable: false,
      },
    })
  }
  // Clear the axis guide and focus dots along with the tooltip.
  chart.dispatchAction({ type: 'updateAxisPointer', currTrigger: 'leave' })
}

function onOutsidePointerDown(event: PointerEvent) {
  // The scrollable tooltip lives inside the chart root.
  if (el.value && !event.composedPath().includes(el.value)) unpinTooltip()
}

function onLegendChange(event: unknown) {
  const { selected } = event as { selected: Record<string, boolean> }
  visibleLines = visibleLineIndices(props.option.series, selected)
  if (pinned) unpinTooltip()
}

function showFocusDots(dataIndex: number) {
  if (!chart) return
  // 固定时 setOption 会清掉悬停临时圆点，这里按当前坐标重新点亮。
  chart.dispatchAction({
    type: 'highlight',
    escapeConnect: true,
    notBlur: true,
    batch: visibleLines.map((seriesIndex) => ({ seriesIndex, dataIndex })),
  })
}

function pinTooltipAt(dataIndex: number, y: number, x?: number) {
  if (!chart || visibleLines.length < 2) return
  if (!pinned) {
    chart.dispatchAction({ type: 'hideTip' })
    chart.setOption({
      tooltip: {
        triggerOn: 'none',
        alwaysShowContent: true,
        enterable: true,
      },
    })
  }
  pinned = { dataIndex, y }
  // Replaying series zero would move the highlight away from the clicked line.
  chart.dispatchAction({
    type: 'updateAxisPointer',
    x: x ?? chart.convertToPixel({ xAxisIndex: 0 }, dataIndex),
    y,
  })
  showFocusDots(dataIndex)
}

function onCanvasClick(event: {
  offsetX?: number
  offsetY?: number
  zrX?: number
  zrY?: number
  event?: { zrByTouch?: boolean; pointerType?: string }
}) {
  if (!chart || !props.pinTooltip || visibleLines.length < 2) return
  const x = event.zrX ?? event.offsetX
  const y = event.zrY ?? event.offsetY
  if (typeof x !== 'number' || typeof y !== 'number') return
  if (!chart.containPixel({ gridIndex: 0 }, [x, y])) return unpinTooltip()
  const index = chart.convertFromPixel({ xAxisIndex: 0 }, x)
  if (!Number.isInteger(index) || index < 0 || index >= categoryCount()) return unpinTooltip()
  if (pinned) {
    const tolerance = event.event?.zrByTouch || event.event?.pointerType === 'touch' ? 10 : 5
    if (!hitsVisibleLine(chart, props.option.series, visibleLines, index, [x, y], tolerance)) {
      return unpinTooltip()
    }
  }
  pinTooltipAt(index, y, x)
}

function bindPin() {
  chart?.getZr().off('click', onCanvasClick)
  for (const name of legendEvents) chart?.off(name, onLegendChange)
  document.removeEventListener('pointerdown', onOutsidePointerDown, true)
  if (!props.pinTooltip || !chart) return
  chart.getZr().on('click', onCanvasClick)
  for (const name of legendEvents) chart.on(name, onLegendChange)
  document.addEventListener('pointerdown', onOutsidePointerDown, true)
}

function applyOption(option: EChartsOption) {
  if (!chart) return
  if (props.pinTooltip) {
    const legend = Array.isArray(option.legend) ? option.legend[0] : option.legend
    visibleLines = visibleLineIndices(option.series, legend?.selected)
  }
  if (props.pinTooltip && option.legend && option.tooltip && !Array.isArray(option.tooltip)) {
    const position = splitTooltipPosition(chart, option.series)
    option = { ...option, tooltip: { ...option.tooltip, position } }
  }
  chart.setOption(option, !props.mergeOptions)
}

function applySize() {
  if (!el.value || !chart) return
  el.value.style.height = `${props.height}px`
  if (props.width) {
    el.value.style.width = `${props.width}px`
    el.value.style.minWidth = `${props.width}px`
    el.value.style.maxWidth = 'none'
  } else {
    el.value.style.width = '100%'
    el.value.style.minWidth = ''
    el.value.style.maxWidth = ''
  }
  if (chart.getWidth() !== el.value.clientWidth || chart.getHeight() !== el.value.clientHeight) {
    chart.resize()
  }
}

onMounted(async () => {
  const echarts = await loadPageModule(() => import('echarts'))
  if (!el.value || !echarts) return
  chart = echarts.init(el.value)
  applyOption(props.option)
  bindPin()
  applySize()
  observer = new ResizeObserver(() => {
    if (!props.width) applySize()
  })
  observer.observe(el.value.parentElement || el.value)
})
watch(
  () => props.option,
  (v) => {
    if (props.mergeOptions) chart?.dispatchAction({ type: 'hideTip' })
    applyOption(v)
    if (!pinned) return
    if (!props.pinTooltip || visibleLines.length < 2 || pinned.dataIndex >= categoryCount()) unpinTooltip()
    else {
      const { dataIndex, y } = pinned
      pinned = null
      pinTooltipAt(dataIndex, y)
    }
  },
  { flush: 'post' },
)
watch(
  () => props.pinTooltip,
  (enabled) => {
    if (enabled) applyOption(props.option)
    else unpinTooltip()
    bindPin()
  },
)
watch(
  () => [props.height, props.width] as const,
  () => requestAnimationFrame(applySize),
)
onBeforeUnmount(() => {
  chart?.getZr().off('click', onCanvasClick)
  document.removeEventListener('pointerdown', onOutsidePointerDown, true)
  observer?.disconnect()
  chart?.dispose()
})
</script>
<template>
  <div
    ref="el"
    class="chart"
    :class="{ 'chart-fixed': Boolean(width) }"
    :style="{
      height: height + 'px',
      width: width ? width + 'px' : '100%',
      minWidth: width ? width + 'px' : undefined,
    }"
  />
</template>
