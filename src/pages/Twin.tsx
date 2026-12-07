import { NeedsAnalysis } from '../components/ui'
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { AnimatePresence, motion } from 'framer-motion'
import {
  ArrowRight, Box, ChevronDown, ChevronLeft, ChevronRight, Layers, Map as MapIcon, Maximize2, Minimize2, Minus, Moon, Pause, Play, Plus, RotateCcw, Scissors,
  Settings2, SquareStack, Sun, X,
} from 'lucide-react'
import '@fontsource-variable/hanken-grotesk'
import { api } from '../lib/api'
import type { Room, RoomState, Snapshot } from '../lib/types'
import { ensureTimeseries, loadBuilding, setPageState, setState, useApp } from '../state/store'
import { Spinner } from '../components/ui'
import { FloorPlan2D } from '../twin/FloorPlan2D'
import { ENERGY_RAMP, SAVING_RAMP, TWIN_COLORS, type TwinMode } from '../twin/layout'
import { MONTHS_SHORT, dateAz, kwh, num } from '../lib/format'

const BuildingScene = lazy(() => import('../twin/BuildingScene').then((m) => ({ default: m.BuildingScene })))

const MODES: { value: TwinMode; label: string }[] = [
  { value: 'arch', label: 'Memarlıq' },
  { value: 'exploded', label: 'Ayrılmış' },
  { value: 'energy', label: 'Enerji' },
  { value: 'occupancy', label: 'İnsan sayı' },
  { value: 'hvac', label: 'HVAC' },
  { value: 'optimization', label: 'Optimallaşdırma' },
  { value: 'anomaly', label: 'Anomaliya' },
]

/** Azerbaijani ordinal suffix: 1-ci, 3-cü, 6-cı, 9-cu, 10-cu, 40-cı … */
function ordinal(n: number) {
  const ONES = ['', 'ci', 'ci', 'cü', 'cü', 'ci', 'cı', 'ci', 'ci', 'cu']
  const TENS = ['cü', 'cu', 'ci', 'cu', 'cı', 'ci', 'cı', 'ci', 'ci', 'cı']
  const last = n % 10
  return `${n}-${last ? ONES[last] : TENS[Math.floor(n / 10) % 10]}`
}

/* ------------------------------------------------------------------ legend */

type Legend = { source: 'sim' | 'measured'; title: string; items?: [string, string][]; ramp?: { stops: string[]; from: string; to: string }; note?: string }

function legendFor(mode: TwinMode, night: boolean): Legend {
  const light: [string, string][] = night
    ? [
        ['#FFD9A0', 'İşıq yanır'],
        ['#1F2D27', 'İşıq sönük'],
      ]
    : [
        [TWIN_COLORS.lightOn, 'İşıq yanır'],
        [TWIN_COLORS.lightOff, 'İşıq sönük'],
      ]
  switch (mode) {
    case 'energy':
      return {
        source: 'sim',
        title: 'Otaqların enerji intensivliyi, kVt·saat/m²',
        ramp: { stops: ENERGY_RAMP, from: 'aşağı', to: 'yüksək' },
        note: 'Bu saatdakı ən intensiv otağa nisbətən. Bina cəmi ölçülüb, otaqlara bölgü simulyasiyadır.',
      }
    case 'occupancy':
      return {
        source: 'sim',
        title: 'Otaqlarda insan',
        items: [
          [TWIN_COLORS.occupied, 'Dolu'],
          [TWIN_COLORS.empty, 'Boş'],
          [TWIN_COLORS.essential, 'Kritik zona'],
        ],
      }
    case 'hvac':
      return {
        source: 'sim',
        title: 'HVAC rejimi',
        items: [
          [TWIN_COLORS.heat, 'İsitmə'],
          [TWIN_COLORS.cool, 'Soyutma'],
          [TWIN_COLORS.vent, 'Ventilyasiya'],
          [TWIN_COLORS.setback, 'Gözləmə (boş)'],
        ],
      }
    case 'optimization':
      return { source: 'sim', title: 'Optimallaşdırılmış rejimdə qənaət payı', ramp: { stops: SAVING_RAMP, from: 'yoxdur', to: 'böyük' } }
    case 'anomaly':
      return {
        source: 'measured',
        title: 'Aşkarlanmış artıq istehlak saatı',
        items: [['#E46A6A', 'Bütün bina vurğulanır']],
        note: 'Ölçmə yalnız bina səviyyəsindədir; anomaliya konkret mərtəbəyə aid edilmir.',
      }
    default:
      return { source: 'sim', title: 'Pəncərə işığı', items: light }
  }
}

function LegendCard({ mode, night }: { mode: TwinMode; night: boolean }) {
  const l = legendFor(mode, night)
  return (
    <div className="pointer-events-auto max-w-[300px] rounded-[16px] bg-white/92 px-4 py-3 shadow-[var(--shadow-ds)] backdrop-blur">
      <div className="flex items-center justify-between gap-3">
        <span className="text-[13px] font-medium text-heading">{l.title}</span>
        <span className={`shrink-0 text-[12px] ${l.source === 'measured' ? 'text-brand' : 'text-muted'}`}>{l.source === 'measured' ? 'Ölçülmüş' : 'Simulyasiya'}</span>
      </div>
      {l.items && (
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1.5 text-[12.5px] text-body">
          {l.items.map(([c, t]) => (
            <span key={t} className="flex items-center gap-1.5">
              <span className="size-2.5 rounded-full ring-1 ring-black/5" style={{ background: c }} /> {t}
            </span>
          ))}
        </div>
      )}
      {l.ramp && (
        <div className="mt-2">
          <div className="h-2 rounded-full" style={{ background: `linear-gradient(90deg, ${l.ramp.stops.join(',')})` }} />
          <div className="mt-1 flex justify-between text-[12px] text-muted">
            <span>{l.ramp.from}</span>
            <span>{l.ramp.to}</span>
          </div>
        </div>
      )}
      {l.note && <p className="mt-1.5 hidden text-[12px] leading-snug text-muted sm:block">{l.note}</p>}
    </div>
  )
}

/* ------------------------------------------------------------------ small pieces */

function ToolBtn({ icon: Icon, label, on, onClick }: { icon: typeof Sun; label: string; on?: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      title={label}
      aria-label={label}
      aria-pressed={on}
      className={`grid size-9 shrink-0 place-items-center rounded-full transition-colors ${on ? 'bg-brand text-white' : 'text-body hover:bg-page hover:text-heading'}`}
    >
      <Icon size={17} />
    </button>
  )
}

function Row({ label, kind, value, tone }: { label: string; kind?: string; value: ReactNode; tone?: 'danger' | 'muted' }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2">
      <span className="text-[14px] text-body">
        {label}
        {kind && <span className="ml-1.5 text-[12px] text-muted">{kind}</span>}
      </span>
      <span className={`num text-right text-[15px] font-semibold ${tone === 'danger' ? 'text-danger' : tone === 'muted' ? 'text-body' : 'text-heading'}`}>{value}</span>
    </div>
  )
}

function SettingsMenu({ building, rooms, low }: { building: { name: string; floors: number; gross_area_m2: number; floor_height_m: number }; rooms: number; low: boolean }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const h = (e: PointerEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false)
    document.addEventListener('pointerdown', h)
    return () => document.removeEventListener('pointerdown', h)
  }, [open])
  return (
    <div ref={ref} className="relative">
      <button className="ds-btn ds-btn-secondary" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Settings2 size={16} /> Bina parametrləri
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 4 }}
            transition={{ duration: 0.15 }}
            className="absolute top-full right-0 z-40 mt-2 w-[320px] rounded-[20px] border border-border bg-surface p-5 shadow-[var(--shadow-pop)]"
          >
            <div className="text-[16px] font-semibold text-heading">{building.name}</div>
            <div className="mt-3 divide-y divide-border text-[14px]">
              {(
                [
                  ['Mərtəbə', num(building.floors)],
                  ['Otaq', num(rooms)],
                  ['Ümumi sahə', `${num(building.gross_area_m2)} m²`],
                  ['Mərtəbə hündürlüyü', `${num(building.floor_height_m, 1)} m`],
                ] as [string, string][]
              ).map(([l, v]) => (
                <div key={l} className="flex justify-between py-2">
                  <span className="text-body">{l}</span>
                  <span className="num font-medium text-heading">{v}</span>
                </div>
              ))}
            </div>
            <p className="mt-2 text-[12.5px] leading-snug text-muted">3D model konfiqurasiyadan prosedur qurulur; otaq bölgüsü simulyasiyadır.</p>
            <label className="mt-4 flex cursor-pointer items-center justify-between gap-3 text-[14px] text-heading">
              Yüngül qrafika (zəif kompüter)
              <input type="checkbox" className="size-4 accent-[#176B49]" checked={low} onChange={() => setState({ lowGraphics: !low })} />
            </label>
            <Link to="/settings" className="ds-btn ds-btn-secondary ds-btn-sm mt-4 w-full justify-center">
              Konfiqurasiyanı dəyiş <ArrowRight size={15} />
            </Link>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

/* ------------------------------------------------------------------ time scrubber */

function Scrubber({
  date, hour, setDate, setHour, playing, setPlaying, min, max, day, eventDays, snap,
}: {
  date: string
  hour: number
  setDate: (d: string) => void
  setHour: (h: number) => void
  playing: boolean
  setPlaying: (f: (p: boolean) => boolean) => void
  min: string
  max: string
  day: { h: number; actual: number | null; expected: number | null; event: string }[]
  eventDays: Set<string>
  snap: Snapshot | null
}) {
  const shift = (n: number) => {
    const d = new Date(date + 'T00:00:00')
    d.setDate(d.getDate() + n)
    const nd = d.toLocaleDateString('sv-SE')
    if (nd >= min && nd <= max) setDate(nd)
  }
  const peak = Math.max(1, ...day.map((d) => Math.max(d.actual ?? 0, d.expected ?? 0)))
  // year strip
  const t0 = new Date(min + 'T00:00:00').getTime()
  const span = new Date(max + 'T00:00:00').getTime() - t0 + 86400000
  const xOf = (d: string) => ((new Date(d + 'T00:00:00').getTime() - t0) / span) * 100
  const months = useMemo(() => {
    const out: { l: string; x: number }[] = []
    const d = new Date(t0)
    d.setDate(1)
    while (d.getTime() < t0 + span) {
      if (d.getTime() >= t0) out.push({ l: MONTHS_SHORT[d.getMonth()], x: ((d.getTime() - t0) / span) * 100 })
      d.setMonth(d.getMonth() + 1)
    }
    return out
  }, [t0, span])
  const pickYear = (e: React.MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    const t = t0 + ((e.clientX - r.left) / r.width) * span
    const nd = new Date(Math.min(Math.max(t, t0), t0 + span - 1)).toLocaleDateString('sv-SE')
    setDate(nd)
  }
  const nav = 'grid size-8 place-items-center rounded-full text-body hover:bg-page hover:text-heading disabled:opacity-30'
  return (
    <div className="pointer-events-auto rounded-[20px] bg-white/94 p-4 shadow-[var(--shadow-pop)] backdrop-blur sm:px-5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <button className="grid size-10 shrink-0 place-items-center rounded-full bg-brand text-white hover:bg-brand-hover" onClick={() => setPlaying((p) => !p)} aria-label={playing ? 'Dayandır' : 'Oynat'}>
          {playing ? <Pause size={16} /> : <Play size={16} className="translate-x-px" />}
        </button>
        <div className="flex items-center gap-1">
          <button className={nav} onClick={() => shift(-1)} disabled={date <= min} aria-label="Əvvəlki gün">
            <ChevronLeft size={17} />
          </button>
          <label className="relative">
            <span className="text-[15px] font-semibold text-heading">
              {dateAz(date)} · <span className="num">{String(hour).padStart(2, '0')}:00</span>
            </span>
            <input type="date" className="absolute inset-0 cursor-pointer opacity-0" min={min} max={max} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} aria-label="Tarix" />
          </label>
          <button className={nav} onClick={() => shift(1)} disabled={date >= max} aria-label="Növbəti gün">
            <ChevronRight size={17} />
          </button>
        </div>
        {snap && (
          <span className="text-[13px] text-body">
            {snap.workday ? 'İş günü' : 'Qeyri-iş günü'} · {num(snap.outdoor_temp_c, 1)} °C xaricdə · {num(snap.occupancy_total)} nəfər binada
          </span>
        )}
        <span className="ml-auto hidden items-center gap-3 text-[12px] text-muted md:flex">
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-1.5 rounded-sm bg-brand/70" /> Ölçülmüş saatlıq istehlak
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-[2px] w-3 bg-heading/50" /> Gözlənilən (model)
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-1.5 rounded-sm bg-danger" /> Tapıntı saatı
          </span>
        </span>
      </div>
      {/* day: 24 hourly bars from the measured series */}
      <div className="mt-3 flex h-[54px] items-end gap-[3px]" role="group" aria-label="Günün saatları">
        {day.map((d) => {
          const on = d.h === hour
          return (
            <button
              key={d.h}
              onClick={() => setHour(d.h)}
              className="group relative h-full flex-1"
              aria-label={`${d.h}:00${d.actual !== null ? ` · ${num(d.actual, 1)} kVt·saat` : ''}${d.event ? ' · tapıntı saatı' : ''}`}
              aria-pressed={on}
            >
              <span
                className={`absolute inset-x-0 bottom-0 rounded-t-[3px] transition-colors ${d.event ? 'bg-danger' : on ? 'bg-brand' : 'bg-brand/35 group-hover:bg-brand/60'} ${on && d.event ? 'ring-2 ring-danger/30' : ''}`}
                style={{ height: `${Math.max(4, ((d.actual ?? 0) / peak) * 100)}%`, opacity: d.event && !on ? 0.75 : 1 }}
              />
              {d.expected !== null && <span className="absolute inset-x-0 h-[2px] bg-heading/45" style={{ bottom: `${(d.expected / peak) * 100}%` }} />}
              {on && <span className="absolute -inset-x-[1px] -top-1 bottom-0 rounded-[4px] ring-1 ring-heading/20" />}
            </button>
          )
        })}
      </div>
      <div className="mt-1 flex justify-between text-[11.5px] text-muted">
        {[0, 6, 12, 18, 23].map((h) => (
          <span key={h} className="num">
            {String(h).padStart(2, '0')}:00
          </span>
        ))}
      </div>
      <input type="range" min={0} max={23} value={hour} onChange={(e) => setHour(+e.target.value)} className="sr-only" aria-label="Günün saatı" />
      {/* year: days with detected findings */}
      <div className="mt-3">
        <div className="relative h-5 cursor-pointer rounded-full bg-page" onClick={pickYear} role="slider" aria-label="İl ərzində gün" aria-valuetext={dateAz(date)} aria-valuenow={xOf(date)} tabIndex={0}
          onKeyDown={(e) => (e.key === 'ArrowRight' ? shift(1) : e.key === 'ArrowLeft' ? shift(-1) : undefined)}>
          {[...eventDays].map((d) => (
            <span key={d} className="absolute inset-y-1 w-[2px] rounded-full bg-danger/70" style={{ left: `${xOf(d)}%` }} />
          ))}
          <span className="absolute -top-0.5 -bottom-0.5 w-[3px] -translate-x-1/2 rounded-full bg-heading" style={{ left: `${xOf(date) + 100 / 730}%` }} />
        </div>
        <div className="relative mt-1 h-4 text-[11.5px] text-muted">
          {months.map((m) => (
            <span key={m.x} className="absolute" style={{ left: `${m.x}%` }}>
              {m.l}
            </span>
          ))}
        </div>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ page */

function TwinPage() {
  const building = useApp((s) => s.building)
  const inventory = useApp((s) => s.inventory)
  const analysis = useApp((s) => s.analysis)
  const ts = useApp((s) => s.ts)
  const low = useApp((s) => s.lowGraphics)
  const reduced = useApp((s) => s.reducedMotion)
  const [mode, setMode] = useState<TwinMode>('arch')
  const [floor, setFloor] = useState<number | null>(null)
  const [room, setRoom] = useState<string | null>(null)
  const [night, setNight] = useState(false)
  const [section, setSection] = useState(false)
  const [topDown, setTopDown] = useState(false)
  const [view2d, setView2d] = useState(low)
  const [floorsOpen, setFloorsOpen] = useState(false)
  const [details, setDetails] = useState(false)
  const [fs, setFs] = useState(false)
  const [reset, setReset] = useState(0)
  const [zoom, setZoom] = useState<{ dir: 1 | -1; n: number }>({ dir: 1, n: 0 })
  const [date, setDate] = useState<string>('')
  const [hour, setHour] = useState(11)
  const [playing, setPlaying] = useState(false)
  const [snap, setSnap] = useState<{ baseline: Snapshot; optimized: Snapshot } | null>(null)
  const [eventId, setEventId] = useState<string>('')
  const [simErr, setSimErr] = useState<string | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const shell = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!inventory) loadBuilding()
  }, [])
  // the analysis may arrive after mount on a direct page load — fetch the hourly series once it does
  useEffect(() => {
    ensureTimeseries()
  }, [analysis?.analysis_id])
  useEffect(() => setView2d(low), [low])
  useEffect(() => {
    if (analysis && !date) {
      const big = analysis.events.filter((e) => e.selected).sort((a, b) => b.excess_kwh - a.excess_kwh)[0]
      setDate(big ? big.start : analysis.dataset_period.start.slice(0, 10))
    }
  }, [analysis])
  const tsKey = date ? `${date}T${String(hour).padStart(2, '0')}:00` : undefined
  useEffect(() => {
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      api
        .simulate({ analysis_id: analysis?.analysis_id ?? null, ts: tsKey })
        .then((r) => {
          setSnap(r)
          setSimErr(null)
        })
        .catch((e) => setSimErr(e.message))
    }, 150)
  }, [tsKey, analysis?.analysis_id, inventory?.total_rooms])
  useEffect(() => {
    if (!playing) return
    const id = window.setInterval(() => {
      setHour((h) => {
        if (h >= 23) {
          if (date && analysis) {
            const d = new Date(date + 'T00:00:00')
            d.setDate(d.getDate() + 1)
            const nd = d.toLocaleDateString('sv-SE')
            if (nd <= analysis.dataset_period.end.slice(0, 10)) setDate(nd)
          }
          return 0
        }
        return h + 1
      })
    }, 1300)
    return () => window.clearInterval(id)
  }, [playing, date, analysis])
  useEffect(() => {
    const f = () => setFs(document.fullscreenElement === shell.current)
    document.addEventListener('fullscreenchange', f)
    return () => document.removeEventListener('fullscreenchange', f)
  }, [])
  const toggleFs = () => (document.fullscreenElement ? document.exitFullscreen() : shell.current?.requestFullscreen?.())

  const roomsByFloor = useMemo(() => {
    if (!inventory) return []
    const by: Room[][] = Array.from({ length: inventory.floors.length }, () => [])
    inventory.rooms.forEach((r) => by[r.floor - 1].push(r))
    return by
  }, [inventory])
  const states = useMemo(() => new Map<string, RoomState>(snap?.baseline.rooms.map((r) => [r.id, r]) ?? []), [snap])
  const optStates = useMemo(() => new Map<string, RoomState>(snap?.optimized.rooms.map((r) => [r.id, r]) ?? []), [snap])
  const selRoom = inventory?.rooms.find((r) => r.id === room) ?? null
  const selState = room ? states.get(room) : undefined
  const selOpt = room ? optStates.get(room) : undefined
  const floorSnap = floor ? snap?.baseline.floors.find((f) => f.floor === floor) : undefined
  const floorOpt = floor ? snap?.optimized.floors.find((f) => f.floor === floor) : undefined
  // hour-level index into the measured series
  const tsIndex = useMemo(() => new Map<string, number>(ts ? ts.ts.map((k, i) => [k, i]) : []), [ts])
  const inEvent = useMemo(() => {
    if (!ts || !tsKey) return ''
    const i = tsIndex.get(tsKey)
    return i !== undefined ? ts.event[i] : ''
  }, [ts, tsKey, tsIndex])
  const selectedIds = useMemo(() => new Set(analysis?.events.filter((e) => e.selected).map((e) => e.eid) ?? []), [analysis])
  const day = useMemo(
    () =>
      Array.from({ length: 24 }, (_, h) => {
        const i = date ? tsIndex.get(`${date}T${String(h).padStart(2, '0')}:00`) : undefined
        return { h, actual: i !== undefined && ts ? ts.actual[i] : null, expected: i !== undefined && ts ? ts.expected[i] : null, event: i !== undefined && ts && selectedIds.has(ts.event[i]) ? ts.event[i] : '' }
      }),
    [date, tsIndex, ts, selectedIds],
  )
  const eventDays = useMemo(() => {
    const s = new Set<string>()
    if (ts) ts.event.forEach((e, i) => e && selectedIds.has(e) && s.add(ts.ts[i].slice(0, 10)))
    return s
  }, [ts, selectedIds])
  const ev = analysis?.events.find((e) => e.eid === (eventId || inEvent))
  useEffect(() => {
    setPageState({
      page: 'twin',
      mode,
      selected_floor: floor,
      selected_room: selRoom ? { ...selRoom, simulated_state: selState, provenance: 'Simulyasiya' } : null,
      floor_simulated: floorSnap ?? null,
      timestamp: tsKey,
      measured_building_kwh: snap?.baseline.measured_building_kwh,
    })
  }, [mode, floor, room, snap, tsKey])

  if (!building || !inventory)
    return (
      <div className="grid place-items-center py-24">
        <Spinner label="Bina konfiqurasiyası yüklənir…" />
      </div>
    )

  const sb = snap ? snap.baseline.rooms.reduce((s, r) => s + r.sim_kwh, 0) : 0
  const so = snap ? snap.optimized.rooms.reduce((s, r) => s + r.sim_kwh, 0) : 0
  const measured = snap?.baseline.measured_building_kwh
  const expected = snap?.baseline.expected_building_kwh
  const diff = measured != null && expected != null ? measured - expected : null
  const minD = analysis?.dataset_period.start.slice(0, 10) ?? date
  const maxD = analysis?.dataset_period.end.slice(0, 10) ?? date
  const resetView = () => {
    setFloor(null)
    setRoom(null)
    setTopDown(false)
    setFloorsOpen(false)
    setReset((r) => r + 1)
  }
  const showFloors = floorsOpen || floor !== null

  return (
    <div className="type-home mx-auto max-w-[1440px]">
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div>
          <h1 className="text-[30px] leading-tight font-semibold tracking-[-0.8px] text-heading sm:text-[34px]">Binanın rəqəmsal əkizi</h1>
          <p className="mt-2 text-[16px] text-body">Bina üzrə istehlak ölçülmüşdür; mərtəbə və otaq səviyyəsi, insan axını və HVAC simulyasiyadır.</p>
        </div>
        <SettingsMenu building={building} rooms={inventory.total_rooms} low={low} />
      </header>

      <div ref={shell} className={`relative mt-6 ${fs ? 'bg-page p-4' : ''}`}>
        <div className={`relative overflow-hidden rounded-[20px] bg-[#EEF2EE] shadow-[var(--shadow-ds)] ${fs ? 'h-[calc(100vh-32px)]' : 'sm:h-[min(80vh,860px)] sm:min-h-[620px]'}`}>
          {/* on phones the stage is a fixed-height canvas with the legend and scrubber stacked below it */}
          <div className={fs ? 'absolute inset-0' : 'relative h-[460px] sm:absolute sm:inset-0 sm:h-auto'}>
          {view2d ? (
            <div className="h-full px-6 pt-28 pb-6 sm:pt-20 sm:pb-[230px]">
              <FloorPlan2D
                rooms={roomsByFloor[(floor ?? 1) - 1] ?? []}
                floorArea={building.gross_area_m2 / building.floors}
                floorH={building.floor_height_m}
                mode={mode}
                states={states}
                optStates={optStates}
                selectedRoom={room}
                onSelectRoom={(id) => {
                  setRoom(id)
                  setFloor(floor ?? 1)
                }}
              />
            </div>
          ) : (
            <Suspense fallback={<div className="grid h-full place-items-center"><Spinner label="3D səhnə yüklənir…" /></div>}>
              <BuildingScene
                className="h-full w-full"
                floors={building.floors}
                roomsByFloor={roomsByFloor}
                floorArea={building.gross_area_m2 / building.floors}
                floorH={building.floor_height_m}
                mode={mode}
                night={night}
                states={states}
                optStates={optStates}
                selectedFloor={floor}
                selectedRoom={room}
                onSelectFloor={setFloor}
                onSelectRoom={setRoom}
                section={section}
                topDown={topDown}
                anomaly={mode === 'anomaly' && !!ev}
                reducedMotion={reduced}
                resetNonce={reset}
                zoomNonce={zoom}
              />
            </Suspense>
          )}
          </div>

          {/* top bar: modes + toolbar */}
          <div className="pointer-events-none absolute inset-x-4 top-4 flex flex-wrap items-start justify-between gap-3">
            <div className="scroll-thin pointer-events-auto max-w-full overflow-x-auto rounded-full bg-white/92 p-1 shadow-[var(--shadow-ds)] backdrop-blur" role="radiogroup" aria-label="Vizuallaşdırma rejimi">
              <div className="flex">
                {MODES.map((m) => (
                  <button
                    key={m.value}
                    role="radio"
                    aria-checked={mode === m.value}
                    onClick={() => setMode(m.value)}
                    className={`h-9 rounded-full px-4 text-[14px] font-medium whitespace-nowrap transition-colors ${mode === m.value ? 'bg-brand text-white' : 'text-body hover:text-heading'}`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="scroll-thin pointer-events-auto flex max-w-full items-center gap-0.5 overflow-x-auto rounded-full bg-white/92 p-1 shadow-[var(--shadow-ds)] backdrop-blur" role="toolbar" aria-label="Görünüş alətləri">
              <ToolBtn icon={Layers} label="Mərtəbələr" on={showFloors} onClick={() => (floor !== null ? (setFloor(null), setFloorsOpen(false)) : setFloorsOpen((v) => !v))} />
              <ToolBtn icon={night ? Sun : Moon} label={night ? 'Gündüz' : 'Gecə'} on={night} onClick={() => setNight((v) => !v)} />
              <ToolBtn icon={Scissors} label="Kəsik görünüş" on={section} onClick={() => setSection((v) => !v)} />
              <ToolBtn icon={SquareStack} label="Yuxarıdan plan (seçilmiş mərtəbə)" on={topDown} onClick={() => setTopDown((v) => !v)} />
              <ToolBtn icon={view2d ? Box : MapIcon} label={view2d ? '3D görünüş' : '2D plan'} on={view2d} onClick={() => setView2d((v) => !v)} />
              <span className="mx-1 h-5 w-px bg-border" />
              <ToolBtn icon={Minus} label="Uzaqlaşdır" onClick={() => setZoom((z) => ({ dir: -1, n: z.n + 1 }))} />
              <ToolBtn icon={Plus} label="Yaxınlaşdır" onClick={() => setZoom((z) => ({ dir: 1, n: z.n + 1 }))} />
              <ToolBtn icon={RotateCcw} label="Kameranı sıfırla" onClick={resetView} />
              <ToolBtn icon={fs ? Minimize2 : Maximize2} label={fs ? 'Tam ekrandan çıx' : 'Tam ekran'} on={fs} onClick={toggleFs} />
            </div>
          </div>

          {/* floor selector — only when needed */}
          <AnimatePresence>
            {showFloors && (
              <motion.div
                initial={{ opacity: 0, x: -8 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -8 }}
                transition={{ duration: 0.16 }}
                className="scroll-thin absolute top-[72px] left-4 flex max-h-[280px] min-h-[120px] sm:max-h-[calc(100%-330px)] flex-col gap-0.5 overflow-y-auto rounded-[18px] bg-white/92 p-1.5 shadow-[var(--shadow-ds)] backdrop-blur"
                aria-label="Mərtəbə seçimi"
              >
                {Array.from({ length: building.floors }, (_, i) => building.floors - i).map((f) => (
                  <button
                    key={f}
                    onClick={() => setFloor(floor === f ? null : f)}
                    aria-pressed={floor === f}
                    aria-label={`${ordinal(f)} mərtəbə`}
                    className={`num h-8 min-w-9 rounded-full px-2 text-[13px] font-medium transition-colors ${floor === f ? 'bg-brand text-white' : 'text-body hover:bg-page hover:text-heading'}`}
                  >
                    {f}
                  </button>
                ))}
              </motion.div>
            )}
          </AnimatePresence>

          {/* bottom: legend + scrubber */}
          <div className={`space-y-3 ${fs ? 'pointer-events-none absolute inset-x-4 bottom-4' : 'relative p-3 sm:pointer-events-none sm:absolute sm:inset-x-4 sm:bottom-4 sm:p-0'}`}>
            <LegendCard mode={mode} night={night} />
            {date && (
              <Scrubber
                date={date}
                hour={hour}
                setDate={setDate}
                setHour={setHour}
                playing={playing}
                setPlaying={setPlaying}
                min={minD}
                max={maxD}
                day={day}
                eventDays={eventDays}
                snap={snap?.baseline ?? null}
              />
            )}
          </div>
        </div>

        {/* contextual panel */}
        <aside className="scroll-thin mt-4 rounded-[20px] bg-white p-5 shadow-[var(--shadow-ds)] lg:absolute lg:top-[76px] lg:right-4 lg:mt-0 lg:max-h-[calc(100%-330px)] lg:w-[320px] lg:overflow-y-auto lg:bg-white/94 lg:shadow-[var(--shadow-pop)] lg:backdrop-blur" aria-label="Seçilmiş an">
          <div className="text-[13px] text-muted">Bina · seçilmiş saat</div>
          {simErr && <p className="mt-2 rounded-[12px] bg-[#FCECEC] px-3 py-2 text-[13px] text-danger">{simErr}</p>}
          {snap ? (
            <div className="mt-1 divide-y divide-border">
              <Row label="Faktiki istehlak" kind="ölçülmüş" value={kwh(snap.baseline.measured_building_kwh, 1)} />
              <Row label="Gözlənilən" kind="model" value={expected != null ? kwh(expected, 1) : '—'} />
              {inEvent && selectedIds.has(inEvent) ? (
                <Row label="Artıq istehlak" kind="tapıntı saatı" value={diff != null ? kwh(Math.max(diff, 0), 1) : '—'} tone="danger" />
              ) : (
                <Row label="Artıq istehlak" value={ts ? 'Aşkarlanmayıb' : '—'} tone="muted" />
              )}
            </div>
          ) : (
            <div className="py-6 text-center">
              <Spinner />
            </div>
          )}
          {inEvent && selectedIds.has(inEvent) && (
            <Link to={`/waste?ev=${inEvent}`} className="mt-2 inline-flex items-center gap-1 text-[14px] font-medium text-brand">
              Bu saat tapıntıya aiddir — sübutlara bax <ArrowRight size={15} />
            </Link>
          )}

          {mode === 'anomaly' && analysis && (
            <div className="mt-4 border-t border-border pt-4">
              <label className="text-[13px] font-medium text-heading" htmlFor="twin-ev">
                Tapıntıya keç
              </label>
              <select
                id="twin-ev"
                className="mt-1.5 h-10 w-full rounded-[12px] border border-border bg-surface px-3 text-[14px] text-heading"
                value={eventId}
                onChange={(e) => {
                  setEventId(e.target.value)
                  const evx = analysis.events.find((x) => x.eid === e.target.value)
                  if (evx) {
                    setDate(evx.start)
                    setHour(evx.context.hours_of_day[Math.floor(evx.context.hours_of_day.length / 2)] ?? 12)
                  }
                }}
              >
                <option value="">Tapıntı seçin…</option>
                {analysis.events
                  .filter((e) => e.selected)
                  .map((e) => (
                    <option key={e.eid} value={e.eid}>
                      {dateAz(e.start)} — {dateAz(e.end)} · {e.daypart} · {num(e.excess_kwh)} kVt·saat
                    </option>
                  ))}
              </select>
              {ev && (
                <p className="mt-2 text-[13px] leading-relaxed text-body">
                  {dateAz(ev.start)} — {dateAz(ev.end)} · {ev.daypart} · artıq {num(ev.excess_kwh)} kVt·saat.{' '}
                  <Link to={`/waste?ev=${ev.eid}`} className="font-medium text-brand">
                    Sübutlar
                  </Link>
                </p>
              )}
            </div>
          )}

          {floor && (
            <div className="mt-4 border-t border-border pt-4">
              <div className="flex items-baseline justify-between">
                <span className="text-[15px] font-semibold text-heading">{ordinal(floor)} mərtəbə</span>
                <span className="text-[12px] text-muted">Simulyasiya</span>
              </div>
              {(() => {
                const fi = inventory.floors[floor - 1]
                return (
                  <div className="mt-1 divide-y divide-border">
                    <Row label="İnsan sayı" value={floorSnap ? num(floorSnap.occupancy) : '—'} />
                    <Row label="Bölüşdürülmüş istehlak" value={floorSnap ? kwh(floorSnap.sim_kwh, 2) : '—'} />
                    <Row label="Optimallaşdırılmış rejimdə" value={floorOpt ? kwh(floorOpt.sim_kwh, 2) : '—'} />
                    <Row label="Otaq · tutum" value={`${fi.rooms} · ${fi.capacity} nəfər`} />
                    <Row label="Faydalı sahə" value={`${num(fi.usable_area_m2)} m²`} />
                  </div>
                )
              })()}
            </div>
          )}

          {selRoom && (
            <div className="mt-4 border-t border-border pt-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-[15px] font-semibold text-heading">Otaq {selRoom.id}</div>
                  <div className="text-[13px] text-body">{selRoom.type_label}</div>
                </div>
                <button className="grid size-8 place-items-center rounded-full text-body hover:bg-page" onClick={() => setRoom(null)} aria-label="Otaq seçimini sil">
                  <X size={16} />
                </button>
              </div>
              <div className="mt-1 text-[12px] text-muted">Bütün dəyərlər simulyasiyadır — ölçülməyib</div>
              <div className="mt-1 divide-y divide-border">
                <Row label="İnsan sayı" value={selState ? `${selState.occupancy} / ${selRoom.capacity}` : '—'} />
                <Row label="Daxili temperatur" value={selState ? `${selState.indoor_temp_c} °C` : '—'} />
                <Row label="HVAC" value={{ heat: 'isitmə', cool: 'soyutma', vent: 'ventilyasiya', setback: 'gözləmə' }[selState?.hvac_mode ?? 'setback']} />
                <Row label="İşıqlandırma" value={selState?.lighting === 'on' ? 'yanır' : 'sönük'} />
                <Row label="İstehlak (bölgü)" value={selState ? kwh(selState.sim_kwh, 3) : '—'} />
                <Row label="Optimallaşdırılmış" value={selOpt ? kwh(selOpt.sim_kwh, 3) : '—'} />
              </div>
              <AnimatePresence initial={false}>
                {details && (
                  <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
                    <div className="divide-y divide-border">
                      <Row label="Sahə" value={`${selRoom.area_m2} m²`} />
                      <Row label="Ventilyasiya" value={selState?.ventilation ?? '—'} />
                      <Row label="Rozetka yükü" value={selState?.plug === 'active' ? 'aktiv' : 'gözləmə'} />
                      <Row label="Kritik yük" value={selRoom.essential ? 'bəli — söndürülmür' : 'xeyr'} />
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
              <p className="mt-2 text-[13px] leading-relaxed text-body">
                {selRoom.essential
                  ? 'Kritik zona — yalnız səmərəlilik monitorinqi, söndürmə yoxdur.'
                  : selState && selState.occupancy === 0
                    ? 'Boş otaq: gecikmə taymerindən sonra işıq və HVAC gözləmə rejiminə keçir.'
                    : 'Dolu otaq: komfort rejimi, CO₂ əsaslı ventilyasiya.'}
              </p>
              <Link to={`/control?room=${selRoom.id}`} className="ds-btn ds-btn-secondary ds-btn-sm mt-3">
                Ağıllı idarəetməni sına <ArrowRight size={15} />
              </Link>
            </div>
          )}

          {snap && (
            <div className="mt-4 border-t border-border pt-3">
              <button className="flex w-full items-center justify-between text-[14px] font-medium text-brand" aria-expanded={details} onClick={() => setDetails((v) => !v)}>
                {details ? 'Detalları gizlət' : 'Ətraflı'} <ChevronDown size={16} className={`transition-transform ${details ? 'rotate-180' : ''}`} />
              </button>
              <AnimatePresence initial={false}>
                {details && (
                  <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
                    <div className="mt-1 divide-y divide-border">
                      {diff != null && <Row label="Faktiki − gözlənilən" kind="bu saat" value={`${diff >= 0 ? '+' : '−'}${kwh(Math.abs(diff), 1)}`} />}
                      <Row label="Dolu otaqlar" kind="simulyasiya" value={`${snap.baseline.rooms.filter((r) => r.occupancy > 0).length} / ${inventory.total_rooms}`} />
                      <Row label="Otaqlar üzrə cəm" kind="simulyasiya" value={kwh(sb, 1)} />
                      <Row label="Optimallaşdırılmış rejimdə" kind="simulyasiya" value={kwh(so, 1)} />
                    </div>
                    <p className="mt-2 text-[12.5px] leading-snug text-muted">
                      Otaq səviyyəli bölgü, daxili temperatur və avadanlıq vəziyyəti ölçülməyib; bina cəmi əsasında modelləşdirilir. Otağa klikləyin — simulyasiya olunmuş vəziyyət göstərilir.
                    </p>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          )}
        </aside>
      </div>
    </div>
  )
}

/** Room-level views exist only as a simulation driven by measured hours of a completed analysis. */
export default function Twin() {
  return (
    <NeedsAnalysis>
      <TwinPage />
    </NeedsAnalysis>
  )
}
