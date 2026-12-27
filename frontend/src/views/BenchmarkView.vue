<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { Download, Gauge, Play, RefreshCw, Zap } from 'lucide-vue-next'
import {
  WaferBenchmarkEngine,
  type BenchGeometryStrategy,
  type BenchShadingMode,
} from '@/engine/benchmarkEngine'
import EChartBox from '@/components/EChartBox.vue'
import { useAppStore } from '@/stores/appStore'
import { api } from '@/services/api'
import type { BenchmarkTrialResult, RenderHudMetrics } from '@/types'

const store = useAppStore()
const canvasHost = ref<HTMLDivElement | null>(null)
let engine: WaferBenchmarkEngine | null = null

// Interactive stress parameters
const dieCount = ref(100_000)
const geometryStrategy = ref<BenchGeometryStrategy>('instanced_mesh')
const shadingMode = ref<BenchShadingMode>('glsl_shader')
const useWorker = ref(true)
const enableLod = ref(true)
const enableFrustumCulling = ref(true)

const applying = ref(false)
const lastBuildMs = ref(0)
const lastGpuUploadMs = ref(0)
const lastDeltaUpdateMs = ref(0)

const hud = ref<RenderHudMetrics>({
  fps: 60,
  avgFrameMs: 16.6,
  p99FrameMs: 18.0,
  drawCalls: 1,
  triangles: 0,
  activeDies: 0,
  failedDies: 0,
  bufferMemoryMb: 0,
  lodLevel: 'LOD-0',
})

// Automated 6-dimension benchmark suite state
const suiteRunning = ref(false)
const suiteProgressPct = ref(0)
const suiteProgressMsg = ref('点击右侧“一键运行 6 维性能基准实验”收集真实 WebGL 实测数据')
const suiteResults = ref<BenchmarkTrialResult[]>([])

const fpsComparisonOption = computed(() => {
  const drawTrials = suiteResults.value.filter((r) => r.dimension === 'DrawCalls')
  return {
    backgroundColor: 'transparent',
    grid: { top: 24, left: 42, right: 16, bottom: 32 },
    tooltip: { trigger: 'axis', backgroundColor: '#0f172a', borderColor: '#334155', textStyle: { color: '#e2e8f0', fontSize: 11 } },
    xAxis: {
      type: 'category',
      data: drawTrials.map((t) => t.label),
      axisLabel: { color: '#94a3b8', fontSize: 10 },
      axisLine: { lineStyle: { color: '#1e293b' } },
    },
    yAxis: [
      {
        type: 'value',
        name: 'FPS',
        nameTextStyle: { color: '#22d3ee', fontSize: 10 },
        axisLabel: { color: '#64748b', fontSize: 9 },
        splitLine: { lineStyle: { color: 'rgba(148,163,184,0.08)' } },
      },
      {
        type: 'value',
        name: 'P99 (ms)',
        nameTextStyle: { color: '#f43f5e', fontSize: 10 },
        axisLabel: { color: '#64748b', fontSize: 9 },
        splitLine: { show: false },
      },
    ],
    series: [
      {
        name: 'FPS',
        type: 'bar',
        barMaxWidth: 28,
        data: drawTrials.map((t) => t.fps),
        itemStyle: { color: '#22d3ee', borderRadius: [4, 4, 0, 0] },
      },
      {
        name: 'P99 帧耗时 (ms)',
        type: 'line',
        yAxisIndex: 1,
        data: drawTrials.map((t) => t.p99FrameMs),
        lineStyle: { color: '#f43f5e', width: 2 },
        itemStyle: { color: '#f43f5e' },
      },
    ],
  }
})

const speedupChartOption = computed(() => {
  const dims = ['DataLayout', 'Threading', 'DynamicUpdate', 'Shading', 'SpatialPicking']
  const pairs = dims
    .map((d) => {
      const base = suiteResults.value.find((r) => r.dimension === d && r.variant === 'baseline')
      const opt = suiteResults.value.find((r) => r.dimension === d && r.variant === 'optimized')
      if (!base || !opt) return null
      return {
        name: base.dimensionZh,
        baseline: base.extraMetricValue,
        optimized: opt.extraMetricValue,
      }
    })
    .filter((x): x is { name: string; baseline: number; optimized: number } => x !== null)

  return {
    backgroundColor: 'transparent',
    grid: { top: 26, left: 46, right: 16, bottom: 26 },
    legend: { top: 0, textStyle: { color: '#94a3b8', fontSize: 10 } },
    tooltip: { trigger: 'axis', backgroundColor: '#0f172a', borderColor: '#334155', textStyle: { color: '#e2e8f0', fontSize: 11 } },
    xAxis: {
      type: 'category',
      data: pairs.map((p) => p.name),
      axisLabel: { color: '#94a3b8', fontSize: 10 },
      axisLine: { lineStyle: { color: '#1e293b' } },
    },
    yAxis: {
      type: 'value',
      name: '耗时 (ms)',
      nameTextStyle: { color: '#64748b', fontSize: 9 },
      axisLabel: { color: '#64748b', fontSize: 9 },
      splitLine: { lineStyle: { color: 'rgba(148,163,184,0.08)' } },
    },
    series: [
      {
        name: '基准方案 (ms)',
        type: 'bar',
        barMaxWidth: 22,
        data: pairs.map((p) => p.baseline),
        itemStyle: { color: '#f43f5e', borderRadius: [3, 3, 0, 0] },
      },
      {
        name: '优化方案 (ms)',
        type: 'bar',
        barMaxWidth: 22,
        data: pairs.map((p) => p.optimized),
        itemStyle: { color: '#10b981', borderRadius: [3, 3, 0, 0] },
      },
    ],
  }
})

async function applyLiveStressConfig(): Promise<void> {
  if (!engine) return
  applying.value = true
  try {
    const res = await engine.applyConfig({
      dieCount: dieCount.value,
      geometryStrategy: geometryStrategy.value,
      shadingMode: shadingMode.value,
      useWorker: useWorker.value,
      incrementalUpdate: true,
      enableLod: enableLod.value,
      enableFrustumCulling: enableFrustumCulling.value,
    })
    lastBuildMs.value = Number(res.dataBuildMs.toFixed(2))
    lastGpuUploadMs.value = Number(res.gpuUploadMs.toFixed(2))
  } finally {
    applying.value = false
  }
}

function triggerDeltaTest(incremental: boolean): void {
  if (!engine) return
  lastDeltaUpdateMs.value = Number(engine.triggerIncrementalUpdate(1024, incremental).toFixed(3))
  store.pushLocalEvent(
    'INFO',
    'BENCH',
    `${incremental ? 'GPU Buffer 增量更新 (1024 脏晶粒)' : '全量重建 Buffer'} 实测耗时: ${lastDeltaUpdateMs.value} ms`,
  )
}

async function runFullBenchmarkSuite(): Promise<void> {
  if (!engine || suiteRunning.value) return
  suiteRunning.value = true
  suiteProgressPct.value = 5
  try {
    const res = await engine.runAutomatedSuite(Math.min(Math.max(dieCount.value, 50_000), 200_000), (msg, pct) => {
      suiteProgressMsg.value = msg
      suiteProgressPct.value = pct
    })
    suiteResults.value = res
    store.pushLocalEvent('INFO', 'BENCH', `完成 6 维 WebGL 性能优化对比实验 (${res.length} 组实测数据)`)
  } finally {
    suiteRunning.value = false
  }
}

function exportMarkdownReport(): void {
  if (suiteResults.value.length === 0) return
  const lines = [
    '# WaferVision WebGL 渲染性能优化实测报告',
    `- GPU Renderer: ${store.gpuRenderer}`,
    `- WebGL: ${store.webglVersion}`,
    `- 生成时间: ${new Date().toISOString()}`,
    '',
    '| 优化维度 | 方案 | 总晶粒数 (Die) | 失效晶粒数 | FPS | P99 帧耗时 (ms) | Draw Calls | 缓冲内存 (MB) | 核心指标 | 说明 |',
    '|---|---|---:|---:|---:|---:|---:|---:|---|---|',
    ...suiteResults.value.map(
      (r) =>
        `| ${r.dimensionZh} | ${r.label} | ${r.dieCount.toLocaleString()} | ${r.failedCount.toLocaleString()} | ${r.fps} | ${r.p99FrameMs} | ${r.drawCalls} | ${r.memoryMb} | ${r.extraMetricName}: ${r.extraMetricValue} ${r.extraMetricUnit} | ${r.note} |`,
    ),
  ]
  const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `wafervision-benchmark-${Date.now()}.md`
  a.click()
  URL.revokeObjectURL(url)
}

onMounted(async () => {
  if (!canvasHost.value) return
  engine = new WaferBenchmarkEngine(canvasHost.value, (m) => {
    hud.value = m
    store.updateRenderHud(m)
  })

  // Load 6 real WM-811K matrices as multi-wafer stress tiling templates
  const sampleIds = store.wafers
    .filter((w) => w.failureType !== 'none')
    .slice(0, 6)
    .map((w) => w.id)
  const details = await Promise.all(sampleIds.map((id) => api.getWafer(id).catch(() => null)))
  const templates = details.filter((d): d is NonNullable<typeof d> => d !== null).map((d) => d.matrix)
  engine.setTemplates(templates)
  await applyLiveStressConfig()
})

onUnmounted(() => {
  engine?.dispose()
  engine = null
})
</script>

<template>
  <div class="bench-layout">
    <!-- Top Section: Live Stress Viewport + Interactive Control Deck -->
    <div class="bench-top">
      <div class="panel stress-viewport">
        <div class="panel-header">
          <div class="h-left">
            <Gauge :size="14" class="text-cyan" />
            <span>百万级晶圆阵列 WebGL 2.0 渲染压力测试视口</span>
            <span class="badge badge-cyan mono">{{ hud.lodLevel }}</span>
          </div>
          <div class="h-metrics mono">
            <span class="badge badge-emerald">{{ hud.fps }} FPS</span>
            <span class="badge badge-slate">P99: {{ hud.p99FrameMs }}ms</span>
            <span class="badge badge-purple">Draw Calls: {{ hud.drawCalls }}</span>
            <span class="badge badge-amber">Mem: {{ hud.bufferMemoryMb }} MB</span>
          </div>
        </div>

        <div class="canvas-wrap">
          <div ref="canvasHost" class="stress-canvas" data-testid="benchmark-webgl-canvas"></div>
          <div class="stress-overlay mono">
            <div>总渲染晶粒数 (Die Count): <strong>{{ hud.activeDies.toLocaleString() }}</strong></div>
            <div>失效晶粒数 (Fail Count): <strong style="color: #fb7185">{{ hud.failedDies.toLocaleString() }}</strong></div>
            <div>注: 严格区分晶粒总数与失效晶粒数；数据基于真实 WM-811K 晶圆图拼接构造。</div>
          </div>
        </div>
      </div>

      <!-- Right Control Panel -->
      <div class="panel control-panel">
        <div class="panel-header">
          <span>实时压力与优化参数控制</span>
          <button
            class="btn btn-primary"
            :disabled="suiteRunning"
            data-testid="run-benchmark-suite-btn"
            @click="runFullBenchmarkSuite"
          >
            <Play :size="12" /> {{ suiteRunning ? `测试中 ${suiteProgressPct}%` : '一键运行 6 维对比实验' }}
          </button>
        </div>

        <div class="ctrl-body">
          <div class="ctrl-row">
            <label>晶粒压力规模</label>
            <div class="pill-group">
              <button
                v-for="n in [10000, 100000, 500000, 1000000]"
                :key="n"
                class="btn btn-mini"
                :class="{ 'btn-active': dieCount === n }"
                @click="dieCount = n; if (n >= 500000 && geometryStrategy === 'individual_mesh') geometryStrategy = 'points'; applyLiveStressConfig()"
              >
                {{ n >= 1000000 ? '100万' : `${n / 1000}K` }}
              </button>
            </div>
          </div>

          <div class="ctrl-row">
            <label>渲染几何策略</label>
            <select v-model="geometryStrategy" class="select" @change="applyLiveStressConfig">
              <option value="individual_mesh">独立 Mesh 基准 (安全上限 4K)</option>
              <option value="instanced_mesh">InstancedMesh GPU 实例化</option>
              <option value="points">GPU Points 点云 (支持百万级)</option>
            </select>
          </div>

          <div class="ctrl-row">
            <label>着色计算方式</label>
            <select v-model="shadingMode" class="select" @change="applyLiveStressConfig">
              <option value="glsl_shader">自定义 GLSL Shader (GPU 并行)</option>
              <option value="cpu_color">CPU 逐实例计算颜色 (基准)</option>
            </select>
          </div>

          <div class="toggle-grid">
            <label class="toggle-item">
              <input v-model="useWorker" type="checkbox" @change="applyLiveStressConfig" />
              <span>Web Worker 零拷贝解析</span>
            </label>
            <label class="toggle-item">
              <input v-model="enableLod" type="checkbox" @change="applyLiveStressConfig" />
              <span>距离自适应 LOD 降级</span>
            </label>
            <label class="toggle-item">
              <input v-model="enableFrustumCulling" type="checkbox" @change="applyLiveStressConfig" />
              <span>分块视锥裁剪 (4 象限)</span>
            </label>
          </div>

          <div class="delta-actions">
            <button class="btn" :disabled="applying" @click="applyLiveStressConfig">
              <RefreshCw :size="12" /> 重载视口 ({{ lastBuildMs }}ms)
            </button>
            <button class="btn" @click="triggerDeltaTest(true)">
              <Zap :size="12" /> 增量更新 1K 脏晶粒
            </button>
            <button class="btn btn-danger" @click="triggerDeltaTest(false)">
              全量重建对比
            </button>
          </div>

          <div class="build-stats mono">
            <span>数据构建: {{ lastBuildMs }}ms</span>
            <span>GPU 上传: {{ lastGpuUploadMs }}ms</span>
            <span>最近增量/全量更新: {{ lastDeltaUpdateMs }}ms</span>
          </div>

          <div class="progress-box">
            <div class="prog-text">{{ suiteProgressMsg }}</div>
            <div class="prog-bar"><div class="prog-fill" :style="{ width: `${suiteProgressPct}%` }"></div></div>
          </div>
        </div>
      </div>
    </div>

    <!-- Bottom Section: Comparative Charts & Results Table -->
    <div class="bench-bottom">
      <div class="panel chart-box">
        <div class="panel-header"><span>绘制调用策略对比 (FPS vs P99 帧耗时)</span></div>
        <div class="chart-inner"><EChartBox :option="fpsComparisonOption" /></div>
      </div>

      <div class="panel chart-box">
        <div class="panel-header"><span>基准 vs 优化方案关键耗时对比 (ms)</span></div>
        <div class="chart-inner"><EChartBox :option="speedupChartOption" /></div>
      </div>

      <div class="panel results-table-panel">
        <div class="panel-header">
          <span>6 维性能实测明细表 ({{ suiteResults.length }} 项)</span>
          <button class="btn btn-mini" :disabled="suiteResults.length === 0" @click="exportMarkdownReport">
            <Download :size="12" /> 导出 Markdown 报告
          </button>
        </div>
        <div class="results-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th>优化方向</th>
                <th>方案</th>
                <th>晶粒数</th>
                <th>FPS</th>
                <th>Draw Calls</th>
                <th>核心实测指标</th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="suiteResults.length === 0">
                <td colspan="6" style="text-align: center; color: #64748b; padding: 18px">
                  尚未运行基准实验 — 点击上方“一键运行 6 维对比实验”获取本机真实 WebGL2 实测数据
                </td>
              </tr>
              <tr v-for="(r, i) in suiteResults" :key="i">
                <td>{{ r.dimensionZh }}</td>
                <td>
                  <span
                    class="badge"
                    :class="r.variant === 'baseline' ? 'badge-rose' : r.variant === 'ultra' ? 'badge-purple' : 'badge-emerald'"
                  >
                    {{ r.label }}
                  </span>
                </td>
                <td class="mono">{{ r.dieCount.toLocaleString() }}</td>
                <td class="mono">{{ r.fps }}</td>
                <td class="mono">{{ r.drawCalls }}</td>
                <td class="mono" style="color: #67e8f9">
                  {{ r.extraMetricName }}: <strong>{{ r.extraMetricValue }} {{ r.extraMetricUnit }}</strong>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.bench-layout {
  height: 100%;
  display: grid;
  grid-template-rows: 1.15fr 0.95fr;
  gap: 10px;
  min-height: 0;
}
.bench-top {
  display: grid;
  grid-template-columns: 1fr 410px;
  gap: 10px;
  min-height: 0;
}
.stress-viewport,
.control-panel {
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
.h-metrics {
  display: flex;
  gap: 5px;
}
.canvas-wrap {
  flex: 1;
  position: relative;
  min-height: 0;
}
.stress-canvas {
  width: 100%;
  height: 100%;
}
.stress-overlay {
  position: absolute;
  left: 10px;
  bottom: 10px;
  background: rgba(7, 11, 18, 0.84);
  border: 1px solid rgba(56, 189, 248, 0.22);
  border-radius: 6px;
  padding: 6px 10px;
  font-size: 11px;
  color: #cbd5e1;
  line-height: 1.45;
  pointer-events: none;
}
.ctrl-body {
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  overflow-y: auto;
}
.ctrl-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: #cbd5e1;
}
.pill-group {
  display: flex;
  gap: 4px;
}
.btn-mini {
  padding: 4px 8px;
  font-size: 11px;
}
.toggle-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
  padding: 6px 8px;
  background: rgba(10, 16, 25, 0.7);
  border-radius: 6px;
  border: 1px solid rgba(148, 163, 184, 0.12);
}
.toggle-item {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: #cbd5e1;
  cursor: pointer;
}
.toggle-item input {
  accent-color: #22d3ee;
}
.delta-actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.delta-actions .btn {
  flex: 1;
  font-size: 11px;
  padding: 5px 8px;
}
.build-stats {
  display: flex;
  justify-content: space-between;
  font-size: 10px;
  color: #94a3b8;
}
.progress-box {
  background: rgba(15, 23, 38, 0.9);
  border: 1px solid rgba(148, 163, 184, 0.14);
  border-radius: 6px;
  padding: 6px 8px;
}
.prog-text {
  font-size: 11px;
  color: #67e8f9;
  margin-bottom: 5px;
}
.prog-bar {
  height: 5px;
  background: #1e293b;
  border-radius: 3px;
  overflow: hidden;
}
.prog-fill {
  height: 100%;
  background: linear-gradient(90deg, #06b6d4, #10b981);
  transition: width 0.2s ease;
}
.bench-bottom {
  display: grid;
  grid-template-columns: 1fr 1fr 1.45fr;
  gap: 10px;
  min-height: 0;
}
.chart-box,
.results-table-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}
.chart-inner {
  flex: 1;
  min-height: 0;
  padding: 6px;
}
.results-scroll {
  flex: 1;
  overflow: auto;
}
</style>
