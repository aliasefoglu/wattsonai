import type { Season } from './types'

/** Configurable demonstration defaults — not a legal requirement and not a claim of compliance with any standard. */
export const DEFAULT_COMFORT_POLICY = {
  winterThresholdC: 12,
  summerThresholdC: 18,
  seasonHysteresisC: 1,

  winterOccupiedHeatingC: 20.5,
  winterOccupiedCoolingC: 25.5,
  winterStandbyHeatingC: 16,

  summerOccupiedCoolingC: 24.5,
  summerOccupiedHeatingC: 20,
  summerStandbyCoolingC: 28,

  transitionHeatingC: 21,
  transitionCoolingC: 24,

  standbyHeatingC: 16,
  standbyCoolingC: 28,

  minimumDeadbandC: 3,
  /** frost / overheating protection that is always enforced, in every mode */
  freezeProtectionC: 10,
  overheatProtectionC: 32,

  emptyRoomDelayMinutes: 10,
  preconditioningMinutes: 15,
  maxPreconditioningMinutes: 120,

  /** occupied comfort tolerance around the active setpoints */
  comfortToleranceC: 1.0,
}
export type ComfortPolicy = typeof DEFAULT_COMFORT_POLICY

/** Season from the rolling 24-hour outdoor mean, with hysteresis (no flip-flopping around a threshold). */
export function seasonOf(mean24: number, prev: Season | null, p: ComfortPolicy = DEFAULT_COMFORT_POLICY): Season {
  if (prev === 'winter' && mean24 < p.winterThresholdC + p.seasonHysteresisC) return 'winter'
  if (prev === 'summer' && mean24 > p.summerThresholdC - p.seasonHysteresisC) return 'summer'
  if (mean24 < p.winterThresholdC) return 'winter'
  if (mean24 > p.summerThresholdC) return 'summer'
  return 'transition'
}

export function occupiedSetpoints(season: Season, p: ComfortPolicy = DEFAULT_COMFORT_POLICY) {
  if (season === 'winter') return { heat: p.winterOccupiedHeatingC, cool: p.winterOccupiedCoolingC }
  if (season === 'summer') return { heat: p.summerOccupiedHeatingC, cool: p.summerOccupiedCoolingC }
  return { heat: p.transitionHeatingC, cool: p.transitionCoolingC }
}

export function standbySetpoints(season: Season, p: ComfortPolicy = DEFAULT_COMFORT_POLICY) {
  if (season === 'winter') return { heat: p.winterStandbyHeatingC, cool: p.overheatProtectionC }
  if (season === 'summer') return { heat: p.freezeProtectionC + 4, cool: p.summerStandbyCoolingC }
  return { heat: p.standbyHeatingC, cool: p.standbyCoolingC }
}

/** Heating/cooling setpoints for a single user target: winter heats TO the target, summer cools TO it; the other side
 * keeps a 3 °C deadband so heating and cooling never fight. */
export function targetSetpoints(target: number, season: Season): { heat: number; cool: number } {
  if (season === 'winter') return { heat: target, cool: target + 3 }
  if (season === 'summer') return { heat: target - 3, cool: target }
  return { heat: target - 1.5, cool: target + 1.5 }
}

/** The automatic (policy) comfort target shown on a thermostat for a season. */
export function policyTarget(season: Season): number {
  const sp = occupiedSetpoints(season)
  if (season === 'winter') return sp.heat
  if (season === 'summer') return sp.cool
  return (sp.heat + sp.cool) / 2
}

/** Range in which a person may set a room thermostat (simulation). Wider settings are clamped, never rewarded. */
export function permittedRange(season: Season): { lo: number; hi: number } {
  if (season === 'winter') return { lo: 19, hi: 23 }
  if (season === 'summer') return { lo: 22, hi: 27 }
  return { lo: 20, hi: 25 }
}

/** Occupied comfort band used to assess comfort from the simulated room temperature (not from the setpoint). */
export function comfortBand(season: Season, p: ComfortPolicy = DEFAULT_COMFORT_POLICY) {
  const sp = occupiedSetpoints(season, p)
  if (season === 'winter') return { lo: sp.heat - p.comfortToleranceC, hi: 26 }
  if (season === 'summer') return { lo: 20, hi: sp.cool + p.comfortToleranceC }
  return { lo: sp.heat - p.comfortToleranceC, hi: sp.cool + p.comfortToleranceC }
}

/** Enforce the minimum heating/cooling deadband by lowering the heating setpoint (never raising cooling into discomfort). */
export function withDeadband(heat: number, cool: number, p: ComfortPolicy = DEFAULT_COMFORT_POLICY) {
  return cool - heat < p.minimumDeadbandC ? { heat: cool - p.minimumDeadbandC, cool } : { heat, cool }
}

export const SEASON_AZ: Record<Season, string> = { winter: 'Qış rejimi', summer: 'Yay rejimi', transition: 'Keçid dövrü' }

// ---------------------------------------------------------------- calendar
/** Indicative Azerbaijani public holidays (fixed-date ones; movable religious holidays are not modelled). */
const HOLIDAYS: Record<string, string> = {
  '01-01': 'Yeni il', '01-02': 'Yeni il', '03-08': 'Qadınlar günü', '03-20': 'Novruz bayramı', '03-21': 'Novruz bayramı',
  '03-22': 'Novruz bayramı', '03-23': 'Novruz bayramı', '03-24': 'Novruz bayramı', '05-09': 'Qələbə günü (1945)',
  '05-28': 'Müstəqillik günü', '06-15': 'Milli Qurtuluş günü', '06-26': 'Silahlı Qüvvələr günü', '11-08': 'Zəfər günü',
  '11-09': 'Dövlət bayrağı günü', '12-31': 'Həmrəylik günü',
}

export type DayType = 'workday' | 'weekend' | 'holiday' | 'short'

export function calendarDay(ms: number, extraHolidays: Record<string, string> = {}): { type: DayType; label: string } {
  const d = new Date(ms)
  const iso = d.toISOString().slice(0, 10)
  const md = iso.slice(5)
  const name = extraHolidays[iso] ?? HOLIDAYS[md]
  if (name) return { type: 'holiday', label: `${name} — bayram günü` }
  const wd = d.getUTCDay()
  if (wd === 0 || wd === 6) return { type: 'weekend', label: wd === 6 ? 'Şənbə — istirahət günü' : 'Bazar — istirahət günü' }
  // the working day before a holiday is shortened by one hour
  const next = new Date(ms + 86400000).toISOString().slice(5, 10)
  if (HOLIDAYS[next] && !HOLIDAYS[md]) return { type: 'short', label: 'Qısaldılmış iş günü' }
  return { type: 'workday', label: 'İş günü' }
}
