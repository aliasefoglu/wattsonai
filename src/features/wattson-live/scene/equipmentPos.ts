import type { BuildingModel } from '../simulation/building'
import type { EquipmentSpec } from '../simulation/types'
import { floorY } from './geom'

/** Representative positions (no real asset inventory is available — never presented as actual installation positions). */
export function equipmentPosition(m: BuildingModel, e: EquipmentSpec): [number, number, number] {
  const { W, D, coreW } = m.fp
  const top = m.floors * m.cfg.floor_height_m
  if (e.id === 'CH-01') return [-W * 0.24, top, -D * 0.16]
  if (e.id === 'CH-02') return [W * 0.02, top, -D * 0.16]
  if (e.id === 'HP-01') return [W * 0.28, top, D * 0.12]
  const roomPos = (archetype: string, floor: number): [number, number, number] | null => {
    const r = m.byFloor[floor - 1]?.find((x) => x.archetype === archetype)
    if (!r) return null
    const b = m.boxes.get(r.id)!
    return [b.x, floorY(m, floor), b.z]
  }
  if (e.type === 'ahu') return roomPos('technical', e.floor) ?? [coreW / 2 + 1.2, floorY(m, e.floor), 0]
  if (e.type === 'pump') return roomPos('technical', 1) ?? [-coreW / 2 - 1.2, 0, 0]
  if (e.type === 'server_cooling') return roomPos('server', e.floor) ?? [0, floorY(m, e.floor), 0]
  return [coreW / 2 + 0.35, floorY(m, e.floor), m.fp.coreD * 0.2]
}

