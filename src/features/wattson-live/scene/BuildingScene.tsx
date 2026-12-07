import { useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { Environment, Lightformer, OrbitControls, PerformanceMonitor } from '@react-three/drei'
import type { OrbitControls as OrbitImpl } from 'three-stdlib'
import type { BuildingModel } from '../simulation/building'
import { live, selectEquipment, selectFloor, selectRoom, useLive, type LiveState } from '../simulation/simulationStore'
import { EquipmentLayer, equipmentPosition } from './Equipment'
import { floorY, roomFrame } from './geom'
import { FloorFurniture, FloorPeople, FloorPlans, ReservationMarkers, RoomOutline, RoomVolumes } from './Interior'
import { BuildingShell, Landscape, setMatrix, floorShown, type Visibility } from './Shell'

declare global {
  interface Window {
    __liveFps?: number
  }
}

const FOV = 32

/** Sun and sky follow the SIMULATION clock (not the visitor's clock). */
/** Sky colour, sun, hemisphere and studio reflections of the overview. `skyOnly` keeps just the sky colour (walk-through has its own lights). */
export function Atmosphere({ extent, skyOnly = false }: { extent: number; skyOnly?: boolean }) {
  const { scene } = useThree()
  const sun = useRef<THREE.DirectionalLight>(null!)
  const hemi = useRef<THREE.HemisphereLight>(null!)
  const k = useRef(0)
  const c = useMemo(
    () => ({
      bgDay: new THREE.Color('#EDF1ED'), bgNight: new THREE.Color('#15271F'),
      sunDay: new THREE.Color('#FFF4E2'), sunNight: new THREE.Color('#9FB5D0'),
      skyDay: new THREE.Color('#F4F8FF'), skyNight: new THREE.Color('#33465A'),
      gndDay: new THREE.Color('#D6DDD2'), gndNight: new THREE.Color('#1B2A24'),
    }),
    [],
  )
  const bg = useMemo(() => new THREE.Color('#EDF1ED'), [])
  useEffect(() => {
    scene.background = bg
  }, [scene, bg])
  useFrame((_, dt) => {
    const tw = live.twin
    const h = tw ? ((tw.t / 3600000) % 24 + 24) % 24 : 12
    const elev = Math.sin((Math.PI * (h - 6)) / 14)
    const night = h < 6 || h > 20 ? 1 : Math.max(0, Math.min(1, 1 - elev * 4))
    k.current = THREE.MathUtils.damp(k.current, night, 2, dt)
    const n = k.current
    bg.copy(c.bgDay).lerp(c.bgNight, n)
    if (skyOnly || !sun.current) return
    sun.current.color.copy(c.sunDay).lerp(c.sunNight, n)
    sun.current.intensity = THREE.MathUtils.lerp(2.6, 0.25, n)
    const az = ((h - 6) / 14) * Math.PI
    sun.current.position.set(Math.cos(az) * extent * 1.1, extent * (0.6 + 0.9 * Math.max(0.15, elev)), extent * 0.8)
    hemi.current.color.copy(c.skyDay).lerp(c.skyNight, n)
    hemi.current.groundColor.copy(c.gndDay).lerp(c.gndNight, n)
    hemi.current.intensity = THREE.MathUtils.lerp(1.2, 0.35, n)
    ;(scene as THREE.Scene & { environmentIntensity: number }).environmentIntensity = THREE.MathUtils.lerp(0.95, 0.15, n)
  })
  if (skyOnly) return null
  return (
    <>
      <hemisphereLight ref={hemi} args={['#F4F8FF', '#D6DDD2', 1.2]} />
      <directionalLight
        ref={sun}
        position={[extent, extent * 1.4, extent * 0.8]}
        intensity={2.6}
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-camera-left={-extent}
        shadow-camera-right={extent}
        shadow-camera-top={extent}
        shadow-camera-bottom={-extent}
        shadow-camera-near={1}
        shadow-camera-far={extent * 5}
        shadow-bias={-0.0004}
        shadow-normalBias={0.05}
      />
      <Environment frames={1} resolution={128}>
        <Lightformer form="rect" intensity={2.2} color="#FFFFFF" position={[0, 6, -8]} scale={[14, 4, 1]} />
        <Lightformer form="rect" intensity={1.2} color="#EAF3FF" position={[-8, 3, 4]} rotation-y={Math.PI / 2} scale={[10, 4, 1]} />
        <Lightformer form="rect" intensity={0.8} color="#E8F3EC" position={[8, 2, 4]} rotation-y={-Math.PI / 2} scale={[10, 3, 1]} />
        <Lightformer form="circle" intensity={1.4} color="#FFFFFF" position={[0, 10, 0]} rotation-x={Math.PI / 2} scale={6} />
      </Environment>
    </>
  )
}

function cameraGoal(m: BuildingModel, s: LiveState, aspect: number) {
  const { W, D } = m.fp
  const top = m.floors * m.cfg.floor_height_m
  // distance at which a sphere of radius R fits the narrower of the vertical / horizontal field of view
  const fit = (R: number) => {
    const v = THREE.MathUtils.degToRad(FOV)
    const h = 2 * Math.atan(Math.tan(v / 2) * aspect)
    return (R / Math.sin(Math.min(v, h) / 2)) * 0.82
  }
  const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).normalize()
  if (s.viewMode === 'room' && s.room) {
    const r = m.rooms[m.roomIndex.get(s.room) ?? -1]
    if (r) {
      const f = roomFrame(m.boxes.get(r.id)!)
      const tgt = new THREE.Vector3(f.cx, floorY(m, r.floor) + 0.8, f.cz)
      const dir = v(-f.ix * 0.75 + 0.25 * f.ax, 1.35, -f.iz * 0.75 + 0.25 * f.az)
      return { target: tgt, pos: tgt.clone().add(dir.multiplyScalar(Math.max(11, Math.max(f.len, f.dep) * 1.9) * (aspect < 1 ? 1.4 : 1))) }
    }
  }
  if ((s.viewMode === 'floor' || s.viewMode === 'room') && s.floor) {
    const tgt = new THREE.Vector3(0, floorY(m, s.floor) + 1, 0)
    return { target: tgt, pos: tgt.clone().add(v(0.55, 1.1, 0.95).multiplyScalar(fit(Math.hypot(W, D) / 2 + 1))) }
  }
  if (s.viewMode === 'equipment' && s.equipment) {
    const e = m.equipment.find((x) => x.id === s.equipment)
    if (e) {
      const [x, y, z] = equipmentPosition(m, e)
      const tgt = new THREE.Vector3(x, y + 1.2, z)
      return { target: tgt, pos: tgt.clone().add(v(1, 0.75, 1.1).multiplyScalar(aspect < 1 ? 30 : 22)) }
    }
  }
  if (s.viewMode === 'section') {
    const tgt = new THREE.Vector3(0, top * 0.46, 0)
    return { target: tgt, pos: tgt.clone().add(v(0.42, 0.32, 1).multiplyScalar(fit(Math.hypot(W, top) / 2 + 1))) }
  }
  const tgt = new THREE.Vector3(0, top * 0.42, 0)
  return { target: tgt, pos: tgt.clone().add(v(1, 0.5, 1.2).multiplyScalar(fit(Math.hypot(W, D, top) / 2 + 2))) }
}

function CameraController({ m, reduced }: { m: BuildingModel; reduced: boolean }) {
  const { camera, size } = useThree()
  const controls = useThree((s) => s.controls) as unknown as OrbitImpl | null
  const nonce = useLive((s) => s.cameraNonce)
  const goal = useRef<{ pos: THREE.Vector3; target: THREE.Vector3 } | null>(null)
  useEffect(() => {
    goal.current = cameraGoal(m, live.state, size.width / Math.max(1, size.height))
    if (reduced && controls && goal.current) {
      camera.position.copy(goal.current.pos)
      controls.target.copy(goal.current.target)
      goal.current = null
    }
  }, [nonce, m, size.width, size.height, reduced, controls, camera])
  useEffect(() => {
    if (!controls) return
    const stop = () => (goal.current = null)
    controls.addEventListener('start', stop)
    return () => controls.removeEventListener('start', stop)
  }, [controls])
  useFrame((_, dt) => {
    const g = goal.current
    if (!g || !controls) return
    const k = 1 - Math.exp(-dt * 3.2)
    camera.position.lerp(g.pos, k)
    controls.target.lerp(g.target, k)
    controls.update()
    if (camera.position.distanceTo(g.pos) < 0.05 && controls.target.distanceTo(g.target) < 0.05) goal.current = null
  })
  return null
}

/** A few pedestrians on the entrance plaza; how many depends on the simulated arrival/departure flow. */
function Pedestrians({ m }: { m: BuildingModel }) {
  const N = 16
  const body = useRef<THREE.InstancedMesh>(null!)
  const head = useRef<THREE.InstancedMesh>(null!)
  const prev = useRef<{ t: number; occ: number } | null>(null)
  const flow = useRef(0)
  const { D } = m.fp
  const R = Math.max(m.fp.W, D) * 1.45 + 16
  useFrame((st) => {
    const tw = live.twin
    if (!tw) return
    const p = prev.current
    if (!p || tw.t < p.t || tw.t - p.t > 30 * 60000) prev.current = { t: tw.t, occ: tw.occTotal }
    else if (tw.t - p.t >= 60000) {
      const rate = Math.abs(tw.occTotal - p.occ) / ((tw.t - p.t) / 60000) // people per simulated minute
      flow.current = THREE.MathUtils.lerp(flow.current, rate, 0.3)
      prev.current = { t: tw.t, occ: tw.occTotal }
    }
    const h = ((tw.t / 3600000) % 24 + 24) % 24
    const n = Math.min(N, Math.round(flow.current * 0.6) + (h > 7 && h < 20 ? 2 : 0))
    const t = st.clock.elapsedTime
    for (let i = 0; i < N; i++) {
      const lane = (i % 4) - 1.5
      const ph = (i * 0.137 + t * 0.035 * (0.8 + (i % 3) * 0.15)) % 1
      const z = D / 2 + 2.5 + ph * (R * 0.75)
      const x = lane * 1.1 + Math.sin(ph * 6 + i) * 0.3
      const s = i < n ? 1 : 0
      setMatrix(body.current, i, x, 0.66, z, 0.36 * s, 1.25 * s, 0.26 * s)
      setMatrix(head.current, i, x, 1.5, z, 0.21 * s, 0.24 * s, 0.21 * s)
    }
    body.current.instanceMatrix.needsUpdate = true
    head.current.instanceMatrix.needsUpdate = true
  })
  return (
    <group>
      <instancedMesh ref={body} args={[undefined, undefined, N]} castShadow>
        <capsuleGeometry args={[0.5, 0.6, 3, 8]} />
        <meshStandardMaterial color="#3E4B55" roughness={0.8} />
      </instancedMesh>
      <instancedMesh ref={head} args={[undefined, undefined, N]}>
        <sphereGeometry args={[0.5, 10, 8]} />
        <meshStandardMaterial color="#D8B79A" roughness={0.8} />
      </instancedMesh>
    </group>
  )
}

function FpsProbe() {
  const { camera } = useThree()
  const frames = useRef(0)
  const t0 = useRef(performance.now())
  useFrame(() => {
    frames.current++
    const now = performance.now()
    if (now - t0.current >= 2000) {
      window.__liveFps = Math.round((frames.current * 1000) / (now - t0.current))
      ;(window as unknown as { __cam: number[] }).__cam = camera.position.toArray().map((x) => Math.round(x))
      frames.current = 0
      t0.current = now
    }
  })
  return null
}

export default function LiveBuildingScene({ m, reduced, paused = false }: { m: BuildingModel; reduced: boolean; paused?: boolean }) {
  const viewMode = useLive((s) => s.viewMode)
  const floor = useLive((s) => s.floor)
  const room = useLive((s) => s.room)
  const layer = useLive((s) => s.layer)
  const equipment = useLive((s) => s.equipment)
  const low = useLive((s) => s.lowQuality)
  const [dpr, setDpr] = useState(1.6)
  const vis: Visibility = useMemo(() => ({ viewMode, floor }), [viewMode, floor])
  const top = m.floors * m.cfg.floor_height_m
  const extent = Math.max(m.fp.W, m.fp.D, top) * 0.9 + 10
  const planFloors = useMemo(() => {
    if (viewMode === 'section') return Array.from({ length: m.floors }, (_, i) => i + 1)
    if ((viewMode === 'floor' || viewMode === 'room') && floor) return [floor]
    return []
  }, [viewMode, floor, m.floors])
  const detailFloor = (viewMode === 'floor' || viewMode === 'room' || viewMode === 'section') && floor ? floor : null

  return (
    <Canvas
      frameloop={paused ? 'never' : 'always'}
      shadows={!low}
      dpr={low ? 1 : [1, dpr]}
      gl={{ antialias: !low, powerPreference: 'high-performance', preserveDrawingBuffer: false }}
      camera={{ fov: FOV, near: 0.5, far: 3000, position: [120, 80, 140] }}
      onPointerMissed={() => (live.state.room ? selectRoom(null) : undefined)}
      aria-label="Binanın interaktiv 3D modeli"
    >
      <PerformanceMonitor onDecline={() => setDpr(1)} onIncline={() => setDpr(1.6)} />
      <FpsProbe />
      <Atmosphere extent={extent} />
      <CameraController m={m} reduced={reduced} />
      <OrbitControls
        makeDefault
        enableDamping
        dampingFactor={0.08}
        minDistance={6}
        maxDistance={extent * 6}
        maxPolarAngle={Math.PI * 0.49}
      />
      <Landscape m={m} />
      <BuildingShell m={m} vis={vis} onFloor={(f) => selectFloor(f)} />
      {viewMode === 'exterior' && <RoomVolumes m={m} vis={vis} layer={layer} />}
      {planFloors.length > 0 && <FloorPlans m={m} floors={planFloors} vis={vis} layer={layer} low={low} onRoom={(id) => selectRoom(id)} />}
      {detailFloor && floorShown(vis, detailFloor) && (
        <>
          <FloorFurniture m={m} floor={detailFloor} low={low} />
          <FloorPeople m={m} floor={detailFloor} low={low} />
          <ReservationMarkers m={m} floor={detailFloor} />
        </>
      )}
      {room && <RoomOutline m={m} id={room} />}
      <EquipmentLayer m={m} vis={vis} active={viewMode === 'equipment' || layer === 'equipment'} selected={equipment} onSelect={(id) => selectEquipment(id)} />
      {(viewMode === 'exterior' || viewMode === 'section') && <Pedestrians m={m} />}
    </Canvas>
  )
}
