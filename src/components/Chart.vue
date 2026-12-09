<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, watch } from 'vue'
import type { ECharts, EChartsOption } from 'echarts'
import { useTradeWorkspace } from '../composables/useTradeWorkspace.ts'

const { loadPageModule } = useTradeWorkspace()
const props = withDefaults(
  defineProps<{
    option: EChartsOption
    height?: number
    /** 指定像素宽；用于大矩阵，避免被父级压成 100% */
    width?: number
    /** 点击绘图区固定当前坐标的提示，再点一次取消。 */
    pinTooltip?: boolean
    mergeOptions?: boolean
  }>(),
  { height: 300, pinTooltip: false },
)
const el = ref<HTMLDivElement | null>(null)
let chart: ECharts | undefined,
  observer: ResizeObserver | undefined,
  pinnedIndex: number | null = null,
  hoverIndex: number | null = null

function categoryCount() {
  const axis = chart?.getOption().xAxis
  const first = Array.isArray(axis) ? axis[0] : axis
  const data =
    first && typeof first === 'object' && 'data' in first ? first.data : undefined
  return Array.isArray(data) ? data.length : 0
}

function unpinTooltip() {
  pinnedIndex = null
  if (!chart) return
  chart.setOption({
    tooltip: {
      triggerOn: 'mousemove',
      alwaysShowContent: false,
      enterable: false,
    },
  })
  chart.dispatchAction({ type: 'hideTip' })
}

function seriesCount() {
  const series = chart?.getOption().series
  return Array.isArray(series) ? series.length : 0
}

function showFocusDots(dataIndex: number) {
  if (!chart) return
  const count = seriesCount()
  if (!count) return
  // 固定时 setOption 会清掉悬停临时圆点，这里按当前坐标重新点亮。
  chart.dispatchAction({
    type: 'highlight',
    escapeConnect: true,
    notBlur: true,
    batch: Array.from({ length: count }, (_, seriesIndex) => ({
      seriesIndex,
      dataIndex,
    })),
  })
}

function pinTooltipAt(dataIndex: number) {
  if (!chart) return
  pinnedIndex = dataIndex
  chart.dispatchAction({ type: 'hideTip' })
  chart.setOption({
    tooltip: {
      triggerOn: 'none',
      alwaysShowContent: true,
      enterable: true,
    },
  })
  chart.dispatchAction({
    type: 'showTip',
    seriesIndex: 0,
    dataIndex,
  })
  showFocusDots(dataIndex)
}

function onAxisPointer(event: unknown) {
  if (pinnedIndex !== null || !event || typeof event !== 'object') return
  if (
    'dataIndex' in event &&
    typeof event.dataIndex === 'number'
  )
    hoverIndex = event.dataIndex
}

function onCanvasClick(event: {
  offsetX?: number
  offsetY?: number
  zrX?: number
  zrY?: number
}) {
  if (!chart || !props.pinTooltip) return
  const x = event.zrX ?? event.offsetX
  const y = event.zrY ?? event.offsetY
  if (typeof x !== 'number' || typeof y !== 'number') return
  if (!chart.containPixel({ gridIndex: 0 }, [x, y])) return
  if (pinnedIndex !== null) {
    unpinTooltip()
    return
  }
  if (hoverIndex === null || hoverIndex < 0 || hoverIndex >= categoryCount())
    return
  pinTooltipAt(hoverIndex)
}

function bindPin() {
  chart?.off('updateAxisPointer', onAxisPointer)
  chart?.getZr().off('click', onCanvasClick)
  if (!props.pinTooltip || !chart) return
  chart.on('updateAxisPointer', onAxisPointer)
  chart.getZr().on('click', onCanvasClick)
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
  chart.setOption(props.option)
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
    chart?.setOption(v, !props.mergeOptions)
    if (
      !props.pinTooltip ||
      pinnedIndex === null ||
      pinnedIndex >= categoryCount()
    )
      pinnedIndex = null
    if (pinnedIndex !== null) pinTooltipAt(pinnedIndex)
  },
  { flush: 'post' },
)
watch(
  () => props.pinTooltip,
  (enabled) => {
    if (!enabled) unpinTooltip()
    bindPin()
  },
)
watch(
  () => [props.height, props.width] as const,
  () => requestAnimationFrame(applySize),
)
onBeforeUnmount(() => {
  chart?.getZr().off('click', onCanvasClick)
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
