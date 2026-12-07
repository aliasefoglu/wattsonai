/** Simplified, physically motivated single-zone room model (lumped RC):
 *
 *   C · dT/dt = UA·(T_out − T_in) + Q_people + Q_equipment + Q_solar + Q_ventilation + Q_heating − Q_cooling
 *
 * Units: kW, kWh, °C, hours. C [kWh/°C], UA [kW/°C]. All coefficients are documented demonstration assumptions for an
 * office building, not measured properties of the user's building.
 */

export const THERMAL_ASSUMPTIONS = {
  /** effective thermal capacitance per m² floor area (light office construction + furniture) */
  capacitanceKwhPerCm2: 0.035,
  /** envelope conductance per m² facade (glazing-dominated curtain wall, ≈1.8 W/m²K incl. frames) */
  envelopeKwPerCm2Facade: 0.0018,
  /** infiltration / inter-zone exchange per m² floor */
  leakKwPerCm2: 0.0004,
  /** sensible heat of one seated office worker — illustrative (depends on activity, clothing, environment) */
  sensibleHeatPerPersonKw: 0.075,
  windowToWallRatio: 0.4,
  solarHeatGainCoefficient: 0.35,
  /** volumetric heat capacity of air: 1.2 kg/m³ · 1.006 kJ/kgK / 3600 → kWh/(m³·°C) */
  airKwhPerM3C: 0.000335,
  heatRecovery: 0.6,
  /** terminal capacity per m² (thermal) */
  coolingCapacityKwPerM2: 0.11,
  heatingCapacityKwPerM2: 0.09,
  meetingCapacityFactor: 1.35,
  /** control horizon of the ideal setpoint tracking controller (hours) */
  controlHorizonH: 0.25,
  /** specific fan power: kW per (m³/h) */
  fanKwPerM3h: 0.00045,
  ventFullM3hPerM2: 1.8,
  ventPerPersonM3h: 36,
  ventMinM3hPerM2: 0.4,
}

export interface ThermalInputs {
  temperatureC: number
  outdoorC: number
  capacitanceKwhPerC: number
  envelopeKwPerC: number
  occupancy: number
  sensibleHeatPerPersonKw: number
  equipmentHeatKw: number
  solarHeatKw: number
  ventilationHeatKw: number
  heatingThermalKw: number
  coolingThermalKw: number
  dtHours: number
}

export function netGainsKw(x: Omit<ThermalInputs, 'heatingThermalKw' | 'coolingThermalKw' | 'dtHours'>): number {
  return (
    x.envelopeKwPerC * (x.outdoorC - x.temperatureC) +
    x.occupancy * x.sensibleHeatPerPersonKw +
    x.equipmentHeatKw +
    x.solarHeatKw +
    x.ventilationHeatKw
  )
}

/** One explicit Euler step. Stable for dt ≪ C/UA (dt ≤ 5 min here; C/UA is many hours). */
export function stepTemperature(x: ThermalInputs): number {
  const net = netGainsKw(x) + x.heatingThermalKw - x.coolingThermalKw
  return x.temperatureC + (net * x.dtHours) / Math.max(x.capacitanceKwhPerC, 0.01)
}

/**
 * Ideal setpoint-tracking terminal unit with a capacity limit: the thermal power that would bring the room to the
 * setpoint within the control horizon, given the current gains. Heating and cooling are computed independently —
 * overlapping setpoints therefore make both run at the same time (the heating/cooling conflict is physical, not drawn).
 */
export function terminalOutput(T: number, gainsKw: number, C: number, heatSp: number | null, coolSp: number | null, heatCap: number, coolCap: number) {
  const tau = THERMAL_ASSUMPTIONS.controlHorizonH
  const heat = heatSp === null ? 0 : Math.min(heatCap, Math.max(0, ((heatSp - T) * C) / tau - gainsKw))
  const cool = coolSp === null ? 0 : Math.min(coolCap, Math.max(0, ((T - coolSp) * C) / tau + gainsKw))
  return { heat, cool }
}

/** Global horizontal-ish irradiance on the facade (kW/m²) — clear-sky shape for Baku's latitude, illustrative. */
export function solarKwPerM2(date: Date): number {
  const doy = Math.floor((Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) - Date.UTC(date.getUTCFullYear(), 0, 0)) / 86400000)
  const h = date.getUTCHours() + date.getUTCMinutes() / 60
  const len = 12 + 2.6 * Math.cos((2 * Math.PI * (doy - 172)) / 365)
  const rise = 13 - len / 2
  if (h <= rise || h >= rise + len) return 0
  const peak = 0.33 + 0.17 * Math.cos((2 * Math.PI * (doy - 172)) / 365)
  return peak * Math.sin((Math.PI * (h - rise)) / len)
}

/** Chiller COP falls with outdoor temperature (condensing temperature); heat pump COP rises with it. */
export function chillerCop(nominal: number, health: number, outdoorC: number) {
  return Math.max(1.2, nominal * health * (1 - 0.018 * (outdoorC - 30)))
}
export function heatPumpCop(nominal: number, outdoorC: number) {
  return Math.min(4.2, Math.max(1.6, nominal * (1 + 0.025 * (outdoorC - 7))))
}
