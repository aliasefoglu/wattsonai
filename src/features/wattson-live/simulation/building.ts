import type { BuildingConfig, Room } from '../../../lib/types'
import { footprint, layoutFloor, type Footprint, type RoomBox } from '../../../twin/layout'
import type { EquipmentSpec, RoomSpec, RoomType } from './types'

/** Default configuration (same defaults as backend/energenius/config.py) — used only when the backend is unreachable. */
export const DEFAULT_BUILDING: BuildingConfig = {
  name: 'A binası',
  building_type: 'İnzibati bina',
  city: 'Bakı',
  gross_area_m2: 18600,
  floors: 12,
  rooms_per_floor: 55,
  rooms_by_floor: null,
  floor_areas_m2: null,
  floor_height_m: 3.6,
  staff_count: 1600,
  duty_staff_min: 2,
  duty_staff_max: 6,
  work_start_hour: 8,
  work_end_hour: 18,
  common_area_share: 0.3,
}

const ARCH: Record<string, { type: RoomType; label: string; m2pp: number; lw: number; pw: number; ess: boolean; w: number }> = {
  open_office: { type: 'office', label: 'Açıq ofis', m2pp: 8, lw: 9, pw: 12, ess: false, w: 3.2 },
  office: { type: 'office', label: 'Fərdi kabinet', m2pp: 12, lw: 9, pw: 10, ess: false, w: 1 },
  meeting: { type: 'meeting', label: 'İclas otağı', m2pp: 3, lw: 10, pw: 4, ess: false, w: 1.3 },
  conference: { type: 'meeting', label: 'Konfrans zalı', m2pp: 2.5, lw: 11, pw: 4, ess: false, w: 4 },
  reception: { type: 'common', label: 'Qəbul / foye', m2pp: 15, lw: 10, pw: 3, ess: false, w: 3 },
  security: { type: 'common', label: 'Təhlükəsizlik otağı', m2pp: 6, lw: 8, pw: 15, ess: true, w: 0.8 },
  technical: { type: 'technical', label: 'Texniki otaq', m2pp: 50, lw: 5, pw: 20, ess: true, w: 0.9 },
  server: { type: 'technical', label: 'Server otağı', m2pp: 50, lw: 6, pw: 450, ess: true, w: 2 },
  staff: { type: 'common', label: 'Heyət sahəsi / mətbəx', m2pp: 6, lw: 8, pw: 15, ess: false, w: 1.2 },
  storage: { type: 'technical', label: 'Anbar / arxiv', m2pp: 100, lw: 4, pw: 1, ess: false, w: 0.6 },
}

/** Local mirror of the backend's procedural inventory, only for an unreachable backend. */
export function fallbackInventory(cfg: BuildingConfig): Room[] {
  const rooms: Room[] = []
  const counts = cfg.rooms_by_floor ?? Array.from({ length: cfg.floors }, () => cfg.rooms_per_floor)
  counts.forEach((n, fi) => {
    const plan: string[] = fi === 0 ? ['reception', 'security', 'conference', 'technical'] : []
    if (fi === Math.min(1, cfg.floors - 1)) plan.push('server')
    if (fi === cfg.floors - 1 && cfg.floors > 1) plan.push('technical')
    const mix: [string, number][] = [['office', 0.42], ['open_office', 0.22], ['meeting', 0.14], ['staff', 0.06], ['storage', 0.08], ['technical', 0.04], ['conference', 0.04]]
    const rem = Math.max(n - plan.length, 0)
    const c = mix.map(([k, w]) => [k, Math.floor(w * rem)] as [string, number])
    let left = rem - c.reduce((s, x) => s + x[1], 0)
    for (const x of c) if (left-- > 0) x[1]++
    const body: string[] = []
    c.forEach(([k, m]) => { for (let i = 0; i < m; i++) body.push(k) })
    // deterministic interleave
    const inter: string[] = []
    const step = 7
    for (let s = 0; s < step; s++) for (let i = s; i < body.length; i += step) inter.push(body[i])
    const types = [...plan, ...inter].slice(0, n)
    const area = (cfg.floor_areas_m2?.[fi] ?? cfg.gross_area_m2 / cfg.floors) * (1 - cfg.common_area_share)
    const wsum = types.reduce((s, t) => s + ARCH[t].w, 0)
    types.forEach((t, ri) => {
      const a = (ARCH[t].w / wsum) * area
      rooms.push({
        id: `F${String(fi + 1).padStart(2, '0')}-R${String(ri + 1).padStart(3, '0')}`, floor: fi + 1, index: ri, type: t, type_label: ARCH[t].label,
        area_m2: Math.round(a * 10) / 10, capacity: ['server', 'technical', 'storage'].includes(t) ? 0 : Math.max(1, Math.floor(a / ARCH[t].m2pp)),
        lighting_w_m2: ARCH[t].lw, plug_w_m2: ARCH[t].pw, essential: ARCH[t].ess, provenance: 'Simulyasiya',
      })
    })
  })
  return rooms
}

export interface BuildingModel {
  cfg: BuildingConfig
  floors: number
  fp: Footprint
  rooms: RoomSpec[]
  roomIndex: Map<string, number>
  boxes: Map<string, RoomBox>
  byFloor: RoomSpec[][]
  equipment: EquipmentSpec[]
  commonAreaM2: number
  totalStaff: number
  /** true when the room list came from the backend inventory of the configured building */
  fromBackend: boolean
  /** ground-floor reception laid out as the entrance lobby (null when the inventory has no reception) */
  lobbyId: string | null
  /** ground-floor room used as the building-management control room (representative), or null */
  controlRoomId: string | null
}

/** Solar exposure by facade: front (+z) faces south in the model, right (+x) west, back north, left east. */
function sideOf(b: RoomBox, fp: Footprint): number {
  if (b.rot === 0) return b.z > 0 ? 1.0 : 0.3
  return b.x > 0 ? 0.85 : 0.6
}

export function roomNumber(floor: number, index: number, perFloor: number) {
  return `${floor}${String(index + 1).padStart(perFloor >= 100 ? 3 : 2, '0')}`
}

export function buildModel(cfg: BuildingConfig, inventory: Room[] | null): BuildingModel {
  const fromBackend = !!inventory && inventory.length > 0
  const inv = fromBackend ? inventory! : fallbackInventory(cfg)
  const floorArea = cfg.gross_area_m2 / cfg.floors
  const fp = footprint(floorArea, cfg.floor_height_m)
  const byFloorRaw: Room[][] = Array.from({ length: cfg.floors }, () => [])
  for (const r of inv) if (r.floor >= 1 && r.floor <= cfg.floors) byFloorRaw[r.floor - 1].push(r)
  const boxes = new Map<string, RoomBox>()
  // ground floor: the reception becomes a double-height entrance lobby in front of the lifts (same room id / state)
  const recep = byFloorRaw[0]?.find((r) => r.type === 'reception')
  const lobbyW = Math.min(fp.W * 0.42, fp.coreW + 6)
  byFloorRaw.forEach((rs, fi) => {
    if (fi === 0 && recep) {
      layoutFloor(rs.filter((r) => r !== recep), fp, [-lobbyW / 2, lobbyW / 2]).forEach((b) => boxes.set(b.id, b))
      const z0 = fp.coreD / 2
      boxes.set(recep.id, { id: recep.id, floor: 1, x: 0, z: (z0 + fp.D / 2) / 2, w: lobbyW, d: fp.D / 2 - z0, rot: 0 })
    } else layoutFloor(rs, fp).forEach((b) => boxes.set(b.id, b))
  })

  const rooms: RoomSpec[] = []
  for (const fr of byFloorRaw) {
    const per = fr.length
    for (const r of fr) {
      const a = ARCH[r.type] ?? ARCH.office
      const b = boxes.get(r.id)!
      rooms.push({
        id: r.id, floor: r.floor, name: `Otaq ${roomNumber(r.floor, r.index, per)}`, type: a.type, archetype: r.type, label: r.type_label,
        areaM2: r.area_m2, capacity: r.capacity, essential: r.essential, facadeM2: (b.rot === 0 ? b.w : b.w) * cfg.floor_height_m,
        solarFactor: sideOf(b, fp), lightingWm2: r.lighting_w_m2, plugWm2: r.plug_w_m2, staff: 0,
      })
    }
  }
  // seated staff: distributed over office rooms in proportion to their capacity (never above capacity)
  const offices = rooms.filter((r) => r.type === 'office' && r.capacity > 0)
  const cap = offices.reduce((s, r) => s + r.capacity, 0)
  let left = Math.min(cfg.staff_count, cap)
  const totalStaff = left
  for (const r of offices) {
    const n = Math.min(r.capacity, Math.round((r.capacity / cap) * totalStaff))
    r.staff = Math.min(n, left)
    left -= r.staff
  }
  for (const r of offices) {
    if (left <= 0) break
    const add = Math.min(left, r.capacity - r.staff)
    r.staff += add
    left -= add
  }

  // building-management control room: the ground-floor conference room nearest to the lobby (front side) is
  // presented as the BMS operations room, staffed by duty operators (representative layout; same room id)
  let controlRoomId: string | null = null
  {
    const cand = rooms
      .filter((r) => r.floor === 1 && r.archetype === 'conference')
      .map((r) => ({ r, b: boxes.get(r.id)! }))
      .filter(({ b }) => (b.rot === 0 ? b.w : b.w) >= 3.4)
      .sort((a, b) => (a.b.z > 0 ? 0 : 100) + Math.abs(a.b.x) - ((b.b.z > 0 ? 0 : 100) + Math.abs(b.b.x)))[0]
    if (cand) {
      const r = cand.r
      r.bms = true
      r.type = 'common'
      r.label = 'Bina idarəetmə mərkəzi (BMS)'
      r.essential = true
      r.capacity = 4
      r.plugWm2 = 25
      controlRoomId = r.id
    }
  }
  const roomIndex = new Map(rooms.map((r, i) => [r.id, i]))
  const byFloor: RoomSpec[][] = Array.from({ length: cfg.floors }, () => [])
  rooms.forEach((r) => byFloor[r.floor - 1].push(r))
  const totalArea = rooms.reduce((s, r) => s + r.areaM2, 0)
  return {
    cfg, floors: cfg.floors, fp, rooms, roomIndex, boxes, byFloor, equipment: buildEquipment(cfg, byFloor),
    commonAreaM2: Math.max(0, cfg.gross_area_m2 - totalArea), totalStaff: cfg.staff_count, fromBackend,
    lobbyId: recep?.id ?? null,
    controlRoomId,
  }
}

/** Representative plant: positions and sizes are modelled (no real asset inventory is available). */
function buildEquipment(cfg: BuildingConfig, byFloor: RoomSpec[][]): EquipmentSpec[] {
  const eq: EquipmentSpec[] = []
  const F = cfg.floors
  const all = byFloor.flat()
  const conditioned = all.filter((r) => r.archetype !== 'server')
  const half = Math.ceil(F / 2)
  const lower = conditioned.filter((r) => r.floor <= half).map((r) => r.id)
  const upper = conditioned.filter((r) => r.floor > half).map((r) => r.id)
  const area = (ids: string[]) => ids.reduce((s, id) => s + (all.find((r) => r.id === id)?.areaM2 ?? 0), 0)
  // design cooling ≈ 110 W/m² thermal → electrical at COP 3.2
  eq.push({ id: 'CH-01', type: 'chiller', label: 'Çiller 1', floor: F + 1, servedRoomIds: lower, nominalKw: (area(lower) * 0.11) / 3.2, nominalEfficiency: 3.2 })
  eq.push({ id: 'CH-02', type: 'chiller', label: 'Çiller 2', floor: F + 1, servedRoomIds: upper.length ? upper : lower, nominalKw: (area(upper.length ? upper : lower) * 0.11) / 3.2, nominalEfficiency: 3.2 })
  eq.push({ id: 'HP-01', type: 'boiler', label: 'İstilik nasosu', floor: F + 1, servedRoomIds: conditioned.map((r) => r.id), nominalKw: (area(conditioned.map((r) => r.id)) * 0.08) / 2.8, nominalEfficiency: 2.8 })
  for (let g = 0; g < Math.ceil(F / 3); g++) {
    const floors = [g * 3 + 1, g * 3 + 2, g * 3 + 3].filter((f) => f <= F)
    const ids = conditioned.filter((r) => floors.includes(r.floor)).map((r) => r.id)
    const mid = floors[Math.floor(floors.length / 2)]
    const tech = byFloor[mid - 1].find((r) => r.archetype === 'technical') ?? byFloor[floors[0] - 1].find((r) => r.archetype === 'technical')
    eq.push({ id: `AHU-${String(g + 1).padStart(2, '0')}`, type: 'ahu', label: `Hava emal qurğusu ${g + 1}`, floor: tech?.floor ?? mid, servedRoomIds: ids,
      nominalKw: area(ids) * 1.8 * 0.00045, nominalEfficiency: 1 })
  }
  eq.push({ id: 'P-01', type: 'pump', label: 'Soyuq su nasosu', floor: 1, servedRoomIds: conditioned.map((r) => r.id), nominalKw: 6, nominalEfficiency: 1 })
  for (let f = 1; f <= F; f++) {
    eq.push({ id: `DB-${String(f).padStart(2, '0')}`, type: 'panel', label: `Elektrik paneli ${f}`, floor: f, servedRoomIds: byFloor[f - 1].map((r) => r.id), nominalKw: 0, nominalEfficiency: 1 })
  }
  const server = all.find((r) => r.archetype === 'server')
  if (server) eq.push({ id: 'CRAC-01', type: 'server_cooling', label: 'Server otağı kondisioneri', floor: server.floor, servedRoomIds: [server.id], nominalKw: (server.areaM2 * 0.45) / 3.0, nominalEfficiency: 3.0 })
  return eq
}
