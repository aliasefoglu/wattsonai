import type { Room, RoomState } from '../lib/types'

/** Procedural floor layout: rooms along the perimeter band, a central service core
 * (lifts, stairs, shafts) and a corridor ring. Units: metres. */
export interface RoomBox {
  id: string
  floor: number
  x: number
  z: number
  w: number
  d: number
  rot: 0 | 1 // 0: along x, 1: along z
}

export interface Footprint {
  W: number
  D: number
  coreW: number
  coreD: number
  band: number
  floorH: number
}

export function footprint(floorArea: number, floorH: number): Footprint {
  const ratio = 1.6
  const D = Math.sqrt(floorArea / ratio)
  const W = D * ratio
  const coreW = W * 0.34
  const coreD = D * 0.3
  // room band leaves a ~2.7 m corridor ring around the core (comfortable office corridor width)
  const band = Math.max(4.5, (D - coreD) / 2 - 2.75)
  return { W, D, coreW, coreD, band, floorH }
}

/**
 * Rooms are placed around the perimeter band. `gap` keeps a span of the front facade free (x from gap[0] to gap[1]),
 * e.g. for the double-height entrance lobby of the ground floor.
 */
export function layoutFloor(rooms: Room[], fp: Footprint, gap?: [number, number]): RoomBox[] {
  const { W, D, band } = fp
  type Kind = 'front' | 'right' | 'back' | 'left'
  const sides: { len: number; kind: Kind; x0?: number }[] = gap
    ? [
        { len: W / 2 - gap[1], kind: 'front', x0: gap[1] },
        { len: D - 2 * band, kind: 'right' },
        { len: W, kind: 'back' },
        { len: D - 2 * band, kind: 'left' },
        { len: gap[0] + W / 2, kind: 'front', x0: -W / 2 },
      ]
    : [
        { len: W, kind: 'front' },
        { len: D - 2 * band, kind: 'right' },
        { len: W, kind: 'back' },
        { len: D - 2 * band, kind: 'left' },
      ]
  const L = sides.reduce((s, x) => s + x.len, 0)
  const total = rooms.reduce((s, r) => s + r.area_m2, 0) || 1
  const out: RoomBox[] = []
  let pos = 0
  const gapM = 0.18
  for (const r of rooms) {
    const w = (r.area_m2 / total) * L
    // find side for the room centre
    let c = pos + w / 2
    let si = 0
    while (si < sides.length - 1 && c > sides[si].len) {
      c -= sides[si].len
      si++
    }
    const s = sides[si]
    const ww = Math.max(0.6, Math.min(w, s.len) - gapM)
    const t = Math.min(Math.max(c, ww / 2), s.len - ww / 2)
    let box: RoomBox
    if (s.kind === 'front') box = { id: r.id, floor: r.floor, x: (s.x0 ?? -W / 2) + t, z: D / 2 - band / 2, w: ww, d: band - gapM, rot: 0 }
    else if (s.kind === 'right') box = { id: r.id, floor: r.floor, x: W / 2 - band / 2, z: D / 2 - band - t, w: ww, d: band - gapM, rot: 1 }
    else if (s.kind === 'back') box = { id: r.id, floor: r.floor, x: W / 2 - t, z: -D / 2 + band / 2, w: ww, d: band - gapM, rot: 0 }
    else box = { id: r.id, floor: r.floor, x: -W / 2 + band / 2, z: -D / 2 + band + t, w: ww, d: band - gapM, rot: 1 }
    out.push(box)
    pos += w
  }
  return out
}

export type TwinMode = 'arch' | 'exploded' | 'energy' | 'occupancy' | 'hvac' | 'optimization' | 'anomaly'

/* Continuous colour ramps (no buckets, no thresholds): value 0..1 -> colour. */
function ramp(stops: string[], t: number) {
  const x = Math.max(0, Math.min(1, t)) * (stops.length - 1)
  const i = Math.min(stops.length - 2, Math.floor(x))
  const a = parseInt(stops[i].slice(1), 16)
  const b = parseInt(stops[i + 1].slice(1), 16)
  const f = x - i
  const ch = (sh: number) => Math.round(((a >> sh) & 255) * (1 - f) + ((b >> sh) & 255) * f)
  return `#${((ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).padStart(6, '0')}`
}
/** Energy intensity (simulated kWh per m², relative to the most intensive room at this hour). */
export const ENERGY_RAMP = ['#F1F4EF', '#F3DFA8', '#E9A55C', '#D9643F']
/** Simulated saving share of a room's consumption in the optimised regime. */
export const SAVING_RAMP = ['#EEF1EE', '#BFE0CD', '#5FAF86', '#176B49']
export const TWIN_COLORS = {
  occupied: '#3E9A6F',
  empty: '#EEF1EE',
  essential: '#C9D3CC',
  heat: '#E8893A',
  cool: '#4F86C6',
  vent: '#8CCFB4',
  setback: '#DADFDB',
  lightOn: '#FFF1D2',
  lightOff: '#E3E7E4',
}

export function roomColor(mode: TwinMode, room: Room, st: RoomState | undefined, opt: RoomState | undefined, maxIntensity: number): string {
  if (!st) return '#E9EDEA'
  switch (mode) {
    case 'energy':
      return ramp(ENERGY_RAMP, st.sim_kwh / Math.max(room.area_m2, 1) / (maxIntensity || 1))
    case 'occupancy':
      return st.occupancy > 0 ? TWIN_COLORS.occupied : room.essential ? TWIN_COLORS.essential : TWIN_COLORS.empty
    case 'hvac':
      return { heat: TWIN_COLORS.heat, cool: TWIN_COLORS.cool, vent: TWIN_COLORS.vent, setback: TWIN_COLORS.setback }[st.hvac_mode]
    case 'optimization': {
      const saved = opt ? st.sim_kwh - opt.sim_kwh : 0
      if (saved <= 0) return SAVING_RAMP[0]
      return ramp(SAVING_RAMP, saved / Math.max(st.sim_kwh, 0.01))
    }
    default:
      return st.lighting === 'on' ? TWIN_COLORS.lightOn : TWIN_COLORS.lightOff
  }
}
