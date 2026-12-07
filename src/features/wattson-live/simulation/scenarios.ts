import type { BuildingModel } from './building'
import type { PolicyKey, Reservation, RoomSpec } from './types'

export type ScenarioId = 'normal' | 'meeting' | 'holiday' | 'chiller' | 'afterhours' | 'conflict' | 'replay'
export type LayerId = 'normal' | 'temperature' | 'energy' | 'occupancy' | 'equipment' | 'decisions'
export type ViewMode = 'exterior' | 'section' | 'floor' | 'room' | 'equipment'

export const MIN = 60000
export const HOUR = 3600000
/** Building-local wall-clock time is stored as UTC epoch (no time-zone conversion anywhere). */
export const at = (iso: string) => Date.parse(iso + ':00Z')

export interface BaselineFaults {
  /** the BMS calendar has no public holidays (common in practice): the normal schedule runs on them */
  bmsIgnoresHoliday: boolean
  /** lighting runs on a timer for the whole BMS schedule instead of presence */
  lightsOnTimer: boolean
  /** share of rooms whose lights are forgotten on after the last person leaves (until cleaning ends, 23:00) */
  forgottenLightsShare: number
  /** BMS occupied schedule: start/end relative to working hours (hours) */
  scheduleLeadH: number
  scheduleLagH: number
  /** rooms whose heating and cooling setpoints overlap (misconfigured zone controllers) */
  conflictRooms: (m: BuildingModel) => string[]
  /** chiller fouling: COP falls linearly from nominal to toHealth × nominal over overH hours from the scenario start */
  chillerDegradation: { id: string; toHealth: number; overH: number } | null
}

export interface ScenarioDef {
  id: ScenarioId
  title: string
  short: string
  description: string
  start: string
  durationH: number
  weather: { meanC: number; ampC: number }
  faults: BaselineFaults
  focus: { view: ViewMode; layer: LayerId; floor?: (m: BuildingModel) => number; room?: (m: BuildingModel) => string | null; equipment?: string }
  reservations?: (m: BuildingModel, startMs: number) => Reservation[]
  initialRoomTemp?: (m: BuildingModel) => Map<string, number>
  /** the decision the scenario is designed to demonstrate */
  demonstrates: PolicyKey
  problem: string
}

const NO_FAULTS: BaselineFaults = {
  bmsIgnoresHoliday: true, lightsOnTimer: false, forgottenLightsShare: 0.15, scheduleLeadH: 1, scheduleLagH: 1.5,
  conflictRooms: () => [], chillerDegradation: null,
}

/** The meeting room used by the reservation scenario: on floor 8 (or the nearest floor that has one), capacity closest to 16. */
export function demoMeetingRoom(m: BuildingModel): RoomSpec | null {
  const target = Math.min(8, m.floors)
  const meet = m.rooms.filter((r) => (r.archetype === 'meeting' || r.archetype === 'conference') && r.capacity >= 4)
  if (!meet.length) return null
  return [...meet].sort((a, b) => Math.abs(a.floor - target) - Math.abs(b.floor - target) || Math.abs(a.capacity - 16) - Math.abs(b.capacity - 16))[0]
}

export const SCENARIOS: ScenarioDef[] = [
  {
    id: 'normal', title: 'Adi iş günü', short: 'Adi gün',
    description: 'Mülayim may günü: işçilər gəlir, iclaslar keçirilir, bina adi qrafiklə işləyir.',
    start: '2025-05-14T07:30', durationH: 14, weather: { meanC: 20, ampC: 5 }, faults: NO_FAULTS,
    focus: { view: 'exterior', layer: 'normal' }, demonstrates: 'standbyEmpty',
    problem: 'Boş qalan otaqlarda işıq və kondisioner qrafik üzrə işləməyə davam edir.',
  },
  {
    id: 'meeting', title: 'İclas otağının hazırlanması', short: 'İclas otağı',
    description: '14:00–15:30 üçün 12 nəfərlik iclas. Bayırda 31 °C, otaq 28 °C-dədir. Rezervasiyaya görə otaq əvvəlcədən soyudulur.',
    start: '2025-07-16T12:30', durationH: 4.5, weather: { meanC: 26.5, ampC: 5 },
    faults: { ...NO_FAULTS },
    focus: { view: 'room', layer: 'temperature', floor: (m) => demoMeetingRoom(m)?.floor ?? 1, room: (m) => demoMeetingRoom(m)?.id ?? null },
    reservations: (m, s) => {
      const r = demoMeetingRoom(m)
      if (!r) return []
      const day = Math.floor(s / 86400000) * 86400000
      return [{ id: 'res-demo-1', roomId: r.id, startTime: day + 14 * HOUR, endTime: day + 15.5 * HOUR, expectedPeople: Math.min(12, r.capacity), title: 'Layihə iclası' }]
    },
    initialRoomTemp: (m) => {
      const r = demoMeetingRoom(m)
      return new Map(r ? [[r.id, 28]] : [])
    },
    demonstrates: 'precondition',
    problem: 'Adi idarəetmədə otaq yalnız insanlar gələndə soyudulur — iclasın ilk hissəsi isti keçir.',
  },
  {
    id: 'holiday', title: 'Bayram günü enerji israfı', short: 'Bayram günü',
    description: 'Novruz bayramı. Binada yalnız növbətçi heyət var, amma BMS qrafiki yenilənməyib: isitmə, işıq və ventilyasiya iş günü kimi işləyir.',
    start: '2025-03-21T07:30', durationH: 12, weather: { meanC: 8, ampC: 4 },
    faults: { ...NO_FAULTS, bmsIgnoresHoliday: true, lightsOnTimer: true },
    focus: { view: 'exterior', layer: 'energy' }, demonstrates: 'calendarStandby',
    problem: 'Boş binada isitmə, işıqlandırma və tam ventilyasiya iş günü rejimində işləyir.',
  },
  {
    id: 'chiller', title: 'Çiller səmərəliliyinin azalması', short: 'Çiller',
    description: 'İsti iyul günü. Çiller 1-in kondensatoru çirklənir və səmərəliliyi (COP) tədricən düşür — eyni soyutma üçün daha çox elektrik lazımdır.',
    start: '2025-07-22T09:00', durationH: 9, weather: { meanC: 30, ampC: 5 },
    faults: { ...NO_FAULTS, chillerDegradation: { id: 'CH-01', toHealth: 0.62, overH: 3 } },
    focus: { view: 'equipment', layer: 'equipment', equipment: 'CH-01' }, demonstrates: 'maintenance',
    problem: 'Çiller 1 normaldan xeyli çox elektrik sərf edir; soyutma yükü dəyişməyib.',
  },
  {
    id: 'afterhours', title: 'İş saatlarından sonra artıq istehlak', short: 'İşdən sonra',
    description: 'Oktyabr axşamı. İşçilər evə gedir, amma otaqların bir hissəsində işıq yanılı qalır, kondisioner isə qrafiklə 21:00-a qədər işləyir.',
    start: '2025-10-15T16:30', durationH: 7, weather: { meanC: 17, ampC: 4 },
    faults: { ...NO_FAULTS, forgottenLightsShare: 0.45, scheduleLagH: 3 },
    focus: { view: 'exterior', layer: 'energy' }, demonstrates: 'standbyEmpty',
    problem: 'Boş otaqlarda işıq və kondisioner işləməyə davam edir.',
  },
  {
    id: 'conflict', title: 'İsitmə və soyutma konflikti', short: 'Konflikt',
    description: 'Noyabr günü. Bir neçə mərtəbədə zonaların isitmə və soyutma hədəfləri üst-üstə düşür: eyni otaqda isitmə və soyutma eyni vaxtda işləyir.',
    start: '2025-11-12T09:30', durationH: 8, weather: { meanC: 11, ampC: 3 },
    faults: {
      ...NO_FAULTS,
      conflictRooms: (m) => m.rooms.filter((r) => r.floor >= Math.max(1, Math.round(m.floors * 0.35)) && r.floor <= Math.max(1, Math.round(m.floors * 0.55)) && r.type === 'office').map((r) => r.id),
    },
    focus: { view: 'section', layer: 'decisions', floor: (m) => Math.max(1, Math.round(m.floors * 0.45)) }, demonstrates: 'deadband',
    problem: 'İsitmə 23 °C, soyutma 22 °C-yə ayarlanıb — iki sistem bir-birinə qarşı işləyir.',
  },
]

export const REPLAY_FAULTS: BaselineFaults = NO_FAULTS

export function scenarioById(id: ScenarioId): ScenarioDef {
  return SCENARIOS.find((s) => s.id === id) ?? SCENARIOS[0]
}

/** Long-term monthly mean outdoor temperature for Baku (approximate climate normals, °C) — used when the user picks a
 * date other than the scenario's own day. Illustrative, not observed weather. */
const BAKU_MONTHLY = [4.4, 4.6, 7.3, 12.6, 18.4, 23.5, 26.6, 26.4, 22.1, 16.4, 11.1, 6.9]
export function climateWeather(ms: number) {
  const d = new Date(ms)
  const m = d.getUTCMonth()
  const f = (d.getUTCDate() - 15) / 30
  const n = f >= 0 ? (m + 1) % 12 : (m + 11) % 12
  const mean = BAKU_MONTHLY[m] + (BAKU_MONTHLY[n] - BAKU_MONTHLY[m]) * Math.abs(f)
  return { meanC: Math.round(mean * 10) / 10, ampC: 4.5 }
}
