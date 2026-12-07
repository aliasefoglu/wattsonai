/* Wattson Live simulation acceptance tests (run: npm run test:sim). Pure TypeScript, no browser. */
import { buildModel, DEFAULT_BUILDING, fallbackInventory } from '../src/features/wattson-live/simulation/building'
import { comfortBand, DEFAULT_COMFORT_POLICY, occupiedSetpoints } from '../src/features/wattson-live/simulation/controlPolicy'
import { DecisionSystem } from '../src/features/wattson-live/simulation/decisions'
import { Twin } from '../src/features/wattson-live/simulation/engine'
import { at, demoMeetingRoom, HOUR, MIN, scenarioById, type ScenarioId } from '../src/features/wattson-live/simulation/scenarios'
import { stepTemperature } from '../src/features/wattson-live/simulation/thermalModel'
import { initLive, live, stepMinutes } from '../src/features/wattson-live/simulation/simulationStore'
import { controlDevice, controlEvents, resetControls, undoEvent } from '../src/features/wattson-live/simulation/controlStore'
import { deviceRegistry, getDevice } from '../src/features/wattson-live/simulation/devices'

let pass = 0
let fail = 0
function check(name: string, cond: boolean, info = '') {
  if (cond) pass++
  else fail++
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${info ? `  [${info}]` : ''}`)
}
const r1 = (x: number) => Math.round(x * 10) / 10

const model = buildModel(DEFAULT_BUILDING, fallbackInventory(DEFAULT_BUILDING))
function twin(id: ScenarioId, seed = 7) {
  const sc = scenarioById(id)
  const start = at(sc.start)
  return new Twin(model, { seed, scenario: sc, startMs: start, replay: null, reservations: sc.reservations?.(model, start) ?? [] })
}

// 1-3: configuration
check('floor count matches configuration', model.floors === 12 && model.byFloor.length === 12)
check('room count matches configuration', model.rooms.length === 12 * 55 && model.byFloor.every((f) => f.length === 55))
const custom = { ...DEFAULT_BUILDING, floors: 3, gross_area_m2: 4200, rooms_by_floor: [10, 14, 8] }
const cm = buildModel(custom, fallbackInventory(custom))
check('per-floor room counts follow rooms_by_floor', cm.floors === 3 && cm.byFloor.map((f) => f.length).join(',') === '10,14,8')
check('staff never exceeds office capacity', model.rooms.every((r) => r.staff <= r.capacity))

// 4: thermal model sanity
const T1 = stepTemperature({ temperatureC: 22, outdoorC: 35, capacitanceKwhPerC: 1, envelopeKwPerC: 0.05, occupancy: 0, sensibleHeatPerPersonKw: 0.075, equipmentHeatKw: 0, solarHeatKw: 0, ventilationHeatKw: 0, heatingThermalKw: 0, coolingThermalKw: 0, dtHours: 1 })
check('envelope gain warms a room towards a hotter outdoor temperature', T1 > 22 && T1 < 35, `${r1(T1)} °C`)
const T2 = stepTemperature({ temperatureC: 22, outdoorC: 22, capacitanceKwhPerC: 1, envelopeKwPerC: 0.05, occupancy: 10, sensibleHeatPerPersonKw: 0.075, equipmentHeatKw: 0, solarHeatKw: 0, ventilationHeatKw: 0, heatingThermalKw: 0, coolingThermalKw: 0.75, dtHours: 1 })
check('cooling equal to people heat keeps temperature constant', Math.abs(T2 - 22) < 1e-9)

// 5: determinism
{
  const a = twin('normal')
  const b = twin('normal')
  a.runUntil(a.startMs + 3 * HOUR)
  b.runUntil(b.startMs + 3 * HOUR)
  check('same scenario + seed → identical result', a.base.metrics.energyKwh === b.base.metrics.energyKwh && a.occTotal === b.occTotal, `${r1(a.base.metrics.energyKwh)} kWh`)
  check('without decisions both control runs are identical', a.base.metrics.energyKwh === a.opt.metrics.energyKwh)
  const c = twin('normal', 99)
  c.runUntil(c.startMs + 3 * HOUR)
  check('another seed gives another (reproducible) day', c.base.metrics.energyKwh !== a.base.metrics.energyKwh)
}

// 6: timeline drives the state
{
  const t = twin('normal')
  const occ0 = t.occTotal
  t.advance(120)
  check('timeline advance moves the simulation clock', t.t === t.startMs + 120 * MIN)
  check('occupancy follows the clock (morning arrivals)', t.occTotal > occ0 + 100, `${Math.round(occ0)} → ${Math.round(t.occTotal)}`)
  check('people arrive gradually, not at one instant', occ0 > 0 && occ0 < t.occTotal)
}

// 7: meeting room reservation → preconditioning + comfort
{
  const t = twin('meeting')
  const room = demoMeetingRoom(model)!
  const ri = model.roomIndex.get(room.id)!
  const ds = new DecisionSystem(t)
  check('meeting room starts warm (28 °C)', Math.abs(t.opt.T[ri] - 28) < 0.6, `${r1(t.opt.T[ri])} °C`)
  t.runUntil(at('2025-07-16T12:45'))
  ds.evaluate()
  const d = ds.decisions.find((x) => x.actionType === 'precondition')
  check('upcoming reservation in a warm room proposes preconditioning', !!d)
  if (d) ds.apply(d.id)
  let prepSeen = false
  while (t.t < at('2025-07-16T14:00')) {
    t.advance(1)
    if (t.opt.mode[ri] === 1) prepSeen = true
  }
  check('room enters "preparing" mode before the reservation', prepSeen)
  const sp = occupiedSetpoints('summer')
  check('optimised room is near target when the meeting starts', t.opt.T[ri] <= sp.cool + 1, `${r1(t.opt.T[ri])} °C vs target ${sp.cool}`)
  check('conventional room is still warm at the start', t.base.T[ri] > sp.cool + 1, `${r1(t.base.T[ri])} °C`)
  t.runUntil(at('2025-07-16T14:30'))
  check('people are in the room during the meeting', t.occ[ri] >= 8, `${t.occ[ri]} nəfər`)
  t.runUntil(at('2025-07-16T15:50'))
  check('room empties after the meeting', t.occ[ri] === 0)
  check('room leaves comfort mode after the empty-room delay (lights off)', t.opt.mode[ri] !== 0 && t.opt.lights[ri] === 0)
  ds.update()
  check('comfort improves with preconditioning', t.opt.metrics.comfortViolationMin < t.base.metrics.comfortViolationMin,
    `${t.opt.metrics.comfortViolationMin} vs ${t.base.metrics.comfortViolationMin} otaq-dəq`)
  check('decision verified by the comparison', d?.status === 'verified', d?.verifyNote)
}

// 8: holiday → calendar standby
{
  const t = twin('holiday')
  const ds = new DecisionSystem(t)
  check('calendar recognises the holiday', t.day.type === 'holiday', t.day.label)
  t.advance(30)
  ds.evaluate()
  const d = ds.decisions.find((x) => x.actionType === 'calendarStandby')
  check('holiday scenario identifies unnecessary consumption', !!d && d.affectedRoomIds.length > 50, `${d?.affectedRoomIds.length} otaq`)
  const before = t.opt.totalKw
  if (d) ds.apply(d.id)
  t.advance(60)
  check('applying the decision lowers the calculated load', t.opt.totalKw < t.base.totalKw * 0.8, `${r1(t.base.totalKw)} → ${r1(t.opt.totalKw)} kW (əvvəl ${r1(before)})`)
  const sec = model.rooms.findIndex((r) => r.archetype === 'security')
  check('duty staff room keeps comfort mode', t.opt.mode[sec] === 0 && t.occ[sec] > 0)
  const minT = Math.min(...Array.from(t.opt.T))
  check('freeze protection holds in every room', minT >= DEFAULT_COMFORT_POLICY.freezeProtectionC - 0.5, `min ${r1(minT)} °C`)
  t.advance(60)
  ds.update()
  check('holiday decision verified (energy ↓, comfort kept)', d?.status === 'verified' && (d?.estimatedSavingsKwh ?? 0) > 0, `${r1(d?.estimatedSavingsKwh ?? 0)} kWh`)
}

// 9: chiller degradation → more electricity; maintenance only in the hypothetical scenario
{
  const t = twin('chiller')
  const ref = twin('normal') // no degradation
  void ref
  const ds = new DecisionSystem(t)
  const k = model.equipment.findIndex((e) => e.id === 'CH-01')
  t.advance(180)
  check('degradation increases the chiller electrical power', t.opt.eqPower[k] > t.opt.eqExpected[k] * 1.3, `${r1(t.opt.eqPower[k])} vs normal ${r1(t.opt.eqExpected[k])} kW`)
  check('degraded chiller is flagged (warning/fault)', t.opt.eqStatus[k] === 1 || t.opt.eqStatus[k] === 2)
  ds.evaluate()
  const d = ds.decisions.find((x) => x.actionType === 'maintenance')
  check('maintenance recommendation produced from the simulated state', !!d)
  if (d) ds.apply(d.id)
  t.advance(30)
  check('hypothetical repair restores efficiency only in the Wattson run', Math.abs(t.opt.eqPower[k] - t.opt.eqExpected[k]) < 0.01 && t.base.eqPower[k] > t.base.eqExpected[k] * 1.3)
}

// 10: heating / cooling conflict → deadband
{
  const t = twin('conflict')
  const ds = new DecisionSystem(t)
  t.advance(60)
  check('overlapping setpoints make heating and cooling run together', t.base.metrics.heatingCoolingConflictMin > 0, `${t.base.metrics.heatingCoolingConflictMin} otaq-dəq`)
  ds.evaluate()
  const d = ds.decisions.find((x) => x.actionType === 'deadband')
  check('conflict produces a deadband decision', !!d)
  if (d) ds.apply(d.id)
  const c0 = t.opt.metrics.heatingCoolingConflictMin
  t.advance(120)
  let minBand = 99
  for (let i = 0; i < t.opt.n; i++) minBand = Math.min(minBand, t.opt.coolSp[i] - t.opt.heatSp[i])
  check('every room respects the configured deadband', minBand >= DEFAULT_COMFORT_POLICY.minimumDeadbandC - 1e-6, `min ${r1(minBand)} °C`)
  check('no simultaneous heating and cooling after the decision', t.opt.metrics.heatingCoolingConflictMin === c0)
  check('deadband lowers energy', t.opt.metrics.energyKwh < t.base.metrics.energyKwh)
}

// 11: after hours → standby of empty rooms
{
  const t = twin('afterhours')
  const ds = new DecisionSystem(t)
  t.advance(120)
  ds.evaluate()
  const d = ds.decisions.find((x) => x.actionType === 'standbyEmpty')
  check('after-hours waste detected', !!d, d?.reason)
  if (d) ds.apply(d.id)
  t.advance(120)
  ds.update()
  check('after-hours savings calculated (not hard-coded)', (d?.estimatedSavingsKwh ?? 0) > 0 && d?.status === 'verified', `${r1(d?.estimatedSavingsKwh ?? 0)} kWh`)
}

// 12: comfort is evaluated from simulated temperature, independently of energy
{
  const band = comfortBand('summer')
  check('comfort band derives from the seasonal policy', band.hi === DEFAULT_COMFORT_POLICY.summerOccupiedCoolingC + DEFAULT_COMFORT_POLICY.comfortToleranceC)
  const t = twin('normal')
  t.advance(180)
  let ok = true
  for (let i = 0; i < t.opt.n; i++) {
    if (t.opt.comfort[i] === -1) continue
    const inBand = t.opt.T[i] >= comfortBand(t.season!).lo && t.opt.T[i] <= comfortBand(t.season!).hi
    if ((t.opt.comfort[i] === 1) !== inBand) ok = false
  }
  check('room comfort flags follow the simulated temperature', ok)
}

// 13: thermostat — a target change moves the temperature gradually through the RC model, never instantly
{
  const t = twin('meeting') // 16 July, summer, 12:30
  t.advance(60)
  const room = model.rooms.find((r) => r.type === 'office' && t.occ[model.roomIndex.get(r.id)!] > 0)!
  const i = model.roomIndex.get(room.id)!
  const T0 = t.opt.T[i]
  const kw0 = t.opt.hvacKw[i]
  t.manual.set(room.id, 22)
  t.advance(1)
  const T1 = t.opt.T[i]
  check('thermostat change does not jump the room temperature', Math.abs(T1 - T0) < 0.6, `${r1(T0)} → ${r1(T1)} °C in 1 min`)
  check('lower summer target raises cooling power (thermal / COP)', t.opt.hvacKw[i] > kw0, `${r1(kw0)} → ${r1(t.opt.hvacKw[i])} kW`)
  check('target applies to both control runs (exogenous user input)', Math.abs(t.base.coolSp[i] - t.opt.coolSp[i]) < 1e-6 && t.opt.coolSp[i] < 23.5)
  t.advance(90)
  check('room approaches the new target over time', Math.abs(t.opt.T[i] - 22) < Math.abs(T0 - 22), `${r1(t.opt.T[i])} °C after 90 min`)
}

// 14: CO₂ estimate follows occupancy and ventilation
{
  const t = twin('meeting')
  t.runUntil(at('2025-07-16T14:45'))
  const id = t.reservations[0].roomId
  const i = model.roomIndex.get(id)!
  const empty = model.rooms.findIndex((r, k) => r.type === 'meeting' && t.occ[k] === 0 && k !== i)
  check('CO₂ higher in the occupied meeting room than in an empty one', t.opt.co2[i] > t.opt.co2[empty] && t.opt.co2[empty] < 700, `${Math.round(t.opt.co2[i])} vs ${Math.round(t.opt.co2[empty])} ppm`)
}

// 15: reservation comfort preference drives the target
{
  const sc = scenarioById('meeting')
  const start = at(sc.start)
  const res = (sc.reservations?.(model, start) ?? []).map((r) => ({ ...r, preferredTemperatureC: 23 }))
  const t = new Twin(model, { seed: 7, scenario: sc, startMs: start, replay: null, reservations: res })
  t.runUntil(res[0].startTime + 20 * MIN)
  const i = model.roomIndex.get(res[0].roomId)!
  check('reservation preference (23 °C) becomes the cooling target', Math.abs(t.opt.coolSp[i] - 23) < 0.01, `${t.opt.coolSp[i]} °C`)
}

// 16-29: interactive building control (shared device registry + validated dispatcher)
{
  initLive(model, null, null, { scenario: 'normal' })
  stepMinutes(150) // ~10:30, offices occupied
  const tw = live.twin!
  const reg = deviceRegistry(model)
  check('device registry: unique ids across rooms, plant and outdoor', new Set(reg.list.map((d) => d.id)).size === reg.list.length && reg.list.length > model.rooms.length, `${reg.list.length} devices`)
  check('registry contains plant ids used by the 3D model', model.equipment.every((e) => !!getDevice(model, e.id)))
  const i = model.rooms.findIndex((r, k) => r.type === 'office' && tw.occ[k] >= 1 && tw.opt.lights[k] === 1)
  const r = model.rooms[i]
  tw.refresh() // same simulated instant for the before / after comparison
  const baseBefore = tw.base.totalKw
  const kw0 = tw.opt.lightKw[i]
  const tot0 = tw.opt.totalKw
  const res = controlDevice({ deviceId: `LT-${r.id}`, action: 'turn_off', source: 'virtual_interaction' })
  check('light switch: dispatcher accepts a valid command', res.ok, res.message)
  check('light off removes the room lighting load', tw.opt.lightKw[i] === 0 && kw0 > 0, `${r1(kw0)} → ${tw.opt.lightKw[i]} kW`)
  check('light off lowers the building load (Wattson run)', tw.opt.totalKw < tot0, `${r1(tot0)} → ${r1(tw.opt.totalKw)} kW`)
  check('baseline (reference run) is not changed by manual controls', Math.abs(tw.base.totalKw - baseBefore) < 1e-6)
  const ventOff = controlDevice({ deviceId: `VT-${r.id}`, action: 'set_mode', value: 'off', source: 'room_panel' })
  check('ventilation off is blocked in an occupied room (minimum ventilation)', !ventOff.ok, ventOff.message)
  const crit = model.equipment.find((e) => e.type === 'server_cooling')
  const critRes = crit ? controlDevice({ deviceId: crit.id, action: 'turn_off', source: 'equipment_panel' }) : { ok: false, message: 'no server cooling' }
  check('critical plant (server cooling) cannot be switched off from the interface', !critRes.ok, critRes.message)
  const bogus = controlDevice({ deviceId: 'NOPE-1', action: 'turn_on', source: 'assistant' })
  check('unknown device id is rejected', !bogus.ok)
  const pc0 = tw.opt.plugKw[i]
  controlDevice({ deviceId: `PC-${r.id}`, action: 'set_mode', value: 'sleep', source: 'room_panel' })
  check('computers to sleep lower the plug load', tw.opt.plugKw[i] < pc0, `${r1(pc0)} → ${r1(tw.opt.plugKw[i])} kW`)
  const ev = controlEvents().find((e) => e.ok && e.deviceId === `LT-${r.id}`)!
  undoEvent(ev.id)
  check('undo restores the previous setting (lights back on)', tw.opt.lights[i] === 1)
  const ext = controlDevice({ deviceId: 'EXT-LND', action: 'set_mode', value: 'on', source: 'equipment_panel' })
  check('outdoor lighting circuit accepts a manual mode', ext.ok && tw.opt.outdoorKw > 0, `${r1(tw.opt.outdoorKw)} kW`)
  resetControls()
  check('reset returns every device to automation', Object.keys(live.state.controls).length === 0)
  // energy balance: building total = rooms + floor common + pumps + server + outdoor (no double counting)
  const e = tw.opt
  let rooms = 0
  for (let k = 0; k < e.n; k++) rooms += e.lightKw[k] + e.plugKw[k] + e.hvacKw[k] + e.fanKw[k]
  let common = 0
  for (let f = 0; f < model.floors; f++) common += e.floorCommonKw[f]
  const sum = rooms + common + e.pumpKw + e.serverKw + e.outdoorKw
  check('energy accounting reconciles with the building total', Math.abs(sum - e.totalKw) < 0.02 * e.totalKw + 0.5, `${r1(sum)} vs ${r1(e.totalKw)} kW`)
}

console.log(`\n${pass}/${pass + fail} passed`)
if (fail) throw new Error(`${fail} simulation test(s) failed`)
