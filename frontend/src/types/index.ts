export type NavTab = 'batch' | 'inspection' | 'equipment' | 'defects' | 'monitoring' | 'benchmark'

export interface WaferSummary {
  id: string
  lotName: string
  waferIndex: number
  failureType: string
  failureTypeZh: string
  rows: number
  cols: number
  totalDies: number
  passDies: number
  failDies: number
  yieldRate: number
  dataset: string
}

export interface WaferDetail extends WaferSummary {
  matrix: number[][]
}

export interface WM811KClassStat {
  failureType: string
  failureTypeZh: string
  color: string
  sourceCount: number
  curatedCount: number
}

export interface WM811KStats {
  dataset: string
  source: string
  dataSourceType: string
  totalSourceWafers: number
  curatedWaferCount: number
  classDistribution: WM811KClassStat[]
}

export interface LotSummary {
  lotName: string
  waferCount: number
  totalDies: number
  passDies: number
  failDies: number
  avgYield: number
  dominantPattern: string
  waferIds: string[]
}

export interface YieldTrendItem {
  id: string
  lotName: string
  failureType: string
  failureTypeZh: string
  yieldRate: number
  failDies: number
  totalDies: number
}

export interface SemSample {
  id: string
  filename: string
  originalFilename: string
  imageUrl: string
  groundTruthClass: string
  classIndex: number
  width: number
  height: number
  meanIntensity: number
  contrastStd: number
  dataset: string
}

export interface SemProbability {
  className: string
  classIndex: number
  probability: number
  confidencePct: number
}

export interface SemPrediction {
  predictedClass: string
  predictedIndex: number
  confidence: number
  confidencePct: number
  latencyMs: number
  provider: string
  probabilities: SemProbability[]
}

export interface SemBatchResult {
  count: number
  batchSize: number
  provider: string
  preprocessMs: number
  totalInferenceMs: number
  avgLatencyPerImageMs: number
  throughputImgPerSec: number
  batchAccuracyPct: number
  results: Array<SemPrediction & { id: string; groundTruthClass: string; match: boolean }>
}

export interface CarinthiaStats {
  dataset: string
  doi: string
  source: string
  dataSourceType: string
  note: string
  totalSourceImages: number
  curatedImageCount: number
  classes: Array<{
    className: string
    classIndex: number
    sourceCount: number
    curatedCount: number
  }>
}

export interface SecomFeatureMeta {
  key: string
  rawColumnIndex: number
  label: string
  failCorrelation: number
  mean: number
  std: number
}

export interface SecomRecord {
  index: number
  recordId: string
  timestamp: string
  status: 'PASS' | 'FAIL'
  label: number
  anomalyScore: number
  topAnomalySensor: string
  topAnomalyZ: number
  zScores: Record<string, number>
  rawValues: Record<string, number>
}

export interface SecomSummary {
  dataset: string
  license: string
  source: string
  dataSourceType: string
  note: string
  totalRecords: number
  totalOriginalFeatures: number
  passCount: number
  failCount: number
  yieldRate: number
  features: SecomFeatureMeta[]
}

export interface EquipmentFrame {
  sourceTag: string
  tick: number
  cycleCount: number
  timestamp: string
  phase: string
  phaseLabel: string
  scanProgressPct: number
  beamActive: boolean
  kinematics: {
    robotBaseAngle: number
    robotArmExtend: number
    robotZ: number
    waferLocation: 'foup' | 'robot' | 'chuck'
    stageX: number
    stageY: number
    stageTheta: number
  }
  telemetry: {
    vacuumTorr: number
    chuckTempC: number
    beamCurrentPa: number
    focusErrorNm: number
    stageVibrationNm: number
  }
  incrementalDefect: {
    xMm: number
    yMm: number
    severity: number
    defectTag: string
  } | null
  alarm: {
    severity: string
    code: string
    message: string
  } | null
}

export interface SecomWsFrame {
  sourceTag: string
  totalRecords: number
  record: SecomRecord
  alarm: {
    severity: string
    code: string
    message: string
  } | null
}

export interface TelemetryMessage {
  type: 'telemetry'
  equipment: EquipmentFrame
  secom: SecomWsFrame | null
}

export interface InspectionEvent {
  id: string
  timestamp: string
  level: string
  module: string
  message: string
  meta?: Record<string, unknown>
}

export interface SelectedDieInfo {
  index: number
  row: number
  col: number
  status: number // 1=pass, 2=fail
  worldX: number
  worldZ: number
  density: number
}

export interface BoxSelectionStats {
  totalDies: number
  passDies: number
  failDies: number
  yieldRate: number
}

export interface RenderHudMetrics {
  fps: number
  avgFrameMs: number
  p99FrameMs: number
  drawCalls: number
  triangles: number
  activeDies: number
  failedDies: number
  bufferMemoryMb: number
  lodLevel: string
}

export interface BenchmarkTrialResult {
  dimension: string
  dimensionZh: string
  variant: 'baseline' | 'optimized' | 'ultra'
  label: string
  dieCount: number
  failedCount: number
  fps: number
  avgFrameMs: number
  p99FrameMs: number
  drawCalls: number
  memoryMb: number
  extraMetricName: string
  extraMetricValue: number
  extraMetricUnit: string
  note: string
}
