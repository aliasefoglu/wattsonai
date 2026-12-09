import { useSyncExternalStore } from 'react'
import type { Analysis, TimeSeries } from '../../../lib/types'
import type { BuildingModel } from './building'
import { DecisionSystem } from './decisions'
import { Twin, type ReplayData } from './engine'
import { at, climateWeather, HOUR, MIN, scenarioById, type LayerId, type ScenarioId, type ViewMode } from './scenarios'
import type { ControlView, Reservation } from './types'
import { permittedRange } from './controlPolicy'
import type { OverrideMap } from './controls'

/**
 * Wattson Live UI + simulation store. The simulation (Twin) is the single source of truth; it advances on a fixed
 * real-time tick (4 Hz), never per rendered frame. React components subscribe to `version`; the 3D scene reads the
 * engine arrays directly inside its frame loop.
 */

export type Speed = 1 | 10 | 60 | 600
export type CompareMode = 'baseline' | 'wattson' | 'compare'

export interface LiveState {
  ready: boolean
  version: number
  scenarioId: ScenarioId
  startMs: number
  speed: Speed
  playing: boolean
  view: ControlView
  compare: CompareMode
  layer: LayerId
  viewMode: ViewMode
  floor: number | null
  room: string | null
  equipment: string | null
  hoverRoom: string | null
  lowQuality: boolean
  auto: boolean
  userReservations: Reservation[]
  replayFinding: string | null
  /** dataset fingerprint of the replay data, so a changed analysis is never replayed with stale data */
  replayFor: string | null
  cameraNonce: number
  /** user thermostat targets (roomId → °C), kept across rebuilds */
  thermostats: Record<string, number>
  /** side panels hidden for an immersive view */
  panelsHidden: boolean
  /** manual device controls of the simulated building (counterfactual; kept across rebuilds) */
  controls: OverrideMap
  /** manual override duration in simulated hours (0 = until changed) */
  overrideHours: number
}

let state: LiveState = {
  ready: false,
  version: 0,
  scenarioId: 'normal',
  startMs: at('2025-05-14T07:30'),
  speed: 60,
  playing: false,
  view: 'wattson',
  compare: 'wattson',
  layer: 'normal',
  viewMode: 'exterior',
  floor: null,
  room: null,
  equipment: null,
  hoverRoom: null,
  lowQuality: false,
  auto: false,
  userReservations: [],
  replayFinding: null,
  replayFor: null,
  cameraNonce: 0,
  thermostats: {},
  panelsHidden: false,
  controls: {},
  overrideHours: 2,
}

/** Power samples of both control runs (every 5 simulated minutes) for the timeline chart. */
export interface Sample {
  t: number
  base: number
  opt: number
  measured: number | null
}
let history: Sample[] = []
function sample(force = false) {
  if (!twin) return
  const last = history[history.length - 1]
  if (!force && last && twin.t - last.t < 5 * MIN) return
  if (last && twin.t < last.t) history = []
  history.push({ t: twin.t, base: twin.base.totalKw, opt: twin.opt.totalKw, measured: twin.measured?.buildingKw ?? null })
  if (history.length > 2000) history = history.slice(-2000)
}

let model: BuildingModel | null = null
let twin: Twin | null = null
let decisions: DecisionSystem | null = null
let replay: ReplayData | null = null
let analysis: Analysis | null = null
const listeners = new Set<() => void>()

export const live = {
  get state() {
    return state
  },
  get twin() {
    return twin
  },
  get model() {
    return model
  },
  get decisions() {
    return decisions
  },
  get replay() {
    return replay
  },
  get history() {
    return history
  },
  get analysis() {
    return analysis
  },
}

function emit() {
  listeners.forEach((l) => l())
}
export function setLive(p: Partial<LiveState>) {
  state = { ...state, ...p }
  emit()
}
const bump = () => setLive({ version: state.version + 1 })

export function subscribeLive(l: () => void) {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}
export function useLive<T>(sel: (s: LiveState) => T): T {
  return useSyncExternalStore(subscribeLive, () => sel(state), () => sel(state))
}

// ---------------------------------------------------------------- replay data
export function replayFromSeries(ts: TimeSeries): ReplayData | null {
  if (!ts.ts.length) return null
  return {
    t0: Date.parse(ts.ts[0].slice(0, 16) + ':00Z'),
    temp: ts.temperature,
    occ: ts.occupancy,
    actual: ts.actual,
    expected: ts.expected,
    workday: ts.workday,
    event: ts.event,
  }
}

export function replayRange(): { from: number; to: number } | null {
  if (!replay) return null
  return { from: replay.t0, to: replay.t0 + (replay.temp.length - 1) * HOUR }
}

// ---------------------------------------------------------------- lifecycle
function build(startMs: number, keepDecisions = false) {
  if (!model) return
  const sc = scenarioById(state.scenarioId === 'replay' ? 'normal' : state.scenarioId)
  const isReplay = state.scenarioId === 'replay' && !!replay
  const scStart = at(sc.start)
  const sameDay = Math.floor(startMs / 86400000) === Math.floor(scStart / 86400000)
  // scenario reservations become ordinary (editable, cancellable) reservations of the simulated day
  const scenarioRes = !isReplay && sameDay ? (sc.reservations?.(model, scStart) ?? []) : []
  const userRes = [...state.userReservations.filter((r) => !r.id.startsWith('res-demo')), ...scenarioRes]
  state = { ...state, userReservations: userRes }
  const prev = keepDecisions ? decisions : null
  twin = new Twin(model, {
    seed: 7,
    scenario: sc,
    startMs,
    replay: isReplay ? replay : null,
    reservations: userRes,
    weather: isReplay || sameDay ? undefined : climateWeather(startMs),
    manual: state.thermostats,
    controls: state.controls,
  })
  decisions = new DecisionSystem(twin)
  decisions.auto = state.auto
  history = []
  sample(true)
  if (isReplay) decisions.addAnalysisFindings(analysis)
  if (prev) void prev
}

export function initLive(m: BuildingModel, a: Analysis | null, ts: TimeSeries | null, first: { scenario?: ScenarioId; finding?: string | null; floor?: number | null } = {}) {
  model = m
  analysis = a
  const fp = a?.dataset_fingerprint ?? null
  replay = a && ts ? replayFromSeries(ts) : null
  let scenarioId: ScenarioId = first.scenario ?? (state.ready && state.scenarioId !== 'replay' ? state.scenarioId : 'normal')
  let startMs = at(scenarioById(scenarioId === 'replay' ? 'normal' : scenarioId).start)
  let replayFinding: string | null = null
  if (first.finding && a && replay) {
    const ev = a.events.find((e) => e.eid === first.finding)
    if (ev) {
      scenarioId = 'replay'
      replayFinding = ev.eid
      const h = ev.context.hours_of_day?.length ? Math.min(...ev.context.hours_of_day) : 9
      startMs = Date.parse(ev.start.slice(0, 10) + 'T00:00:00Z') + h * HOUR
    }
  } else if (scenarioId === 'replay' && replay) {
    startMs = state.startMs >= replay.t0 && state.startMs <= replay.t0 + replay.temp.length * HOUR ? state.startMs : replay.t0 + 8 * HOUR
  } else if (scenarioId === 'replay') scenarioId = 'normal'
  const sc = scenarioById(scenarioId === 'replay' ? 'normal' : scenarioId)
  state = {
    ...state, scenarioId, startMs, replayFinding, replayFor: fp, playing: false,
    ...(scenarioId !== 'replay' ? focusOf(sc.id) : { viewMode: 'exterior', layer: 'energy', floor: null, room: null, equipment: null }),
    ...(first.floor ? { floor: first.floor, viewMode: 'floor' as const } : {}),
  }
  build(startMs)
  state = { ...state, ready: true, version: state.version + 1, cameraNonce: state.cameraNonce + 1 }
  emit()
}

function focusOf(id: ScenarioId): Partial<LiveState> {
  if (!model) return {}
  const sc = scenarioById(id)
  return {
    viewMode: sc.focus.view,
    layer: sc.focus.layer,
    floor: sc.focus.floor ? sc.focus.floor(model) : sc.focus.room ? (model.rooms.find((r) => r.id === sc.focus.room!(model!))?.floor ?? null) : null,
    room: sc.focus.room ? sc.focus.room(model) : null,
    equipment: sc.focus.equipment ?? null,
  }
}

export function setScenario(id: ScenarioId) {
  if (!model) return
  if (id === 'replay' && !replay) return
  const startMs = id === 'replay' ? (replay!.t0 + 8 * HOUR) : at(scenarioById(id).start)
  state = { ...state, scenarioId: id, startMs, playing: false, replayFinding: null, ...(id === 'replay' ? { layer: 'energy' as LayerId, viewMode: 'exterior' as ViewMode, floor: null, room: null, equipment: null } : focusOf(id)) }
  build(startMs)
  state = { ...state, version: state.version + 1, cameraNonce: state.cameraNonce + 1 }
  emit()
}

/** Jump to a date/time: re-runs the simulation from there (with its own warm-up), keeping scenario and reservations. */
export function jumpTo(ms: number) {
  if (!model) return
  const r = replayRange()
  if (state.scenarioId === 'replay' && r) ms = Math.max(r.from, Math.min(r.to, ms))
  state = { ...state, startMs: ms, playing: false }
  build(ms)
  bump()
}

export function resetLive() {
  jumpTo(state.scenarioId === 'replay' ? state.startMs : at(scenarioById(state.scenarioId).start))
}

export function jumpToFinding(eid: string) {
  if (!analysis || !replay) return
  const ev = analysis.events.find((e) => e.eid === eid)
  if (!ev) return
  const h = ev.context.hours_of_day?.length ? Math.min(...ev.context.hours_of_day) : 9
  state = { ...state, scenarioId: 'replay', replayFinding: eid, layer: 'energy', viewMode: 'exterior', floor: null, room: null }
  jumpTo(Date.parse(ev.start.slice(0, 10) + 'T00:00:00Z') + h * HOUR)
}

// ---------------------------------------------------------------- clock
let timer: number | null = null
let last = 0
function tick() {
  if (!twin || !state.playing) return
  const now = performance.now()
  const realS = Math.min(1, (now - last) / 1000)
  last = now
  const before = twin.t
  advanceSampled((realS * state.speed) / 60)
  watchCrossings(before, twin.t)
  decisions?.evaluate()
  decisions?.update()
  bump()
}

export function play(on: boolean) {
  if (on === state.playing) return
  setLive({ playing: on })
  if (on) {
    last = performance.now()
    if (timer === null) timer = window.setInterval(tick, 250)
  } else if (timer !== null) {
    window.clearInterval(timer)
    timer = null
  }
}

export function stopClock() {
  play(false)
}

if (typeof document !== 'undefined') {
  // a hidden tab stops the clock (and the scene's frame loop); it resumes where it was
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && state.playing) {
      play(false)
      resumeOnShow = true
    } else if (!document.hidden && resumeOnShow) {
      resumeOnShow = false
      play(true)
    }
  })
}
let resumeOnShow = false

/** Step the clock by a fixed amount (used by the timeline buttons). */
function advanceSampled(minutes: number) {
  if (!twin) return
  // step in ≤5-minute chunks so the chart gets every sample even at 600×
  let left = minutes
  while (left > 0) {
    const c = Math.min(5, left)
    twin.advance(c)
    sample()
    left -= c
  }
}

/** Commit a new manual control set (shared by every interface) and notify all subscribers. */
export function commitControls(o: OverrideMap) {
  state = { ...state, controls: o }
  twin?.setControls(o)
  twin?.refresh()
  bump()
}

export function stepMinutes(min: number) {
  if (!twin) return
  const before = twin.t
  advanceSampled(min)
  watchCrossings(before, twin.t)
  decisions?.evaluate()
  decisions?.update()
  bump()
}

// ---------------------------------------------------------------- selection
export function selectFloor(f: number | null) {
  setLive({ floor: f, room: null, equipment: null, viewMode: f === null ? 'exterior' : state.viewMode === 'section' || state.viewMode === 'equipment' ? state.viewMode : 'floor', cameraNonce: state.cameraNonce + 1 })
}
export function selectRoom(id: string | null) {
  if (!model) return
  const r = id ? model.rooms.find((x) => x.id === id) : null
  setLive({ room: id, equipment: null, floor: r ? r.floor : state.floor, viewMode: r ? 'room' : state.floor ? 'floor' : 'exterior', cameraNonce: state.cameraNonce + 1 })
}
export function selectEquipment(id: string | null) {
  setLive({ equipment: id, room: null, viewMode: id ? 'equipment' : state.viewMode, cameraNonce: state.cameraNonce + 1 })
}
export function setViewMode(v: ViewMode) {
  const p: Partial<LiveState> = { viewMode: v, cameraNonce: state.cameraNonce + 1 }
  if ((v === 'floor' || v === 'room') && state.floor === null) p.floor = Math.min(model?.floors ?? 1, Math.max(1, Math.round((model?.floors ?? 2) / 2)))
  if (v === 'room' && !state.room && model) {
    const f = p.floor ?? state.floor ?? 1
    p.room = model.byFloor[f - 1].find((r) => r.type === 'meeting')?.id ?? model.byFloor[f - 1][0]?.id ?? null
  }
  if (v === 'exterior') Object.assign(p, { room: null })
  if (v === 'equipment') p.layer = 'equipment'
  setLive(p)
}
export function resetCamera() {
  setLive({ viewMode: 'exterior', floor: null, room: null, equipment: null, cameraNonce: state.cameraNonce + 1 })
}

// ---------------------------------------------------------------- decisions
export function applyDecision(id: string) {
  decisions?.apply(id)
  bump()
}
export function rejectDecision(id: string) {
  decisions?.reject(id)
  bump()
}
export function setAuto(on: boolean) {
  if (decisions) {
    decisions.auto = on
    if (on) for (const d of decisions.decisions) if (d.status === 'proposed' && d.actionType !== 'investigate') decisions.apply(d.id)
  }
  setLive({ auto: on })
  bump()
}

// ---------------------------------------------------------------- thermostats
/** Permitted thermostat range for the current simulated season. */
export function thermostatRange() {
  return permittedRange(twin?.season ?? 'transition')
}
/** Set (or clear with null) a room's target temperature. Room temperature then changes through the RC model only. */
export function setThermostat(roomId: string, value: number | null) {
  const th = { ...state.thermostats }
  if (value === null) delete th[roomId]
  else {
    const r = thermostatRange()
    th[roomId] = Math.round(Math.max(r.lo, Math.min(r.hi, value)) * 2) / 2
  }
  state = { ...state, thermostats: th }
  if (twin) {
    if (value === null) twin.manual.delete(roomId)
    else twin.manual.set(roomId, th[roomId])
  }
  bump()
}

export type ReservationStatus = 'scheduled' | 'preparing' | 'occupied' | 'completed'
export function reservationStatus(r: Reservation): ReservationStatus {
  if (!twin) return 'scheduled'
  if (twin.t >= r.endTime) return 'completed'
  if (twin.t >= r.startTime) return 'occupied'
  const i = model?.roomIndex.get(r.roomId)
  return i !== undefined && twin.engine(state.view).mode[i] === 1 ? 'preparing' : 'scheduled'
}

// ---------------------------------------------------------------- reservations
export interface ReservationDraft {
  roomId: string
  date: string // YYYY-MM-DD
  start: string // HH:MM
  end: string
  people: number
  title: string
  preferredTemperatureC?: number | null
}

export function validateReservation(d: ReservationDraft, ignoreId?: string): { ok: true; res: Reservation } | { ok: false; error: string } {
  if (!model || !twin) return { ok: false, error: 'Simulyasiya hazır deyil.' }
  const room = model.rooms.find((r) => r.id === d.roomId)
  if (!room) return { ok: false, error: 'Otaq tapılmadı.' }
  if (room.type !== 'meeting') return { ok: false, error: 'Rezervasiya yalnız iclas otaqları üçündür.' }
  const s = Date.parse(`${d.date}T${d.start}:00Z`)
  const e = Date.parse(`${d.date}T${d.end}:00Z`)
  if (!Number.isFinite(s) || !Number.isFinite(e)) return { ok: false, error: 'Tarix və ya saat düzgün deyil.' }
  if (e <= s) return { ok: false, error: 'Bitmə vaxtı başlanğıcdan sonra olmalıdır.' }
  if (e - s > 8 * HOUR) return { ok: false, error: 'Rezervasiya 8 saatdan uzun ola bilməz.' }
  if (!Number.isInteger(d.people) || d.people < 1) return { ok: false, error: 'İnsan sayı ən azı 1 olmalıdır.' }
  if (d.people > room.capacity) return { ok: false, error: `Otağın tutumu ${room.capacity} nəfərdir.` }
  const day = Math.floor(s / 86400000) * 86400000
  const others = [...twin.occModel.meetingsOn(day, twin.dayAt(s).type, []), ...state.userReservations]
  const clash = others.find((r) => r.roomId === d.roomId && r.id !== ignoreId && !r.id.startsWith('cal-') && r.startTime < e && s < r.endTime)
  if (clash) return { ok: false, error: 'Bu vaxtda otaq artıq rezerv edilib.' }
  let pref: number | undefined
  if (d.preferredTemperatureC != null) {
    const pr = permittedRange(twin.season ?? 'transition')
    if (!Number.isFinite(d.preferredTemperatureC) || d.preferredTemperatureC < pr.lo || d.preferredTemperatureC > pr.hi)
      return { ok: false, error: `Bu mövsümdə icazə verilən komfort aralığı ${pr.lo}–${pr.hi} °C-dir.` }
    pref = d.preferredTemperatureC
  }
  return { ok: true, res: { id: ignoreId ?? `res-${Date.now().toString(36)}`, roomId: d.roomId, startTime: s, endTime: e, expectedPeople: d.people, title: d.title.trim() || 'İclas', preferredTemperatureC: pref } }
}

function syncReservations(list: Reservation[]) {
  state = { ...state, userReservations: list }
  if (twin) twin.reservations = list
  bump()
}

export function saveReservation(d: ReservationDraft, id?: string) {
  const v = validateReservation(d, id)
  if (!v.ok) return v
  const list = id ? [...state.userReservations.filter((r) => r.id !== id), v.res] : [...state.userReservations, v.res]
  syncReservations(list)
  return v
}

export function cancelReservation(id: string) {
  syncReservations(state.userReservations.filter((r) => r.id !== id))
}

/** Reservations of a room on the simulated day (modelled calendar + user + scenario), sorted. */
export function roomReservations(roomId: string): (Reservation & { kind: 'user' | 'calendar' | 'scenario' })[] {
  if (!twin) return []
  const day = Math.floor(twin.t / 86400000) * 86400000
  return twin
    .allReservations(day, twin.day.type)
    .filter((r) => r.roomId === roomId && r.endTime > day && r.startTime < day + 86400000)
    .map((r) => ({ ...r, kind: r.id.startsWith('cal-') ? ('calendar' as const) : r.id.startsWith('res-demo') ? ('scenario' as const) : ('user' as const) }))
    .sort((a, b) => a.startTime - b.startTime)
}

export const MIN_MS = MIN

// ---------------------------------------------------------------- historical replay: modes, anomalies, alerts
/** Causal detection moments (ms, replay clock) of the official findings; set by the page from the backend. */
let detections: { eid: string; at: number }[] = []
let crossHandler: ((eid: string) => void) | null = null
export function setReplayDetections(list: { eid: string; at: number }[], onCross: (eid: string) => void) {
  detections = list.slice().sort((a, b) => a.at - b.at)
  crossHandler = onCross
}
/** Called only while the clock moves FORWARD through a replay: an alert fires when the replay reaches the moment the
 * causal detector would have flagged the finding (not at the anomaly's start). Server-side dedup prevents repeats. */
function watchCrossings(from: number, to: number) {
  if (state.scenarioId !== 'replay' || !crossHandler || to <= from) return
  for (const d of detections) if (d.at > from && d.at <= to) crossHandler(d.eid)
}

export type LiveMode = 'historical' | 'alternative' | 'demo'
/** A: replay of measured data unchanged · B: replay with hypothetical interventions · C: synthetic demo scenario. */
export function liveMode(s: LiveState = state): LiveMode {
  if (s.scenarioId !== 'replay') return 'demo'
  const changed = Object.keys(s.controls).length > 0 || Object.keys(s.thermostats).length > 0 || s.auto
  return changed ? 'alternative' : 'historical'
}

/** Official findings in chronological order (start of their first affected hour on the replay clock). */
export function anomalyStarts(): { eid: string; at: number }[] {
  if (!analysis) return []
  return analysis.events
    .filter((e) => e.selected)
    .map((e) => ({ eid: e.eid, at: Date.parse(e.start.slice(0, 10) + 'T00:00:00Z') + (e.context.hours_of_day?.length ? Math.min(...e.context.hours_of_day) : 9) * HOUR }))
    .sort((a, b) => a.at - b.at)
}

export function jumpToAnomaly(dir: 1 | -1) {
  if (!twin) return
  const list = anomalyStarts()
  const t = twin.t
  const target = dir > 0 ? list.find((x) => x.at > t + MIN) : [...list].reverse().find((x) => x.at < t - MIN)
  if (target) jumpToFinding(target.eid)
}

export function jumpDays(n: number) {
  if (!twin) return
  jumpTo(twin.t + n * 86400000)
}

/** Open the replay of the uploaded dataset at an exact moment (deep links: ?at=YYYY-MM-DDTHH:MM). */
export function openReplayAt(ms: number, finding?: string | null) {
  if (!model || !replay) return false
  if (state.scenarioId !== 'replay') {
    state = { ...state, scenarioId: 'replay', layer: 'energy', viewMode: 'exterior', floor: null, room: null, equipment: null }
  }
  if (finding !== undefined) state = { ...state, replayFinding: finding }
  jumpTo(ms)
  return true
}
