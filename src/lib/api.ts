import type { AIHealth, Analysis, Forecast, QualityIssue, BuildingConfig, ChatResponse, Inventory, SavingsResult, SavingsSettings, Snapshot, TimeSeries } from './types'

export class ApiError extends Error {
  status: number
  detail: unknown
  constructor(status: number, message: string, detail?: unknown) {
    super(message)
    this.status = status
    this.detail = detail
  }
}

/** Administrator token (entered once in Settings, kept only in this browser). Sent as a header; never in URLs. */
export function adminToken(): string {
  try {
    return localStorage.getItem('wattson-admin') || ''
  } catch {
    return ''
  }
}

export async function req<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const opts: RequestInit = { ...init }
  const tok = adminToken()
  const extra: Record<string, string> = tok ? { 'X-Wattson-Admin': tok } : {}
  if (init?.json !== undefined) {
    opts.body = JSON.stringify(init.json)
    opts.headers = { 'Content-Type': 'application/json', ...extra, ...((init.headers as Record<string, string>) || {}) }
  } else if (tok) {
    opts.headers = { ...extra, ...((init?.headers as Record<string, string>) || {}) }
  }
  let res: Response
  try {
    res = await fetch(`/api${path}`, opts)
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e
    throw new ApiError(0, 'Backend serverinə qoşulmaq mümkün olmadı. start.ps1 ilə backend-i işə salın.')
  }
  if (!res.ok) {
    let detail: unknown = null
    try {
      detail = await res.json()
    } catch {
      /* ignore */
    }
    const d = (detail as { detail?: unknown })?.detail
    const msg = typeof d === 'string' ? d : Array.isArray(d) ? d.map((x) => (typeof x === 'string' ? x : (x as { msg?: string }).msg)).join('; ') : `Xəta ${res.status}`
    throw new ApiError(res.status, msg, detail)
  }
  return res.json() as Promise<T>
}

export interface Preview {
  ok: boolean
  error?: string
  mapping: Record<string, string>
  mapping_confidence?: Record<string, string>
  header_row?: number
  columns: string[]
  metadata?: Record<string, string>
  rows?: number
  n_columns?: number
  head?: Record<string, string>[]
  fingerprint?: string
  warnings?: string[]
  file_kind?: string
  sheet?: string | null
  buildings?: { id: string; rows: number }[]
  /** Pre-analysis data check (same cleaning step as the analysis); absent on files uploaded before it existed. */
  quality?: { summary?: Record<string, number | string | null>; issues?: QualityIssue[]; error?: string } | null
}

export interface DatasetMeta {
  id: string
  name: string
  kind: 'energy' | 'equipment'
  bytes: number
  uploaded_at: string
  ok: boolean
  preview?: Preview
  equipment?: { group: string; kwh: number; share_pct: number | null; share_calc_pct: number }[]
  last_analysis?: string
}

export type Phase = 'validating' | 'analyzing' | 'interpreting' | 'finalizing' | 'completed' | 'failed' | 'cancelled'

export interface Job {
  job_id: string
  status: 'running' | 'done' | 'error' | 'cancelled'
  phase?: Phase
  dataset_id?: string | null
  dataset_name?: string | null
  error_kind?: 'data' | 'internal'
  cancel_requested?: boolean
  stages: Record<string, { status: 'pending' | 'running' | 'done'; info?: Record<string, unknown> | null; t?: number }>
  stage_labels: Record<string, string>
  current?: string
  analysis_id?: string
  error?: string
  started: number
  finished?: number
}

/** The single authoritative application state, from the backend (/api/lifecycle). */
export type LifecycleState =
  | 'no_dataset'
  | 'uploaded'
  | 'ready'
  | 'validating'
  | 'analyzing'
  | 'interpreting'
  | 'finalizing'
  | 'completed'
  | 'failed'
  | 'cancelled'

export interface Lifecycle {
  state: LifecycleState
  dataset: { id: string; name: string; ok: boolean; error?: string | null; rows?: number; fingerprint?: string; period?: { start: string; end: string } | null } | null
  analysis: { analysis_id: string; dataset_id: string | null; dataset_name: string; dataset_fingerprint: string; config_hash: string; model_version: string; created_at: string; interpretation: string } | null
  job: Job | null
  busy: boolean
  min_days: number
}

export interface Interpretation {
  status: 'ok' | 'unavailable' | 'none'
  analysis_id: string
  reason?: string
  reused_from?: string
  model?: string
  generated_at?: string
  content?: { overview: string; patterns: string[]; findings: string[]; recommendations: string[]; cautions: string[] }
}

export interface AnalysisListItem {
  analysis_id: string
  dataset_id: string | null
  dataset_name: string
  created_at: string
  fingerprint: string
  period: { start: string; end: string }
  kpis: Analysis['kpis']
  building_id?: string | null
}

export const api = {
  health: () => req<{ status: string; model_version: string; active_analysis: string | null }>('/health'),
  upload: (file: File, kind: 'energy' | 'equipment') => {
    const fd = new FormData()
    fd.append('file', file)
    fd.append('kind', kind)
    return req<DatasetMeta>('/datasets/upload', { method: 'POST', body: fd })
  },
  setMapping: (id: string, mapping: Record<string, string>, header_row?: number | null) =>
    req<DatasetMeta>(`/datasets/${id}/mapping`, { method: 'POST', json: { mapping, header_row } }),
  datasets: () => req<{ datasets: DatasetMeta[]; analyses: AnalysisListItem[]; active: Record<string, string> }>('/datasets'),
  deleteDataset: (id: string) => req(`/datasets/${id}`, { method: 'DELETE' }),
  datasetMeta: (id: string) => req<DatasetMeta>(`/datasets/${id}/preview`),
  datasetQuality: (id: string) =>
    req<{ summary: Record<string, number | string | null>; issues: QualityIssue[]; transformations: string[] }>(`/datasets/${id}/quality`),
  run: (body: { dataset_id: string; equipment_id?: string | null; tariff_azn_per_kwh?: number | null; building?: BuildingConfig; building_id?: string | null }) =>
    req<{ job_id: string }>('/analysis/run', { method: 'POST', json: body }),
  job: (id: string) => req<Job>(`/analysis/jobs/${id}`),
  cancelJob: (id: string) => req<Job>(`/analysis/jobs/${id}/cancel`, { method: 'POST' }),
  lifecycle: () => req<Lifecycle>('/lifecycle'),
  interpretation: (id: string) => req<Interpretation>(`/analysis/${id}/interpretation`),
  retryInterpretation: (id: string) => req<Interpretation>(`/analysis/${id}/interpretation`, { method: 'POST' }),
  active: () => req<{ analysis: Analysis | null }>('/analysis/active'),
  activate: (id: string) => req(`/analysis/${id}/activate`, { method: 'POST' }),
  summary: (id: string) => req<Analysis>(`/analysis/${id}/summary`),
  timeseries: (id: string) => req<TimeSeries>(`/analysis/${id}/timeseries`),
  forecast: (id: string) => req<Forecast>(`/analysis/${id}/forecast`),
  evidence: (eid: string) => req<Evidence>(`/findings/${eid}/evidence`),
  official: (id: string, exclude: string[], include?: string[]) =>
    req<{ rows: Record<string, string | number>[]; errors: string[]; fingerprint: string }>(
      `/export/${id}/official?${new URLSearchParams({ ...(exclude.length ? { exclude: exclude.join(',') } : {}), ...(include ? { include: include.join(',') } : {}) })}`,
    ),
  exportUrl: (id: string, fmt: 'xlsx' | 'csv' | 'cleaned' | 'presentation' | 'package' | 'slides', exclude: string[] = [], include?: string[]) =>
    `/api/export/${id}/${fmt}?${new URLSearchParams({ ...(exclude.length ? { exclude: exclude.join(',') } : {}), ...(include ? { include: include.join(',') } : {}) })}`,
  savings: (analysis_id: string, settings: SavingsSettings) => req<SavingsResult>('/savings/compute', { method: 'POST', json: { analysis_id, settings } }),
  building: () => req<{ config: BuildingConfig; inventory: Inventory }>('/building/config'),
  putBuilding: (cfg: BuildingConfig) => req<{ config: BuildingConfig; inventory: Inventory; note: string }>('/building/config', { method: 'PUT', json: cfg }),
  simulate: (body: { analysis_id?: string | null; ts?: string; control?: Partial<ControlSettings> }) =>
    req<{ baseline: Snapshot; optimized: Snapshot; optimized_ratio: number | null }>('/simulation/run', { method: 'POST', json: body }),
  precondition: (outdoor_c: number[], control?: Partial<ControlSettings>) =>
    req<PreconditionResult>('/simulation/precondition', { method: 'POST', json: { outdoor_c, control } }),
  audit: (entry: { action: string; target?: string; detail?: Record<string, unknown>; approved_by?: string }) =>
    req('/audit', { method: 'POST', json: entry }),
  auditList: () => req<{ entries: AuditEntry[] }>('/audit'),
  aiHealth: () => req<AIHealth>('/ai/health'),
  aiWarmup: () => req<AIHealth>('/ai/warmup', { method: 'POST' }),
  chat: (messages: { role: string; content: string }[], page: string, page_state: Record<string, unknown> | null, signal?: AbortSignal) =>
    req<ChatResponse>('/ai/chat', { method: 'POST', json: { messages, page, page_state }, signal }),
  /** Streaming chat: calls onDelta for every generated text piece and resolves with the fact-checked final answer. */
  chatStream: async (
    messages: { role: string; content: string }[],
    page: string,
    page_state: Record<string, unknown> | null,
    onDelta: (text: string) => void,
    signal?: AbortSignal,
    onPlan?: (p: ChatPlan) => void,
  ): Promise<ChatResponse> => {
    let res: Response
    try {
      res = await fetch('/api/ai/chat/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages, page, page_state }),
        signal,
      })
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw e
      throw new ApiError(0, 'Backend serverinə qoşulmaq mümkün olmadı. start.ps1 ilə backend-i işə salın.')
    }
    if (!res.ok || !res.body) {
      // e.g. the public demo's fair-use limits (429) explain themselves in `detail`
      let d: unknown = null
      try {
        d = ((await res.json()) as { detail?: unknown }).detail
      } catch {
        /* ignore */
      }
      throw new ApiError(res.status, typeof d === 'string' ? d : `Xəta ${res.status}`)
    }
    const reader = res.body.getReader()
    const dec = new TextDecoder()
    let buf = ''
    let final: ChatResponse | null = null
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buf += dec.decode(value, { stream: true })
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (!line) continue
        const ev = JSON.parse(line) as { type: 'delta'; text: string } | ({ type: 'plan' } & ChatPlan) | ({ type: 'done' } & ChatResponse) | { type: 'ping' }
        if (ev.type === 'delta') onDelta(ev.text)
        else if (ev.type === 'plan') onPlan?.(ev)
        else if (ev.type === 'done') final = ev
        // 'ping' is a keep-alive while the local model is still thinking
      }
    }
    if (!final) throw new ApiError(0, 'Cavab yarımçıq qaldı.')
    return final
  },
  explain: (eid: string, signal?: AbortSignal, refresh = false) => req<FindingReportResponse>('/ai/explain-finding', { method: 'POST', json: { eid, refresh }, signal }),
  aiReports: (analysisId: string) => req<{ ready: Record<string, FindingReportResponse>; prefetch: PrefetchState | null }>(`/ai/reports/${analysisId}`),
  aiPrefetch: (analysisId: string, top = 5) => req<PrefetchState>(`/ai/prefetch/${analysisId}?top=${top}`, { method: 'POST' }),
  aiConfig: (body: { model?: string; think?: boolean }) => req<AIHealth>('/ai/config', { method: 'PUT', json: body }),
  validation: () => req<{ synthetic: Synthetic | null; baseline_cv: Analysis['validation_metadata']['baseline_cv'] | null }>('/validation'),
}

/** The backend's routing state for a chat request: whether building data is involved / being fetched. */
export interface ChatPlan {
  intent?: string | null
  analytic?: boolean
  fetching?: boolean
}

export interface ControlSettings {
  heat_occupied_c: number
  cool_occupied_c: number
  heat_setback_c: number
  cool_setback_c: number
  deadband_c: number
  vacancy_delay_min: number
}

export interface PreconditionRun {
  start_hour: number
  plant_hours: number
  temp_at_open_c: number
  comfort_ok: boolean
}
export interface PreconditionResult {
  mode: 'heating' | 'cooling'
  outdoor_c: number
  target_c: number
  initial_c: number
  fixed: PreconditionRun
  too_early: PreconditionRun
  adaptive: PreconditionRun
  provenance: string
}

export interface AuditEntry {
  time: string
  mode: string
  action: string
  target?: string
  detail?: Record<string, unknown>
  approved_by?: string
}

export interface Evidence {
  event: import('./types').WasteEvent
  window: { ts: string; actual: number | null; expected: number; lower: number; upper: number; temperature: number; occupancy: number | null; workday: number; daypart: string; in_event: boolean; row: number }[]
  hourly_profile: { hour: number; actual: number; expected: number }[]
  rows: { row: number; ts: string; actual: number; expected: number; temperature: number; occupancy: number | null }[]
  row_count: number
  analysis_id: string
  dataset_fingerprint: string
}

export interface Synthetic {
  label: string
  seed: number
  aggregate: Record<string, number>
  recall_by_type: Record<string, number>
  n_by_type: Record<string, number>
  ablation?: Record<string, Record<string, number>>
  scenarios: { scenario: number; injected: number; precision: number; recall: number; f1: number; energy_within_30: number; n_pred: number; n_true: number; runtime_s: number }[]
}

export interface FindingReport {
  problem_az: string
  evidence: string[]
  confirmed_facts: string[]
  hypotheses: string[]
  confidence_explanation: string
  engineering_interventions: string[]
  immediate_actions: string[]
  short_term_actions: string[]
  long_term_actions: string[]
  saving_opportunity: string
  financial_impact: string
  priority: string
  verification_steps: string[]
  evidence_ids: string[]
  limitations?: string[]
  unsupported_numbers?: string[]
}

export interface FindingFacts {
  tapıntı: Record<string, unknown>
  təyin_olunmuş_tədbir?: {
    ad: string
    çətinlik: string
    komfort: string
    ssenarilər: Record<string, { bərpa_əmsalı: number; potensial_qənaət_kVt_saat: number; potensial_qənaət_AZN: number | null }>
    mənbə: string
  }
  tarif: number | string
}

export interface FindingReportResponse {
  ok: boolean
  source: 'qwen' | 'deterministic'
  kind: 'finding_report'
  eid: string
  reason?: string
  facts: FindingFacts
  answer: FindingReport
  meta?: { model?: string; latency_s?: number; cached?: boolean; disk_cached?: boolean }
  generated_at?: string
}

export interface PrefetchState {
  status: 'running' | 'done'
  total: number
  done: number
  current: string | null
  errors: string[]
}
