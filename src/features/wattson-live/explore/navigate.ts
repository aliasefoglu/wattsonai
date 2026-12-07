import type { BuildingModel } from '../simulation/building'
import { getDevice } from '../simulation/devices'
import { live, setLive } from '../simulation/simulationStore'
import { equipmentPosition } from '../scene/equipmentPos'
import { siteLayout } from '../scene/siteLayout'
import { enterExplore, exitExplore, getUi, placePlayer, setUi, toast, worldOf } from './exploreStore'
import { DOOR_W, roomAt } from './world'

/**
 * Navigation between the device list / inspectors and the 3D world. "3D binada göstər" focuses the overview on the
 * device; "Avadanlığın yanına get" walks the visitor to a safe, accessible spot in front of the same device.
 * Positions are representative (modelled plan), never surveyed asset locations.
 */

export function showDeviceIn3D(m: BuildingModel, id: string) {
  const d = getDevice(m, id)
  if (!d) return
  if (getUi().active) exitExplore()
  const nonce = live.state.cameraNonce + 1
  if (d.equipmentIndex !== undefined) {
    setLive({ equipment: id, room: null, floor: d.floor <= m.floors ? d.floor : null, viewMode: 'equipment', layer: 'equipment', cameraNonce: nonce })
  } else if (d.roomId) {
    setLive({ room: d.roomId, floor: d.floor, equipment: id, viewMode: 'room', layer: d.category === 'hvac' ? 'temperature' : 'energy', cameraNonce: nonce })
  } else if (d.floor >= 1) {
    setLive({ floor: d.floor, room: null, equipment: id, viewMode: 'floor', layer: 'energy', cameraNonce: nonce })
  } else setLive({ floor: null, room: null, equipment: id, viewMode: 'exterior', layer: 'energy', cameraNonce: nonce })
  document.querySelector('.live-scene')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
}

/** Where to stand to use a device: floor, position and facing (yaw). */
export function devicePoint(m: BuildingModel, id: string): { floor: number; x: number; z: number; yaw: number; note?: string } | null {
  const d = getDevice(m, id)
  if (!d) return null
  const face = (x: number, z: number, tx: number, tz: number) => Math.atan2(-(tx - x), -(tz - z))
  const fromSpot = (f: number, did: string) => {
    const w = worldOf(f)
    const s = w.spots.find((x) => x.deviceId === did)
    if (!s) return null
    const x = s.pos[0] + s.normal[0] * 0.95
    const z = s.pos[1] + s.normal[1] * 0.95
    return { floor: f, x, z, yaw: face(x, z, s.pos[0], s.pos[1]) }
  }
  const nearRoom = (f: number, tx: number, tz: number, note?: string) => {
    const w = worldOf(f)
    const r = roomAt(w, tx, tz)
    // the room's own door, otherwise the door closest to the target (plant rooms may be reached via the corridor)
    const door = (r ? w.doors.find((x) => x.roomId === r.id) : null) ?? [...w.doors].sort((a, b) => Math.hypot(a.front[0] - tx, a.front[1] - tz) - Math.hypot(b.front[0] - tx, b.front[1] - tz))[0]
    if (!door) return { floor: f, x: w.spawn.x, z: w.spawn.z, yaw: w.spawn.yaw, note }
    const x = door.hinge[0] + door.along[0] * (DOOR_W / 2) + door.inward[0] * 1.1
    const z = door.hinge[1] + door.along[1] * (DOOR_W / 2) + door.inward[1] * 1.1
    return { floor: f, x, z, yaw: face(x, z, tx, tz), note }
  }
  if (d.category === 'outdoor_lighting') return fromSpot(1, 'EXT-ENT')
  if (d.equipmentIndex !== undefined && d.category !== 'electrical_panel') {
    const e = m.equipment[d.equipmentIndex]
    const [x, , z] = equipmentPosition(m, e)
    if (e.floor > m.floors) {
      // rooftop plant: the visitor is taken to the top-floor plant room (the roof itself is not walkable)
      const tech = m.byFloor[m.floors - 1].find((r) => r.archetype === 'technical')
      const b = tech ? m.boxes.get(tech.id)! : null
      return nearRoom(m.floors, b ? b.x : x, b ? b.z : z, 'Dam avadanlığı: ən yaxın texniki otağa aparıldınız (dam gəzinti üçün açıq deyil).')
    }
    return nearRoom(Math.max(1, e.floor), x, z)
  }
  const s = fromSpot(Math.max(1, Math.min(m.floors, d.floor)), d.id)
  if (s) return s
  if (d.roomId) {
    // HVAC / ventilation: the room's smart panel
    const w = worldOf(d.floor)
    const t = w.thermostats.find((x) => x.roomId === d.roomId)
    if (t) {
      const x = t.pos[0] + t.normal[0] * 0.95
      const z = t.pos[1] + t.normal[1] * 0.95
      return { floor: d.floor, x, z, yaw: face(x, z, t.pos[0], t.pos[1]) }
    }
    const b = m.boxes.get(d.roomId)!
    return nearRoom(d.floor, b.x, b.z)
  }
  return null
}

export function gotoDevice(m: BuildingModel, id: string) {
  const pt = devicePoint(m, id)
  if (!pt) return
  if (!getUi().active) enterExplore(m, pt.floor, null)
  placePlayer(pt.floor, pt.x, pt.z, pt.yaw)
  setUi({ panel: { type: 'device', id } })
  setLive({ equipment: id })
  if (pt.note) toast(pt.note)
}

/** Back to the main entrance (assistant: "Binanın girişinə qayıt"). */
export function gotoEntrance(m: BuildingModel) {
  const L = siteLayout(m)
  if (!getUi().active) enterExplore(m, 1, null)
  placePlayer(1, 0, L.entrance.z0 + 6, 0)
}

// test / automation hook (read-only navigation helpers; no credentials, nothing sent anywhere)
if (typeof window !== 'undefined') (window as unknown as { __wattsonNav: unknown }).__wattsonNav = { gotoDevice, showDeviceIn3D, devicePoint }
