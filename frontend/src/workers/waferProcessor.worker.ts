/**
 * Dedicated Web Worker for off-thread semiconductor wafer map processing:
 * - Matrix -> TypedArray geometry buffer packing
 * - Local defect density heatmap calculation
 * - Multi-wafer stress array generation (up to 1,000,000 dies) from real WM-811K templates
 * - 2D Spatial Grid Index construction
 * Uses zero-copy Transferable ArrayBuffers back to the render thread.
 */

import { buildSpatialGrid } from '@/engine/spatialGrid'

export interface SingleWaferRequest {
  type: 'parseSingleWafer'
  requestId: number
  matrix: number[][]
  waferRadius: number
}

export interface StressGridRequest {
  type: 'generateStressGrid'
  requestId: number
  templates: number[][][]
  targetDieCount: number
  spreadRadius: number
}

export type WorkerRequest = SingleWaferRequest | StressGridRequest

export interface PackedWaferBuffers {
  type: 'packedWaferResult'
  requestId: number
  count: number
  passCount: number
  failCount: number
  dieWidth: number
  dieDepth: number
  positionsXZ: Float32Array<ArrayBuffer>
  rowsCols: Uint16Array<ArrayBuffer>
  statuses: Uint8Array<ArrayBuffer>
  densities: Float32Array<ArrayBuffer>
  gridSize: number
  minX: number
  minZ: number
  cellSize: number
  cellStarts: Int32Array<ArrayBuffer>
  cellCounts: Int32Array<ArrayBuffer>
  sortedIndices: Int32Array<ArrayBuffer>
  workerDurationMs: number
}

function packSingleWafer(matrix: number[][], waferRadius: number) {
  const t0 = performance.now()
  const rows = matrix.length
  const cols = rows > 0 ? matrix[0].length : 0

  let count = 0
  let passCount = 0
  let failCount = 0
  for (let r = 0; r < rows; r++) {
    const row = matrix[r]
    for (let c = 0; c < cols; c++) {
      const v = row[c]
      if (v === 1 || v === 2) {
        count++
        if (v === 1) passCount++
        else failCount++
      }
    }
  }

  const positionsXZ = new Float32Array(count * 2)
  const rowsCols = new Uint16Array(count * 2)
  const statuses = new Uint8Array(count)
  const densities = new Float32Array(count)

  const maxDim = Math.max(rows, cols, 1)
  const pitch = (waferRadius * 1.88) / maxDim
  const dieWidth = pitch * 0.86
  const dieDepth = pitch * 0.86
  const halfR = (rows - 1) * 0.5
  const halfC = (cols - 1) * 0.5

  let idx = 0
  let minX = Infinity
  let maxX = -Infinity
  let minZ = Infinity
  let maxZ = -Infinity

  for (let r = 0; r < rows; r++) {
    const row = matrix[r]
    for (let c = 0; c < cols; c++) {
      const v = row[c]
      if (v !== 1 && v !== 2) continue

      const x = (c - halfC) * pitch
      const z = (r - halfR) * pitch
      positionsXZ[idx * 2] = x
      positionsXZ[idx * 2 + 1] = z
      rowsCols[idx * 2] = r
      rowsCols[idx * 2 + 1] = c
      statuses[idx] = v

      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (z < minZ) minZ = z
      if (z > maxZ) maxZ = z

      // Local 5x5 neighborhood defect density for GPU heatmap shader
      let localTotal = 0
      let localFail = 0
      const r0 = Math.max(0, r - 2)
      const r1 = Math.min(rows - 1, r + 2)
      const c0 = Math.max(0, c - 2)
      const c1 = Math.min(cols - 1, c + 2)
      for (let nr = r0; nr <= r1; nr++) {
        const nRow = matrix[nr]
        for (let nc = c0; nc <= c1; nc++) {
          const nv = nRow[nc]
          if (nv === 1 || nv === 2) {
            localTotal++
            if (nv === 2) localFail++
          }
        }
      }
      densities[idx] = localTotal > 0 ? localFail / localTotal : 0
      idx++
    }
  }

  const grid = buildSpatialGrid(
    positionsXZ,
    count,
    Number.isFinite(minX) ? minX - pitch : -waferRadius,
    Number.isFinite(maxX) ? maxX + pitch : waferRadius,
    Number.isFinite(minZ) ? minZ - pitch : -waferRadius,
    Number.isFinite(maxZ) ? maxZ + pitch : waferRadius,
    64,
  )

  return {
    count,
    passCount,
    failCount,
    dieWidth,
    dieDepth,
    positionsXZ,
    rowsCols,
    statuses,
    densities,
    grid,
    workerDurationMs: performance.now() - t0,
  }
}

function generateStressGrid(templates: number[][][], targetDieCount: number, spreadRadius: number) {
  const t0 = performance.now()
  const safeTemplates = templates.length > 0 ? templates : [[[1, 2], [1, 1]]]

  // Pre-extract valid die offsets & statuses from real WM-811K templates
  const parsed = safeTemplates.map((mat) => {
    const rows = mat.length
    const cols = mat[0]?.length || 1
    const pts: Array<[number, number, number]> = []
    const halfR = (rows - 1) * 0.5
    const halfC = (cols - 1) * 0.5
    const invMax = 1 / Math.max(rows, cols, 1)
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const v = mat[r][c]
        if (v === 1 || v === 2) {
          pts.push([(c - halfC) * invMax, (r - halfR) * invMax, v])
        }
      }
    }
    return pts
  })

  const avgPerWafer = Math.max(1, Math.round(parsed.reduce((acc, p) => acc + p.length, 0) / parsed.length))
  const waferCopies = Math.max(1, Math.ceil(targetDieCount / avgPerWafer))
  const gridCols = Math.ceil(Math.sqrt(waferCopies))
  const gridRows = Math.ceil(waferCopies / gridCols)

  const positionsXZ = new Float32Array(targetDieCount * 2)
  const rowsCols = new Uint16Array(targetDieCount * 2)
  const statuses = new Uint8Array(targetDieCount)
  const densities = new Float32Array(targetDieCount)

  const cellSpan = (spreadRadius * 2) / Math.max(gridCols, gridRows)
  const waferDiameter = cellSpan * 0.86
  const dieWidth = Math.max(0.012, waferDiameter / 44)
  const dieDepth = dieWidth

  let written = 0
  let passCount = 0
  let failCount = 0
  let minX = Infinity
  let maxX = -Infinity
  let minZ = Infinity
  let maxZ = -Infinity

  for (let w = 0; w < waferCopies && written < targetDieCount; w++) {
    const tpl = parsed[w % parsed.length]
    const gr = Math.floor(w / gridCols)
    const gc = w % gridCols
    const cx = (gc - (gridCols - 1) * 0.5) * cellSpan
    const cz = (gr - (gridRows - 1) * 0.5) * cellSpan

    // Deterministic slight rotation per tiled wafer
    const angle = ((w * 37) % 360) * (Math.PI / 180)
    const cosA = Math.cos(angle)
    const sinA = Math.sin(angle)

    for (let i = 0; i < tpl.length && written < targetDieCount; i++) {
      const [nx, nz, status] = tpl[i]
      const rx = (nx * cosA - nz * sinA) * waferDiameter
      const rz = (nx * sinA + nz * cosA) * waferDiameter
      const x = cx + rx
      const z = cz + rz

      positionsXZ[written * 2] = x
      positionsXZ[written * 2 + 1] = z
      rowsCols[written * 2] = gr & 0xffff
      rowsCols[written * 2 + 1] = gc & 0xffff
      statuses[written] = status
      densities[written] = status === 2 ? 0.85 : 0.12 + 0.18 * Math.hypot(nx, nz)

      if (status === 2) failCount++
      else passCount++
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (z < minZ) minZ = z
      if (z > maxZ) maxZ = z
      written++
    }
  }

  const gridSize = targetDieCount >= 200_000 ? 128 : 64
  const grid = buildSpatialGrid(
    positionsXZ,
    written,
    minX - 0.1,
    maxX + 0.1,
    minZ - 0.1,
    maxZ + 0.1,
    gridSize,
  )

  return {
    count: written,
    passCount,
    failCount,
    dieWidth,
    dieDepth,
    positionsXZ,
    rowsCols,
    statuses,
    densities,
    grid,
    workerDurationMs: performance.now() - t0,
  }
}

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data
  const res =
    msg.type === 'parseSingleWafer'
      ? packSingleWafer(msg.matrix, msg.waferRadius)
      : generateStressGrid(msg.templates, msg.targetDieCount, msg.spreadRadius)

  const response: PackedWaferBuffers = {
    type: 'packedWaferResult',
    requestId: msg.requestId,
    count: res.count,
    passCount: res.passCount,
    failCount: res.failCount,
    dieWidth: res.dieWidth,
    dieDepth: res.dieDepth,
    positionsXZ: res.positionsXZ,
    rowsCols: res.rowsCols,
    statuses: res.statuses,
    densities: res.densities,
    gridSize: res.grid.gridSize,
    minX: res.grid.minX,
    minZ: res.grid.minZ,
    cellSize: res.grid.cellSize,
    cellStarts: res.grid.cellStarts,
    cellCounts: res.grid.cellCounts,
    sortedIndices: res.grid.sortedIndices,
    workerDurationMs: res.workerDurationMs,
  }

  const workerSelf = self as unknown as { postMessage(message: unknown, transfer: Transferable[]): void }
  workerSelf.postMessage(response, [
    response.positionsXZ.buffer,
    response.rowsCols.buffer,
    response.statuses.buffer,
    response.densities.buffer,
    response.cellStarts.buffer,
    response.cellCounts.buffer,
    response.sortedIndices.buffer,
  ])
}
