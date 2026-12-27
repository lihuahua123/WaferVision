/**
 * 2D Uniform Spatial Grid Index for O(1) die / defect spatial picking & box selection.
 * Includes a naive O(N) linear scan implementation for direct performance benchmarking.
 */

export interface SpatialGridData {
  gridSize: number
  minX: number
  minZ: number
  cellSize: number
  cellStarts: Int32Array<ArrayBuffer>
  cellCounts: Int32Array<ArrayBuffer>
  sortedIndices: Int32Array<ArrayBuffer>
}

export function buildSpatialGrid(
  positionsXZ: Float32Array,
  count: number,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  gridSize = 64,
): SpatialGridData {
  const span = Math.max(maxX - minX, maxZ - minZ, 1e-4)
  const cellSize = span / gridSize
  const totalCells = gridSize * gridSize

  const cellCounts = new Int32Array(totalCells)
  for (let i = 0; i < count; i++) {
    const x = positionsXZ[i * 2]
    const z = positionsXZ[i * 2 + 1]
    const cx = Math.min(gridSize - 1, Math.max(0, Math.floor((x - minX) / cellSize)))
    const cz = Math.min(gridSize - 1, Math.max(0, Math.floor((z - minZ) / cellSize)))
    cellCounts[cz * gridSize + cx]++
  }

  const cellStarts = new Int32Array(totalCells)
  let offset = 0
  for (let c = 0; c < totalCells; c++) {
    cellStarts[c] = offset
    offset += cellCounts[c]
  }

  const writeOffsets = new Int32Array(cellStarts)
  const sortedIndices = new Int32Array(count)
  for (let i = 0; i < count; i++) {
    const x = positionsXZ[i * 2]
    const z = positionsXZ[i * 2 + 1]
    const cx = Math.min(gridSize - 1, Math.max(0, Math.floor((x - minX) / cellSize)))
    const cz = Math.min(gridSize - 1, Math.max(0, Math.floor((z - minZ) / cellSize)))
    const cellIdx = cz * gridSize + cx
    sortedIndices[writeOffsets[cellIdx]++] = i
  }

  return {
    gridSize,
    minX,
    minZ,
    cellSize,
    cellStarts,
    cellCounts,
    sortedIndices,
  }
}

/** O(1) average-case nearest die lookup using 3x3 neighborhood cell scan. */
export function queryNearestGrid(
  grid: SpatialGridData,
  positionsXZ: Float32Array,
  targetX: number,
  targetZ: number,
  maxRadius: number,
): number {
  const { gridSize, minX, minZ, cellSize, cellStarts, cellCounts, sortedIndices } = grid
  const cx = Math.floor((targetX - minX) / cellSize)
  const cz = Math.floor((targetZ - minZ) / cellSize)
  const searchCells = Math.max(1, Math.ceil(maxRadius / cellSize))

  let bestIdx = -1
  let bestDistSq = maxRadius * maxRadius

  const minCx = Math.max(0, cx - searchCells)
  const maxCx = Math.min(gridSize - 1, cx + searchCells)
  const minCz = Math.max(0, cz - searchCells)
  const maxCz = Math.min(gridSize - 1, cz + searchCells)

  for (let gz = minCz; gz <= maxCz; gz++) {
    const rowOff = gz * gridSize
    for (let gx = minCx; gx <= maxCx; gx++) {
      const cell = rowOff + gx
      const start = cellStarts[cell]
      const end = start + cellCounts[cell]
      for (let p = start; p < end; p++) {
        const idx = sortedIndices[p]
        const dx = positionsXZ[idx * 2] - targetX
        const dz = positionsXZ[idx * 2 + 1] - targetZ
        const d2 = dx * dx + dz * dz
        if (d2 < bestDistSq) {
          bestDistSq = d2
          bestIdx = idx
        }
      }
    }
  }
  return bestIdx
}

/** O(N) brute-force linear scan baseline for picking performance comparison. */
export function queryNearestLinear(
  positionsXZ: Float32Array,
  count: number,
  targetX: number,
  targetZ: number,
  maxRadius: number,
): number {
  let bestIdx = -1
  let bestDistSq = maxRadius * maxRadius
  for (let i = 0; i < count; i++) {
    const dx = positionsXZ[i * 2] - targetX
    const dz = positionsXZ[i * 2 + 1] - targetZ
    const d2 = dx * dx + dz * dz
    if (d2 < bestDistSq) {
      bestDistSq = d2
      bestIdx = i
    }
  }
  return bestIdx
}

/** O(k) rectangular region query using the 2D Spatial Grid. */
export function queryBoxGrid(
  grid: SpatialGridData,
  positionsXZ: Float32Array,
  x0: number,
  z0: number,
  x1: number,
  z1: number,
): number[] {
  const minQx = Math.min(x0, x1)
  const maxQx = Math.max(x0, x1)
  const minQz = Math.min(z0, z1)
  const maxQz = Math.max(z0, z1)

  const { gridSize, minX, minZ, cellSize, cellStarts, cellCounts, sortedIndices } = grid
  const minCx = Math.max(0, Math.floor((minQx - minX) / cellSize))
  const maxCx = Math.min(gridSize - 1, Math.floor((maxQx - minX) / cellSize))
  const minCz = Math.max(0, Math.floor((minQz - minZ) / cellSize))
  const maxCz = Math.min(gridSize - 1, Math.floor((maxQz - minZ) / cellSize))

  const hits: number[] = []
  for (let gz = minCz; gz <= maxCz; gz++) {
    const rowOff = gz * gridSize
    for (let gx = minCx; gx <= maxCx; gx++) {
      const cell = rowOff + gx
      const start = cellStarts[cell]
      const end = start + cellCounts[cell]
      for (let p = start; p < end; p++) {
        const idx = sortedIndices[p]
        const x = positionsXZ[idx * 2]
        const z = positionsXZ[idx * 2 + 1]
        if (x >= minQx && x <= maxQx && z >= minQz && z <= maxQz) {
          hits.push(idx)
        }
      }
    }
  }
  return hits
}
