import { useSyncExternalStore } from 'react'
import { api, type Lifecycle } from '../lib/api'
import type { AIHealth, Analysis, BuildingConfig, Inventory, TimeSeries } from '../lib/types'
import { alertsApi, type AlertList, type Tariff } from '../lib/alertsApi'

export interface Filters {
  from: string | null
  to: string | null
  dayparts: string[]
  workday: 'all' | 'work' | 'nonwork'
  minConfidence: number
}

export interface AppState {
  backend: 'unknown' | 'ok' | 'down'
  /** Authoritative lifecycle from the backend; every page derives what it may show from it. */
  lifecycle: Lifecycle | null
  analysis: Analysis | null
  analysisLoading: boolean
  ts: TimeSeries | null
  tsFor: string | null
  ai: AIHealth | null
  building: BuildingConfig | null
  inventory: Inventory | null
  selectedEvent: string | null
  excluded: string[]
  filters: Filters
  reducedMotion: boolean
  lowGraphics: boolean
  night: boolean
  chatOpen: boolean
  pageState: Record<string, unknown>
  /** the ONE selected electricity tariff (AZN/kWh) used by every money figure */
  tariff: Tariff | null
  alerts: AlertList | null
}

const prefersReduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
const saved = (() => {
  try {
    return JSON.parse(localStorage.getItem('eg-prefs') || '{}') as Partial<AppState>
  } catch {
    return {}
  }
})()

let state: AppState = {
  backend: 'unknown',
  lifecycle: null,
  analysis: null,
  analysisLoading: true,
  ts: null,
  tsFor: null,
  ai: null,
  building: null,
  inventory: null,
  selectedEvent: null,
  excluded: [],
  filters: { from: null, to: null, dayparts: [], workday: 'all', minConfidence: 0 },
  reducedMotion: saved.reducedMotion ?? !!prefersReduced,
  lowGraphics: saved.lowGraphics ?? false,
  night: false,
  chatOpen: false,
  pageState: {},
  tariff: null,
  alerts: null,
}

const listeners = new Set<() => void>()
export const getState = () => state
export function setState(patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)) {
  const next = typeof patch === 'function' ? patch(state) : patch
  state = { ...state, ...next }
  if ('reducedMotion' in next || 'lowGraphics' in next) {
    localStorage.setItem('eg-prefs', JSON.stringify({ reducedMotion: state.reducedMotion, lowGraphics: state.lowGraphics }))
  }
  listeners.forEach((l) => l())
}
export function subscribe(l: () => void) {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}
export function useApp<T>(selector: (s: AppState) => T): T {
  return useSyncExternalStore(subscribe, () => selector(state), () => selector(state))
}

// ------------------------------------------------------------------ actions
const BUSY = new Set(['validating', 'analyzing', 'interpreting', 'finalizing'])
export const isBusy = (l: Lifecycle | null) => !!l && BUSY.has(l.state)

const EMPTY_FILTERS: Filters = { from: null, to: null, dayparts: [], workday: 'all', minConfidence: 0 }
let seq = 0
let pollTimer: number | null = null

/**
 * Reads the authoritative lifecycle and, when the active analysis changed, its summary. Responses that arrive after a
 * newer refresh started are discarded, so a slow request can never put an older analysis back on screen. Everything
 * derived from the previous analysis (series, selection, filters, page state) is cleared on a switch.
 */
export async function refreshActive() {
  const my = ++seq
  try {
    const lc = await api.lifecycle()
    if (my !== seq) return
    const id = lc.analysis?.analysis_id ?? null
    let analysis = state.analysis
    if (id === null) analysis = null
    else if (analysis?.analysis_id !== id) {
      const r = await api.active()
      if (my !== seq) return
      analysis = r.analysis && r.analysis.analysis_id === id ? r.analysis : null
    }
    const changed = (analysis?.analysis_id ?? null) !== (state.analysis?.analysis_id ?? null)
    setState({
      backend: 'ok',
      lifecycle: lc,
      analysis,
      analysisLoading: false,
      ...(changed ? { ts: null, tsFor: null, selectedEvent: null, excluded: [], filters: EMPTY_FILTERS, pageState: {} } : {}),
    })
    schedulePoll(lc)
    // official findings -> notification centre (server-side dedup: a refresh never creates or e-mails them again)
    if (changed && analysis && lc.state === 'completed') {
      alertsApi
        .historical(analysis.analysis_id)
        .then(() => refreshAlerts())
        .catch(() => null)
    }
  } catch {
    if (my !== seq) return
    setState({ backend: 'down', analysisLoading: false })
  }
}

/** Polls the real backend job status while an analysis runs; stops on its own when it ends. */
function schedulePoll(lc: Lifecycle) {
  if (pollTimer !== null) window.clearTimeout(pollTimer)
  pollTimer = null
  if (isBusy(lc)) pollTimer = window.setTimeout(refreshActive, 800)
}

export async function startAnalysis(body: Parameters<typeof api.run>[0]) {
  const r = await api.run(body)
  await refreshActive()
  return r
}

export async function cancelAnalysis() {
  const job = state.lifecycle?.job
  if (job?.status === 'running') {
    await api.cancelJob(job.job_id)
    await refreshActive()
  }
}

/** Explicitly reopen a completed analysis from history. */
export async function activateAnalysis(id: string) {
  await api.activate(id)
  await refreshActive()
}

let tsPromise: Promise<TimeSeries | null> | null = null
let tsPromiseFor: string | null = null
export async function ensureTimeseries(): Promise<TimeSeries | null> {
  const a = state.analysis
  if (!a) return null
  if (state.ts && state.tsFor === a.analysis_id) return state.ts
  if (tsPromise && tsPromiseFor === a.analysis_id) return tsPromise
  const id = a.analysis_id
  tsPromiseFor = id
  const p = api
    .timeseries(id)
    .then((ts) => {
      // the active analysis may have changed while this was loading: never attach a series to another analysis
      if (state.analysis?.analysis_id !== id) return null
      setState({ ts, tsFor: id })
      return ts
    })
    .finally(() => {
      if (tsPromise === p) {
        tsPromise = null
        tsPromiseFor = null
      }
    })
  tsPromise = p
  return p
}

export async function refreshAI() {
  try {
    setState({ ai: await api.aiHealth() })
  } catch {
    setState({ ai: { enabled: true, reachable: false, model_available: false, model: 'qwen3:30b', message: 'Backend əlçatan deyil.' } })
  }
}

export async function loadBuilding() {
  try {
    const b = await api.building()
    setState({ building: b.config, inventory: b.inventory })
  } catch {
    /* backend down */
  }
}

export function setPageState(ps: Record<string, unknown>) {
  setState({ pageState: ps })
}

// ------------------------------------------------------------------ tariff + notifications
export async function refreshTariff() {
  try {
    setState({ tariff: await alertsApi.tariff() })
  } catch {
    /* backend down */
  }
}

/** Selected tariff in AZN/kWh (the default demonstration tariff until the backend answered). */
export const tariffValue = () => state.tariff?.azn_per_kwh ?? 0.125

export async function setTariff(v: number | null) {
  const t = v === null ? await alertsApi.resetTariff() : await alertsApi.putTariff(v)
  setState({ tariff: t })
  // money figures of the active analysis are re-priced by the backend: reload its summary
  const a = state.analysis
  if (a) {
    try {
      const r = await api.active()
      if (r.analysis && r.analysis.analysis_id === a.analysis_id) setState({ analysis: r.analysis })
    } catch {
      /* ignore */
    }
  }
}

export async function refreshAlerts() {
  try {
    setState({ alerts: await alertsApi.list() })
  } catch {
    /* backend down */
  }
}

let alertTimer: number | null = null
export function startAlertPolling() {
  if (alertTimer !== null) return
  void refreshAlerts()
  alertTimer = window.setInterval(() => {
    if (!document.hidden) void refreshAlerts()
  }, 20000)
}
