import type { RoomBox } from '../../../twin/layout'
import type { BuildingModel } from '../simulation/building'
import type { RoomSpec } from '../simulation/types'

/** Representative procedural interior. Positions are a modelled floor plan, not the building's real architecture. */

export const SLAB = 0.32
export const floorY = (m: BuildingModel, f: number) => (f - 1) * m.cfg.floor_height_m

export interface RoomFrame {
  cx: number
  cz: number
  len: number
  dep: number
  ax: number
  az: number
  ix: number
  iz: number
  rotY: number
}

/** Local frame of a room: u runs along the facade, v runs from the facade (v<0) towards the corridor (v>0). */
export function roomFrame(b: RoomBox): RoomFrame {
  if (b.rot === 0) return { cx: b.x, cz: b.z, len: b.w, dep: b.d, ax: 1, az: 0, ix: 0, iz: b.z > 0 ? -1 : 1, rotY: 0 }
  return { cx: b.x, cz: b.z, len: b.w, dep: b.d, ax: 0, az: 1, ix: b.x > 0 ? -1 : 1, iz: 0, rotY: Math.PI / 2 }
}

export function local(f: RoomFrame, u: number, v: number): [number, number] {
  return [f.cx + f.ax * u + f.ix * v, f.cz + f.az * u + f.iz * v]
}

export const door = (f: RoomFrame): [number, number] => local(f, 0, f.dep / 2 + 0.6)

export interface Item {
  x: number
  z: number
  rot: number
  sx: number
  sz: number
}

export interface Furniture {
  desks: Item[]
  chairs: Item[]
  monitors: Item[]
  tables: Item[]
  cabinets: Item[]
  sofas: Item[]
  seats: [number, number][]
  /** free-standing video wall (BMS control room) */
  walls: Item[]
}

export function furnish(r: RoomSpec, f: RoomFrame): Furniture {
  const out: Furniture = { desks: [], chairs: [], monitors: [], tables: [], cabinets: [], sofas: [], seats: [], walls: [] }
  const put = (arr: Item[], u: number, v: number, sx: number, sz: number, rot = 0) => {
    const [x, z] = local(f, u, v)
    arr.push({ x, z, rot: f.rotY + rot, sx, sz })
  }
  const L = f.len
  const Dp = f.dep
  if (r.bms) {
    // operations room: a video wall in front of the glass and two rows of operator consoles facing it
    put(out.walls, 0, -Dp / 2 + 0.75, Math.min(L - 0.5, 3.8), 0.25)
    const per = Math.max(1, Math.floor((L - 0.6) / 1.8))
    for (const row of [0, 1]) {
      for (let c = 0; c < per; c++) {
        const u = -L / 2 + (L / per) * (c + 0.5)
        const v = -Dp / 2 + 2.6 + row * 2.0
        put(out.desks, u, v, 1.6, 0.75)
        put(out.chairs, u, v + 0.65, 0.5, 0.5)
        out.seats.push(local(f, u, v + 0.65))
      }
    }
    return out
  }
  if (r.type === 'office') {
    const cols = Math.max(1, Math.floor((L - 0.6) / 1.7))
    const rows = Math.max(1, Math.floor((Dp - 1.4) / 2.1))
    const want = Math.max(1, r.capacity)
    let k = 0
    for (let row = 0; row < rows && k < want; row++) {
      for (let c = 0; c < cols && k < want; c++, k++) {
        const u = -L / 2 + (L / cols) * (c + 0.5)
        const v = -Dp / 2 + 1.1 + row * 2.1
        put(out.desks, u, v, 1.4, 0.7)
        put(out.monitors, u, v - 0.2, 0.55, 0.06)
        put(out.chairs, u, v + 0.6, 0.5, 0.5)
        out.seats.push(local(f, u, v + 0.6))
      }
    }
  } else if (r.type === 'meeting') {
    const tl = Math.max(1.4, Math.min(L - 1.6, L * 0.7))
    const tw = Math.min(Math.max(1, Dp * 0.32), 2.2)
    put(out.tables, 0, 0, tl, tw)
    const per = Math.max(1, Math.floor(tl / 0.75))
    const cap = Math.max(1, r.capacity)
    let k = 0
    for (const side of [-1, 1]) {
      for (let j = 0; j < per && k < cap; j++, k++) {
        const u = -tl / 2 + (tl / per) * (j + 0.5)
        const v = side * (tw / 2 + 0.45)
        put(out.chairs, u, v, 0.5, 0.5)
        out.seats.push(local(f, u, v))
      }
    }
    for (const end of [-1, 1]) {
      if (k >= cap) break
      put(out.chairs, end * (tl / 2 + 0.45), 0, 0.5, 0.5)
      out.seats.push(local(f, end * (tl / 2 + 0.45), 0))
      k++
    }
  } else if (r.type === 'technical') {
    const n = Math.max(1, Math.floor((L - 0.4) / 0.9))
    for (let j = 0; j < n; j++) put(out.cabinets, -L / 2 + 0.2 + (j + 0.5) * ((L - 0.4) / n), -Dp / 2 + 0.5, 0.8, 0.7)
    if (r.archetype === 'server') for (let j = 0; j < n; j++) put(out.cabinets, -L / 2 + 0.2 + (j + 0.5) * ((L - 0.4) / n), 0.6, 0.8, 0.7)
  } else {
    // common: lounge seating + tables
    const n = Math.max(1, Math.floor(L / 3))
    for (let j = 0; j < n; j++) {
      const u = -L / 2 + (L / n) * (j + 0.5)
      put(out.sofas, u, -Dp / 2 + 1.0, 1.8, 0.8)
      put(out.tables, u, -Dp / 2 + 2.1, 0.9, 0.6)
      out.seats.push(local(f, u - 0.5, -Dp / 2 + 1.0), local(f, u + 0.5, -Dp / 2 + 1.0))
    }
    if (r.archetype === 'reception') put(out.desks, 0, Dp / 2 - 1.2, Math.min(4, L * 0.5), 0.8)
  }
  return out
}
