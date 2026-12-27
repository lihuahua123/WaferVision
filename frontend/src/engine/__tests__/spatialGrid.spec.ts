import { describe, expect, it } from 'vitest'
import { buildSpatialGrid, queryBoxGrid, queryNearestGrid, queryNearestLinear } from '@/engine/spatialGrid'

describe('SpatialGrid 2D Index', () => {
  it('matches O(N) linear scan nearest picking across random queries', () => {
    const n = 5000
    const positions = new Float32Array(n * 2)
    for (let i = 0; i < n; i++) {
      const col = i % 100
      const row = Math.floor(i / 100)
      positions[i * 2] = (col - 50) * 0.2
      positions[i * 2 + 1] = (row - 25) * 0.2
    }

    const grid = buildSpatialGrid(positions, n, -12, 12, -12, 12, 48)
    for (let q = 0; q < 25; q++) {
      const tx = ((q * 3.7) % 18) - 9
      const tz = ((q * 2.3) % 9) - 4.5
      const idxLin = queryNearestLinear(positions, n, tx, tz, 0.35)
      const idxGrid = queryNearestGrid(grid, positions, tx, tz, 0.35)
      expect(idxGrid).toBe(idxLin)
    }
  })

  it('returns exact dies inside rectangular box selection', () => {
    const positions = new Float32Array([
      -2, -2,
      -1, 0,
      0, 0,
      1, 1,
      5, 5,
    ])
    const grid = buildSpatialGrid(positions, 5, -6, 6, -6, 6, 16)
    const hits = queryBoxGrid(grid, positions, -1.5, -0.5, 1.5, 1.5).sort((a, b) => a - b)
    expect(hits).toEqual([1, 2, 3])
  })
})
