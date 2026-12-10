import { req } from './api'

export type AlertSource = 'historical_analysis' | 'historical_replay' | 'synthetic_simulation' | 'live_telemetry'
export type Severity = 'info' | 'warning' | 'critical'
export type DeliveryStatus = 'pending' | 'sent' | 'failed' | 'suppressed' | 'not_configured'

export interface WattsonAlert {
  id: string
  dedupKey: string
  datasetId: string | null
  analysisId: string | null
  findingId: string | null
  scenario: string | null
  source: AlertSource
  sourceLabel: string
  severity: Severity
  title: string
  description: string
  eventStartAt: string
  eventEndAt: string | null
  detectedAt: string | null
  detectionMethod: string | null
  createdAt: string
  hours: string | null
  building: string | null
  roomIds: string[]
  equipmentIds: string[]
  locationNote: string
  excessEnergyKwh: number | null
  estimatedSavingsKwh: number | null
  tariffAznPerKwh: number | null
  estimatedFinancialImpactAzn: number | null
  estimatedSavingsAzn: number | null
  causeHypothesis: string | null
  recommendation: string | null
  confidence: number | null
  evidenceIds: string[]
  deliveryStatus: DeliveryStatus
  deliveryNote: string | null
  deliveredAt: string | null
  attempts: number
  read: boolean
}

export interface AlertList {
  alerts: WattsonAlert[]
  unread: number
  email: { configured: boolean; enabled: boolean; last_sent_at: string | null }
  admin: boolean
}

export interface AlertSettings {
  email_enabled: boolean
  historical_enabled: boolean
  simulation_enabled: boolean
  live_enabled: boolean
  min_severity: Severity
  cooldown_minutes: number
  historical_mode: 'summary' | 'individual'
  max_per_hour: number
  max_per_day: number
  public_auto_enabled?: boolean
  public_max_per_session_day?: number
  public_max_per_day?: number
  public_dedup_hours?: number
  individual_max_per_analysis?: number
}

export interface AlertSettingsResponse {
  settings: AlertSettings
  admin: boolean
  admin_configured: boolean
  email: {
    configured: boolean
    recipient_masked: string
    recipient?: string
    last_sent_at: string | null
    sent_last_hour: number
    sent_last_day: number
    transport: string
    host?: string
    port?: number
    username_set?: boolean
    password_set?: boolean
    enabled_env?: boolean
  }
  live_telemetry_available: boolean
}

export interface Tariff {
  azn_per_kwh: number
  qepik_per_kwh: number
  is_default: boolean
  label: string
  category: string
  source: string
  status: string
}

export interface CausalDetection {
  method: string
  detected: boolean
  detected_on: string | null
  detected_at: string | null
  lag_days: number | null
  note: string
  start: string
  end: string
}

export const alertsApi = {
  list: () => req<AlertList>('/alerts'),
  read: (id: string) => req<{ updated: number }>(`/alerts/${id}/read`, { method: 'POST' }),
  readAll: () => req<{ updated: number }>('/alerts/read-all', { method: 'POST' }),
  historical: (analysis_id: string, notify = true) =>
    req<{ created: number; total_official: number; email_mode: string | null }>('/alerts/historical', { method: 'POST', json: { analysis_id, notify } }),
  replay: (analysis_id: string, finding_id: string, sim_time?: string) =>
    req<{ alert: WattsonAlert; created: boolean; detection: CausalDetection }>('/alerts/replay', { method: 'POST', json: { analysis_id, finding_id, sim_time } }),
  simulation: (body: { scenario: string; sim_time: string; excess_kwh?: number | null; room_ids?: string[]; equipment_ids?: string[]; detail?: string }) =>
    req<{ alert: WattsonAlert; created: boolean }>('/alerts/simulation', { method: 'POST', json: body }),
  settings: () => req<AlertSettingsResponse>('/alerts/settings'),
  putSettings: (s: AlertSettings) => req<AlertSettings>('/alerts/settings', { method: 'PUT', json: s }),
  testEmail: () => req<{ status: string; to: string }>('/alerts/test-email', { method: 'POST' }),
  link: (token: string) => req<{ analysis_id: string | null; finding_id: string | null; at: string | null; alert_id: string }>(`/alerts/link/${encodeURIComponent(token)}`),
  detections: (analysis_id: string) => req<{ detections: Record<string, CausalDetection>; method: string }>(`/replay/${analysis_id}/detections`),
  tariff: () => req<Tariff>('/settings/tariff'),
  putTariff: (azn_per_kwh: number, label?: string) => req<Tariff>('/settings/tariff', { method: 'PUT', json: { azn_per_kwh, label } }),
  resetTariff: () => req<Tariff>('/settings/tariff', { method: 'DELETE' }),
}
