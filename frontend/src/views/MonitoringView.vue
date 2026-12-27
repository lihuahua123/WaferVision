<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { Activity, AlertTriangle, History, Pause, Play } from 'lucide-vue-next'
import EChartBox from '@/components/EChartBox.vue'
import { useAppStore } from '@/stores/appStore'
import { api } from '@/services/api'
import type { SecomRecord } from '@/types'

const store = useAppStore()
const seekIndex = ref(0)
const failRecords = ref<SecomRecord[]>([])
const inspectedRecord = ref<SecomRecord | null>(null)

const activeRecord = computed(() => {
  if (inspectedRecord.value) return inspectedRecord.value
  const hist = store.secomStreamHistory
  return hist.length > 0 ? hist[hist.length - 1] : null
})

const topFeatureKeys = computed(() => (store.secomSummary?.features || []).slice(0, 4).map((f) => f.key))

const sensorTrendOption = computed(() => {
  const hist = store.secomStreamHistory.slice(-60)
  const keys = topFeatureKeys.value
  const colors = ['#22d3ee', '#a855f7', '#f59e0b', '#10b981']
  return {
    backgroundColor: 'transparent',
    grid: { top: 26, left: 40, right: 16, bottom: 24 },
    legend: { top: 0, textStyle: { color: '#94a3b8', fontSize: 10 } },
    tooltip: { trigger: 'axis', backgroundColor: '#0f172a', borderColor: '#334155', textStyle: { color: '#e2e8f0', fontSize: 11 } },
    xAxis: {
      type: 'category',
      data: hist.map((r) => r.recordId.replace('SECOM-', '#')),
      axisLabel: { color: '#64748b', fontSize: 9 },
      axisLine: { lineStyle: { color: '#1e293b' } },
    },
    yAxis: {
      type: 'value',
      name: 'Z-Score',
      nameTextStyle: { color: '#64748b', fontSize: 9 },
      axisLabel: { color: '#64748b', fontSize: 9 },
      splitLine: { lineStyle: { color: 'rgba(148,163,184,0.08)' } },
    },
    series: [
      ...keys.map((k, idx) => ({
        name: `${k} (匿名通道)`,
        type: 'line',
        showSymbol: false,
        data: hist.map((r) => r.zScores[k] ?? 0),
        lineStyle: { color: colors[idx % colors.length], width: 1.7 },
      })),
      {
        name: '综合异常分',
        type: 'line',
        showSymbol: true,
        symbolSize: 4,
        data: hist.map((r) => r.anomalyScore),
        lineStyle: { color: '#f43f5e', width: 2, type: 'dashed' },
        itemStyle: { color: '#f43f5e' },
      },
    ],
  }
})

const faultLocalizationOption = computed(() => {
  const rec = activeRecord.value
  if (!rec) return {}
  const entries = Object.entries(rec.zScores)
    .map(([key, val]) => ({ key, absVal: Math.abs(val), rawVal: val }))
    .sort((a, b) => b.absVal - a.absVal)
    .slice(0, 10)
    .reverse()

  return {
    backgroundColor: 'transparent',
    grid: { top: 10, left: 48, right: 24, bottom: 20 },
    tooltip: {
      trigger: 'axis',
      backgroundColor: '#0f172a',
      borderColor: '#334155',
      textStyle: { color: '#e2e8f0', fontSize: 11 },
    },
    xAxis: {
      type: 'value',
      axisLabel: { color: '#64748b', fontSize: 9 },
      splitLine: { lineStyle: { color: 'rgba(148,163,184,0.08)' } },
    },
    yAxis: {
      type: 'category',
      data: entries.map((e) => e.key),
      axisLabel: { color: '#cbd5e1', fontSize: 10 },
      axisLine: { lineStyle: { color: '#1e293b' } },
    },
    series: [
      {
        name: '|Z-Score| 偏离度',
        type: 'bar',
        barMaxWidth: 14,
        data: entries.map((e) => ({
          value: Number(e.absVal.toFixed(2)),
          itemStyle: { color: e.absVal >= 2.5 ? '#f43f5e' : e.absVal >= 1.5 ? '#f59e0b' : '#22d3ee', borderRadius: [0, 3, 3, 0] },
        })),
      },
    ],
  }
})

function jumpToRecord(idx: number): void {
  inspectedRecord.value = null
  seekIndex.value = idx
  store.seekSecom(idx)
}

onMounted(async () => {
  try {
    const res = await api.getSecomRecords(0, 50, true)
    failRecords.value = res.records
  } catch {
    // ignore
  }
})
</script>

<template>
  <div class="mon-layout">
    <!-- Top Row: SECOM Real-Time Replay + Controls -->
    <div class="mon-main">
      <div class="panel stream-panel">
        <div class="panel-header">
          <div class="h-left">
            <Activity :size="14" class="text-cyan" />
            <span>UCI SECOM 半导体制造过程时序回放与异常监控</span>
            <span class="badge badge-emerald">真实数据 (1,567 条 · CC BY 4.0)</span>
          </div>

          <div class="stream-controls">
            <button class="btn" @click="store.toggleWsPause()">
              <Play v-if="store.wsPaused" :size="13" />
              <Pause v-else :size="13" />
              {{ store.wsPaused ? '继续回放' : '暂停回放' }}
            </button>
            <select
              class="select"
              :value="store.wsSpeedHz"
              @change="store.setWsSpeed(Number(($event.target as HTMLSelectElement).value))"
            >
              <option :value="1">1 rec/s</option>
              <option :value="2">2 rec/s</option>
              <option :value="5">5 rec/s</option>
            </select>
            <div class="seek-box mono">
              <History :size="12" />
              <span>回放定位: #{{ seekIndex }}</span>
              <input
                v-model.number="seekIndex"
                type="range"
                min="0"
                :max="Math.max(1, (store.secomSummary?.totalRecords || 1567) - 1)"
                @change="jumpToRecord(seekIndex)"
              />
            </div>
          </div>
        </div>

        <div class="honesty-strip">
          数据严谨性声明: UCI SECOM 原始 590 个过程传感器特征已匿名化，本界面按原始编号 F### 展示高相关性通道 Z-Score 偏离，不虚构物理量（温度/压力）映射。
        </div>

        <!-- KPI strip -->
        <div class="kpi-strip">
          <div class="kpi-card">
            <div class="kpi-label">当前回放记录</div>
            <div class="kpi-value" style="font-size: 14px">{{ activeRecord?.recordId ?? '等待流...' }}</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">原始时间戳</div>
            <div class="kpi-value" style="font-size: 13px">{{ activeRecord?.timestamp ?? '-' }}</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">测试判定</div>
            <div
              class="kpi-value"
              style="font-size: 15px"
              :style="{ color: activeRecord?.status === 'FAIL' ? '#fb7185' : '#34d399' }"
            >
              {{ activeRecord?.status ?? '-' }}
            </div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">综合异常分 (RMS-Z)</div>
            <div
              class="kpi-value"
              style="font-size: 15px"
              :style="{ color: (activeRecord?.anomalyScore ?? 0) >= 2.2 ? '#fb7185' : '#22d3ee' }"
            >
              {{ activeRecord?.anomalyScore ?? 0 }}
            </div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">主异常通道定位</div>
            <div class="kpi-value" style="font-size: 14px; color: #fbbf24">
              {{ activeRecord ? `${activeRecord.topAnomalySensor} (Z=${activeRecord.topAnomalyZ})` : '-' }}
            </div>
          </div>
        </div>

        <div class="stream-chart">
          <EChartBox :option="sensorTrendOption" />
        </div>
      </div>

      <!-- Historical FAIL Records Quick Jump Table -->
      <div class="panel fail-table-panel">
        <div class="panel-header">
          <span>历史失效记录快速回放 (SECOM FAIL 样本: {{ store.secomSummary?.failCount ?? 104 }} 条)</span>
          <button v-if="inspectedRecord" class="btn" @click="inspectedRecord = null">恢复实时流</button>
        </div>
        <div class="fail-table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th>记录 ID</th>
                <th>时间戳</th>
                <th>状态</th>
                <th>综合异常分</th>
                <th>Top 异常匿名通道</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="r in failRecords.slice(0, 30)"
                :key="r.recordId"
                :class="{ selected: activeRecord?.recordId === r.recordId }"
              >
                <td class="mono">{{ r.recordId }}</td>
                <td class="mono">{{ r.timestamp }}</td>
                <td><span class="badge badge-rose">FAIL</span></td>
                <td class="mono">{{ r.anomalyScore }}</td>
                <td class="mono" style="color: #fbbf24">{{ r.topAnomalySensor }} (Z={{ r.topAnomalyZ }})</td>
                <td style="display: flex; gap: 5px">
                  <button class="btn btn-mini" @click="inspectedRecord = r">定位分析</button>
                  <button class="btn btn-mini btn-primary" @click="jumpToRecord(r.index)">从此回放</button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <!-- Right Column: Fault Localization Chart + Real-Time Alarm Feed -->
    <aside class="mon-side">
      <div class="panel fault-panel">
        <div class="panel-header">
          <span>故障定位: Top 10 异常传感器偏离度 (|Z|)</span>
          <span class="badge badge-amber mono">{{ activeRecord?.recordId ?? '-' }}</span>
        </div>
        <div class="fault-chart">
          <EChartBox :option="faultLocalizationOption" />
        </div>
      </div>

      <div class="panel alarm-panel">
        <div class="panel-header">
          <div class="h-left">
            <AlertTriangle :size="14" style="color: #fb7185" />
            <span>实时异常报警列表 ({{ store.alarms.length }})</span>
          </div>
        </div>
        <div class="alarm-list">
          <div v-if="store.alarms.length === 0" class="empty-alarm">暂无报警，等待 WebSocket 数据流...</div>
          <div v-for="al in store.alarms.slice(0, 30)" :key="al.id" class="alarm-item">
            <div class="alarm-head">
              <span class="badge" :class="al.severity === 'CRITICAL' ? 'badge-rose' : 'badge-amber'">
                {{ al.severity }} · {{ al.source }}
              </span>
              <span class="mono alarm-ts">{{ al.timestamp }}</span>
            </div>
            <div class="alarm-msg">{{ al.message }}</div>
          </div>
        </div>
      </div>
    </aside>
  </div>
</template>

<style scoped>
.mon-layout {
  height: 100%;
  display: grid;
  grid-template-columns: 1fr 370px;
  gap: 10px;
  min-height: 0;
}
.mon-main,
.mon-side {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 0;
}
.stream-panel {
  flex: 1.25;
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.fail-table-panel {
  flex: 0.85;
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
.stream-controls {
  display: flex;
  align-items: center;
  gap: 8px;
}
.seek-box {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: #94a3b8;
}
.seek-box input {
  width: 110px;
  accent-color: #22d3ee;
}
.honesty-strip {
  padding: 5px 12px;
  font-size: 10px;
  color: #94a3b8;
  background: rgba(34, 211, 238, 0.06);
  border-bottom: 1px solid rgba(148, 163, 184, 0.1);
}
.kpi-strip {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 8px;
  padding: 8px 10px 4px;
}
.stream-chart {
  flex: 1;
  min-height: 0;
  padding: 4px 8px 8px;
}
.fail-table-scroll {
  flex: 1;
  overflow: auto;
}
.btn-mini {
  padding: 3px 7px;
  font-size: 11px;
}
.fault-panel {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.fault-chart {
  flex: 1;
  min-height: 0;
  padding: 6px;
}
.alarm-panel {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}
.alarm-list {
  flex: 1;
  overflow-y: auto;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.empty-alarm {
  color: #64748b;
  font-size: 12px;
  text-align: center;
  padding: 20px;
}
.alarm-item {
  padding: 7px 9px;
  border-radius: 6px;
  background: rgba(15, 23, 38, 0.88);
  border: 1px solid rgba(244, 63, 94, 0.22);
}
.alarm-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 4px;
}
.alarm-ts {
  font-size: 10px;
  color: #64748b;
}
.alarm-msg {
  font-size: 11px;
  color: #e2e8f0;
  line-height: 1.45;
}
</style>
