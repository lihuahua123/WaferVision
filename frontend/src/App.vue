<script setup lang="ts">
import { onMounted } from 'vue'
import { Activity, Cpu, FolderKanban, Gauge, Layers, Microscope } from 'lucide-vue-next'
import TopBar from '@/components/TopBar.vue'
import BottomDock from '@/components/BottomDock.vue'
import WaferInspectionView from '@/views/WaferInspectionView.vue'
import BatchManagementView from '@/views/BatchManagementView.vue'
import EquipmentTwinView from '@/views/EquipmentTwinView.vue'
import DefectAnalysisView from '@/views/DefectAnalysisView.vue'
import MonitoringView from '@/views/MonitoringView.vue'
import BenchmarkView from '@/views/BenchmarkView.vue'
import { useAppStore } from '@/stores/appStore'
import type { NavTab } from '@/types'

const store = useAppStore()

const navItems: Array<{ id: NavTab; label: string; sub: string; icon: unknown }> = [
  { id: 'batch', label: '批次管理', sub: 'WM-811K', icon: FolderKanban },
  { id: 'inspection', label: '晶圆检测', sub: '3D Wafer', icon: Layers },
  { id: 'equipment', label: '设备仿真', sub: '3D Twin', icon: Cpu },
  { id: 'defects', label: '缺陷分析', sub: 'SEM + AI', icon: Microscope },
  { id: 'monitoring', label: '设备监控', sub: 'SECOM WS', icon: Activity },
  { id: 'benchmark', label: '性能分析', sub: '1M WebGL', icon: Gauge },
]

onMounted(() => {
  store.bootstrap()
})
</script>

<template>
  <div class="app-shell">
    <TopBar />

    <div class="workspace-row">
      <!-- Industrial Left Sidebar -->
      <aside class="sidebar">
        <nav class="nav-list">
          <button
            v-for="item in navItems"
            :key="item.id"
            type="button"
            class="nav-btn"
            :class="{ active: store.activeTab === item.id }"
            :data-testid="`nav-${item.id}`"
            @click="store.activeTab = item.id"
          >
            <component :is="item.icon" :size="17" />
            <div class="nav-labels">
              <span class="nav-main">{{ item.label }}</span>
              <span class="nav-sub mono">{{ item.sub }}</span>
            </div>
          </button>
        </nav>

        <div class="sidebar-footer mono">
          <div>WM-811K: {{ store.wafers.length }} 样本</div>
          <div>Carinthia: {{ store.semSamples.length }} SEM</div>
          <div>SECOM: {{ store.secomSummary?.totalRecords ?? 0 }} 条</div>
        </div>
      </aside>

      <!-- Active Module Main Canvas -->
      <main class="main-stage">
        <BatchManagementView v-if="store.activeTab === 'batch'" />
        <WaferInspectionView v-else-if="store.activeTab === 'inspection'" />
        <EquipmentTwinView v-else-if="store.activeTab === 'equipment'" />
        <DefectAnalysisView v-else-if="store.activeTab === 'defects'" />
        <MonitoringView v-else-if="store.activeTab === 'monitoring'" />
        <BenchmarkView v-else-if="store.activeTab === 'benchmark'" />
      </main>
    </div>

    <BottomDock />
  </div>
</template>

<style scoped>
.app-shell {
  width: 100vw;
  height: 100vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--bg-root);
}
.workspace-row {
  flex: 1;
  min-height: 0;
  display: flex;
  overflow: hidden;
}
.sidebar {
  width: 146px;
  background: #0a101b;
  border-right: 1px solid rgba(148, 163, 184, 0.14);
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  padding: 10px 8px;
  flex-shrink: 0;
}
.nav-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.nav-btn {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  padding: 9px 10px;
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  color: #94a3b8;
  cursor: pointer;
  text-align: left;
  transition: all 0.14s ease;
}
.nav-btn:hover {
  background: rgba(30, 41, 59, 0.65);
  color: #e2e8f0;
}
.nav-btn.active {
  background: linear-gradient(135deg, rgba(2, 132, 199, 0.22), rgba(6, 182, 212, 0.16));
  border-color: rgba(34, 211, 238, 0.48);
  color: #e0f2fe;
}
.nav-labels {
  display: flex;
  flex-direction: column;
}
.nav-main {
  font-size: 12px;
  font-weight: 600;
}
.nav-sub {
  font-size: 10px;
  color: #64748b;
}
.nav-btn.active .nav-sub {
  color: #67e8f9;
}
.sidebar-footer {
  padding: 8px;
  border-radius: 6px;
  background: rgba(15, 23, 38, 0.8);
  border: 1px solid rgba(148, 163, 184, 0.12);
  font-size: 10px;
  color: #64748b;
  line-height: 1.6;
}
.main-stage {
  flex: 1;
  min-width: 0;
  min-height: 0;
  padding: 10px;
  overflow: hidden;
}
</style>
