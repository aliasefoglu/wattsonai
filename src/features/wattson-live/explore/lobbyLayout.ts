import type { BuildingModel } from '../simulation/building'

/**
 * Ground-floor entrance lobby (representative design, derived from the configured footprint): reception desk with
 * the brand wall behind it, the Wattson AI building display, a visitor lounge, planters and the lift hall.
 * Pure data — used both for collision (world.ts) and for rendering (Lobby.tsx), so they always agree.
 */
export interface LobbyItem {
  kind: 'desk' | 'sofa' | 'table' | 'planter' | 'bench' | 'column'
  x: number
  z: number
  sx: number
  sz: number
  /** y rotation: 0 = long side along x */
  rot: number
}

export interface LobbyLayout {
  roomId: string
  x0: number
  x1: number
  /** core face (lifts) */
  z0: number
  /** entrance facade */
  z1: number
  /** clear height of the lobby (double height) */
  height: number
  entrance: { x: number; width: number }
  brandWall: { x: number; width: number }
  display: { x: number; width: number }
  reception: { x: number; z: number }
  items: LobbyItem[]
}

export function lobbyLayout(m: BuildingModel): LobbyLayout | null {
  if (!m.lobbyId) return null
  const b = m.boxes.get(m.lobbyId)
  if (!b) return null
  const x0 = b.x - b.w / 2
  const x1 = b.x + b.w / 2
  const z0 = b.z - b.d / 2
  const z1 = b.z + b.d / 2
  const Dz = z1 - z0
  const cw = m.fp.coreW / 2
  const left = -(cw + 2.4) / 2 // centre of the core face left of the lifts
  const wallW = Math.min(5.2, cw - 2.4 - 0.3)
  const right = -left
  const items: LobbyItem[] = []
  // reception desk facing the entrance, brand wall behind it on the core
  const rz = z0 + Math.min(3.4, Dz * 0.32)
  items.push({ kind: 'desk', x: left, z: rz, sx: 4.4, sz: 0.95, rot: 0 })
  // visitor lounge on the right, nearer to the glass
  const lz = z0 + Dz * 0.62
  items.push({ kind: 'sofa', x: right - 1.3, z: lz, sx: 2.2, sz: 0.95, rot: Math.PI / 2 })
  items.push({ kind: 'sofa', x: right + 1.3, z: lz, sx: 2.2, sz: 0.95, rot: Math.PI / 2 })
  items.push({ kind: 'table', x: right, z: lz, sx: 1.0, sz: 1.2, rot: 0 })
  // planters: entrance pair, lounge, beside the desk
  for (const [x, z] of [
    [-3.4, z1 - 1.1],
    [3.4, z1 - 1.1],
    [x0 + 1.0, z1 - 1.2],
    [x1 - 1.0, z1 - 1.2],
    [left - 3.0, rz],
    [right + 3.1, z0 + 1.0],
  ] as const)
    items.push({ kind: 'planter', x, z, sx: 0.9, sz: 0.9, rot: 0 })
  // waiting bench under the brand wall side
  items.push({ kind: 'bench', x: left, z: z1 - 3.0, sx: 2.6, sz: 0.55, rot: 0 })
  // two structural columns carrying the double-height space
  for (const x of [-b.w * 0.18, b.w * 0.18]) items.push({ kind: 'column', x, z: z0 + Dz * 0.5, sx: 0.55, sz: 0.55, rot: 0 })
  return {
    roomId: m.lobbyId,
    x0,
    x1,
    z0,
    z1,
    height: m.cfg.floor_height_m * 1.75,
    entrance: { x: 0, width: 4.2 },
    brandWall: { x: left, width: wallW },
    display: { x: right, width: Math.min(3.6, wallW) },
    reception: { x: left, z: rz - 0.85 },
    items,
  }
}
