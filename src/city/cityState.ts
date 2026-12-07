import { useSyncExternalStore } from 'react'

/** Scene-only state for the interactive city on the home page. Analytical numbers never live here:
 *  building status is derived from backend analyses (see Home.tsx). */
export type SequencePhase = 'idle' | 'focus' | 'ingest' | 'core' | 'distribute' | 'scan' | 'done'
export type DragState = 'none' | 'canvas' | 'target'
export type CityStatus = 'efficient' | 'warning' | 'critical' | 'nodata'

export interface CityState {
  night: boolean
  energyFlow: boolean
  reducedMotion: boolean
  diagnostics: boolean
  hasFile: boolean
  analysisDone: boolean
  sequence: SequencePhase
  sequenceStartedAt: number
  dragState: DragState
  selectedBuilding: string | null
  status: Record<string, CityStatus>
  focusRequest: { target: 'center' | 'overview' | 'tour' | string; nonce: number } | null
}

let state: CityState = {
  night: false,
  energyFlow: true,
  reducedMotion: false,
  diagnostics: false,
  hasFile: false,
  analysisDone: false,
  sequence: 'idle',
  sequenceStartedAt: 0,
  dragState: 'none',
  selectedBuilding: null,
  status: {},
  focusRequest: null,
}

const listeners = new Set<() => void>()
export const getState = () => state
export function setState(patch: Partial<CityState> | ((s: CityState) => Partial<CityState>)) {
  const next = typeof patch === 'function' ? patch(state) : patch
  state = { ...state, ...next }
  listeners.forEach((l) => l())
}
export function subscribe(l: () => void) {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}
export function useApp<T>(selector: (s: CityState) => T): T {
  return useSyncExternalStore(subscribe, () => selector(state), () => selector(state))
}
let focusNonce = 0
export function requestFocus(target: 'center' | 'overview' | 'tour' | string) {
  setState({ focusRequest: { target, nonce: ++focusNonce } })
}
export function setPhase(sequence: SequencePhase) {
  setState({ sequence, sequenceStartedAt: performance.now() })
}
