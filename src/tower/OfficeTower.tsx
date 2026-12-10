import { Component, Suspense, useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { Building2, Upload } from 'lucide-react'
import { webglAvailable } from '../lib/webgl'
import * as THREE from 'three'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { Environment, Lightformer, OrbitControls } from '@react-three/drei'
import { DragBridge, SceneDriver } from '../city/SceneDriver'
import { cityApi, fx } from '../city/fx'
import { getState, setState, subscribe, useApp } from '../city/cityState'
import { Tower } from './Tower'
import { TowerEnergyFlow, TowerScan, TowerUploadParticles } from './TowerEffects'
import { TOP } from './layout'

/* Day / night lighting for the panel. Day background matches the hero panel surface. */
function Atmosphere() {
  const { scene } = useThree()
  const sun = useRef<THREE.DirectionalLight>(null!)
  const hemi = useRef<THREE.HemisphereLight>(null!)
  const c = useMemo(
    () => ({
      bgDay: new THREE.Color('#EAEFEB'),
      bgNight: new THREE.Color('#13261E'),
      sunDay: new THREE.Color('#FFF4E2'),
      sunNight: new THREE.Color('#9FB5D0'),
      skyDay: new THREE.Color('#F4F8FF'),
      skyNight: new THREE.Color('#33465A'),
      gndDay: new THREE.Color('#D6DDD2'),
      gndNight: new THREE.Color('#1B2A24'),
    }),
    [],
  )
  const bg = useMemo(() => new THREE.Color('#EAEFEB'), [])
  useEffect(() => {
    scene.background = bg
  }, [scene, bg])
  useFrame(() => {
    const n = fx.night
    bg.copy(c.bgDay).lerp(c.bgNight, n)
    sun.current.color.copy(c.sunDay).lerp(c.sunNight, n)
    sun.current.intensity = THREE.MathUtils.lerp(2.4, 0.35, n)
    sun.current.position.set(THREE.MathUtils.lerp(9, -7, n), THREE.MathUtils.lerp(16, 13, n), THREE.MathUtils.lerp(7, 9, n))
    hemi.current.color.copy(c.skyDay).lerp(c.skyNight, n)
    hemi.current.groundColor.copy(c.gndDay).lerp(c.gndNight, n)
    hemi.current.intensity = THREE.MathUtils.lerp(1.25, 0.45, n)
    ;(scene as THREE.Scene & { environmentIntensity: number }).environmentIntensity = THREE.MathUtils.lerp(0.9, 0.18, n)
  })
  return (
    <>
      <hemisphereLight ref={hemi} args={['#F4F8FF', '#D6DDD2', 1.25]} />
      <directionalLight
        ref={sun}
        position={[9, 16, 7]}
        intensity={2.4}
        castShadow
        shadow-mapSize={[1024, 1024]}
        shadow-camera-left={-10}
        shadow-camera-right={10}
        shadow-camera-top={10}
        shadow-camera-bottom={-10}
        shadow-camera-near={1}
        shadow-camera-far={40}
        shadow-bias={-0.0004}
        shadow-normalBias={0.02}
      />
      {/* soft studio reflections for the glass facade (rendered once, no network assets) */}
      <Environment frames={1} resolution={128}>
        <Lightformer form="rect" intensity={2.2} color="#FFFFFF" position={[0, 6, -8]} scale={[14, 4, 1]} />
        <Lightformer form="rect" intensity={1.2} color="#EAF3FF" position={[-8, 3, 4]} rotation-y={Math.PI / 2} scale={[10, 4, 1]} />
        <Lightformer form="rect" intensity={0.8} color="#E8F3EC" position={[8, 2, 4]} rotation-y={-Math.PI / 2} scale={[10, 3, 1]} />
        <Lightformer form="circle" intensity={1.4} color="#FFFFFF" position={[0, 10, 0]} rotation-x={Math.PI / 2} scale={6} />
      </Environment>
    </>
  )
}

const TARGET = new THREE.Vector3(0, TOP * 0.4, 0.4)
const VIEW_DIR = new THREE.Vector3(1, 0.62, 1.05).normalize()
const TOUR_DIR = new THREE.Vector3(-0.85, 0.34, 1).normalize()

/** Distance that keeps the whole site in frame for the current panel aspect. */
function fitDistance(aspect: number, fov: number) {
  const t = Math.tan(THREE.MathUtils.degToRad(fov / 2))
  const vertical = 14.2 / (2 * t)
  const horizontal = 18.4 / (2 * t * aspect)
  return Math.max(vertical, horizontal)
}

type Controls = { target: THREE.Vector3; update: () => void; addEventListener: (e: string, f: () => void) => void; removeEventListener: (e: string, f: () => void) => void }

/** Smooth, interruptible camera framing driven by `requestFocus()` (overview / center / tour). */
function CameraRig() {
  const { camera, controls, size } = useThree() as unknown as { camera: THREE.PerspectiveCamera; controls: Controls | null; size: { width: number; height: number } }
  const goal = useRef<{ pos: THREE.Vector3; target: THREE.Vector3; speed: number } | null>(null)
  const dist = fitDistance(size.width / Math.max(size.height, 1), camera.fov)
  const distRef = useRef(dist)
  distRef.current = dist

  // initial framing (and re-framing when the panel is resized while the user has not moved the camera)
  const moved = useRef(false)
  useEffect(() => {
    if (moved.current || !controls) return
    camera.position.copy(TARGET).addScaledVector(VIEW_DIR, dist)
    controls.target.copy(TARGET)
    controls.update()
  }, [camera, controls, dist])

  useEffect(() => {
    if (!controls) return
    const stop = () => {
      goal.current = null
      moved.current = true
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
      const d = distRef.current
      if (fr.target === 'tour') {
        moved.current = true
        goal.current = { pos: TARGET.clone().addScaledVector(TOUR_DIR, d * 0.78), target: TARGET.clone().setY(TOP * 0.55), speed: 1.1 }
      } else if (fr.target === 'center') {
        const dir = camera.position.clone().sub(controls.target).normalize()
        dir.y = Math.max(dir.y, 0.45)
        dir.normalize()
        goal.current = { pos: TARGET.clone().addScaledVector(dir, d * 0.92), target: TARGET.clone(), speed: 2.2 }
      } else {
        moved.current = false
        goal.current = { pos: TARGET.clone().addScaledVector(VIEW_DIR, d), target: TARGET.clone(), speed: 2 }
      }
      if (getState().reducedMotion && goal.current) {
        camera.position.copy(goal.current.pos)
        controls.target.copy(goal.current.target)
        controls.update()
        goal.current = null
      }
    })
  }, [camera, controls])

  useFrame((_, dt) => {
    const g = goal.current
    if (!g || !controls) return
    const k = 1 - Math.exp(-g.speed * Math.min(dt, 0.05))
    camera.position.lerp(g.pos, k)
    controls.target.lerp(g.target, k)
    controls.update()
    if (camera.position.distanceTo(g.pos) < 0.02 && controls.target.distanceTo(g.target) < 0.02) goal.current = null
  })
  return null
}

/** Caps the frame rate while the CPU-bound backend analysis runs (machines without a discrete GPU). */
function FrameLimiter({ fps }: { fps: number }) {
  const invalidate = useThree((s) => s.invalidate)
  useEffect(() => {
    const t = window.setInterval(() => invalidate(), 1000 / fps)
    return () => window.clearInterval(t)
  }, [fps, invalidate])
  return null
}

export interface OfficeTowerProps {
  children?: React.ReactNode
  onActivate: () => void
  onFileDropped: (file: File) => void
  onDropMiss: () => void
}

/** Static stand-in for browsers without WebGL (or when the 3D scene fails): same upload and drop behaviour. */
function TowerFallback({ onActivate, onFileDropped, children }: OfficeTowerProps) {
  const [over, setOver] = useState(false)
  return (
    <div
      className={`absolute inset-0 grid place-items-center bg-gradient-to-b from-[#EAEFEB] to-[#DCE6DF] transition-colors ${over ? 'ring-4 ring-brand/40 ring-inset' : ''}`}
      onDragOver={(e) => {
        if (!Array.from(e.dataTransfer?.types ?? []).includes('Files')) return
        e.preventDefault()
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault()
        setOver(false)
        const file = e.dataTransfer.files?.[0]
        if (file) onFileDropped(file)
      }}
    >
      <div className="flex max-w-[340px] flex-col items-center gap-3 px-6 text-center">
        <Building2 size={72} strokeWidth={1.2} className="text-brand" aria-hidden />
        <p className="text-[15px] font-medium text-heading">3D görünüş bu brauzerdə əlçatan deyil</p>
        <p className="text-[13.5px] text-body">Brauzer WebGL dəstəkləmir və ya qrafik sürətləndirmə söndürülüb. Analiz və bütün nəticələr tam işləyir.</p>
        <button type="button" className="ds-btn ds-btn-primary" onClick={onActivate}>
          <Upload size={16} /> Dataset yüklə
        </button>
        <p className="text-[12.5px] text-muted">Faylı bu sahəyə də ata bilərsiniz.</p>
      </div>
      <div className="pointer-events-none absolute inset-0">{children}</div>
    </div>
  )
}

/** Catches errors thrown while creating or rendering the WebGL scene (lost context, driver problems). */
class SceneBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  componentDidCatch(err: unknown) {
    console.warn('3D səhnə yaradıla bilmədi, statik görünüş göstərilir:', err)
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children
  }
}

/** Interactive 3D office building: the file drop target and the visual state of the active analysis. */
export function OfficeTower(props: OfficeTowerProps) {
  if (!webglAvailable()) return <TowerFallback {...props} />
  return (
    <SceneBoundary fallback={<TowerFallback {...props} />}>
      <OfficeTowerScene {...props} />
    </SceneBoundary>
  )
}

function OfficeTowerScene({ onActivate, onFileDropped, onDropMiss, children }: OfficeTowerProps) {
  const proxy = useRef<THREE.Mesh>(null)
  const host = useRef<HTMLDivElement>(null)
  const seq = useApp((s) => s.sequence)
  const lowPower = seq === 'ingest' || seq === 'core'
  const [onScreen, setOnScreen] = useState(true)

  // stop rendering when the panel is scrolled out of view
  useEffect(() => {
    const el = host.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(([e]) => setOnScreen(e.isIntersecting), { threshold: 0.02 })
    io.observe(el)
    return () => io.disconnect()
  }, [])

  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files')
  const onDragOver = useCallback((e: DragEvent<HTMLDivElement>) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    const onTarget = cityApi.hitCenter(e.clientX, e.clientY)
    e.dataTransfer.dropEffect = onTarget ? 'copy' : 'none'
    const next = onTarget ? 'target' : 'canvas'
    if (getState().dragState !== next) setState({ dragState: next })
  }, [])
  const onDragLeave = useCallback((e: DragEvent<HTMLDivElement>) => {
    const rel = e.relatedTarget as Node | null
    if (rel && (e.currentTarget as HTMLElement).contains(rel)) return
    setState({ dragState: 'none' })
  }, [])
  const onDrop = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      const onTarget = cityApi.hitCenter(e.clientX, e.clientY)
      setState({ dragState: 'none' })
      const file = e.dataTransfer.files?.[0]
      if (!file) return
      if (!onTarget) {
        onDropMiss()
        return
      }
      const pt = cityApi.groundPoint(e.clientX, e.clientY)
      fx.ingestOrigin.set(pt ? THREE.MathUtils.clamp(pt.x, -6, 6) : 4, TOP + 3, pt ? THREE.MathUtils.clamp(pt.z, -5, 5) : 4)
      onFileDropped(file)
    },
    [onFileDropped, onDropMiss],
  )

  return (
    <div ref={host} className="absolute inset-0" onDragOver={onDragOver} onDragEnter={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
      <Canvas
        shadows="soft"
        dpr={lowPower ? 1 : [1, 1.5]}
        frameloop={!onScreen ? 'demand' : lowPower ? 'demand' : 'always'}
        camera={{ fov: 22, near: 1, far: 200, position: [34, 26, 35] }}
        gl={{ antialias: true, powerPreference: 'high-performance', toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 1.0 }}
        aria-label="İnteraktiv 3D inzibati bina"
      >
        <Suspense fallback={null}>
          <SceneDriver />
          <Atmosphere />
          <Tower proxyRef={proxy} onActivate={onActivate} />
          <TowerEnergyFlow />
          <TowerUploadParticles />
          <TowerScan />
          <DragBridge proxy={proxy} />
          <CameraRig />
          <OrbitControls
            makeDefault
            enableDamping
            dampingFactor={0.08}
            enableZoom={false}
            enablePan={false}
            minPolarAngle={0.55}
            maxPolarAngle={1.38}
          />
          {lowPower && onScreen && <FrameLimiter fps={24} />}
        </Suspense>
      </Canvas>
      <div className="pointer-events-none absolute inset-0">{children}</div>
    </div>
  )
}
