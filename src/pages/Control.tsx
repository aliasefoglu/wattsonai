import { NeedsAnalysis } from '../components/ui'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { AnimatePresence, motion } from 'framer-motion'
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import {
  ArrowLeft, ArrowRight, ArrowUpRight, Building2, CalendarClock, Check, CheckCircle2, ChevronDown, DoorOpen, Flame, Footprints, Hand,
  History, Lightbulb, LogOut, Pause, Play, RotateCcw, ShieldCheck, Snowflake, Thermometer, UserCheck, Users, Wind, Wrench, X, type LucideIcon,
} from 'lucide-react'
import '@fontsource-variable/hanken-grotesk'
import { api, type AuditEntry, type PreconditionResult } from '../lib/api'
import type { WasteEvent } from '../lib/types'
import { ensureTimeseries, loadBuilding, useApp, setPageState } from '../state/store'
import { DaypartTag } from '../components/ui'
import { AXIS2 as AXIS, ChartTip, PAL } from '../components/charts/Panel'
import { dateAz, kwh, num } from '../lib/format'
import { Dialog, Disclosure as DsDisclosure } from '../components/ds'
import { FindingConfidence } from '../components/IntelligenceV2'

type SimKey = 'room' | 'thermo' | 'schedule'
type Cat = 'cooling' | 'heating' | 'lighting' | 'occupancy' | 'schedule' | 'maintenance'

const HEAT = '#D9822B'
const COOL = '#3D7FB8'

/* ================================================================== shared building blocks */

function Disclosure({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <section className="rounded-[20px] border border-border bg-surface">
      <button className="flex w-full items-center justify-between gap-4 p-6 text-left" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span>
          <span className="block text-[16px] font-semibold text-heading">{title}</span>
          {hint && <span className="mt-0.5 block text-[14px] text-body">{hint}</span>}
        </span>
        <ChevronDown size={18} className={`shrink-0 text-muted transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.2 }} className="overflow-hidden">
            <div className="px-6 pb-6">{children}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  )
}

function SimLabel() {
  return <span className="inline-flex items-center rounded-full bg-page px-2.5 py-1 text-[12px] font-medium text-body">Simulyasiya</span>
}

function Drawer({ title, subtitle, onClose, children }: { title: string; subtitle?: ReactNode; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  return (
    <>
      <motion.div className="fixed inset-0 z-[79] bg-heading/25" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} />
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="type-home fixed inset-y-0 right-0 z-[80] flex w-[min(720px,100vw)] flex-col bg-page shadow-[-24px_0_60px_rgba(20,46,36,0.14)]"
        initial={{ x: '100%' }}
        animate={{ x: 0 }}
        exit={{ x: '100%' }}
        transition={{ type: 'tween', duration: 0.22 }}
      >
        <header className="flex items-start justify-between gap-4 border-b border-border bg-surface px-6 py-5">
          <div>
            <h2 className="text-[20px] font-semibold tracking-[-0.3px] text-heading">{title}</h2>
            {subtitle && <div className="mt-0.5 text-[14px] text-body">{subtitle}</div>}
          </div>
          <button className="grid size-9 shrink-0 place-items-center rounded-full bg-page text-body hover:text-heading" onClick={onClose} aria-label="Bağla">
            <X size={18} />
          </button>
        </header>
        <div className="scroll-thin flex-1 space-y-4 overflow-y-auto p-6">{children}</div>
      </motion.div>
    </>
  )
}

function Section({ title, tone, children, aside }: { title: string; tone?: 'soft'; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className={`rounded-[20px] p-6 ${tone === 'soft' ? 'bg-brand-soft' : 'bg-surface'}`}>
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-[16px] font-semibold text-heading">{title}</h3>
        {aside}
      </div>
      <div className="mt-2 text-[14px] leading-relaxed text-body">{children}</div>
    </section>
  )
}

function Range({ label, value, display, min, max, step, onChange }: { label: string; value: number; display: string; min: number; max: number; step: number; onChange: (v: number) => void }) {
  return (
    <label className="block">
      <span className="flex items-baseline justify-between gap-3 text-[14px]">
        <span className="text-body">{label}</span>
        <span className="num font-semibold text-heading">{display}</span>
      </span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(+e.target.value)} className="mt-2 w-full accent-[#176B49]" />
    </label>
  )
}

/** Before/after comparison as two horizontal bars. */
function Compare({ items, unit, digits = 1 }: { items: { label: string; value: number; tone: 'base' | 'smart' }[]; unit: string; digits?: number }) {
  const max = Math.max(...items.map((i) => i.value), 1e-9)
  return (
    <div className="space-y-4">
      {items.map((i) => (
        <div key={i.label}>
          <div className="flex items-baseline justify-between gap-3 text-[14px]">
            <span className="text-body">{i.label}</span>
            <span className="num font-semibold text-heading">
              {num(i.value, digits)} {unit}
            </span>
          </div>
          <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-page">
            <motion.div
              className={`h-full rounded-full ${i.tone === 'smart' ? 'bg-brand' : 'bg-[#CBD5CE]'}`}
              animate={{ width: `${(i.value / max) * 100}%` }}
              transition={{ duration: 0.35 }}
            />
          </div>
        </div>
      ))}
    </div>
  )
}

/* ================================================================== recommendations */

interface Group {
  key: string
  cat: Cat
  title: string
  icon: LucideIcon
  sim: SimKey | null
  events: WasteEvent[]
  cause: string
  prevention: string
  confirmation: string
  status: string
  excess: number
  overlapping: boolean
}

const firstClause = (s: string) => s.split(';')[0].trim().replace(/\.$/, '')

/** Short user-facing title and the related simulation, from the analysis' own hypothesis text. */
function describe(cause: string): { title: string; icon: LucideIcon; sim: SimKey | null; cat: Cat } {
  const c = cause.toLocaleLowerCase('az')
  if (c.includes('eyni vaxtda isitmə və soyutma')) return { title: 'İsitmə və soyutmanın eyni vaxtda işləməsinin qarşısını alın', icon: Thermometer, sim: 'thermo', cat: 'heating' }
  if (c.includes('qeyri-iş günlərində')) return { title: 'Qeyri-iş günləri üçün “boş bina” rejimi', icon: CalendarClock, sim: 'schedule', cat: 'schedule' }
  if (c.includes('soyutma sistem')) return { title: 'Soyutma sisteminin səmərəliliyini yoxlayın', icon: Snowflake, sim: 'thermo', cat: 'cooling' }
  if (c.includes('qızdırıcı')) return { title: 'Zonal isitmə balansını bərpa edin', icon: Flame, sim: 'thermo', cat: 'heating' }
  if (c.includes('gecə') || c.includes('söndürül')) return { title: 'İş saatlarından sonra yükü azaldın', icon: Lightbulb, sim: 'room', cat: 'occupancy' }
  return { title: firstClause(cause), icon: Wrench, sim: null, cat: 'maintenance' }
}

/** The six recommendation groups. Each carries one general (not data-derived) measure and its comfort safeguard. */
const CATS: { key: Cat; title: string; icon: LucideIcon; comfort: string; sim: SimKey | null; advice: string; adviceText: string }[] = [
  {
    key: 'cooling', title: 'Soyutma sistemləri', icon: Snowflake, sim: 'thermo',
    comfort: 'İş saatlarında daxili temperatur 24–26 °C aralığında qalır.',
    advice: 'Soyutmanı boş saatlarda geri çəkin',
    adviceText: 'İş saatlarından kənarda soyutma təyin nöqtəsini yüksəldin (setback) və binanı lazım olan vaxtda yenidən soyudun.',
  },
  {
    key: 'heating', title: 'İsitmə sistemləri', icon: Flame, sim: 'thermo',
    comfort: 'İş saatlarında 20–22 °C saxlanılır; donmadan qorunma həmişə aktivdir.',
    advice: 'İsitmə ilə soyutma arasında ölü zona saxlayın',
    adviceText: 'Deadband və qarşılıqlı blokirovka eyni zonada isitmə ilə soyutmanın bir-biri ilə “mübarizəsinin” qarşısını alır.',
  },
  {
    key: 'lighting', title: 'İşıqlandırma', icon: Lightbulb, sim: 'room',
    comfort: 'Təcili və təhlükəsizlik işıqlandırması heç vaxt söndürülmür.',
    advice: 'Boş otaqlarda işığı gecikmə ilə söndürün',
    adviceText: 'Hərəkət/mövcudluq sensoru ilə işıq otaq boşaldıqdan bir neçə dəqiqə sonra sönür; gün işığı olan zonalarda işıq azaldılır.',
  },
  {
    key: 'occupancy', title: 'İnsan sayına əsaslanan idarəetmə', icon: Users, sim: 'room',
    comfort: 'Otaq boşalanda sistemlər dərhal deyil, gecikmə ilə gözləmə rejiminə keçir.',
    advice: 'Ventilyasiya və iqlimi doluluğa uyğunlaşdırın',
    adviceText: 'PIR/mmWave və ya anonim say sensorları ilə boş zonalar gözləmə rejiminə keçir, minimum hava mübadiləsi saxlanılır.',
  },
  {
    key: 'schedule', title: 'İş qrafikinin optimallaşdırılması', icon: CalendarClock, sim: 'schedule',
    comfort: 'Bina iş günü başlayanda artıq rahat temperaturda olur (adaptiv start).',
    advice: 'Avadanlığı hava şəraitinə görə işə salın',
    adviceText: 'Sabit saat əvəzinə xarici temperatura görə hesablanan başlama vaxtı səhər boş işləmə saatlarını azaldır.',
  },
  {
    key: 'maintenance', title: 'Preventiv texniki xidmət', icon: Wrench, sim: null,
    comfort: 'Xidmət işləri iş saatlarından kənarda planlaşdırılır.',
    advice: 'Filtr, klapan və sensorları mütəmadi yoxlayın',
    adviceText: 'Çirkli filtrlər, ilişmiş klapanlar və kalibrasiyası pozulmuş sensorlar artıq istehlakın tez-tez rast gəlinən səbəbləridir.',
  },
]
const CAT = Object.fromEntries(CATS.map((c) => [c.key, c])) as Record<Cat, (typeof CATS)[number]>

/**
 * Findings with the same prevention policy form one recommendation. Each finding belongs to exactly
 * one group. Within a group, findings of the same time of day whose date ranges overlap may describe the
 * same hours, so only the largest of them is counted ("ən azı").
 */
function buildGroups(events: WasteEvent[]): Group[] {
  const map = new Map<string, WasteEvent[]>()
  for (const e of events) {
    const k = e.hypothesis.prevention.trim()
    map.set(k, [...(map.get(k) ?? []), e])
  }
  return [...map.entries()]
    .map(([prevention, evs]) => {
      const sorted = evs.slice().sort((x, y) => y.excess_kwh - x.excess_kwh)
      const clusters: WasteEvent[][] = []
      for (const e of sorted) {
        const c = clusters.find((cl) => cl.some((o) => o.daypart === e.daypart && o.start <= e.end && e.start <= o.end))
        if (c) c.push(e)
        else clusters.push([e])
      }
      const lead = sorted[0]
      const d = describe(lead.hypothesis.cause)
      return {
        key: lead.eid,
        ...d,
        events: evs.slice().sort((x, y) => x.start.localeCompare(y.start)),
        cause: firstClause(lead.hypothesis.cause),
        prevention,
        confirmation: lead.hypothesis.confirmation,
        status: lead.hypothesis.status,
        excess: clusters.reduce((s, cl) => s + Math.max(...cl.map((e) => e.excess_kwh)), 0),
        overlapping: clusters.some((cl) => cl.length > 1),
      }
    })
    .sort((x, y) => y.excess - x.excess)
}

const shortRange = (e: WasteEvent) => (e.start === e.end ? dateAz(e.start) : `${dateAz(e.start)} — ${dateAz(e.end)}`)

function RecCard({ g, approved, onOpen, onSim }: { g: Group; approved: number; onOpen: () => void; onSim: (k: SimKey) => void }) {
  const Icon = g.icon
  return (
    <motion.article
      layout
      whileHover={{ y: -2 }}
      transition={{ duration: 0.18 }}
      className="flex flex-col rounded-[20px] bg-surface p-6 shadow-[var(--shadow-ds)]"
    >
      <div className="flex items-start gap-4">
        <span className="grid size-11 shrink-0 place-items-center rounded-[14px] bg-brand-soft text-brand">
          <Icon size={20} strokeWidth={1.75} />
        </span>
        <div className="min-w-0">
          <h3 className="text-[17px] leading-snug font-semibold text-heading">{g.title}</h3>
          <p className="mt-1.5 line-clamp-2 text-[14px] leading-relaxed text-body">Ehtimal olunan səbəb: {g.cause.charAt(0).toLocaleLowerCase('az') + g.cause.slice(1)}.</p>
          <p className="mt-2 flex items-start gap-1.5 text-[13px] leading-relaxed text-muted">
            <ShieldCheck size={14} className="mt-0.5 shrink-0 text-brand" aria-hidden /> {CAT[g.cat].comfort}
          </p>
        </div>
      </div>

      <div className="mt-5 flex flex-wrap gap-2">
        {g.events.slice(0, 3).map((e) => (
          <span key={e.eid} className="num rounded-full bg-page px-3 py-1 text-[12.5px] text-body">
            {shortRange(e)}
          </span>
        ))}
        {g.events.length > 3 && <span className="rounded-full bg-page px-3 py-1 text-[12.5px] text-muted">+{g.events.length - 3}</span>}
      </div>

      <div className="mt-auto flex flex-wrap items-end justify-between gap-4 pt-6">
        <div>
          <div className="text-[13px] text-muted">
            {g.events.length} tapıntı · təxmini artıq istehlak{g.overlapping ? ', ən azı' : ''}
          </div>
          <div className="num mt-0.5 text-[18px] font-semibold text-danger">{kwh(g.excess)}</div>
        </div>
        <div className="flex items-center gap-4">
          {approved > 0 && (
            <span className="inline-flex items-center gap-1.5 text-[13px] text-brand" title="Simulyasiyada təsdiqlənmiş tapıntılar">
              <CheckCircle2 size={15} /> {approved}/{g.events.length}
            </span>
          )}
          {g.sim && (
            <button className="text-[14px] font-medium text-brand hover:underline" onClick={() => onSim(g.sim!)}>
              Simulyasiya et
            </button>
          )}
          <button className="ds-btn ds-btn-secondary ds-btn-sm" onClick={onOpen}>
            Ətraflı bax <ArrowRight size={15} />
          </button>
        </div>
      </div>
    </motion.article>
  )
}

function RecDrawer({
  g, audit, approver, setApprover, onApprove, onSim, onClose,
}: {
  g: Group
  audit: AuditEntry[]
  approver: string
  setApprover: (v: string) => void
  onApprove: (events: WasteEvent[]) => Promise<void>
  onSim: (k: SimKey) => void
  onClose: () => void
}) {
  const a = useApp((s) => s.analysis)!
  const [busy, setBusy] = useState(false)
  const isDone = (eid: string) => audit.some((x) => x.target === eid)
  const pending = g.events.filter((e) => !isDone(e.eid))
  const run = async (evs: WasteEvent[]) => {
    setBusy(true)
    try {
      await onApprove(evs)
    } finally {
      setBusy(false)
    }
  }
  const causes = [...new Set(g.events.map((e) => firstClause(e.hypothesis.cause)))]
  const inference = [...new Set(g.events.flatMap((e) => e.hypothesis.inference))]
  const eq = a.equipment_check
  return (
    <Drawer title={g.title} subtitle={`${g.events.length} tapıntı · təxmini artıq istehlak${g.overlapping ? ', ən azı' : ''} ${kwh(g.excess)}`} onClose={onClose}>
      <Section title="Ehtimal olunan səbəb" aside={<span className="text-[12.5px] font-medium text-[#B45309]">{g.status}</span>}>
        {causes.map((c) => (
          <p key={c}>{c}.</p>
        ))}
        <p className="mt-2 text-[13px] text-muted">Səbəb ölçülmüş məlumatdan çıxarılan fərziyyədir və sahədə təsdiqlənməlidir.</p>
      </Section>

      <Section title="Tövsiyə olunan tədbir" tone="soft">
        <p className="text-heading">{g.prevention}</p>
        {g.sim && (
          <button className="ds-btn ds-btn-primary ds-btn-sm mt-4" onClick={() => onSim(g.sim!)}>
            Simulyasiyada sına <ArrowRight size={15} />
          </button>
        )}
      </Section>

      <Section title="Necə təsdiqləmək olar">{g.confirmation}</Section>

      <section className="rounded-[20px] bg-surface p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-[16px] font-semibold text-heading">Əlaqəli tapıntılar</h3>
          <span className="text-[13px] text-muted">
            {g.events.length - pending.length}/{g.events.length} simulyasiyada təsdiqlənib
          </span>
        </div>
        <ul className="mt-3 divide-y divide-border">
          {g.events.map((e) => (
            <li key={e.eid} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3.5">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="num text-[14px] font-medium text-heading">{shortRange(e)}</span>
                  <DaypartTag part={e.daypart} />
                </div>
                <div className="mt-1 text-[13px] text-body">
                  <span className="num font-medium text-danger">{kwh(e.excess_kwh)}</span> <FindingConfidence analysis={a} eid={e.eid} />
                </div>
              </div>
              <Link to={`/waste?ev=${e.eid}`} className="inline-flex items-center gap-1 text-[13px] font-medium text-brand hover:underline">
                Sübut <ArrowUpRight size={14} />
              </Link>
              {isDone(e.eid) ? (
                <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-brand">
                  <CheckCircle2 size={15} /> Təsdiqlənib
                </span>
              ) : (
                <button className="ds-btn ds-btn-secondary ds-btn-sm" disabled={busy} onClick={() => run([e])}>
                  <UserCheck size={14} /> Təsdiqlə
                </button>
              )}
            </li>
          ))}
        </ul>
        <div className="mt-4 flex flex-wrap items-end gap-3 border-t border-border pt-4">
          <label className="min-w-[200px] flex-1">
            <span className="text-[13px] text-muted">Təsdiqləyən</span>
            <input className="mt-1 h-10 w-full rounded-[12px] border border-border bg-surface px-3 text-[14px] text-heading outline-none focus:border-brand" value={approver} onChange={(e) => setApprover(e.target.value)} />
          </label>
          <button className="ds-btn ds-btn-primary ds-btn-sm" disabled={busy || pending.length === 0} onClick={() => run(pending)}>
            <UserCheck size={14} /> {pending.length ? `Hamısını təsdiqlə (${pending.length})` : 'Hamısı təsdiqlənib'}
          </button>
        </div>
        <p className="mt-3 text-[13px] text-muted">Təsdiq yalnız simulyasiyada qeydə alınır və fəaliyyət tarixçəsinə yazılır. Real avadanlığa əmr göndərilmir.</p>
      </section>

      <Disclosure title="Texniki sübut" hint="Analiz müşahidələri və məlumat yoxlaması">
        <div className="space-y-4 text-[14px] text-body">
          {inference.length > 0 && (
            <ul className="space-y-1.5">
              {inference.map((x) => (
                <li key={x} className="flex gap-2">
                  <span className="mt-2 size-1.5 shrink-0 rounded-full bg-brand" /> {x}
                </li>
              ))}
            </ul>
          )}
          <ul className="space-y-3">
            {g.events.map((e) => (
              <li key={e.eid} className="rounded-[14px] bg-page p-4 text-[13px]">
                <div className="font-medium text-heading">{shortRange(e)}</div>
                <p className="mt-1">{e.evidence_short}</p>
              </li>
            ))}
          </ul>
          {eq && (
            <div className="rounded-[14px] bg-page p-4 text-[13px]">
              <div className="font-medium text-heading">Avadanlıq məlumatının uyğunluğu</div>
              <p className="mt-1">
                Avadanlıq cəmi {kwh(eq.equipment_total_kwh)}, saatlıq ölçü cəmi {kwh(eq.hourly_total_kwh)}
                {eq.difference_pct !== null ? ` · fərq ${num(eq.difference_pct, 1)}%` : ''}.
              </p>
            </div>
          )}
          {g.overlapping && <p className="text-[13px] text-muted">Eyni gün hissəsində üst-üstə düşən tapıntılar cəmə yalnız bir dəfə (ən böyüyü) daxil edilir.</p>}
        </div>
      </Disclosure>
    </Drawer>
  )
}

/* ================================================================== simulation 1: smart room */

type Sensor = 'pir' | 'mmwave' | 'hybrid'
interface SimState {
  t: number // minutes
  present: number
  moving: boolean
  lastSeen: number
  light: boolean
  hvac: 'comfort' | 'setback'
  vent: 'occupied' | 'min'
  override: boolean
  series: { t: number; smart: number; always: number; people: number }[]
  eSmart: number
  eAlways: number
}

function detect(sensor: Sensor, s: SimState, conf: number) {
  if (s.present === 0) return false
  if (sensor === 'pir') return s.moving // PIR misses motionless people
  if (sensor === 'mmwave') return conf <= 0.9 // micro-motion presence (breathing)
  return s.moving || conf <= 0.95
}

function RoomScene({ s, reduced }: { s: SimState; reduced: boolean }) {
  const people = Math.min(s.present, 6)
  const seats = [
    [150, 178], [200, 178], [250, 178], [150, 232], [200, 232], [250, 232],
  ]
  return (
    <svg viewBox="0 0 400 290" className="mx-auto block max-h-[340px] w-full" role="img" aria-label="Otaq simulyasiyası">
      <defs>
        <radialGradient id="glow" cx="50%" cy="0%" r="80%">
          <stop offset="0%" stopColor="#FFE7A3" stopOpacity="0.9" />
          <stop offset="100%" stopColor="#FFE7A3" stopOpacity="0" />
        </radialGradient>
      </defs>
      {/* room */}
      <rect x="10" y="10" width="380" height="270" rx="18" fill={s.light ? '#FBFAF4' : '#E9ECEA'} style={{ transition: 'fill .5s' }} />
      <rect x="10" y="10" width="380" height="270" rx="18" fill="url(#glow)" style={{ opacity: s.light ? 1 : 0, transition: 'opacity .5s' }} />
      {/* window */}
      <rect x="40" y="34" width="86" height="56" rx="8" fill="#DCEAF3" stroke="#C7D3CC" />
      <line x1="83" y1="34" x2="83" y2="90" stroke="#C7D3CC" />
      {/* lamp */}
      <line x1="200" y1="10" x2="200" y2="40" stroke="#9AA59F" strokeWidth="2" />
      <path d="M180 40 h40 l-8 14 h-24z" fill={s.light ? '#F2C14E' : '#B9C2BC'} style={{ transition: 'fill .4s' }} />
      {/* HVAC unit */}
      <rect x="282" y="32" width="84" height="26" rx="7" fill="#fff" stroke="#C7D3CC" />
      <g stroke={s.hvac === 'comfort' ? COOL : '#C7D3CC'} strokeWidth="2" strokeLinecap="round" fill="none" style={{ transition: 'stroke .4s' }}>
        {[296, 324, 352].map((x) => (
          <motion.path
            key={x}
            d={`M${x} 66 q 5 8 0 16 q -5 8 0 16`}
            animate={s.hvac === 'comfort' && !reduced ? { opacity: [0.2, 1, 0.2], y: [0, 4, 0] } : { opacity: s.hvac === 'comfort' ? 0.8 : 0.25 }}
            transition={{ duration: 1.8, repeat: s.hvac === 'comfort' && !reduced ? Infinity : 0, delay: (x - 296) / 60 }}
          />
        ))}
      </g>
      {/* vent fan */}
      <g transform="translate(352 240)">
        <circle r="20" fill="#fff" stroke="#C7D3CC" />
        <motion.g
          animate={reduced ? {} : { rotate: 360 }}
          transition={{ duration: s.vent === 'occupied' ? 0.9 : 3.6, repeat: Infinity, ease: 'linear' }}
          fill={s.vent === 'occupied' ? PAL.actual : '#B9C2BC'}
        >
          {[0, 120, 240].map((r) => (
            <ellipse key={r} rx="4" ry="12" cy="-7" transform={`rotate(${r})`} />
          ))}
        </motion.g>
      </g>
      {/* table */}
      <rect x="130" y="196" width="140" height="22" rx="8" fill="#D8CDBE" />
      {/* people */}
      <AnimatePresence>
        {seats.slice(0, people).map(([x, y], i) => (
          <motion.g
            key={i}
            initial={{ opacity: 0, scale: 0.6 }}
            animate={{ opacity: 1, scale: 1, y: s.moving && !reduced ? [0, -3, 0] : 0 }}
            exit={{ opacity: 0, scale: 0.6 }}
            transition={{ duration: 0.35, y: { duration: 0.9, repeat: s.moving && !reduced ? Infinity : 0, delay: i * 0.15 } }}
            style={{ transformOrigin: `${x}px ${y}px` }}
          >
            <circle cx={x} cy={y - 14} r="8" fill={PAL.actual} />
            <path d={`M${x - 12} ${y + 8} q 12 -20 24 0z`} fill={PAL.actual} opacity="0.75" />
          </motion.g>
        ))}
      </AnimatePresence>
      {s.present > 6 && (
        <text x="290" y="215" fontSize="13" fill="#64736B">
          +{s.present - 6}
        </text>
      )}
      {/* door */}
      <rect x="24" y="188" width="44" height="82" rx="6" fill="#fff" stroke="#C7D3CC" />
      <circle cx="58" cy="232" r="2.5" fill="#9AA59F" />
    </svg>
  )
}

function RoomSim() {
  const inventory = useApp((x) => x.inventory)
  const reduced = useApp((x) => x.reducedMotion)
  const [params, setParams] = useSearchParams()
  const roomId = params.get('room')
  const room = inventory?.rooms.find((r) => r.id === roomId) ?? inventory?.rooms.find((r) => r.type === 'meeting') ?? null
  const roomArea = room?.area_m2 ?? 24
  const roomLabel = room ? `${room.id} · ${room.type_label} · ${room.area_m2} m²` : 'İclas otağı (24 m²)'
  const essential = room?.essential ?? false

  const [sensor, setSensor] = useState<Sensor>('hybrid')
  const [delay, setDelay] = useState(15)
  const [conf, setConf] = useState(0.7)
  const [running, setRunning] = useState(true)
  const [showChart, setShowChart] = useState(false)
  const init = (): SimState => ({ t: 0, present: 0, moving: false, lastSeen: -999, light: false, hvac: 'setback', vent: 'min', override: false, series: [], eSmart: 0, eAlways: 0 })
  const [s, setS] = useState<SimState>(init)
  const lightKw = (9 * roomArea) / 1000
  const hvacKw = roomArea * 0.03
  const ventKw = roomArea * 0.006
  useEffect(() => setS(init()), [room?.id])
  useEffect(() => {
    if (!running) return
    const id = window.setInterval(() => {
      setS((p) => {
        const t = p.t + 1
        const seen = detect(sensor, p, conf)
        const lastSeen = seen ? t : p.lastSeen
        const vacantFor = t - lastSeen
        // critical-load protection: essential rooms are never switched to vacancy mode
        const occupiedMode = essential || p.override || vacantFor < delay
        const light = occupiedMode
        const hvac = occupiedMode ? 'comfort' : 'setback'
        const vent = p.present > 0 || occupiedMode ? 'occupied' : 'min'
        const smart = (light ? lightKw : lightKw * 0.05) + (hvac === 'comfort' ? hvacKw : hvacKw * 0.3) + (vent === 'occupied' ? ventKw : ventKw * 0.35)
        const always = lightKw + hvacKw + ventKw
        const series = [...p.series, { t, smart, always, people: p.present }].slice(-180)
        return { ...p, t, lastSeen, light, hvac, vent, series, eSmart: p.eSmart + smart / 60, eAlways: p.eAlways + always / 60 }
      })
    }, reduced ? 400 : 250)
    return () => window.clearInterval(id)
  }, [running, sensor, delay, conf, lightKw, hvacKw, ventKw, reduced, essential])
  const act = (patch: Partial<SimState>) => setS((p) => ({ ...p, ...patch }))
  const vacant = s.t - s.lastSeen
  const saving = s.eAlways > 0 ? 1 - s.eSmart / s.eAlways : null
  const clock = `${Math.floor(s.t / 60)} saat ${s.t % 60} dəq`
  const rooms = inventory?.rooms ?? []

  const states: [LucideIcon, string, string, boolean][] = [
    [Users, 'İnsanlar', s.present ? `${s.present} · ${s.moving ? 'hərəkətdə' : 'hərəkətsiz'}` : 'Boş', s.present > 0],
    [Lightbulb, 'İşıq', s.light ? 'Yanır' : 'Sönük', s.light],
    [Thermometer, 'İqlim', s.hvac === 'comfort' ? 'Komfort' : 'Qənaət rejimi', s.hvac === 'comfort'],
    [Wind, 'Ventilyasiya', s.vent === 'occupied' ? 'Normal' : 'Minimum', s.vent === 'occupied'],
  ]

  return (
    <div className="grid gap-5 lg:grid-cols-[1.25fr_1fr]">
      <div className="rounded-[20px] bg-surface p-6 shadow-[var(--shadow-ds)]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-[15px] font-semibold text-heading">{roomLabel}</div>
            <div className="num mt-0.5 text-[13px] text-muted">Simulyasiya vaxtı: {clock}</div>
          </div>
          <div className="flex items-center gap-2">
            <button className="grid size-9 place-items-center rounded-full bg-page text-body hover:text-heading" onClick={() => setRunning((r) => !r)} aria-label={running ? 'Dayandır' : 'Davam et'}>
              {running ? <Pause size={16} /> : <Play size={16} />}
            </button>
            <button className="grid size-9 place-items-center rounded-full bg-page text-body hover:text-heading" onClick={() => setS(init())} aria-label="Sıfırla" title="Sıfırla">
              <RotateCcw size={16} />
            </button>
          </div>
        </div>
        <div className="mt-4">
          <RoomScene s={s} reduced={reduced} />
        </div>
        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {states.map(([Icon, k, v, on]) => (
            <div key={k} className={`rounded-[14px] px-3 py-2.5 transition-colors ${on ? 'bg-brand-soft' : 'bg-page'}`}>
              <div className="flex items-center gap-1.5 text-[12.5px] text-body">
                <Icon size={13} /> {k}
              </div>
              <div className={`mt-0.5 text-[14px] font-semibold ${on ? 'text-brand' : 'text-heading'}`}>{v}</div>
            </div>
          ))}
        </div>
        <div className="mt-5 flex flex-wrap gap-2">
          <button className="ds-btn ds-btn-primary ds-btn-sm" onClick={() => act({ present: s.present + 1, moving: true })}>
            <DoorOpen size={15} /> Şəxs daxil olur
          </button>
          <button className="ds-btn ds-btn-secondary ds-btn-sm" disabled={s.present === 0} onClick={() => act({ present: Math.max(0, s.present - 1), moving: s.present - 1 > 0 })}>
            <LogOut size={15} /> Şəxs çıxır
          </button>
          <button className="ds-btn ds-btn-secondary ds-btn-sm" disabled={s.present === 0} onClick={() => act({ moving: !s.moving })}>
            <Footprints size={15} /> {s.moving ? 'Hərəkətsiz otursun' : 'Hərəkət etsin'}
          </button>
          <button className={`ds-btn ds-btn-sm ${s.override ? 'ds-btn-primary' : 'ds-btn-secondary'}`} aria-pressed={s.override} onClick={() => act({ override: !s.override })}>
            <Hand size={15} /> Əl ilə idarə{s.override ? ' · aktiv' : ''}
          </button>
        </div>
        {sensor === 'pir' && s.present > 0 && !s.moving && !essential && (
          <p className="mt-3 text-[13px] text-[#B45309]">Hərəkət sensoru hərəkətsiz oturan şəxsi görmür — gecikmə bitəndə işıq səhvən sönə bilər.</p>
        )}
        {essential && <p className="mt-3 flex items-center gap-2 text-[13px] text-brand"><ShieldCheck size={15} /> Kritik zona: avtomatik söndürmə tətbiq olunmur.</p>}
      </div>

      <div className="space-y-5">
        <div className="rounded-[20px] bg-surface p-6 shadow-[var(--shadow-ds)]">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-[16px] font-semibold text-heading">Enerji müqayisəsi</h3>
            <SimLabel />
          </div>
          <div className="mt-5">
            <Compare
              digits={3}
              unit="kVt·saat"
              items={[
                { label: 'Həmişə açıq', value: s.eAlways, tone: 'base' },
                { label: 'Ağıllı idarə', value: s.eSmart, tone: 'smart' },
              ]}
            />
          </div>
          <div className="mt-6 border-t border-border pt-5">
            <div className="text-[13px] text-muted">Simulyasiya edilmiş qənaət</div>
            <div className="ds-metric mt-1 text-[32px] text-brand">{saving !== null ? `${num(saving * 100, 0)}%` : '—'}</div>
            <p className="mt-1 text-[13px] text-body">
              Son aşkarlama: {s.lastSeen < 0 || vacant < 0 ? '—' : `${vacant} dəq əvvəl`}. Gecikmə taymeri və əl ilə idarə komfortu qoruyur.
            </p>
          </div>
        </div>

        <Disclosure title="Əlavə parametrlər" hint="Otaq, sensor və gecikmə">
          <div className="space-y-5">
            {rooms.length > 0 && (
              <label className="block">
                <span className="text-[14px] text-body">Otaq</span>
                <select
                  className="mt-1 h-10 w-full rounded-[12px] border border-border bg-surface px-3 text-[14px] text-heading"
                  value={room?.id ?? ''}
                  onChange={(e) => setParams((p) => ({ ...Object.fromEntries(p), room: e.target.value }), { replace: true })}
                >
                  {rooms.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.id} · {r.type_label} · {r.area_m2} m²{r.essential ? ' · kritik' : ''}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div>
              <span className="text-[14px] text-body">Sensor növü</span>
              <div className="ds-segmented mt-2">
                {(
                  [
                    ['pir', 'Hərəkət (PIR)'],
                    ['mmwave', 'mmWave'],
                    ['hybrid', 'Hibrid'],
                  ] as const
                ).map(([v, l]) => (
                  <button key={v} className="ds-seg" aria-pressed={sensor === v} onClick={() => setSensor(v)}>
                    {l}
                  </button>
                ))}
              </div>
            </div>
            <Range label="Boşluq gecikməsi" value={delay} display={`${delay} dəq`} min={1} max={60} step={1} onChange={setDelay} />
            <Range label="Sensor etibar həddi" value={conf} display={conf.toFixed(2)} min={0.5} max={0.99} step={0.01} onChange={setConf} />
            <button className="text-[14px] font-medium text-brand hover:underline" onClick={() => setShowChart((v) => !v)}>
              {showChart ? 'Güc qrafikini gizlət' : 'Güc qrafikini göstər'}
            </button>
            {showChart && (
              <div className="h-[200px]">
                <ResponsiveContainer>
                  <LineChart data={s.series} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
                    <CartesianGrid stroke={PAL.grid} vertical={false} />
                    <XAxis dataKey="t" tick={AXIS} axisLine={false} tickLine={false} unit=" dəq" minTickGap={40} />
                    <YAxis tick={AXIS} axisLine={false} tickLine={false} width={44} unit=" kVt" />
                    <Tooltip content={<ChartTip unit="kVt" labelFmt={(l) => `${l}-ci dəqiqə`} />} />
                    <Line dataKey="always" name="Həmişə açıq" stroke={PAL.neutral} strokeDasharray="4 3" dot={false} isAnimationActive={false} />
                    <Line dataKey="smart" name="Ağıllı idarə" stroke={PAL.actual} strokeWidth={2} dot={false} isAnimationActive={false} type="stepAfter" />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            )}
            <p className="text-[13px] text-muted">1 addım = 1 dəqiqə. Güc otağın sahəsinə görə illüstrativ hesablanır; real sensora qoşulma yoxdur.</p>
          </div>
        </Disclosure>
      </div>
    </div>
  )
}

/* ================================================================== simulation 2: temperature control */

function ThermoScale({ tIn, heat, cool }: { tIn: number; heat: number; cool: number }) {
  const lo = 15
  const hi = 30
  const x = (v: number) => `${((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * 100}%`
  const bandL = Math.min(heat, cool)
  const bandR = Math.max(heat, cool)
  return (
    <div className="relative mt-8 mb-10 h-3 rounded-full" style={{ background: `linear-gradient(90deg, ${HEAT}33, #E8F3EC 50%, ${COOL}33)` }}>
      <div className="absolute inset-y-0 rounded-full bg-brand/25" style={{ left: x(bandL), width: `calc(${x(bandR)} - ${x(bandL)})` }} title="Gözləmə zonası" />
      {[
        [heat, HEAT, 'İsitmə'],
        [cool, COOL, 'Soyutma'],
      ].map(([v, c, l]) => (
        <div key={String(l)} className="absolute top-1/2 -translate-x-1/2" style={{ left: x(v as number) }}>
          <div className="h-6 w-[3px] -translate-y-1/2 rounded-full" style={{ background: c as string }} />
          <div className="num absolute top-4 left-1/2 -translate-x-1/2 text-[12px] whitespace-nowrap" style={{ color: c as string }}>
            {l} {num(v as number, 1)}°
          </div>
        </div>
      ))}
      <motion.div className="absolute top-1/2" animate={{ left: x(tIn) }} transition={{ type: 'spring', stiffness: 260, damping: 26 }}>
        <div className="grid size-7 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border-2 border-white bg-heading shadow-md">
          <Thermometer size={13} className="text-white" />
        </div>
        <div className="num absolute -top-9 left-0 -translate-x-1/2 text-[13px] font-semibold whitespace-nowrap text-heading">{num(tIn, 1)} °C</div>
      </motion.div>
    </div>
  )
}

function ModeCard({ title, sub, heatOn, coolOn, kw, max, tone, note }: { title: string; sub: string; heatOn: boolean; coolOn: boolean; kw: number; max: number; tone: 'bad' | 'good'; note?: string }) {
  const conflict = heatOn && coolOn
  return (
    <div className={`rounded-[20px] border p-6 transition-colors ${conflict ? 'border-danger/30 bg-danger/[0.04]' : tone === 'good' ? 'border-brand/25 bg-brand-soft/60' : 'border-border bg-surface'}`}>
      <div className="text-[15px] font-semibold text-heading">{title}</div>
      <div className="mt-0.5 text-[13px] text-body">{sub}</div>
      <div className="mt-5 flex gap-2">
        {[
          [Flame, 'İsitmə', heatOn, HEAT],
          [Snowflake, 'Soyutma', coolOn, COOL],
        ].map(([Icon, l, on, c]) => {
          const I = Icon as LucideIcon
          return (
            <span
              key={l as string}
              className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-medium transition-colors"
              style={on ? { background: `${c}1F`, color: c as string } : { background: '#F5F6F4', color: '#87938B' }}
            >
              <I size={14} /> {l as string} · {on ? 'açıq' : 'bağlı'}
            </span>
          )
        })}
      </div>
      <div className="mt-5 flex items-baseline gap-1.5">
        <span className={`ds-metric text-[30px] ${conflict ? 'text-danger' : 'text-heading'}`}>{num(kw)}</span>
        <span className="text-[14px] text-body">kVt</span>
      </div>
      <div className="mt-2 h-2 overflow-hidden rounded-full bg-page">
        <motion.div className={`h-full rounded-full ${conflict ? 'bg-danger' : tone === 'good' ? 'bg-brand' : 'bg-[#CBD5CE]'}`} animate={{ width: `${max > 0 ? (kw / max) * 100 : 0}%` }} transition={{ duration: 0.3 }} />
      </div>
      {conflict && <p className="mt-3 text-[13px] font-medium text-danger">İsitmə və soyutma bir-birinə qarşı işləyir.</p>}
      {note && !conflict && <p className="mt-3 text-[13px] text-body">{note}</p>}
    </div>
  )
}

function ThermoSim({ related }: { related: WasteEvent[] }) {
  const [tIn, setTIn] = useState(22)
  const [heatSp, setHeatSp] = useState(21)
  const [coolSp, setCoolSp] = useState(20)
  const [db, setDb] = useState(3)
  const naiveHeat = tIn < heatSp
  const naiveCool = tIn > coolSp
  const lockHeatSp = Math.min(heatSp, coolSp - db)
  const lockCoolSp = Math.max(coolSp, heatSp + db)
  const lockMode = tIn < lockHeatSp ? 'heat' : tIn > lockCoolSp ? 'cool' : 'idle'
  const P = (on: boolean, d: number) => (on ? 20 + Math.abs(d) * 6 : 0)
  const naiveKw = P(naiveHeat, heatSp - tIn) + P(naiveCool, tIn - coolSp)
  const lockKw = lockMode === 'heat' ? P(true, lockHeatSp - tIn) : lockMode === 'cool' ? P(true, tIn - lockCoolSp) : 0
  const max = Math.max(naiveKw, lockKw, 1)
  return (
    <div className="space-y-5">
      <div className="rounded-[20px] bg-surface p-6 shadow-[var(--shadow-ds)]">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-[16px] font-semibold text-heading">Zona temperaturu</h3>
          <SimLabel />
        </div>
        <ThermoScale tIn={tIn} heat={lockHeatSp} cool={lockCoolSp} />
        <input type="range" min={15} max={30} step={0.5} value={tIn} onChange={(e) => setTIn(+e.target.value)} className="w-full accent-[#176B49]" aria-label="Zona temperaturu" />
        <p className="mt-2 text-[13px] text-muted">Temperaturu dəyişin və iki idarəetmə üsulunun necə reaksiya verdiyinə baxın. Yaşıl zolaq — heç bir sistemin işləmədiyi gözləmə zonası.</p>
      </div>
      <div className="grid gap-5 md:grid-cols-2">
        <ModeCard title="Ayrı termostatlar" sub={`İsitmə < ${num(heatSp, 1)}°, soyutma > ${num(coolSp, 1)}°`} heatOn={naiveHeat} coolOn={naiveCool} kw={naiveKw} max={max} tone="bad" />
        <ModeCard
          title="Wattson nəzarəti"
          sub={`İsitmə < ${num(lockHeatSp, 1)}°, soyutma > ${num(lockCoolSp, 1)}°`}
          heatOn={lockMode === 'heat'}
          coolOn={lockMode === 'cool'}
          kw={lockKw}
          max={max}
          tone="good"
          note={lockMode === 'idle' ? 'Gözləmə zonası: hər iki sistem dayanır.' : 'Yalnız bir rejim aktivdir; keçid kilidi toqquşmanın qarşısını alır.'}
        />
      </div>
      {related.length > 0 && (
        <p className="text-[14px] text-body">
          Bu simulyasiya analizdəki {related.length} tapıntının ehtimal olunan səbəbinə uyğundur ({related.map(shortRange).join('; ')}). Səbəb sistem telemetriyası olmadan təsdiqlənmir.
        </p>
      )}
      <Disclosure title="Əlavə parametrlər" hint="Təyin nöqtələri və gözləmə zonası (deadband)">
        <div className="space-y-5">
          <Range label="İsitmə təyin nöqtəsi" value={heatSp} display={`${num(heatSp, 1)} °C`} min={16} max={24} step={0.5} onChange={setHeatSp} />
          <Range label="Soyutma təyin nöqtəsi" value={coolSp} display={`${num(coolSp, 1)} °C`} min={18} max={28} step={0.5} onChange={setCoolSp} />
          <Range label="Gözləmə zonası (deadband)" value={db} display={`${num(db, 1)} °C`} min={1} max={6} step={0.5} onChange={setDb} />
          <p className="text-[13px] text-muted">
            Wattson nəzarəti deadband, isitmə/soyutma keçid kilidi və histerezis tətbiq edir; minimum açıq/bağlı müddət və keçid gecikməsi saxlanılır. Rütubət nəzarəti kimi istisnalar mühəndis təsdiqi ilə saxlanılır. Güc illüstrativ zona modelindən hesablanır — real BMS telemetriyası yoxdur.
          </p>
        </div>
      </Disclosure>
    </div>
  )
}

/* ================================================================== simulation 3: adaptive schedule */

const hhmm = (h: number) => `${String(Math.floor(h)).padStart(2, '0')}:${String(Math.round((h % 1) * 60)).padStart(2, '0')}`

function ScheduleSim() {
  const ts = useApp((s) => s.ts)
  const a = useApp((s) => s.analysis)
  const [date, setDate] = useState('')
  const [res, setRes] = useState<PreconditionResult | null>(null)
  useEffect(() => {
    ensureTimeseries()
  }, [])
  useEffect(() => {
    if (a && !date) setDate(a.dataset_period.start.slice(0, 10))
  }, [a])
  useEffect(() => {
    let temps: number[] = [2, 2.5, 3]
    if (ts && date) {
      const out: number[] = []
      for (let h = 3; h <= 8; h++) {
        const i = ts.ts.indexOf(`${date}T${String(h).padStart(2, '0')}:00`)
        if (i >= 0) out.push(ts.temperature[i])
      }
      if (out.length) temps = out
    }
    api.precondition(temps).then(setRes)
  }, [ts, date])

  const rows = res
    ? ([
        ['Həddən artıq erkən', res.too_early, false],
        ['Sabit cədvəl', res.fixed, false],
        ['Ağıllı (adaptiv) start', res.adaptive, true],
      ] as const)
    : []
  const H0 = 2
  const H1 = 8
  const pos = (h: number) => `${((Math.max(H0, Math.min(H1, h)) - H0) / (H1 - H0)) * 100}%`
  const cut = res && res.fixed.plant_hours > 0 ? 1 - res.adaptive.plant_hours / res.fixed.plant_hours : null

  return (
    <div className="space-y-5">
      <div className="rounded-[20px] bg-surface p-6 shadow-[var(--shadow-ds)]">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h3 className="text-[16px] font-semibold text-heading">Səhər başlanğıcı</h3>
            {res && (
              <p className="mt-0.5 text-[14px] text-body">
                {res.mode === 'heating' ? 'İsitmə' : 'Soyutma'} · xarici {num(res.outdoor_c, 1)} °C · 08:00-da hədəf {num(res.target_c, 1)} °C
              </p>
            )}
          </div>
          <label className="flex items-center gap-3 text-[14px] text-body">
            Gün
            <input
              type="date"
              className="h-10 rounded-[12px] border border-border bg-surface px-3 text-[14px] text-heading"
              value={date}
              min={a?.dataset_period.start.slice(0, 10)}
              max={a?.dataset_period.end.slice(0, 10)}
              onChange={(e) => setDate(e.target.value)}
            />
          </label>
        </div>

        {!res ? (
          <div className="py-12 text-center text-[14px] text-muted">Hesablanır…</div>
        ) : (
          <div className="mt-8">
            <div className="relative ml-[180px] h-5 text-[12px] text-muted max-sm:ml-0">
              {[2, 3, 4, 5, 6, 7, 8].map((h) => (
                <span key={h} className="num absolute -translate-x-1/2" style={{ left: pos(h) }}>
                  {String(h).padStart(2, '0')}:00
                </span>
              ))}
            </div>
            <ul className="mt-2 space-y-4">
              {rows.map(([label, r, smart]) => (
                <li key={label} className="grid items-center gap-x-4 gap-y-1 sm:grid-cols-[164px_1fr]">
                  <div>
                    <div className={`text-[14px] font-medium ${smart ? 'text-brand' : 'text-heading'}`}>{label}</div>
                    <div className="num text-[12.5px] text-muted">
                      {hhmm(r.start_hour)}-da başlayır · {num(r.plant_hours, 2)} saat
                    </div>
                  </div>
                  <div className="relative h-9 rounded-[12px] bg-page">
                    <div className="absolute inset-y-0 w-px bg-heading/20" style={{ left: pos(8) }} />
                    <motion.div
                      className={`absolute inset-y-1.5 rounded-[9px] ${smart ? 'bg-brand' : 'bg-[#CBD5CE]'}`}
                      initial={false}
                      animate={{ left: pos(r.start_hour), width: `calc(${pos(H1)} - ${pos(r.start_hour)})` }}
                      transition={{ duration: 0.4 }}
                    />
                    <span className={`absolute top-1/2 right-2 -translate-y-1/2 text-[12.5px] font-medium ${r.comfort_ok ? 'text-brand' : 'text-danger'}`} title={`08:00-da ${num(r.temp_at_open_c, 1)} °C`}>
                      {r.comfort_ok ? <Check size={16} /> : <X size={16} />}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {res && (
        <div className="grid gap-5 md:grid-cols-2">
          <div className="rounded-[20px] bg-surface p-6 shadow-[var(--shadow-ds)]">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-[16px] font-semibold text-heading">Avadanlığın iş müddəti</h3>
              <SimLabel />
            </div>
            <div className="mt-5">
              <Compare
                digits={2}
                unit="saat"
                items={[
                  { label: 'Sabit cədvəl', value: res.fixed.plant_hours, tone: 'base' },
                  { label: 'Ağıllı start', value: res.adaptive.plant_hours, tone: 'smart' },
                ]}
              />
            </div>
          </div>
          <div className="rounded-[20px] bg-surface p-6 shadow-[var(--shadow-ds)]">
            <div className="text-[13px] text-muted">Sabit cədvələ nisbətən</div>
            <div className={`ds-metric mt-1 text-[32px] ${cut !== null && cut >= 0 ? 'text-brand' : 'text-heading'}`}>
              {cut === null ? '—' : `${cut >= 0 ? '−' : '+'}${num(Math.abs(cut) * 100, 0)}%`}
            </div>
            <p className="mt-1 text-[14px] text-body">avadanlıq işi (ekvivalent saat), simulyasiya</p>
            <p className={`mt-4 flex items-center gap-2 text-[14px] ${res.adaptive.comfort_ok ? 'text-brand' : 'text-danger'}`}>
              {res.adaptive.comfort_ok ? <CheckCircle2 size={16} /> : <X size={16} />}
              08:00-da {num(res.adaptive.temp_at_open_c, 1)} °C · komfort {res.adaptive.comfort_ok ? 'təmin olunur' : 'təmin olunmur'}
            </p>
          </div>
        </div>
      )}

      {res && (
        <Disclosure title="Əlavə parametrlər" hint="Model girişləri və mənbə">
          <dl className="grid gap-4 text-[14px] sm:grid-cols-3">
            {[
              ['Başlanğıc daxili temperatur', `${num(res.initial_c, 1)} °C`],
              ['08:00 hədəfi', `${num(res.target_c, 1)} °C`],
              ['Orta xarici temperatur', `${num(res.outdoor_c, 1)} °C`],
            ].map(([k, v]) => (
              <div key={k}>
                <dt className="text-[13px] text-muted">{k}</dt>
                <dd className="num mt-0.5 font-medium text-heading">{v}</dd>
              </div>
            ))}
          </dl>
          <ul className="mt-5 divide-y divide-border text-[14px]">
            {rows.map(([label, r]) => (
              <li key={label} className="flex flex-wrap justify-between gap-2 py-2.5">
                <span className="text-heading">{label}</span>
                <span className="num text-body">
                  {hhmm(r.start_hour)} · {num(r.plant_hours, 2)} saat · 08:00-da {num(r.temp_at_open_c, 1)} °C
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-4 text-[13px] text-muted">Tarixi səhər temperaturları ilə təkrar oxutma — real hava proqnozu deyil. {res.provenance}</p>
        </Disclosure>
      )}
    </div>
  )
}

/* ================================================================== simulation picker */

const SIMS: { key: SimKey; title: string; text: string; icon: LucideIcon; art: ReactNode }[] = [
  {
    key: 'room',
    title: 'Ağıllı otaq',
    text: 'İşıq, iqlim və ventilyasiya otaqda insan olub-olmamasına görə idarə olunur.',
    icon: Lightbulb,
    art: (
      <svg viewBox="0 0 200 110" preserveAspectRatio="xMidYMid slice" className="h-full w-full">
        <rect x="0" y="0" width="200" height="110" fill="#E8F3EC" />
        <circle cx="100" cy="0" r="70" fill="#FFF3C9" />
        <path d="M88 18 h24 l-5 9 h-14z" fill="#F2C14E" />
        <rect x="62" y="70" width="76" height="12" rx="5" fill="#C9BBA6" />
        {[80, 100, 120].map((x) => (
          <g key={x}>
            <circle cx={x} cy="56" r="5" fill="#176B49" />
            <path d={`M${x - 8} 70 q 8 -14 16 0z`} fill="#176B49" opacity=".75" />
          </g>
        ))}
      </svg>
    ),
  },
  {
    key: 'thermo',
    title: 'Temperatur nəzarəti',
    text: 'İsitmə və soyutmanın eyni vaxtda işləməsinin qarşısı alınır.',
    icon: Thermometer,
    art: (
      <svg viewBox="0 0 200 110" preserveAspectRatio="xMidYMid slice" className="h-full w-full">
        <defs>
          <linearGradient id="tg" x1="0" x2="1">
            <stop offset="0" stopColor="#F6E2CC" />
            <stop offset=".5" stopColor="#EEF4EF" />
            <stop offset="1" stopColor="#D6E5F1" />
          </linearGradient>
        </defs>
        <rect width="200" height="110" fill="url(#tg)" />
        <rect x="30" y="52" width="140" height="8" rx="4" fill="#fff" />
        <rect x="82" y="52" width="36" height="8" rx="4" fill="#176B49" opacity=".35" />
        <rect x="80" y="44" width="3" height="24" rx="1.5" fill={HEAT} />
        <rect x="117" y="44" width="3" height="24" rx="1.5" fill={COOL} />
        <circle cx="100" cy="56" r="9" fill="#142E24" stroke="#fff" strokeWidth="2" />
      </svg>
    ),
  },
  {
    key: 'schedule',
    title: 'Ağıllı iş qrafiki',
    text: 'Avadanlıq səhər hava şəraitinə görə lazım olan vaxtda işə düşür.',
    icon: CalendarClock,
    art: (
      <svg viewBox="0 0 200 110" preserveAspectRatio="xMidYMid slice" className="h-full w-full">
        <rect width="200" height="110" fill="#F1F3F1" />
        {[
          [28, 140, '#CBD5CE'],
          [70, 140, '#CBD5CE'],
          [110, 140, '#176B49'],
        ].map(([x, e, c], i) => (
          <rect key={i} x={x as number} y={30 + i * 22} width={(e as number) - (x as number) + 30} height="12" rx="6" fill={c as string} />
        ))}
        <line x1="170" y1="22" x2="170" y2="92" stroke="#142E24" strokeOpacity=".25" />
      </svg>
    ),
  },
]

/* ================================================================== technical section */

const ESSENTIAL = ['Server otağı və kritik İT', 'Təhlükəsizlik sistemləri', 'Təcili işıqlandırma', 'Yanğın təhlükəsizliyi', 'Zəruri ventilyasiya', 'Tələb olunan nasoslar (donma əleyhinə)', 'Lift əlçatanlığı (ən azı biri)', 'Bina mühafizə sistemləri']
const SENSORS = [
  ['PIR', 'Ucuz; hərəkətsiz insanı görmür', 'Dəhliz, anbar'],
  ['mmWave', 'Nəfəs səviyyəsində mövcudluq; görüntü yoxdur', 'Kabinet, iclas otağı'],
  ['Anonim say sensoru', 'Yalnız say; şəxsiyyət yoxdur', 'Giriş, zal'],
  ['Bron sistemi', 'Planlı doluluq', 'İclas otaqları'],
  ['Qapı sensoru', 'Giriş/çıxış hadisəsi', 'Texniki otaqlar'],
]

function TechSection() {
  return (
    <Disclosure title="Texniki arxitektura" hint="Sensorlar, məxfilik və BMS inteqrasiya konsepsiyası">
      <div className="grid gap-5 lg:grid-cols-3">
        <div>
          <h4 className="flex items-center gap-2 text-[15px] font-semibold text-heading">
            <ShieldCheck size={16} className="text-brand" /> Kritik yüklərin qorunması
          </h4>
          <p className="mt-1 text-[13px] text-body">Optimallaşdırma bu sistemləri heç vaxt söndürmür, aşağı doluluqda belə:</p>
          <ul className="mt-3 space-y-1.5 text-[14px] text-heading">
            {ESSENTIAL.map((e) => (
              <li key={e} className="flex items-center gap-2">
                <Check size={14} className="text-brand" /> {e}
              </li>
            ))}
          </ul>
        </div>
        <div>
          <h4 className="text-[15px] font-semibold text-heading">Məxfiliyi qoruyan doluluq aşkarlanması</h4>
          <ul className="mt-3 divide-y divide-border text-[14px]">
            {SENSORS.map(([n, d, w]) => (
              <li key={n} className="py-2.5">
                <div className="font-medium text-heading">{n}</div>
                <div className="text-[13px] text-body">
                  {d} · <span className="text-muted">{w}</span>
                </div>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[13px] text-muted">Üz tanıma yoxdur, şəxsiyyət izlənmir, görüntü saxlanılmır, emal lokal aparılır. Prototipdə real kameraya qoşulma yoxdur.</p>
        </div>
        <div>
          <h4 className="text-[15px] font-semibold text-heading">BMS inteqrasiya konsepsiyası</h4>
          <svg viewBox="0 0 320 200" className="mt-3 w-full" role="img" aria-label="İnteqrasiya arxitekturası">
            {[
              [10, 10, 'Sensorlar / alt-sayğaclar'],
              [10, 80, 'BMS kontrollerləri'],
              [10, 150, 'Sayğac datası (CSV/API)'],
              [120, 80, 'Edge şlüz\nBACnet · Modbus · MQTT'],
              [225, 30, 'Wattson AI\nanaliz + AI'],
              [225, 130, 'İnsan təsdiqi\n+ audit'],
            ].map(([x, y, t]) => (
              <g key={String(t)}>
                <rect x={x as number} y={y as number} width={88} height={42} rx={10} fill="#E8F3EC" stroke="#176B49" strokeOpacity=".45" />
                {String(t)
                  .split('\n')
                  .map((line, i) => (
                    <text key={i} x={(x as number) + 44} y={(y as number) + 18 + i * 12} textAnchor="middle" fontSize={8.5} fill="#142E24">
                      {line}
                    </text>
                  ))}
              </g>
            ))}
            <g stroke="#87938B" strokeWidth={1.2} markerEnd="url(#carr)" fill="none">
              <path d="M98 31 L120 95" />
              <path d="M98 101 L120 101" />
              <path d="M98 171 L120 108" />
              <path d="M208 95 L225 55" />
              <path d="M269 72 L269 130" />
              <path d="M225 151 L208 110" strokeDasharray="4 3" />
            </g>
            <defs>
              <marker id="carr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                <path d="M0 0 L10 5 L0 10z" fill="#87938B" />
              </marker>
            </defs>
          </svg>
          <p className="mt-2 text-[13px] text-muted">Qırıq xətt: yalnız təsdiqdən sonra, autentifikasiyalı, minimum səlahiyyətli və peşəkar istismara verilmiş icra (gələcək mərhələ).</p>
          <p className="mt-2 text-[13px] text-muted">Yoxlama: tədbir tətbiq edildikdən sonra yeni dataset yükləyib eyni modeli işə salın — eyni tip tapıntı yox olmalıdır.</p>
        </div>
      </div>
    </Disclosure>
  )
}

/* ================================================================== activity log */

function ActivityLog({ audit, approver, setApprover }: { audit: AuditEntry[]; approver: string; setApprover: (v: string) => void }) {
  const a = useApp((s) => s.analysis)
  const label = (eid?: string) => {
    const e = a?.events.find((x) => x.eid === eid)
    return e ? shortRange(e) : eid
  }
  const items = audit.slice().reverse()
  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_300px]">
      <section className="rounded-[20px] bg-surface p-6 shadow-[var(--shadow-ds)]">
        <h3 className="text-[16px] font-semibold text-heading">Simulyasiya edilmiş müdaxilələr</h3>
        {items.length === 0 ? (
          <div className="grid place-items-center py-14 text-center">
            <History size={28} className="text-muted" />
            <p className="mt-3 text-[14px] text-body">Hələ qeyd yoxdur. Tövsiyələrdə təsdiq etdiyiniz tədbirlər burada görünəcək.</p>
          </div>
        ) : (
          <ol className="mt-4">
            {items.map((x, i) => (
              <li key={i} className="relative flex gap-4 pb-5 last:pb-0">
                {i < items.length - 1 && <span className="absolute top-7 bottom-0 left-[13px] w-px bg-border" />}
                <span className="grid size-7 shrink-0 place-items-center rounded-full bg-brand-soft text-brand">
                  <Check size={14} />
                </span>
                <div className="min-w-0">
                  <div className="text-[14px] font-medium text-heading">{x.action}</div>
                  <div className="mt-0.5 text-[13px] text-body">
                    {x.target && <>Tapıntı: {label(x.target)} · </>}
                    {x.approved_by ?? '—'}
                  </div>
                  <div className="num mt-0.5 text-[12.5px] text-muted">
                    {x.time.replace('T', ' ').slice(0, 16)} · {x.mode}
                  </div>
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>
      <aside className="h-fit rounded-[20px] bg-surface p-6 shadow-[var(--shadow-ds)]">
        <label className="block">
          <span className="text-[14px] font-medium text-heading">Təsdiqləyən</span>
          <input className="mt-2 h-10 w-full rounded-[12px] border border-border bg-surface px-3 text-[14px] text-heading outline-none focus:border-brand" value={approver} onChange={(e) => setApprover(e.target.value)} aria-label="Təsdiqləyən" />
        </label>
        <p className="mt-3 text-[13px] text-muted">Hər təsdiq vaxt, rejim və təsdiqləyən şəxslə qeydə alınır. Real avadanlığa əmr göndərilmir.</p>
      </aside>
    </div>
  )
}

/* ================================================================== page */

function AdviceCard({ c, onSim }: { c: (typeof CATS)[number]; onSim: (k: SimKey) => void }) {
  const Icon = c.icon
  return (
    <article className="flex flex-col rounded-[18px] border border-border bg-surface p-5">
      <div className="flex items-start gap-3.5">
        <span className="grid size-10 shrink-0 place-items-center rounded-[12px] bg-page text-body">
          <Icon size={18} strokeWidth={1.75} aria-hidden />
        </span>
        <div className="min-w-0">
          <span className="text-[12px] text-muted">Ümumi tövsiyə</span>
          <h3 className="text-[15px] leading-snug font-semibold text-heading">{c.advice}</h3>
          <p className="mt-1.5 text-[13.5px] leading-relaxed text-body">{c.adviceText}</p>
          <p className="mt-2 flex items-start gap-1.5 text-[13px] leading-relaxed text-muted">
            <ShieldCheck size={14} className="mt-0.5 shrink-0 text-brand" aria-hidden /> {c.comfort}
          </p>
        </div>
      </div>
      <div className="mt-auto flex items-center justify-between gap-3 pt-4">
        <span className="text-[12.5px] text-muted">Fayda bu datasetdən hesablanmır</span>
        {c.sim && (
          <button className="ds-btn ds-btn-secondary ds-btn-sm" onClick={() => onSim(c.sim!)}>
            Simulyasiya et
          </button>
        )}
      </div>
    </article>
  )
}

function ControlPage() {
  const a = useApp((s) => s.analysis)
  const inventory = useApp((s) => s.inventory)
  const [params] = useSearchParams()
  const [audit, setAudit] = useState<AuditEntry[]>([])
  const [approver, setApprover] = useState('Bina enerji meneceri')
  const [sim, setSim] = useState<SimKey | null>(params.get('room') ? 'room' : null)
  const [cat, setCat] = useState<Cat | 'all'>('all')
  const [openGroup, setOpenGroup] = useState<string | null>(null)
  useEffect(() => {
    if (!inventory) loadBuilding()
    api.auditList().then((r) => setAudit(r.entries)).catch(() => undefined)
  }, [])
  useEffect(() => {
    setPageState({ page: 'control', category: cat, simulation: sim })
  }, [cat, sim])

  const groups = useMemo(() => buildGroups((a?.events ?? []).filter((e) => e.selected)), [a])
  const group = groups.find((g) => g.key === openGroup) ?? null
  const thermoRelated = groups.filter((g) => g.sim === 'thermo').flatMap((g) => g.events)

  const approve = async (events: WasteEvent[]) => {
    for (const e of events)
      await api.audit({ action: 'Profilaktika siyasəti simulyasiyada təsdiqləndi', target: e.eid, detail: { policy: e.hypothesis.prevention, daypart: e.daypart }, approved_by: approver })
    setAudit((await api.auditList()).entries)
  }
  const goSim = (k: SimKey) => {
    setOpenGroup(null)
    setSim(k)
  }
  const current = SIMS.find((s) => s.key === sim)
  const shown = CATS.filter((c) => cat === 'all' || c.key === cat)
  const dataCount = (k: Cat) => groups.filter((g) => g.cat === k).length

  return (
    <div className="type-home mx-auto max-w-[1440px]">
      <header>
        <h1 className="text-[30px] leading-tight font-semibold tracking-[-0.8px] text-heading sm:text-[34px]">Ağıllı enerji idarəetməsi</h1>
        <p className="mt-2 max-w-[720px] text-[15px] leading-relaxed text-body">Tapıntılara əsaslanan tövsiyələr və onların təhlükəsiz simulyasiyası. Səbəblər ehtimaldır və sahədə təsdiqlənməlidir.</p>
        <p className="mt-4 inline-flex items-start gap-2 rounded-[14px] border border-border bg-surface px-4 py-2.5 text-[13.5px] text-body">
          <ShieldCheck size={16} className="mt-0.5 shrink-0 text-brand" /> Məsləhət xarakterlidir: real avadanlığa əmr göndərilmir, hər tədbir insan təsdiqi tələb edir və kritik sistemlər həmişə qorunur.
        </p>
      </header>

      <div className="scroll-thin mt-8 -mx-1 overflow-x-auto px-1 pb-1">
        <div className="flex min-w-max gap-2" role="group" aria-label="Tövsiyə qrupları">
          {[{ key: 'all' as const, title: 'Hamısı' }, ...CATS].map((c) => {
            const n = c.key === 'all' ? groups.length : dataCount(c.key)
            const on = cat === c.key
            return (
              <button
                key={c.key}
                aria-pressed={on}
                onClick={() => setCat(c.key)}
                className={`inline-flex h-9 items-center gap-2 rounded-full border px-4 text-[13.5px] font-medium transition-colors ${on ? 'border-brand bg-brand text-white' : 'border-border bg-surface text-body hover:text-heading'}`}
              >
                {c.title}
                {n > 0 && <span className={`num rounded-full px-1.5 text-[12px] ${on ? 'bg-white/20' : 'bg-brand-soft text-brand'}`}>{n}</span>}
              </button>
            )
          })}
        </div>
      </div>

      <div className="mt-8 space-y-10">
        {shown.map((c) => {
          const gs = groups.filter((g) => g.cat === c.key)
          return (
            <section key={c.key} aria-labelledby={`cat-${c.key}`}>
              <h2 id={`cat-${c.key}`} className="flex items-center gap-2.5 text-[18px] font-semibold text-heading">
                <c.icon size={18} className="text-brand" aria-hidden /> {c.title}
                {gs.length > 0 && <span className="text-[13px] font-normal text-muted">· {gs.length} tapıntıya əsaslanan tövsiyə</span>}
              </h2>
              <div className="mt-4 grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3">
                {gs.map((g) => (
                  <RecCard key={g.key} g={g} approved={g.events.filter((e) => audit.some((x) => x.target === e.eid)).length} onOpen={() => setOpenGroup(g.key)} onSim={goSim} />
                ))}
                <AdviceCard c={c} onSim={goSim} />
              </div>
            </section>
          )
        })}
      </div>

      <section className="mt-12" aria-labelledby="sims-h">
        <h2 id="sims-h" className="text-[18px] font-semibold text-heading">Simulyasiyalar</h2>
        <p className="mt-1 text-[14px] text-body">Tədbirlərin təsirini real avadanlığa toxunmadan sınayın. Nəticələr illüstrativdir və real qənaətə zəmanət vermir.</p>
        <div className="mt-4 grid gap-4 md:grid-cols-3">
          {SIMS.map((s) => (
            <button key={s.key} onClick={() => setSim(s.key)} className="group flex items-center gap-4 overflow-hidden rounded-[18px] border border-border bg-surface p-3 pr-5 text-left transition-colors hover:border-[#C9D6CD]">
              <div className="h-[72px] w-[104px] shrink-0 overflow-hidden rounded-[12px]">{s.art}</div>
              <div className="min-w-0">
                <h3 className="flex items-center gap-2 text-[15px] font-semibold text-heading">
                  <s.icon size={16} className="text-brand" aria-hidden /> {s.title}
                </h3>
                <p className="mt-1 line-clamp-2 text-[13px] leading-relaxed text-body">{s.text}</p>
              </div>
              <ArrowRight size={16} className="ml-auto shrink-0 text-muted transition-transform group-hover:translate-x-0.5" aria-hidden />
            </button>
          ))}
        </div>
      </section>

      <section className="mt-10 rounded-[18px] border border-border bg-surface p-5 sm:p-6" aria-labelledby="crit-h">
        <h2 id="crit-h" className="flex items-center gap-2 text-[16px] font-semibold text-heading">
          <ShieldCheck size={17} className="text-brand" aria-hidden /> Qorunan kritik sistemlər
        </h2>
        <p className="mt-1 text-[13.5px] text-body">Heç bir tövsiyə və simulyasiya bu yükləri avtomatik söndürmür, aşağı doluluqda belə.</p>
        <ul className="mt-4 flex flex-wrap gap-2">
          {ESSENTIAL.map((e) => (
            <li key={e} className="inline-flex items-center gap-1.5 rounded-full bg-brand-soft px-3 py-1.5 text-[13px] text-brand">
              <Check size={13} aria-hidden /> {e}
            </li>
          ))}
        </ul>
      </section>

      <div className="mt-6 space-y-4">
        <DsDisclosure title="Təsdiq və audit jurnalı" hint={audit.length ? `${audit.length} qeyd · hər təsdiq vaxt və şəxslə saxlanılır` : 'Simulyasiyada təsdiqlənmiş tədbirlərin tarixçəsi'} icon={History}>
          <ActivityLog audit={audit} approver={approver} setApprover={setApprover} />
        </DsDisclosure>
        <TechSection />
      </div>

      <Dialog open={!!current} onClose={() => setSim(null)} title={current?.title ?? ''} sub={current ? `${current.text} · Simulyasiya` : undefined} wide>
        {current && (
          <>
            <div className="mb-5 flex justify-end">
              <div className="ds-segmented">
                {SIMS.map((s) => (
                  <button key={s.key} className="ds-seg" aria-pressed={sim === s.key} onClick={() => setSim(s.key)}>
                    <s.icon size={14} /> {s.title}
                  </button>
                ))}
              </div>
            </div>
            {sim === 'room' && <RoomSim />}
            {sim === 'thermo' && <ThermoSim related={thermoRelated} />}
            {sim === 'schedule' && <ScheduleSim />}
          </>
        )}
      </Dialog>

      <AnimatePresence>
        {group && (
          <RecDrawer g={group} audit={audit} approver={approver} setApprover={setApprover} onApprove={approve} onSim={goSim} onClose={() => setOpenGroup(null)} />
        )}
      </AnimatePresence>
    </div>
  )
}

/** Room-level views exist only as a simulation driven by measured hours of a completed analysis. */
export default function Control() {
  return (
    <NeedsAnalysis>
      <ControlPage />
    </NeedsAnalysis>
  )
}
