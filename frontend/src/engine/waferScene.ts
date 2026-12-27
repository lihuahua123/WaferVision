import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { createWaferInstancedShaderMaterial } from '@/engine/waferShaders'
import { queryBoxGrid, queryNearestGrid, type SpatialGridData } from '@/engine/spatialGrid'
import type { PackedWaferBuffers } from '@/workers/waferProcessor.worker'
import type { BoxSelectionStats, RenderHudMetrics, SelectedDieInfo } from '@/types'

export type WaferRenderMode = 'map' | 'scatter' | 'heatmap'
export type DieFilterMode = 'all' | 'pass' | 'fail'

interface WaferSceneCallbacks {
  onDiePicked: (die: SelectedDieInfo | null) => void
  onBoxSelected: (stats: BoxSelectionStats | null) => void
  onHudUpdate: (metrics: RenderHudMetrics) => void
}

export class WaferInspectionScene {
  private container: HTMLElement
  private renderer: THREE.WebGLRenderer
  private scene: THREE.Scene
  private camera: THREE.PerspectiveCamera
  private controls: OrbitControls
  private callbacks: WaferSceneCallbacks

  private waferGroup = new THREE.Group()
  private substrateMesh: THREE.Mesh | null = null
  private clipPlaneHelper: THREE.Mesh | null = null
  private dieMesh: THREE.InstancedMesh | null = null
  private dieMaterial: THREE.ShaderMaterial

  private worker: Worker
  private requestCounter = 0

  // TypedArray & Spatial Grid buffers (zero-copy from Web Worker)
  private positionsXZ = new Float32Array(0)
  private rowsCols = new Uint16Array(0)
  private statuses = new Uint8Array(0)
  private densities = new Float32Array(0)
  private highlights = new Float32Array(0)
  private highlightAttr: THREE.InstancedBufferAttribute | null = null
  private spatialGrid: SpatialGridData | null = null
  private dieCount = 0
  private failCount = 0
  private diePitch = 0.2
  private selectedIndex = -1

  // Raycast plane for O(1) spatial grid picking
  private raycaster = new THREE.Raycaster()
  private waferPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.14)
  private pointerDownPos = { x: 0, y: 0 }

  // Box selection state (Shift + Drag)
  private isBoxDragging = false
  private boxStartWorld: THREE.Vector3 | null = null
  private boxRectEl: HTMLDivElement | null = null
  private boxStartClient = { x: 0, y: 0 }

  // Frame timing
  private rafId = 0
  private lastFrameTime = performance.now()
  private frameTimes: number[] = []
  private lastHudEmit = 0
  private startTime = performance.now()
  private resizeObserver: ResizeObserver

  constructor(container: HTMLElement, callbacks: WaferSceneCallbacks) {
    this.container = container
    this.callbacks = callbacks

    this.scene = new THREE.Scene()
    this.scene.background = new THREE.Color('#060a11')
    this.scene.fog = new THREE.FogExp2('#060a11', 0.022)

    const w = Math.max(container.clientWidth, 300)
    const h = Math.max(container.clientHeight, 300)
    this.camera = new THREE.PerspectiveCamera(42, w / h, 0.1, 200)
    this.camera.position.set(0, 10.2, 9.8)

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' })
    this.renderer.setSize(w, h)
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.renderer.localClippingEnabled = true
    container.appendChild(this.renderer.domElement)

    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.07
    this.controls.maxPolarAngle = Math.PI * 0.48
    this.controls.minDistance = 3.5
    this.controls.maxDistance = 26

    this.dieMaterial = createWaferInstancedShaderMaterial()
    this.buildStageAndSubstrate()
    this.setupLighting()
    this.setupPointerEvents()

    this.worker = new Worker(new URL('@/workers/waferProcessor.worker.ts', import.meta.url), {
      type: 'module',
    })
    this.worker.onmessage = (ev: MessageEvent<PackedWaferBuffers>) => {
      if (ev.data.requestId !== this.requestCounter) return
      this.applyPackedWafer(ev.data)
    }

    this.resizeObserver = new ResizeObserver(() => this.handleResize())
    this.resizeObserver.observe(container)

    this.animate()
  }

  private setupLighting(): void {
    const ambient = new THREE.AmbientLight('#8fb3d9', 0.65)
    this.scene.add(ambient)

    const key = new THREE.DirectionalLight('#e2f1ff', 1.3)
    key.position.set(8, 16, 10)
    this.scene.add(key)

    const rim = new THREE.DirectionalLight('#22d3ee', 0.55)
    rim.position.set(-10, 6, -8)
    this.scene.add(rim)

    // Subtle precision reference grid beneath the chuck
    const grid = new THREE.GridHelper(28, 28, '#1e3a5f', '#101d2e')
    grid.position.y = -0.95
    this.scene.add(grid)
  }

  private buildStageAndSubstrate(): void {
    // Precision Vacuum Electrostatic Chuck (承载台)
    const chuckGeo = new THREE.CylinderGeometry(6.15, 6.45, 0.72, 64)
    const chuckMat = new THREE.MeshStandardMaterial({
      color: '#162235',
      metalness: 0.78,
      roughness: 0.32,
    })
    const chuck = new THREE.Mesh(chuckGeo, chuckMat)
    chuck.position.y = -0.52
    this.waferGroup.add(chuck)

    // Precision outer bezel ring with cyan accent
    const ringGeo = new THREE.TorusGeometry(6.18, 0.06, 16, 96)
    const ringMat = new THREE.MeshStandardMaterial({
      color: '#22d3ee',
      emissive: '#0e7490',
      emissiveIntensity: 0.55,
      metalness: 0.5,
      roughness: 0.25,
    })
    const ring = new THREE.Mesh(ringGeo, ringMat)
    ring.rotation.x = Math.PI / 2
    ring.position.y = -0.15
    this.waferGroup.add(ring)

    // 300mm Silicon Wafer Substrate
    const substrateGeo = new THREE.CylinderGeometry(5.55, 5.55, 0.16, 72)
    const substrateMat = new THREE.MeshStandardMaterial({
      color: '#1e2c42',
      metalness: 0.85,
      roughness: 0.22,
    })
    this.substrateMesh = new THREE.Mesh(substrateGeo, substrateMat)
    this.substrateMesh.position.y = -0.06
    this.waferGroup.add(this.substrateMesh)

    // Wafer orientation notch indicator at front (+Z)
    const notchGeo = new THREE.BoxGeometry(0.32, 0.18, 0.18)
    const notchMat = new THREE.MeshStandardMaterial({ color: '#060a11' })
    const notch = new THREE.Mesh(notchGeo, notchMat)
    notch.position.set(0, -0.05, 5.52)
    this.waferGroup.add(notch)

    // Cross-section translucent laser plane indicator
    const clipGeo = new THREE.PlaneGeometry(11.6, 1.6)
    const clipMat = new THREE.MeshBasicMaterial({
      color: '#22d3ee',
      transparent: true,
      opacity: 0.14,
      side: THREE.DoubleSide,
      depthWrite: false,
    })
    this.clipPlaneHelper = new THREE.Mesh(clipGeo, clipMat)
    this.clipPlaneHelper.rotation.y = Math.PI / 2
    this.clipPlaneHelper.position.set(6.5, 0.4, 0)
    this.clipPlaneHelper.visible = false
    this.waferGroup.add(this.clipPlaneHelper)

    this.scene.add(this.waferGroup)
  }

  public loadWaferMatrix(matrix: number[][]): void {
    this.requestCounter++
    // Deep-unwrap Vue reactive Proxy into plain 2D array before structured clone to Web Worker
    const plainMatrix = matrix.map((row) => Array.from(row))
    this.worker.postMessage({
      type: 'parseSingleWafer',
      requestId: this.requestCounter,
      matrix: plainMatrix,
      waferRadius: 5.25,
    })
  }

  private applyPackedWafer(data: PackedWaferBuffers): void {
    if (this.dieMesh) {
      this.waferGroup.remove(this.dieMesh)
      this.dieMesh.geometry.dispose()
      this.dieMesh = null
    }

    this.dieCount = data.count
    this.failCount = data.failCount
    this.positionsXZ = data.positionsXZ
    this.rowsCols = data.rowsCols
    this.statuses = data.statuses
    this.densities = data.densities
    this.highlights = new Float32Array(data.count)
    this.diePitch = Math.max(data.dieWidth, 0.08)
    this.selectedIndex = -1

    this.spatialGrid = {
      gridSize: data.gridSize,
      minX: data.minX,
      minZ: data.minZ,
      cellSize: data.cellSize,
      cellStarts: data.cellStarts,
      cellCounts: data.cellCounts,
      sortedIndices: data.sortedIndices,
    }

    const boxGeo = new THREE.BoxGeometry(data.dieWidth, 0.12, data.dieDepth)
    const statusFloat = new Float32Array(data.count)
    for (let i = 0; i < data.count; i++) {
      statusFloat[i] = data.statuses[i]
    }
    boxGeo.setAttribute('aStatus', new THREE.InstancedBufferAttribute(statusFloat, 1))
    boxGeo.setAttribute('aDensity', new THREE.InstancedBufferAttribute(data.densities, 1))
    this.highlightAttr = new THREE.InstancedBufferAttribute(this.highlights, 1)
    this.highlightAttr.setUsage(THREE.DynamicDrawUsage)
    boxGeo.setAttribute('aHighlight', this.highlightAttr)

    const mesh = new THREE.InstancedMesh(boxGeo, this.dieMaterial, data.count)
    const dummy = new THREE.Object3D()
    for (let i = 0; i < data.count; i++) {
      dummy.position.set(data.positionsXZ[i * 2], 0.08, data.positionsXZ[i * 2 + 1])
      dummy.updateMatrix()
      mesh.setMatrixAt(i, dummy.matrix)
    }
    mesh.instanceMatrix.needsUpdate = true
    mesh.frustumCulled = false
    this.dieMesh = mesh
    this.waferGroup.add(mesh)

    this.callbacks.onDiePicked(null)
    this.callbacks.onBoxSelected(null)
  }

  public setRenderMode(mode: WaferRenderMode): void {
    this.dieMaterial.uniforms.uMode.value = mode === 'map' ? 0 : mode === 'scatter' ? 1 : 2
  }

  public setDieFilter(filter: DieFilterMode): void {
    this.dieMaterial.uniforms.uFilter.value = filter === 'all' ? 0 : filter === 'pass' ? 1 : 2
  }

  public setCrossSection(normalized: number): void {
    // normalized in [0, 1]: 1.0 = no clipping, 0.0 = clipped to -5.8
    const clipX = -5.8 + normalized * 12.2
    this.dieMaterial.uniforms.uClipX.value = clipX
    if (this.clipPlaneHelper) {
      this.clipPlaneHelper.visible = normalized < 0.99
      this.clipPlaneHelper.position.x = clipX
    }
  }

  public resetCamera(): void {
    this.camera.position.set(0, 10.2, 9.8)
    this.controls.target.set(0, 0, 0)
    this.controls.update()
  }

  public setTopView(): void {
    this.camera.position.set(0, 14.5, 0.01)
    this.controls.target.set(0, 0, 0)
    this.controls.update()
  }

  private screenToWaferWorld(clientX: number, clientY: number): THREE.Vector3 | null {
    const rect = this.renderer.domElement.getBoundingClientRect()
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1
    const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1
    this.raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.camera)
    const pt = new THREE.Vector3()
    return this.raycaster.ray.intersectPlane(this.waferPlane, pt)
  }

  private setupPointerEvents(): void {
    const dom = this.renderer.domElement

    const onPointerDown = (e: PointerEvent) => {
      this.pointerDownPos = { x: e.clientX, y: e.clientY }
      if (e.shiftKey && e.button === 0) {
        const hit = this.screenToWaferWorld(e.clientX, e.clientY)
        if (!hit) return
        this.isBoxDragging = true
        this.controls.enabled = false
        this.boxStartWorld = hit
        this.boxStartClient = { x: e.clientX, y: e.clientY }
        this.ensureBoxOverlay()
        this.updateBoxOverlay(e.clientX, e.clientY)
      }
    }

    const onPointerMove = (e: PointerEvent) => {
      if (this.isBoxDragging) {
        this.updateBoxOverlay(e.clientX, e.clientY)
      }
    }

    const onPointerUp = (e: PointerEvent) => {
      if (this.isBoxDragging) {
        this.isBoxDragging = false
        this.controls.enabled = true
        if (this.boxRectEl) this.boxRectEl.style.display = 'none'
        const endWorld = this.screenToWaferWorld(e.clientX, e.clientY)
        if (this.boxStartWorld && endWorld && this.spatialGrid) {
          this.applyBoxSelection(this.boxStartWorld, endWorld)
        }
        return
      }

      // Click picking via O(1) Spatial Grid Index
      const moveDist = Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y)
      if (moveDist < 5 && e.button === 0 && this.spatialGrid) {
        const hit = this.screenToWaferWorld(e.clientX, e.clientY)
        if (hit) {
          const idx = queryNearestGrid(this.spatialGrid, this.positionsXZ, hit.x, hit.z, this.diePitch * 1.15)
          this.selectSingleDie(idx)
        }
      }
    }

    dom.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
  }

  private ensureBoxOverlay(): void {
    if (!this.boxRectEl) {
      const el = document.createElement('div')
      el.style.position = 'fixed'
      el.style.border = '1px solid #22d3ee'
      el.style.background = 'rgba(34, 211, 238, 0.14)'
      el.style.pointerEvents = 'none'
      el.style.zIndex = '50'
      document.body.appendChild(el)
      this.boxRectEl = el
    }
    this.boxRectEl.style.display = 'block'
  }

  private updateBoxOverlay(cx: number, cy: number): void {
    if (!this.boxRectEl) return
    const left = Math.min(this.boxStartClient.x, cx)
    const top = Math.min(this.boxStartClient.y, cy)
    const width = Math.abs(cx - this.boxStartClient.x)
    const height = Math.abs(cy - this.boxStartClient.y)
    this.boxRectEl.style.left = `${left}px`
    this.boxRectEl.style.top = `${top}px`
    this.boxRectEl.style.width = `${width}px`
    this.boxRectEl.style.height = `${height}px`
  }

  private selectSingleDie(idx: number): void {
    if (!this.highlightAttr) return
    // GPU buffer incremental update: only reset previous and update new index
    if (this.selectedIndex >= 0 && this.selectedIndex < this.highlights.length) {
      this.highlights[this.selectedIndex] = 0
      this.highlightAttr.clearUpdateRanges()
      this.highlightAttr.addUpdateRange(this.selectedIndex, 1)
    }

    this.selectedIndex = idx
    if (idx >= 0) {
      this.highlights[idx] = 2.0
      this.highlightAttr.addUpdateRange(idx, 1)
      this.highlightAttr.needsUpdate = true
      this.callbacks.onDiePicked({
        index: idx,
        row: this.rowsCols[idx * 2],
        col: this.rowsCols[idx * 2 + 1],
        status: this.statuses[idx],
        worldX: Number(this.positionsXZ[idx * 2].toFixed(2)),
        worldZ: Number(this.positionsXZ[idx * 2 + 1].toFixed(2)),
        density: Number((this.densities[idx] * 100).toFixed(1)),
      })
    } else {
      this.highlightAttr.needsUpdate = true
      this.callbacks.onDiePicked(null)
    }
  }

  private applyBoxSelection(start: THREE.Vector3, end: THREE.Vector3): void {
    if (!this.spatialGrid || !this.highlightAttr) return
    this.highlights.fill(0)
    const hits = queryBoxGrid(this.spatialGrid, this.positionsXZ, start.x, start.z, end.x, end.z)
    let passDies = 0
    let failDies = 0
    for (let i = 0; i < hits.length; i++) {
      const idx = hits[i]
      this.highlights[idx] = 1.0
      if (this.statuses[idx] === 2) failDies++
      else passDies++
    }
    this.highlightAttr.clearUpdateRanges()
    this.highlightAttr.needsUpdate = true

    if (hits.length > 0) {
      this.callbacks.onBoxSelected({
        totalDies: hits.length,
        passDies,
        failDies,
        yieldRate: Number(((passDies / hits.length) * 100).toFixed(2)),
      })
    } else {
      this.callbacks.onBoxSelected(null)
    }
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

    this.dieMaterial.uniforms.uTime.value = (now - this.startTime) * 0.001
    this.controls.update()
    this.renderer.render(this.scene, this.camera)

    if (now - this.lastHudEmit > 350 && this.frameTimes.length >= 5) {
      this.lastHudEmit = now
      const sorted = [...this.frameTimes].sort((a, b) => a - b)
      const avg = sorted.reduce((a, b) => a + b, 0) / sorted.length
      const p99 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99))]
      const memBytes =
        this.positionsXZ.byteLength +
        this.rowsCols.byteLength +
        this.statuses.byteLength +
        this.densities.byteLength +
        this.highlights.byteLength +
        this.dieCount * 64 // instanceMatrix Float32(16)

      this.callbacks.onHudUpdate({
        fps: Math.round(1000 / Math.max(avg, 1)),
        avgFrameMs: Number(avg.toFixed(2)),
        p99FrameMs: Number(p99.toFixed(2)),
        drawCalls: this.renderer.info.render.calls,
        triangles: this.renderer.info.render.triangles,
        activeDies: this.dieCount,
        failedDies: this.failCount,
        bufferMemoryMb: Number((memBytes / (1024 * 1024)).toFixed(3)),
        lodLevel: 'LOD-0 (Instanced3D)',
      })
    }
  }

  public dispose(): void {
    cancelAnimationFrame(this.rafId)
    this.resizeObserver.disconnect()
    this.worker.terminate()
    this.controls.dispose()
    this.dieMaterial.dispose()
    if (this.boxRectEl) {
      this.boxRectEl.remove()
      this.boxRectEl = null
    }
    this.renderer.dispose()
    this.renderer.domElement.remove()
  }
}
