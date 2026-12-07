import type { BuildingModel } from './building'

/**
 * Manual device controls of the SIMULATED building (counterfactual state; never sent to real equipment and never
 * written back into measured data). A control is stored as an override with an expiry (manual-override duration):
 * while it is valid it replaces the automatic behaviour of that subsystem in the Wattson-controlled run only, so the
 * conventional run stays the unchanged reference with identical weather, occupancy and reservations.
 */

/** -1 = automatic (BMS / policies). */
export const AUTO = -1

export const LIGHT = { off: 0, on: 1 } as const
export const HVAC = { off: 0, standby: 1, heat: 2, cool: 3, eco: 4 } as const
export const VENT = { off: 0, min: 1, full: 2 } as const
export const PC = { off: 0, sleep: 1, on: 2 } as const
export const EXT = { timer: 0, auto: 1, on: 2, off: 3 } as const
export const COR = { normal: 0, reduced: 1 } as const

export type OverrideValue = string | number | boolean

/** One stored manual setting (serialisable; survives a simulation rebuild). */
export interface Override {
  v: OverrideValue
  /** simulated ms when it was set */
  at: number
  /** simulated ms when automatic control resumes (null = until changed) */
  until: number | null
}

export type OverrideMap = Record<string, Override> // key `${deviceId}:${param}`

/** Outdoor circuits — modelled assumptions (no outdoor sub-metering exists in the dataset). */
export const OUTDOOR = [
  { id: 'EXT-ENT', label: 'Giriş işıqlandırması', kw: 2.2, security: true },
  { id: 'EXT-PRK', label: 'Parkinq işıqlandırması', kw: 4.0, security: true },
  { id: 'EXT-LND', label: 'Landşaft işıqlandırması', kw: 3.0, security: false },
  { id: 'EXT-FCD', label: 'Fasad işıqlandırması', kw: 6.5, security: false },
] as const

/** Compiled, array-based view of the overrides for the engine's inner loop. */
export class ControlArrays {
  light: Int8Array
  bright: Float32Array
  hvac: Int8Array
  fan: Float32Array
  vent: Int8Array
  blinds: Float32Array // 0 open … 1 closed (physical position; also used by the conventional run)
  blindsAuto: Uint8Array
  pc: Int8Array
  display: Int8Array
  eqSpeed: Float32Array
  eqEco: Uint8Array
  eqMaint: Uint8Array
  outdoor: Int8Array
  corridor: Int8Array
  constructor(readonly n: number, readonly ne: number, readonly floors: number) {
    this.light = new Int8Array(n).fill(AUTO)
    this.bright = new Float32Array(n).fill(1)
    this.hvac = new Int8Array(n).fill(AUTO)
    this.fan = new Float32Array(n).fill(1)
    this.vent = new Int8Array(n).fill(AUTO)
    this.blinds = new Float32Array(n)
    this.blindsAuto = new Uint8Array(n).fill(1)
    this.pc = new Int8Array(n).fill(AUTO)
    this.display = new Int8Array(n).fill(AUTO)
    this.eqSpeed = new Float32Array(ne).fill(1)
    this.eqEco = new Uint8Array(ne)
    this.eqMaint = new Uint8Array(ne)
    this.outdoor = new Int8Array(OUTDOOR.length).fill(EXT.timer)
    this.corridor = new Int8Array(floors).fill(COR.normal)
  }
}

const enumOf = (table: Record<string, number>, v: OverrideValue) => (typeof v === 'string' && v in table ? table[v] : AUTO)

/** Compile the valid (non-expired) overrides at simulated time t. */
export function compileControls(m: BuildingModel, o: OverrideMap, t: number, into?: ControlArrays): ControlArrays {
  const c = into ?? new ControlArrays(m.rooms.length, m.equipment.length, m.floors)
  c.light.fill(AUTO)
  c.bright.fill(1)
  c.hvac.fill(AUTO)
  c.fan.fill(1)
  c.vent.fill(AUTO)
  c.blindsAuto.fill(1)
  c.pc.fill(AUTO)
  c.display.fill(AUTO)
  c.eqSpeed.fill(1)
  c.eqEco.fill(0)
  c.eqMaint.fill(0)
  c.outdoor.fill(EXT.timer)
  c.corridor.fill(COR.normal)
  for (const [key, ov] of Object.entries(o)) {
    if (ov.until !== null && t >= ov.until) continue
    const [id, param] = key.split(':')
    const dash = id.indexOf('-')
    const prefix = id.slice(0, dash)
    const rest = id.slice(dash + 1)
    if (['LT', 'HV', 'VT', 'BL', 'PC', 'DS'].includes(prefix) && !rest.endsWith('-COR')) {
      const ri = m.roomIndex.get(rest)
      if (ri === undefined) continue
      if (prefix === 'LT' && param === 'mode') c.light[ri] = enumOf(LIGHT, ov.v)
      else if (prefix === 'LT' && param === 'brightness') c.bright[ri] = Math.max(0.1, Math.min(1, Number(ov.v)))
      else if (prefix === 'HV' && param === 'mode') c.hvac[ri] = enumOf(HVAC, ov.v)
      else if (prefix === 'HV' && param === 'fan') c.fan[ri] = Math.max(0.5, Math.min(1, Number(ov.v)))
      else if (prefix === 'VT' && param === 'mode') c.vent[ri] = enumOf(VENT, ov.v)
      else if (prefix === 'BL' && param === 'position') {
        c.blinds[ri] = Math.max(0, Math.min(1, Number(ov.v)))
        c.blindsAuto[ri] = 0
      } else if (prefix === 'PC' && param === 'mode') c.pc[ri] = enumOf(PC, ov.v)
      else if (prefix === 'DS' && param === 'mode') c.display[ri] = ov.v === 'off' ? 0 : ov.v === 'on' ? 1 : AUTO
    } else if (prefix === 'LT' && rest.endsWith('-COR')) {
      const f = Number(rest.slice(1, 3))
      if (f >= 1 && f <= m.floors) c.corridor[f - 1] = ov.v === 'reduced' ? COR.reduced : COR.normal
    } else if (prefix === 'EXT') {
      const k = OUTDOOR.findIndex((x) => x.id === id)
      if (k >= 0) c.outdoor[k] = enumOf(EXT, ov.v)
    } else {
      const k = m.equipment.findIndex((e) => e.id === id)
      if (k < 0) continue
      if (param === 'speed') c.eqSpeed[k] = Math.max(0.5, Math.min(1, Number(ov.v)))
      else if (param === 'mode') c.eqEco[k] = ov.v === 'eco' ? 1 : 0
      else if (param === 'maintenance') c.eqMaint[k] = ov.v ? 1 : 0
    }
  }
  return c
}

/** Sun altitude proxy: daylight when the modelled irradiance is above a small threshold. */
export const DAYLIGHT_KW_M2 = 0.02
