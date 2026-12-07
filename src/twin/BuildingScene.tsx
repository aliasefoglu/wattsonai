import { useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber'
import { Environment, Lightformer, OrbitControls, RoundedBox } from '@react-three/drei'
import type { OrbitControls as OrbitImpl } from 'three-stdlib'
import type { Room, RoomState } from '../lib/types'
import { footprint, layoutFloor, roomColor, type TwinMode } from './layout'

export interface SceneProps {
  floors: number
  roomsByFloor: Room[][]
  floorArea: number
  floorH: number
  mode: TwinMode
  night: boolean
  states?: Map<string, RoomState>
  optStates?: Map<string, RoomState>
  selectedFloor: number | null
  selectedRoom: string | null
  onSelectFloor?: (f: number | null) => void
  onSelectRoom?: (id: string | null) => void
  section?: boolean
  topDown?: boolean
  anomaly?: boolean
  reducedMotion?: boolean
  resetNonce?: number
  zoomNonce?: { dir: 1 | -1; n: number }
  autoRotate?: boolean
  className?: string
}

/* Materials shared with the homepage tower (src/tower/Tower.tsx). */
const STONE = '#E6E2DA'
const SLAB = '#EFECE6'
const MULLION = '#B9C1BD'
const GLASS = '#8FAEB6'
const BASE = 6 // lobby / podium height (m)

const _m = new THREE.Matrix4()
const _q = new THREE.Quaternion()
const _e = new THREE.Euler()
const _p = new THREE.Vector3()
const _s = new THREE.Vector3()
const _c = new THREE.Color()
const _white = new THREE.Color('#ffffff')
const _hover = new THREE.Color('#176B49')

function setInst(mesh: THREE.InstancedMesh, i: number, x: number, y: number, z: number, sx: number, sy: number, sz: number, ry = 0) {
  _q.setFromEuler(_e.set(0, ry, 0))
  _m.compose(_p.set(x, y, z), _q, _s.set(sx, sy, sz))
  mesh.setMatrixAt(i, _m)
}

/** Explode spacing and isolation lift for the current mode / selection. */
function layoutTargets(p: Pick<SceneProps, 'mode' | 'selectedFloor' | 'topDown'>, floorH: number) {
  const ex = p.mode === 'exploded' ? 6 : p.mode !== 'arch' && p.mode !== 'anomaly' ? 2.2 : 0
  const iso = p.selectedFloor !== null && !p.topDown && p.mode !== 'exploded' ? floorH * 2.4 : 0
  return { ex, iso }
}

// ------------------------------------------------------------------ atmosphere (homepage lighting)
function Atmosphere({ night, extent }: { night: boolean; extent: number }) {
  const { scene } = useThree()
  const sun = useRef<THREE.DirectionalLight>(null!)
  const hemi = useRef<THREE.HemisphereLight>(null!)
  const k = useRef(night ? 1 : 0)
  const c = useMemo(
    () => ({
      bgDay: new THREE.Color('#EEF2EE'),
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
  const bg = useMemo(() => new THREE.Color('#EEF2EE'), [])
  useEffect(() => {
    scene.background = bg
  }, [scene, bg])
  useFrame((_, dt) => {
    k.current = THREE.MathUtils.damp(k.current, night ? 1 : 0, 3, dt)
    const n = k.current
    bg.copy(c.bgDay).lerp(c.bgNight, n)
    sun.current.color.copy(c.sunDay).lerp(c.sunNight, n)
    sun.current.intensity = THREE.MathUtils.lerp(2.5, 0.3, n)
    hemi.current.color.copy(c.skyDay).lerp(c.skyNight, n)
    hemi.current.groundColor.copy(c.gndDay).lerp(c.gndNight, n)
    hemi.current.intensity = THREE.MathUtils.lerp(1.2, 0.4, n)
    ;(scene as THREE.Scene & { environmentIntensity: number }).environmentIntensity = THREE.MathUtils.lerp(0.9, 0.15, n)
  })
  return (
    <>
      <hemisphereLight ref={hemi} args={['#F4F8FF', '#D6DDD2', 1.2]} />
      <directionalLight
        ref={sun}
        position={[extent * 0.9, extent * 1.6, extent * 0.7]}
        intensity={2.5}
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-camera-left={-extent}
        shadow-camera-right={extent}
        shadow-camera-top={extent}
        shadow-camera-bottom={-extent}
        shadow-camera-near={1}
        shadow-camera-far={extent * 5}
        shadow-bias={-0.0004}
        shadow-normalBias={0.04}
      />
      {/* soft studio reflections for the glass (rendered once, no network assets) */}
      <Environment frames={1} resolution={128}>
        <Lightformer form="rect" intensity={2.2} color="#FFFFFF" position={[0, 6, -8]} scale={[14, 4, 1]} />
        <Lightformer form="rect" intensity={1.2} color="#EAF3FF" position={[-8, 3, 4]} rotation-y={Math.PI / 2} scale={[10, 4, 1]} />
        <Lightformer form="rect" intensity={0.8} color="#E8F3EC" position={[8, 2, 4]} rotation-y={-Math.PI / 2} scale={[10, 3, 1]} />
        <Lightformer form="circle" intensity={1.4} color="#FFFFFF" position={[0, 10, 0]} rotation-x={Math.PI / 2} scale={6} />
      </Environment>
    </>
  )
}

// ------------------------------------------------------------------ site: clean platform + landscaping
function Site({ W, D, night }: { W: number; D: number; night: boolean }) {
  const PW = W + 46
  const PD = D + 52
  const trunks = useRef<THREE.InstancedMesh>(null)
  const crowns = useRef<THREE.InstancedMesh>(null)
  const trees = useMemo(() => {
    const out: [number, number, number][] = []
    for (let i = 0; i < 4; i++) out.push([-W / 2 - 13, -D / 2 + 3 + i * ((D - 6) / 3), 2.6 + (i % 2) * 0.5])
    for (let i = 0; i < 3; i++) out.push([W / 2 + 13, D / 2 - 2 - i * 9, 2.4 + (i % 2) * 0.6])
    out.push([-W / 2 - 8, D / 2 + 17, 3], [W / 2 + 6, D / 2 + 18, 2.7], [-W / 2 + 4, -D / 2 - 14, 2.5], [W / 2 - 6, -D / 2 - 15, 2.8])
    return out
  }, [W, D])
  useEffect(() => {
    trees.forEach(([x, z, r], i) => {
      if (trunks.current) setInst(trunks.current, i, x, 1.2 + 1.6, z, 0.35, 3.2, 0.35)
      if (crowns.current) {
        setInst(crowns.current, i, x, 1.2 + 3.2 + r * 0.8, z, r, r * 1.08, r)
        crowns.current.setColorAt(i, _c.set(i % 2 ? '#7FA77A' : '#6F9A6B'))
      }
    })
    if (trunks.current) trunks.current.instanceMatrix.needsUpdate = true
    if (crowns.current) {
      crowns.current.instanceMatrix.needsUpdate = true
      if (crowns.current.instanceColor) crowns.current.instanceColor.needsUpdate = true
    }
  }, [trees])
  return (
    <group>
      {/* ground plane catches the long shadows; same tone as the background so the platform floats */}
      <mesh rotation-x={-Math.PI / 2} position={[0, -0.02, 0]} receiveShadow>
        <planeGeometry args={[900, 900]} />
        <shadowMaterial opacity={night ? 0.25 : 0.12} />
      </mesh>
      <RoundedBox args={[PW, 1.2, PD]} radius={0.6} smoothness={3} position={[0, 0.6, 2]} receiveShadow>
        <meshStandardMaterial color={night ? '#2B3A33' : '#E8EBE7'} roughness={0.95} />
      </RoundedBox>
      {/* lawns */}
      <mesh position={[-W / 2 - 13, 1.215, -2]} receiveShadow>
        <boxGeometry args={[14, 0.03, D + 4]} />
        <meshStandardMaterial color={night ? '#22352B' : '#C7D6BF'} roughness={1} />
      </mesh>
      <mesh position={[W / 2 + 13, 1.215, 2]} receiveShadow>
        <boxGeometry args={[14, 0.03, D + 2]} />
        <meshStandardMaterial color={night ? '#22352B' : '#C7D6BF'} roughness={1} />
      </mesh>
      {/* entrance plaza + walk */}
      <mesh position={[0, 1.21, D / 2 + 15]} receiveShadow>
        <boxGeometry args={[W * 0.5, 0.02, 22]} />
        <meshStandardMaterial color={night ? '#33433B' : '#F3F2EE'} roughness={0.9} />
      </mesh>
      {/* planters along the plaza */}
      {[-1, 1].map((s) => (
        <group key={s}>
          <mesh position={[s * (W * 0.25 + 3), 1.7, D / 2 + 15]} castShadow receiveShadow>
            <boxGeometry args={[3, 1, 16]} />
            <meshStandardMaterial color={STONE} roughness={0.85} />
          </mesh>
          <mesh position={[s * (W * 0.25 + 3), 2.22, D / 2 + 15]}>
            <boxGeometry args={[2.5, 0.08, 15.5]} />
            <meshStandardMaterial color="#A9C49E" roughness={1} />
          </mesh>
        </group>
      ))}
      <instancedMesh ref={trunks} args={[undefined, undefined, trees.length]} castShadow>
        <boxGeometry />
        <meshStandardMaterial color="#8C7A66" roughness={0.9} />
      </instancedMesh>
      <instancedMesh ref={crowns} args={[undefined, undefined, trees.length]} castShadow receiveShadow>
        <icosahedronGeometry args={[1, 2]} />
        <meshStandardMaterial roughness={0.95} />
      </instancedMesh>
    </group>
  )
}

// ------------------------------------------------------------------ energy paths
function EnergyFlow({ height, W, D, anomaly, still }: { height: number; W: number; D: number; anomaly?: boolean; still?: boolean }) {
  const ref = useRef<THREE.InstancedMesh>(null)
  const N = 18
  const src = useMemo(() => new THREE.Vector3(W / 2 + 15, 1.2, -D / 2 - 10), [W, D])
  const pts = useMemo(
    () => [src.clone().setY(1.35), new THREE.Vector3(W / 2 + 15, 1.35, -D / 2 - 2), new THREE.Vector3(W / 2 + 0.6, 1.35, -D / 2 - 2), new THREE.Vector3(W / 2 + 0.6, height, -D / 2 - 2)],
    [src, W, D, height],
  )
  const lens = useMemo(() => pts.slice(1).map((p, i) => p.distanceTo(pts[i])), [pts])
  const total = lens.reduce((s, l) => s + l, 0)
  const color = anomaly ? '#FF6B6B' : '#7EE0A8'
  useFrame(({ clock }) => {
    const m = ref.current
    if (!m) return
    const t = still ? 0.35 : clock.elapsedTime
    for (let i = 0; i < N; i++) {
      let d = ((i / N + t * 0.05) % 1) * total
      let k = 0
      while (k < lens.length - 1 && d > lens[k]) d -= lens[k++]
      _p.copy(pts[k]).lerp(pts[k + 1], d / lens[k])
      const vertical = k === lens.length - 1
      setInst(m, i, _p.x, _p.y, _p.z, vertical ? 0.28 : 1.4, vertical ? 1.4 : 0.28, 0.28)
    }
    m.instanceMatrix.needsUpdate = true
  })
  return (
    <group>
      {/* substation */}
      <RoundedBox args={[6, 3.2, 4.4]} radius={0.3} smoothness={2} position={[src.x, 1.2 + 1.6, src.z]} castShadow receiveShadow>
        <meshStandardMaterial color="#D9DDD9" roughness={0.7} />
      </RoundedBox>
      <mesh position={[src.x, 1.2 + 3.25, src.z]}>
        <boxGeometry args={[6.2, 0.1, 4.6]} />
        <meshStandardMaterial color="#176B49" roughness={0.6} />
      </mesh>
      {/* faint path */}
      {pts.slice(1).map((p, i) => {
        const a = pts[i]
        const mid = a.clone().add(p).multiplyScalar(0.5)
        const len = lens[i]
        const vertical = Math.abs(p.y - a.y) > 0.01
        const alongX = Math.abs(p.x - a.x) > 0.01
        return (
          <mesh key={i} position={mid.toArray()}>
            <boxGeometry args={vertical ? [0.12, len, 0.12] : alongX ? [len, 0.06, 0.12] : [0.12, 0.06, len]} />
            <meshBasicMaterial color={color} transparent opacity={0.35} toneMapped={false} />
          </mesh>
        )
      })}
      <instancedMesh ref={ref} args={[undefined, undefined, N]}>
        <boxGeometry />
        <meshBasicMaterial color={color} toneMapped={false} />
      </instancedMesh>
    </group>
  )
}

// ------------------------------------------------------------------ roof
function Rooftop({ W, D, y, still, night }: { W: number; D: number; y: number; still?: boolean; night: boolean }) {
  const fans = useRef<THREE.Group>(null)
  useFrame((_, dt) => {
    if (fans.current && !still) fans.current.children.forEach((c) => (c.rotation.y += dt * 3))
  })
  const pv = useMemo(() => {
    const out: [number, number][] = []
    for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) out.push([-W * 0.38 + c * 4.6, D * 0.08 + r * 3.4])
    return out
  }, [W, D])
  return (
    <group position={[0, y, 0]}>
      <mesh position={[0, 0.55, 0]} castShadow receiveShadow>
        <boxGeometry args={[W + 0.8, 1.1, D + 0.8]} />
        <meshStandardMaterial color={SLAB} roughness={0.75} />
      </mesh>
      {/* parapet crown */}
      <mesh position={[0, 1.35, 0]}>
        <boxGeometry args={[W + 1.1, 0.5, D + 1.1]} />
        <meshStandardMaterial color="#F4F1E8" emissive="#FFE3B0" emissiveIntensity={night ? 0.35 : 0} />
      </mesh>
      {/* mechanical penthouse */}
      <RoundedBox args={[W * 0.3, 4, D * 0.3]} radius={0.3} smoothness={2} position={[0, 3.1, -D * 0.05]} castShadow receiveShadow>
        <meshStandardMaterial color={STONE} roughness={0.85} />
      </RoundedBox>
      {/* chillers with fans */}
      {[-1, 1].map((s) => (
        <RoundedBox key={s} args={[7, 2.2, 3.4]} radius={0.25} smoothness={2} position={[s * W * 0.3, 2.2, -D * 0.28]} castShadow receiveShadow>
          <meshStandardMaterial color="#DCE1DD" roughness={0.6} />
        </RoundedBox>
      ))}
      <group ref={fans}>
        {[-1, 1].flatMap((s) =>
          [-2.2, 0, 2.2].map((x) => (
            <mesh key={`${s}${x}`} position={[s * W * 0.3 + x, 3.35, -D * 0.28]}>
              <cylinderGeometry args={[0.85, 0.85, 0.08, 16]} />
              <meshStandardMaterial color="#5E6E79" roughness={0.5} />
            </mesh>
          )),
        )}
      </group>
      {/* AHU */}
      <RoundedBox args={[6, 2.2, 3.6]} radius={0.25} smoothness={2} position={[W * 0.3, 2.2, D * 0.2]} castShadow receiveShadow>
        <meshStandardMaterial color="#C9D0CB" roughness={0.6} />
      </RoundedBox>
      {/* PV array */}
      {pv.map(([x, z]) => (
        <mesh key={`${x}${z}`} position={[x, 1.75, z]} rotation-x={-0.3} castShadow>
          <boxGeometry args={[4.2, 0.12, 2.8]} />
          <meshStandardMaterial color="#2F4A5C" roughness={0.3} metalness={0.5} />
        </mesh>
      ))}
    </group>
  )
}

// ------------------------------------------------------------------ camera
function CameraRig({ target, pos, nonce }: { target: THREE.Vector3; pos: THREE.Vector3; nonce: number }) {
  const { camera, controls } = useThree() as unknown as { camera: THREE.PerspectiveCamera; controls: OrbitImpl | null }
  const active = useRef(0)
  useEffect(() => {
    active.current = 1.6
  }, [nonce])
  useFrame((_, dt) => {
    if (active.current <= 0 || !controls) return
    active.current -= dt
    camera.position.lerp(pos, 1 - Math.exp(-3.2 * dt))
    controls.target.lerp(target, 1 - Math.exp(-3.2 * dt))
    controls.update()
  })
  return null
}

function Zoomer({ zoom }: { zoom?: { dir: 1 | -1; n: number } }) {
  const { camera, controls } = useThree() as unknown as { camera: THREE.PerspectiveCamera; controls: OrbitImpl | null }
  useEffect(() => {
    if (!zoom || !controls) return
    const off = camera.position.clone().sub(controls.target)
    off.multiplyScalar(zoom.dir > 0 ? 0.8 : 1.25)
    camera.position.copy(controls.target).add(off)
    controls.update()
  }, [zoom?.n])
  return null
}

// ------------------------------------------------------------------ building
function Building(p: SceneProps) {
  const fp = useMemo(() => footprint(p.floorArea, p.floorH), [p.floorArea, p.floorH])
  const { W, D, floorH } = fp
  // animated explode / isolation (smooth transitions instead of jumps)
  const tgt = layoutTargets(p, floorH)
  const [anim, setAnim] = useState(tgt)
  const cur = useRef(tgt)
  useFrame((_, dt) => {
    const c = cur.current
    if (Math.abs(c.ex - tgt.ex) < 0.005 && Math.abs(c.iso - tgt.iso) < 0.005) {
      if (c.ex !== tgt.ex || c.iso !== tgt.iso) {
        cur.current = { ...tgt }
        setAnim(cur.current)
      }
      return
    }
    cur.current = p.reducedMotion ? { ...tgt } : { ex: THREE.MathUtils.damp(c.ex, tgt.ex, 6, dt), iso: THREE.MathUtils.damp(c.iso, tgt.iso, 6, dt) }
    setAnim(cur.current)
  })
  const sel = p.selectedFloor
  const floorsY = useMemo(
    () => Array.from({ length: p.floors }, (_, i) => BASE + i * (floorH + anim.ex) + (sel !== null && i + 1 > sel ? anim.iso : 0)),
    [p.floors, floorH, anim, sel],
  )
  const boxes = useMemo(() => p.roomsByFloor.flatMap((rooms) => layoutFloor(rooms, fp)), [p.roomsByFloor, fp])
  const roomList = useMemo(() => p.roomsByFloor.flat(), [p.roomsByFloor])
  const roomsRef = useRef<THREE.InstancedMesh>(null)
  const finsRef = useRef<THREE.InstancedMesh>(null)
  const [hover, setHover] = useState<number | null>(null)
  const clip = useMemo(() => new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0), [])
  const planes = p.section ? [clip] : []
  const showRooms = p.mode !== 'arch' || p.night || sel !== null
  const hideAbove = !!p.topDown && sel !== null

  const maxInt = useMemo(() => {
    let m = 0
    roomList.forEach((r) => {
      const s = p.states?.get(r.id)
      if (s && r.type !== 'server') m = Math.max(m, s.sim_kwh / Math.max(r.area_m2, 1))
    })
    return m
  }, [p.states, roomList])

  // vertical mullions
  const finCount = useMemo(() => {
    const per = Math.floor((2 * (W + D)) / 3)
    return { per, total: per * p.floors }
  }, [W, D, p.floors])
  useEffect(() => {
    const m = finsRef.current
    if (!m) return
    let i = 0
    for (let f = 0; f < p.floors; f++) {
      const y = floorsY[f] + floorH / 2
      for (let k = 0; k < finCount.per; k++) {
        let s = (k / finCount.per) * 2 * (W + D)
        let x: number, z: number, ry: number
        if (s < W) {
          x = -W / 2 + s
          z = D / 2 + 0.25
          ry = 0
        } else if ((s -= W) < D) {
          x = W / 2 + 0.25
          z = D / 2 - s
          ry = Math.PI / 2
        } else if ((s -= D) < W) {
          x = W / 2 - s
          z = -D / 2 - 0.25
          ry = 0
        } else {
          s -= W
          x = -W / 2 - 0.25
          z = -D / 2 + s
          ry = Math.PI / 2
        }
        const hidden = hideAbove && f + 1 > (sel ?? 0)
        setInst(m, i++, x, y, z, hidden ? 0 : 0.2, hidden ? 0 : floorH, hidden ? 0 : 0.45, ry)
      }
    }
    m.instanceMatrix.needsUpdate = true
  }, [finCount, floorsY, W, D, floorH, p.floors, hideAbove, sel])

  // rooms
  useEffect(() => {
    const m = roomsRef.current
    if (!m) return
    boxes.forEach((b, i) => {
      const fl = b.floor - 1
      const visible = showRooms && (sel === null || p.mode === 'arch' ? !(hideAbove && b.floor > (sel ?? 0)) : b.floor === sel || !p.topDown)
      const dim = sel !== null && b.floor !== sel && p.mode !== 'arch'
      const h = (floorH - 0.6) * (visible ? 1 : 0)
      setInst(m, i, b.x, floorsY[fl] + 0.35 + h / 2, b.z, visible ? (b.rot ? b.d : b.w) : 0, h || 0.0001, visible ? (b.rot ? b.w : b.d) : 0)
      const room = roomList[i]
      const st = p.states?.get(room.id)
      let col = roomColor(p.mode === 'exploded' ? 'arch' : p.mode, room, st, p.optStates?.get(room.id), maxInt)
      // realistic window light at night: warm when the (simulated) lighting is on, dark otherwise
      if (p.mode === 'arch' || p.mode === 'anomaly') col = p.night ? (st?.lighting === 'on' ? '#FFD9A0' : '#1F2D27') : st?.lighting === 'on' ? '#FFF1D2' : '#E3E7E4'
      _c.set(col)
      if (dim) _c.lerp(_white, 0.72)
      if (room.id === p.selectedRoom) _c.set('#142E24')
      else if (i === hover) _c.lerp(_hover, 0.45)
      m.setColorAt(i, _c)
    })
    m.instanceMatrix.needsUpdate = true
    if (m.instanceColor) m.instanceColor.needsUpdate = true
    m.computeBoundingSphere()
  }, [boxes, floorsY, floorH, p.mode, p.states, p.optStates, sel, p.selectedRoom, p.night, hover, showRooms, maxInt, roomList, hideAbove, p.topDown])

  const onRoom = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation()
    if (e.instanceId === undefined) return
    const r = roomList[e.instanceId]
    p.onSelectRoom?.(r.id)
    p.onSelectFloor?.(r.floor)
  }

  const top = floorsY[p.floors - 1] + floorH
  const roomMat =
    p.night && (p.mode === 'arch' || p.mode === 'anomaly') ? <meshBasicMaterial toneMapped={false} clippingPlanes={planes} /> : <meshStandardMaterial roughness={0.75} clippingPlanes={planes} />

  return (
    <group>
      {/* lobby: recessed glass base under a white podium frame */}
      <mesh position={[0, 1.2 + (BASE - 1.2) / 2, 0]} castShadow receiveShadow>
        <boxGeometry args={[W - 1.2, BASE - 1.2, D - 1.2]} />
        <meshStandardMaterial color="#6E8A8A" roughness={0.12} metalness={0.3} emissive="#FFD9A0" emissiveIntensity={p.night ? 0.35 : 0} clippingPlanes={planes} />
      </mesh>
      {[-1, 1].flatMap((sx) =>
        [-1, 1].map((sz) => (
          <mesh key={`${sx}${sz}`} position={[sx * (W / 2 - 0.4), 1.2 + (BASE - 1.2) / 2, sz * (D / 2 - 0.4)]} castShadow>
            <boxGeometry args={[0.8, BASE - 1.2, 0.8]} />
            <meshStandardMaterial color={STONE} roughness={0.85} clippingPlanes={planes} />
          </mesh>
        )),
      )}
      {/* entrance canopy */}
      <mesh position={[0, BASE - 0.4, D / 2 + 3.5]} castShadow>
        <boxGeometry args={[W * 0.42, 0.35, 7]} />
        <meshStandardMaterial color="#F4F3EF" roughness={0.6} />
      </mesh>
      {/* floors */}
      {floorsY.map((y, f) => {
        const fl = f + 1
        const isSel = sel === fl
        if (hideAbove && fl > (sel ?? 0)) return null
        const glassOpacity = p.mode === 'arch' || p.mode === 'anomaly' ? (sel !== null && !isSel ? 0.14 : p.night ? 0.3 : 0.5) : 0.07
        return (
          <group key={f}>
            <mesh position={[0, y + 0.17, 0]} castShadow receiveShadow>
              <boxGeometry args={[W + 0.9, 0.35, D + 0.9]} />
              <meshStandardMaterial color={isSel ? '#176B49' : SLAB} roughness={0.7} clippingPlanes={planes} />
            </mesh>
            {/* spandrel band */}
            <mesh position={[0, y + 0.55, 0]}>
              <boxGeometry args={[W + 0.3, 0.45, D + 0.3]} />
              <meshStandardMaterial color="#DCDDD8" roughness={0.85} clippingPlanes={planes} />
            </mesh>
            <mesh
              position={[0, y + floorH / 2, 0]}
              onPointerDown={(e) => {
                if (p.mode !== 'arch' && p.mode !== 'anomaly') return
                e.stopPropagation()
                p.onSelectFloor?.(isSel ? null : fl)
              }}
            >
              <boxGeometry args={[W, floorH - 0.35, D]} />
              <meshStandardMaterial
                color={p.anomaly ? '#E46A6A' : p.night ? '#1B2B33' : GLASS}
                emissive={p.anomaly ? '#DC4545' : '#000000'}
                emissiveIntensity={p.anomaly ? (p.night ? 0.55 : 0.25) : 0}
                transparent
                opacity={p.anomaly ? Math.max(glassOpacity, 0.6) : glassOpacity}
                roughness={0.06}
                metalness={0.4}
                envMapIntensity={1.3}
                depthWrite={false}
                clippingPlanes={planes}
              />
            </mesh>
            <mesh position={[0, y + floorH / 2, 0]}>
              <boxGeometry args={[fp.coreW, floorH - 0.35, fp.coreD]} />
              <meshStandardMaterial color="#D3D7D2" roughness={0.9} clippingPlanes={planes} />
            </mesh>
          </group>
        )
      })}
      <instancedMesh ref={finsRef} args={[undefined, undefined, finCount.total]} castShadow>
        <boxGeometry />
        <meshStandardMaterial color={MULLION} roughness={0.45} metalness={0.4} clippingPlanes={planes} />
      </instancedMesh>
      <instancedMesh
        key={boxes.length}
        ref={roomsRef}
        args={[undefined, undefined, Math.max(boxes.length, 1)]}
        onPointerDown={onRoom}
        onPointerMove={(e) => {
          e.stopPropagation()
          setHover(e.instanceId ?? null)
        }}
        onPointerOut={() => setHover(null)}
      >
        <boxGeometry />
        {roomMat}
      </instancedMesh>
      {!hideAbove && <Rooftop W={W} D={D} y={top} still={p.reducedMotion} night={p.night} />}
      <EnergyFlow height={top} W={W} D={D} anomaly={p.anomaly} still={p.reducedMotion} />
    </group>
  )
}

/** Camera views: a 3/4 architectural view of the whole building, a floor close-up, and a plan view.
 * The bottom ~25% of the stage is covered by the time scrubber, so the subject is framed slightly above centre. */
const FOV = 32
const LIFT = 0.17 // share of the visible height to push the subject up on screen
function views(fp: ReturnType<typeof footprint>, height: number, solidH: number, aspect: number) {
  const tan = Math.tan(THREE.MathUtils.degToRad(FOV / 2))
  const frame = (centerY: number, size: number, dir: THREE.Vector3) => {
    const dist = size / (2 * tan)
    const visH = 2 * dist * tan
    // on narrow stages the toolbars wrap to two rows at the top and nothing covers the bottom, so frame slightly low
    const target = new THREE.Vector3(0, centerY - visH * (aspect < 1.2 ? -0.08 : LIFT), 0)
    return { target, pos: target.clone().add(dir.clone().normalize().multiplyScalar(dist)) }
  }
  const span = Math.max(fp.W, fp.D)
  // narrow stages (mobile) need more distance so the footprint still fits horizontally
  const wide = (k: number) => (Math.hypot(fp.W, fp.D) * k) / Math.max(aspect, 0.3)
  return {
    home: frame(height / 2, Math.max(height * 1.75, solidH * 2.6, span * 2.2, wide(1.5)), new THREE.Vector3(0.75, 0.42, 1.25)),
    floor: (y: number) => frame(y + 2, Math.max(span * 2.1, wide(1.35)), new THREE.Vector3(0.7, 0.62, 1.2)),
    plan: (y: number) => {
      const size = Math.max(span * 1.35, wide(1.1))
      const dist = size / (2 * tan)
      const target = new THREE.Vector3(0, y, size * LIFT)
      return { target, pos: target.clone().add(new THREE.Vector3(0.01, dist, 0.02)) }
    },
  }
}

function AspectWatch({ onChange }: { onChange: (a: number) => void }) {
  const { width, height } = useThree((s) => s.size)
  useEffect(() => {
    if (width && height) onChange(Math.round((width / height) * 10) / 10)
  }, [width, height])
  return null
}

export function BuildingScene(p: SceneProps) {
  const fp = footprint(p.floorArea, p.floorH)
  const { ex, iso } = layoutTargets(p, p.floorH)
  const height = BASE + p.floors * (p.floorH + ex) + iso
  const [aspect, setAspect] = useState(1.8)
  const v = views(fp, height, BASE + p.floors * p.floorH, aspect)
  const [rig, setRig] = useState({ ...v.home, n: 0 })
  useEffect(() => {
    const fy = p.selectedFloor ? BASE + (p.selectedFloor - 1) * (p.floorH + ex) : null
    const next = p.topDown && fy !== null ? v.plan(fy) : fy !== null ? v.floor(fy) : v.home
    setRig((r) => ({ ...next, n: r.n + 1 }))
  }, [p.selectedFloor, p.topDown, p.resetNonce, height, p.mode, aspect])
  const extent = Math.max(fp.W, fp.D) + 40
  return (
    <Canvas
      className={p.className}
      shadows
      dpr={[1, 1.75]}
      camera={{ position: rig.pos.toArray() as [number, number, number], fov: FOV, near: 0.5, far: 2000 }}
      gl={{ antialias: true, localClippingEnabled: true, powerPreference: 'high-performance' }}
      onPointerMissed={() => p.onSelectRoom?.(null)}
    >
      <AspectWatch onChange={setAspect} />
      <Atmosphere night={p.night} extent={extent} />
      <Site W={fp.W} D={fp.D} night={p.night} />
      <Building {...p} />
      <OrbitControls
        makeDefault
        enableDamping
        dampingFactor={0.08}
        maxPolarAngle={Math.PI / 2.1}
        minDistance={20}
        maxDistance={700}
        autoRotate={p.autoRotate && !p.reducedMotion}
        autoRotateSpeed={0.35}
      />
      <CameraRig target={rig.target} pos={rig.pos} nonce={rig.n} />
      <Zoomer zoom={p.zoomNonce} />
    </Canvas>
  )
}
