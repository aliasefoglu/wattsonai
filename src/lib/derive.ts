import type { Analysis, TimeSeries } from './types'
import type { Filters } from '../state/store'

export interface Row {
  i: number
  ts: string
  date: string
  hour: number
  month: number
  actual: number | null
  expected: number
  model: number
  lower: number
  upper: number
  temp: number
  occ: number | null
  workday: boolean
  part: string
  event: string
}

export function rows(ts: TimeSeries): Row[] {
  const out: Row[] = new Array(ts.ts.length)
  for (let i = 0; i < ts.ts.length; i++) {
    const t = ts.ts[i]
    out[i] = {
      i,
      ts: t,
      date: t.slice(0, 10),
      hour: +t.slice(11, 13),
      month: +t.slice(5, 7),
      actual: ts.actual[i],
      expected: ts.expected[i],
      model: ts.expected_model[i],
      lower: ts.lower[i],
      upper: ts.upper[i],
      temp: ts.temperature[i],
      occ: ts.occupancy ? ts.occupancy[i] : null,
      workday: ts.workday[i] === 1,
      part: ts.daypart[i],
      event: ts.event[i],
    }
  }
  return out
}

export function applyFilters(rs: Row[], f: Filters): Row[] {
  return rs.filter((r) => {
    if (f.from && r.date < f.from) return false
    if (f.to && r.date > f.to) return false
    if (f.workday === 'work' && !r.workday) return false
    if (f.workday === 'nonwork' && r.workday) return false
    if (f.dayparts.length && !f.dayparts.includes(r.part)) return false
    return true
  })
}

export const isDefaultFilter = (f: Filters) => !f.from && !f.to && !f.dayparts.length && f.workday === 'all' && f.minConfidence <= 0

/** KPIs for the current filter. Without filters the official backend totals are returned unchanged
 *  (Σ event excess, the same numbers as the official table). With filters, consumption is summed over the
 *  filtered hours and excess = Σ(actual − expected) over hours belonging to a selected finding (hourly view). */
export function filteredKpis(rs: Row[], a: Analysis, f: Filters) {
  const sel = a.events.filter((e) => e.selected && e.confidence >= f.minConfidence)
  const inRange = sel.filter(
    (e) =>
      (!f.to || e.start <= f.to) &&
      (!f.from || e.end >= f.from) &&
      (!f.dayparts.length || f.dayparts.includes(e.daypart)) &&
      !(f.workday === 'work' && e.daypart === 'qeyri-iş günü') &&
      !(f.workday === 'nonwork' && e.daypart !== 'qeyri-iş günü' && e.daypart !== 'bütün gün'),
  )
  const ok = new Set(sel.map((e) => e.eid))
  let total = 0,
    exp = 0,
    exc = 0,
    n = 0
  for (const r of rs) {
    if (r.actual === null) continue
    total += r.actual
    exp += r.expected
    n++
    if (r.event && ok.has(r.event)) exc += r.actual - r.expected
  }
  if (isDefaultFilter(f))
    return { total: a.kpis.total_kwh, expected: a.kpis.expected_kwh, excess: a.kpis.excess_kwh, share: a.kpis.waste_share, events: a.kpis.events_selected, hours: n, official: true }
  return { total, expected: exp, excess: Math.max(exc, 0), share: total ? Math.max(exc, 0) / total : null, events: inRange.length, hours: n, official: false }
}

export function daily(rs: Row[]) {
  const m = new Map<string, { date: string; actual: number; expected: number; excess: number; temp: number; n: number; workday: boolean; event: string }>()
  for (const r of rs) {
    let d = m.get(r.date)
    if (!d) {
      d = { date: r.date, actual: 0, expected: 0, excess: 0, temp: 0, n: 0, workday: r.workday, event: '' }
      m.set(r.date, d)
    }
    if (r.actual !== null) {
      d.actual += r.actual
      d.expected += r.expected
    }
    d.temp += r.temp
    d.n++
    if (r.event) {
      d.event = r.event
      if (r.actual !== null) d.excess += r.actual - r.expected
    }
  }
  return [...m.values()].map((d) => ({ ...d, temp: d.temp / d.n, excess: Math.max(0, d.excess), residual: d.actual - d.expected }))
}

export function hourProfile(rs: Row[]) {
  const acc = Array.from({ length: 24 }, (_, h) => ({ hour: h, work: 0, wn: 0, non: 0, nn: 0, exp: 0, en: 0 }))
  for (const r of rs) {
    if (r.actual === null) continue
    const a = acc[r.hour]
    if (r.workday) {
      a.work += r.actual
      a.wn++
    } else {
      a.non += r.actual
      a.nn++
    }
    a.exp += r.expected
    a.en++
  }
  return acc.map((a) => ({
    hour: `${String(a.hour).padStart(2, '0')}:00`,
    work: a.wn ? a.work / a.wn : null,
    nonwork: a.nn ? a.non / a.nn : null,
    expected: a.en ? a.exp / a.en : null,
  }))
}

export function heatHourMonth(rs: Row[], key: 'actual' | 'residual' = 'actual') {
  const s = Array.from({ length: 12 }, () => Array.from({ length: 24 }, () => ({ v: 0, n: 0 })))
  for (const r of rs) {
    if (r.actual === null) continue
    const c = s[r.month - 1][r.hour]
    c.v += key === 'actual' ? r.actual : r.actual - r.expected
    c.n++
  }
  return s.map((row) => row.map((c) => (c.n ? c.v / c.n : null)))
}

/** Scatter sample: keep every point when small; otherwise stratified thinning that ALWAYS keeps event hours. */
export function scatterSample(rs: Row[], max = 3000) {
  if (rs.length <= max) return rs
  const step = Math.ceil(rs.length / max)
  return rs.filter((r, i) => r.event !== '' || i % step === 0)
}

export function downloadCsv(name: string, header: string[], data: (string | number | null)[][]) {
  const esc = (v: string | number | null) => {
    if (v === null) return ''
    let s = String(v)
    if (/^[=+\-@]/.test(s)) s = "'" + s
    return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const body = '﻿' + [header, ...data].map((r) => r.map(esc).join(',')).join('\n')
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([body], { type: 'text/csv;charset=utf-8' }))
  a.download = name
  a.click()
}
