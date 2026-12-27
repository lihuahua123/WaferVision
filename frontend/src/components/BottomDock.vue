<script setup lang="ts">
import { computed, ref } from 'vue'
import { ChevronDown, ChevronUp } from 'lucide-vue-next'
import EChartBox from '@/components/EChartBox.vue'
import { useAppStore } from '@/stores/appStore'

const store = useAppStore()
const collapsed = ref(false)

const yieldOption = computed(() => {
  const trend = store.yieldTrend.slice(0, 24)
  return {
    backgroundColor: 'transparent',
    grid: { top: 18, left: 36, right: 12, bottom: 22 },
    tooltip: {
      trigger: 'axis',
      backgroundColor: '#0f172a',
      borderColor: '#334155',
      textStyle: { color: '#e2e8f0', fontSize: 11 },
    },
    xAxis: {
      type: 'category',
      data: trend.map((t) => t.id.replace('WM-', '')),
      axisLabel: { color: '#64748b', fontSize: 9, interval: 3 },
      axisLine: { lineStyle: { color: '#1e293b' } },
    },
    yAxis: {
      type: 'value',
      min: 0,
      max: 100,
      axisLabel: { color: '#64748b', fontSize: 10, formatter: '{value}%' },
      splitLine: { lineStyle: { color: 'rgba(148,163,184,0.08)' } },
    },
    series: [
      {
        name: '晶圆良率 (%)',
        type: 'line',
        smooth: true,
        symbolSize: 4,
        data: trend.map((t) => t.yieldRate),
        lineStyle: { color: '#22d3ee', width: 2 },
        itemStyle: { color: '#22d3ee' },
        areaStyle: {
          color: {
            type: 'linear',
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: 'rgba(34,211,238,0.28)' },
              { offset: 1, color: 'rgba(34,211,238,0.02)' },
            ],
          },
        },
      },
    ],
  }
})

const defectDistOption = computed(() => {
  const dist = store.wm811kStats?.classDistribution || []
  return {
    backgroundColor: 'transparent',
    grid: { top: 14, left: 42, right: 12, bottom: 24 },
    tooltip: {
      trigger: 'axis',
      backgroundColor: '#0f172a',
      borderColor: '#334155',
      textStyle: { color: '#e2e8f0', fontSize: 11 },
    },
    xAxis: {
      type: 'category',
      data: dist.map((d) => d.failureType),
      axisLabel: { color: '#94a3b8', fontSize: 9, rotate: 18 },
      axisLine: { lineStyle: { color: '#1e293b' } },
    },
    yAxis: {
      type: 'value',
      axisLabel: { color: '#64748b', fontSize: 9 },
      splitLine: { lineStyle: { color: 'rgba(148,163,184,0.08)' } },
    },
    series: [
      {
        name: 'WM-811K 源库样本数',
        type: 'bar',
        barMaxWidth: 18,
        data: dist.map((d) => ({
          value: d.sourceCount,
          itemStyle: { color: d.color, borderRadius: [3, 3, 0, 0] },
        })),
      },
    ],
  }
})
</script>

<template>
  <section class="bottom-dock" :class="{ collapsed }">
    <div class="dock-bar" @click="collapsed = !collapsed">
      <div class="dock-titles">
        <span>良率变化趋势 (WM-811K)</span>
        <span class="dot">·</span>
        <span>失效模式分布统计</span>
        <span class="dot">·</span>
        <span>实时检测与告警事件日志 ({{ store.events.length }})</span>
      </div>
      <button class="dock-toggle" type="button">
        <ChevronDown v-if="!collapsed" :size="14" />
        <ChevronUp v-else :size="14" />
        <span>{{ collapsed ? '展开监控底栏' : '收起' }}</span>
      </button>
    </div>

    <div v-if="!collapsed" class="dock-grid">
      <div class="dock-card">
        <div class="dock-card-title">良率变化趋势 (%)</div>
        <div class="dock-chart">
          <EChartBox :option="yieldOption" />
        </div>
      </div>

      <div class="dock-card">
        <div class="dock-card-title">WM-811K 九类失效模式分布 (真实源样本量)</div>
        <div class="dock-chart">
          <EChartBox :option="defectDistOption" />
        </div>
      </div>

      <div class="dock-card log-card">
        <div class="dock-card-title">检测事件日志 (实时流)</div>
        <div class="log-list mono">
          <div v-for="ev in store.events.slice(0, 20)" :key="ev.id" class="log-row">
            <span class="log-ts">{{ ev.timestamp }}</span>
            <span class="log-lvl" :class="ev.level.toLowerCase()">{{ ev.level }}</span>
            <span class="log-mod">[{{ ev.module }}]</span>
            <span class="log-msg">{{ ev.message }}</span>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.bottom-dock {
  height: 176px;
  background: #0a101b;
  border-top: 1px solid rgba(148, 163, 184, 0.16);
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  transition: height 0.18s ease;
}
.bottom-dock.collapsed {
  height: 28px;
}
.dock-bar {
  height: 28px;
  padding: 0 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  background: rgba(15, 23, 38, 0.9);
  border-bottom: 1px solid rgba(148, 163, 184, 0.12);
  cursor: pointer;
  user-select: none;
}
.dock-titles {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  font-weight: 600;
  color: #94a3b8;
}
.dot {
  color: #334155;
}
.dock-toggle {
  background: transparent;
  border: none;
  color: #94a3b8;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  cursor: pointer;
}
.dock-grid {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 1fr 1fr 1.35fr;
  gap: 8px;
  padding: 6px 10px;
}
.dock-card {
  background: rgba(13, 20, 32, 0.9);
  border: 1px solid rgba(148, 163, 184, 0.12);
  border-radius: 6px;
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding: 5px 8px;
}
.dock-card-title {
  font-size: 11px;
  font-weight: 600;
  color: #cbd5e1;
  margin-bottom: 3px;
}
.dock-chart {
  flex: 1;
  min-height: 0;
}
.log-list {
  flex: 1;
  overflow-y: auto;
  font-size: 11px;
  line-height: 1.5;
}
.log-row {
  display: flex;
  gap: 6px;
  border-bottom: 1px dashed rgba(148, 163, 184, 0.08);
  padding: 1px 0;
}
.log-ts {
  color: #64748b;
  flex-shrink: 0;
}
.log-lvl {
  font-weight: 700;
  flex-shrink: 0;
  min-width: 48px;
}
.log-lvl.info {
  color: #22d3ee;
}
.log-lvl.warning {
  color: #fbbf24;
}
.log-lvl.critical {
  color: #fb7185;
}
.log-mod {
  color: #94a3b8;
  flex-shrink: 0;
}
.log-msg {
  color: #e2e8f0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
