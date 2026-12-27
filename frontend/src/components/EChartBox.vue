<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue'
import * as echarts from 'echarts'

const props = defineProps<{
  option: echarts.EChartsCoreOption
  height?: string
}>()

const container = ref<HTMLDivElement | null>(null)
let chart: echarts.ECharts | null = null
let ro: ResizeObserver | null = null

onMounted(() => {
  if (!container.value) return
  chart = echarts.init(container.value, undefined, { renderer: 'canvas' })
  chart.setOption(props.option, true)
  ro = new ResizeObserver(() => {
    chart?.resize()
  })
  ro.observe(container.value)
})

watch(
  () => props.option,
  (opt) => {
    if (chart && opt) {
      chart.setOption(opt, true)
    }
  },
  { deep: true },
)

onUnmounted(() => {
  ro?.disconnect()
  chart?.dispose()
  chart = null
})
</script>

<template>
  <div ref="container" :style="{ width: '100%', height: height || '100%' }"></div>
</template>
