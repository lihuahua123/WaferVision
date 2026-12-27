<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { Microscope, Sparkles, Upload, Zap, ZoomIn, ZoomOut } from 'lucide-vue-next'
import EChartBox from '@/components/EChartBox.vue'
import { useAppStore } from '@/stores/appStore'
import { api } from '@/services/api'
import type { SemBatchResult, SemPrediction, SemSample } from '@/types'

const store = useAppStore()
const selectedClass = ref('ALL')
const activeSample = ref<SemSample | null>(null)
const prediction = ref<SemPrediction | null>(null)
const inferring = ref(false)
const batchResult = ref<SemBatchResult | null>(null)
const batchRunning = ref(false)
const batchSize = ref(16)

// Microscope viewer controls
const zoom = ref(1)
const contrast = ref(105)
const brightness = ref(100)
const invertColors = ref(false)
const uploadPreviewUrl = ref<string | null>(null)
const uploadFilename = ref<string | null>(null)

const filteredSamples = computed(() => {
  if (selectedClass.value === 'ALL') return store.semSamples
  return store.semSamples.filter((s) => s.groundTruthClass === selectedClass.value)
})

const classDistOption = computed(() => {
  const classes = store.carinthiaStats?.classes || []
  return {
    backgroundColor: 'transparent',
    grid: { top: 18, left: 48, right: 16, bottom: 26 },
    tooltip: { trigger: 'axis', backgroundColor: '#0f172a', borderColor: '#334155', textStyle: { color: '#e2e8f0', fontSize: 11 } },
    xAxis: {
      type: 'category',
      data: classes.map((c) => c.className),
      axisLabel: { color: '#94a3b8', fontSize: 10 },
      axisLine: { lineStyle: { color: '#1e293b' } },
    },
    yAxis: {
      type: 'log',
      axisLabel: { color: '#64748b', fontSize: 9 },
      splitLine: { lineStyle: { color: 'rgba(148,163,184,0.08)' } },
    },
    series: [
      {
        name: 'Carinthia 全库图像数 (对数轴)',
        type: 'bar',
        barMaxWidth: 26,
        data: classes.map((c) => c.sourceCount),
        itemStyle: { color: '#a855f7', borderRadius: [4, 4, 0, 0] },
      },
    ],
  }
})

async function selectAndInfer(sample: SemSample): Promise<void> {
  uploadPreviewUrl.value = null
  uploadFilename.value = null
  activeSample.value = sample
  prediction.value = null
  inferring.value = true
  try {
    const res = await api.inferSemSample(sample.id)
    prediction.value = res.prediction
  } catch (err) {
    store.pushLocalEvent('CRITICAL', 'AI-SEM', `推理失败: ${String(err)}`)
  } finally {
    inferring.value = false
  }
}

async function runBatchBenchmark(): Promise<void> {
  batchRunning.value = true
  try {
    batchResult.value = await api.inferSemBatch({
      defectClass: selectedClass.value,
      limit: 48,
      batchSize: batchSize.value,
    })
  } catch (err) {
    store.pushLocalEvent('CRITICAL', 'AI-BATCH', `批量推理失败: ${String(err)}`)
  } finally {
    batchRunning.value = false
  }
}

async function onUploadFile(ev: Event): Promise<void> {
  const input = ev.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  uploadPreviewUrl.value = URL.createObjectURL(file)
  uploadFilename.value = file.name
  activeSample.value = null
  inferring.value = true
  try {
    const res = await api.inferSemUpload(file)
    prediction.value = res.prediction
  } catch (err) {
    store.pushLocalEvent('CRITICAL', 'AI-UPLOAD', `上传分类失败: ${String(err)}`)
  } finally {
    inferring.value = false
    input.value = ''
  }
}

onMounted(() => {
  if (store.semSamples.length > 0) {
    selectAndInfer(store.semSamples[0])
  }
})
</script>

<template>
  <div class="sem-layout">
    <!-- Left: Carinthia SEM Gallery -->
    <div class="panel gallery-panel">
      <div class="panel-header">
        <div class="h-left">
          <Microscope :size="14" class="text-purple" />
          <span>Carinthia SEM 缺陷库 ({{ store.carinthiaStats?.totalSourceImages ?? 4591 }} 真实显微图)</span>
        </div>
        <select v-model="selectedClass" class="select">
          <option value="ALL">全部 6 类</option>
          <option v-for="c in store.carinthiaStats?.classes || []" :key="c.className" :value="c.className">
            {{ c.className }} (库 {{ c.sourceCount }} 张)
          </option>
        </select>
      </div>

      <div class="honesty-banner">
        数据来源: Zenodo DOI 10.5281/zenodo.10696644 (英飞凌 / KAI / 萨拉热窝大学)，独立于 WM-811K 晶圆图，6 类为工业脱敏编号。
      </div>

      <div class="gallery-grid">
        <button
          v-for="item in filteredSamples"
          :key="item.id"
          type="button"
          class="sem-tile"
          :class="{ active: activeSample?.id === item.id }"
          @click="selectAndInfer(item)"
        >
          <img :src="item.imageUrl" :alt="item.id" loading="lazy" />
          <div class="tile-foot mono">
            <span>{{ item.groundTruthClass }}</span>
            <span>{{ item.width }}×{{ item.height }}</span>
          </div>
        </button>
      </div>
    </div>

    <!-- Center: Interactive SEM Microscopy Viewer -->
    <div class="panel viewer-panel">
      <div class="panel-header">
        <div class="h-left">
          <span>扫描电子显微镜 (SEM) 缺陷图像检视</span>
          <span v-if="activeSample" class="badge badge-purple mono">{{ activeSample.id }}</span>
          <span v-else-if="uploadFilename" class="badge badge-cyan mono">{{ uploadFilename }}</span>
        </div>
        <div class="viewer-tools">
          <button class="btn" @click="zoom = Math.max(0.5, Number((zoom - 0.25).toFixed(2)))"><ZoomOut :size="13" /></button>
          <span class="mono zoom-lbl">{{ Math.round(zoom * 100) }}%</span>
          <button class="btn" @click="zoom = Math.min(3.5, Number((zoom + 0.25).toFixed(2)))"><ZoomIn :size="13" /></button>
          <button class="btn" :class="{ 'btn-active': invertColors }" @click="invertColors = !invertColors">反相</button>
          <label class="btn upload-btn">
            <Upload :size="13" /> 上传 SEM 图
            <input type="file" accept="image/*" hidden @change="onUploadFile" />
          </label>
        </div>
      </div>

      <div class="sem-stage">
        <div class="crosshair-h"></div>
        <div class="crosshair-v"></div>
        <img
          v-if="uploadPreviewUrl || activeSample"
          :src="uploadPreviewUrl || activeSample?.imageUrl"
          alt="SEM Preview"
          class="sem-main-img"
          :style="{
            transform: `scale(${zoom})`,
            filter: `contrast(${contrast}%) brightness(${brightness}%) ${invertColors ? 'invert(1)' : ''}`,
          }"
        />
        <div v-else class="empty-stage">请选择左侧 Carinthia SEM 缺陷样本</div>
      </div>

      <div class="viewer-sliders mono">
        <label>
          对比度 {{ contrast }}%
          <input v-model.number="contrast" type="range" min="50" max="220" />
        </label>
        <label>
          亮度 {{ brightness }}%
          <input v-model.number="brightness" type="range" min="50" max="180" />
        </label>
        <span v-if="activeSample">
          原始分辨率: {{ activeSample.width }}×{{ activeSample.height }} · 均值灰度: {{ activeSample.meanIntensity }}
        </span>
      </div>
    </div>

    <!-- Right: ONNX Runtime AI Defect Classification & Batch Throughput -->
    <aside class="ai-col">
      <div class="panel">
        <div class="panel-header">
          <div class="h-left">
            <Sparkles :size="14" class="text-cyan" />
            <span>PyTorch → ONNX Runtime 实时推理</span>
          </div>
          <span class="badge badge-emerald mono">{{ store.onnxProvider.replace('ExecutionProvider', '') }}</span>
        </div>

        <div class="ai-body">
          <div v-if="prediction" class="pred-summary">
            <div class="pred-top">
              <div>
                <div class="kpi-label">AI 缺陷分类结果</div>
                <div class="pred-class mono">{{ prediction.predictedClass }}</div>
              </div>
              <div class="pred-conf">
                <div class="kpi-label">置信度 / 延迟</div>
                <div class="mono" style="font-size: 16px; font-weight: 700; color: #22d3ee">
                  {{ prediction.confidencePct }}%
                </div>
                <div class="mono" style="font-size: 11px; color: #94a3b8">{{ prediction.latencyMs }} ms</div>
              </div>
            </div>

            <div v-if="activeSample" class="gt-compare mono">
              <span>真实标签: <strong>{{ activeSample.groundTruthClass }}</strong></span>
              <span
                class="badge"
                :class="prediction.predictedClass === activeSample.groundTruthClass ? 'badge-emerald' : 'badge-rose'"
              >
                {{ prediction.predictedClass === activeSample.groundTruthClass ? '分类一致 ✓' : '存在偏差' }}
              </span>
            </div>

            <div class="prob-list">
              <div v-for="p in prediction.probabilities" :key="p.className" class="prob-row">
                <span class="mono prob-name">{{ p.className }}</span>
                <div class="prob-track">
                  <div class="prob-fill" :style="{ width: `${p.confidencePct}%` }"></div>
                </div>
                <span class="mono prob-pct">{{ p.confidencePct.toFixed(1) }}%</span>
              </div>
            </div>
          </div>
          <div v-else-if="inferring" class="mono" style="color: #22d3ee; padding: 12px 0">ONNX Runtime 推理计算中...</div>

          <div class="model-meta mono" v-if="store.semModelMeta.modelName">
            <div>模型: {{ store.semModelMeta.modelName }} ({{ Number(store.semModelMeta.parameterCount || 0).toLocaleString() }} params)</div>
            <div>验证准确率: {{ ((Number(store.semModelMeta.valAccuracy || 0)) * 100).toFixed(1) }}% · ONNX 数值误差: {{ store.semModelMeta.onnxParityMaxDiff }}</div>
          </div>
        </div>
      </div>

      <!-- Batch Inference Throughput Panel -->
      <div class="panel">
        <div class="panel-header">
          <div class="h-left">
            <Zap :size="14" style="color: #fbbf24" />
            <span>批量推理吞吐性能测试</span>
          </div>
          <div style="display: flex; gap: 6px; align-items: center">
            <select v-model.number="batchSize" class="select">
              <option :value="1">BS=1</option>
              <option :value="8">BS=8</option>
              <option :value="16">BS=16</option>
              <option :value="32">BS=32</option>
            </select>
            <button class="btn btn-primary" :disabled="batchRunning" @click="runBatchBenchmark">
              {{ batchRunning ? '执行中...' : '运行批量推理' }}
            </button>
          </div>
        </div>
        <div class="ai-body">
          <div v-if="batchResult" class="kpi-grid two-col">
            <div class="kpi-card">
              <div class="kpi-label">推理吞吐量</div>
              <div class="kpi-value" style="color: #22d3ee">{{ batchResult.throughputImgPerSec }} <small>img/s</small></div>
            </div>
            <div class="kpi-card">
              <div class="kpi-label">单图平均延迟</div>
              <div class="kpi-value">{{ batchResult.avgLatencyPerImageMs }} <small>ms</small></div>
            </div>
            <div class="kpi-card">
              <div class="kpi-label">批样本 / 总耗时</div>
              <div class="kpi-value" style="font-size: 14px">{{ batchResult.count }} 张 / {{ batchResult.totalInferenceMs }}ms</div>
            </div>
            <div class="kpi-card">
              <div class="kpi-label">批分类准确率</div>
              <div class="kpi-value" style="color: #34d399">{{ batchResult.batchAccuracyPct }}%</div>
            </div>
          </div>
          <div v-else class="hint-batch">
            点击“运行批量推理”测试 ONNX Runtime 在不同 Batch Size 下的真实推理延迟与吞吐率。
          </div>
        </div>
      </div>

      <!-- Carinthia Class Distribution Chart -->
      <div class="panel dist-panel">
        <div class="panel-header">
          <span>Carinthia 6 类样本长尾分布 (全量 4,591 张)</span>
        </div>
        <div class="dist-chart">
          <EChartBox :option="classDistOption" />
        </div>
      </div>
    </aside>
  </div>
</template>

<style scoped>
.sem-layout {
  height: 100%;
  display: grid;
  grid-template-columns: 310px 1fr 355px;
  gap: 10px;
  min-height: 0;
}
.gallery-panel,
.viewer-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}
.h-left {
  display: flex;
  align-items: center;
  gap: 7px;
}
.text-purple {
  color: #c084fc;
}
.text-cyan {
  color: #22d3ee;
}
.honesty-banner {
  padding: 6px 10px;
  font-size: 10px;
  color: #cbd5e1;
  background: rgba(168, 85, 247, 0.1);
  border-bottom: 1px solid rgba(168, 85, 247, 0.2);
}
.gallery-grid {
  flex: 1;
  overflow-y: auto;
  padding: 8px;
  display: grid;
  grid-template-columns: 1fr 1fr;
  grid-auto-rows: 118px;
  gap: 8px;
  align-content: start;
}
.sem-tile {
  height: 118px;
  display: flex;
  flex-direction: column;
  background: #0a1019;
  border: 1px solid rgba(148, 163, 184, 0.15);
  border-radius: 6px;
  overflow: hidden;
  cursor: pointer;
  padding: 0;
  color: inherit;
  text-align: left;
  transition: border-color 0.15s;
}
.sem-tile:hover,
.sem-tile.active {
  border-color: #22d3ee;
  box-shadow: 0 0 0 1px rgba(34, 211, 238, 0.35);
}
.sem-tile img {
  width: 100%;
  height: 92px;
  object-fit: cover;
  display: block;
  background: #020617;
}
.tile-foot {
  padding: 4px 6px;
  display: flex;
  justify-content: space-between;
  font-size: 10px;
  color: #94a3b8;
}
.viewer-tools {
  display: flex;
  align-items: center;
  gap: 5px;
}
.zoom-lbl {
  font-size: 11px;
  min-width: 38px;
  text-align: center;
}
.upload-btn {
  cursor: pointer;
}
.sem-stage {
  flex: 1;
  min-height: 0;
  position: relative;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  background: radial-gradient(circle at center, #0e1624 0%, #05080f 100%);
}
.crosshair-h,
.crosshair-v {
  position: absolute;
  pointer-events: none;
  background: rgba(34, 211, 238, 0.15);
}
.crosshair-h {
  left: 0;
  right: 0;
  height: 1px;
}
.crosshair-v {
  top: 0;
  bottom: 0;
  width: 1px;
}
.sem-main-img {
  max-width: 86%;
  max-height: 86%;
  object-fit: contain;
  border: 1px solid rgba(34, 211, 238, 0.3);
  border-radius: 4px;
  transition: transform 0.12s ease;
}
.empty-stage {
  color: #64748b;
}
.viewer-sliders {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 7px 12px;
  background: rgba(15, 23, 38, 0.85);
  border-top: 1px solid rgba(148, 163, 184, 0.14);
  font-size: 11px;
  color: #94a3b8;
}
.viewer-sliders label {
  display: flex;
  align-items: center;
  gap: 6px;
}
.viewer-sliders input {
  width: 80px;
  accent-color: #22d3ee;
}
.ai-col {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 0;
  overflow-y: auto;
}
.ai-body {
  padding: 10px 12px;
}
.pred-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
}
.pred-class {
  font-size: 20px;
  font-weight: 800;
  color: #f8fafc;
}
.pred-conf {
  text-align: right;
}
.gt-compare {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 6px 8px;
  border-radius: 6px;
  background: rgba(15, 23, 38, 0.9);
  margin-bottom: 8px;
  font-size: 11px;
}
.prob-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.prob-row {
  display: grid;
  grid-template-columns: 62px 1fr 44px;
  align-items: center;
  gap: 6px;
  font-size: 11px;
}
.prob-track {
  height: 7px;
  background: #172133;
  border-radius: 4px;
  overflow: hidden;
}
.prob-fill {
  height: 100%;
  background: linear-gradient(90deg, #0ea5e9, #22d3ee);
}
.prob-pct {
  text-align: right;
  color: #cbd5e1;
}
.model-meta {
  margin-top: 9px;
  padding-top: 7px;
  border-top: 1px solid rgba(148, 163, 184, 0.12);
  font-size: 10px;
  color: #64748b;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.two-col {
  grid-template-columns: 1fr 1fr;
}
.hint-batch {
  font-size: 11px;
  color: #94a3b8;
  line-height: 1.5;
}
.dist-panel {
  flex: 1;
  min-height: 150px;
  display: flex;
  flex-direction: column;
}
.dist-chart {
  flex: 1;
  min-height: 0;
  padding: 6px;
}
</style>
