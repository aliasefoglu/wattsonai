import { useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import type { BuildingModel } from '../simulation/building'
import { live } from '../simulation/simulationStore'
import { furnish, local } from '../scene/geom'
import { DOOR_W, FLOOR_TOP, type FloorWorld } from './world'
import { doorState, ex, useExplore } from './exploreStore'
import { Human, type Pose, type Rig } from './humans'
import { QUALITY } from './Lighting'

/**
 * Employees of the CURRENT floor as rigged, animated people.
 * The number of people in every room follows the SIMULATED occupancy of the twin (never a measurement): when a
 * room fills up, people come from the lifts along the corridor ring, open the door, walk in and sit down; when it
 * empties they leave the same way. Only the people nearest to the visitor are drawn with detailed figures.
 */

type P2 = [number, number]
interface Slot {
  room: number
  roomId: string
  path: P2[] // lift -> ... -> seat
  len: number[] // cumulative arc length
  face: number
  door: number // arc length at which the door is passed
  state: 0 | 1 | 2 | 3 // absent, entering, seated, leaving
  s: number
  delay: number
  speed: number
  sit: boolean
}

const hash = (k: number) => {
  const x = Math.sin(k * 127.1 + 311.7) * 43758.5453
  return x - Math.floor(x)
}

function ringOf(m: BuildingModel) {
  const { W, D, coreW, coreD, band } = m.fp
  const cx = (coreW / 2 + W / 2 - band) / 2
  const cz = (coreD / 2 + D / 2 - band) / 2
  const c: P2[] = [
    [cx, cz],
    [cx, -cz],
    [-cx, -cz],
    [-cx, cz],
  ]
  const len = c.map((p, k) => Math.hypot(c[(k + 1) % 4][0] - p[0], c[(k + 1) % 4][1] - p[1]))
  const cum = [0, len[0], len[0] + len[1], len[0] + len[1] + len[2]]
  const per = cum[3] + len[3]
  const proj = (x: number, z: number) => {
    let best = { d: Infinity, s: 0, p: [0, 0] as P2 }
    for (let k = 0; k < 4; k++) {
      const a = c[k]
      const b = c[(k + 1) % 4]
      const ux = (b[0] - a[0]) / len[k]
      const uz = (b[1] - a[1]) / len[k]
      const t = Math.max(0, Math.min(len[k], (x - a[0]) * ux + (z - a[1]) * uz))
      const p: P2 = [a[0] + ux * t, a[1] + uz * t]
      const d = Math.hypot(x - p[0], z - p[1])
      if (d < best.d) best = { d, s: cum[k] + t, p }
    }
    return best
  }
  /** Corner points along the ring from ring position s0 to s1 (the shorter way). */
  const route = (s0: number, s1: number): P2[] => {
    const fwd = (((s1 - s0) % per) + per) % per
    const dir = fwd <= per / 2 ? 1 : -1
    const span = dir > 0 ? fwd : per - fwd
    const hits: { d: number; p: P2 }[] = []
    for (let k = 0; k < 4; k++) {
      const d = ((((dir > 0 ? cum[k] - s0 : s0 - cum[k]) % per) + per) % per)
      if (d > 0.01 && d < span - 0.01) hits.push({ d, p: c[k] })
    }
    return hits.sort((a, b) => a.d - b.d).map((h) => h.p)
  }
  return { proj, route }
}

function buildSlots(m: BuildingModel, w: FloorWorld): Slot[] {
  const ring = ringOf(m)
  const lifts: P2[] = w.elevators.length ? w.elevators.map((e) => [e.x, e.z + 0.9] as P2) : [[0, m.fp.coreD / 2 + 0.9]]
  const out: Slot[] = []
  let n = 0
  for (const r of w.rooms) {
    if (w.lobby && r.spec.id === w.lobby.roomId) continue
    const d = w.doors.find((x) => x.roomId === r.spec.id)
    if (!d) continue
    const fu = furnish(r.spec, r.frame)
    const seats: { p: P2; face: number; sit: boolean }[] = []
    if (r.spec.type === 'office')
      fu.chairs.forEach((ch, k) => {
        const dk = fu.desks[k]
        seats.push({ p: [ch.x, ch.z], face: dk ? Math.atan2(dk.x - ch.x, dk.z - ch.z) : ch.rot, sit: true })
      })
    else if (r.spec.type === 'meeting') {
      const t = fu.tables[0]
      fu.chairs.forEach((ch) => seats.push({ p: [ch.x, ch.z], face: t ? Math.atan2(t.x - ch.x, t.z - ch.z) : 0, sit: true }))
    } else if (r.spec.type === 'common')
      fu.seats.forEach((s) => {
        const [cx, cz] = local(r.frame, 0, 0)
        seats.push({ p: s, face: Math.atan2(cx - s[0], cz - s[1]), sit: true })
      })
    else {
      // technical rooms: a technician standing at the cabinets
      const [x, z] = local(r.frame, 0, -r.frame.dep / 2 + 1.4)
      const [tx, tz] = local(r.frame, 0, -r.frame.dep / 2)
      seats.push({ p: [x, z], face: Math.atan2(tx - x, tz - z), sit: false })
    }
    const doorC: P2 = [d.hinge[0] + d.along[0] * (DOOR_W / 2), d.hinge[1] + d.along[1] * (DOOR_W / 2)]
    const inside: P2 = [doorC[0] + d.inward[0] * 0.9, doorC[1] + d.inward[1] * 0.9]
    seats.slice(0, 24).forEach((seat, k) => {
      const lift = lifts[(n + k) % lifts.length]
      const a = ring.proj(lift[0], lift[1])
      const b = ring.proj(d.front[0], d.front[1])
      // approach the seat from the aisle side (behind the chair) to stay clear of the desk
      const back: P2 = [seat.p[0] - Math.sin(seat.face) * 0.55, seat.p[1] - Math.cos(seat.face) * 0.55]
      const path: P2[] = [lift, a.p, ...ring.route(a.s, b.s), b.p, d.front, doorC, inside, back, seat.p]
      const len = [0]
      for (let i = 1; i < path.length; i++) len.push(len[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]))
      const doorIdx = path.indexOf(doorC)
      out.push({ room: m.roomIndex.get(r.spec.id)!, roomId: r.spec.id, path, len, face: seat.face, door: len[doorIdx], state: 0, s: 0, delay: hash(n * 13 + k) * 25, speed: 1.15 + hash(n + k * 7) * 0.35, sit: seat.sit })
    })
    n++
  }
  return out
}

function pointAt(sl: Slot, s: number): [number, number, number] {
  const L = sl.len
  let i = 1
  while (i < L.length - 1 && L[i] < s) i++
  const a = sl.path[i - 1]
  const b = sl.path[i]
  const seg = L[i] - L[i - 1] || 1e-6
  const t = Math.max(0, Math.min(1, (s - L[i - 1]) / seg))
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, Math.atan2(b[0] - a[0], b[1] - a[1])]
}

const HEIGHTS = [1.66, 1.74, 1.7, 1.78, 1.62, 1.72, 1.68, 1.76]

export function People({ m, w, rig }: { m: BuildingModel; w: FloorWorld; rig: Rig }) {
  const quality = useExplore((u) => u.quality)
  const N = QUALITY[quality].people
  const slots = useMemo(() => buildSlots(m, w), [m, w])
  const poses = useMemo<Pose[]>(() => Array.from({ length: N + 2 }, () => ({ x: 0, y: 0, z: 0, rot: 0, gait: 'idle', speed: 0, visible: false })), [N])
  const assigned = useRef<(Slot | null)[]>([])
  const acc = useRef(1)
  const lobby = w.lobby
  useFrame((_, raw) => {
    const dt = Math.min(raw, 0.1)
    const tw = live.twin
    if (!tw) return
    const want = new Map<number, number>()
    const used = new Map<number, number>()
    for (const sl of slots) {
      if (!want.has(sl.room)) want.set(sl.room, Math.round(tw.occ[sl.room]))
      const k = used.get(sl.room) ?? 0
      used.set(sl.room, k + 1)
      const should = k < (want.get(sl.room) ?? 0)
      if (should && (sl.state === 0 || sl.state === 3)) {
        if (sl.state === 0) sl.s = -sl.delay * sl.speed // staggered arrivals
        sl.state = 1
      }
      if (!should && (sl.state === 1 || sl.state === 2)) sl.state = 3
      const total = sl.len[sl.len.length - 1]
      const before = sl.s
      if (sl.state === 1) {
        sl.s += sl.speed * dt
        if (sl.s >= total) {
          sl.s = total
          sl.state = 2
        }
      } else if (sl.state === 3) {
        sl.s -= sl.speed * dt
        if (sl.s <= 0) {
          sl.s = 0
          sl.state = 0
        }
      }
      // people open the door they walk through (it then stays open, and so does its collision state)
      if ((sl.state === 1 || sl.state === 3) && (before - sl.door) * (sl.s - sl.door) <= 0 && Math.abs(sl.s - sl.door) < 2) {
        const ds = doorState(w.floor, sl.roomId)
        if (!ds.open) ds.open = true
      }
      // open the door a little before reaching it
      if ((sl.state === 1 && sl.door - sl.s < 1.6 && sl.door - sl.s > 0) || (sl.state === 3 && sl.s - sl.door < 1.6 && sl.s - sl.door > 0)) {
        const ds = doorState(w.floor, sl.roomId)
        if (!ds.open) ds.open = true
      }
    }
    // pick the nearest present people for the detailed figures (re-evaluated twice a second, sticky)
    acc.current += dt
    const p = ex.player
    if (acc.current > 0.5) {
      acc.current = 0
      const cand = slots
        .filter((sl) => sl.state !== 0 && sl.s >= 0)
        .map((sl) => {
          const [x, z] = pointAt(sl, sl.s)
          return { sl, d: (x - p.x) ** 2 + (z - p.z) ** 2 }
        })
        .filter((c) => c.d < 26 * 26)
        .sort((a, b) => a.d - b.d)
        .slice(0, N)
        .map((c) => c.sl)
      const keep = assigned.current.map((a) => (a && cand.includes(a) ? a : null))
      const free = cand.filter((c) => !keep.includes(c))
      for (let i = 0; i < N; i++) if (!keep[i]) keep[i] = free.shift() ?? null
      assigned.current = keep
    }
    for (let i = 0; i < N; i++) {
      const sl = assigned.current[i]
      const pose = poses[i]
      if (!sl || sl.state === 0 || sl.s < 0) {
        pose.visible = false
        continue
      }
      const [x, z, heading] = pointAt(sl, sl.s)
      pose.visible = true
      // clothing by role: technicians in plant / server rooms, operators in the BMS room wear business clothes
      const rt = m.rooms[sl.room]
      pose.skin = rt.type === 'technical' ? 4 : (i % 3) + 1
      pose.x = x
      pose.z = z
      pose.y = w.y + FLOOR_TOP
      if (sl.state === 2) {
        pose.gait = sl.sit ? 'sit' : 'idle'
        pose.rot = sl.face
        pose.speed = 0
      } else {
        pose.gait = 'walk'
        pose.speed = sl.speed
        pose.rot = sl.state === 3 ? heading + Math.PI : heading
      }
    }
    // receptionist (ground floor): behind the desk while the lobby is in use in the simulation
    const rp = poses[N]
    if (lobby) {
      const li = m.roomIndex.get(lobby.roomId)!
      rp.visible = tw.occ[li] >= 0.5
      rp.x = lobby.reception.x
      rp.z = lobby.reception.z
      rp.y = w.y + FLOOR_TOP
      rp.rot = 0
      rp.gait = 'idle'
      rp.skin = 1
      // security officer at the main entrance (building security is staffed around the clock)
      const sg = poses[N + 1]
      sg.visible = true
      sg.x = 2.4
      sg.z = lobby.z1 - 1.6
      sg.y = w.y + FLOOR_TOP
      sg.rot = 0
      sg.gait = 'idle'
      sg.skin = 5
    } else {
      rp.visible = false
      poses[N + 1].visible = false
    }
  })
  return (
    <>
      {poses.map((pose, i) => (
        <Human key={`${N}-${i}`} rig={rig} pose={pose} variant={(i % 3) + 1} height={HEIGHTS[i % HEIGHTS.length]} phase={i * 1.7} shadow={i < 6} />
      ))}
    </>
  )
}
