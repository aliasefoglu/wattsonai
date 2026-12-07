import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { useFrame, useThree } from '@react-three/fiber'
import { getState, subscribe } from './cityState'
import { damp, fx, cityApi, anchors } from './fx'
import { buildingById, buildingHeight } from './cityLayout'

const PHASE_LEN = { ingest: 1600, distribute: 1400, scan: 1600 }

/** Translates app state into smoothly animated per-frame scene values. */
export function SceneDriver() {
  const diagScanAt = useRef<number | null>(null)
  const lastDiag = useRef(false)

  useFrame((_, rawDt) => {
    const dt = Math.min(rawDt, 0.1)
    const s = getState()
    const reduced = s.reducedMotion
    fx.motion = reduced ? 0 : 1
    fx.time += dt
    const rate = reduced ? 30 : 1
    fx.night = damp(fx.night, s.night ? 1 : 0, 2.0 * rate, dt)
    const seqActive = s.sequence !== 'idle' && s.sequence !== 'done'
    fx.flow = damp(fx.flow, s.energyFlow || seqActive ? 1 : 0, 4 * rate, dt)
    fx.drag = damp(fx.drag, s.dragState !== 'none' ? 1 : 0, 8, dt)
    fx.dragTarget = damp(fx.dragTarget, s.dragState === 'target' ? 1 : 0, 10, dt)

    const coreTarget =
      s.sequence === 'core' || s.sequence === 'distribute' || s.sequence === 'scan'
        ? 1
        : s.sequence === 'ingest'
          ? 0.65
          : s.dragState === 'target'
            ? 0.8
            : s.dragState === 'canvas'
              ? 0.45
              : s.analysisDone
                ? 0.5
                : 0.18
    fx.core = damp(fx.core, coreTarget, 3 * rate, dt)

    const el = performance.now() - s.sequenceStartedAt
    fx.ingest = s.sequence === 'ingest' ? Math.min(el / PHASE_LEN.ingest, 1) : -1
    fx.pulse = s.sequence === 'distribute' ? Math.min(el / PHASE_LEN.distribute, 1) : -1

    // diagnostics reveal replays the scan wave
    if (s.diagnostics && !lastDiag.current && !reduced) diagScanAt.current = performance.now()
    lastDiag.current = s.diagnostics
    if (s.sequence === 'scan' && !reduced) fx.scan = Math.min(el / PHASE_LEN.scan, 1)
    else if (diagScanAt.current !== null) {
      const k = (performance.now() - diagScanAt.current) / PHASE_LEN.scan
      fx.scan = k <= 1 ? k : -1
      if (k > 1) diagScanAt.current = null
    } else fx.scan = -1
    fx.diag = damp(fx.diag, s.diagnostics ? 1 : 0, 3 * rate, dt)
  })
  return null
}

/** Day / night lighting, sky colour and fog. */
export function Atmosphere() {
  const { scene } = useThree()
  const sun = useRef<THREE.DirectionalLight>(null!)
  const hemi = useRef<THREE.HemisphereLight>(null!)
  const amb = useRef<THREE.AmbientLight>(null!)
  const c = useMemo(
    () => ({
      bgDay: new THREE.Color('#EEF2EA'),
      bgNight: new THREE.Color('#24344B'),
      sunDay: new THREE.Color('#FFF1DA'),
      sunNight: new THREE.Color('#9FB5DA'),
      skyDay: new THREE.Color('#EAF3FF'),
      skyNight: new THREE.Color('#3A4E6B'),
      gndDay: new THREE.Color('#C2D2A6'),
      gndNight: new THREE.Color('#1F2A33'),
    }),
    [],
  )
  const bg = useMemo(() => new THREE.Color('#EEF2EA'), [])
  useEffect(() => {
    scene.background = bg
    scene.fog = new THREE.Fog(bg, 90, 190)
  }, [scene, bg])

  useFrame(() => {
    const n = fx.night
    bg.copy(c.bgDay).lerp(c.bgNight, n)
    ;(scene.fog as THREE.Fog).color.copy(bg)
    sun.current.color.copy(c.sunDay).lerp(c.sunNight, n)
    sun.current.intensity = THREE.MathUtils.lerp(2.6, 0.45, n)
    sun.current.position.set(THREE.MathUtils.lerp(28, -22, n), THREE.MathUtils.lerp(46, 38, n), THREE.MathUtils.lerp(18, 26, n))
    hemi.current.color.copy(c.skyDay).lerp(c.skyNight, n)
    hemi.current.groundColor.copy(c.gndDay).lerp(c.gndNight, n)
    hemi.current.intensity = THREE.MathUtils.lerp(1.15, 0.55, n)
    amb.current.intensity = THREE.MathUtils.lerp(0.25, 0.12, n)
  })

  return (
    <>
      <ambientLight ref={amb} intensity={0.25} />
      <hemisphereLight ref={hemi} args={['#EAF3FF', '#C2D2A6', 1.15]} />
      <directionalLight
        ref={sun}
        position={[28, 46, 18]}
        intensity={2.6}
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-camera-left={-34}
        shadow-camera-right={34}
        shadow-camera-top={34}
        shadow-camera-bottom={-34}
        shadow-camera-near={1}
        shadow-camera-far={130}
        shadow-bias={-0.0004}
        shadow-normalBias={0.03}
      />
    </>
  )
}

const OVERVIEW_POS = new THREE.Vector3(40, 36, 40)
const OVERVIEW_TARGET = new THREE.Vector3(0, 1.5, 0)

/** Smooth, interruptible camera framing driven by `requestFocus()`. */
export function CameraRig() {
  const { camera, controls, size } = useThree() as unknown as { size: { width: number; height: number }; camera: THREE.PerspectiveCamera; controls: { target: THREE.Vector3; update: () => void; addEventListener: (e: string, f: () => void) => void; removeEventListener: (e: string, f: () => void) => void; autoRotate: boolean } | null }
  const fit = size.width / size.height < 1 ? 1.9 : size.width / size.height < 1.3 ? 1.3 : 1
  const overviewPos = OVERVIEW_POS.clone().multiplyScalar(fit)
  const goal = useRef<{ pos: THREE.Vector3; target: THREE.Vector3; speed: number } | null>({
    pos: overviewPos.clone(),
    target: OVERVIEW_TARGET.clone(),
    speed: 1.4,
  })
  const lastInteraction = useRef(-10)

  useEffect(() => {
    camera.position.set(70, 64, 54)
    camera.lookAt(0, 0, 0)
  }, [camera])

  useEffect(() => {
    if (!controls) return
    const stop = () => {
      goal.current = null
      lastInteraction.current = fx.time
    }
    controls.addEventListener('start', stop)
    return () => controls.removeEventListener('start', stop)
  }, [controls])

  useEffect(() => {
    let lastNonce = getState().focusRequest?.nonce ?? 0
    return subscribe(() => {
      const fr = getState().focusRequest
      if (!fr || fr.nonce === lastNonce || !controls) return
      lastNonce = fr.nonce
      const dir = camera.position.clone().sub(controls.target).normalize()
      if (fr.target === 'overview') {
        goal.current = { pos: OVERVIEW_POS.clone().multiplyScalar(size.width / size.height < 1 ? 1.9 : size.width / size.height < 1.3 ? 1.3 : 1), target: OVERVIEW_TARGET.clone(), speed: 2 }
      } else if (fr.target === 'center') {
        const t = new THREE.Vector3(0, 2.6, 0)
        dir.y = Math.max(dir.y, 0.55)
        dir.normalize()
        goal.current = { pos: t.clone().add(dir.multiplyScalar(30)), target: t, speed: 2.2 }
      } else if (fr.target === 'tour') {
        goal.current = { pos: new THREE.Vector3(-34, 22, 30), target: new THREE.Vector3(-4, 1, 2), speed: 0.9 }
      } else {
        const b = buildingById(fr.target)
        if (!b) return
        const t = new THREE.Vector3(b.x, buildingHeight(b) * 0.5, b.z)
        dir.y = Math.max(dir.y, 0.5)
        dir.normalize()
        goal.current = { pos: t.clone().add(dir.multiplyScalar(30)), target: t, speed: 2.2 }
      }
      if (getState().reducedMotion && goal.current) {
        camera.position.copy(goal.current.pos)
        controls.target.copy(goal.current.target)
        controls.update()
        goal.current = null
      }
    })
  }, [camera, controls, size])

  useFrame((_, dt) => {
    if (!controls) return
    const s = getState()
    controls.autoRotate =
      !s.reducedMotion && !goal.current && s.selectedBuilding === null && s.sequence === 'idle' && s.dragState === 'none' && fx.time - lastInteraction.current > 8
    const g = goal.current
    if (!g) return
    const k = 1 - Math.exp(-g.speed * Math.min(dt, 0.05))
    camera.position.lerp(g.pos, k)
    controls.target.lerp(g.target, k)
    controls.update()
    if (camera.position.distanceTo(g.pos) < 0.05 && controls.target.distanceTo(g.target) < 0.05) goal.current = null
  })
  return null
}

/** Exposes ray-casting helpers so the DOM drag layer can target the 3D building. */
export function DragBridge({ proxy }: { proxy: React.RefObject<THREE.Mesh | null> }) {
  const { camera, gl } = useThree()
  const ray = useMemo(() => new THREE.Raycaster(), [])
  const ndc = useMemo(() => new THREE.Vector2(), [])
  const plane = useMemo(() => new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), [])
  useEffect(() => {
    const toNdc = (x: number, y: number) => {
      const r = gl.domElement.getBoundingClientRect()
      ndc.set(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1)
      ray.setFromCamera(ndc, camera)
    }
    cityApi.hitCenter = (x, y) => {
      if (!proxy.current) return false
      toNdc(x, y)
      return ray.intersectObject(proxy.current, false).length > 0
    }
    cityApi.groundPoint = (x, y) => {
      toNdc(x, y)
      const out = new THREE.Vector3()
      return ray.ray.intersectPlane(plane, out) ? out : null
    }
    return () => {
      cityApi.hitCenter = () => false
      cityApi.groundPoint = () => null
    }
  }, [camera, gl, proxy, ray, ndc, plane])
  return null
}

/** Projects anchored DOM overlays onto their 3D points and offsets the view for the hero. */
export function ScreenAnchors() {
  const { camera, size } = useThree()
  const v = useMemo(() => new THREE.Vector3(), [])
  const shift = useRef(0)
  useFrame((_, dt) => {
    const cam = camera as THREE.PerspectiveCamera
    const target = size.width > 1024 ? fx.heroShift : 0
    shift.current = damp(shift.current, target, 3, Math.min(dt, 0.1))
    const px = shift.current * size.width * 0.16
    if (Math.abs(px) > 0.5) cam.setViewOffset(size.width, size.height, -px, 0, size.width, size.height)
    else if (cam.view) cam.clearViewOffset()
    anchors.forEach(({ el, pos, card }) => {
      v.copy(pos).project(cam)
      const hidden = v.z > 1
      let x = ((v.x + 1) / 2) * size.width
      let y = ((1 - v.y) / 2) * size.height
      if (card) {
        // keep floating cards on-screen: flip to the left near the right edge, clamp vertically
        const flip = x > size.width - 380
        el.dataset.flip = String(flip)
        const ch = (el.firstElementChild as HTMLElement | null)?.offsetHeight ?? 400
        x = flip ? x - 336 : x + 36
        x = Math.max(12, Math.min(x, size.width - 312))
        y = Math.max(ch / 2 + 84, Math.min(y, size.height - ch / 2 - 96))
      }
      el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`
      el.style.visibility = hidden ? 'hidden' : 'visible'
    })
  })
  return null
}
