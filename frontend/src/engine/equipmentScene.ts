import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import type { EquipmentFrame } from '@/types'

/**
 * 3D Semiconductor E-Beam / Optical Wafer Inspection Equipment Digital Twin.
 * Simulates:
 * - FOUP loadport with stacked wafer cassette
 * - Articulated dual-link wafer handling robot arm (rotating base, telescoping arm, end effector)
 * - Precision XY-Theta granite inspection stage with linear guide rails
 * - Coaxial E-Beam / Optical inspection column with active scanning laser cone & live defect trail
 * Synchronized smoothly to WebSocket simulated equipment telemetry ([SIM]).
 */
export class EquipmentTwinScene {
  private container: HTMLElement
  private renderer: THREE.WebGLRenderer
  private scene: THREE.Scene
  private camera: THREE.PerspectiveCamera
  private controls: OrbitControls
  private resizeObserver: ResizeObserver
  private rafId = 0

  // Articulated assemblies
  private robotTurret = new THREE.Group()
  private robotArmUpper = new THREE.Group()
  private robotEndEffector = new THREE.Group()
  private robotWafer!: THREE.Mesh

  private stageXCarriage = new THREE.Group()
  private stageYCarriage = new THREE.Group()
  private chuckThetaGroup = new THREE.Group()
  private chuckWafer!: THREE.Mesh
  private foupActiveWafer!: THREE.Mesh

  private scanBeamCone!: THREE.Mesh
  private scanSpot!: THREE.Mesh
  private trailGeometry!: THREE.BufferGeometry
  private trailPositions = new Float32Array(120 * 3)
  private trailCount = 0

  // Smooth interpolation targets
  private target = {
    robotAngle: 0,
    robotExtend: 0.25,
    robotZ: 0,
    waferLocation: 'chuck' as 'foup' | 'robot' | 'chuck',
    stageX: 0,
    stageY: 0,
    stageTheta: 0,
    beamActive: true,
  }
  private current = {
    robotAngle: 0,
    robotExtend: 0.25,
    robotZ: 0,
    stageX: 0,
    stageY: 0,
    stageTheta: 0,
  }

  constructor(container: HTMLElement) {
    this.container = container

    this.scene = new THREE.Scene()
    this.scene.background = new THREE.Color('#070c14')
    this.scene.fog = new THREE.FogExp2('#070c14', 0.018)

    const w = Math.max(container.clientWidth, 300)
    const h = Math.max(container.clientHeight, 300)
    this.camera = new THREE.PerspectiveCamera(42, w / h, 0.1, 200)
    this.camera.position.set(9.8, 7.6, 11.2)

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' })
    this.renderer.setSize(w, h)
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    container.appendChild(this.renderer.domElement)

    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.enableDamping = true
    this.controls.target.set(0.4, 1.4, 0)
    this.controls.maxPolarAngle = Math.PI * 0.49
    this.controls.minDistance = 5
    this.controls.maxDistance = 28

    this.setupLighting()
    this.buildEquipmentGeometry()

    this.resizeObserver = new ResizeObserver(() => this.handleResize())
    this.resizeObserver.observe(container)

    this.animate()
  }

  private setupLighting(): void {
    this.scene.add(new THREE.AmbientLight('#8fb3d9', 0.72))

    const mainLight = new THREE.DirectionalLight('#f0f8ff', 1.35)
    mainLight.position.set(10, 16, 12)
    this.scene.add(mainLight)

    const cyanFill = new THREE.DirectionalLight('#22d3ee', 0.65)
    cyanFill.position.set(-10, 8, -8)
    this.scene.add(cyanFill)

    const floorGrid = new THREE.GridHelper(30, 30, '#1e3a5f', '#0f1c2e')
    floorGrid.position.y = -0.01
    this.scene.add(floorGrid)
  }

  private makeWaferMesh(): THREE.Mesh {
    const geo = new THREE.CylinderGeometry(1.45, 1.45, 0.06, 48)
    const mat = new THREE.MeshStandardMaterial({
      color: '#1b6b7a',
      emissive: '#083344',
      emissiveIntensity: 0.4,
      metalness: 0.85,
      roughness: 0.18,
    })
    return new THREE.Mesh(geo, mat)
  }

  private buildEquipmentGeometry(): void {
    const darkMetal = new THREE.MeshStandardMaterial({ color: '#172233', metalness: 0.75, roughness: 0.35 })
    const steel = new THREE.MeshStandardMaterial({ color: '#475569', metalness: 0.85, roughness: 0.25 })
    const granite = new THREE.MeshStandardMaterial({ color: '#0f172a', metalness: 0.25, roughness: 0.65 })
    const accentCyan = new THREE.MeshStandardMaterial({
      color: '#22d3ee',
      emissive: '#0891b2',
      emissiveIntensity: 0.6,
    })

    // 1. Main Cleanroom Equipment Base Chassis
    const chassis = new THREE.Mesh(new THREE.BoxGeometry(11.6, 0.6, 7.2), darkMetal)
    chassis.position.set(0.3, 0.3, 0)
    this.scene.add(chassis)

    // 2. FOUP Loadport (Left side: x = -4.2)
    const foupBase = new THREE.Mesh(new THREE.BoxGeometry(2.6, 1.3, 2.8), darkMetal)
    foupBase.position.set(-4.2, 1.25, 0)
    this.scene.add(foupBase)

    const foupPod = new THREE.Mesh(
      new THREE.BoxGeometry(2.2, 2.2, 2.4),
      new THREE.MeshPhysicalMaterial({
        color: '#1e293b',
        transparent: true,
        opacity: 0.35,
        roughness: 0.1,
        metalness: 0.2,
      }),
    )
    foupPod.position.set(-4.2, 3.0, 0)
    this.scene.add(foupPod)

    // Stacked wafers in FOUP cassette
    for (let s = 0; s < 5; s++) {
      const slotWafer = this.makeWaferMesh()
      slotWafer.scale.set(0.68, 1, 0.68)
      slotWafer.position.set(-4.2, 2.2 + s * 0.32, 0)
      this.scene.add(slotWafer)
      if (s === 4) {
        this.foupActiveWafer = slotWafer
      }
    }

    // 3. Articulated Wafer Transfer Robot (Center-Left: x = -1.2)
    const robotPedestal = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.78, 1.15, 32), steel)
    robotPedestal.position.set(-1.1, 1.15, 0)
    this.scene.add(robotPedestal)

    this.robotTurret.position.set(-1.1, 1.85, 0)
    this.scene.add(this.robotTurret)

    const turretHub = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.48, 0.45, 24), darkMetal)
    this.robotTurret.add(turretHub)

    const turretRing = new THREE.Mesh(new THREE.TorusGeometry(0.44, 0.04, 12, 32), accentCyan)
    turretRing.rotation.x = Math.PI / 2
    turretRing.position.y = 0.2
    this.robotTurret.add(turretRing)

    // Upper arm + telescoping forearm + blade end-effector
    const armLink = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.16, 1.8), steel)
    armLink.position.set(0, 0.22, 0.85)
    this.robotArmUpper.add(armLink)
    this.robotTurret.add(this.robotArmUpper)

    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.05, 1.25), steel)
    blade.position.set(0, 0.31, 0.55)
    this.robotEndEffector.add(blade)

    this.robotWafer = this.makeWaferMesh()
    this.robotWafer.scale.set(0.75, 1, 0.75)
    this.robotWafer.position.set(0, 0.37, 0.85)
    this.robotWafer.visible = false
    this.robotEndEffector.add(this.robotWafer)
    this.robotArmUpper.add(this.robotEndEffector)

    // 4. Vacuum Inspection Chamber & Granite XY-Theta Stage (Right side: x = +2.8)
    const graniteBed = new THREE.Mesh(new THREE.BoxGeometry(5.2, 0.7, 5.2), granite)
    graniteBed.position.set(2.8, 0.95, 0)
    this.scene.add(graniteBed)

    // Linear X guide rails
    for (const zOff of [-2.1, 2.1]) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(4.6, 0.12, 0.16), steel)
      rail.position.set(2.8, 1.36, zOff)
      this.scene.add(rail)
    }

    // Moving XY-Theta Stage hierarchy
    this.stageXCarriage.position.set(2.8, 1.48, 0)
    this.scene.add(this.stageXCarriage)

    const xBridge = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.16, 4.4), darkMetal)
    this.stageXCarriage.add(xBridge)

    this.stageYCarriage.position.set(0, 0.18, 0)
    this.stageXCarriage.add(this.stageYCarriage)

    const yPlate = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.16, 2.6), steel)
    this.stageYCarriage.add(yPlate)

    this.chuckThetaGroup.position.set(0, 0.16, 0)
    this.stageYCarriage.add(this.chuckThetaGroup)

    const chuckDisk = new THREE.Mesh(new THREE.CylinderGeometry(1.62, 1.72, 0.2, 48), darkMetal)
    this.chuckThetaGroup.add(chuckDisk)

    const chuckAccent = new THREE.Mesh(new THREE.TorusGeometry(1.63, 0.035, 12, 64), accentCyan)
    chuckAccent.rotation.x = Math.PI / 2
    chuckAccent.position.y = 0.09
    this.chuckThetaGroup.add(chuckAccent)

    this.chuckWafer = this.makeWaferMesh()
    this.chuckWafer.position.y = 0.14
    this.chuckThetaGroup.add(this.chuckWafer)

    // Live defect discovery markers trail on the chuck wafer
    this.trailGeometry = new THREE.BufferGeometry()
    this.trailGeometry.setAttribute('position', new THREE.BufferAttribute(this.trailPositions, 3))
    this.trailGeometry.setDrawRange(0, 0)
    const trailMat = new THREE.PointsMaterial({ color: '#f43f5e', size: 0.16 })
    const trailPoints = new THREE.Points(this.trailGeometry, trailMat)
    this.chuckThetaGroup.add(trailPoints)

    // 5. Overhead E-Beam / Optical Metrology Bridge & Column
    for (const zPillar of [-2.45, 2.45]) {
      const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.45, 4.3, 0.45), darkMetal)
      pillar.position.set(2.8, 3.1, zPillar)
      this.scene.add(pillar)
    }
    const gantry = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.55, 5.4), darkMetal)
    gantry.position.set(2.8, 5.15, 0)
    this.scene.add(gantry)

    const ebeamColumn = new THREE.Mesh(new THREE.CylinderGeometry(0.48, 0.34, 1.85, 32), steel)
    ebeamColumn.position.set(2.8, 4.15, 0)
    this.scene.add(ebeamColumn)

    const lensNozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.14, 0.45, 24), accentCyan)
    lensNozzle.position.set(2.8, 3.05, 0)
    this.scene.add(lensNozzle)

    // Active coaxial scanning beam cone
    const beamGeo = new THREE.ConeGeometry(0.22, 1.05, 24, 1, true)
    const beamMat = new THREE.MeshBasicMaterial({
      color: '#22d3ee',
      transparent: true,
      opacity: 0.32,
      side: THREE.DoubleSide,
      depthWrite: false,
    })
    this.scanBeamCone = new THREE.Mesh(beamGeo, beamMat)
    this.scanBeamCone.position.set(2.8, 2.38, 0)
    this.scene.add(this.scanBeamCone)

    const spotGeo = new THREE.RingGeometry(0.05, 0.16, 24)
    const spotMat = new THREE.MeshBasicMaterial({ color: '#67e8f9', side: THREE.DoubleSide })
    this.scanSpot = new THREE.Mesh(spotGeo, spotMat)
    this.scanSpot.rotation.x = -Math.PI / 2
    this.scanSpot.position.set(2.8, 2.02, 0)
    this.scene.add(this.scanSpot)

    // Subtle glass chamber frame around inspection zone
    const chamberWire = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(5.5, 4.6, 5.5)),
      new THREE.LineBasicMaterial({ color: '#1e4060', transparent: true, opacity: 0.45 }),
    )
    chamberWire.position.set(2.8, 3.05, 0)
    this.scene.add(chamberWire)
  }

  public applyTelemetryFrame(frame: EquipmentFrame): void {
    const k = frame.kinematics
    this.target.robotAngle = k.robotBaseAngle
    this.target.robotExtend = k.robotArmExtend
    this.target.robotZ = k.robotZ
    this.target.waferLocation = k.waferLocation
    // Map mm (-120..+120) to 3D stage travel (-1.05..+1.05)
    this.target.stageX = (k.stageX / 120) * 1.05
    this.target.stageY = (k.stageY / 120) * 1.05
    this.target.stageTheta = (k.stageTheta * Math.PI) / 180
    this.target.beamActive = frame.beamActive

    if (frame.phase === 'FOUP_LOAD') {
      this.trailCount = 0
      this.trailGeometry.setDrawRange(0, 0)
    }

    if (frame.incrementalDefect && frame.beamActive) {
      const idx = this.trailCount % 120
      this.trailPositions[idx * 3] = (frame.incrementalDefect.xMm / 135) * 1.25
      this.trailPositions[idx * 3 + 1] = 0.21
      this.trailPositions[idx * 3 + 2] = (frame.incrementalDefect.yMm / 135) * 1.25
      this.trailCount = Math.min(120, this.trailCount + 1)
      this.trailGeometry.attributes.position.needsUpdate = true
      this.trailGeometry.setDrawRange(0, this.trailCount)
    }
  }

  public resetCamera(): void {
    this.camera.position.set(9.8, 7.6, 11.2)
    this.controls.target.set(0.4, 1.4, 0)
    this.controls.update()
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
    const lerp = 0.14

    this.current.robotAngle += (this.target.robotAngle - this.current.robotAngle) * lerp
    this.current.robotExtend += (this.target.robotExtend - this.current.robotExtend) * lerp
    this.current.robotZ += (this.target.robotZ - this.current.robotZ) * lerp
    this.current.stageX += (this.target.stageX - this.current.stageX) * lerp
    this.current.stageY += (this.target.stageY - this.current.stageY) * lerp
    this.current.stageTheta += (this.target.stageTheta - this.current.stageTheta) * lerp

    // Rotate robot turret so -1.35 points to FOUP (-X) and +1.35 points to Chuck (+X)
    this.robotTurret.rotation.y = this.current.robotAngle - Math.PI * 0.5
    this.robotTurret.position.y = 1.85 + this.current.robotZ * 1.4
    this.robotEndEffector.position.z = 0.9 + this.current.robotExtend * 1.85

    // Wafer ownership visibility
    this.foupActiveWafer.visible = this.target.waferLocation === 'foup'
    this.robotWafer.visible = this.target.waferLocation === 'robot'
    this.chuckWafer.visible = this.target.waferLocation === 'chuck'

    // Stage XY-Theta kinematics (move wafer under fixed e-beam column at x=2.8, z=0)
    this.stageXCarriage.position.x = 2.8 - this.current.stageX
    this.stageYCarriage.position.z = -this.current.stageY
    this.chuckThetaGroup.rotation.y = this.current.stageTheta

    // Beam animation
    this.scanBeamCone.visible = this.target.beamActive
    this.scanSpot.visible = this.target.beamActive
    if (this.target.beamActive) {
      const pulse = 1 + 0.15 * Math.sin(performance.now() * 0.015)
      this.scanSpot.scale.set(pulse, pulse, 1)
    }

    this.controls.update()
    this.renderer.render(this.scene, this.camera)
  }

  public dispose(): void {
    cancelAnimationFrame(this.rafId)
    this.resizeObserver.disconnect()
    this.controls.dispose()
    this.renderer.dispose()
    this.renderer.domElement.remove()
  }
}
