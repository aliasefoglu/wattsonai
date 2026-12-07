import type { BuildingModel } from '../simulation/building'
import type { RoomSpec } from '../simulation/types'
import { floorY, furnish, local, roomFrame, type RoomFrame } from '../scene/geom'
import { lobbyLayout, type LobbyLayout } from './lobbyLayout'
import { siteLayout, siteObstacles } from '../scene/siteLayout'

/**
 * Walkable world of one floor, derived from the SAME modelled floor plan as the 3D twin (room boxes, frames and
 * furniture), so what is drawn and what collides are always identical. Units: metres; 2D collision in the x/z plane.
 */

export interface AABB {
  x0: number
  z0: number
  x1: number
  z1: number
  /** visual height of the obstacle (walls: full storey; furniture: its own height — not drawn from here) */
  kind: 'wall' | 'glass' | 'facade' | 'core' | 'furniture' | 'site' | 'fixture'
}

/** Interactive object in the walk-through, bound to a device of the shared registry (same id everywhere). */
export interface Spot {
  kind: 'switch' | 'blinds' | 'pc' | 'display' | 'bms' | 'outdoor' | 'corridor' | 'panelboard'
  deviceId: string
  roomId?: string
  pos: [number, number]
  /** facing direction of the object (towards the person using it) */
  normal: [number, number]
  /** height of the object above the floor */
  h: number
}

export interface DoorSpec {
  roomId: string
  hinge: [number, number]
  /** unit vector along the wall (closed leaf direction) */
  along: [number, number]
  /** unit vector into the room (open leaf direction) */
  inward: [number, number]
  width: number
  /** point in the corridor in front of the door (for spawning / approach) */
  front: [number, number]
}

export interface ThermostatSpec {
  roomId: string
  pos: [number, number]
  /** wall normal pointing into the room (the side it is read from) */
  normal: [number, number]
}

export interface ElevatorSpec {
  id: string
  /** centre of the landing door on the core face */
  x: number
  z: number
  doorWidth: number
  /** cab footprint (inside the core) */
  cab: AABB
  callButton: [number, number]
}

export interface FloorWorld {
  floor: number
  y: number
  ceiling: number
  statics: AABB[]
  doors: DoorSpec[]
  thermostats: ThermostatSpec[]
  elevators: ElevatorSpec[]
  rooms: { spec: RoomSpec; frame: RoomFrame; box: AABB }[]
  spawn: { x: number; z: number; yaw: number }
  /** entrance lobby (ground floor only) */
  lobby: LobbyLayout | null
  /** interactive device objects of this floor */
  spots: Spot[]
  /** ground floor: walkable campus around the building (radius) and the entrance door opening (x range at the front facade) */
  outdoor: { walkR: number; door: [number, number]; z: number } | null
}

export const WALL_T = 0.12
export const DOOR_W = 0.95
export const FLOOR_TOP = 0.08

function box(cx: number, cz: number, sx: number, sz: number, kind: AABB['kind']): AABB {
  return { x0: cx - sx / 2, z0: cz - sz / 2, x1: cx + sx / 2, z1: cz + sz / 2, kind }
}

/** Box of a wall segment given in the room's local frame (u along the facade, v towards the corridor). */
function wallLocal(f: RoomFrame, u: number, v: number, lenU: number, lenV: number, kind: AABB['kind'] = 'wall'): AABB {
  const [x, z] = local(f, u, v)
  const sx = f.ax ? lenU : lenV
  const sz = f.ax ? lenV : lenU
  return box(x, z, sx, sz, kind)
}

export function elevatorLayout(m: BuildingModel): ElevatorSpec[] {
  const { coreW, coreD } = m.fp
  const n = coreW > 9 ? 2 : 1
  const zFace = coreD / 2
  const cabD = Math.min(1.9, coreD * 0.45)
  const xs = n === 2 ? [-1.35, 1.35] : [0]
  return xs.map((x, k) => ({
    id: `EL-${k + 1}`,
    x,
    z: zFace,
    doorWidth: 1.1,
    cab: { x0: x - 0.85, x1: x + 0.85, z0: zFace - cabD, z1: zFace, kind: 'core' },
    callButton: [x + (k === 0 ? -1.05 : 1.05), zFace + 0.03],
  }))
}

export function buildWorld(m: BuildingModel, floor: number): FloorWorld {
  const { W, D, coreW, coreD } = m.fp
  const y = floorY(m, floor)
  const statics: AABB[] = []
  const doors: DoorSpec[] = []
  const thermostats: ThermostatSpec[] = []
  const rooms: FloorWorld['rooms'] = []
  const spots: Spot[] = []

  const lobby = floor === 1 ? lobbyLayout(m) : null
  const site = floor === 1 && lobby ? siteLayout(m) : null
  // facade (glass curtain wall) — the building envelope; the ground floor has the main entrance opening
  const ft = 0.25
  if (site) {
    const [a, b] = site.entrance.door
    const zf = D / 2 + ft / 2
    statics.push({ x0: -W / 2 - ft, x1: a, z0: zf - ft / 2, z1: zf + ft / 2, kind: 'facade' }, { x0: b, x1: W / 2 + ft, z0: zf - ft / 2, z1: zf + ft / 2, kind: 'facade' })
    for (const o of siteObstacles(m)) statics.push(box(o.x, o.z, o.sx, o.sz, 'site'))
    spots.push({ kind: 'outdoor', deviceId: 'EXT-ENT', pos: [site.panel.x, site.panel.z + 0.18], normal: [0, 1], h: 1.05 })
  } else statics.push(box(0, D / 2 + ft / 2, W + 2 * ft, ft, 'facade'))
  statics.push(box(0, -D / 2 - ft / 2, W + 2 * ft, ft, 'facade'))
  statics.push(box(W / 2 + ft / 2, 0, ft, D, 'facade'), box(-W / 2 - ft / 2, 0, ft, D, 'facade'))
  if (lobby) {
    for (const it of lobby.items) {
      const turned = Math.abs(Math.sin(it.rot)) > 0.5
      statics.push(box(it.x, it.z, turned ? it.sz : it.sx, turned ? it.sx : it.sz, it.kind === 'column' ? 'core' : 'furniture'))
    }
  }
  // rooms: side partitions, corridor wall with a door opening (glass for meeting rooms), door leaf, thermostat, furniture
  for (const r of m.byFloor[floor - 1] ?? []) {
    const b = m.boxes.get(r.id)!
    const f = roomFrame(b)
    rooms.push({ spec: r, frame: f, box: box(b.x, b.z, b.w, b.d, 'wall') })
    if (lobby && r.id === lobby.roomId) {
      const col = lobby.items.find((it) => it.kind === 'column')
      if (col) thermostats.push({ roomId: r.id, pos: [col.x, col.z + col.sz / 2 + 0.02], normal: [0, 1] })
      const other = lobby.items.filter((it) => it.kind === 'column')[1]
      if (other) spots.push({ kind: 'switch', deviceId: `LT-${r.id}`, roomId: r.id, pos: [other.x, other.z + other.sz / 2 + 0.02], normal: [0, 1], h: 1.15 })
      continue
    }
    for (const s of [-1, 1]) statics.push(wallLocal(f, (s * f.len) / 2, 0, WALL_T, f.dep))
    // rooms narrower than a door (tiny modelled stores) are closed service rooms: solid corridor wall, no door
    if (f.len < DOOR_W + 0.45) {
      statics.push(wallLocal(f, 0, f.dep / 2, f.len, WALL_T))
      continue
    }
    const seg = Math.max(0.05, (f.len - DOOR_W - 0.1) / 2)
    const front: AABB['kind'] = r.type === 'meeting' ? 'glass' : 'wall'
    for (const s of [-1, 1]) statics.push(wallLocal(f, s * (DOOR_W / 2 + 0.05 + seg / 2), f.dep / 2, seg, WALL_T, front))
    const hinge = local(f, -DOOR_W / 2, f.dep / 2)
    doors.push({
      roomId: r.id,
      hinge,
      along: [f.ax, f.az],
      inward: [-f.ix, -f.iz],
      width: DOOR_W,
      front: local(f, 0, f.dep / 2 + 0.9),
    })
    // thermostat on the inside face of the corridor wall, beside the door
    if (r.type !== 'technical' || r.archetype === 'server') {
      const u = Math.min(f.len / 2 - 0.35, DOOR_W / 2 + 0.45)
      thermostats.push({ roomId: r.id, pos: local(f, u, f.dep / 2 - WALL_T / 2 - 0.02), normal: [-f.ix, -f.iz] })
    }
    const furn = furnish(r, f)
    // interactive devices: light switch beside the door (latch side), blinds at the window, computers, display, BMS console
    const nIn: [number, number] = [-f.ix, -f.iz] // from the corridor wall into the room
    const nOut: [number, number] = [f.ix, f.iz] // from the facade into the room
    if (!r.essential && r.type !== 'technical') {
      // latch side of the door (the open leaf rests against the hinge side), just before the thermostat
      const u = Math.min(f.len / 2 - 0.2, DOOR_W / 2 + 0.17)
      spots.push({ kind: 'switch', deviceId: `LT-${r.id}`, roomId: r.id, pos: local(f, u, f.dep / 2 - WALL_T / 2 - 0.02), normal: nIn, h: 1.1 })
    }
    if (r.type !== 'technical' && r.facadeM2 > 0 && f.len > 0.9) spots.push({ kind: 'blinds', deviceId: `BL-${r.id}`, roomId: r.id, pos: local(f, 0, -f.dep / 2 + 0.2), normal: nOut, h: 1.3 })
    if ((r.type === 'office' || (r.type === 'common' && !r.essential)) && furn.desks.length) {
      const d = furn.desks[furn.desks.length - 1]
      spots.push({ kind: 'pc', deviceId: `PC-${r.id}`, roomId: r.id, pos: [d.x, d.z], normal: nIn, h: 1.0 })
    }
    if (r.type === 'meeting') spots.push({ kind: 'display', deviceId: `DS-${r.id}`, roomId: r.id, pos: local(f, -f.len / 2 + 0.1, 0), normal: [f.ax, f.az], h: 1.45 })
    if (r.bms && furn.desks.length) {
      const d = furn.desks[furn.desks.length > 1 ? Math.floor(furn.desks.length / 2) : 0]
      // operators sit on the corridor side of the console, looking at the video wall
      spots.push({ kind: 'bms', deviceId: 'BMS', roomId: r.id, pos: [d.x, d.z], normal: nOut, h: 1.0 })
    }
    for (const it of furn.walls) statics.push(box(it.x, it.z, Math.abs(Math.sin(it.rot)) > 0.5 ? it.sz : it.sx, Math.abs(Math.sin(it.rot)) > 0.5 ? it.sx : it.sz, 'fixture'))
    for (const it of [...furn.desks, ...furn.tables, ...furn.cabinets, ...furn.sofas]) {
      const turned = Math.abs(Math.sin(it.rot)) > 0.5
      statics.push(box(it.x, it.z, turned ? it.sz : it.sx, turned ? it.sx : it.sz, 'furniture'))
    }
  }

  // service core with the elevator cabs cut out of its front face
  const els = elevatorLayout(m)
  const cabD = els[0] ? els[0].cab.z1 - els[0].cab.z0 : 0
  statics.push(box(0, (-coreD / 2 + (coreD / 2 - cabD)) / 2, coreW, coreD - cabD, 'core'))
  const cuts = els.map((e) => [e.cab.x0 - 0.1, e.cab.x1 + 0.1] as [number, number]).sort((a, b) => a[0] - b[0])
  let x = -coreW / 2
  for (const [a, bb] of [...cuts, [coreW / 2, coreW / 2] as [number, number]]) {
    if (a > x + 0.01) statics.push({ x0: x, x1: a, z0: coreD / 2 - cabD, z1: coreD / 2, kind: 'core' })
    x = Math.max(x, bb)
  }
  // thin cab side walls (inside the cut, so the cab is a closed box apart from its door)
  for (const e of els) {
    statics.push({ x0: e.cab.x0 - 0.1, x1: e.cab.x0, z0: e.cab.z0, z1: e.cab.z1, kind: 'core' })
    statics.push({ x0: e.cab.x1, x1: e.cab.x1 + 0.1, z0: e.cab.z0, z1: e.cab.z1, kind: 'core' })
    statics.push({ x0: e.cab.x0, x1: e.cab.x1, z0: e.cab.z0 - 0.1, z1: e.cab.z0, kind: 'core' })
  }

  // core face: corridor lighting panel and the floor's electrical distribution board (inspect only)
  const lx = els.length ? Math.min(...els.map((e) => e.x)) - 2.4 : -2
  spots.push({ kind: 'corridor', deviceId: `LT-F${String(floor).padStart(2, '0')}-COR`, pos: [lx, coreD / 2 + 0.03], normal: [0, 1], h: 1.2 })
  spots.push({ kind: 'panelboard', deviceId: `DB-${String(floor).padStart(2, '0')}`, pos: [-coreW / 2 - 0.03, 0], normal: [-1, 0], h: 1.1 })
  // spawn: at the main entrance of the lobby (ground floor), otherwise in the front corridor beside the lifts
  const corridorMid = (coreD / 2 + (D / 2 - m.fp.band)) / 2
  return {
    floor,
    y,
    ceiling: m.cfg.floor_height_m - 0.45,
    statics,
    doors,
    thermostats,
    elevators: els,
    rooms,
    spawn: site ? { x: 0, z: site.entrance.z0 + 10.5, yaw: 0 } : lobby ? { x: 0.6, z: lobby.z1 - 3.4, yaw: 0.12 } : { x: -Math.min(4, coreW / 2), z: corridorMid, yaw: -Math.PI / 2 },
    lobby,
    spots,
    outdoor: site ? { walkR: site.walkR, door: site.entrance.door, z: D / 2 } : null,
  }
}

// ---------------------------------------------------------------- collision (circle vs boxes and door leaves)
export interface Segment {
  ax: number
  az: number
  bx: number
  bz: number
}

/** Push a circle (x, z, r) out of every box / segment it overlaps. Returns the corrected position. */
export function resolve(px: number, pz: number, r: number, boxes: AABB[], segs: Segment[]): [number, number] {
  for (let iter = 0; iter < 4; iter++) {
    let moved = false
    for (const b of boxes) {
      if (px + r <= b.x0 || px - r >= b.x1 || pz + r <= b.z0 || pz - r >= b.z1) continue
      const cx = Math.max(b.x0, Math.min(px, b.x1))
      const cz = Math.max(b.z0, Math.min(pz, b.z1))
      let dx = px - cx
      let dz = pz - cz
      const d2 = dx * dx + dz * dz
      if (d2 > 1e-9) {
        const d = Math.sqrt(d2)
        if (d >= r) continue
        px += (dx / d) * (r - d)
        pz += (dz / d) * (r - d)
      } else {
        // centre inside the box: leave by the shortest side
        const l = px - b.x0, rr = b.x1 - px, t = pz - b.z0, bo = b.z1 - pz
        const mn = Math.min(l, rr, t, bo)
        if (mn === l) px = b.x0 - r
        else if (mn === rr) px = b.x1 + r
        else if (mn === t) pz = b.z0 - r
        else pz = b.z1 + r
        dx = dz = 0
      }
      moved = true
    }
    for (const s of segs) {
      const sx = s.bx - s.ax
      const sz = s.bz - s.az
      const L2 = sx * sx + sz * sz || 1e-9
      const t = Math.max(0, Math.min(1, ((px - s.ax) * sx + (pz - s.az) * sz) / L2))
      const cx = s.ax + sx * t
      const cz = s.az + sz * t
      const dx = px - cx
      const dz = pz - cz
      const d = Math.sqrt(dx * dx + dz * dz)
      const rr = r + 0.03
      if (d >= rr || d < 1e-6) continue
      px += (dx / d) * (rr - d)
      pz += (dz / d) * (rr - d)
      moved = true
    }
    if (!moved) break
  }
  return [px, pz]
}

/** Distance along a ray (2D) to the first box hit, capped at maxD — used to keep the 3rd-person camera out of walls. */
export function rayDistance(ox: number, oz: number, dx: number, dz: number, maxD: number, boxes: AABB[]): number {
  let best = maxD
  for (const b of boxes) {
    if (b.kind === 'furniture' || b.kind === 'site') continue
    let t0 = 0
    let t1 = best
    for (const [o, d, lo, hi] of [
      [ox, dx, b.x0, b.x1],
      [oz, dz, b.z0, b.z1],
    ] as const) {
      if (Math.abs(d) < 1e-9) {
        if (o < lo || o > hi) {
          t0 = Infinity
          break
        }
      } else {
        let a = (lo - o) / d
        let c = (hi - o) / d
        if (a > c) [a, c] = [c, a]
        t0 = Math.max(t0, a)
        t1 = Math.min(t1, c)
      }
    }
    if (t0 <= t1 && t0 < best && t0 > 0) best = t0
  }
  return best
}

/** Room the point lies in (room box), or null for corridors / core. */
export function roomAt(w: FloorWorld, x: number, z: number): RoomSpec | null {
  for (const r of w.rooms) if (x >= r.box.x0 && x <= r.box.x1 && z >= r.box.z0 && z <= r.box.z1) return r.spec
  return null
}
