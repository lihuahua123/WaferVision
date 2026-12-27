import type {
  CarinthiaStats,
  InspectionEvent,
  LotSummary,
  SecomRecord,
  SecomSummary,
  SemBatchResult,
  SemPrediction,
  SemSample,
  TelemetryMessage,
  WM811KStats,
  WaferDetail,
  WaferSummary,
  YieldTrendItem,
} from '@/types'

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init)
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`HTTP ${res.status}: ${text}`)
  }
  return res.json() as Promise<T>
}

export const api = {
  getHealth: () =>
    fetchJson<{
      status: string
      datasetsLoaded: boolean
      waferCount: number
      semSampleCount: number
      secomRecordCount: number
      onnxLoaded: boolean
      onnxProvider: string
    }>('/api/health'),

  getSystemInfo: () => fetchJson<Record<string, unknown>>('/api/system/info'),

  getWafers: (params?: {
    failure_type?: string
    lot_name?: string
    min_yield?: number
    max_yield?: number
    search?: string
    include_matrix?: boolean
  }) => {
    const q = new URLSearchParams()
    if (params?.failure_type && params.failure_type !== 'ALL') q.set('failure_type', params.failure_type)
    if (params?.lot_name && params.lot_name !== 'ALL') q.set('lot_name', params.lot_name)
    if (params?.min_yield !== undefined) q.set('min_yield', String(params.min_yield))
    if (params?.max_yield !== undefined) q.set('max_yield', String(params.max_yield))
    if (params?.search) q.set('search', params.search)
    if (params?.include_matrix) q.set('include_matrix', 'true')
    const qs = q.toString()
    return fetchJson<{ total: number; stats: WM811KStats; wafers: WaferSummary[] }>(
      `/api/wafers${qs ? `?${qs}` : ''}`,
    )
  },

  getWafer: (id: string) => fetchJson<WaferDetail>(`/api/wafers/${encodeURIComponent(id)}`),

  getLots: () =>
    fetchJson<{ total: number; lots: LotSummary[]; yieldTrend: YieldTrendItem[] }>('/api/lots'),

  getSemSamples: (defectClass?: string) => {
    const qs = defectClass && defectClass !== 'ALL' ? `?defect_class=${encodeURIComponent(defectClass)}` : ''
    return fetchJson<{
      total: number
      stats: CarinthiaStats
      model: { loaded: boolean; activeProvider: string; availableProviders: string[]; meta: Record<string, unknown> }
      samples: SemSample[]
    }>(`/api/sem/samples${qs}`)
  },

  inferSemSample: (sampleId: string) =>
    fetchJson<{ sample: SemSample; match: boolean; prediction: SemPrediction }>(
      `/api/sem/${encodeURIComponent(sampleId)}/infer`,
      { method: 'POST' },
    ),

  inferSemBatch: (payload: { sampleIds?: string[]; defectClass?: string; limit?: number; batchSize?: number }) =>
    fetchJson<SemBatchResult>('/api/sem/infer-batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  inferSemUpload: async (file: File) => {
    const form = new FormData()
    form.append('file', file)
    return fetchJson<{ filename: string; prediction: SemPrediction }>('/api/sem/infer-upload', {
      method: 'POST',
      body: form,
    })
  },

  getSecomSummary: () => fetchJson<SecomSummary>('/api/secom/summary'),

  getSecomRecords: (offset = 0, limit = 150, onlyFail = false) =>
    fetchJson<{ total: number; offset: number; limit: number; records: SecomRecord[] }>(
      `/api/secom/records?offset=${offset}&limit=${limit}&only_fail=${onlyFail}`,
    ),

  getEvents: (limit = 40) => fetchJson<{ events: InspectionEvent[] }>(`/api/events?limit=${limit}`),
}

export class TelemetrySocket {
  private ws: WebSocket | null = null
  private reconnectTimer: number | null = null
  private closedManually = false
  private onMessageCb: (msg: TelemetryMessage) => void
  private onStatusCb: (connected: boolean) => void

  constructor(onMessage: (msg: TelemetryMessage) => void, onStatus: (connected: boolean) => void) {
    this.onMessageCb = onMessage
    this.onStatusCb = onStatus
  }

  connect(): void {
    this.closedManually = false
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const url = `${proto}//${window.location.host}/ws/telemetry`
    try {
      this.ws = new WebSocket(url)
      this.ws.onopen = () => {
        this.onStatusCb(true)
      }
      this.ws.onmessage = (ev) => {
        try {
          const data = JSON.parse(ev.data) as TelemetryMessage
          this.onMessageCb(data)
        } catch {
          // ignore malformed frames
        }
      }
      this.ws.onclose = () => {
        this.onStatusCb(false)
        if (!this.closedManually) {
          this.reconnectTimer = window.setTimeout(() => this.connect(), 2500)
        }
      }
      this.ws.onerror = () => {
        this.onStatusCb(false)
      }
    } catch {
      this.onStatusCb(false)
    }
  }

  sendCommand(cmd: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(cmd))
    }
  }

  disconnect(): void {
    this.closedManually = true
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.ws?.close()
    this.ws = null
  }
}
