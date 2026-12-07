import type { BuildingModel } from '../simulation/building'
import { rand01 } from '../simulation/rng'

/**
 * Representative landscaped campus around the headquarters (procedural; not a survey of any real site). One layout is
 * used for drawing (3D overview and walk-through) AND for walking collisions, so what you see is what you bump into.
 * Front of the building = +z (entrance), y = 0 is the ground.
 */

export interface Obstacle {
  x: number
  z: number
  sx: number
  sz: number
}

export interface Tree {
  x: number
  z: number
  s: number
  hue: number
}

export interface SiteLayout {
  R: number
  /** walkable radius of the site */
  walkR: number
  roadZ: number
  /** hedge that separates the campus from the road (z) */
  hedgeZ: number
  entrance: { z0: number; cw: number; cd: number; ch: number; door: [number, number] }
  plaza: { x0: number; x1: number; z0: number; z1: number }
  pool: Obstacle
  sign: Obstacle
  flags: [number, number][]
  benches: (Obstacle & { rot: number })[]
  planters: Obstacle[]
  lamps: { x: number; z: number; circuit: 'EXT-ENT' | 'EXT-LND' | 'EXT-PRK' }[]
  bollards: [number, number][]
  trees: Tree[]
  shrubs: [number, number, number][]
  flowers: { x: number; z: number; w: number; d: number; color: string }[]
  parking: { x0: number; x1: number; z0: number; z1: number; cars: (Obstacle & { color: string })[] }
  bikes: Obstacle
  /** outdoor energy control panel (pillar) */
  panel: { x: number; z: number; rot: number }
  canopyColumns: [number, number][]
}

const cache = new WeakMap<BuildingModel, SiteLayout>()

export function siteLayout(m: BuildingModel): SiteLayout {
  const hit = cache.get(m)
  if (hit) return hit
  const { W, D } = m.fp
  const R = Math.max(W, D) * 1.45 + 16
  const z0 = D / 2
  const roadZ = z0 + 34
  const hedgeZ = roadZ - 5
  const cw = 9
  const cd = 3.6
  const ch = 4.3
  const plaza = { x0: -15, x1: 15, z0, z1: z0 + 24 }
  const pool: Obstacle = { x: 0, z: z0 + 14, sx: 9, sz: 3.6 }
  const sign: Obstacle = { x: -9.5, z: z0 + 8, sx: 3.6, sz: 0.5 }
  const flags: [number, number][] = [[9, z0 + 7], [10.6, z0 + 7], [12.2, z0 + 7]]
  const benches: SiteLayout['benches'] = []
  for (const s of [-1, 1]) {
    benches.push({ x: s * 6.8, z: z0 + 14, sx: 0.6, sz: 2.2, rot: 0 })
    benches.push({ x: s * 3, z: z0 + 18.2, sx: 2.2, sz: 0.6, rot: Math.PI / 2 })
  }
  const planters: Obstacle[] = []
  for (const s of [-1, 1]) for (const k of [0, 1, 2]) planters.push({ x: s * 13.5, z: z0 + 5 + k * 6.5, sx: 2.2, sz: 2.2 })
  const lamps: SiteLayout['lamps'] = []
  for (const s of [-1, 1]) for (let k = 0; k < 3; k++) lamps.push({ x: s * 4.6, z: z0 + 6 + k * 8, circuit: 'EXT-ENT' })
  // parking on the right (east) side
  const parking = { x0: W / 2 + 9, x1: W / 2 + 33, z0: -D / 2 - 2, z1: D / 2 + 4, cars: [] as SiteLayout['parking']['cars'] }
  const colors = ['#2F3A44', '#D9DCDD', '#6E7F8C', '#1E2326', '#9AA3A8', '#5B3A32', '#E8E6E1']
  for (const col of [0, 1]) {
    const x = parking.x0 + 4 + col * 13
    for (let k = 0; k < 9; k++) {
      if (rand01('park', col, k) < 0.3) continue
      parking.cars.push({ x: x + (col ? 0 : 0), z: parking.z0 + 2 + k * 3.1, sx: 4.4, sz: 1.85, color: colors[Math.floor(rand01('pc', col, k) * colors.length)] })
    }
  }
  for (const x of [parking.x0 + 10.5, parking.x1 - 1]) for (let k = 0; k < 3; k++) lamps.push({ x, z: parking.z0 + 4 + k * 12, circuit: 'EXT-PRK' })
  const bikes: Obstacle = { x: -W / 2 + 6, z: z0 + 4.2, sx: 5.5, sz: 1.2 }
  // garden on the west side: paths with bollards, flower beds, shrubs, trees
  const bollards: [number, number][] = []
  for (let k = 0; k < 7; k++) bollards.push([-W / 2 - 6, -D / 2 + 3 + k * ((D + 6) / 6)])
  for (let k = 0; k < 5; k++) bollards.push([-16 - k * 5, z0 + 10])
  for (let k = 0; k < 5; k++) bollards.push([16 + k * 5, z0 + 10])
  const flowers: SiteLayout['flowers'] = []
  const fcol = ['#C9465A', '#E8B84A', '#9C6BC4', '#E7E2D6', '#D9734A']
  for (let k = 0; k < 6; k++) flowers.push({ x: -W / 2 - 14 - (k % 2) * 7, z: -D / 2 + 2 + Math.floor(k / 2) * 9, w: 5, d: 2.2, color: fcol[k % fcol.length] })
  for (const s of [-1, 1]) flowers.push({ x: s * 9.5, z: z0 + 20.5, w: 6, d: 1.6, color: fcol[(s + 2) % fcol.length] })
  const trees: Tree[] = []
  let k = 0
  const blocked = (x: number, z: number, r: number) =>
    (Math.abs(x) < W / 2 + 7 && Math.abs(z) < D / 2 + 7) ||
    (x > plaza.x0 - 2 && x < plaza.x1 + 2 && z > plaza.z0 - 2 && z < hedgeZ + 2) ||
    (x > parking.x0 - 2 && x < parking.x1 + 2 && z > parking.z0 - 2 && z < parking.z1 + 2) ||
    z > hedgeZ - 2 ||
    Math.hypot(x, z) > R - 6 - r
  while (trees.length < 46 && k < 1200) {
    k++
    const a = rand01('tree-a', k) * Math.PI * 2
    const d = R * (0.35 + 0.6 * rand01('tree-d', k))
    const x = Math.cos(a) * d
    const z = Math.sin(a) * d
    if (blocked(x, z, 2)) continue
    if (trees.some((t) => Math.hypot(t.x - x, t.z - z) < 5.5)) continue
    trees.push({ x, z, s: 0.8 + 0.55 * rand01('tree-s', k), hue: rand01('tree-h', k) })
  }
  // an avenue of trees along the entrance path
  for (const s of [-1, 1]) for (let j = 0; j < 3; j++) trees.push({ x: s * 17.5, z: z0 + 4 + j * 8, s: 0.9, hue: 0.4 })
  const shrubs: [number, number, number][] = []
  for (let j = 0; j < 140; j++) {
    const x = (rand01('sh-x', j) - 0.5) * 2 * (R - 8)
    const z = (rand01('sh-z', j) - 0.5) * 2 * (R - 8)
    if (blocked(x, z, 0) || trees.some((t) => Math.hypot(t.x - x, t.z - z) < 2.5)) continue
    shrubs.push([x, z, 0.5 + 0.5 * rand01('sh-s', j)])
  }
  // hedge rows along the building front edge (low, decorative, part of the plaza design)
  for (let x = -W / 2; x < -16; x += 1.4) shrubs.push([x, z0 + 1.6, 0.55])
  for (let x = 16; x < W / 2; x += 1.4) shrubs.push([x, z0 + 1.6, 0.55])
  const L: SiteLayout = {
    R, walkR: R - 4, roadZ, hedgeZ,
    entrance: { z0, cw, cd, ch, door: [-1.05, 1.05] },
    plaza, pool, sign, flags, benches, planters, lamps, bollards, trees, shrubs, flowers, parking, bikes,
    panel: { x: 6.2, z: z0 + 3.2, rot: 0 },
    canopyColumns: [[-(cw / 2 - 0.4), z0 + cd - 0.35], [cw / 2 - 0.4, z0 + cd - 0.35]],
  }
  cache.set(m, L)
  return L
}

/** Collision boxes of the site (outside the building envelope). */
export function siteObstacles(m: BuildingModel): Obstacle[] {
  const L = siteLayout(m)
  const o: Obstacle[] = [L.pool, L.sign, L.bikes, { x: L.panel.x, z: L.panel.z, sx: 0.5, sz: 0.35 }]
  for (const [x, z] of L.flags) o.push({ x, z, sx: 0.2, sz: 0.2 })
  for (const b of L.benches) o.push({ x: b.x, z: b.z, sx: b.sx, sz: b.sz })
  o.push(...L.planters)
  for (const l of L.lamps) o.push({ x: l.x, z: l.z, sx: 0.25, sz: 0.25 })
  for (const [x, z] of L.canopyColumns) o.push({ x, z, sx: 0.3, sz: 0.3 })
  for (const t of L.trees) o.push({ x: t.x, z: t.z, sx: 0.6 * t.s, sz: 0.6 * t.s })
  for (const c of L.parking.cars) o.push(c)
  for (const f of L.flowers) o.push({ x: f.x, z: f.z, sx: f.w, sz: f.d })
  // hedge before the road (campus boundary)
  o.push({ x: 0, z: L.hedgeZ, sx: L.R * 2, sz: 0.9 })
  return o
}
