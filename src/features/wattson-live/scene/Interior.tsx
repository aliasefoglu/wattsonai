import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { useFrame, type ThreeEvent } from '@react-three/fiber'
import type { BuildingModel } from '../simulation/building'
import type { LayerId } from '../simulation/scenarios'
import { live, useLive } from '../simulation/simulationStore'
import { roomColor, type RoomColorCtx } from './colors'
import { SLAB, floorY, furnish, roomFrame, door, type Furniture, type Item } from './geom'
import { setMatrix, floorShown, type Visibility } from './Shell'

const _c = new THREE.Color()
const _hover = new THREE.Color('#FFFFFF')

/** Rooms affected by Wattson decisions / proposals and rooms with a reservation in the next hour (for colouring). */
export function decisionSets(): Pick<RoomColorCtx, 'affected' | 'proposed' | 'reservedSoon'> {
  const tw = live.twin
  const ds = live.decisions
  const affected = new Set<number>()
  const proposed = new Set<number>()
  const reservedSoon = new Set<number>()
  if (!tw) return { affected, proposed, reservedSoon }
  for (const d of ds?.decisions ?? []) {
    const target = d.status === 'simulated' || d.status === 'verified' ? affected : d.status === 'proposed' ? proposed : null
    if (!target) continue
    for (const id of d.affectedRoomIds) {
      const i = tw.m.roomIndex.get(id)
      if (i !== undefined) target.add(i)
    }
  }
  const day = Math.floor(tw.t / 86400000) * 86400000
  for (const r of tw.allReservations(day, tw.day.type)) {
    if (r.startTime > tw.t && r.startTime - tw.t < 3600000) {
      const i = tw.m.roomIndex.get(r.roomId)
      if (i !== undefined) reservedSoon.add(i)
    }
  }
  return { affected, proposed, reservedSoon }
}

/** Rooms seen through the curtain wall (exterior view): lit rooms glow, layers tint the rooms. */
export function RoomVolumes({ m, vis, layer }: { m: BuildingModel; vis: Visibility; layer: LayerId }) {
  const ref = useRef<THREE.InstancedMesh>(null!)
  const H = m.cfg.floor_height_m
  useLayoutEffect(() => {
    m.rooms.forEach((r, i) => {
      const b = m.boxes.get(r.id)!
      const show = floorShown(vis, r.floor) && vis.viewMode === 'exterior' ? 1 : 0
      setMatrix(ref.current, i, b.x, floorY(m, r.floor) + (H - SLAB) / 2, b.z, b.w * 0.985 * show, (H - SLAB - 0.15) * show, b.d * 0.985 * show)
      ref.current.setColorAt(i, _c.set('#7E8D8C'))
    })
    ref.current.instanceMatrix.needsUpdate = true
    if (ref.current.instanceColor) ref.current.instanceColor.needsUpdate = true
  }, [m, vis, H])
  const acc = useRef(1)
  useFrame((_, dt) => {
    acc.current += dt
    if (acc.current < 0.25) return
    acc.current = 0
    const tw = live.twin
    if (!tw || vis.viewMode !== 'exterior') return
    const e = tw.engine(live.state.view)
    const ctx: RoomColorCtx = { layer, exterior: true, pulse: 0, ...decisionSets() }
    for (let i = 0; i < m.rooms.length; i++) ref.current.setColorAt(i, roomColor(_c, tw, e, i, ctx))
    if (ref.current.instanceColor) ref.current.instanceColor.needsUpdate = true
  })
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, m.rooms.length]} renderOrder={1}>
      <boxGeometry />
      <meshBasicMaterial toneMapped={false} />
    </instancedMesh>
  )
}

/** Interior of one or more floors: coloured room floors (clickable), partitions with doors, service cores. */
export function FloorPlans({ m, floors, vis, layer, low, onRoom }: { m: BuildingModel; floors: number[]; vis: Visibility; layer: LayerId; low: boolean; onRoom: (id: string) => void }) {
  const tiles = useRef<THREE.InstancedMesh>(null!)
  const walls = useRef<THREE.InstancedMesh>(null!)
  const cores = useRef<THREE.InstancedMesh>(null!)
  const rooms = useMemo(() => floors.flatMap((f) => m.byFloor[f - 1] ?? []), [m, floors])
  const detail = vis.viewMode === 'floor' || vis.viewMode === 'room'
  const wallH = detail ? 2.6 : 1.1
  const wallCount = rooms.length * 4
  const [hover, setHover] = useState<number | null>(null)
  const hoverRef = useRef<number | null>(null)
  hoverRef.current = hover

  useLayoutEffect(() => {
    let w = 0
    rooms.forEach((r, i) => {
      const b = m.boxes.get(r.id)!
      const y = floorY(m, r.floor)
      setMatrix(tiles.current, i, b.x, y + 0.04, b.z, b.w, 0.08, b.d)
      tiles.current.setColorAt(i, _c.set('#E9EDE9'))
      const f = roomFrame(b)
      const yy = y + wallH / 2
      // side partitions (perpendicular to the facade)
      for (const s of [-1, 1]) {
        const x = f.cx + f.ax * (s * f.len) / 2
        const z = f.cz + f.az * (s * f.len) / 2
        setMatrix(walls.current, w++, x, yy, z, f.ax ? 0.1 : f.dep, wallH, f.ax ? f.dep : 0.1)
      }
      // corridor wall with a 1 m door opening
      const seg = Math.max(0.1, (f.len - 1.0) / 2)
      for (const s of [-1, 1]) {
        const u = s * (0.5 + seg / 2)
        const x = f.cx + f.ax * u + f.ix * (f.dep / 2)
        const z = f.cz + f.az * u + f.iz * (f.dep / 2)
        setMatrix(walls.current, w++, x, yy, z, f.ax ? seg : 0.1, wallH, f.ax ? 0.1 : seg)
      }
    })
    for (; w < wallCount; w++) setMatrix(walls.current, w, 0, -100, 0, 0, 0, 0)
    floors.forEach((f, k) => setMatrix(cores.current, k, 0, floorY(m, f) + (m.cfg.floor_height_m - SLAB) / 2, 0, m.fp.coreW, m.cfg.floor_height_m - SLAB, m.fp.coreD))
    tiles.current.instanceMatrix.needsUpdate = true
    walls.current.instanceMatrix.needsUpdate = true
    cores.current.instanceMatrix.needsUpdate = true
    if (tiles.current.instanceColor) tiles.current.instanceColor.needsUpdate = true
  }, [m, rooms, floors, wallH, wallCount])

  const acc = useRef(1)
  const t0 = useRef(0)
  useFrame((_, dt) => {
    t0.current += dt
    acc.current += dt
    if (acc.current < 0.2) return
    acc.current = 0
    const tw = live.twin
    if (!tw) return
    const e = tw.engine(live.state.view)
    const ctx: RoomColorCtx = { layer, exterior: false, pulse: 0.5 + 0.5 * Math.sin(t0.current * 3), ...decisionSets() }
    const sel = live.state.room
    rooms.forEach((r, k) => {
      const i = m.roomIndex.get(r.id)!
      roomColor(_c, tw, e, i, ctx)
      if (k === hoverRef.current || r.id === sel) _c.lerp(_hover, 0.35)
      tiles.current.setColorAt(k, _c)
    })
    if (tiles.current.instanceColor) tiles.current.instanceColor.needsUpdate = true
  })

  const pick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation()
    if (e.instanceId !== undefined) onRoom(rooms[e.instanceId].id)
  }
  return (
    <group>
      <instancedMesh
        ref={tiles}
        args={[undefined, undefined, Math.max(1, rooms.length)]}
        receiveShadow={!low}
        onClick={pick}
        onPointerMove={(e) => {
          e.stopPropagation()
          if (e.instanceId !== hoverRef.current) setHover(e.instanceId ?? null)
        }}
        onPointerOut={() => setHover(null)}
      >
        <boxGeometry />
        <meshStandardMaterial roughness={0.85} />
      </instancedMesh>
      <instancedMesh ref={walls} args={[undefined, undefined, Math.max(1, wallCount)]} castShadow={!low && detail} receiveShadow={!low}>
        <boxGeometry />
        <meshStandardMaterial color="#F8F7F3" roughness={0.9} />
      </instancedMesh>
      <instancedMesh ref={cores} args={[undefined, undefined, Math.max(1, floors.length)]} castShadow={!low}>
        <boxGeometry />
        <meshStandardMaterial color="#D9D6CE" roughness={0.8} />
      </instancedMesh>
      {hover !== null && rooms[hover] && <RoomOutline m={m} id={rooms[hover].id} color="#69776F" />}
    </group>
  )
}

export function RoomOutline({ m, id, color = '#176B49' }: { m: BuildingModel; id: string; color?: string }) {
  const r = m.rooms[m.roomIndex.get(id) ?? -1]
  const geo = useMemo(() => {
    if (!r) return null
    const b = m.boxes.get(r.id)!
    return { g: new THREE.EdgesGeometry(new THREE.BoxGeometry(b.w + 0.08, m.cfg.floor_height_m - SLAB, b.d + 0.08)), b }
  }, [m, r])
  if (!r || !geo) return null
  return (
    <lineSegments geometry={geo.g} position={[geo.b.x, floorY(m, r.floor) + (m.cfg.floor_height_m - SLAB) / 2, geo.b.z]} renderOrder={5}>
      <lineBasicMaterial color={color} linewidth={2} depthTest={false} transparent opacity={0.95} />
    </lineSegments>
  )
}

// ---------------------------------------------------------------- furniture (one floor, instanced)
const FURN_PARTS: { key: keyof Omit<Furniture, 'seats'>; h: number; color: string; y: number }[] = [
  { key: 'desks', h: 0.06, y: 0.74, color: '#E9E3D6' },
  { key: 'chairs', h: 0.5, y: 0.25, color: '#3E4B47' },
  { key: 'monitors', h: 0.36, y: 0.98, color: '#20292A' },
  { key: 'tables', h: 0.06, y: 0.74, color: '#D7CDB9' },
  { key: 'cabinets', h: 1.9, y: 0.95, color: '#C3CBC7' },
  { key: 'sofas', h: 0.45, y: 0.23, color: '#8FA79B' },
]

export function FloorFurniture({ m, floor, low }: { m: BuildingModel; floor: number; low: boolean }) {
  const rooms = m.byFloor[floor - 1] ?? []
  const furn = useMemo(() => rooms.map((r) => furnish(r, roomFrame(m.boxes.get(r.id)!))), [m, rooms])
  const all = useMemo(() => {
    const o: Record<string, Item[]> = {}
    for (const p of FURN_PARTS) o[p.key] = furn.flatMap((f) => f[p.key])
    return o
  }, [furn])
  const refs = useRef<Record<string, THREE.InstancedMesh | null>>({})
  const lights = useRef<THREE.InstancedMesh>(null!)
  const cassettes = useRef<THREE.InstancedMesh>(null!)
  const y = floorY(m, floor)
  const ceil = y + m.cfg.floor_height_m - SLAB - 0.12
  useLayoutEffect(() => {
    for (const p of FURN_PARTS) {
      const mesh = refs.current[p.key]
      if (!mesh) continue
      all[p.key].forEach((it, i) => setMatrix(mesh, i, it.x, y + p.y, it.z, it.sx, p.h, it.sz, it.rot))
      mesh.instanceMatrix.needsUpdate = true
    }
    rooms.forEach((r, i) => {
      const b = m.boxes.get(r.id)!
      setMatrix(lights.current, i, b.x, ceil, b.z, Math.min(b.w * 0.6, 3.2), 0.05, Math.min(b.d * 0.35, 1.2))
      const f = roomFrame(b)
      const [cx, cz] = [f.cx + f.ix * (f.dep * 0.2), f.cz + f.iz * (f.dep * 0.2)]
      setMatrix(cassettes.current, i, cx, ceil - 0.05, cz, 0.85, 0.18, 0.85)
    })
    lights.current.instanceMatrix.needsUpdate = true
    cassettes.current.instanceMatrix.needsUpdate = true
  }, [all, rooms, m, y, ceil])

  const acc = useRef(1)
  useFrame((_, dt) => {
    acc.current += dt
    if (acc.current < 0.25) return
    acc.current = 0
    const tw = live.twin
    if (!tw) return
    const e = tw.engine(live.state.view)
    rooms.forEach((r, k) => {
      const i = m.roomIndex.get(r.id)!
      lights.current.setColorAt(k, _c.set(e.lights[i] ? '#FFF6DC' : '#C9CFCB'))
      const heat = e.heat[i] > 0.05
      const cool = e.cool[i] > 0.05
      cassettes.current.setColorAt(k, _c.set(heat && cool ? '#D89A38' : cool ? '#7FB0E0' : heat ? '#E8A46A' : '#EEF0EE'))
    })
    if (lights.current.instanceColor) lights.current.instanceColor.needsUpdate = true
    if (cassettes.current.instanceColor) cassettes.current.instanceColor.needsUpdate = true
  })
  return (
    <group>
      {FURN_PARTS.map((p) => (
        <instancedMesh key={p.key} ref={(el) => void (refs.current[p.key] = el)} args={[undefined, undefined, Math.max(1, all[p.key].length)]} castShadow={!low && p.key !== 'monitors'} visible={all[p.key].length > 0}>
          <boxGeometry />
          <meshStandardMaterial color={p.color} roughness={0.7} />
        </instancedMesh>
      ))}
      <instancedMesh ref={lights} args={[undefined, undefined, Math.max(1, rooms.length)]}>
        <boxGeometry />
        <meshBasicMaterial toneMapped={false} />
      </instancedMesh>
      <instancedMesh ref={cassettes} args={[undefined, undefined, Math.max(1, rooms.length)]}>
        <boxGeometry />
        <meshStandardMaterial roughness={0.5} />
      </instancedMesh>
    </group>
  )
}

// ---------------------------------------------------------------- representative people (one floor)
interface Slot {
  room: number // model room index
  seat: [number, number]
  door: [number, number]
  x: number
  z: number
  state: 0 | 1 | 2 | 3 // 0 hidden, 1 walking in, 2 seated, 3 walking out
  tone: number
}
const TONES = ['#2F3B45', '#5B6770', '#E8E4DA', '#3F5E58', '#7A5C4C', '#2B4A6F']

export function FloorPeople({ m, floor, low }: { m: BuildingModel; floor: number; low: boolean }) {
  const rooms = m.byFloor[floor - 1] ?? []
  const slots = useMemo(() => {
    const out: Slot[] = []
    rooms.forEach((r) => {
      const b = m.boxes.get(r.id)!
      const f = roomFrame(b)
      const fu = furnish(r, f)
      const d = door(f)
      fu.seats.slice(0, 40).forEach((s, k) => out.push({ room: m.roomIndex.get(r.id)!, seat: s, door: d, x: d[0], z: d[1], state: 0, tone: (k * 7 + r.id.length) % TONES.length }))
    })
    return out.slice(0, low ? 160 : 420)
  }, [m, rooms, low])
  const body = useRef<THREE.InstancedMesh>(null!)
  const head = useRef<THREE.InstancedMesh>(null!)
  const y = floorY(m, floor)
  useLayoutEffect(() => {
    slots.forEach((s, i) => body.current.setColorAt(i, _c.set(TONES[s.tone])))
    if (body.current.instanceColor) body.current.instanceColor.needsUpdate = true
  }, [slots])
  useFrame((_, dtRaw) => {
    const tw = live.twin
    if (!tw) return
    const dt = Math.min(dtRaw, 0.1)
    // fill seats room by room up to the simulated occupancy (the full number stays in the simulation)
    const want = new Map<number, number>()
    for (const s of slots) if (!want.has(s.room)) want.set(s.room, Math.round(tw.occ[s.room]))
    const used = new Map<number, number>()
    slots.forEach((s, i) => {
      const k = used.get(s.room) ?? 0
      used.set(s.room, k + 1)
      const shouldSit = k < (want.get(s.room) ?? 0)
      if (shouldSit && (s.state === 0 || s.state === 3)) s.state = 1
      if (!shouldSit && (s.state === 1 || s.state === 2)) s.state = 3
      if (s.state === 1 || s.state === 3) {
        const [tx, tz] = s.state === 1 ? s.seat : s.door
        const dx = tx - s.x
        const dz = tz - s.z
        const dist = Math.hypot(dx, dz)
        const step = 1.5 * dt
        if (dist <= step) {
          s.x = tx
          s.z = tz
          s.state = s.state === 1 ? 2 : 0
        } else {
          s.x += (dx / dist) * step
          s.z += (dz / dist) * step
        }
      }
      const vis = s.state === 0 ? 0 : 1
      const seated = s.state === 2
      const h = seated ? 0.95 : 1.25
      setMatrix(body.current, i, s.x, y + (seated ? 0.45 : 0.62), s.z, 0.36 * vis, h * vis, 0.26 * vis)
      setMatrix(head.current, i, s.x, y + (seated ? 1.2 : 1.47), s.z, 0.21 * vis, 0.24 * vis, 0.21 * vis)
    })
    body.current.instanceMatrix.needsUpdate = true
    head.current.instanceMatrix.needsUpdate = true
  })
  return (
    <group>
      <instancedMesh ref={body} args={[undefined, undefined, Math.max(1, slots.length)]} castShadow={!low}>
        <capsuleGeometry args={[0.5, 0.6, 3, 8]} />
        <meshStandardMaterial roughness={0.8} />
      </instancedMesh>
      <instancedMesh ref={head} args={[undefined, undefined, Math.max(1, slots.length)]}>
        <sphereGeometry args={[0.5, 10, 8]} />
        <meshStandardMaterial color="#D8B79A" roughness={0.8} />
      </instancedMesh>
    </group>
  )
}

/** Small reservation markers above meeting rooms of the detailed floor that have a booking today. */
/** Calendar badge texture (drawn once; sprites avoid DOM overlays that race with the WebGL reconciler on unmount). */
let _calTex: THREE.CanvasTexture | null = null
function calendarTexture() {
  if (_calTex) return _calTex
  const c = document.createElement('canvas')
  c.width = c.height = 128
  const g = c.getContext('2d')!
  g.fillStyle = '#4388CE'
  g.beginPath()
  g.arc(64, 64, 60, 0, Math.PI * 2)
  g.fill()
  g.strokeStyle = '#FFFFFF'
  g.lineWidth = 7
  g.lineJoin = 'round'
  g.strokeRect(38, 42, 52, 46)
  g.beginPath()
  g.moveTo(38, 56)
  g.lineTo(90, 56)
  g.moveTo(50, 34)
  g.lineTo(50, 46)
  g.moveTo(78, 34)
  g.lineTo(78, 46)
  g.stroke()
  _calTex = new THREE.CanvasTexture(c)
  _calTex.colorSpace = THREE.SRGBColorSpace
  return _calTex
}

export function ReservationMarkers({ m, floor }: { m: BuildingModel; floor: number }) {
  useLive((s) => s.version) // markers follow the simulated day and the reservation list
  const tw = live.twin
  if (!tw) return null
  const day = Math.floor(tw.t / 86400000) * 86400000
  const ids = new Set(tw.allReservations(day, tw.day.type).filter((r) => r.endTime > tw.t).map((r) => r.roomId))
  const rooms = (m.byFloor[floor - 1] ?? []).filter((r) => ids.has(r.id)).slice(0, 8)
  const tex = calendarTexture()
  return (
    <>
      {rooms.map((r) => {
        const b = m.boxes.get(r.id)!
        return (
          <sprite key={r.id} position={[b.x, floorY(m, floor) + m.cfg.floor_height_m + 0.4, b.z]} scale={[1.1, 1.1, 1]} renderOrder={10}>
            <spriteMaterial map={tex} depthTest={false} transparent toneMapped={false} />
          </sprite>
        )
      })}
    </>
  )
}
