import { useSyncExternalStore } from 'react'
import type { BuildingModel } from '../simulation/building'
import { live, setLive } from '../simulation/simulationStore'
import { buildWorld, DOOR_W, roomAt, type FloorWorld, type Segment } from './world'

/**
 * "Canlı gəzinti" (explore) state. The walking world is derived from the same building model and reads the same
 * simulation (live.twin); per-frame values live in plain objects (no React re-render per frame), and a small UI
 * snapshot is published only when something visible to the HTML overlay changes.
 */

export type ElevatorState = 'idle' | 'opening' | 'open' | 'closing' | 'moving'
export type CamMode = 'third' | 'first'

export interface Elevator {
  id: string
  /** fractional floor of the cab (1-based) */
  cab: number
  state: ElevatorState
  /** door opening 0 (closed) … 1 (open) */
  door: number
  timer: number
  queue: number[]
}

export type Prompt =
  | { kind: 'door'; id: string; label: string }
  | { kind: 'thermostat'; id: string; label: string }
  | { kind: 'call'; id: string; label: string }
  | { kind: 'panel'; id: string; label: string }
  | { kind: 'equipment'; id: string; label: string }
  | { kind: 'device'; id: string; label: string; spot: string }

export type Panel =
  | { type: 'thermostat'; roomId: string }
  | { type: 'elevator'; id: string }
  | { type: 'device'; id: string }
  | { type: 'devices'; category?: import('../simulation/devices').DeviceCategory }
  | { type: 'center' }
  | null

export interface ExploreUi {
  active: boolean
  floor: number
  camMode: CamMode
  prompt: Prompt | null
  panel: Panel
  roomId: string | null
  elevatorMsg: string | null
  locked: boolean
  help: boolean
  nonce: number
  /** rendering quality (Aşağı / Orta / Yüksək / Ultra), remembered in this browser */
  quality: Quality
  /** opacity of map-layer overlays in the walk-through (0.2–0.8) */
  overlay: number
  /** visitor is outside the building (ground floor campus) */
  outside: boolean
  /** short confirmation shown after a quick action (e.g. light switch) */
  toast: string | null
}
export type Quality = 'low' | 'medium' | 'high' | 'ultra'
function defaultQuality(): Quality {
  try {
    const q = localStorage.getItem('wattson.explore.quality') as Quality | null
    if (q && ['low', 'medium', 'high', 'ultra'].includes(q)) return q
  } catch {
    /* storage unavailable */
  }
  if (typeof window === 'undefined') return 'high'
  const touch = matchMedia('(pointer: coarse)').matches
  if (touch) return 'low'
  // integrated / software GPUs start at "Orta"; discrete GPUs at "Yüksək" (adaptive resolution refines both)
  try {
    const gl = document.createElement('canvas').getContext('webgl2')
    const ext = gl?.getExtension('WEBGL_debug_renderer_info')
    const r = ext && gl ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : ''
    gl?.getExtension('WEBGL_lose_context')?.loseContext()
    if (/nvidia|geforce|radeon rx|amd radeon pro|apple m\d (pro|max|ultra)/i.test(r)) return 'high'
  } catch {
    /* ignore */
  }
  return 'medium'
}
export function setQuality(q: Quality) {
  try {
    localStorage.setItem('wattson.explore.quality', q)
  } catch {
    /* ignore */
  }
  setUi({ quality: q })
}

export const input = { fwd: 0, right: 0, run: false, lookX: 0, lookY: 0 }

export const ex = {
  m: null as BuildingModel | null,
  world: null as FloorWorld | null,
  worlds: new Map<number, FloorWorld>(),
  player: { x: 0, z: 0, yaw: 0, pitch: -0.12, vx: 0, vz: 0, speed: 0, y: 0, inCab: null as string | null, camNear: false, camDist: typeof window !== 'undefined' && window.innerWidth < 700 ? 4.6 : 3.5 },
  /** door state by `${floor}:${roomId}` — kept across camera mode changes and floor changes */
  doors: new Map<string, { open: boolean; a: number }>(),
  elevators: [] as Elevator[],
  /** automatic sliding doors of the main entrance: 0 closed … 1 open */
  entrance: 0,
}

let ui: ExploreUi = { active: false, floor: 1, camMode: 'third', prompt: null, panel: null, roomId: null, elevatorMsg: null, locked: false, help: true, nonce: 0, quality: defaultQuality(), overlay: 0.5, outside: false, toast: null }
const subs = new Set<() => void>()
export function setUi(p: Partial<ExploreUi>) {
  let changed = false
  for (const k of Object.keys(p) as (keyof ExploreUi)[]) if (ui[k] !== p[k]) changed = true
  if (!changed) return
  ui = { ...ui, ...p }
  subs.forEach((f) => f())
}
export function getUi() {
  return ui
}
export function useExplore<T>(sel: (u: ExploreUi) => T): T {
  return useSyncExternalStore(
    (f) => {
      subs.add(f)
      return () => {
        subs.delete(f)
      }
    },
    () => sel(ui),
    () => sel(ui),
  )
}

export function worldOf(f: number): FloorWorld {
  const m = ex.m!
  let w = ex.worlds.get(f)
  if (!w) {
    w = buildWorld(m, f)
    ex.worlds.set(f, w)
  }
  return w
}

// ---------------------------------------------------------------- lifecycle
export function enterExplore(m: BuildingModel, floor: number | null, roomId: string | null) {
  if (ex.m !== m) {
    ex.m = m
    ex.worlds.clear()
    ex.doors.clear()
    ex.elevators = []
  }
  const room = roomId ? m.rooms.find((r) => r.id === roomId) : null
  const f = Math.max(1, Math.min(m.floors, room?.floor ?? floor ?? 1))
  const w = worldOf(f)
  ex.world = w
  if (!ex.elevators.length) ex.elevators = w.elevators.map((e) => ({ id: e.id, cab: 1, state: 'idle', door: 0, timer: 0, queue: [] }))
  const d = room ? w.doors.find((x) => x.roomId === room.id) : null
  if (d) {
    // stand in the corridor facing the selected room's door
    ex.player.x = d.front[0]
    ex.player.z = d.front[1]
    ex.player.yaw = Math.atan2(-d.inward[0], -d.inward[1])
  } else {
    ex.player.x = w.spawn.x
    ex.player.z = w.spawn.z
    ex.player.yaw = w.spawn.yaw
  }
  ex.player.vx = ex.player.vz = ex.player.speed = 0
  ex.player.y = w.y
  ex.player.inCab = null
  setUi({ active: true, floor: f, prompt: null, panel: null, elevatorMsg: null, nonce: ui.nonce + 1 })
}

/** Put the visitor at a position of a floor (navigation from the device list, assistant, control centre). */
export function placePlayer(f: number, x: number, z: number, yaw: number) {
  const w = worldOf(f)
  ex.world = w
  ex.player.x = x
  ex.player.z = z
  ex.player.yaw = yaw
  ex.player.pitch = -0.12
  ex.player.vx = ex.player.vz = ex.player.speed = 0
  ex.player.y = w.y
  ex.player.inCab = null
  setUi({ floor: f, nonce: ui.nonce + 1, prompt: null, roomId: null })
  setLive({ floor: f })
}

let toastTimer: number | null = null
export function toast(text: string) {
  setUi({ toast: text })
  if (toastTimer !== null) window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => setUi({ toast: null }), 3200)
}

export function exitExplore() {
  if (document.pointerLockElement) document.exitPointerLock()
  setUi({ active: false, panel: null, prompt: null, locked: false })
  setLive({ viewMode: ui.floor ? 'floor' : 'exterior', floor: ui.floor, cameraNonce: live.state.cameraNonce + 1 })
}

export function toggleCam() {
  setUi({ camMode: ui.camMode === 'third' ? 'first' : 'third' })
}

// ---------------------------------------------------------------- doors
export function doorState(f: number, roomId: string) {
  const k = `${f}:${roomId}`
  let s = ex.doors.get(k)
  if (!s) {
    s = { open: false, a: 0 }
    ex.doors.set(k, s)
  }
  return s
}

/** Door leaves of the current floor as collision segments (open leaves swing into the room). */
export function doorSegments(w: FloorWorld): Segment[] {
  const out: Segment[] = []
  for (const d of w.doors) {
    const a = (doorState(w.floor, d.roomId).a * Math.PI) / 2
    const dx = Math.cos(a) * d.along[0] + Math.sin(a) * d.inward[0]
    const dz = Math.cos(a) * d.along[1] + Math.sin(a) * d.inward[1]
    out.push({ ax: d.hinge[0], az: d.hinge[1], bx: d.hinge[0] + dx * DOOR_W, bz: d.hinge[1] + dz * DOOR_W })
  }
  return out
}

// ---------------------------------------------------------------- elevators
const DOOR_S = 1.1
const HOLD_S = 6
const FLOOR_S = 1.4

export function elevatorSegments(w: FloorWorld): Segment[] {
  const out: Segment[] = []
  w.elevators.forEach((spec, k) => {
    const e = ex.elevators[k]
    const here = e && Math.abs(e.cab - w.floor) < 0.02
    const open = here ? e.door : 0
    if (open > 0.85) return
    const h = spec.doorWidth / 2
    out.push({ ax: spec.x - h, az: spec.z, bx: spec.x + h, bz: spec.z })
  })
  return out
}

export function callElevator(id: string, floor: number) {
  const e = ex.elevators.find((x) => x.id === id)
  if (!e) return
  if (Math.abs(e.cab - floor) < 0.02 && e.state !== 'moving') {
    if (e.state === 'open') e.timer = 0
    else e.state = 'opening'
    return
  }
  if (!e.queue.includes(floor)) e.queue.push(floor)
}

/** A floor chosen on the cab's panel. */
export function chooseFloor(id: string, floor: number) {
  const e = ex.elevators.find((x) => x.id === id)
  if (!e || e.state === 'moving') return
  if (Math.abs(e.cab - floor) < 0.02) {
    e.state = 'opening'
    return
  }
  e.queue = [floor, ...e.queue.filter((q) => q !== floor)]
  e.state = e.door > 0 ? 'closing' : 'moving'
  setUi({ panel: null })
}

export function elevatorAtFloor(id: string, f: number) {
  const e = ex.elevators.find((x) => x.id === id)
  return !!e && Math.abs(e.cab - f) < 0.02
}

export function stepElevators(dt: number, inDoorway: (id: string) => boolean) {
  for (const e of ex.elevators) {
    switch (e.state) {
      case 'idle':
        if (e.queue.length) e.state = Math.abs(e.cab - e.queue[0]) < 0.02 ? 'opening' : 'moving'
        break
      case 'opening':
        e.door = Math.min(1, e.door + dt / DOOR_S)
        if (e.door >= 1) {
          e.state = 'open'
          e.timer = 0
          e.queue = e.queue.filter((q) => Math.abs(q - e.cab) >= 0.02)
        }
        break
      case 'open':
        e.timer += dt
        // a rider inside holds the doors until a floor is chosen; a person in the doorway always holds them
        if (inDoorway(e.id) || ex.player.inCab === e.id) e.timer = Math.min(e.timer, HOLD_S - 1)
        if (e.timer >= HOLD_S) e.state = 'closing'
        break
      case 'closing':
        if (inDoorway(e.id)) {
          e.state = 'opening'
          break
        }
        e.door = Math.max(0, e.door - dt / DOOR_S)
        if (e.door <= 0) e.state = e.queue.length ? 'moving' : 'idle'
        break
      case 'moving': {
        const target = e.queue[0]
        if (target === undefined) {
          e.state = 'idle'
          break
        }
        const dir = Math.sign(target - e.cab)
        e.cab += dir * (dt / FLOOR_S)
        if ((dir > 0 && e.cab >= target) || (dir < 0 && e.cab <= target) || dir === 0) {
          e.cab = target
          e.state = 'opening'
        }
        break
      }
    }
  }
}

// ---------------------------------------------------------------- room tracking (shared with the inspector)
export function trackRoom() {
  const w = ex.world
  if (!w) return
  const r = roomAt(w, ex.player.x, ex.player.z)
  const id = r?.id ?? null
  if (id !== ui.roomId) {
    setUi({ roomId: id })
    // the inspector shows the room the visitor stands in (no camera jump in the 3D overview)
    if (id) setLive({ room: id, floor: w.floor, equipment: null })
  }
}

// hook for automated browser tests (no data beyond what the page already shows)
function gotoFloor(f: number) {
  const w = worldOf(f)
  ex.world = w
  ex.player.y = w.y
  setUi({ floor: f })
}
if (typeof window !== 'undefined') (window as unknown as { __wattsonExplore: unknown }).__wattsonExplore = { ex, getUi, gotoFloor, setUi, placePlayer, live }
