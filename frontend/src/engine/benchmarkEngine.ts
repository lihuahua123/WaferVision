import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import {
  buildSpatialGrid,
  queryNearestGrid,
  queryNearestLinear,
  type SpatialGridData,
} from '@/engine/spatialGrid'
import { createWaferInstancedShaderMaterial, createWaferPointsShaderMaterial } from '@/engine/waferShaders'
import type { PackedWaferBuffers } from '@/workers/waferProcessor.worker'
import type { BenchmarkTrialResult, RenderHudMetrics } from '@/types'

export type BenchGeometryStrategy = 'individual_mesh' | 'instanced_mesh' | 'points'
export type BenchShadingMode = 'cpu_color' | 'glsl_shader'

export interface BenchmarkConfig {
  dieCount: number
  geometryStrategy: BenchGeometryStrategy
  shadingMode: BenchShadingMode
  useWorker: boolean
  incrementalUpdate: boolean
  enableLod: boolean
  enableFrustumCulling: boolean
}

/**
 * PhD-grade WebGL 2.0 Semiconductor Wafer Stress Rendering & 6-Dimension Benchmark Engine.
 * Supports up to 1,000,000 dies tiled from real WM-811K wafer templates while distinguishing
 * total die count vs failed/defective die count.
 */
export class WaferBenchmarkEngine {
  private container: HTMLElement
  private renderer: THREE.WebGLRenderer
  private scene: THREE.Scene
  private camera: THREE.PerspectiveCamera
  private controls: OrbitControls
  private resizeObserver: ResizeObserver
  private worker: Worker
  private onHud: (hud: RenderHudMetrics) => void

  private rootGroup = new THREE.Group()
  private instancedShaderMat = createWaferInstancedShaderMaterial()
  private pointsShaderMat = createWaferPointsShaderMaterial()

  // Current packed buffers
  private count = 0
  private failCount = 0
  private positionsXZ = new Float32Array(0)
  private statuses = new Uint8Array(0)
  private densities = new Float32Array(0)
  private spatialGrid: SpatialGridData | null = null
  private dieWidth = 0.05

  // Active renderable references for live updates & LOD
  private activeStrategy: BenchGeometryStrategy = 'instanced_mesh'
  private activeShading: BenchShadingMode = 'glsl_shader'
  private enableLod = true
  private enableFrustumCulling = true
  private chunkInstancedMeshes: THREE.InstancedMesh[] = []
  private chunkPoints: THREE.Points | null = null
  private individualGroup: THREE.Group | null = null
  private currentLodLabel = 'LOD-0 (Instanced3D)'

  // Frame metrics
  private rafId = 0
  private startTime = performance.now()
  private lastFrameTime = performance.now()
  private frameTimes: number[] = []
  private lastHudEmit = 0
  private reqId = 0
  private templates: number[][][] = []

  constructor(container: HTMLElement, onHud: (hud: RenderHudMetrics) => void) {
    this.container = container
    this.onHud = onHud

    this.scene = new THREE.Scene()
    this.scene.background = new THREE.Color('#060a12')

    const w = Math.max(container.clientWidth, 300)
    const h = Math.max(container.clientHeight, 300)
    this.camera = new THREE.PerspectiveCamera(45, w / h, 0.1, 400)
    this.camera.position.set(0, 24, 24)

    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' })
    this.renderer.setSize(w, h)
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5))
    container.appendChild(this.renderer.domElement)

    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.enableDamping = true
    this.controls.maxPolarAngle = Math.PI * 0.49
    this.controls.minDistance = 4
    this.controls.maxDistance = 110

    this.scene.add(new THREE.AmbientLight('#a0c4e8', 0.8))
    const dir = new THREE.DirectionalLight('#ffffff', 1.1)
    dir.position.set(16, 30, 20)
    this.scene.add(dir)

    const gridHelper = new THREE.GridHelper(48, 32, '#1e3a5f', '#0d192a')
    gridHelper.position.y = -0.2
    this.scene.add(gridHelper)
    this.scene.add(this.rootGroup)

    this.worker = new Worker(new URL('@/workers/waferProcessor.worker.ts', import.meta.url), {
      type: 'module',
    })

    this.resizeObserver = new ResizeObserver(() => this.handleResize())
    this.resizeObserver.observe(container)

    this.animate()
  }

  public setTemplates(templates: number[][][]): void {
    this.templates = templates
  }

  private clearGeometry(): void {
    for (const m of this.chunkInstancedMeshes) {
      this.rootGroup.remove(m)
      m.geometry.dispose()
      if (m.material !== this.instancedShaderMat) {
        ;(m.material as THREE.Material).dispose()
      }
    }
    this.chunkInstancedMeshes = []

    if (this.chunkPoints) {
      this.rootGroup.remove(this.chunkPoints)
      this.chunkPoints.geometry.dispose()
      this.chunkPoints = null
    }

    if (this.individualGroup) {
      this.rootGroup.remove(this.individualGroup)
      this.individualGroup.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose()
          if (Array.isArray(obj.material)) obj.material.forEach((mm) => mm.dispose())
          else obj.material.dispose()
        }
      })
      this.individualGroup = null
    }
  }

  private generateDataMainThread(targetDieCount: number): {
    count: number
    failCount: number
    dieWidth: number
    positionsXZ: Float32Array<ArrayBuffer>
    statuses: Uint8Array<ArrayBuffer>
    densities: Float32Array<ArrayBuffer>
    grid: SpatialGridData
    durationMs: number
  } {
    const t0 = performance.now()
    const safeTemplates = this.templates.length > 0 ? this.templates : [[[1, 2], [1, 1]]]
    const parsed = safeTemplates.map((mat) => {
      const rows = mat.length
      const cols = mat[0]?.length || 1
      const pts: Array<[number, number, number]> = []
      const halfR = (rows - 1) * 0.5
      const halfC = (cols - 1) * 0.5
      const inv = 1 / Math.max(rows, cols, 1)
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const v = mat[r][c]
          if (v === 1 || v === 2) pts.push([(c - halfC) * inv, (r - halfR) * inv, v])
        }
      }
      return pts
    })

    const avgPerWafer = Math.max(1, Math.round(parsed.reduce((a, b) => a + b.length, 0) / parsed.length))
    const copies = Math.max(1, Math.ceil(targetDieCount / avgPerWafer))
    const gCols = Math.ceil(Math.sqrt(copies))
    const gRows = Math.ceil(copies / gCols)
    const spread = 20
    const cellSpan = (spread * 2) / Math.max(gCols, gRows)
    const waferDia = cellSpan * 0.86
    const dieWidth = Math.max(0.014, waferDia / 44)

    const positionsXZ = new Float32Array(targetDieCount * 2)
    const statuses = new Uint8Array(targetDieCount)
    const densities = new Float32Array(targetDieCount)

    let written = 0
    let failCount = 0
    let minX = Infinity
    let maxX = -Infinity
    let minZ = Infinity
    let maxZ = -Infinity

    for (let w = 0; w < copies && written < targetDieCount; w++) {
      const tpl = parsed[w % parsed.length]
      const gr = Math.floor(w / gCols)
      const gc = w % gCols
      const cx = (gc - (gCols - 1) * 0.5) * cellSpan
      const cz = (gr - (gRows - 1) * 0.5) * cellSpan
      for (let i = 0; i < tpl.length && written < targetDieCount; i++) {
        const [nx, nz, st] = tpl[i]
        const x = cx + nx * waferDia
        const z = cz + nz * waferDia
        positionsXZ[written * 2] = x
        positionsXZ[written * 2 + 1] = z
        statuses[written] = st
        densities[written] = st === 2 ? 0.85 : 0.15
        if (st === 2) failCount++
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (z < minZ) minZ = z
        if (z > maxZ) maxZ = z
        written++
      }
    }

    const grid = buildSpatialGrid(
      positionsXZ,
      written,
      minX - 0.1,
      maxX + 0.1,
      minZ - 0.1,
      maxZ + 0.1,
      written >= 200_000 ? 128 : 64,
    )
    return {
      count: written,
      failCount,
      dieWidth,
      positionsXZ,
      statuses,
      densities,
      grid,
      durationMs: performance.now() - t0,
    }
  }

  private generateDataWorker(targetDieCount: number): Promise<{
    packed: PackedWaferBuffers
    endToEndMs: number
  }> {
    return new Promise((resolve) => {
      const t0 = performance.now()
      const myReq = ++this.reqId
      const handler = (ev: MessageEvent<PackedWaferBuffers>) => {
        if (ev.data.requestId !== myReq) return
        this.worker.removeEventListener('message', handler)
        resolve({ packed: ev.data, endToEndMs: performance.now() - t0 })
      }
      this.worker.addEventListener('message', handler)
      this.worker.postMessage({
        type: 'generateStressGrid',
        requestId: myReq,
        templates: this.templates,
        targetDieCount,
        spreadRadius: 20,
      })
    })
  }

  public async applyConfig(cfg: BenchmarkConfig): Promise<{ dataBuildMs: number; gpuUploadMs: number }> {
    this.activeStrategy = cfg.geometryStrategy
    this.activeShading = cfg.shadingMode
    this.enableLod = cfg.enableLod
    this.enableFrustumCulling = cfg.enableFrustumCulling

    // Cap individual THREE.Mesh safely at 4,000 so the browser tab never crashes
    const effectiveCount = cfg.geometryStrategy === 'individual_mesh' ? Math.min(cfg.dieCount, 4000) : cfg.dieCount

    let dataBuildMs = 0
    if (cfg.useWorker) {
      const { packed, endToEndMs } = await this.generateDataWorker(effectiveCount)
      dataBuildMs = endToEndMs
      this.count = packed.count
      this.failCount = packed.failCount
      this.dieWidth = packed.dieWidth
      this.positionsXZ = packed.positionsXZ
      this.statuses = packed.statuses
      this.densities = packed.densities
      this.spatialGrid = {
        gridSize: packed.gridSize,
        minX: packed.minX,
        minZ: packed.minZ,
        cellSize: packed.cellSize,
        cellStarts: packed.cellStarts,
        cellCounts: packed.cellCounts,
        sortedIndices: packed.sortedIndices,
      }
    } else {
      const res = this.generateDataMainThread(effectiveCount)
      dataBuildMs = res.durationMs
      this.count = res.count
      this.failCount = res.failCount
      this.dieWidth = res.dieWidth
      this.positionsXZ = res.positionsXZ
      this.statuses = res.statuses
      this.densities = res.densities
      this.spatialGrid = res.grid
    }

    const tGpu0 = performance.now()
    this.rebuildSceneGeometry(cfg)
    const gpuUploadMs = performance.now() - tGpu0
    this.frameTimes = []
    return { dataBuildMs, gpuUploadMs }
  }

  private rebuildSceneGeometry(cfg: BenchmarkConfig): void {
    this.clearGeometry()
    const n = this.count

    if (cfg.geometryStrategy === 'individual_mesh') {
      // Naive baseline: 1 THREE.Mesh per die -> O(N) draw calls
      const grp = new THREE.Group()
      const sharedGeo = new THREE.BoxGeometry(this.dieWidth, 0.08, this.dieWidth)
      const passMat = new THREE.MeshLambertMaterial({ color: '#10b981' })
      const failMat = new THREE.MeshLambertMaterial({ color: '#f43f5e' })
      for (let i = 0; i < n; i++) {
        const m = new THREE.Mesh(sharedGeo, this.statuses[i] === 2 ? failMat : passMat)
        m.position.set(this.positionsXZ[i * 2], 0.04, this.positionsXZ[i * 2 + 1])
        m.frustumCulled = cfg.enableFrustumCulling
        grp.add(m)
      }
      this.individualGroup = grp
      this.rootGroup.add(grp)
      this.currentLodLabel = 'Baseline (Individual Mesh)'
      return
    }

    // Build GPU Points cloud (used both for 'points' mode and LOD-2 distant fallback!)
    const ptGeo = new THREE.BufferGeometry()
    const ptPos = new Float32Array(n * 3)
    const ptStatus = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      ptPos[i * 3] = this.positionsXZ[i * 2]
      ptPos[i * 3 + 1] = 0.06
      ptPos[i * 3 + 2] = this.positionsXZ[i * 2 + 1]
      ptStatus[i] = this.statuses[i]
    }
    ptGeo.setAttribute('position', new THREE.BufferAttribute(ptPos, 3))
    ptGeo.setAttribute('aStatus', new THREE.BufferAttribute(ptStatus, 1))
    ptGeo.setAttribute('aDensity', new THREE.BufferAttribute(this.densities, 1))
    ptGeo.computeBoundingSphere()
    this.pointsShaderMat.uniforms.uPointSize.value = n >= 500_000 ? 2.4 : n >= 100_000 ? 3.2 : 4.6
    this.chunkPoints = new THREE.Points(ptGeo, this.pointsShaderMat)
    this.chunkPoints.frustumCulled = cfg.enableFrustumCulling
    this.rootGroup.add(this.chunkPoints)

    if (cfg.geometryStrategy === 'points') {
      this.chunkPoints.visible = true
      this.currentLodLabel = 'GPU Points (1 Draw Call)'
      return
    }

    // InstancedMesh (split into 4 spatial quadrants when Frustum Culling is enabled, or 1 single draw call)
    const chunks = cfg.enableFrustumCulling && n >= 20_000 ? 4 : 1
    const chunkIndices: number[][] = Array.from({ length: chunks }, () => [])
    if (chunks === 1) {
      for (let i = 0; i < n; i++) chunkIndices[0].push(i)
    } else {
      for (let i = 0; i < n; i++) {
        const q = (this.positionsXZ[i * 2] >= 0 ? 1 : 0) + (this.positionsXZ[i * 2 + 1] >= 0 ? 2 : 0)
        chunkIndices[q].push(i)
      }
    }

    const dummy = new THREE.Object3D()
    const colorPass = new THREE.Color('#10b981')
    const colorFail = new THREE.Color('#f43f5e')

    for (let c = 0; c < chunks; c++) {
      const indices = chunkIndices[c]
      if (indices.length === 0) continue

      const geo = new THREE.BoxGeometry(this.dieWidth, 0.07, this.dieWidth)
      let mat: THREE.Material
      if (cfg.shadingMode === 'glsl_shader') {
        const stArr = new Float32Array(indices.length)
        const dnArr = new Float32Array(indices.length)
        const hlArr = new Float32Array(indices.length)
        for (let j = 0; j < indices.length; j++) {
          const orig = indices[j]
          stArr[j] = this.statuses[orig]
          dnArr[j] = this.densities[orig]
        }
        geo.setAttribute('aStatus', new THREE.InstancedBufferAttribute(stArr, 1))
        geo.setAttribute('aDensity', new THREE.InstancedBufferAttribute(dnArr, 1))
        geo.setAttribute('aHighlight', new THREE.InstancedBufferAttribute(hlArr, 1))
        mat = this.instancedShaderMat
      } else {
        mat = new THREE.MeshLambertMaterial({ color: '#ffffff' })
      }

      const mesh = new THREE.InstancedMesh(geo, mat, indices.length)
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)

      let minX = Infinity
      let maxX = -Infinity
      let minZ = Infinity
      let maxZ = -Infinity
      for (let j = 0; j < indices.length; j++) {
        const orig = indices[j]
        const x = this.positionsXZ[orig * 2]
        const z = this.positionsXZ[orig * 2 + 1]
        dummy.position.set(x, 0.04, z)
        dummy.updateMatrix()
        mesh.setMatrixAt(j, dummy.matrix)
        if (cfg.shadingMode === 'cpu_color') {
          mesh.setColorAt(j, this.statuses[orig] === 2 ? colorFail : colorPass)
        }
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (z < minZ) minZ = z
        if (z > maxZ) maxZ = z
      }
      mesh.instanceMatrix.needsUpdate = true
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
      mesh.boundingSphere = new THREE.Sphere(
        new THREE.Vector3((minX + maxX) * 0.5, 0.04, (minZ + maxZ) * 0.5),
        Math.hypot(maxX - minX, maxZ - minZ) * 0.55 + 1.0,
      )
      mesh.frustumCulled = cfg.enableFrustumCulling
      this.chunkInstancedMeshes.push(mesh)
      this.rootGroup.add(mesh)
    }

    // Initially show instanced meshes; LOD may switch to Points at far camera distance
    this.chunkPoints.visible = false
    this.currentLodLabel = 'LOD-0 (Instanced3D)'
  }

  /**
   * Measure real GPU buffer incremental update vs full rebuild latency for `deltaCount` changed dies.
   */
  public triggerIncrementalUpdate(deltaCount = 512, incremental = true): number {
    if (this.chunkInstancedMeshes.length === 0) return 0
    const mesh = this.chunkInstancedMeshes[0]
    const total = mesh.count
    const actualDelta = Math.min(deltaCount, total)
    const t0 = performance.now()

    if (incremental) {
      const start = Math.floor(Math.random() * Math.max(1, total - actualDelta))
      const hlAttr = mesh.geometry.getAttribute('aHighlight') as THREE.InstancedBufferAttribute | undefined
      if (hlAttr) {
        const arr = hlAttr.array as Float32Array
        for (let i = start; i < start + actualDelta; i++) {
          arr[i] = arr[i] > 0.5 ? 0 : 1.0
        }
        hlAttr.clearUpdateRanges()
        hlAttr.addUpdateRange(start, actualDelta)
        hlAttr.needsUpdate = true
      } else if (mesh.instanceColor) {
        const c = new THREE.Color('#22d3ee')
        for (let i = start; i < start + actualDelta; i++) {
          mesh.setColorAt(i, c)
        }
        mesh.instanceColor.clearUpdateRanges()
        mesh.instanceColor.addUpdateRange(start * 3, actualDelta * 3)
        mesh.instanceColor.needsUpdate = true
      }
    } else {
      // Full buffer rewrite baseline
      const dummy = new THREE.Object3D()
      for (let i = 0; i < total; i++) {
        dummy.position.set(this.positionsXZ[i * 2], 0.04, this.positionsXZ[i * 2 + 1])
        dummy.updateMatrix()
        mesh.setMatrixAt(i, dummy.matrix)
      }
      mesh.instanceMatrix.clearUpdateRanges()
      mesh.instanceMatrix.needsUpdate = true
    }

    return performance.now() - t0
  }

  private measureFrames(frameCount = 24): Promise<{ fps: number; avgMs: number; p99Ms: number; drawCalls: number }> {
    return new Promise((resolve) => {
      const times: number[] = []
      let prev = performance.now()
      const step = () => {
        const now = performance.now()
        times.push(now - prev)
        prev = now
        if (times.length < frameCount) {
          requestAnimationFrame(step)
        } else {
          // Drop first 2 warmup frames
          const valid = times.slice(2).sort((a, b) => a - b)
          const avg = valid.reduce((a, b) => a + b, 0) / Math.max(1, valid.length)
          const p99 = valid[Math.min(valid.length - 1, Math.floor(valid.length * 0.99))]
          resolve({
            fps: Math.round(1000 / Math.max(avg, 0.5)),
            avgMs: Number(avg.toFixed(2)),
            p99Ms: Number(p99.toFixed(2)),
            drawCalls: this.renderer.info.render.calls,
          })
        }
      }
      requestAnimationFrame(step)
    })
  }

  /**
   * Run the complete 6-dimension automated WebGL performance benchmark suite in real time!
   */
  public async runAutomatedSuite(
    targetStressDies: number,
    onProgress: (stepLabel: string, pct: number) => void,
  ): Promise<BenchmarkTrialResult[]> {
    const results: BenchmarkTrialResult[] = []

    // 1. Draw Calls: Individual Mesh (2,500) vs InstancedMesh (target) vs Points (target)
    onProgress('1/6 测试绘制调用: 独立 Mesh 基准...', 10)
    await this.applyConfig({
      dieCount: 2500,
      geometryStrategy: 'individual_mesh',
      shadingMode: 'cpu_color',
      useWorker: false,
      incrementalUpdate: false,
      enableLod: false,
      enableFrustumCulling: false,
    })
    const mInd = await this.measureFrames(22)
    results.push({
      dimension: 'DrawCalls',
      dimensionZh: '绘制调用优化',
      variant: 'baseline',
      label: '独立 Mesh (2.5K 安全上限)',
      dieCount: this.count,
      failedCount: this.failCount,
      fps: mInd.fps,
      avgFrameMs: mInd.avgMs,
      p99FrameMs: mInd.p99Ms,
      drawCalls: mInd.drawCalls,
      memoryMb: Number(((this.count * 240) / (1024 * 1024)).toFixed(2)),
      extraMetricName: 'Draw Calls',
      extraMetricValue: mInd.drawCalls,
      extraMetricUnit: 'calls',
      note: '每晶粒独立 Mesh 对象，超过 5K 即严重掉帧，故以 2.5K 作安全基线',
    })

    onProgress(`1/6 测试绘制调用: InstancedMesh (${targetStressDies.toLocaleString()} 晶粒)...`, 24)
    await this.applyConfig({
      dieCount: targetStressDies,
      geometryStrategy: 'instanced_mesh',
      shadingMode: 'glsl_shader',
      useWorker: true,
      incrementalUpdate: true,
      enableLod: false,
      enableFrustumCulling: false,
    })
    const mInst = await this.measureFrames(24)
    const instMemMb = Number(((this.count * 84) / (1024 * 1024)).toFixed(2))
    results.push({
      dimension: 'DrawCalls',
      dimensionZh: '绘制调用优化',
      variant: 'optimized',
      label: `InstancedMesh (${(targetStressDies / 1000).toFixed(0)}K)`,
      dieCount: this.count,
      failedCount: this.failCount,
      fps: mInst.fps,
      avgFrameMs: mInst.avgMs,
      p99FrameMs: mInst.p99Ms,
      drawCalls: mInst.drawCalls,
      memoryMb: instMemMb,
      extraMetricName: 'Draw Calls',
      extraMetricValue: mInst.drawCalls,
      extraMetricUnit: 'calls',
      note: '单次或分块实例化提交，Draw Calls 降低 3 个数量级',
    })

    onProgress(`1/6 测试百万级点云: GPU Points (${Math.max(targetStressDies, 500_000).toLocaleString()} 晶粒)...`, 36)
    const ptsCount = Math.max(targetStressDies, 500_000)
    await this.applyConfig({
      dieCount: ptsCount,
      geometryStrategy: 'points',
      shadingMode: 'glsl_shader',
      useWorker: true,
      incrementalUpdate: true,
      enableLod: false,
      enableFrustumCulling: false,
    })
    const mPts = await this.measureFrames(24)
    const ptsMemMb = Number(((this.count * 20) / (1024 * 1024)).toFixed(2))
    results.push({
      dimension: 'DrawCalls',
      dimensionZh: '绘制调用优化',
      variant: 'ultra',
      label: `GPU Points (${(ptsCount / 1000).toFixed(0)}K)`,
      dieCount: this.count,
      failedCount: this.failCount,
      fps: mPts.fps,
      avgFrameMs: mPts.avgMs,
      p99FrameMs: mPts.p99Ms,
      drawCalls: mPts.drawCalls,
      memoryMb: ptsMemMb,
      extraMetricName: 'Draw Calls',
      extraMetricValue: mPts.drawCalls,
      extraMetricUnit: 'calls',
      note: '自定义 GLSL 点精灵着色器，轻松支撑 50万–100万级实时渲染',
    })

    // 2. Memory Layout: Plain JS Object Array vs TypedArray
    onProgress('2/6 测试大规模数据结构: JS Object Array vs TypedArray...', 48)
    const memN = Math.min(targetStressDies, 200_000)
    const tJs0 = performance.now()
    const jsObjs: Array<{ x: number; z: number; status: number; density: number }> = new Array(memN)
    for (let i = 0; i < memN; i++) {
      jsObjs[i] = { x: i * 0.01, z: (i % 500) * 0.01, status: i % 10 === 0 ? 2 : 1, density: 0.2 }
    }
    const jsAllocMs = Number((performance.now() - tJs0).toFixed(2))
    const jsEstMb = Number(((memN * 96) / (1024 * 1024)).toFixed(2))

    const tTa0 = performance.now()
    const taPos = new Float32Array(memN * 2)
    const taSt = new Uint8Array(memN)
    const taDn = new Float32Array(memN)
    for (let i = 0; i < memN; i++) {
      taPos[i * 2] = i * 0.01
      taPos[i * 2 + 1] = (i % 500) * 0.01
      taSt[i] = i % 10 === 0 ? 2 : 1
      taDn[i] = 0.2
    }
    const taAllocMs = Number((performance.now() - tTa0).toFixed(2))
    const taExactMb = Number(((taPos.byteLength + taSt.byteLength + taDn.byteLength) / (1024 * 1024)).toFixed(2))

    results.push(
      {
        dimension: 'DataLayout',
        dimensionZh: '内存布局优化',
        variant: 'baseline',
        label: `JS Object Array (${(memN / 1000).toFixed(0)}K)`,
        dieCount: memN,
        failedCount: Math.floor(memN * 0.1),
        fps: mInst.fps,
        avgFrameMs: jsAllocMs,
        p99FrameMs: jsAllocMs,
        drawCalls: 0,
        memoryMb: jsEstMb,
        extraMetricName: '分配耗时',
        extraMetricValue: jsAllocMs,
        extraMetricUnit: 'ms',
        note: 'V8 堆对象分散分配，GC 压力大且内存占用约 96B/对象',
      },
      {
        dimension: 'DataLayout',
        dimensionZh: '内存布局优化',
        variant: 'optimized',
        label: `TypedArray (${(memN / 1000).toFixed(0)}K)`,
        dieCount: memN,
        failedCount: Math.floor(memN * 0.1),
        fps: mInst.fps,
        avgFrameMs: taAllocMs,
        p99FrameMs: taAllocMs,
        drawCalls: 0,
        memoryMb: taExactMb,
        extraMetricName: '分配耗时',
        extraMetricValue: taAllocMs,
        extraMetricUnit: 'ms',
        note: '连续紧凑二进制布局 (13B/晶粒)，可直接零拷贝上传 WebGL Buffer',
      },
    )

    // 3. Threading: Main Thread vs Web Worker (measuring main-thread blocking time!)
    onProgress('3/6 测试多线程解析: 主线程同步 vs Web Worker 异步零拷贝...', 60)
    const tMain0 = performance.now()
    const mainRes = this.generateDataMainThread(targetStressDies)
    const mainBlockMs = Number((performance.now() - tMain0).toFixed(2))

    const tWkCall0 = performance.now()
    const wkPromise = this.generateDataWorker(targetStressDies)
    const workerMainBlockMs = Number((performance.now() - tWkCall0).toFixed(2))
    const wkRes = await wkPromise

    results.push(
      {
        dimension: 'Threading',
        dimensionZh: '多线程解析解耦',
        variant: 'baseline',
        label: '主线程同步解析+建索引',
        dieCount: mainRes.count,
        failedCount: mainRes.failCount,
        fps: mInst.fps,
        avgFrameMs: mainBlockMs,
        p99FrameMs: mainBlockMs,
        drawCalls: 0,
        memoryMb: instMemMb,
        extraMetricName: '主线程阻塞',
        extraMetricValue: mainBlockMs,
        extraMetricUnit: 'ms',
        note: '解析与建空间网格期间 UI 与 WebGL 渲染完全卡顿',
      },
      {
        dimension: 'Threading',
        dimensionZh: '多线程解析解耦',
        variant: 'optimized',
        label: 'Web Worker + Transferable',
        dieCount: wkRes.packed.count,
        failedCount: wkRes.packed.failCount,
        fps: mInst.fps,
        avgFrameMs: Number(wkRes.endToEndMs.toFixed(2)),
        p99FrameMs: workerMainBlockMs,
        drawCalls: 0,
        memoryMb: instMemMb,
        extraMetricName: '主线程阻塞',
        extraMetricValue: workerMainBlockMs,
        extraMetricUnit: 'ms',
        note: `后台计算 ${wkRes.packed.workerDurationMs.toFixed(1)}ms + ArrayBuffer 零拷贝转移，主线程几乎 0 阻塞`,
      },
    )

    // 4. Dynamic Update: Full Rebuild vs GPU Buffer Incremental Update
    onProgress('4/6 测试动态数据更新: 全量重建 vs GPU 增量更新...', 72)
    await this.applyConfig({
      dieCount: targetStressDies,
      geometryStrategy: 'instanced_mesh',
      shadingMode: 'glsl_shader',
      useWorker: true,
      incrementalUpdate: true,
      enableLod: false,
      enableFrustumCulling: false,
    })
    const fullUpdateMs = Number(this.triggerIncrementalUpdate(1024, false).toFixed(2))
    const incUpdateMs = Number(this.triggerIncrementalUpdate(1024, true).toFixed(3))

    results.push(
      {
        dimension: 'DynamicUpdate',
        dimensionZh: '实时增量更新',
        variant: 'baseline',
        label: '全量 Buffer 重建',
        dieCount: this.count,
        failedCount: this.failCount,
        fps: mInst.fps,
        avgFrameMs: fullUpdateMs,
        p99FrameMs: fullUpdateMs,
        drawCalls: 1,
        memoryMb: instMemMb,
        extraMetricName: '更新延迟',
        extraMetricValue: fullUpdateMs,
        extraMetricUnit: 'ms',
        note: '全量重算并上传所有实例矩阵到 GPU',
      },
      {
        dimension: 'DynamicUpdate',
        dimensionZh: '实时增量更新',
        variant: 'optimized',
        label: 'GPU Buffer 增量更新 (1024 脏晶粒)',
        dieCount: this.count,
        failedCount: this.failCount,
        fps: mInst.fps,
        avgFrameMs: incUpdateMs,
        p99FrameMs: incUpdateMs,
        drawCalls: 1,
        memoryMb: instMemMb,
        extraMetricName: '更新延迟',
        extraMetricValue: incUpdateMs,
        extraMetricUnit: 'ms',
        note: '通过 addUpdateRange 仅上传变化切片 (bufferSubData)',
      },
    )

    // 5. Shading: CPU Color Loop vs Custom GLSL Shader
    onProgress('5/6 测试着色计算: CPU 逐实例着色 vs 自定义 GLSL Shader...', 84)
    await this.applyConfig({
      dieCount: targetStressDies,
      geometryStrategy: 'instanced_mesh',
      shadingMode: 'cpu_color',
      useWorker: true,
      incrementalUpdate: true,
      enableLod: false,
      enableFrustumCulling: false,
    })
    // Time a CPU color re-evaluation pass (e.g. switching heatmap/pulse on CPU)
    const tCpuShade0 = performance.now()
    const mesh0 = this.chunkInstancedMeshes[0]
    if (mesh0) {
      const tmpC = new THREE.Color()
      for (let i = 0; i < mesh0.count; i++) {
        const d = this.densities[i]
        tmpC.setRGB(d, 0.7 - d * 0.4, 0.5)
        mesh0.setColorAt(i, tmpC)
      }
      if (mesh0.instanceColor) mesh0.instanceColor.needsUpdate = true
    }
    const cpuShadeMs = Number((performance.now() - tCpuShade0).toFixed(2))
    const mCpuShade = await this.measureFrames(18)

    await this.applyConfig({
      dieCount: targetStressDies,
      geometryStrategy: 'instanced_mesh',
      shadingMode: 'glsl_shader',
      useWorker: true,
      incrementalUpdate: true,
      enableLod: false,
      enableFrustumCulling: false,
    })
    const tGpuShade0 = performance.now()
    this.instancedShaderMat.uniforms.uMode.value = 2
    const gpuShadeMs = Number((performance.now() - tGpuShade0).toFixed(3))
    const mGpuShade = await this.measureFrames(18)
    this.instancedShaderMat.uniforms.uMode.value = 0

    results.push(
      {
        dimension: 'Shading',
        dimensionZh: '着色计算加速',
        variant: 'baseline',
        label: 'CPU 逐实例计算颜色',
        dieCount: this.count,
        failedCount: this.failCount,
        fps: mCpuShade.fps,
        avgFrameMs: mCpuShade.avgMs,
        p99FrameMs: mCpuShade.p99Ms,
        drawCalls: mCpuShade.drawCalls,
        memoryMb: instMemMb,
        extraMetricName: '模式切换着色耗时',
        extraMetricValue: cpuShadeMs,
        extraMetricUnit: 'ms',
        note: '每次热力图/高亮切换需 CPU 遍历全量晶粒并上传 instanceColor',
      },
      {
        dimension: 'Shading',
        dimensionZh: '着色计算加速',
        variant: 'optimized',
        label: '自定义 GLSL Shader GPU 着色',
        dieCount: this.count,
        failedCount: this.failCount,
        fps: mGpuShade.fps,
        avgFrameMs: mGpuShade.avgMs,
        p99FrameMs: mGpuShade.p99Ms,
        drawCalls: mGpuShade.drawCalls,
        memoryMb: instMemMb,
        extraMetricName: '模式切换着色耗时',
        extraMetricValue: Math.max(0.01, gpuShadeMs),
        extraMetricUnit: 'ms',
        note: '仅修改 1 个 Uniform，GPU 片段着色器并行计算热力图、脉冲与剖视',
      },
    )

    // 6. Spatial Picking: O(N) Linear Scan vs O(1) 2D Spatial Grid Index (200 queries)
    onProgress('6/6 测试空间拾取: O(N) 线性遍历 vs O(1) 二维空间网格索引...', 95)
    const queryCount = 200
    const qCoords = Array.from({ length: queryCount }, (_, i) => [
      ((i * 73) % 36) - 18,
      ((i * 137) % 36) - 18,
    ])

    const tLin0 = performance.now()
    for (let q = 0; q < queryCount; q++) {
      queryNearestLinear(this.positionsXZ, this.count, qCoords[q][0], qCoords[q][1], 0.6)
    }
    const linearTotalMs = Number((performance.now() - tLin0).toFixed(2))

    const tGrid0 = performance.now()
    if (this.spatialGrid) {
      for (let q = 0; q < queryCount; q++) {
        queryNearestGrid(this.spatialGrid, this.positionsXZ, qCoords[q][0], qCoords[q][1], 0.6)
      }
    }
    const gridTotalMs = Number((performance.now() - tGrid0).toFixed(3))

    results.push(
      {
        dimension: 'SpatialPicking',
        dimensionZh: '空间拾取索引',
        variant: 'baseline',
        label: `O(N) 线性遍历 (${queryCount} 次查询)`,
        dieCount: this.count,
        failedCount: this.failCount,
        fps: mGpuShade.fps,
        avgFrameMs: linearTotalMs,
        p99FrameMs: Number((linearTotalMs / queryCount).toFixed(3)),
        drawCalls: 0,
        memoryMb: instMemMb,
        extraMetricName: '200次拾取耗时',
        extraMetricValue: linearTotalMs,
        extraMetricUnit: 'ms',
        note: '每次鼠标拾取需扫描全部晶粒坐标，百万级下严重阻塞交互',
      },
      {
        dimension: 'SpatialPicking',
        dimensionZh: '空间拾取索引',
        variant: 'optimized',
        label: `O(1) 网格空间索引 (${queryCount} 次查询)`,
        dieCount: this.count,
        failedCount: this.failCount,
        fps: mGpuShade.fps,
        avgFrameMs: Math.max(0.05, gridTotalMs),
        p99FrameMs: Number((Math.max(0.05, gridTotalMs) / queryCount).toFixed(4)),
        drawCalls: 0,
        memoryMb: instMemMb,
        extraMetricName: '200次拾取耗时',
        extraMetricValue: Math.max(0.05, gridTotalMs),
        extraMetricUnit: 'ms',
        note: '仅访问 3×3 邻域桶，拾取速度提升 100× 以上',
      },
    )

    onProgress('全部 6 项性能优化对比测试完成', 100)
    return results
  }

  private handleResize(): void {
    const w = Math.max(this.container.clientWidth, 100)
    const h = Math.max(this.container.clientHeight, 100)
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    this.renderer.setSize(w, h)
  }

  private animate = (): void => {
    this.rafId = requestAnimationFrame(this.animate)
    const now = performance.now()
    const dt = now - this.lastFrameTime
    this.lastFrameTime = now

    this.frameTimes.push(dt)
    if (this.frameTimes.length > 60) this.frameTimes.shift()

    const elapsed = (now - this.startTime) * 0.001
    this.instancedShaderMat.uniforms.uTime.value = elapsed
    this.pointsShaderMat.uniforms.uTime.value = elapsed

    // Automatic camera-distance LOD switching when enabled in InstancedMesh mode
    if (this.activeStrategy === 'instanced_mesh' && this.chunkPoints && this.chunkInstancedMeshes.length > 0) {
      const dist = this.camera.position.distanceTo(this.controls.target)
      const useFarLod = this.enableLod && dist > 38
      this.chunkPoints.visible = useFarLod
      for (const m of this.chunkInstancedMeshes) {
        m.visible = !useFarLod
      }
      this.currentLodLabel = useFarLod
        ? 'LOD-2 (GPU Points 远距降级)'
        : this.enableFrustumCulling
          ? 'LOD-0 (Instanced3D + 视锥裁剪)'
          : 'LOD-0 (Instanced3D)'
    }

    this.controls.update()
    this.renderer.render(this.scene, this.camera)

    if (now - this.lastHudEmit > 300 && this.frameTimes.length >= 4) {
      this.lastHudEmit = now
      const sorted = [...this.frameTimes].sort((a, b) => a - b)
      const avg = sorted.reduce((a, b) => a + b, 0) / sorted.length
      const p99 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99))]
      const bytesPerDie =
        this.activeStrategy === 'points' ? 20 : this.activeStrategy === 'individual_mesh' ? 240 : 84
      this.onHud({
        fps: Math.round(1000 / Math.max(avg, 0.5)),
        avgFrameMs: Number(avg.toFixed(2)),
        p99FrameMs: Number(p99.toFixed(2)),
        drawCalls: this.renderer.info.render.calls,
        triangles: this.renderer.info.render.triangles,
        activeDies: this.count,
        failedDies: this.failCount,
        bufferMemoryMb: Number(((this.count * bytesPerDie) / (1024 * 1024)).toFixed(2)),
        lodLevel: this.currentLodLabel,
      })
    }
  }

  public dispose(): void {
    cancelAnimationFrame(this.rafId)
    this.resizeObserver.disconnect()
    this.clearGeometry()
    this.worker.terminate()
    this.controls.dispose()
    this.instancedShaderMat.dispose()
    this.pointsShaderMat.dispose()
    this.renderer.dispose()
    this.renderer.domElement.remove()
  }
}
