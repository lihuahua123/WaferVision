<script setup lang="ts">
import { computed } from 'vue'
import { Cpu, Activity, Layers, Gauge } from 'lucide-vue-next'
import { useAppStore } from '@/stores/appStore'

const store = useAppStore()

const shortGpu = computed(() => {
  const g = store.gpuRenderer
  return g.length > 34 ? `${g.slice(0, 34)}…` : g
})
</script>

<template>
  <header class="topbar">
    <div class="brand-group">
      <div class="brand-logo">
        <Layers :size="18" />
      </div>
      <div>
        <div class="brand-title">
          WaferVision <span class="brand-sub">晶圆检测与设备三维可视化平台</span>
        </div>
        <div class="brand-datasets">
          <span class="badge badge-cyan">WM-811K 晶圆图</span>
          <span class="badge badge-purple">Carinthia SEM</span>
          <span class="badge badge-amber">UCI SECOM</span>
        </div>
      </div>
    </div>

    <div class="hud-strip">
      <div class="hud-pill">
        <span class="status-dot" :class="store.wsConnected ? 'online' : 'offline'"></span>
        <span>{{ store.wsConnected ? '在线运行 (WS)' : '离线重连中' }}</span>
      </div>

      <div class="hud-pill mono">
        <Gauge :size="13" class="icon-cyan" />
        <span>{{ store.renderHud.fps }} FPS</span>
        <span class="sep">|</span>
        <span>DC: {{ store.renderHud.drawCalls }}</span>
        <span class="sep">|</span>
        <span>P99: {{ store.renderHud.p99FrameMs }}ms</span>
      </div>

      <div class="hud-pill mono" :title="store.gpuRenderer">
        <Cpu :size="13" class="icon-emerald" />
        <span>{{ store.webglVersion }} · {{ shortGpu }}</span>
      </div>

      <div class="hud-pill mono">
        <Activity :size="13" class="icon-purple" />
        <span>ONNX: {{ store.onnxLoaded ? store.onnxProvider.replace('ExecutionProvider', '') : 'Init' }}</span>
      </div>
    </div>
  </header>
</template>

<style scoped>
.topbar {
  height: 54px;
  background: linear-gradient(90deg, #0b1220 0%, #0f192b 55%, #0b1220 100%);
  border-bottom: 1px solid rgba(56, 189, 248, 0.22);
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 14px;
  gap: 12px;
  flex-shrink: 0;
}
.brand-group {
  display: flex;
  align-items: center;
  gap: 10px;
}
.brand-logo {
  width: 34px;
  height: 34px;
  border-radius: 8px;
  background: linear-gradient(135deg, #0284c7, #06b6d4);
  display: flex;
  align-items: center;
  justify-content: center;
  color: #fff;
  box-shadow: 0 0 14px rgba(34, 211, 238, 0.35);
}
.brand-title {
  font-size: 14px;
  font-weight: 700;
  letter-spacing: 0.03em;
  color: #f1f5f9;
}
.brand-sub {
  font-size: 11px;
  font-weight: 500;
  color: #94a3b8;
  margin-left: 6px;
}
.brand-datasets {
  display: flex;
  gap: 5px;
  margin-top: 2px;
}
.brand-datasets .badge {
  font-size: 10px;
  padding: 1px 5px;
}
.hud-strip {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: nowrap;
  overflow: hidden;
}
.hud-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 9px;
  border-radius: 6px;
  background: rgba(15, 23, 42, 0.85);
  border: 1px solid rgba(148, 163, 184, 0.16);
  font-size: 11px;
  color: #cbd5e1;
  white-space: nowrap;
}
.sep {
  color: #475569;
}
.icon-cyan {
  color: #22d3ee;
}
.icon-emerald {
  color: #10b981;
}
.icon-purple {
  color: #c084fc;
}
</style>
