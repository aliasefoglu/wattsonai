/**
 * Static description of the miniature city. All dimensions are in scene units
 * (1 unit ≈ 4 m). The plinth top sits at y = 0.
 */
export type BuildingKind = 'residential' | 'school'

export interface BuildingDef {
  id: string
  name: string
  kind: BuildingKind
  x: number
  z: number
  w: number
  d: number
  floors: number
  color: string
  accent: string
  units: number
  roof: 'solar' | 'garden' | 'mixed'
}

export const FLOOR_H = 0.62
export const PLINTH = 27
export const PERIM = 22.5 // perimeter road centre line
export const ROAD_W = 2.6
export const SIDEWALK = 0.8
export const RING_R = 9.5
export const PLAZA_R = 7.4
export const AVENUE_START = RING_R + ROAD_W / 2 // 10.8
export const BLOCK_MIN = ROAD_W / 2 + SIDEWALK // 2.1
export const BLOCK_MAX = PERIM - ROAD_W / 2 - SIDEWALK // 20.4

export const CENTER = { x: 0, z: 0, radius: 3.1, height: 5.2 }

export const BUILDINGS: BuildingDef[] = [
  { id: 'aurora', name: 'Yaşayış binası A1', kind: 'residential', x: 16.5, z: -16.5, w: 4, d: 4, floors: 11, color: '#EFE9DE', accent: '#174D3C', units: 88, roof: 'solar' },
  { id: 'leaf', name: 'Yaşayış binası A2', kind: 'residential', x: 16.5, z: -6.6, w: 4.4, d: 3.2, floors: 7, color: '#E9D6C1', accent: '#6E8B5E', units: 42, roof: 'garden' },
  { id: 'sky', name: 'Yaşayış binası A3', kind: 'residential', x: 6.6, z: -16.5, w: 3.2, d: 4.4, floors: 8, color: '#DCE5E8', accent: '#3E6E86', units: 48, roof: 'solar' },
  { id: 'linden', name: 'Yaşayış binası A4', kind: 'residential', x: 11.6, z: -11.6, w: 3, d: 3, floors: 5, color: '#F1E3D1', accent: '#B5764E', units: 20, roof: 'garden' },
  { id: 'school', name: 'Məktəb binası', kind: 'school', x: -13.6, z: -16.6, w: 9, d: 3.2, floors: 3, color: '#F3EEE4', accent: '#E9B949', units: 0, roof: 'solar' },
  { id: 'birch', name: 'Yaşayış binası B1', kind: 'residential', x: -5.8, z: -16.4, w: 3.2, d: 3.8, floors: 6, color: '#E4E9DF', accent: '#5A7A6A', units: 30, roof: 'mixed' },
  { id: 'garden', name: 'Yaşayış binası B2', kind: 'residential', x: -17.4, z: 6.2, w: 3.4, d: 4.2, floors: 6, color: '#EADFCF', accent: '#8A6A4A', units: 34, roof: 'garden' },
  { id: 'terra', name: 'Yaşayış binası C1', kind: 'residential', x: 6.6, z: 16.5, w: 3.2, d: 4.4, floors: 9, color: '#E6CDB8', accent: '#A0583F', units: 54, roof: 'solar' },
  { id: 'solaris', name: 'Yaşayış binası C2', kind: 'residential', x: 16.5, z: 6.6, w: 4.4, d: 3.2, floors: 7, color: '#EEE7D9', accent: '#2F6B55', units: 46, roof: 'solar' },
  { id: 'meadow', name: 'Yaşayış binası C3', kind: 'residential', x: 11.6, z: 11.6, w: 3, d: 3, floors: 4, color: '#E2E8D8', accent: '#76B947', units: 16, roof: 'solar' },
]

export const SCHOOL_WING = { x: -17.0, z: -12.4, w: 3.2, d: 5.2, floors: 2 }
export const SPORTS_FIELD = { x: -14.2, z: -6.8, w: 6, d: 3.6 }
export const POND = { x: -13.6, z: 14.2, r: 3.4 }
export const SUBSTATION = { x: 17, z: 17, w: 5, d: 5 }

export const buildingById = (id: string) => BUILDINGS.find((b) => b.id === id)

export function buildingHeight(b: { floors: number }) {
  return b.floors * FLOOR_H + 0.25
}

/** True when a point is outside roads, buildings and special zones. */
export function isFree(x: number, z: number, margin = 0.6): boolean {
  const ax = Math.abs(x)
  const az = Math.abs(z)
  const r = Math.hypot(x, z)
  const m = Math.max(ax, az)
  if (m > PLINTH - 0.8) return false
  // perimeter road + sidewalks
  if (m > BLOCK_MAX - margin * 0.4 && m < PERIM + ROAD_W / 2 + SIDEWALK + margin * 0.4) return false
  // ring road, sidewalks and plaza
  if (r < AVENUE_START + SIDEWALK + margin * 0.4) return false
  // avenues
  if (az < BLOCK_MIN + margin * 0.4 && ax < PERIM) return false
  if (ax < BLOCK_MIN + margin * 0.4 && az < PERIM) return false
  for (const b of BUILDINGS) {
    if (Math.abs(x - b.x) < b.w / 2 + margin && Math.abs(z - b.z) < b.d / 2 + margin) return false
  }
  const zones = [SCHOOL_WING, SPORTS_FIELD, SUBSTATION]
  for (const s of zones) {
    if (Math.abs(x - s.x) < s.w / 2 + margin && Math.abs(z - s.z) < s.d / 2 + margin) return false
  }
  if (Math.hypot(x - POND.x, z - POND.z) < POND.r + margin) return false
  return true
}
