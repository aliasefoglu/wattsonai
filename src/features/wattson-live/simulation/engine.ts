import type { BuildingModel } from './building'
import { calendarDay, comfortBand, DEFAULT_COMFORT_POLICY as P, occupiedSetpoints, permittedRange, seasonOf, targetSetpoints, standbySetpoints, withDeadband, type DayType } from './controlPolicy'
import { OccupancyModel, dayStart } from './occupancyModel'
import { rand01 } from './rng'
import { HOUR, MIN, REPLAY_FAULTS, type BaselineFaults, type ScenarioDef } from './scenarios'
import { THERMAL_ASSUMPTIONS as A, chillerCop, heatPumpCop, solarKwPerM2, terminalOutput } from './thermalModel'
import { AUTO, ControlArrays, compileControls, COR, DAYLIGHT_KW_M2, EXT, HVAC, OUTDOOR, PC, type OverrideMap } from './controls'
import type { ControlView, EquipmentState, Metrics, PolicyKey, Reservation, RoomMode, RoomState, Season, SimulationState } from './types'

/** Hourly series of an uploaded dataset, for historical replay (measured building-level values). */
export interface ReplayData {
  t0: number
  temp: number[]
  occ: (number | null)[] | null
  actual: (number | null)[]
  expected: number[]
  workday: number[]
  event: string[]
}

export const MODE_CODES: RoomMode[] = ['occupied', 'preparing', 'standby', 'holiday', 'maintenance']

/** Exogenous inputs, shared by both control policies so a comparison differs ONLY in control. */
export interface StepContext {
  t: number
  dtMin: number
  minuteOfDay: number
  dayMs: number
  dayType: DayType
  outdoor: number
  mean24: number
  season: Season
  solar: number
  occ: Float32Array
  /** next reservation start per room index (ms), only for reservations that have not ended */
  nextStart: Map<number, number>
  bmsSchedule: boolean
  /** user target temperature per room (thermostat / reservation preference); NaN = automatic */
  target: Float32Array
}

const emptyMetrics = (): Metrics => ({ energyKwh: 0, peakKw: 0, comfortViolationMin: 0, equipmentHours: 0, heatingCoolingConflictMin: 0 })

export class Engine {
  readonly n: number
  policies = new Map<PolicyKey, number>() // policy → time it was applied (ms)
  T: Float32Array
  heatSp: Float32Array
  coolSp: Float32Array
  lights: Uint8Array
  vent: Uint8Array // 0 off, 1 min, 2 full
  heat: Float32Array
  cool: Float32Array
  lightKw: Float32Array
  plugKw: Float32Array
  hvacKw: Float32Array
  fanKw: Float32Array
  waste: Float32Array
  mode: Uint8Array
  emptyMin: Float32Array
  hadOcc: Uint8Array
  comfort: Int8Array // -1 not assessed, 0 violation, 1 ok
  co2: Float32Array // estimated indoor CO₂ (ppm) from occupancy and ventilation — model, not a sensor
  conflict: Uint8Array
  // plant
  eqPower: Float32Array
  eqExpected: Float32Array
  eqEff: Float32Array
  eqHealth: Float32Array
  eqHours: Float32Array
  eqStatus: Uint8Array // 0 normal 1 warning 2 fault 3 off
  totalKw = 0
  commonKw = 0
  /** manual device controls — only the Wattson-controlled run receives them (null = conventional reference) */
  ctl: ControlArrays | null = null
  /** actual blind position 0 open … 1 closed */
  blind: Float32Array
  /** computers: -1 automatic (follows people), 0 off, 1 sleep, 2 on */
  pcState: Int8Array
  /** meeting-room display: 0 off, 1 on */
  displayOn: Uint8Array
  /** outdoor circuits: output level 0…1 and electrical power */
  outdoorLevel: Float32Array
  outdoorKw = 0
  /** outdoor lighting burning in daylight (kW) */
  outdoorWasteKw = 0
  pumpKw = 0
  serverKw = 0
  /** corridor (common) electrical load per floor, kW */
  floorCommonKw: Float32Array
  private roomAhu: Int32Array
  metrics: Metrics = emptyMetrics()
  private roomChiller: Int32Array
  private chillerIdx: number[]
  private conflictRooms: Uint8Array
  private forgotten: Uint8Array
  private forgottenDay = -1
  private serverIdx: number
  private served: number[][]

  constructor(readonly kind: ControlView, private m: BuildingModel, private faults: BaselineFaults, private seed: number, private scenarioStart: number) {
    const n = (this.n = m.rooms.length)
    this.T = new Float32Array(n)
    this.heatSp = new Float32Array(n)
    this.coolSp = new Float32Array(n)
    this.lights = new Uint8Array(n)
    this.vent = new Uint8Array(n)
    this.heat = new Float32Array(n)
    this.cool = new Float32Array(n)
    this.lightKw = new Float32Array(n)
    this.plugKw = new Float32Array(n)
    this.hvacKw = new Float32Array(n)
    this.fanKw = new Float32Array(n)
    this.waste = new Float32Array(n)
    this.mode = new Uint8Array(n)
    this.emptyMin = new Float32Array(n).fill(1e6)
    this.hadOcc = new Uint8Array(n)
    this.comfort = new Int8Array(n).fill(-1)
    this.co2 = new Float32Array(n).fill(450)
    this.conflict = new Uint8Array(n)
    this.forgotten = new Uint8Array(n)
    const ne = m.equipment.length
    this.eqPower = new Float32Array(ne)
    this.eqExpected = new Float32Array(ne)
    this.eqEff = new Float32Array(ne)
    this.eqHealth = new Float32Array(ne).fill(1)
    this.eqHours = new Float32Array(ne)
    this.eqStatus = new Uint8Array(ne)
    this.chillerIdx = m.equipment.map((e, i) => (e.type === 'chiller' ? i : -1)).filter((i) => i >= 0)
    this.roomChiller = new Int32Array(n).fill(this.chillerIdx[0] ?? -1)
    for (const ci of this.chillerIdx) for (const id of m.equipment[ci].servedRoomIds) {
      const ri = m.roomIndex.get(id)
      if (ri !== undefined) this.roomChiller[ri] = ci
    }
    this.served = m.equipment.map((e) => e.servedRoomIds.map((id) => m.roomIndex.get(id)).filter((x): x is number => x !== undefined))
    this.blind = new Float32Array(n)
    this.pcState = new Int8Array(n).fill(-1)
    this.displayOn = new Uint8Array(n)
    this.outdoorLevel = new Float32Array(OUTDOOR.length)
    this.floorCommonKw = new Float32Array(m.floors)
    this.roomAhu = new Int32Array(n).fill(-1)
    m.equipment.forEach((e, k) => {
      if (e.type !== 'ahu') return
      for (const id of e.servedRoomIds) {
        const ri = m.roomIndex.get(id)
        if (ri !== undefined) this.roomAhu[ri] = k
      }
    })
    this.conflictRooms = new Uint8Array(n)
    for (const id of faults.conflictRooms(m)) {
      const ri = m.roomIndex.get(id)
      if (ri !== undefined) this.conflictRooms[ri] = 1
    }
    this.serverIdx = m.rooms.findIndex((r) => r.archetype === 'server')
    this.hpIdx = m.equipment.findIndex((e) => e.type === 'boiler')
    this.pumpIdx = m.equipment.findIndex((e) => e.type === 'pump')
  }
  private hpIdx: number
  private pumpIdx: number

  init(T0: number) {
    this.T.fill(T0)
    if (this.serverIdx >= 0) this.T[this.serverIdx] = 22
  }

  resetMetrics() {
    this.metrics = emptyMetrics()
    this.eqHours.fill(0)
  }

  active(k: PolicyKey, t: number) {
    const a = this.policies.get(k)
    return a !== undefined && t >= a
  }

  isConflictRoom(i: number) {
    return this.conflictRooms[i] === 1
  }

  chillerHealth(eqi: number, t: number) {
    const f = this.faults.chillerDegradation
    if (!f || this.m.equipment[eqi].id !== f.id) return 1
    if (this.active('maintenance', t)) return 1 // explicitly hypothetical repair (simulation only)
    if (this.ctl?.eqMaint[eqi]) return 1 // hypothetical maintenance of this unit (simulation only)
    const k = Math.max(0, Math.min(1, (t - this.scenarioStart) / (f.overH * HOUR)))
    return 1 - (1 - f.toHealth) * k
  }

  /** Lead time (minutes) needed to bring a room to its occupied setpoints before a reservation, from the RC model. */
  leadMinutes(i: number, c: StepContext, gains: number) {
    const r = this.m.rooms[i]
    const tg = c.target[i]
    const sp = Number.isNaN(tg) ? occupiedSetpoints(c.season) : targetSetpoints(tg, c.season)
    const C = r.areaM2 * A.capacitanceKwhPerCm2
    const f = r.type === 'meeting' ? A.meetingCapacityFactor : 1
    const coolNeed = this.T[i] - sp.cool
    const heatNeed = sp.heat - this.T[i]
    let h = 0
    if (coolNeed > 0) h = (coolNeed * C) / Math.max(r.areaM2 * A.coolingCapacityKwPerM2 * f - Math.max(gains, 0), r.areaM2 * 0.02)
    else if (heatNeed > 0) h = (heatNeed * C) / Math.max(r.areaM2 * A.heatingCapacityKwPerM2 * f + Math.min(gains, 0), r.areaM2 * 0.02)
    return Math.min(P.maxPreconditioningMinutes, Math.max(P.preconditioningMinutes, h * 60 * 1.2 + 5))
  }

  step(c: StepContext) {
    const m = this.m
    const dt = c.dtMin
    const dtH = dt / 60
    const rooms = m.rooms
    if (this.forgottenDay !== c.dayMs) {
      this.forgottenDay = c.dayMs
      this.hadOcc.fill(0)
      for (let i = 0; i < this.n; i++) this.forgotten[i] = rand01(this.seed, c.dayMs, 'forgot', rooms[i].id) < this.faults.forgottenLightsShare ? 1 : 0
    }
    const health = this.chillerIdx.map((ci) => this.chillerHealth(ci, c.t))
    const healthOf = new Map(this.chillerIdx.map((ci, k) => [ci, health[k]]))
    const copH = heatPumpCop(2.8, c.outdoor)
    const occSp = occupiedSetpoints(c.season)
    const stbSp = standbySetpoints(c.season)
    const band = comfortBand(c.season)
    const calStandby = this.active('calendarStandby', c.t) && (c.dayType === 'holiday' || c.dayType === 'weekend')
    const pEmpty = this.active('standbyEmpty', c.t)
    const pPre = this.active('precondition', c.t)
    const pDead = this.active('deadband', c.t)
    const lateLights = c.minuteOfDay < 23 * 60
    let total = 0
    let violation = 0
    let conflictMin = 0
    for (let i = 0; i < this.n; i++) {
      const r = rooms[i]
      const o = c.occ[i]
      if (o > 0) {
        this.emptyMin[i] = 0
        this.hadOcc[i] = 1
      } else this.emptyMin[i] += dt
      const C = r.areaM2 * A.capacitanceKwhPerCm2
      if (i === this.serverIdx) {
        // server room: constant IT load, cooled by its own unit (CRAC) to 22 °C
        this.plugKw[i] = (r.areaM2 * r.plugWm2) / 1000
        this.lightKw[i] = o > 0 ? (r.areaM2 * r.lightingWm2) / 1000 : 0
        this.hvacKw[i] = 0
        this.fanKw[i] = 0
        this.heat[i] = 0
        this.cool[i] = this.plugKw[i]
        this.T[i] = 22
        this.heatSp[i] = 18
        this.coolSp[i] = 24
        this.mode[i] = 0
        this.comfort[i] = -1
        this.waste[i] = 0
        this.lights[i] = o > 0 ? 1 : 0
        this.vent[i] = 1
        total += this.plugKw[i] + this.lightKw[i]
        continue
      }
      let occMode: boolean
      let lightsOn: boolean
      let vent: number
      let prep = false
      let holidayMode = false
      const empty = o === 0 && this.emptyMin[i] >= P.emptyRoomDelayMinutes
      if (r.type === 'technical') {
        occMode = false
        lightsOn = o > 0
        vent = 1
      } else {
        // ---- conventional BMS behaviour (both policies start from it)
        if (r.essential) {
          occMode = true
          lightsOn = true
          vent = 1
        } else if (r.type === 'meeting') {
          occMode = o > 0 || this.emptyMin[i] < 20 // presence sensor with a 20-minute hold
          lightsOn = o > 0 || (this.hadOcc[i] === 1 && this.forgotten[i] === 1 && c.bmsSchedule)
          vent = occMode ? 2 : c.bmsSchedule ? 1 : 0
        } else {
          occMode = c.bmsSchedule
          lightsOn = this.faults.lightsOnTimer
            ? c.bmsSchedule
            : o > 0 || (c.bmsSchedule && this.hadOcc[i] === 1) || (!c.bmsSchedule && this.hadOcc[i] === 1 && this.forgotten[i] === 1 && lateLights)
          vent = c.bmsSchedule ? 2 : o > 0 ? 1 : 0
        }
        // ---- Wattson policies (only in the engine where they were applied)
        if (calStandby && !r.essential && o === 0) {
          occMode = false
          lightsOn = false
          vent = 1
          holidayMode = true
        }
        if (pEmpty && !r.essential) {
          if (o > 0) {
            occMode = true
            lightsOn = true
            vent = 2
          } else if (empty) {
            occMode = false
            lightsOn = false
            vent = c.bmsSchedule ? 1 : 0
          }
        }
        if (pPre && r.type === 'meeting') {
          if (empty) {
            occMode = false
            lightsOn = false
            vent = c.bmsSchedule ? 1 : 0
          }
          const ns = c.nextStart.get(i)
          if (ns !== undefined && o === 0 && c.t < ns) {
            const g0 = r.facadeM2 * A.envelopeKwPerCm2Facade * (c.outdoor - this.T[i]) + (r.facadeM2 * A.windowToWallRatio * A.solarHeatGainCoefficient * c.solar * r.solarFactor)
            if (c.t >= ns - this.leadMinutes(i, c, g0) * MIN) {
              prep = true
              occMode = true
              lightsOn = false
              vent = 1
            }
          }
        }
      }
      // ---- manual device controls and the newer automatic policies (Wattson run only)
      const ct = this.ctl
      let hvacMode: number = AUTO
      let blind = 0
      let pcMode: number = AUTO
      let bright = 1
      if (ct && r.type !== 'technical' && !r.essential) {
        if (ct.light[i] >= 0) lightsOn = ct.light[i] === 1
        bright = ct.bright[i]
        hvacMode = ct.hvac[i]
        if (ct.vent[i] >= 0) vent = ct.vent[i]
        pcMode = ct.pc[i]
        blind = ct.blinds[i]
        if (ct.blindsAuto[i] && this.active('solarBlinds', c.t) && r.facadeM2 > 0) {
          const s = c.solar * r.solarFactor
          blind = c.season === 'winter' ? 0 : s > 0.3 ? (o > 0 ? 0.65 : 0.9) : s > 0.12 ? 0.4 : 0
        }
        if (pcMode === AUTO && this.active('pcStandby', c.t) && !c.bmsSchedule && o === 0 && (r.type === 'office' || r.type === 'common')) pcMode = PC.sleep
        if (hvacMode === HVAC.off || hvacMode === HVAC.standby) occMode = false
      }
      // required minimum ventilation is protected for every occupied room, whatever the control source
      if (o > 0 && vent < 1) vent = 1
      this.blind[i] = blind
      this.pcState[i] = pcMode
      let sp = occMode ? occSp : stbSp
      if (r.type === 'technical') sp = { heat: 14, cool: 30 }
      if (this.conflictRooms[i] && occMode && !holidayMode) sp = pDead ? occSp : { heat: 23, cool: 22 }
      // a person's thermostat target (or a reservation's comfort preference) replaces the occupied setpoints
      const tg = c.target[i]
      if (!Number.isNaN(tg) && occMode && !holidayMode && r.type !== 'technical') sp = targetSetpoints(tg, c.season)
      if (hvacMode === HVAC.off) sp = { heat: P.freezeProtectionC, cool: P.overheatProtectionC }
      else if (hvacMode === HVAC.standby) sp = stbSp
      else if (hvacMode === HVAC.heat) sp = { heat: sp.heat, cool: P.overheatProtectionC }
      else if (hvacMode === HVAC.cool) sp = { heat: P.freezeProtectionC, cool: sp.cool }
      else if (hvacMode === HVAC.eco) sp = { heat: sp.heat - 1, cool: sp.cool + 1 }
      if (pDead) sp = withDeadband(sp.heat, sp.cool)
      const heatSp = Math.max(sp.heat, P.freezeProtectionC)
      const coolSp = Math.min(sp.cool, P.overheatProtectionC)
      this.heatSp[i] = heatSp
      this.coolSp[i] = coolSp
      this.lights[i] = lightsOn ? 1 : 0
      this.vent[i] = vent
      // ---- physics
      const ahu = this.roomAhu[i]
      const ahuSpeed = ct && ahu >= 0 ? ct.eqSpeed[ahu] : 1
      const demandVent = ct !== null && this.active('demandVent', c.t)
      let flow = vent === 2 ? Math.max(r.areaM2 * (demandVent ? A.ventMinM3hPerM2 : A.ventFullM3hPerM2), o * A.ventPerPersonM3h) : vent === 1 ? r.areaM2 * A.ventMinM3hPerM2 : 0
      // AHU fan speed scales the supplied air; occupied rooms keep at least 60 % of the per-person rate
      flow = Math.max(flow * ahuSpeed, o > 0 ? o * A.ventPerPersonM3h * 0.6 : 0)
      const T = this.T[i]
      let light = lightsOn ? ((r.areaM2 * r.lightingWm2) / 1000) * bright : 0
      // daylight-aware dimming (facade rooms, automatic lighting only)
      if (light > 0 && ct && ct.light[i] === AUTO && this.active('daylight', c.t) && r.facadeM2 > 0) light *= 1 - 0.55 * Math.min(1, c.solar / 0.35) * (1 - 0.85 * blind)
      const pBase = (r.areaM2 * r.plugWm2) / 1000
      let plug = r.type === 'technical' ? pBase : pBase * (0.15 + 0.85 * Math.min(1, o / Math.max(r.capacity, 1)))
      if (r.type !== 'technical' && pcMode !== AUTO) plug = pcMode === PC.on ? pBase * (0.15 + 0.85 * Math.max(0.7, Math.min(1, o / Math.max(r.capacity, 1)))) : pcMode === PC.sleep ? pBase * 0.06 : pBase * 0.03
      if (r.type === 'meeting') {
        const ds = ct ? ct.display[i] : AUTO
        const on = ds === AUTO ? o > 0 : ds === 1
        this.displayOn[i] = on ? 1 : 0
        plug += on ? 0.25 : 0.004 // presentation display (modelled rating) vs standby
      }
      const UA = r.facadeM2 * A.envelopeKwPerCm2Facade + r.areaM2 * A.leakKwPerCm2
      // solarHeatGain = irradiance · window area · SHGC · shading factor (blinds cut up to 80 %)
      const solar = r.facadeM2 * A.windowToWallRatio * A.solarHeatGainCoefficient * c.solar * r.solarFactor * (1 - 0.8 * blind)
      const ventHeat = flow * A.airKwhPerM3C * (c.outdoor - T) * (1 - A.heatRecovery)
      // CO₂ mass balance (exact exponential step; 0.018 m³/h CO₂ per seated adult, outdoor 420 ppm)
      {
        const V = r.areaM2 * 2.7
        const q = flow + r.areaM2 * 0.1 // + infiltration
        const eq = 420 + (o * 0.018 * 1e6) / Math.max(q, 0.1)
        this.co2[i] = eq + (this.co2[i] - eq) * Math.exp((-q * dtH) / V)
      }
      const gains = UA * (c.outdoor - T) + o * A.sensibleHeatPerPersonKw + light + plug + solar + ventHeat
      const ci0 = this.roomChiller[i]
      const ecoC = ct && ci0 >= 0 && ct.eqEco[ci0] ? 1 : 0
      const hpK = this.hpIdx
      const ecoH = ct && hpK >= 0 && ct.eqEco[hpK] ? 1 : 0
      const fs = ct ? ct.fan[i] : 1
      const f = (r.type === 'meeting' ? A.meetingCapacityFactor : 1) * (0.4 + 0.6 * fs)
      const out = terminalOutput(T, gains, C, heatSp, coolSp, r.areaM2 * A.heatingCapacityKwPerM2 * f * (ecoH ? 0.9 : 1), r.areaM2 * A.coolingCapacityKwPerM2 * f * (ecoC ? 0.9 : 1))
      this.T[i] = T + ((gains + out.heat - out.cool) * dtH) / Math.max(C, 0.01)
      const ci = this.roomChiller[i]
      const copC = chillerCop(3.2, healthOf.get(ci) ?? 1, c.outdoor) * (ecoC ? 1.08 : 1)
      const hvac = out.cool / copC + out.heat / (copH * (ecoH ? 1.06 : 1))
      const fan = flow * A.fanKwPerM3h * ahuSpeed * ahuSpeed
      this.heat[i] = out.heat
      this.cool[i] = out.cool
      this.lightKw[i] = light
      this.plugKw[i] = plug
      this.hvacKw[i] = hvac
      this.fanKw[i] = fan
      this.mode[i] = prep ? 1 : holidayMode ? 3 : occMode ? 0 : 2
      // ---- comfort: assessed from the simulated temperature of occupied rooms, independently of energy
      if (o > 0 && r.type !== 'technical') {
        const ok = this.T[i] >= band.lo && this.T[i] <= band.hi
        this.comfort[i] = ok ? 1 : 0
        if (!ok) violation += dt
      } else this.comfort[i] = -1
      const both = out.heat > 0.05 && out.cool > 0.05
      this.conflict[i] = both ? 1 : 0
      if (both) conflictMin += dt
      // ---- load that serves nobody: empty-room lighting / occupied-mode HVAC / full ventilation, and conflict
      let w = 0
      if (empty && !prep && !r.essential && r.type !== 'technical') {
        w += light
        if (occMode) w += hvac
        if (vent === 2) w += fan - r.areaM2 * A.ventMinM3hPerM2 * A.fanKwPerM3h
      }
      if (both) w += Math.min(out.heat, out.cool) * (1 / copC + 1 / copH)
      this.waste[i] = w
      total += light + plug + hvac + fan
    }
    // ---- shared building loads (corridors, lifts, emergency lighting, pumps, server cooling)
    const day = c.bmsSchedule || c.dayType === 'workday' || c.dayType === 'short'
    const common = m.commonAreaM2 * (day && c.minuteOfDay >= 7 * 60 && c.minuteOfDay < 20 * 60 ? 0.006 : 0.0025)
    // corridor lighting ≈ 55 % of the common load; a "reduced" floor halves it (emergency lighting always stays on)
    let commonKw = 0
    for (let f = 0; f < m.floors; f++) {
      const share = common / m.floors
      const v = share * (this.ctl && this.ctl.corridor[f] === COR.reduced ? 1 - 0.55 * 0.5 : 1)
      this.floorCommonKw[f] = v
      commonKw += v
    }
    this.commonKw = commonKw
    let thermal = 0
    for (let i = 0; i < this.n; i++) thermal += this.heat[i] + this.cool[i]
    const pk = this.pumpIdx
    const ps = this.ctl && pk >= 0 ? this.ctl.eqSpeed[pk] : 1
    const pumpKw = thermal * 0.03 * ps * ps
    const serverKw = this.serverIdx >= 0 ? this.cool[this.serverIdx] / 3.0 : 0
    this.pumpKw = pumpKw
    this.serverKw = serverKw
    // ---- outdoor circuits (modelled ratings): conventional timer unless changed
    const dark = c.solar < DAYLIGHT_KW_M2
    const hour = c.minuteOfDay / 60
    let outKw = 0
    let outWaste = 0
    OUTDOOR.forEach((o, k) => {
      let mode: number = this.ctl ? this.ctl.outdoor[k] : EXT.timer
      if (mode === EXT.timer && this.ctl && this.active('exteriorAuto', c.t)) mode = EXT.auto
      let lv = 0
      if (mode === EXT.timer) lv = hour >= 18 || hour < 7 ? 1 : 0
      else if (mode === EXT.auto) lv = dark ? (hour >= 23 || hour < 6 ? (o.security ? 0.5 : 0) : 1) : 0
      else if (mode === EXT.on) lv = 1
      else lv = o.security && dark ? 0.3 : 0 // security lighting cannot be switched fully off at night
      this.outdoorLevel[k] = lv
      outKw += o.kw * lv
      if (!dark) outWaste += o.kw * lv
    })
    this.outdoorKw = outKw
    this.outdoorWasteKw = outWaste
    total += this.commonKw + pumpKw + serverKw + outKw
    // ---- equipment states (derived from the room loads they serve)
    m.equipment.forEach((e, k) => {
      const ids = this.served[k]
      let p = 0
      let exp = 0
      if (e.type === 'chiller') {
        const h = healthOf.get(k) ?? 1
        const cn = chillerCop(e.nominalEfficiency, 1, c.outdoor)
        const ca = chillerCop(e.nominalEfficiency, h, c.outdoor)
        let q = 0
        for (const i of ids) if (i !== this.serverIdx) q += this.cool[i]
        p = q / ca
        exp = q / cn
        this.eqEff[k] = ca
        this.eqHealth[k] = h
      } else if (e.type === 'boiler') {
        let q = 0
        for (const i of ids) q += this.heat[i]
        p = q / copH
        exp = p
        this.eqEff[k] = copH
      } else if (e.type === 'ahu') {
        for (const i of ids) p += this.fanKw[i]
        exp = p
        this.eqEff[k] = 1
      } else if (e.type === 'pump') {
        p = pumpKw
        exp = p
        this.eqEff[k] = 1
      } else if (e.type === 'panel') {
        for (const i of ids) p += this.lightKw[i] + this.plugKw[i]
        exp = p
        this.eqEff[k] = 1
      } else if (e.type === 'server_cooling') {
        p = serverKw
        exp = p
        this.eqEff[k] = 3.0
      }
      this.eqPower[k] = p
      this.eqExpected[k] = exp
      const h = this.eqHealth[k]
      this.eqStatus[k] = p < 0.05 ? 3 : h < 0.7 ? 2 : h < 0.88 ? 1 : 0
      if (p >= 0.05 && e.type !== 'panel') {
        this.eqHours[k] += dtH
        this.metrics.equipmentHours += dtH
      }
    })
    this.totalKw = total
    this.metrics.energyKwh += total * dtH
    this.metrics.peakKw = Math.max(this.metrics.peakKw, total)
    this.metrics.comfortViolationMin += violation
    this.metrics.heatingCoolingConflictMin += conflictMin
  }
}

// ---------------------------------------------------------------- the paired simulation
export interface TwinOptions {
  seed: number
  scenario: ScenarioDef
  startMs: number
  replay: ReplayData | null
  reservations: Reservation[]
  /** synthetic weather; defaults to the scenario's own */
  weather?: { meanC: number; ampC: number }
  /** user thermostat targets carried over a rebuild (roomId → °C) */
  manual?: Record<string, number>
  /** manual device controls carried over a rebuild */
  controls?: OverrideMap
}

export class Twin {
  t: number
  readonly startMs: number
  readonly base: Engine
  readonly opt: Engine
  readonly occModel: OccupancyModel
  occ: Float32Array
  occTotal = 0
  outdoor = 0
  mean24 = 0
  /** modelled solar irradiance now (kW/m²) */
  solarNow = 0
  season: Season | null = null
  day: { type: DayType; label: string } = { type: 'workday', label: '' }
  measured: SimulationState['measured']
  reservations: Reservation[]
  /** user thermostat targets by room id (°C) — exogenous, so both control runs receive them */
  manual = new Map<string, number>()
  /** manual device controls (counterfactual; Wattson run only) */
  controls: OverrideMap = {}
  private ctlDirty = true
  private ctlNext = Infinity
  private target: Float32Array
  private carry = 0

  constructor(readonly m: BuildingModel, readonly o: TwinOptions) {
    this.startMs = o.startMs
    this.t = o.startMs
    this.reservations = o.reservations
    const faults = o.replay ? REPLAY_FAULTS : o.scenario.faults
    this.base = new Engine('baseline', m, faults, o.seed, o.startMs)
    this.opt = new Engine('wattson', m, faults, o.seed, o.startMs)
    this.occModel = new OccupancyModel(m, o.seed)
    this.occ = new Float32Array(m.rooms.length)
    this.target = new Float32Array(m.rooms.length).fill(NaN)
    if (o.manual) for (const [id, v] of Object.entries(o.manual)) this.manual.set(id, v)
    this.opt.ctl = new ControlArrays(m.rooms.length, m.equipment.length, m.floors)
    this.preroll()
    if (o.controls) this.setControls(o.controls)
  }

  // ---- exogenous inputs
  private replayIndex(ms: number) {
    const r = this.o.replay!
    return Math.max(0, Math.min(r.temp.length - 1, (ms - r.t0) / HOUR))
  }

  outdoorAt(ms: number): number {
    const r = this.o.replay
    if (r) {
      const x = this.replayIndex(ms)
      const i = Math.floor(x)
      const j = Math.min(r.temp.length - 1, i + 1)
      return r.temp[i] + (r.temp[j] - r.temp[i]) * (x - i)
    }
    const w = this.o.weather ?? this.o.scenario.weather
    const h = ((ms / HOUR) % 24 + 24) % 24
    return w.meanC + w.ampC * Math.cos((2 * Math.PI * (h - 15)) / 24)
  }

  mean24At(ms: number) {
    let s = 0
    for (let k = 0; k < 24; k++) s += this.outdoorAt(ms - k * HOUR)
    return s / 24
  }

  dayAt(ms: number): { type: DayType; label: string } {
    const r = this.o.replay
    const cal = calendarDay(ms)
    if (r) {
      const i = Math.round(this.replayIndex(ms))
      if (r.workday[i] === 1) return { type: 'workday', label: 'İş günü (datasetə görə)' }
      const wd = new Date(ms).getUTCDay()
      if (wd === 0 || wd === 6) return { type: 'weekend', label: cal.type === 'weekend' ? cal.label : 'İstirahət günü' }
      return { type: 'holiday', label: cal.type === 'holiday' ? cal.label : 'Qeyri-iş günü (datasetə görə)' }
    }
    return cal
  }

  bmsSchedule(ms: number, dt: DayType) {
    const f = this.o.replay ? REPLAY_FAULTS : this.o.scenario.faults
    const cfg = this.m.cfg
    const runs = dt === 'workday' || dt === 'short' || (dt === 'holiday' && f.bmsIgnoresHoliday)
    if (!runs) return false
    const mod = (ms - dayStart(ms)) / MIN
    return mod >= (cfg.work_start_hour - f.scheduleLeadH) * 60 && mod < (cfg.work_end_hour + f.scheduleLagH - (dt === 'short' ? 1 : 0)) * 60
  }

  allReservations(dayMs: number, dt: DayType) {
    return [...this.occModel.meetingsOn(dayMs, dt, this.reservations), ...this.reservations]
  }

  private context(dtMin: number): StepContext {
    const t = this.t
    const dayMs = dayStart(t)
    this.day = this.dayAt(t)
    this.outdoor = this.outdoorAt(t)
    this.mean24 = this.mean24At(t)
    this.season = seasonOf(this.mean24, this.season)
    let measuredOcc: number | null = null
    const r = this.o.replay
    if (r) {
      const i = Math.round(this.replayIndex(t))
      measuredOcc = r.occ ? r.occ[i] : null
      const hi = Math.floor(this.replayIndex(t))
      this.measured = { buildingKw: r.actual[hi], expectedKw: r.expected[hi] ?? null, occupancy: measuredOcc, findingIds: r.event[hi] ? r.event[hi].split(/[,;\s]+/).filter(Boolean) : [] }
    }
    this.occTotal = this.occModel.compute(t, this.day.type, this.reservations, this.occ, measuredOcc)
    const nextStart = new Map<number, number>()
    this.target.fill(NaN)
    for (const [id, v] of this.manual) {
      const ri = this.m.roomIndex.get(id)
      if (ri !== undefined) this.target[ri] = v
    }
    const pr = permittedRange(this.season ?? 'transition')
    for (const res of this.allReservations(dayMs, this.day.type)) {
      if (res.endTime <= t) continue
      const ri = this.m.roomIndex.get(res.roomId)
      if (ri === undefined) continue
      const cur = nextStart.get(ri)
      if (cur === undefined || res.startTime < cur) nextStart.set(ri, res.startTime)
      // the comfort preference of the next / current reservation drives preconditioning and the meeting itself
      if (res.preferredTemperatureC !== undefined && res.startTime - 2 * HOUR <= t && (cur === undefined || res.startTime <= cur))
        this.target[ri] = Math.max(pr.lo, Math.min(pr.hi, res.preferredTemperatureC))
    }
    this.solarNow = solarKwPerM2(new Date(t))
    return {
      t, dtMin, minuteOfDay: (t - dayMs) / MIN, dayMs, dayType: this.day.type, outdoor: this.outdoor, mean24: this.mean24, season: this.season,
      solar: this.solarNow, occ: this.occ, nextStart, bmsSchedule: this.bmsSchedule(t, this.day.type), target: this.target,
    }
  }

  /** Replace the manual control set (recompiled before the next step). */
  setControls(o: OverrideMap) {
    this.controls = o
    this.ctlDirty = true
  }

  /** Re-evaluate the controlled run at the current instant (no time passes) so a control change is visible at once. */
  refresh() {
    this.ctlDirty = true
    this.compile()
    this.opt.step(this.context(0))
  }

  private compile() {
    if (!this.ctlDirty && this.t < this.ctlNext) return
    compileControls(this.m, this.controls, this.t, this.opt.ctl!)
    let next = Infinity
    for (const ov of Object.values(this.controls)) if (ov.until !== null && ov.until > this.t) next = Math.min(next, ov.until)
    this.ctlNext = next
    this.ctlDirty = false
  }

  private stepOnce(dtMin: number) {
    this.compile()
    const c = this.context(dtMin)
    this.base.step(c)
    this.opt.step(c)
    this.t += dtMin * MIN
  }

  /** Warm-up: 8 simulated hours before the start so room temperatures are physically settled; metrics then reset. */
  private preroll() {
    const start = this.startMs
    this.t = start - 8 * HOUR
    const sea = seasonOf(this.mean24At(this.t), null)
    const T0 = sea === 'summer' ? 26 : sea === 'winter' ? 19 : 22
    this.base.init(T0)
    this.opt.init(T0)
    while (this.t < start) this.stepOnce(5)
    const over = this.o.replay ? null : this.o.scenario.initialRoomTemp?.(this.m)
    over?.forEach((temp, id) => {
      const ri = this.m.roomIndex.get(id)
      if (ri !== undefined) {
        this.base.T[ri] = temp
        this.opt.T[ri] = temp
      }
    })
    this.t = start
    this.base.resetMetrics()
    this.opt.resetMetrics()
  }

  /** Advance simulated time in 1-minute steps (independent of the rendering frame rate). */
  advance(minutes: number) {
    this.carry += minutes
    let n = 0
    while (this.carry >= 1 && n < 240) {
      this.stepOnce(1)
      this.carry -= 1
      n++
    }
    if (n >= 240) this.carry = 0
    return n
  }

  /** Run without UI until `ms` (used by tests and "skip to time"). */
  runUntil(ms: number) {
    while (this.t < ms) this.stepOnce(1)
  }

  engine(v: ControlView) {
    return v === 'baseline' ? this.base : this.opt
  }

  roomState(v: ControlView, i: number): RoomState {
    const e = this.engine(v)
    return {
      id: this.m.rooms[i].id, occupancy: this.occ[i], temperatureC: e.T[i], heatingSetpointC: e.heatSp[i], coolingSetpointC: e.coolSp[i],
      lightsOn: e.lights[i] === 1, ventilation: (['off', 'min', 'full'] as const)[e.vent[i]], heatingKw: e.heat[i], coolingKw: e.cool[i],
      lightingPowerKw: e.lightKw[i], hvacPowerKw: e.hvacKw[i], plugLoadKw: e.plugKw[i], ventilationPowerKw: e.fanKw[i], mode: MODE_CODES[e.mode[i]],
      emptyMinutes: e.emptyMin[i], comfortOk: e.comfort[i] < 0 ? null : e.comfort[i] === 1, wasteKw: e.waste[i],
    }
  }

  equipmentState(v: ControlView, k: number): EquipmentState {
    const e = this.engine(v)
    return {
      id: this.m.equipment[k].id, status: (['normal', 'warning', 'fault', 'off'] as const)[e.eqStatus[k]], powerKw: e.eqPower[k], expectedPowerKw: e.eqExpected[k],
      efficiency: e.eqEff[k], healthScore: Math.round(e.eqHealth[k] * 100), operatingHours: e.eqHours[k], source: 'simulated',
    }
  }
}
