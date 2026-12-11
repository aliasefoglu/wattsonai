export interface QualityIssue {
  code: string
  severity: 'info' | 'warning' | 'error'
  message: string
  count: number
  examples: string[]
}

export interface EventHypothesis {
  cause: string
  confirmation: string
  prevention: string
  inference: string[]
  status: string
}

export interface WasteEvent {
  eid: string
  kind: 'period' | 'recurring' | 'spike' | 'allday'
  series: string
  daypart: string
  start: string
  end: string
  hours: number
  days: number
  actual_kwh: number
  expected_kwh: number
  excess_kwh: number
  excess_low_kwh: number
  excess_high_kwh: number
  rel_excess: number | null
  z: number
  confidence: number
  methods: {
    baselines: Record<string, number>
    knn_excess_kwh: number | null
    knn_comparables_per_hour: number
    agreeing_methods: number
    total_methods: number
    isolation_forest_share: number
    cusum_score: number
    trend_slope_kwh_per_day: number
    rule?: string
    share_days_elevated?: number
    allday_rule?: string
    merged_from?: string[]
  }
  context: {
    mean_temp_c: number
    min_temp_c: number
    max_temp_c: number
    mean_occupancy: number | null
    workday_share: number
    mean_actual_kwh_h: number
    mean_expected_kwh_h: number
    hours_of_day: number[]
    affected_dates: number
    reference?: string
  }
  hypothesis: EventHypothesis
  evidence_short: string
  selected: boolean
  rank: number
}

export interface SavingsItem {
  key: string
  name: string
  eligible_kwh: number
  recovery: number
  saved_kwh: number
  annual_kwh: number
  annual_azn: number | null
  implementation_cost_azn: number | null
  payback_years: number | null
  co2_kg: number | null
  provenance: string
}

export interface SavingsScenario {
  label: string
  items: SavingsItem[]
  total_annual_kwh: number
  total_annual_azn: number | null
  share_of_consumption: number | null
}

export interface Intervention {
  key: string
  name: string
  applies: string
  recovery: number
  difficulty: string
  comfort: string
  eligible_kwh: number
  eligible_low_kwh: number
  eligible_high_kwh: number
  events: string[]
  provenance?: string
  assumption?: string
}

export interface SavingsResult {
  detected_excess_kwh: number
  recoverable_base_kwh: number
  interventions: Intervention[]
  scenarios: Record<'conservative' | 'base' | 'optimistic', SavingsScenario>
  annualisation_factor: number
  tariff_azn_per_kwh: number | null
  tariff_status: string
  emission_status: string
  overlap_method: string
  settings: SavingsSettings
}

export interface SavingsSettings {
  tariff_azn_per_kwh: number | null
  emission_factor_kg_per_kwh: number | null
  recovery_overrides: Record<string, number>
  implementation_cost_azn: Record<string, number>
  occupancy_control_enabled: boolean
  occupancy_lighting_share: number
  occupancy_control_reduction: number
  low_occupancy_ratio: number
}

export interface BuildingConfig {
  name: string
  building_type: string
  city: string
  gross_area_m2: number
  floors: number
  rooms_per_floor: number
  rooms_by_floor: number[] | null
  floor_areas_m2: number[] | null
  floor_height_m: number
  staff_count: number
  duty_staff_min: number
  duty_staff_max: number
  work_start_hour: number
  work_end_hour: number
  common_area_share: number
}

export interface CvMetrics {
  mae: number
  rmse: number
  medae: number
  wape: number
  bias: number
  n: number
  coverage95?: number
  by_regime?: Record<string, CvMetrics>
}

export interface Analysis {
  analysis_id: string
  dataset_id: string | null
  dataset_name: string
  dataset_fingerprint: string
  created_at: string
  model_version: string
  dataset_period: { start: string; end: string }
  building_configuration: BuildingConfig
  preprocessing_summary: Record<string, number | string | null>
  quality_issues: QualityIssue[]
  transformations: string[]
  schema: {
    mapping: Record<string, string>
    confidence: Record<string, string>
    header_row: number | null
    source_columns: string[]
    metadata: Record<string, string>
    file_kind: string
    sheet: string | null
    warnings: string[]
  }
  kpis: {
    total_kwh: number
    expected_kwh: number
    excess_kwh: number
    waste_share: number | null
    events_selected: number
    events_candidates: number
    high_confidence: number
    annual_savings_kwh_base: number
    annual_savings_azn_base: number | null
  }
  monthly: { actual: number; expected: number; label: string; period: string }[]
  events: WasteEvent[]
  savings: SavingsResult
  equipment: { group: string; kwh: number; share_pct: number | null; share_calc_pct: number }[] | null
  equipment_check: { equipment_total_kwh: number; hourly_total_kwh: number; difference_pct: number | null } | null
  baselines: Record<string, { name: string; iterations: unknown[]; train_rows: number }>
  series_info: Record<string, Record<string, number>>
  validation_metadata: { baseline_cv: { folds: number; scheme: string; models: Record<string, CvMetrics> } }
  intelligence?: IntelligenceV2
  engine?: 'audit' | 'v1'
  reference_demo?: { label: string; note: string; total_kwh: number; excess_kwh: number; findings: number; waste_share: number; waste_cost_azn: number; tariff: number } | null
  reference_benchmark?: { name: string; total_kwh: number; findings: number; model_kwh: number; model_findings: number; model_share_of_reference_pct: number | null; difference_kwh: number; note: string } | null
  v1?: { model_version: string; excess_kwh: number; selected: number; role: string } | null
  timings_s: Record<string, number>
  limitations: string[]
  model_parameters: Record<string, number | boolean>
  software: Record<string, string>
  /** compact forecast summary (absent on analyses completed before the forecast stage existed) */
  forecast?: ForecastSummary | null
}

export interface TimeSeries {
  ts: string[]
  actual: (number | null)[]
  expected: number[]
  expected_model: number[]
  lower: number[]
  upper: number[]
  temperature: number[]
  occupancy: number[] | null
  workday: number[]
  daypart: string[]
  event: string[]
  iso: number[]
  train: number[]
}

export interface Room {
  id: string
  floor: number
  index: number
  type: string
  type_label: string
  area_m2: number
  capacity: number
  lighting_w_m2: number
  plug_w_m2: number
  essential: boolean
  provenance: string
}

export interface Inventory {
  floors: { floor: number; gross_area_m2: number; usable_area_m2: number; common_area_m2: number; rooms: number; capacity: number }[]
  rooms: Room[]
  total_rooms: number
  check: { assigned_room_area_m2: number; gross_area_m2: number; within_gross: boolean }
  provenance: string
}

export interface RoomState {
  id: string
  occupancy: number
  indoor_temp_c: number
  lighting: 'on' | 'off'
  hvac_mode: 'heat' | 'cool' | 'vent' | 'setback'
  ventilation: string
  plug: string
  sim_kwh: number
}

export interface Snapshot {
  ts: string
  measured_building_kwh: number
  expected_building_kwh: number | null
  outdoor_temp_c: number
  occupancy_total: number
  workday: boolean
  rooms: RoomState[]
  floors: { floor: number; occupancy: number; sim_kwh: number; rooms_occupied: number }[]
  provenance: Record<string, string>
}

export interface AIHealth {
  enabled: boolean
  reachable: boolean
  model_available: boolean
  model: string
  loaded?: boolean
  version?: string | null
  message: string
  queue?: number
  think?: boolean
  installed_models?: string[]
}

export interface AIAnswer {
  answer_az: string
  summary: string
  evidence_ids: string[]
  possible_causes: string[]
  recommendations: string[]
  verification_actions: string[]
  limitations: string[]
  data_provenance: string[]
  suggested_followups: string[]
  unsupported_numbers?: string[]
  mismatched_references?: string[]
  corrected_references?: string[]
}

export interface LiveAction {
  type: 'live'
  floor?: number
  scenario?: string
  finding?: string
  select?: 'meeting_room'
}

export interface ChatResponse {
  ok: boolean
  source: 'qwen' | 'deterministic' | 'analytics' | 'command' | 'smalltalk'
  action?: LiveAction | null
  answer: AIAnswer
  reason?: string
  meta?: { cached: boolean; latency_s?: number; first_token_s?: number | null; model: string; streamed?: boolean }
  analysis_id: string | null
}

export interface ForecastModelScore {
  key: string
  name: string
  description: string
  wape: number | null
  mae: number | null
  origins: number
}

export interface ForecastSummary {
  status: 'ok' | 'insufficient' | 'error'
  reason?: string
  version?: string
  uses_weather?: boolean
  history_days?: number
  min_history_days?: number
  model?: { key: string; name: string; description: string }
  horizon_days?: number
  forecast_start?: string
  forecast_end?: string
  totals?: {
    forecast_kwh: number
    lower_kwh: number
    upper_kwh: number
    mean_daily_kwh: number
    previous_period_kwh: number | null
    peak_hour: string
    peak_kwh: number
  }
  assumptions?: string[]
  validation?: { origins: number; wape: number | null; mae_kwh: number | null; naive_wape: number | null; skill_vs_naive: number | null; method?: string; models?: ForecastModelScore[] }
}

export interface Forecast extends ForecastSummary {
  analysis_id: string
  dataset_fingerprint: string
  history_end?: string
  interval?: string
  assumed_nonworking_days?: string[]
  hourly?: { history_ts: string[]; history: (number | null)[]; ts: string[]; forecast: number[]; lower: number[]; upper: number[] }
  daily?: {
    history: { date: string; kwh: number | null }[]
    forecast: { date: string; kwh: number; lower: number; upper: number; workday: boolean; weekday: string }[]
  }
}

/** Wattson Intelligence V2 (runs next to V1; see backend/energenius/intelligence). */
export interface V2Confidence {
  score: number
  level: 'Yüksək' | 'Orta' | 'Aşağı'
  summary: string
  reasons: string[]
  components: Record<string, number | null>
  is_probability: false
}

export interface V2NaturalExperiment {
  available: boolean
  n_matched: number
  note: string
  median_difference_kwh?: number
  share_positive?: number
  contradicts?: boolean
  examples?: {
    date: string
    comparison_date: string
    actual_kwh: number
    comparison_kwh: number
    difference_kwh: number
    adjusted_difference_kwh: number
    temp_c: number
    comparison_temp_c: number
    occupancy: number | null
    comparison_occupancy: number | null
  }[]
}

export interface V2Finding {
  fid: string
  detector: 'recurring' | 'temporary'
  category: string
  category_label: string
  start: string
  end: string
  daypart: string
  days: number
  hours: number
  actual_kwh: number
  comparison_kwh: number
  comparison_basis: string
  raw_excess_kwh: number
  excess_kwh: number
  rel_excess: number | null
  money_waste_azn: number | null
  snr: number | null
  noise: { noise_kwh: number; method: string; reliable: boolean; n_windows: number }
  placebo_p: number | null
  confidence: V2Confidence
  selected: boolean
  rank: number
  official_eligible: boolean
  rejection: string | null
  cause: { text: string; status: string; confirmation: string; prevention: string }
  evidence: {
    natural_experiment?: V2NaturalExperiment
    recurrence?: { eligible_days: number; elevated_days: number; share: number }
    causal_detection?: { detected: boolean; detected_on: string | null; lag_days: number | null; note: string }
    savings?: { preventable_kwh: number; basis: string; assumption: boolean; first_detection?: string; intervention_complete_after?: string; not_preventable_kwh?: number }
    occupancy_explained_share?: number
    alternative_baselines_kwh?: Record<string, number>
    mean_temp_c?: number
    mean_occupancy?: number | null
    subcategories?: Record<string, { label: string; days: number; excess_kwh: number }>
    [k: string]: unknown
  }
  evidence_short: string
  v1_eid: string | null
  rate_key?: string
  allocation_range?: { start: string; end: string; intervals: number }
  replay?: { date: string; hour: number; at: string; link: string; spatial_note: string; temperature_c: number; occupancy: number | null; workday: boolean; actual_kwh: number }
}

export interface V2Scenario {
  label: string
  implementation_rate: number
  eligible_waste_kwh: number
  preventable_kwh: number
  energy_saving_kwh: number
  money_saving_azn: number | null
  items: { fid: string; category: string; eligible_kwh: number; preventable_kwh: number; rate: number; saved_kwh: number; saved_azn: number | null }[]
}

export interface IntelligenceV2 {
  status: 'ok' | 'error' | 'disabled'
  engine_version: string
  reason?: string
  building_profile?: { parameters: Record<string, { value: unknown; source: string; note: string }>; warnings: string[] }
  official_findings?: V2Finding[]
  all_candidates?: V2Finding[]
  explained_increases?: {
    items: {
      date: string; daypart: string; hours: string; actual_kwh: number; expected_typical_occupancy_kwh: number
      expected_with_occupancy_kwh: number; mean_occupancy: number; explained_kwh: number; unexplained_kwh: number
      reason: string; confidence: string
    }[]
    count: number
    total_explained_kwh: number
    note: string
  }
  recurring_assessments?: Record<string, { label: string; status: string; elevated_share?: number | null }>
  authoritative?: boolean
  additional_candidates?: { period: string; daypart: string; deviation: number; z: number; temp_c: number; decision: string; text: string }[]
  equipment_crosscheck?: {
    area_m2: number; staff: number; equipment_total_kwh: number; hourly_total_kwh: number | null; matches_hourly_total: boolean | null
    intensity_kwh_per_m2: number | null; note: string
    groups: { group: string; annual_kwh: number; share_pct: number | null; kwh_per_m2: number | null; related_findings_kwh: number; related_share_of_group_pct: number | null; plausible: boolean; note: string }[]
  }
  totals?: { by_category?: Record<string, number>; waste_share?: number | null; official_kwh: number; all_candidates_kwh: number; difference_kwh: number; recurring_kwh: number; temporary_kwh: number; official_money_azn: number | null; note: string }
  monthly?: { period: string; label: string; actual_kwh: number; recurring_kwh: number; temporary_kwh: number; official_kwh: number }[]
  savings?: { scenarios: Record<'conservative' | 'base' | 'optimistic', V2Scenario>; tariff_azn_per_kwh: number | null; category_rate_factor: Record<string, number>; assumptions: string[]; comfort: Record<string, string> }
  ledger_checks?: { per_interval_within_eligible: boolean; official_matches_ledger: boolean }
  causal_replay_summary?: { temporary_official: number; detected_causally: number; median_lag_days: number | null; note: string }
  comparison_v1?: { v1_selected: number; v2_official: number; v1_total_kwh: number; v2_total_kwh: number; rows: { v1_eid: string; start: string; end: string; daypart: string; v1_excess_kwh: number; v2_fid: string[]; v2_excess_kwh: number; status: string }[]; only_v2: string[]; note: string }
  noise_model?: { method: string; selected: string; snr_min: number; note: string }
  assumptions?: string[]
  limitations?: string[]
}
