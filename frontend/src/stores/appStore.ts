import { defineStore } from 'pinia'
import { ref } from 'vue'
import { api, TelemetrySocket } from '@/services/api'
import type {
  CarinthiaStats,
  EquipmentFrame,
  InspectionEvent,
  LotSummary,
  NavTab,
  RenderHudMetrics,
  SecomRecord,
  SecomSummary,
  SemSample,
  WM811KStats,
  WaferDetail,
  WaferSummary,
  YieldTrendItem,
} from '@/types'

export const useAppStore = defineStore('app', () => {
  const activeTab = ref<NavTab>('inspection')
  const loading = ref(false)
  const wsConnected = ref(false)
  const wsPaused = ref(false)
  const wsSpeedHz = ref(2)

  // GPU / WebGL capability
  const gpuRenderer = ref('Detecting WebGL2...')
  const webglVersion = ref('WebGL 2.0')
  const onnxProvider = ref('CPUExecutionProvider')
  const onnxLoaded = ref(false)

  // WM-811K Wafer state
  const wafers = ref<WaferSummary[]>([])
  const wm811kStats = ref<WM811KStats | null>(null)
  const lots = ref<LotSummary[]>([])
  const yieldTrend = ref<YieldTrendItem[]>([])
  const activeWafer = ref<WaferDetail | null>(null)
  const compareWaferIds = ref<string[]>([])

  // Carinthia SEM state
  const semSamples = ref<SemSample[]>([])
  const carinthiaStats = ref<CarinthiaStats | null>(null)
  const semModelMeta = ref<Record<string, unknown>>({})

  // SECOM & Equipment real-time state
  const secomSummary = ref<SecomSummary | null>(null)
  const secomStreamHistory = ref<SecomRecord[]>([])
  const latestEquipment = ref<EquipmentFrame | null>(null)
  const equipmentHistory = ref<EquipmentFrame[]>([])
  const alarms = ref<Array<{ id: string; timestamp: string; severity: string; code: string; message: string; source: string }>>([])

  // Events & Live Render HUD
  const events = ref<InspectionEvent[]>([])
  const renderHud = ref<RenderHudMetrics>({
    fps: 60,
    avgFrameMs: 16.6,
    p99FrameMs: 18.2,
    drawCalls: 0,
    triangles: 0,
    activeDies: 0,
    failedDies: 0,
    bufferMemoryMb: 0,
    lodLevel: 'LOD-0',
  })

  let socket: TelemetrySocket | null = null

  function detectWebGL(): void {
    try {
      const canvas = document.createElement('canvas')
      const gl = canvas.getContext('webgl2') || canvas.getContext('webgl')
      if (!gl) {
        gpuRenderer.value = 'WebGL Unavailable'
        webglVersion.value = 'None'
        return
      }
      webglVersion.value = gl instanceof WebGL2RenderingContext ? 'WebGL 2.0' : 'WebGL 1.0'
      const dbg = gl.getExtension('WEBGL_debug_renderer_info')
      if (dbg) {
        gpuRenderer.value = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL))
      } else {
        gpuRenderer.value = String(gl.getParameter(gl.RENDERER))
      }
    } catch {
      gpuRenderer.value = 'WebGL2 Standard'
    }
  }

  function pushLocalEvent(level: string, module: string, message: string): void {
    const now = new Date()
    const ts = `${now.toTimeString().slice(0, 8)}.${String(now.getMilliseconds()).padStart(3, '0')}`
    events.value.unshift({
      id: `LOC-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: ts,
      level,
      module,
      message,
    })
    if (events.value.length > 100) {
      events.value.length = 100
    }
  }

  async function bootstrap(): Promise<void> {
    loading.value = true
    detectWebGL()
    try {
      const [health, waferRes, lotRes, semRes, secomSum, evtRes] = await Promise.all([
        api.getHealth(),
        api.getWafers(),
        api.getLots(),
        api.getSemSamples(),
        api.getSecomSummary(),
        api.getEvents(40),
      ])

      onnxLoaded.value = health.onnxLoaded
      onnxProvider.value = health.onnxProvider
      wafers.value = waferRes.wafers
      wm811kStats.value = waferRes.stats
      lots.value = lotRes.lots
      yieldTrend.value = lotRes.yieldTrend
      semSamples.value = semRes.samples
      carinthiaStats.value = semRes.stats
      semModelMeta.value = semRes.model.meta || {}
      secomSummary.value = secomSum
      events.value = evtRes.events

      if (wafers.value.length > 0) {
        // Pick an interesting patterned wafer first (e.g. Edge-Ring or Scratch or Donut)
        const preferred =
          wafers.value.find((w) => w.failureType === 'Edge-Ring') ||
          wafers.value.find((w) => w.failureType === 'Scratch') ||
          wafers.value[0]
        await selectWafer(preferred.id)
        compareWaferIds.value = wafers.value
          .filter((w, i, arr) => arr.findIndex((x) => x.failureType === w.failureType) === i)
          .slice(0, 4)
          .map((w) => w.id)
      }

      connectTelemetry()
    } catch (err) {
      pushLocalEvent('CRITICAL', 'SYSTEM', `后端初始化失败: ${String(err)}`)
    } finally {
      loading.value = false
    }
  }

  async function selectWafer(waferId: string): Promise<void> {
    const detail = await api.getWafer(waferId)
    activeWafer.value = detail
    pushLocalEvent(
      'INFO',
      'WAFER',
      `载入晶圆 ${detail.id} (${detail.failureType} / ${detail.failureTypeZh}), 良率 ${detail.yieldRate}% (${detail.failDies}/${detail.totalDies} 失效晶粒)`,
    )
  }

  function connectTelemetry(): void {
    if (socket) return
    socket = new TelemetrySocket(
      (msg) => {
        if (msg.equipment) {
          latestEquipment.value = msg.equipment
          equipmentHistory.value.push(msg.equipment)
          if (equipmentHistory.value.length > 80) {
            equipmentHistory.value.shift()
          }
          if (msg.equipment.alarm) {
            const al = msg.equipment.alarm
            alarms.value.unshift({
              id: `EQ-${msg.equipment.tick}`,
              timestamp: msg.equipment.timestamp,
              severity: al.severity,
              code: al.code,
              message: al.message,
              source: 'SIM-TOOL',
            })
            pushLocalEvent(al.severity, 'EQUIPMENT', al.message)
          }
        }
        if (msg.secom?.record) {
          secomStreamHistory.value.push(msg.secom.record)
          if (secomStreamHistory.value.length > 100) {
            secomStreamHistory.value.shift()
          }
          if (msg.secom.alarm) {
            const al = msg.secom.alarm
            alarms.value.unshift({
              id: `SC-${msg.secom.record.recordId}-${Date.now()}`,
              timestamp: msg.secom.record.timestamp,
              severity: al.severity,
              code: al.code,
              message: al.message,
              source: 'UCI-SECOM',
            })
            pushLocalEvent(al.severity, 'SECOM', al.message)
          }
        }
        if (alarms.value.length > 80) {
          alarms.value.length = 80
        }
      },
      (connected) => {
        wsConnected.value = connected
      },
    )
    socket.connect()
  }

  function toggleWsPause(): void {
    wsPaused.value = !wsPaused.value
    socket?.sendCommand({ action: wsPaused.value ? 'pause' : 'resume' })
  }

  function setWsSpeed(hz: number): void {
    wsSpeedHz.value = hz
    socket?.sendCommand({ action: 'speed', hz })
  }

  function seekSecom(index: number): void {
    secomStreamHistory.value = []
    socket?.sendCommand({ action: 'seek', index })
  }

  function updateRenderHud(metrics: Partial<RenderHudMetrics>): void {
    renderHud.value = { ...renderHud.value, ...metrics }
  }

  function toggleCompareWafer(waferId: string): void {
    const idx = compareWaferIds.value.indexOf(waferId)
    if (idx >= 0) {
      compareWaferIds.value.splice(idx, 1)
    } else if (compareWaferIds.value.length < 4) {
      compareWaferIds.value.push(waferId)
    } else {
      compareWaferIds.value.shift()
      compareWaferIds.value.push(waferId)
    }
  }

  return {
    activeTab,
    loading,
    wsConnected,
    wsPaused,
    wsSpeedHz,
    gpuRenderer,
    webglVersion,
    onnxProvider,
    onnxLoaded,
    wafers,
    wm811kStats,
    lots,
    yieldTrend,
    activeWafer,
    compareWaferIds,
    semSamples,
    carinthiaStats,
    semModelMeta,
    secomSummary,
    secomStreamHistory,
    latestEquipment,
    equipmentHistory,
    alarms,
    events,
    renderHud,
    bootstrap,
    selectWafer,
    pushLocalEvent,
    toggleWsPause,
    setWsSpeed,
    seekSecom,
    updateRenderHud,
    toggleCompareWafer,
  }
})
