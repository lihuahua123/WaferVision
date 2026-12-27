<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { ArrowRight, CheckSquare, Columns2, Filter, Search } from 'lucide-vue-next'
import { useAppStore } from '@/stores/appStore'
import { api } from '@/services/api'
import type { WaferDetail } from '@/types'

const store = useAppStore()
const searchQuery = ref('')
const selectedPattern = ref('ALL')
const maxYield = ref(100)
const compareDetails = ref<WaferDetail[]>([])
const canvasRefs = ref<Record<string, HTMLCanvasElement | null>>({})

const filteredWafers = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  return store.wafers.filter((w) => {
    if (selectedPattern.value !== 'ALL' && w.failureType !== selectedPattern.value) return false
    if (w.yieldRate > maxYield.value) return false
    if (q && !w.id.toLowerCase().includes(q) && !w.lotName.toLowerCase().includes(q) && !w.failureType.toLowerCase().includes(q)) {
      return false
    }
    return true
  })
})

async function loadCompareWafers(): Promise<void> {
  const details = await Promise.all(
    store.compareWaferIds.map((id) => api.getWafer(id).catch(() => null)),
  )
  compareDetails.value = details.filter((d): d is WaferDetail => d !== null)
  requestAnimationFrame(drawAllMiniMaps)
}

function drawMiniWafer(canvas: HTMLCanvasElement, wafer: WaferDetail): void {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const size = canvas.width
  ctx.fillStyle = '#060a11'
  ctx.fillRect(0, 0, size, size)

  // Subtle substrate circle
  ctx.beginPath()
  ctx.arc(size / 2, size / 2, size * 0.46, 0, Math.PI * 2)
  ctx.fillStyle = '#111c2d'
  ctx.fill()
  ctx.strokeStyle = 'rgba(34,211,238,0.35)'
  ctx.lineWidth = 1.2
  ctx.stroke()

  const rows = wafer.matrix.length
  const cols = wafer.matrix[0]?.length || 1
  const pad = size * 0.08
  const step = (size - pad * 2) / Math.max(rows, cols)
  const offX = (size - cols * step) * 0.5
  const offY = (size - rows * step) * 0.5

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const v = wafer.matrix[r][c]
      if (v === 0) continue
      ctx.fillStyle = v === 2 ? '#f43f5e' : '#10b981'
      ctx.fillRect(offX + c * step, offY + r * step, Math.max(1.2, step - 0.5), Math.max(1.2, step - 0.5))
    }
  }
}

function drawAllMiniMaps(): void {
  for (const w of compareDetails.value) {
    const el = canvasRefs.value[w.id]
    if (el) drawMiniWafer(el, w)
  }
}

function openIn3D(waferId: string): void {
  store.selectWafer(waferId)
  store.activeTab = 'inspection'
}

watch(() => [...store.compareWaferIds], loadCompareWafers)
onMounted(loadCompareWafers)
</script>

<template>
  <div class="batch-layout">
    <!-- Left: Filterable WM-811K Wafer Table -->
    <div class="panel table-panel">
      <div class="panel-header">
        <div class="h-left">
          <Filter :size="14" class="text-cyan" />
          <span>WM-811K 晶圆批次与失效模式管理</span>
          <span class="badge badge-cyan">{{ filteredWafers.length }} / {{ store.wafers.length }} 片</span>
        </div>

        <div class="filters">
          <div class="search-wrap">
            <Search :size="13" />
            <input v-model="searchQuery" class="input" placeholder="搜索 Wafer ID / Lot..." />
          </div>
          <select v-model="selectedPattern" class="select">
            <option value="ALL">全部 9 类失效模式</option>
            <option
              v-for="c in store.wm811kStats?.classDistribution || []"
              :key="c.failureType"
              :value="c.failureType"
            >
              {{ c.failureType }} ({{ c.failureTypeZh }})
            </option>
          </select>
          <label class="yield-filter mono">
            良率 ≤ {{ maxYield }}%
            <input v-model.number="maxYield" type="range" min="10" max="100" />
          </label>
        </div>
      </div>

      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>对比</th>
              <th>Wafer ID</th>
              <th>批次 Lot</th>
              <th>失效模式 (WM-811K)</th>
              <th>矩阵</th>
              <th>总晶粒</th>
              <th>失效晶粒</th>
              <th>良率</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="w in filteredWafers"
              :key="w.id"
              :class="{ selected: store.activeWafer?.id === w.id }"
            >
              <td>
                <button
                  class="btn btn-mini"
                  :class="{ 'btn-active': store.compareWaferIds.includes(w.id) }"
                  @click="store.toggleCompareWafer(w.id)"
                >
                  <CheckSquare :size="12" />
                </button>
              </td>
              <td class="mono">{{ w.id }}</td>
              <td class="mono">{{ w.lotName }}</td>
              <td>
                <span class="badge" :class="w.failureType === 'none' ? 'badge-emerald' : 'badge-rose'">
                  {{ w.failureType }} · {{ w.failureTypeZh }}
                </span>
              </td>
              <td class="mono">{{ w.rows }}×{{ w.cols }}</td>
              <td class="mono">{{ w.totalDies.toLocaleString() }}</td>
              <td class="mono" style="color: #fb7185">{{ w.failDies.toLocaleString() }}</td>
              <td class="mono" :style="{ color: w.yieldRate >= 85 ? '#34d399' : '#fbbf24' }">
                {{ w.yieldRate }}%
              </td>
              <td>
                <button class="btn btn-mini btn-primary" @click="openIn3D(w.id)">
                  3D 检测 <ArrowRight :size="11" />
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- Right: Multi-Wafer Side-by-Side Comparison (up to 4 wafers) -->
    <div class="panel compare-panel">
      <div class="panel-header">
        <div class="h-left">
          <Columns2 :size="14" class="text-cyan" />
          <span>多晶圆空间分布对比 (最多 4 片)</span>
        </div>
        <span class="badge badge-slate">点击左侧复选框切换</span>
      </div>

      <div class="compare-grid">
        <div v-for="w in compareDetails" :key="w.id" class="compare-card" @click="openIn3D(w.id)">
          <div class="cmp-head">
            <span class="mono cmp-id">{{ w.id }}</span>
            <span class="badge badge-rose">{{ w.failureType }}</span>
          </div>
          <canvas
            :ref="(el) => { canvasRefs[w.id] = el as HTMLCanvasElement | null }"
            width="168"
            height="168"
            class="mini-canvas"
          ></canvas>
          <div class="cmp-foot mono">
            <span>良率: <strong :style="{ color: w.yieldRate >= 85 ? '#34d399' : '#fb7185' }">{{ w.yieldRate }}%</strong></span>
            <span>失效: {{ w.failDies }}/{{ w.totalDies }}</span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.batch-layout {
  height: 100%;
  display: grid;
  grid-template-columns: 1.35fr 400px;
  gap: 10px;
  min-height: 0;
}
.table-panel,
.compare-panel {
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
.filters {
  display: flex;
  align-items: center;
  gap: 8px;
}
.search-wrap {
  display: flex;
  align-items: center;
  gap: 5px;
  background: #0a1019;
  border: 1px solid rgba(148, 163, 184, 0.16);
  border-radius: 6px;
  padding: 0 7px;
  color: #64748b;
}
.search-wrap .input {
  border: none;
  padding: 4px 2px;
  width: 140px;
}
.yield-filter {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: #94a3b8;
}
.yield-filter input {
  width: 72px;
  accent-color: #22d3ee;
}
.table-scroll {
  flex: 1;
  overflow: auto;
}
.btn-mini {
  padding: 3px 7px;
  font-size: 11px;
}
.compare-grid {
  flex: 1;
  overflow-y: auto;
  padding: 10px;
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  align-content: start;
}
.compare-card {
  background: rgba(15, 23, 38, 0.9);
  border: 1px solid rgba(148, 163, 184, 0.15);
  border-radius: 7px;
  padding: 8px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  transition: border-color 0.15s;
}
.compare-card:hover {
  border-color: rgba(34, 211, 238, 0.55);
}
.cmp-head {
  width: 100%;
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 11px;
}
.cmp-id {
  font-weight: 700;
}
.mini-canvas {
  width: 150px;
  height: 150px;
  border-radius: 6px;
}
.cmp-foot {
  width: 100%;
  display: flex;
  justify-content: space-between;
  font-size: 10px;
  color: #94a3b8;
}
</style>
