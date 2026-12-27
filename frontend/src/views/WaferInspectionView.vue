<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { Crosshair, Eye, Layers, RotateCcw, Scissors, Sparkles } from 'lucide-vue-next'
import { WaferInspectionScene, type DieFilterMode, type WaferRenderMode } from '@/engine/waferScene'
import { useAppStore } from '@/stores/appStore'
import { api } from '@/services/api'
import type { BoxSelectionStats, SelectedDieInfo, SemPrediction } from '@/types'

const store = useAppStore()
const canvasHost = ref<HTMLDivElement | null>(null)
let waferScene: WaferInspectionScene | null = null

const renderMode = ref<WaferRenderMode>('map')
const dieFilter = ref<DieFilterMode>('all')
const crossSection = ref(100)
const selectedDie = ref<SelectedDieInfo | null>(null)
const boxStats = ref<BoxSelectionStats | null>(null)

// Quick independent Carinthia SEM preview card on right inspector
const previewSemIdx = ref(0)
const previewPred = ref<SemPrediction | null>(null)
const previewLoading = ref(false)

const previewSem = computed(() => {
  if (store.semSamples.length === 0) return null
  return store.semSamples[previewSemIdx.value % store.semSamples.length]
})

async function runQuickSemInfer(): Promise<void> {
  if (!previewSem.value) return
  previewLoading.value = true
  try {
    const res = await api.inferSemSample(previewSem.value.id)
    previewPred.value = res.prediction
  } catch {
    previewPred.value = null
  } finally {
    previewLoading.value = false
  }
}

function nextSemPreview(): void {
  if (store.semSamples.length === 0) return
  previewSemIdx.value = (previewSemIdx.value + 1) % store.semSamples.length
  previewPred.value = null
  runQuickSemInfer()
}

onMounted(() => {
  if (!canvasHost.value) return
  waferScene = new WaferInspectionScene(canvasHost.value, {
    onDiePicked: (die) => {
      selectedDie.value = die
    },
    onBoxSelected: (stats) => {
      boxStats.value = stats
    },
    onHudUpdate: (metrics) => {
      store.updateRenderHud(metrics)
    },
  })

  if (store.activeWafer?.matrix) {
    waferScene.loadWaferMatrix(store.activeWafer.matrix)
  }
  if (store.semSamples.length > 0 && store.onnxLoaded) {
    runQuickSemInfer()
  }
})

watch(
  () => store.activeWafer,
  (w) => {
    if (w?.matrix && waferScene) {
      waferScene.loadWaferMatrix(w.matrix)
    }
  },
)

watch(
  () => store.semSamples.length,
  (len) => {
    if (len > 0 && !previewPred.value && store.onnxLoaded) {
      runQuickSemInfer()
    }
  },
)

watch(renderMode, (m) => waferScene?.setRenderMode(m))
watch(dieFilter, (f) => waferScene?.setDieFilter(f))
watch(crossSection, (v) => waferScene?.setCrossSection(v / 100))

onUnmounted(() => {
  waferScene?.dispose()
  waferScene = null
})
</script>

<template>
  <div class="inspection-layout">
    <!-- Center 3D WebGL Wafer Viewport -->
    <div class="viewport-panel panel">
      <div class="panel-header">
        <div class="header-left">
          <Layers :size="14" class="text-cyan" />
          <span>Three.js 三维晶圆检测视口</span>
          <span v-if="store.activeWafer" class="badge badge-cyan">
            {{ store.activeWafer.id }} · {{ store.activeWafer.failureType }} ({{ store.activeWafer.failureTypeZh }})
          </span>
        </div>

        <div class="toolbar">
          <select
            class="select wafer-select"
            :value="store.activeWafer?.id"
            @change="store.selectWafer(($event.target as HTMLSelectElement).value)"
          >
            <option v-for="w in store.wafers.slice(0, 60)" :key="w.id" :value="w.id">
              {{ w.id }} | {{ w.failureType }} | 良率 {{ w.yieldRate }}%
            </option>
          </select>

          <div class="btn-group">
            <button class="btn" :class="{ 'btn-active': renderMode === 'map' }" @click="renderMode = 'map'">
              晶圆图
            </button>
            <button class="btn" :class="{ 'btn-active': renderMode === 'scatter' }" @click="renderMode = 'scatter'">
              缺陷散点
            </button>
            <button class="btn" :class="{ 'btn-active': renderMode === 'heatmap' }" @click="renderMode = 'heatmap'">
              密度热力图
            </button>
          </div>

          <div class="btn-group">
            <button class="btn" :class="{ 'btn-active': dieFilter === 'all' }" @click="dieFilter = 'all'">全部</button>
            <button class="btn" :class="{ 'btn-active': dieFilter === 'pass' }" @click="dieFilter = 'pass'">良品</button>
            <button class="btn" :class="{ 'btn-active': dieFilter === 'fail' }" @click="dieFilter = 'fail'">失效</button>
          </div>

          <button class="btn" title="俯视图" @click="waferScene?.setTopView()"><Eye :size="13" />俯视</button>
          <button class="btn" title="重置视角" @click="waferScene?.resetCamera()"><RotateCcw :size="13" /></button>
        </div>
      </div>

      <div class="canvas-wrapper">
        <div ref="canvasHost" class="webgl-canvas-host" data-testid="wafer-webgl-canvas"></div>

        <!-- Floating Cross-section & Interaction Controls Overlay -->
        <div class="overlay-bottom-left">
          <div class="clip-control">
            <Scissors :size="13" class="text-cyan" />
            <span>X 轴剖视裁剪:</span>
            <input v-model.number="crossSection" type="range" min="5" max="100" step="1" />
            <span class="mono">{{ crossSection }}%</span>
          </div>
          <div class="hint-text">
            左键旋转 · 滚轮缩放 · 单击晶粒拾取 (O(1) 网格索引) · <kbd>Shift</kbd>+拖拽框选统计
          </div>
        </div>

        <!-- Legend Overlay -->
        <div class="overlay-top-left mono">
          <div class="legend-item"><span class="swatch pass"></span> 正常晶粒 (Pass = 1)</div>
          <div class="legend-item"><span class="swatch fail"></span> 失效晶粒 (Fail = 2)</div>
          <div class="legend-item"><span class="swatch pick"></span> 当前拾取 / 框选高亮</div>
        </div>
      </div>
    </div>

    <!-- Right Contextual Inspector Panel -->
    <aside class="inspector-col">
      <!-- Wafer Metadata KPIs -->
      <div class="panel inspector-card">
        <div class="panel-header">
          <span>晶圆检测信息 (WM-811K)</span>
          <span class="badge badge-emerald">真实数据</span>
        </div>
        <div v-if="store.activeWafer" class="card-body">
          <div class="meta-row">
            <span class="meta-k">Wafer ID</span>
            <span class="meta-v mono">{{ store.activeWafer.id }}</span>
          </div>
          <div class="meta-row">
            <span class="meta-k">批次 Lot</span>
            <span class="meta-v mono">{{ store.activeWafer.lotName }}</span>
          </div>
          <div class="meta-row">
            <span class="meta-k">失效模式</span>
            <span class="badge badge-rose">{{ store.activeWafer.failureType }} · {{ store.activeWafer.failureTypeZh }}</span>
          </div>
          <div class="meta-row">
            <span class="meta-k">矩阵分辨率</span>
            <span class="meta-v mono">{{ store.activeWafer.rows }} × {{ store.activeWafer.cols }}</span>
          </div>

          <div class="kpi-grid two-col" style="margin-top: 8px">
            <div class="kpi-card">
              <div class="kpi-label">总晶粒 (Die Count)</div>
              <div class="kpi-value">{{ store.activeWafer.totalDies.toLocaleString() }}</div>
            </div>
            <div class="kpi-card">
              <div class="kpi-label">良率 (Yield)</div>
              <div class="kpi-value" :style="{ color: store.activeWafer.yieldRate >= 85 ? '#34d399' : '#fb7185' }">
                {{ store.activeWafer.yieldRate }}%
              </div>
            </div>
            <div class="kpi-card">
              <div class="kpi-label">正常晶粒 (Pass)</div>
              <div class="kpi-value" style="color: #34d399">{{ store.activeWafer.passDies.toLocaleString() }}</div>
            </div>
            <div class="kpi-card">
              <div class="kpi-label">失效晶粒 (Fail)</div>
              <div class="kpi-value" style="color: #fb7185">{{ store.activeWafer.failDies.toLocaleString() }}</div>
            </div>
          </div>

          <!-- Selected Die or Box Selection readout -->
          <div v-if="selectedDie" class="selection-box">
            <div class="sel-title"><Crosshair :size="12" /> 已拾取晶粒 #{{ selectedDie.index }}</div>
            <div class="sel-grid mono">
              <span>坐标: ({{ selectedDie.row }}, {{ selectedDie.col }})</span>
              <span :style="{ color: selectedDie.status === 2 ? '#fb7185' : '#34d399' }">
                状态: {{ selectedDie.status === 2 ? 'FAIL' : 'PASS' }}
              </span>
              <span>局部失效密度: {{ selectedDie.density }}%</span>
            </div>
          </div>

          <div v-if="boxStats" class="selection-box box-cyan">
            <div class="sel-title">框选区域统计 (Spatial Grid)</div>
            <div class="sel-grid mono">
              <span>选中晶粒: {{ boxStats.totalDies }}</span>
              <span>失效: {{ boxStats.failDies }}</span>
              <span>区良率: {{ boxStats.yieldRate }}%</span>
            </div>
          </div>
        </div>
      </div>

      <!-- Independent Carinthia SEM Defect Library Quick Card -->
      <div class="panel inspector-card sem-card">
        <div class="panel-header">
          <span>SEM 缺陷图像库 & AI 分类</span>
          <span class="badge badge-purple">Carinthia 独立源</span>
        </div>
        <div class="card-body">
          <div class="honesty-note">
            说明: Carinthia SEM 为英飞凌公开的独立显微数据集，不对应上方 WM-811K 单颗晶粒。
          </div>

          <div v-if="previewSem" class="sem-preview-wrap">
            <img :src="previewSem.imageUrl" :alt="previewSem.id" class="sem-thumb" />
            <div class="sem-meta">
              <div class="mono sem-id">{{ previewSem.id }}</div>
              <div class="sem-gt">真实类别: <strong>{{ previewSem.groundTruthClass }}</strong></div>
              <div v-if="previewPred" class="sem-pred">
                <span class="badge badge-cyan">
                  <Sparkles :size="11" /> AI: {{ previewPred.predictedClass }}
                </span>
                <div class="conf-row mono">
                  <span>Confidence: <strong>{{ previewPred.confidencePct }}%</strong></span>
                  <span class="lat">{{ previewPred.latencyMs }}ms</span>
                </div>
                <div class="conf-bar-bg">
                  <div class="conf-bar-fill" :style="{ width: `${previewPred.confidencePct}%` }"></div>
                </div>
              </div>
              <div v-else-if="previewLoading" class="sem-gt">ONNX 推理中...</div>
            </div>
          </div>

          <div class="sem-actions">
            <button class="btn" @click="nextSemPreview">切换 SEM 样本</button>
            <button class="btn btn-primary" @click="store.activeTab = 'defects'">进入缺陷分析实验室</button>
          </div>
        </div>
      </div>
    </aside>
  </div>
</template>

<style scoped>
.inspection-layout {
  height: 100%;
  display: grid;
  grid-template-columns: 1fr 330px;
  gap: 10px;
  min-height: 0;
}
.viewport-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}
.header-left {
  display: flex;
  align-items: center;
  gap: 8px;
}
.text-cyan {
  color: #22d3ee;
}
.toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.wafer-select {
  max-width: 210px;
}
.btn-group {
  display: inline-flex;
  gap: 3px;
}
.btn-group .btn {
  padding: 4px 8px;
  font-size: 11px;
}
.canvas-wrapper {
  flex: 1;
  position: relative;
  min-height: 0;
}
.webgl-canvas-host {
  width: 100%;
  height: 100%;
}
.overlay-top-left {
  position: absolute;
  top: 10px;
  left: 10px;
  background: rgba(7, 11, 18, 0.82);
  border: 1px solid rgba(148, 163, 184, 0.16);
  border-radius: 6px;
  padding: 6px 10px;
  font-size: 11px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  pointer-events: none;
}
.legend-item {
  display: flex;
  align-items: center;
  gap: 6px;
  color: #cbd5e1;
}
.swatch {
  width: 10px;
  height: 10px;
  border-radius: 2px;
  display: inline-block;
}
.swatch.pass {
  background: #14b8a6;
}
.swatch.fail {
  background: #f43f5e;
}
.swatch.pick {
  background: #facc15;
}
.overlay-bottom-left {
  position: absolute;
  left: 10px;
  bottom: 10px;
  background: rgba(7, 11, 18, 0.86);
  border: 1px solid rgba(56, 189, 248, 0.24);
  border-radius: 7px;
  padding: 7px 10px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.clip-control {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  color: #cbd5e1;
}
.clip-control input[type='range'] {
  width: 120px;
  accent-color: #22d3ee;
}
.hint-text {
  font-size: 10px;
  color: #64748b;
}
.hint-text kbd {
  background: #1e293b;
  padding: 1px 4px;
  border-radius: 3px;
  color: #cbd5e1;
}
.inspector-col {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 0;
  overflow-y: auto;
}
.inspector-card .card-body {
  padding: 10px 12px;
}
.meta-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 3px 0;
  font-size: 12px;
}
.meta-k {
  color: #94a3b8;
}
.meta-v {
  color: #e2e8f0;
  font-weight: 600;
}
.two-col {
  grid-template-columns: 1fr 1fr;
}
.selection-box {
  margin-top: 8px;
  padding: 7px 9px;
  border-radius: 6px;
  background: rgba(250, 204, 21, 0.08);
  border: 1px solid rgba(250, 204, 21, 0.3);
}
.selection-box.box-cyan {
  background: rgba(34, 211, 238, 0.08);
  border-color: rgba(34, 211, 238, 0.35);
}
.sel-title {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  font-weight: 600;
  color: #f8fafc;
  margin-bottom: 4px;
}
.sel-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 11px;
  color: #cbd5e1;
}
.honesty-note {
  font-size: 10px;
  color: #94a3b8;
  background: rgba(168, 85, 247, 0.09);
  border-left: 2px solid #a855f7;
  padding: 4px 7px;
  margin-bottom: 8px;
  border-radius: 0 4px 4px 0;
}
.sem-preview-wrap {
  display: flex;
  gap: 10px;
  align-items: center;
  margin-bottom: 10px;
}
.sem-thumb {
  width: 96px;
  height: 96px;
  object-fit: cover;
  border-radius: 6px;
  border: 1px solid rgba(148, 163, 184, 0.25);
  background: #020617;
  flex-shrink: 0;
}
.sem-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.sem-id {
  font-size: 12px;
  font-weight: 700;
  color: #e2e8f0;
}
.sem-gt {
  font-size: 11px;
  color: #94a3b8;
}
.conf-row {
  display: flex;
  justify-content: space-between;
  font-size: 11px;
  margin-top: 4px;
  color: #e2e8f0;
}
.lat {
  color: #22d3ee;
}
.conf-bar-bg {
  height: 5px;
  background: #1e293b;
  border-radius: 3px;
  overflow: hidden;
  margin-top: 3px;
}
.conf-bar-fill {
  height: 100%;
  background: linear-gradient(90deg, #06b6d4, #10b981);
}
.sem-actions {
  display: flex;
  gap: 6px;
}
.sem-actions .btn {
  flex: 1;
  font-size: 11px;
}
</style>
