/** Wattson Live — simulation types. Everything here is modelled; the only measured inputs are the uploaded dataset's
 * building-level series (outdoor temperature, occupancy, metered energy) when a historical period is replayed. */

export type DataSource = 'measured' | 'estimated' | 'simulated'

export type RoomType = 'office' | 'meeting' | 'technical' | 'common' | 'corridor'

export type RoomMode = 'occupied' | 'preparing' | 'standby' | 'holiday' | 'maintenance'

export type Season = 'winter' | 'summer' | 'transition'

export type ControlView = 'baseline' | 'wattson'

export interface Reservation {
  id: string
  roomId: string
  /** epoch milliseconds (simulation clock, local time of the building) */
  startTime: number
  endTime: number
  expectedPeople: number
  title: string
  /** requested comfort target (°C), clamped to the permitted seasonal range */
  preferredTemperatureC?: number
}

/** Static description of a modelled room (from the backend inventory / building configuration). */
export interface RoomSpec {
  id: string
  floor: number // 1-based
  name: string
  type: RoomType
  /** original inventory archetype (open_office, office, meeting, conference, server, ...) */
  archetype: string
  label: string
  areaM2: number
  capacity: number
  essential: boolean
  facadeM2: number
  /** orientation factor 0..1 for solar gain (south/west facades receive more) */
  solarFactor: number
  lightingWm2: number
  plugWm2: number
  /** seated staff assigned to this room (offices) */
  staff: number
  /** the building-management (BMS) control room of the representative headquarters */
  bms?: boolean
}

export interface RoomState {
  id: string
  occupancy: number
  temperatureC: number
  heatingSetpointC: number
  coolingSetpointC: number
  lightsOn: boolean
  ventilation: 'off' | 'min' | 'full'
  heatingKw: number // thermal
  coolingKw: number // thermal
  lightingPowerKw: number
  hvacPowerKw: number // electrical (heating + cooling share)
  plugLoadKw: number
  ventilationPowerKw: number
  mode: RoomMode
  /** minutes since the room became empty (Infinity while never occupied today) */
  emptyMinutes: number
  comfortOk: boolean | null // null when unoccupied (comfort is only assessed for occupied rooms)
  wasteKw: number // electrical load that serves nobody (empty room lights/HVAC/full ventilation)
}

export type EquipmentType = 'chiller' | 'ahu' | 'pump' | 'panel' | 'boiler' | 'server_cooling'

export interface EquipmentSpec {
  id: string
  type: EquipmentType
  label: string
  floor: number // 0 = ground/basement plant, floors+1 = roof
  servedRoomIds: string[]
  nominalKw: number
  nominalEfficiency: number // COP for chillers/heat pumps, 1 for others
}

export interface EquipmentState {
  id: string
  status: 'normal' | 'warning' | 'fault' | 'off'
  powerKw: number
  expectedPowerKw: number
  efficiency: number
  healthScore: number // 0..100
  operatingHours: number
  source: DataSource
}

export interface ControlDecision {
  id: string
  key: string
  timestamp: number
  title: string
  reason: string
  evidence: string[]
  evidenceIds: string[]
  affectedRoomIds: string[]
  affectedEquipmentIds: string[]
  actionType: PolicyKey | 'investigate'
  confidence?: number
  status: 'proposed' | 'simulated' | 'verified' | 'rejected'
  appliedAt?: number
  estimatedSavingsKwh?: number
  verifyNote?: string
  comfortConstraints: string[]
  source: 'analysis' | 'simulation' | 'manual'
}

export type PolicyKey = 'standbyEmpty' | 'calendarStandby' | 'deadband' | 'precondition' | 'maintenance' | 'daylight' | 'solarBlinds' | 'pcStandby' | 'demandVent' | 'exteriorAuto'

export interface Metrics {
  energyKwh: number
  peakKw: number
  comfortViolationMin: number // occupied room-minutes outside the comfort band
  equipmentHours: number // Σ running hours of plant equipment
  heatingCoolingConflictMin: number // room-minutes with heating and cooling at the same time
}

export interface SimulationState {
  timestamp: number
  outdoorTemperatureC: number
  outdoorMean24C: number
  season: Season
  dayType: 'workday' | 'weekend' | 'holiday' | 'short'
  dayLabel: string
  occupancyTotal: number
  rooms: RoomState[]
  equipment: EquipmentState[]
  totalPowerKw: number
  metrics: Metrics
  /** measured values of the replayed dataset hour (historical replay only) */
  measured?: { buildingKw: number | null; expectedKw: number | null; occupancy: number | null; findingIds: string[] }
}
