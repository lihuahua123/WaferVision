<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { Cpu, Pause, Play, RotateCcw } from 'lucide-vue-next'
import { EquipmentTwinScene } from '@/engine/equipmentScene'
import EChartBox from '@/components/EChartBox.vue'
import { useAppStore } from '@/stores/appStore'

const store = useAppStore()
const canvasHost = ref<HTMLDivElement | null>(null)
let twinScene: EquipmentTwinScene | null = null

const PHASES = [
  { code: 'FOUP_LOAD', label: 'FOUP 对接' },
  { code: 'ROBOT_PICK', label: '机械臂取片' },
  { code: 'PRE_ALIGN', label: '光学预对准' },
  { code: 'STAGE_LOAD', label: '传送至承载台' },
  { code: 'EBEAM_SCAN', label: '平台高速扫描' },
  { code: 'STAGE_UNLOAD', label: '机械臂回取' },
  { code: 'ROBOT_RETURN', label: '回送 FOUP' },
]

const eq = computed(() => store.latestEquipment)

const stageChartOption = computed(() => {
  const hist = store.equipmentHistory.slice(-45)
  return {
    backgroundColor: 'transparent',
    grid: { top: 22, left: 42, right: 16, bottom: 22 },
    legend: { top: 0, textStyle: { color: '#94a3b8', fontSize: 10 } },
    tooltip: { trigger: 'axis', backgroundColor: '#0f172a', borderColor: '#334155', textStyle: { color: '#e2e8f0', fontSize: 11 } },
    xAxis: {
      type: 'category',
      data: hist.map((h) => h.timestamp.slice(0, 8)),
      axisLabel: { color: '#64748b', fontSize: 9 },
      axisLine: { lineStyle: { color: '#1e293b' } },
    },
    yAxis: {
      type: 'value',
      axisLabel: { color: '#64748b', fontSize: 9 },
      splitLine: { lineStyle: { color: 'rgba(148,163,184,0.08)' } },
    },
    series: [
      {
        name: 'Stage X (mm)',
        type: 'line',
        showSymbol: false,
        data: hist.map((h) => h.kinematics.stageX),
        lineStyle: { color: '#22d3ee', width: 1.8 },
      },
      {
        name: 'Stage Y (mm)',
        type: 'line',
        showSymbol: false,
        data: hist.map((h) => h.kinematics.stageY),
        lineStyle: { color: '#a855f7', width: 1.8 },
      },
    ],
  }
})

onMounted(() => {
  if (!canvasHost.value) return
  twinScene = new EquipmentTwinScene(canvasHost.value)
  if (store.latestEquipment) {
    twinScene.applyTelemetryFrame(store.latestEquipment)
  }
})

watch(
  () => store.latestEquipment,
  (frame) => {
    if (frame && twinScene) {
      twinScene.applyTelemetryFrame(frame)
    }
  },
)

onUnmounted(() => {
  twinScene?.dispose()
  twinScene = null
})
</script>

<template>
  <div class="twin-layout">
    <!-- Left 3D Equipment Twin Viewport -->
    <div class="panel twin-viewport">
      <div class="panel-header">
        <div class="h-left">
          <Cpu :size="14" class="text-cyan" />
          <span>半导体晶圆检测设备三维数字孪生 (FOUP · 机械臂 · XY-θ 检测平台 · 电子束柱)</span>
          <span class="badge badge-amber">仿真设备遥测 [SIM]</span>
        </div>
        <div class="controls">
          <button class="btn" @click="store.toggleWsPause()">
            <Play v-if="store.wsPaused" :size="13" />
            <Pause v-else :size="13" />
            {{ store.wsPaused ? '继续仿真' : '暂停' }}
          </button>
          <select
            class="select"
            :value="store.wsSpeedHz"
            @change="store.setWsSpeed(Number(($event.target as HTMLSelectElement).value))"
          >
            <option :value="1">1 Hz</option>
            <option :value="2">2 Hz (默认)</option>
            <option :value="5">5 Hz (高速)</option>
          </select>
          <button class="btn" @click="twinScene?.resetCamera()"><RotateCcw :size="13" /> 重置视角</button>
        </div>
      </div>

      <div class="canvas-wrap">
        <div ref="canvasHost" class="twin-canvas" data-testid="equipment-webgl-canvas"></div>
        <!-- Phase Pipeline Bar -->
        <div class="phase-strip">
          <div
            v-for="p in PHASES"
            :key="p.code"
            class="phase-pill"
            :class="{ active: eq?.phase === p.code }"
          >
            {{ p.label }}
          </div>
        </div>
      </div>
    </div>

    <!-- Right Real-Time Kinematics & Telemetry Readout -->
    <aside class="twin-sidebar">
      <div class="panel">
        <div class="panel-header">
          <span>运动学与腔室状态</span>
          <span class="badge badge-cyan mono">Cycle #{{ eq?.cycleCount ?? 1 }}</span>
        </div>
        <div class="side-body">
          <div class="sim-disclaimer">
            本模块机械臂运动轨迹、腔室真空度、承载台温控为 WebSocket 实时推送的仿真设备数据，用于演示数字孪生联动。
          </div>

          <div class="kpi-grid two-col">
            <div class="kpi-card">
              <div class="kpi-label">当前阶段</div>
              <div class="kpi-value small-val" style="color: #22d3ee">{{ eq?.phaseLabel ?? '连接中...' }}</div>
            </div>
            <div class="kpi-card">
              <div class="kpi-label">晶圆位置</div>
              <div class="kpi-value small-val">{{ eq?.kinematics.waferLocation.toUpperCase() ?? '-' }}</div>
            </div>
            <div class="kpi-card">
              <div class="kpi-label">腔室真空度 [SIM]</div>
              <div class="kpi-value small-val">{{ eq ? eq.telemetry.vacuumTorr.toExponential(2) : '-' }}</div>
            </div>
            <div class="kpi-card">
              <div class="kpi-label">承载台温度 [SIM]</div>
              <div class="kpi-value small-val">{{ eq ? `${eq.telemetry.chuckTempC.toFixed(2)} °C` : '-' }}</div>
            </div>
            <div class="kpi-card">
              <div class="kpi-label">电子束流 [SIM]</div>
              <div class="kpi-value small-val">{{ eq ? `${eq.telemetry.beamCurrentPa} pA` : '-' }}</div>
            </div>
            <div class="kpi-card">
              <div class="kpi-label">聚焦误差 [SIM]</div>
              <div
                class="kpi-value small-val"
                :style="{ color: Math.abs(eq?.telemetry.focusErrorNm ?? 0) > 12 ? '#fb7185' : '#34d399' }"
              >
                {{ eq ? `${eq.telemetry.focusErrorNm >= 0 ? '+' : ''}${eq.telemetry.focusErrorNm} nm` : '-' }}
              </div>
            </div>
          </div>

          <div class="kin-table mono">
            <div><span>Stage X / Y</span><strong>{{ eq?.kinematics.stageX ?? 0 }} / {{ eq?.kinematics.stageY ?? 0 }} mm</strong></div>
            <div><span>Stage θ</span><strong>{{ eq?.kinematics.stageTheta ?? 0 }}°</strong></div>
            <div><span>机械臂转角</span><strong>{{ eq ? (eq.kinematics.robotBaseAngle * 57.3).toFixed(1) : '0.0' }}°</strong></div>
            <div><span>伸缩行程</span><strong>{{ eq ? (eq.kinematics.robotArmExtend * 100).toFixed(0) : '0' }}%</strong></div>
            <div><span>扫描进度</span><strong>{{ eq?.scanProgressPct ?? 0 }}%</strong></div>
          </div>
        </div>
      </div>

      <div class="panel chart-panel">
        <div class="panel-header">
          <span>XY 承载台实时运动轨迹 (WebSocket)</span>
        </div>
        <div class="chart-body">
          <EChartBox :option="stageChartOption" />
        </div>
      </div>
    </aside>
  </div>
</template>

<style scoped>
.twin-layout {
  height: 100%;
  display: grid;
  grid-template-columns: 1fr 340px;
  gap: 10px;
  min-height: 0;
}
.twin-viewport {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}
.h-left {
  display: flex;
  align-items: center;
  gap: 8px;
}
.text-cyan {
  color: #22d3ee;
}
.controls {
  display: flex;
  align-items: center;
  gap: 6px;
}
.canvas-wrap {
  flex: 1;
  position: relative;
  min-height: 0;
}
.twin-canvas {
  width: 100%;
  height: 100%;
}
.phase-strip {
  position: absolute;
  left: 10px;
  right: 10px;
  bottom: 10px;
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  pointer-events: none;
}
.phase-pill {
  padding: 4px 9px;
  border-radius: 999px;
  font-size: 11px;
  background: rgba(7, 11, 18, 0.84);
  border: 1px solid rgba(148, 163, 184, 0.2);
  color: #64748b;
}
.phase-pill.active {
  background: rgba(34, 211, 238, 0.18);
  border-color: #22d3ee;
  color: #e0f2fe;
  font-weight: 600;
}
.twin-sidebar {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 0;
}
.side-body {
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.sim-disclaimer {
  font-size: 10px;
  color: #fbbf24;
  background: rgba(245, 158, 11, 0.1);
  border-left: 2px solid #f59e0b;
  padding: 5px 7px;
  border-radius: 0 4px 4px 0;
}
.two-col {
  grid-template-columns: 1fr 1fr;
}
.small-val {
  font-size: 13px;
}
.kin-table {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 11px;
  background: rgba(10, 16, 25, 0.8);
  border: 1px solid rgba(148, 163, 184, 0.12);
  border-radius: 6px;
  padding: 8px 10px;
}
.kin-table > div {
  display: flex;
  justify-content: space-between;
  color: #94a3b8;
}
.kin-table strong {
  color: #e2e8f0;
}
.chart-panel {
  flex: 1;
  min-height: 150px;
  display: flex;
  flex-direction: column;
}
.chart-body {
  flex: 1;
  min-height: 0;
  padding: 6px;
}
</style>
