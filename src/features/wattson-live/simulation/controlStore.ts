import { useSyncExternalStore } from 'react'
import { comfortBand, DEFAULT_COMFORT_POLICY as P } from './controlPolicy'
import type { Override, OverrideMap } from './controls'
import { CATEGORY_LABEL, deviceLive, getDevice, MODE_LABEL, roomDeviceList, type ActionSource, type BuildingDevice, type DeviceControlAction } from './devices'
import { HOUR } from './scenarios'
import { commitControls, live, setLive, setThermostat, thermostatRange } from './simulationStore'
import type { PolicyKey } from './types'

/**
 * Central, validated control dispatcher. Every control in the product (3D objects, room panel, device list,
 * equipment inspector, control centre, assistant, AI room plans) goes through `controlDevice`, which
 *   1. checks the device exists and supports the action and value,
 *   2. applies the safety rules (critical plant, emergency/security lighting, required ventilation, comfort),
 *   3. writes the override into the ONE shared simulation state (live.state.controls → twin),
 *   4. records an event (simulation time, device, previous → new state, source, validation result).
 * Nothing here talks to real equipment: all actions are simulation-only.
 */

export interface ControlEvent {
  id: number
  t: number // simulated ms
  deviceId: string
  deviceName: string
  roomId?: string
  floor: number
  text: string
  prev: string
  next: string
  source: ActionSource | 'policy'
  ok: boolean
  message: string
  /** overrides before the change (for undo) */
  undo?: { key: string; prev: Override | null }[]
  undone?: boolean
}

let events: ControlEvent[] = []
let seq = 0
const subs = new Set<() => void>()
const emit = () => subs.forEach((f) => f())

export function useControlEvents() {
  return useSyncExternalStore(
    (f) => {
      subs.add(f)
      return () => {
        subs.delete(f)
      }
    },
    () => events,
    () => events,
  )
}
export const controlEvents = () => events

const SOURCE_LABEL: Record<ControlEvent['source'], string> = {
  virtual_interaction: '3D binada',
  equipment_panel: 'Avadanlıq paneli',
  room_panel: 'Otaq paneli',
  ai_recommendation: 'AI tövsiyəsi',
  automation: 'Avtomatlaşdırma',
  assistant: 'Assistent',
  policy: 'Siyasət',
}
export const sourceLabel = (s: ControlEvent['source']) => SOURCE_LABEL[s]

function record(e: Omit<ControlEvent, 'id' | 't'>) {
  const ev: ControlEvent = { ...e, id: ++seq, t: live.twin?.t ?? 0 }
  events = [ev, ...events].slice(0, 200)
  emit()
  return ev
}

export interface ControlResult {
  ok: boolean
  message: string
}

const fail = (message: string): ControlResult => ({ ok: false, message })

/** Validate an action against the device's capabilities and the safety rules. Returns the override changes. */
function plan(d: BuildingDevice, a: DeviceControlAction): { ok: true; set: [string, string | number | boolean | null][]; text: string; next: string } | { ok: false; message: string } {
  const tw = live.twin!
  const ri = d.roomId ? tw.m.roomIndex.get(d.roomId) : undefined
  const occ = ri !== undefined ? tw.occ[ri] : 0
  let action = a.action
  let value = a.value
  if (action === 'turn_on' || action === 'turn_off') {
    if (!d.actions.includes(action) && !d.actions.includes('set_mode')) return { ok: false, message: 'Bu cihaz yandırılıb-söndürülə bilmir.' }
    value = action === 'turn_on' ? (d.category === 'hvac' ? 'auto' : 'on') : 'off'
    action = 'set_mode'
  }
  if (!d.controllable) return { ok: false, message: d.critical ? 'Kritik avadanlıq — yalnız baxış üçündür (simulyasiyada belə idarə olunmur).' : 'Bu cihaz idarə olunmur.' }
  if (!d.actions.includes(action)) return { ok: false, message: 'Bu əməliyyat bu cihaz üçün dəstəklənmir.' }
  switch (action) {
    case 'set_mode': {
      const v = String(value)
      if (!d.modes?.some((x) => x[0] === v)) return { ok: false, message: 'Bu rejim bu cihaz üçün mövcud deyil.' }
      if (d.category === 'ventilation' && v === 'off' && occ > 0) return { ok: false, message: 'Otaqda insan var: minimum ventilyasiya söndürülə bilməz.' }
      if (d.category === 'hvac' && v === 'off' && occ > 0) {
        const band = comfortBand(tw.season ?? 'transition')
        const T = tw.opt.T[ri!]
        if (T < band.lo + 0.5 || T > band.hi - 0.5) return { ok: false, message: `Otaqda ${Math.round(occ)} nəfər var və temperatur komfort həddinə yaxındır — HVAC söndürülə bilməz.` }
      }
      const param = 'mode'
      return { ok: true, set: [[`${d.id}:${param}`, v === 'auto' || (d.category === 'outdoor_lighting' && v === 'timer') || (d.id.endsWith('-COR') && v === 'normal') ? null : v]], text: `${d.name}: rejim → ${MODE_LABEL[v] ?? v}`, next: MODE_LABEL[v] ?? v }
    }
    case 'set_brightness': {
      const n = Number(value)
      if (!Number.isFinite(n) || n < 0.1 || n > 1) return { ok: false, message: 'Parlaqlıq 10–100% aralığında olmalıdır.' }
      return { ok: true, set: [[`${d.id}:brightness`, n >= 0.999 ? null : Math.round(n * 10) / 10]], text: `${d.name}: parlaqlıq → ${Math.round(n * 100)}%`, next: `${Math.round(n * 100)}%` }
    }
    case 'set_speed': {
      const [lo, hi] = d.range ?? [0.5, 1]
      const n = Number(value)
      if (!Number.isFinite(n) || n < lo - 1e-6 || n > hi + 1e-6) return { ok: false, message: `İcazə verilən sürət aralığı ${Math.round(lo * 100)}–${Math.round(hi * 100)}%-dir (minimum hava/su sərfi qorunur).` }
      const key = d.category === 'hvac' ? `${d.id}:fan` : `${d.id}:speed`
      return { ok: true, set: [[key, n >= 0.999 ? null : n]], text: `${d.name}: ${d.category === 'hvac' ? 'ventilyator sürəti' : 'sürət'} → ${Math.round(n * 100)}%`, next: `${Math.round(n * 100)}%` }
    }
    case 'set_position': {
      const n = Number(value)
      if (!Number.isFinite(n) || n < 0 || n > 1) return { ok: false, message: 'Mövqe 0–100% olmalıdır.' }
      return { ok: true, set: [[`${d.id}:position`, n]], text: `${d.name}: bağlılıq → ${Math.round(n * 100)}%`, next: `${Math.round(n * 100)}%` }
    }
    case 'simulate_maintenance': {
      const on = value !== false
      return { ok: true, set: [[`${d.id}:maintenance`, on ? true : null]], text: on ? `${d.name}: hipotetik texniki xidmət modelləşdirildi` : `${d.name}: hipotetik texniki xidmət ləğv edildi`, next: on ? 'Xidmət edilib (hipotetik)' : 'Faktiki vəziyyət' }
    }
    case 'set_temperature': {
      if (!d.roomId) return { ok: false, message: 'Temperatur yalnız otaq üçün təyin edilir.' }
      const n = Number(value)
      const r = thermostatRange()
      if (!Number.isFinite(n) || n < r.lo || n > r.hi) return { ok: false, message: `Bu mövsümdə icazə verilən aralıq ${r.lo}–${r.hi} °C-dir.` }
      return { ok: true, set: [], text: `${d.name}: hədəf temperatur → ${n} °C`, next: `${n} °C` }
    }
    default:
      return { ok: false, message: 'Naməlum əməliyyat.' }
  }
}

/** The single entry point for every control action in the product. */
export function controlDevice(a: DeviceControlAction): ControlResult {
  const tw = live.twin
  const m = live.model
  if (!tw || !m) return fail('Simulyasiya hazır deyil.')
  const d = getDevice(m, a.deviceId)
  if (!d) return fail(`Cihaz tapılmadı: ${a.deviceId}`)
  const p = plan(d, a)
  const before = deviceLive(tw, 'wattson', d)
  if (!p.ok) {
    record({ deviceId: d.id, deviceName: d.name, roomId: d.roomId, floor: d.floor, text: `${d.name}: əməliyyat rədd edildi`, prev: before.modeLabel, next: before.modeLabel, source: a.source, ok: false, message: p.message })
    return fail(p.message)
  }
  // controls act on the Wattson-controlled run; the conventional run stays the unchanged reference
  if (live.state.view !== 'wattson') setLive({ view: 'wattson', compare: live.state.compare === 'baseline' ? 'wattson' : live.state.compare })
  if (a.action === 'set_temperature') {
    const prevT = live.state.thermostats[d.roomId!]
    setThermostat(d.roomId!, Number(a.value))
    record({ deviceId: d.id, deviceName: d.name, roomId: d.roomId, floor: d.floor, text: p.text, prev: prevT !== undefined ? `${prevT} °C` : 'Avtomatik', next: p.next, source: a.source, ok: true, message: 'Tətbiq edildi (simulyasiya).' })
    return { ok: true, message: 'Hədəf temperatur dəyişdirildi. Otaq temperaturu istilik ətalətinə görə tədricən dəyişəcək.' }
  }
  const o: OverrideMap = { ...live.state.controls }
  const undo: { key: string; prev: Override | null }[] = []
  const hrs = live.state.overrideHours
  // room-level manual settings expire so automation resumes; plant / outdoor modes stay until changed
  const expires = d.roomId && hrs > 0 && a.source !== 'ai_recommendation' ? tw.t + hrs * HOUR : null
  for (const [key, v] of p.set) {
    undo.push({ key, prev: o[key] ?? null })
    if (v === null) delete o[key]
    else o[key] = { v, at: tw.t, until: d.category === 'blinds' || !d.roomId ? null : expires }
  }
  commitControls(o)
  const after = deviceLive(tw, 'wattson', d)
  record({
    deviceId: d.id, deviceName: d.name, roomId: d.roomId, floor: d.floor, text: p.text, prev: before.modeLabel, next: after.modeLabel, source: a.source, ok: true,
    message: `Tətbiq edildi (simulyasiya)${expires ? ` · ${hrs} saat sonra avtomatik idarəetmə bərpa olunur` : ''}.`, undo,
  })
  return { ok: true, message: expires ? `Tətbiq edildi. Əl ilə idarə ${hrs} saat qüvvədədir, sonra avtomatika bərpa olunur.` : 'Tətbiq edildi (simulyasiya).' }
}

/** Undo a recorded manual control: restores the previous SETTING (never rewinds time or accumulated energy). */
export function undoEvent(id: number): ControlResult {
  const ev = events.find((e) => e.id === id)
  if (!ev || !ev.ok || !ev.undo || ev.undone) return fail('Bu əməliyyat geri qaytarıla bilməz.')
  const o: OverrideMap = { ...live.state.controls }
  for (const u of ev.undo) {
    if (u.prev) o[u.key] = u.prev
    else delete o[u.key]
  }
  commitControls(o)
  events = events.map((e) => (e.id === id ? { ...e, undone: true } : e))
  record({ deviceId: ev.deviceId, deviceName: ev.deviceName, roomId: ev.roomId, floor: ev.floor, text: `Geri qaytarıldı: ${ev.text}`, prev: ev.next, next: ev.prev, source: ev.source, ok: true, message: 'Əvvəlki tənzimləmə bərpa edildi.' })
  return { ok: true, message: 'Əvvəlki tənzimləmə bərpa edildi.' }
}

/** Remove every manual device control (automation resumes); history is kept. */
export function resetControls() {
  commitControls({})
  record({ deviceId: '—', deviceName: 'Bina', floor: 0, text: 'Bütün əl ilə idarəetmələr sıfırlandı', prev: '', next: 'Avtomatik', source: 'room_panel', ok: true, message: 'Avtomatik idarəetmə bərpa olundu.' })
}

export function setOverrideHours(h: number) {
  setLive({ overrideHours: h })
}

// ---------------------------------------------------------------- automation policies
export const AUTOMATION: { key: PolicyKey; name: string; trigger: string; devices: string }[] = [
  { key: 'standbyEmpty', name: 'İnsan sayına görə işıq və HVAC', trigger: 'Otaq 10 dəqiqə boş qalır', devices: 'İşıqlandırma, HVAC, ventilyasiya' },
  { key: 'precondition', name: 'İclas otağının əvvəlcədən hazırlanması', trigger: 'Rezervasiya yaxınlaşır', devices: 'HVAC (iclas otaqları)' },
  { key: 'calendarStandby', name: 'Təqvimə uyğun gözləmə (bayram / istirahət)', trigger: 'Qeyri-iş günü', devices: 'İşıqlandırma, HVAC, ventilyasiya' },
  { key: 'daylight', name: 'Gün işığına uyğun işıqlandırma', trigger: 'Gün işığı var', devices: 'Fasad otaqlarının işıqları' },
  { key: 'solarBlinds', name: 'Günəşə uyğun jalüzlər', trigger: 'Güclü günəş radiasiyası', devices: 'Smart jalüzlər' },
  { key: 'pcStandby', name: 'İş saatından sonra kompüter yuxu rejimi', trigger: 'İş saatı bitib, otaq boşdur', devices: 'Kompüterlər və monitorlar' },
  { key: 'demandVent', name: 'Tələbata əsaslanan ventilyasiya', trigger: 'Tam ventilyasiya rejimi', devices: 'Ventilyasiya, AHU' },
  { key: 'exteriorAuto', name: 'Xarici işıqlandırmanın gün işığına görə idarəsi', trigger: 'Gündüz / gecə yarısı', devices: 'Xarici işıqlar' },
  { key: 'deadband', name: 'İsitmə–soyutma ölü zonası', trigger: 'Eyni anda isitmə və soyutma', devices: 'HVAC' },
]

export function setPolicy(key: PolicyKey, on: boolean) {
  const tw = live.twin
  if (!tw) return
  if (on) tw.opt.policies.set(key, tw.t)
  else tw.opt.policies.delete(key)
  if (live.state.view !== 'wattson') setLive({ view: 'wattson' })
  tw.refresh()
  const a = AUTOMATION.find((x) => x.key === key)
  record({ deviceId: key, deviceName: a?.name ?? key, floor: 0, text: `Avtomatlaşdırma siyasəti ${on ? 'aktivləşdirildi' : 'deaktiv edildi'}: ${a?.name ?? key}`, prev: on ? 'Deaktiv' : 'Aktiv', next: on ? 'Aktiv' : 'Deaktiv', source: 'policy', ok: true, message: 'Simulyasiyada tətbiq edilir.' })
  setLive({ version: live.state.version + 1 })
}

// ---------------------------------------------------------------- AI room optimisation (rule-based, explainable)
export interface PlanStep {
  action: DeviceControlAction
  device: string
  change: string
  reason: string
}

/** Evaluate occupancy, temperature, weather, reservations, devices and comfort; propose a SUPPORTED room policy. */
export function proposeRoomPlan(roomId: string): { steps: PlanStep[]; notes: string[] } {
  const tw = live.twin
  const m = live.model
  if (!tw || !m) return { steps: [], notes: [] }
  const ri = m.roomIndex.get(roomId)!
  const r = m.rooms[ri]
  const e = tw.opt
  const occ = tw.occ[ri]
  const notes: string[] = []
  const steps: PlanStep[] = []
  const band = comfortBand(tw.season ?? 'transition')
  const next = tw.allReservations(Math.floor(tw.t / 86400000) * 86400000, tw.day.type).filter((x) => x.roomId === roomId && x.endTime > tw.t).sort((a, b) => a.startTime - b.startTime)[0]
  const soon = !!next && next.startTime - tw.t < 90 * 60000
  notes.push(`İnsan sayı: ${Math.round(occ)} / ${r.capacity}; temperatur ${e.T[ri].toFixed(1)} °C (komfort ${band.lo}–${band.hi} °C); xaricdə ${tw.outdoor.toFixed(1)} °C.`)
  if (next) notes.push(`Növbəti rezervasiya: ${new Date(next.startTime).toISOString().slice(11, 16)} (${next.expectedPeople} nəfər).`)
  if (r.essential || r.type === 'technical') {
    notes.push('Kritik otaq: Wattson bu otağın rejimini dəyişmir.')
    return { steps, notes }
  }
  const add = (deviceId: string, action: DeviceControlAction['action'], value: DeviceControlAction['value'], change: string, reason: string) => {
    const d = getDevice(m, deviceId)
    if (d) steps.push({ action: { deviceId, action, value, source: 'ai_recommendation' }, device: CATEGORY_LABEL[d.category], change, reason })
  }
  const devs = roomDeviceList(m, roomId)
  const has = (cat: string) => devs.find((d) => d.category === cat)
  if (occ === 0) {
    if (e.lights[ri] && has('lighting')) add(`LT-${roomId}`, 'set_mode', 'off', 'Söndür', 'Otaq boşdur — işıqlandırma heç kimə xidmət etmir.')
    if (has('hvac') && e.mode[ri] === 0 && !soon) add(`HV-${roomId}`, 'set_mode', 'standby', 'Gözləmə rejimi', 'Otaq boşdur və yaxın 90 dəqiqədə rezervasiya yoxdur; şaxtadan/qızmadan qoruma saxlanılır.')
    if (has('hvac') && soon) notes.push('Yaxında rezervasiya olduğu üçün HVAC komfort rejimində saxlanılır (əvvəlcədən hazırlıq).')
    if (has('ventilation') && e.vent[ri] === 2) add(`VT-${roomId}`, 'set_mode', 'min', 'Minimum', 'Boş otaqda tam hava sərfi lazım deyil; minimum ventilyasiya saxlanılır.')
    if (has('computer') && e.plugKw[ri] > 0.05 && (e.pcState[ri] === 2 || e.pcState[ri] === -1)) add(`PC-${roomId}`, 'set_mode', 'sleep', 'Yuxu rejimi', 'Boş otaqda kompüterlər yuxu rejiminə keçə bilər.')
    if (has('display') && e.displayOn[ri]) add(`DS-${roomId}`, 'set_mode', 'off', 'Söndür', 'Boş iclas otağında ekran yanılıdır.')
  } else {
    if (!e.lights[ri] && has('lighting')) add(`LT-${roomId}`, 'set_mode', 'auto', 'Avtomatik', 'Otaqda insan var — işıqlandırma avtomatik rejimə qaytarılır.')
    if (has('hvac') && (e.T[ri] < band.lo || e.T[ri] > band.hi)) add(`HV-${roomId}`, 'set_mode', 'auto', 'Avtomatik (komfort)', 'Temperatur komfort aralığından kənardadır — komfort prioritetdir.')
    if (has('ventilation') && e.co2[ri] > 1000 && e.vent[ri] < 2) add(`VT-${roomId}`, 'set_mode', 'full', 'Tam', `Təxmini CO₂ ${Math.round(e.co2[ri])} ppm — hava sərfi artırılmalıdır.`)
  }
  const bl = has('blinds')
  if (bl && tw.season !== 'winter' && tw.solarNow * r.solarFactor > 0.25 && e.blind[ri] < 0.5) add(bl.id, 'set_position', occ > 0 ? 0.6 : 0.85, occ > 0 ? '60% bağla' : '85% bağla', 'Güclü günəş radiasiyası soyutma yükünü artırır (sadələşdirilmiş günəş istiliyi modeli).')
  if (bl && tw.season === 'winter' && tw.solarNow > 0.15 && e.blind[ri] > 0.3) add(bl.id, 'set_position', 0, 'Aç', 'Qışda günəş istiliyi isitmə yükünü azaldır.')
  if (!steps.length) notes.push('Otaq artıq səmərəli işləyir — dəyişiklik təklif olunmur.')
  notes.push(`Qorunan şərtlər: komfort (${band.lo}–${band.hi} °C), minimum ventilyasiya, şaxtadan qoruma (≥ ${P.freezeProtectionC} °C).`)
  return { steps, notes }
}

export function applyPlan(steps: PlanStep[]) {
  const res = steps.map((s) => controlDevice(s.action))
  return { ok: res.filter((r) => r.ok).length, failed: res.filter((r) => !r.ok).map((r) => r.message) }
}

/** Room-wide quick policies: work mode (automatic everywhere) or standby. */
export function roomMode(roomId: string, mode: 'work' | 'standby', source: ActionSource = 'room_panel') {
  const m = live.model
  if (!m) return
  for (const d of roomDeviceList(m, roomId)) {
    if (!d.controllable) continue
    if (mode === 'work') {
      if (d.category === 'blinds') continue
      controlDevice({ deviceId: d.id, action: 'set_mode', value: 'auto', source })
    } else {
      const v = d.category === 'lighting' || d.category === 'display' ? 'off' : d.category === 'hvac' ? 'standby' : d.category === 'ventilation' ? 'min' : d.category === 'computer' ? 'sleep' : null
      if (v) controlDevice({ deviceId: d.id, action: 'set_mode', value: v, source })
    }
  }
}
