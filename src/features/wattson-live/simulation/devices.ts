import type { BuildingModel } from './building'
import { OUTDOOR, type OverrideMap } from './controls'
import type { Twin } from './engine'
import type { ControlView, EquipmentSpec, RoomSpec } from './types'

/**
 * Unified device registry of Wattson Live. Every device is DERIVED from the building model (room devices from the
 * room inventory, plant from the modelled equipment list, outdoor circuits from documented assumptions), so the same
 * identifier is used by the 3D world, the inspectors, the device list, the control centre and the assistant.
 * No device here is a measured asset: positions are representative and powers are simulated or estimated.
 */

export type DeviceCategory =
  | 'lighting'
  | 'hvac'
  | 'ventilation'
  | 'blinds'
  | 'computer'
  | 'display'
  | 'chiller'
  | 'heat_pump'
  | 'ahu'
  | 'pump'
  | 'electrical_panel'
  | 'server_cooling'
  | 'outdoor_lighting'

export type DeviceAction =
  | 'turn_on'
  | 'turn_off'
  | 'set_mode'
  | 'set_temperature'
  | 'set_brightness'
  | 'set_speed'
  | 'set_position'
  | 'simulate_maintenance'
  | 'apply_ai_policy'

export type ActionSource = 'virtual_interaction' | 'equipment_panel' | 'room_panel' | 'ai_recommendation' | 'automation' | 'assistant'

export interface DeviceControlAction {
  deviceId: string
  action: DeviceAction
  value?: string | number | boolean
  source: ActionSource
}

export interface BuildingDevice {
  id: string
  name: string
  category: DeviceCategory
  floor: number // 0 = outdoor, floors+1 = roof
  roomId?: string
  equipmentIndex?: number
  controllable: boolean
  critical: boolean
  ratedKw: number
  /** modes offered by set_mode (value → Azerbaijani label) */
  modes?: [string, string][]
  /** numeric control: [min, max, step] */
  range?: [number, number, number]
  actions: DeviceAction[]
  dataSource: 'simulated' | 'estimated'
  /** placement is representative (no asset coordinates in the data) */
  representative: true
}

export const CATEGORY_LABEL: Record<DeviceCategory, string> = {
  lighting: 'İşıqlandırma',
  hvac: 'HVAC (fan-koyl / VRF daxili blok)',
  ventilation: 'Ventilyasiya',
  blinds: 'Smart jalüzlər',
  computer: 'Kompüterlər və monitorlar',
  display: 'Təqdimat ekranı',
  chiller: 'Çiller',
  heat_pump: 'İstilik nasosu',
  ahu: 'Hava emal qurğusu (AHU)',
  pump: 'Nasos',
  electrical_panel: 'Elektrik paneli',
  server_cooling: 'Server soyutması',
  outdoor_lighting: 'Xarici işıqlandırma',
}

export const MODE_LABEL: Record<string, string> = {
  auto: 'Avtomatik',
  on: 'Yanılı',
  off: 'Sönülü',
  standby: 'Gözləmə',
  heat: 'İsitmə',
  cool: 'Soyutma',
  eco: 'Qənaət',
  min: 'Minimum',
  full: 'Tam',
  sleep: 'Yuxu',
  timer: 'Taymer (adi)',
  normal: 'Normal',
  reduced: 'Azaldılmış',
}

const m3 = (r: RoomSpec) => r.areaM2

function roomDevices(r: RoomSpec): BuildingDevice[] {
  const out: BuildingDevice[] = []
  const base = { floor: r.floor, roomId: r.id, dataSource: 'simulated' as const, representative: true as const }
  const tech = r.type === 'technical'
  const crit = r.essential || tech
  out.push({
    ...base, id: `LT-${r.id}`, name: `${r.name} — işıqlandırma`, category: 'lighting', controllable: !crit, critical: crit, ratedKw: (m3(r) * r.lightingWm2) / 1000,
    modes: [['auto', MODE_LABEL.auto], ['on', MODE_LABEL.on], ['off', MODE_LABEL.off]], range: [0.1, 1, 0.1], actions: crit ? [] : ['turn_on', 'turn_off', 'set_mode', 'set_brightness'],
  })
  if (!tech) {
    out.push({
      ...base, id: `HV-${r.id}`, name: `${r.name} — HVAC`, category: 'hvac', controllable: !r.essential, critical: r.essential, ratedKw: (m3(r) * 0.11) / 3.2,
      modes: [['auto', MODE_LABEL.auto], ['cool', MODE_LABEL.cool], ['heat', MODE_LABEL.heat], ['eco', MODE_LABEL.eco], ['standby', MODE_LABEL.standby], ['off', MODE_LABEL.off]],
      range: [0.5, 1, 0.25], actions: r.essential ? ['set_temperature'] : ['set_mode', 'set_temperature', 'set_speed', 'turn_off', 'turn_on'],
    })
    out.push({
      ...base, id: `VT-${r.id}`, name: `${r.name} — ventilyasiya`, category: 'ventilation', controllable: !r.essential, critical: r.essential, ratedKw: m3(r) * 1.8 * 0.00045,
      modes: [['auto', MODE_LABEL.auto], ['full', MODE_LABEL.full], ['min', MODE_LABEL.min], ['off', MODE_LABEL.off]], actions: r.essential ? [] : ['set_mode'],
    })
  }
  if (!tech && r.facadeM2 > 0 && r.archetype !== 'reception') {
    out.push({ ...base, id: `BL-${r.id}`, name: `${r.name} — jalüzlər`, category: 'blinds', controllable: true, critical: false, ratedKw: 0, range: [0, 1, 0.1], modes: [['auto', MODE_LABEL.auto]], actions: ['set_position', 'set_mode'] })
  }
  if (r.type === 'office' || (r.type === 'common' && !r.essential && r.archetype !== 'reception')) {
    out.push({
      ...base, id: `PC-${r.id}`, name: `${r.name} — kompüterlər`, category: 'computer', controllable: true, critical: false, ratedKw: (m3(r) * r.plugWm2) / 1000,
      dataSource: 'estimated', modes: [['auto', MODE_LABEL.auto], ['on', 'Aktiv'], ['sleep', MODE_LABEL.sleep], ['off', MODE_LABEL.off]], actions: ['set_mode', 'turn_on', 'turn_off'],
    })
  }
  if (r.type === 'meeting') {
    out.push({ ...base, id: `DS-${r.id}`, name: `${r.name} — təqdimat ekranı`, category: 'display', controllable: true, critical: false, ratedKw: 0.25, dataSource: 'estimated', modes: [['auto', MODE_LABEL.auto], ['on', MODE_LABEL.on], ['off', MODE_LABEL.off]], actions: ['set_mode', 'turn_on', 'turn_off'] })
  }
  return out
}

function equipmentDevice(e: EquipmentSpec, k: number): BuildingDevice {
  const base = { id: e.id, name: `${e.label} (${e.id})`, floor: e.floor, equipmentIndex: k, ratedKw: e.nominalKw, dataSource: 'simulated' as const, representative: true as const }
  switch (e.type) {
    case 'chiller':
      return { ...base, category: 'chiller', controllable: true, critical: true, modes: [['auto', MODE_LABEL.auto], ['eco', 'Qənaət (su temperaturunun artırılması)']], actions: ['set_mode', 'simulate_maintenance'] }
    case 'boiler':
      return { ...base, category: 'heat_pump', controllable: true, critical: true, modes: [['auto', MODE_LABEL.auto], ['eco', 'Qənaət (su temperaturunun azaldılması)']], actions: ['set_mode'] }
    case 'ahu':
      return { ...base, category: 'ahu', controllable: true, critical: true, range: [0.6, 1, 0.1], actions: ['set_speed'] }
    case 'pump':
      return { ...base, category: 'pump', controllable: true, critical: true, range: [0.7, 1, 0.05], actions: ['set_speed'] }
    case 'panel':
      return { ...base, category: 'electrical_panel', controllable: false, critical: true, actions: [] }
    default:
      return { ...base, category: 'server_cooling', controllable: false, critical: true, actions: [] }
  }
}

const cache = new WeakMap<BuildingModel, { list: BuildingDevice[]; byId: Map<string, BuildingDevice> }>()

export function deviceRegistry(m: BuildingModel) {
  let c = cache.get(m)
  if (!c) {
    const list: BuildingDevice[] = []
    m.equipment.forEach((e, k) => list.push(equipmentDevice(e, k)))
    for (const o of OUTDOOR)
      list.push({
        id: o.id, name: o.label, category: 'outdoor_lighting', floor: 0, controllable: true, critical: o.security, ratedKw: o.kw, dataSource: 'estimated', representative: true,
        modes: [['timer', MODE_LABEL.timer], ['auto', 'Gün işığına görə'], ['on', MODE_LABEL.on], ['off', MODE_LABEL.off]], actions: ['set_mode', 'turn_on', 'turn_off'],
      })
    for (let f = 1; f <= m.floors; f++)
      list.push({
        id: `LT-F${String(f).padStart(2, '0')}-COR`, name: `${f}-ci mərtəbə dəhliz işıqlandırması`, category: 'lighting', floor: f, controllable: true, critical: true,
        ratedKw: ((m.commonAreaM2 / m.floors) * 0.006 * 0.55), dataSource: 'estimated', representative: true, modes: [['normal', MODE_LABEL.normal], ['reduced', 'Azaldılmış (təcili işıq qorunur)']], actions: ['set_mode'],
      })
    for (const r of m.rooms) list.push(...roomDevices(r))
    c = { list, byId: new Map(list.map((d) => [d.id, d])) }
    cache.set(m, c)
  }
  return c
}

export function getDevice(m: BuildingModel, id: string) {
  return deviceRegistry(m).byId.get(id) ?? null
}

/** Devices of a room (unified room panel). */
export function roomDeviceList(m: BuildingModel, roomId: string) {
  return deviceRegistry(m).list.filter((d) => d.roomId === roomId)
}

// ---------------------------------------------------------------- live state of a device (one source: the engine)
export interface DeviceLive {
  mode: string // current effective mode key
  modeLabel: string
  manual: boolean // a manual override is active
  until: number | null
  on: boolean
  powerKw: number
  level?: number // brightness / position / speed
  status: 'normal' | 'warning' | 'fault' | 'off' | 'waste'
  rows: [string, string][]
}

const fmt = (x: number, nd = 1) => x.toLocaleString('az-AZ', { maximumFractionDigits: nd, minimumFractionDigits: nd > 0 ? Math.min(1, nd) : 0 })

function ovr(o: OverrideMap, id: string, p: string, t: number) {
  const v = o[`${id}:${p}`]
  return v && (v.until === null || t < v.until) ? v : null
}

export function deviceLive(tw: Twin, view: ControlView, d: BuildingDevice): DeviceLive {
  const e = tw.engine(view)
  const m = tw.m
  const o = view === 'wattson' ? tw.controls : {}
  const t = tw.t
  const ri = d.roomId ? m.roomIndex.get(d.roomId)! : -1
  const mo = ovr(o, d.id, 'mode', t)
  const manual = !!mo || !!ovr(o, d.id, 'position', t) || !!ovr(o, d.id, 'speed', t) || !!ovr(o, d.id, 'brightness', t) || !!ovr(o, d.id, 'fan', t)
  const until = mo?.until ?? null
  const base = { manual, until }
  switch (d.category) {
    case 'lighting': {
      if (ri < 0) {
        const f = d.floor - 1
        const red = mo?.v === 'reduced'
        return { ...base, mode: red ? 'reduced' : 'normal', modeLabel: red ? 'Azaldılmış' : 'Normal', on: true, powerKw: e.floorCommonKw[f] * 0.55, status: 'normal', rows: [['Təcili işıqlandırma', 'Həmişə aktiv (qorunur)']] }
      }
      const on = e.lights[ri] === 1
      const br = Number(ovr(o, d.id, 'brightness', t)?.v ?? 1)
      const waste = on && tw.occ[ri] === 0 && e.emptyMin[ri] >= 10
      return {
        ...base, mode: mo ? String(mo.v) : 'auto', modeLabel: mo ? MODE_LABEL[String(mo.v)] : `Avtomatik · ${on ? 'yanılı' : 'sönülü'}`, on, powerKw: e.lightKw[ri], level: br,
        status: waste ? 'waste' : on ? 'normal' : 'off',
        rows: [['Parlaqlıq', `${Math.round(br * 100)}%`], ['Nominal güc', `${fmt(d.ratedKw, 2)} kVt`], ['İnsan sayı', `${Math.round(tw.occ[ri])}`]],
      }
    }
    case 'hvac': {
      const heat = e.heat[ri]
      const cool = e.cool[ri]
      const st = cool > 0.05 ? 'Soyudur' : heat > 0.05 ? 'İsidir' : 'Gözləyir'
      const fan = Number(ovr(o, d.id, 'fan', t)?.v ?? 1)
      return {
        ...base, mode: mo ? String(mo.v) : 'auto', modeLabel: mo ? MODE_LABEL[String(mo.v)] : 'Avtomatik', on: heat + cool > 0.05, powerKw: e.hvacKw[ri], level: fan,
        status: e.conflict[ri] ? 'warning' : e.waste[ri] > 0.05 && e.mode[ri] === 0 && tw.occ[ri] === 0 ? 'waste' : 'normal',
        rows: [
          ['Vəziyyət', st], ['Cari temperatur', `${fmt(e.T[ri])} °C`], ['Hədəflər', `${fmt(e.heatSp[ri])} / ${fmt(e.coolSp[ri])} °C`],
          ['Ventilyator sürəti', fan >= 1 ? 'Yüksək' : fan >= 0.75 ? 'Orta' : 'Aşağı'], ['İstilik / soyuq gücü', `${fmt(heat)} / ${fmt(cool)} kVt (termal)`],
        ],
      }
    }
    case 'ventilation': {
      const v = e.vent[ri]
      return {
        ...base, mode: mo ? String(mo.v) : 'auto', modeLabel: `${mo ? MODE_LABEL[String(mo.v)] : 'Avtomatik'} · ${['söndürülüb', 'minimum', 'tam'][v]}`, on: v > 0, powerKw: e.fanKw[ri],
        status: e.co2[ri] > 1200 ? 'warning' : v === 2 && tw.occ[ri] === 0 ? 'waste' : v ? 'normal' : 'off',
        rows: [['Hava sərfi rejimi', ['Söndürülüb', 'Minimum', 'Tam'][v]], ['CO₂ (model)', `${Math.round(e.co2[ri])} ppm`], ['İnsan sayı', `${Math.round(tw.occ[ri])}`]],
      }
    }
    case 'blinds': {
      const p = e.blind[ri]
      const r = m.rooms[ri]
      return {
        ...base, mode: ovr(o, d.id, 'position', t) ? 'manual' : 'auto', modeLabel: ovr(o, d.id, 'position', t) ? 'Əl ilə' : 'Avtomatik', on: p > 0.05, powerKw: 0, level: p, status: 'normal',
        rows: [['Bağlılıq', `${Math.round(p * 100)}%`], ['Günəş istiliyi (model)', `${fmt(r.facadeM2 * 0.4 * 0.35 * tw.solarNow * r.solarFactor * (1 - 0.8 * p), 2)} kVt`]],
      }
    }
    case 'computer': {
      const pm = e.pcState[ri]
      const occ = tw.occ[ri]
      const label = pm === 2 ? 'Aktiv' : pm === 1 ? 'Yuxu' : pm === 0 ? 'Sönülü' : occ > 0 ? 'Avtomatik · istifadədə' : 'Avtomatik · gözləmə'
      return { ...base, mode: mo ? String(mo.v) : 'auto', modeLabel: label, on: pm === 2 || (pm < 0 && occ > 0), powerKw: e.plugKw[ri], status: 'normal', rows: [['Qrup gücü (təxmini)', `${fmt(e.plugKw[ri], 2)} kVt`]] }
    }
    case 'display': {
      const on = e.displayOn[ri] === 1
      return { ...base, mode: mo ? String(mo.v) : 'auto', modeLabel: `${mo ? MODE_LABEL[String(mo.v)] : 'Avtomatik'} · ${on ? 'yanılı' : 'sönülü'}`, on, powerKw: on ? 0.25 : 0.004, status: on && tw.occ[ri] === 0 ? 'waste' : 'normal', rows: [['Güc (təxmini)', on ? '0,25 kVt' : '4 Vt (gözləmə)']] }
    }
    case 'outdoor_lighting': {
      const k = OUTDOOR.findIndex((x) => x.id === d.id)
      const lv = e.outdoorLevel[k]
      const dark = tw.solarNow < 0.02
      const mk = mo ? String(mo.v) : e.policies.has('exteriorAuto') && view === 'wattson' ? 'auto' : 'timer'
      return {
        ...base, mode: mk, modeLabel: d.modes!.find((x) => x[0] === mk)?.[1] ?? mk, on: lv > 0, powerKw: d.ratedKw * lv, level: lv,
        status: lv > 0 && !dark ? 'waste' : lv > 0 ? 'normal' : 'off',
        rows: [['Səviyyə', `${Math.round(lv * 100)}%`], ['Gün işığı', dark ? 'Yoxdur (qaranlıq)' : 'Var'], ['Nominal güc (fərziyyə)', `${fmt(d.ratedKw)} kVt`]],
      }
    }
    default: {
      const k = d.equipmentIndex!
      const st = tw.equipmentState(view, k)
      const sp = Number(ovr(o, d.id, 'speed', t)?.v ?? 1)
      const maint = !!ovr(o, d.id, 'maintenance', t)
      const rows: [string, string][] = [
        ['Cari güc', `${fmt(st.powerKw)} kVt`], ['Gözlənilən güc', `${fmt(st.expectedPowerKw)} kVt`], ['Nominal güc', `${fmt(d.ratedKw)} kVt`],
        ['Səmərəlilik', d.category === 'chiller' || d.category === 'heat_pump' || d.category === 'server_cooling' ? `COP ${fmt(st.efficiency, 2)}` : '—'],
        ['Texniki vəziyyət', `${st.healthScore}/100`], ['İşləmə saatı (simulyasiya)', `${fmt(st.operatingHours)} saat`],
      ]
      if (d.range) rows.push(['Sürət', `${Math.round(sp * 100)}%`])
      if (maint) rows.push(['Texniki xidmət', 'Hipotetik təmir modelləşdirilir'])
      return {
        ...base, mode: mo ? String(mo.v) : 'auto', modeLabel: mo ? MODE_LABEL[String(mo.v)] ?? String(mo.v) : 'Avtomatik', on: st.status !== 'off', powerKw: st.powerKw, level: sp,
        status: st.status, rows,
      }
    }
  }
}
