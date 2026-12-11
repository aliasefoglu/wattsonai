import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { AnimatePresence, motion } from 'framer-motion'
import { Area, Bar, BarChart, CartesianGrid, ComposedChart, Line, ReferenceArea, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import {
  ArrowRight, Bot, Briefcase, CalendarX2, ChevronDown, Clock, Loader2, Moon, Sparkles, Square, Sunrise, Sunset, X, Zap, type LucideIcon,
} from 'lucide-react'
import '@fontsource-variable/hanken-grotesk'
import { ensureTimeseries, setPageState, setState, useApp } from '../state/store'
import { api, type Evidence, type FindingReportResponse } from '../lib/api'
import type { WasteEvent } from '../lib/types'
import { DAYPARTS, MONTHS_SHORT, dateAz, daysBetween, kwh, num, pct } from '../lib/format'
import { ConfidenceBar, DaypartTag, NeedsAnalysis, Spinner } from '../components/ui'
import { AXIS2 as AXIS, ChartTip, PAL, Panel, Seg } from '../components/charts/Panel'
import { FindingReportView } from '../components/chat/FindingReportView'
import { FindingConfidence, IntelligenceV2Panel, v2For } from '../components/IntelligenceV2'

const KIND: Record<string, string> = { period: 'Dövr', recurring: 'Təkrarlanan', spike: 'Qısa sıçrayış', allday: 'Bütün gün' }

/* ------------------------------------------------------------------ plain-language finding descriptions */

const ICON: Record<string, LucideIcon> = {
  'iş saatları': Briefcase,
  gecə: Moon,
  'səhər tezdən': Sunrise,
  axşam: Sunset,
  'qeyri-iş günü': CalendarX2,
  'bütün gün': Clock,
}
const WHEN: Record<string, string> = {
  'iş saatları': 'İş saatlarında',
  gecə: 'Gecə saatlarında',
  'səhər tezdən': 'Səhər tezdən',
  axşam: 'Axşam saatlarında',
  'qeyri-iş günü': 'Qeyri-iş günlərində',
  'bütün gün': 'Gün boyu',
}

/** Title from the finding's time-of-day and type only — never an equipment diagnosis. */
function findingTitle(e: WasteEvent) {
  if (e.kind === 'spike') return `${WHEN[e.daypart] ?? ''} qısa müddətli yük sıçrayışı`.trim()
  if (e.kind === 'recurring') return `${WHEN[e.daypart] ?? ''} təkrarlanan artıq istehlak`.trim()
  return `${WHEN[e.daypart] ?? 'Müəyyən dövrdə'} artıq istehlak`
}
const findingIcon = (e: WasteEvent) => (e.kind === 'spike' ? Zap : (ICON[e.daypart] ?? Clock))

/** Recurring findings affect only some days of their span: say so instead of implying continuous waste. */
function findingWhen(e: WasteEvent) {
  if (e.kind === 'recurring' || e.kind === 'allday')
    return `${num(e.days)} ${e.daypart === 'qeyri-iş günü' ? 'qeyri-iş günü' : 'gün'}, ${dateAz(e.start)} — ${dateAz(e.end)} arasında`
  return `${dateAz(e.start)} — ${dateAz(e.end)} · ${num(e.days)} təsirlənmiş gün`
}

/** The analysis' own hypothesis, first clause only, framed as unconfirmed. */
function causeSentence(e: WasteEvent) {
  const c = e.hypothesis.cause.split(';')[0].trim().replace(/\.$/, '')
  return `Ehtimal olunan səbəb: ${c.charAt(0).toLocaleLowerCase('az')}${c.slice(1)}. Sahədə təsdiqlənməlidir.`
}

/* ------------------------------------------------------------------ small building blocks */

function Disclosure({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <section className="rounded-[20px] bg-surface shadow-[var(--shadow-ds)]">
      <button className="flex w-full items-center justify-between gap-4 px-6 py-5 text-left" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span>
          <span className="block text-[18px] font-semibold text-heading">{title}</span>
          <span className="mt-0.5 block text-[14px] text-body">{hint}</span>
        </span>
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-page text-body">
          <ChevronDown size={18} className={`transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />
        </span>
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

function IncludeSwitch({ ev }: { ev: WasteEvent }) {
  const excluded = useApp((s) => s.excluded)
  const on = ev.selected && !excluded.includes(ev.eid)
  const toggle = () => setState((s) => ({ excluded: s.excluded.includes(ev.eid) ? s.excluded.filter((x) => x !== ev.eid) : [...s.excluded, ev.eid] }))
  return (
    <label className={`inline-flex items-center gap-3 ${ev.selected ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'}`} title={ev.selected ? '' : 'Zəif namizəd — standart hesabata daxil deyil'}>
      <span className="relative inline-flex">
        <input type="checkbox" role="switch" className="peer sr-only" checked={on} disabled={!ev.selected} onChange={toggle} aria-label="Hesabata daxil et" />
        <span className="h-6 w-11 rounded-full bg-border transition-colors peer-checked:bg-brand peer-focus-visible:ring-2 peer-focus-visible:ring-brand/30" />
        <span className="absolute top-0.5 left-0.5 size-5 rounded-full bg-white shadow transition-transform peer-checked:translate-x-5" />
      </span>
      <span className="text-[14px] font-medium text-heading">Hesabata daxil et</span>
    </label>
  )
}

function Stat({ label, kind, value, tone }: { label: string; kind: string; value: string; tone?: 'danger' }) {
  return (
    <div className="rounded-[16px] bg-page p-4">
      <div className="text-[13px] text-body">{label}</div>
      <div className={`num mt-1.5 text-[20px] font-semibold tracking-[-0.3px] whitespace-nowrap ${tone === 'danger' ? 'text-danger' : 'text-heading'}`}>{value}</div>
      <div className="mt-0.5 text-[12.5px] text-muted">{kind}</div>
    </div>
  )
}

function Block({ title, children, tone }: { title: string; children: ReactNode; tone?: 'soft' }) {
  return (
    <section className={`rounded-[20px] p-5 ${tone === 'soft' ? 'bg-brand-soft' : 'border border-border'}`}>
      <h3 className="text-[16px] font-semibold text-heading">{title}</h3>
      <div className="mt-2 text-[14px] leading-relaxed text-body">{children}</div>
    </section>
  )
}

/* ------------------------------------------------------------------ evidence drawer */

function EvidenceDrawer({ ev, onClose }: { ev: WasteEvent; onClose: () => void }) {
  const [data, setData] = useState<Evidence | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [ai, setAi] = useState<FindingReportResponse | null>(null)
  const [aiBusy, setAiBusy] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const ctrl = useRef<AbortController | null>(null)
  const analysisId = useApp((s) => s.analysis?.analysis_id)
  useEffect(() => {
    setData(null)
    setAi(null)
    setErr(null)
    api.evidence(ev.eid).then(setData).catch((e) => setErr(e.message))
    // show a pre-generated report instantly when the background prefetch already produced one
    if (analysisId)
      api
        .aiReports(analysisId)
        .then((r) => r.ready[ev.eid] && setAi(r.ready[ev.eid]))
        .catch(() => undefined)
  }, [ev.eid, analysisId])
  useEffect(() => {
    if (!aiBusy) return
    const t0 = Date.now()
    setElapsed(0)
    const t = window.setInterval(() => setElapsed(Math.round((Date.now() - t0) / 1000)), 1000)
    return () => window.clearInterval(t)
  }, [aiBusy])
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', k)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', k)
      document.body.style.overflow = prev
    }
  }, [onClose])
  const explain = async (refresh = false) => {
    setAiBusy(true)
    ctrl.current = new AbortController()
    try {
      setAi(await api.explain(ev.eid, ctrl.current.signal, refresh))
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setErr((e as Error).message)
    } finally {
      setAiBusy(false)
    }
  }
  const win = useMemo(() => data?.window.map((w) => ({ ...w, band: [w.lower, w.upper] as [number, number] })) ?? [], [data])
  const firstIn = win.find((w) => w.in_event)?.ts
  const lastIn = [...win].reverse().find((w) => w.in_event)?.ts
  const m = ev.methods
  const a = useApp((s) => s.analysis)!
  const v2 = v2For(a, ev.eid)
  const Icon = findingIcon(ev)
  const row = 'flex items-baseline justify-between gap-4 border-b border-border py-2.5 last:border-0'
  return (
    <motion.aside
      initial={{ x: '100%' }}
      animate={{ x: 0 }}
      exit={{ x: '100%' }}
      transition={{ type: 'tween', duration: 0.24, ease: 'easeOut' }}
      className="type-home fixed inset-y-0 right-0 z-[80] flex w-[min(860px,100vw)] flex-col bg-page shadow-[-24px_0_60px_rgba(20,46,36,0.14)]"
      role="dialog"
      aria-modal="true"
      aria-label={`Sübut: ${findingTitle(ev)}`}
    >
      <header className="border-b border-border bg-surface px-6 py-5 sm:px-8">
        <div className="flex items-start gap-4">
          <span className="grid size-11 shrink-0 place-items-center rounded-full bg-[#FCECEC] text-danger">
            <Icon size={20} />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-[22px] leading-snug font-semibold tracking-[-0.4px] text-heading">{findingTitle(ev)}</h2>
            <p className="mt-1 text-[14px] text-body">
              {findingWhen(ev)} · {daysBetween(ev.start, ev.end)} təqvim günü · {num(ev.hours)} saat
            </p>
          </div>
          <button className="grid size-10 shrink-0 place-items-center rounded-full text-body hover:bg-page hover:text-heading" onClick={onClose} aria-label="Bağla">
            <X size={20} />
          </button>
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <IncludeSwitch ev={ev} />
          <Link to={`/live?finding=${encodeURIComponent(ev.eid)}`} className="ds-btn ds-btn-secondary ds-btn-sm">
            3D simulyasiyada göstər
          </Link>
          <span className="text-[13px] text-muted">
            Sübut ID {ev.eid}
            {!ev.selected && ' · zəif namizəd, rəsmi siyahıda deyil'}
          </span>
        </div>
      </header>

      <div className="scroll-thin min-h-0 flex-1 space-y-6 overflow-y-auto px-6 py-6 sm:px-8">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
          <Stat label="Faktiki istehlak" kind="Ölçülmüş" value={kwh(ev.actual_kwh)} />
          <Stat label="Gözlənilən" kind="Model" value={kwh(ev.expected_kwh)} />
          <Stat label="Artıq istehlak" kind="Model qiymətləndirməsi" value={kwh(ev.excess_kwh)} tone="danger" />
          <Stat label="Qeyri-müəyyənlik aralığı" kind="Model, kVt·saat" value={`${num(ev.excess_low_kwh)} – ${num(ev.excess_high_kwh)}`} />
          <Stat label="Gözləniləndən artıq" kind="Model" value={pct(ev.rel_excess)} />
        </div>

        {err && <p className="rounded-[16px] bg-[#FCECEC] px-4 py-3 text-[14px] text-danger">{err}</p>}

        <Block title="Ehtimal olunan səbəb" tone="soft">
          <p>
            <span className="font-medium text-heading">Mühəndis fərziyyəsi (təsdiqlənməlidir): </span>
            {ev.hypothesis.cause}
          </p>
          <p className="mt-2">
            <span className="font-medium text-heading">Necə təsdiqləmək olar: </span>
            {ev.hypothesis.confirmation}
          </p>
          <p className="mt-2">
            <span className="font-medium text-heading">Profilaktika: </span>
            {ev.hypothesis.prevention}
          </p>
          <p className="mt-3 text-[13px] text-body">Bina səviyyəli sayğac məlumatı avadanlıq nasazlığını təsdiq etmir; səbəb sahədə yoxlanılmalıdır.</p>
        </Block>

        {!data ? (
          <div className="py-10 text-center">{err ? null : <Spinner label="Sübut məlumatı yüklənir…" />}</div>
        ) : (
          <>
            <Panel
              title="Faktiki və gözlənilən istehlak"
              kind="mixed"
              subtitle="Saatlıq, tapıntıdan əvvəl və sonra 7 gün kontekstlə. Qırmızı fon tapıntı dövrüdür."
              legend={[
                ['Faktiki (ölçülmüş)', PAL.actual, 'line'],
                ['Gözlənilən (model)', '#6FA287', 'dashed'],
                ['95% normal diapazon (model)', PAL.secondary, 'band'],
              ]}
              table={{ columns: ['Vaxt', 'Faktiki', 'Gözlənilən', 'Temp', 'İnsan', 'Hadisədə'], rows: win.map((w) => [w.ts, w.actual, w.expected, w.temperature, w.occupancy, w.in_event ? 'bəli' : '']) }}
              height={280}
            >
              <ResponsiveContainer>
                <ComposedChart data={win} margin={{ top: 6, right: 6, bottom: 0, left: 0 }}>
                  <CartesianGrid stroke={PAL.grid} vertical={false} />
                  <XAxis dataKey="ts" tick={AXIS} tickFormatter={(t) => dateAz(String(t).slice(0, 10)).replace(/ \d{4}$/, '')} minTickGap={60} axisLine={false} tickLine={false} />
                  <YAxis tick={AXIS} axisLine={false} tickLine={false} width={46} tickFormatter={(v) => num(v)} />
                  <Tooltip content={<ChartTip labelFmt={(l) => `${dateAz(l.slice(0, 10))} · ${l.slice(11, 16)}`} />} />
                  {firstIn && lastIn && <ReferenceArea x1={firstIn} x2={lastIn} fill={PAL.excess} fillOpacity={0.06} />}
                  <Area dataKey="band" name="95% diapazon" stroke="none" fill={PAL.secondary} fillOpacity={0.3} isAnimationActive={false} />
                  <Line dataKey="expected" name="Gözlənilən" stroke="#6FA287" strokeDasharray="4 3" dot={false} strokeWidth={1.4} isAnimationActive={false} />
                  <Line dataKey="actual" name="Faktiki" stroke={PAL.actual} dot={false} strokeWidth={1.4} isAnimationActive={false} />
                </ComposedChart>
              </ResponsiveContainer>
            </Panel>
            <Panel
              title="Tapıntı saatlarında orta yük"
              kind="mixed"
              subtitle="Günün hər saatı üçün faktiki və gözlənilən orta, yalnız tapıntıya aid saatlar üzrə."
              legend={[
                ['Faktiki (ölçülmüş)', PAL.actual],
                ['Gözlənilən (model)', PAL.secondary],
              ]}
              table={{ columns: ['Saat', 'Faktiki', 'Gözlənilən'], rows: data.hourly_profile.map((h) => [h.hour, h.actual, h.expected]) }}
              height={240}
            >
              <ResponsiveContainer>
                <BarChart data={data.hourly_profile} margin={{ top: 6, right: 4, bottom: 0, left: 0 }} barGap={2}>
                  <CartesianGrid stroke={PAL.grid} vertical={false} />
                  <XAxis dataKey="hour" tick={AXIS} axisLine={false} tickLine={false} tickFormatter={(h) => `${h}:00`} />
                  <YAxis tick={AXIS} axisLine={false} tickLine={false} width={42} tickFormatter={(v) => num(v)} />
                  <Tooltip cursor={{ fill: '#F5F6F4' }} content={<ChartTip unit="kVt·saat/saat" labelFmt={(l) => `${l}:00`} />} />
                  <Bar dataKey="actual" name="Faktiki" fill={PAL.actual} radius={[4, 4, 0, 0]} isAnimationActive={false} />
                  <Bar dataKey="expected" name="Gözlənilən" fill={PAL.secondary} radius={[4, 4, 0, 0]} isAnimationActive={false} />
                </BarChart>
              </ResponsiveContainer>
            </Panel>
          </>
        )}

        <div className="grid gap-4 md:grid-cols-2">
          <Block title="Ölçülmüş sübut">
            Faktiki orta yük {num(ev.context.mean_actual_kwh_h, 1)} kVt·saat/saat, eyni şəraitdə gözlənilən {num(ev.context.mean_expected_kwh_h, 1)} kVt·saat/saat; orta xarici
            temperatur {num(ev.context.mean_temp_c, 1)} °C.
          </Block>
          <Block title="Statistik nəticə">
            {v2 ? `${v2.confidence.summary} ` : ''}Alternativ baza xətlərinin hər birinin nəticəsi aşağıda ayrıca göstərilib (seqment gücü z = {num(ev.z, 1)}).
            {v2 && <span className="mt-2 block"><FindingConfidence analysis={a} eid={ev.eid} /></span>}
            {ev.hypothesis.inference.length ? ' ' + ev.hypothesis.inference.join(' ') : ''}
          </Block>
        </div>

        <section className="rounded-[20px] bg-surface p-6 shadow-[var(--shadow-ds)]">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <h3 className="text-[16px] font-semibold text-heading">Etibar göstəricisi</h3>
            <span className="num text-[22px] font-semibold text-heading">{num(ev.confidence, 2)}</span>
          </div>
          <p className="mt-2 text-[14px] leading-relaxed text-body">
            0–1 aralığında evristik göstəricidir: statistik güc, metodların razılığı, artıq istehlakın miqyası və müddəti birləşdirilir. Ehtimal deyil — 1,00 dəyəri
            səbəbin təsdiqləndiyini və ya tam əminliyi bildirmir, yalnız metodların bu tapıntıda güclü razılaşdığını göstərir. Ölçülmüş örtük və yoxlama nəticələri
            Metodologiya səhifəsindədir.
          </p>
        </section>

        <div className="grid gap-4 lg:grid-cols-2">
          <section className="rounded-[20px] bg-surface p-6 shadow-[var(--shadow-ds)]">
            <h3 className="text-[16px] font-semibold text-heading">Aşkarlama metodları</h3>
            <p className="mt-1 text-[13px] text-muted">Hər metod üzrə təxmini artıq istehlak</p>
            <div className="mt-3 text-[14px]">
              {Object.entries(m.baselines).map(([k, v]) => (
                <div key={k} className={row}>
                  <span className="text-body">{k === 'hgb' ? 'HGB baza xətti' : k === 'huber' ? 'Huber reqressiya' : k === 'profile' ? 'Kontekstual median profil' : k}</span>
                  <span className="num font-medium whitespace-nowrap text-heading">{kwh(v)}</span>
                </div>
              ))}
              {m.knn_excess_kwh !== null && (
                <div className={row}>
                  <span className="text-body">Oxşar saat müqayisəsi (kNN, {m.knn_comparables_per_hour} müqayisə/saat)</span>
                  <span className="num font-medium whitespace-nowrap text-heading">{kwh(m.knn_excess_kwh)}</span>
                </div>
              )}
              <div className={row}>
                <span className="text-body">Etibar (V2, sübut əsaslı)</span>
                <FindingConfidence analysis={a} eid={ev.eid} />
              </div>
              <div className={row}>
                <span className="text-body">CUSUM / seqment gücü (z)</span>
                <span className="num font-medium text-heading">{num(ev.z, 1)}</span>
              </div>
              <div className={row}>
                <span className="text-body">Isolation Forest (köməkçi): yüksək bal payı</span>
                <span className="num font-medium text-heading">{pct(m.isolation_forest_share, 0)}</span>
              </div>
              <div className={row}>
                <span className="text-body">Trend (qalıq, kVt·saat/gün)</span>
                <span className="num font-medium text-heading">{num(m.trend_slope_kwh_per_day, 2)}</span>
              </div>
            </div>
            {m.rule && <p className="mt-3 text-[13px] text-body">Qayda: {m.rule}</p>}
            {m.allday_rule && <p className="mt-2 text-[13px] text-body">{m.allday_rule}</p>}
          </section>
          <section className="rounded-[20px] bg-surface p-6 shadow-[var(--shadow-ds)]">
            <h3 className="text-[16px] font-semibold text-heading">Kontekst</h3>
            <p className="mt-1 text-[13px] text-muted">Ölçülmüş şərait, tapıntı saatları üzrə</p>
            <div className="mt-3 text-[14px]">
              {(
                [
                  ['Orta xarici temperatur', `${num(ev.context.mean_temp_c, 1)} °C (${num(ev.context.min_temp_c, 1)} … ${num(ev.context.max_temp_c, 1)})`],
                  ['Orta insan sayı', ev.context.mean_occupancy !== null ? num(ev.context.mean_occupancy) : '—'],
                  ['İş günü payı', pct(ev.context.workday_share, 0)],
                  ['Faktiki / saat', `${num(ev.context.mean_actual_kwh_h, 1)} kVt·saat`],
                  ['Gözlənilən / saat', `${num(ev.context.mean_expected_kwh_h, 1)} kVt·saat`],
                  ['Günün saatları', ev.context.hours_of_day.map((h) => `${h}:00`).join(', ')],
                  ['Növ', KIND[ev.kind]],
                ] as [string, string][]
              ).map(([l, v]) => (
                <div key={l} className={row}>
                  <span className="text-body">{l}</span>
                  <span className="num text-right font-medium text-heading">{v}</span>
                </div>
              ))}
            </div>
          </section>
        </div>

        <section className="rounded-[20px] bg-surface p-6 shadow-[var(--shadow-ds)]">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="flex items-center gap-2 text-[16px] font-semibold text-heading">
              <Bot size={18} className="text-brand" /> Qənaətçinin mühəndis hesabatı
            </h3>
            {aiBusy ? (
              <button className="ds-btn ds-btn-secondary ds-btn-sm" onClick={() => ctrl.current?.abort()}>
                <Square size={12} /> Dayandır
              </button>
            ) : (
              <button className="ds-btn ds-btn-primary ds-btn-sm" onClick={() => explain(!!ai && ai.source === 'qwen')}>
                <Sparkles size={14} /> {ai?.source === 'qwen' ? 'Yenidən yarat' : 'Hesabat yarat'}
              </button>
            )}
          </div>
          {aiBusy && (
            <p className="mt-3 flex items-center gap-2 text-[14px] text-body">
              <Loader2 size={15} className="animate-spin" /> Lokal model (CPU) hesabat hazırlayır · {elapsed} san. Adətən 1–3 dəqiqə çəkir.
            </p>
          )}
          {!ai && !aiBusy && (
            <p className="mt-2 text-[14px] leading-relaxed text-body">
              Yalnız yuxarıdakı yoxlanılmış rəqəmlərdən istifadə edərək problem, səbəb fərziyyələri, təcili, qısa və uzun müddətli tədbirlər və yoxlama addımlarını hazırlayır.
            </p>
          )}
          {ai && (
            <div className="mt-3">
              <FindingReportView res={ai} />
            </div>
          )}
        </section>

        <section className="rounded-[20px] bg-surface p-6 shadow-[var(--shadow-ds)]">
          <h3 className="text-[16px] font-semibold text-heading">Mənbə məlumatı</h3>
          <p className="mt-2 text-[14px] leading-relaxed text-body">{ev.evidence_short}</p>
          {data && (
            <p className="mt-2 text-[13px] text-muted">
              Sübut ID {ev.eid} · {num(data.row_count)} mənbə sətri · analiz {data.analysis_id} · dataset {data.dataset_fingerprint}
            </p>
          )}
          {data && (
            <details className="mt-4">
              <summary className="cursor-pointer text-[14px] font-medium text-brand">
                Mənbə sətirlərinə bax (ilk {data.rows.length} / {num(data.row_count)})
              </summary>
              <div className="scroll-thin mt-3 max-h-[280px] overflow-auto rounded-[14px] border border-border">
                <table className="tbl num">
                  <thead>
                    <tr>
                      <th>Sətir #</th>
                      <th>Vaxt</th>
                      <th>Faktiki</th>
                      <th>Gözlənilən</th>
                      <th>Fərq</th>
                      <th>Temp</th>
                      <th>İnsan</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.rows.map((r) => (
                      <tr key={r.row}>
                        <td>{r.row + 1}</td>
                        <td>{r.ts.replace('T', ' ')}</td>
                        <td>{num(r.actual, 2)}</td>
                        <td>{num(r.expected, 2)}</td>
                        <td>{num(r.actual - r.expected, 2)}</td>
                        <td>{num(r.temperature, 1)}</td>
                        <td>{r.occupancy ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
        </section>
      </div>
    </motion.aside>
  )
}

/* ------------------------------------------------------------------ timeline (recurring findings drawn per affected day) */

function WasteTimeline({ events, start, end, onPick }: { events: WasteEvent[]; start: string; end: string; onPick: (eid: string) => void }) {
  const ts = useApp((s) => s.ts)
  useEffect(() => {
    ensureTimeseries()
  }, [])
  // affected calendar days per finding, from the hour-level event flags of the analysis
  const daysOf = useMemo(() => {
    const m = new Map<string, Set<string>>()
    if (!ts) return m
    ts.event.forEach((eid, i) => {
      if (!eid) return
      let s = m.get(eid)
      if (!s) m.set(eid, (s = new Set()))
      s.add(ts.ts[i].slice(0, 10))
    })
    return m
  }, [ts])
  const t0 = new Date(start.slice(0, 10)).getTime()
  const t1 = new Date(end.slice(0, 10)).getTime() + 86400000
  const span = t1 - t0
  const x = (d: string) => ((new Date(d).getTime() - t0) / span) * 100
  const dayW = (86400000 / span) * 100
  const lanes = DAYPARTS.filter((p) => events.some((e) => e.daypart === p))
  const months: { label: string; left: number }[] = []
  const d = new Date(t0)
  d.setDate(1)
  while (d.getTime() < t1) {
    if (d.getTime() >= t0) months.push({ label: MONTHS_SHORT[d.getMonth()], left: ((d.getTime() - t0) / span) * 100 })
    d.setMonth(d.getMonth() + 1)
  }
  if (!lanes.length) return <p className="py-8 text-center text-[14px] text-body">Bu siyahıda tapıntı yoxdur.</p>
  return (
    <div className="scroll-thin overflow-x-auto">
      <div className="min-w-[720px]">
        <div className="relative ml-[140px] h-6 border-b border-border">
          {months.map((m) => (
            <span key={m.left} className="absolute top-0 text-[12px] text-muted" style={{ left: `${m.left}%` }}>
              {m.label}
            </span>
          ))}
        </div>
        {lanes.map((lane) => (
          <div key={lane} className="flex items-center border-b border-border/70 last:border-0">
            <div className="w-[140px] shrink-0 py-3 pr-3 text-[13px] font-medium text-heading first-letter:uppercase">{lane}</div>
            <div className="relative h-10 flex-1">
              {months.map((m) => (
                <span key={m.left} className="absolute inset-y-0 w-px bg-border/70" style={{ left: `${m.left}%` }} />
              ))}
              {events
                .filter((e) => e.daypart === lane)
                .map((e) => {
                  const label = `${findingTitle(e)} · ${findingWhen(e)} · ${kwh(e.excess_kwh)}`
                  const style = { background: PAL.excess, opacity: e.selected ? 0.85 : 0.35 }
                  const days = daysOf.get(e.eid)
                  // recurring / all-day findings: one mark per affected day, so a year-long span is not shown as continuous waste
                  if ((e.kind === 'recurring' || e.kind === 'allday') && days?.size)
                    return (
                      <button key={e.eid} onClick={() => onPick(e.eid)} title={label} aria-label={label} className="absolute inset-y-2 left-0 right-0 hover:brightness-110">
                        {[...days].map((day) => (
                          <span key={day} className="absolute inset-y-0 rounded-[2px]" style={{ ...style, left: `${x(day)}%`, width: `max(2px, ${dayW * 0.7}%)` }} />
                        ))}
                      </button>
                    )
                  const l = x(e.start)
                  const w = Math.max(x(new Date(new Date(e.end).getTime() + 86400000).toISOString().slice(0, 10)) - l, 0.5)
                  return (
                    <button
                      key={e.eid}
                      onClick={() => onPick(e.eid)}
                      title={label}
                      aria-label={label}
                      className="absolute inset-y-2 rounded-[6px] transition hover:brightness-110 focus-visible:outline-2"
                      style={{
                        ...style,
                        left: `${l}%`,
                        width: `${w}%`,
                        minWidth: 6,
                        backgroundImage: e.selected ? undefined : 'repeating-linear-gradient(45deg, rgba(255,255,255,.6) 0 3px, transparent 3px 6px)',
                      }}
                    />
                  )
                })}
            </div>
          </div>
        ))}
        <p className="mt-3 text-[13px] text-body">
          Dolğun zolaq — hesabat üçün seçilmiş tapıntı; ştrixli və ya açıq — zəif namizəd. Təkrarlanan tapıntılar yalnız təsirlənmiş günlərdə göstərilir. Klikləyin: sübut açılır.
        </p>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ finding card */

function FindingCard({ e, onOpen }: { e: WasteEvent; onOpen: () => void }) {
  const excluded = useApp((s) => s.excluded)
  const Icon = findingIcon(e)
  const status = !e.selected ? 'Zəif namizəd' : excluded.includes(e.eid) ? 'Hesabata daxil deyil' : null
  return (
    <article className="grid gap-5 rounded-[20px] bg-surface p-6 shadow-[var(--shadow-ds)] md:grid-cols-[auto_1fr_auto_auto] md:items-center md:gap-6">
      <span className="grid size-12 place-items-center rounded-full bg-[#FCECEC] text-danger">
        <Icon size={21} />
      </span>
      <div className="min-w-0">
        <h3 className="text-[18px] font-semibold tracking-[-0.2px] text-heading">{findingTitle(e)}</h3>
        <p className="mt-1 text-[14px] text-body">
          {findingWhen(e)}
          {status && <span className="text-muted"> · {status}</span>}
        </p>
        <p className="mt-2.5 max-w-[640px] text-[14px] leading-relaxed text-body">{causeSentence(e)}</p>
      </div>
      <div className="md:text-right">
        <div className="ds-metric text-[30px] text-danger">{num(e.excess_kwh)}</div>
        <div className="text-[13px] text-body">kVt·saat artıq</div>
      </div>
      <button className="ds-btn ds-btn-secondary justify-self-start whitespace-nowrap" onClick={onOpen}>
        Ətraflı araşdır <ArrowRight size={16} />
      </button>
    </article>
  )
}

/* ------------------------------------------------------------------ page */

function WasteInner() {
  const a = useApp((s) => s.analysis)!
  const excluded = useApp((s) => s.excluded)
  const [params, setParams] = useSearchParams()
  const [view, setView] = useState<'selected' | 'all'>('selected')
  const [sort, setSort] = useState<'excess' | 'date'>('excess')
  const [showAll, setShowAll] = useState(false)
  const evId = params.get('ev')
  const ev = a.events.find((e) => e.eid === evId) ?? null
  const list = (view === 'selected' ? a.events.filter((e) => e.selected) : a.events).slice().sort((x, y) => x.start.localeCompare(y.start))
  const cards = sort === 'excess' ? list.slice().sort((x, y) => y.excess_kwh - x.excess_kwh) : list
  useEffect(() => {
    setState({ selectedEvent: evId })
    setPageState({ page: 'waste', selected_event: evId })
  }, [evId])
  const pick = (eid: string) => setParams({ ev: eid })
  const close = () => setParams({})
  const toggle = (eid: string) => setState((s) => ({ excluded: s.excluded.includes(eid) ? s.excluded.filter((x) => x !== eid) : [...s.excluded, eid] }))
  const included = a.events.filter((e) => e.selected && !excluded.includes(e.eid))
  const total = included.reduce((s, e) => s + e.excess_kwh, 0)

  return (
    <div className="type-home mx-auto max-w-[1440px]">
      <header>
        <h1 className="text-[30px] leading-tight font-semibold tracking-[-0.8px] text-heading sm:text-[34px]">Enerji israfının aşkarlanması</h1>
        <p className="mt-2 max-w-[720px] text-[16px] leading-relaxed text-body">
          Binanın gözləniləndən çox enerji sərf etdiyi dövrlər. Hər tapıntı ölçülmüş məlumatın model ilə müqayisəsinə əsaslanır; ehtimal olunan səbəblər sahədə təsdiqlənməlidir.
        </p>
      </header>

      <div className="mt-8 grid gap-4 sm:grid-cols-2">
        <div className="rounded-[20px] bg-surface p-6 shadow-[var(--shadow-ds)]">
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-[15px] font-medium text-heading">Təxmini artıq istehlak</span>
            <span className="text-[13px] text-muted">Model qiymətləndirməsi</span>
          </div>
          <div className="mt-4 flex flex-wrap items-baseline gap-x-2">
            <span className="ds-metric text-[34px] text-danger">{num(total)}</span>
            <span className="text-[14px] text-body">kVt·saat</span>
          </div>
          <p className="mt-1.5 text-[14px] text-body">Hesabata daxil edilmiş tapıntılar üzrə cəm</p>
        </div>
        <div className="rounded-[20px] bg-surface p-6 shadow-[var(--shadow-ds)]">
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-[15px] font-medium text-heading">Seçilmiş tapıntılar</span>
            <span className="text-[13px] text-muted">Hesabata daxil</span>
          </div>
          <div className="mt-4 flex flex-wrap items-baseline gap-x-2">
            <span className="ds-metric text-[34px] text-heading">{num(included.length)}</span>
          </div>
          <p className="mt-1.5 text-[14px] text-body">
            {num(a.kpis.events_candidates)} namizəd arasından, {num(a.kpis.events_selected)} rəsmi siyahıda
          </p>
        </div>
      </div>

      <section className="mt-10" aria-labelledby="findings-title">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 id="findings-title" className="text-[24px] font-semibold tracking-[-0.5px] text-heading">
              Tapıntılar
            </h2>
            <p className="mt-1 text-[14px] text-body">{num(cards.length)} tapıntı</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Seg
              label="Siyahı"
              value={view}
              onChange={(v) => (setView(v), setShowAll(false))}
              options={[
                ['selected', 'Rəsmi siyahı'],
                ['all', 'Bütün namizədlər'],
              ]}
            />
            <Seg
              label="Sıralama"
              value={sort}
              onChange={setSort}
              options={[
                ['excess', 'Ən böyük'],
                ['date', 'Tarix üzrə'],
              ]}
            />
          </div>
        </div>
        <div className="mt-5 space-y-4">
          {(showAll ? cards : cards.slice(0, 3)).map((e) => (
            <FindingCard key={e.eid} e={e} onOpen={() => pick(e.eid)} />
          ))}
          {cards.length === 0 && <p className="rounded-[20px] bg-surface p-6 text-[14px] text-body">Bu siyahıda tapıntı yoxdur.</p>}
        </div>
        {cards.length > 3 && (
          <div className="mt-5 flex justify-center">
            <button className="ds-btn ds-btn-secondary" onClick={() => setShowAll((v) => !v)} aria-expanded={showAll}>
              {showAll ? 'Daha az göstər' : `Daha çox göstər (${cards.length - 3})`}
              <ChevronDown size={16} className={`transition-transform ${showAll ? 'rotate-180' : ''}`} />
            </button>
          </div>
        )}
      </section>

      <div className="mt-10 space-y-6">
{a.reference_demo && (
          <div className="rounded-2xl bg-[#FFF4E0] px-4 py-3 text-[13.5px] text-[#8A5A00]">
            <b>{a.reference_demo.label}</b> · Ümumi istehlak {num(a.reference_demo.total_kwh, 2)} kVt·saat · Ümumi israf {num(a.reference_demo.excess_kwh)} kVt·saat ·
            İsraf faizi {num(a.reference_demo.waste_share * 100, 2)}% · Tapıntı sayı {a.reference_demo.findings} · İsrafın maliyyə dəyəri {num(a.reference_demo.waste_cost_azn, 2)} AZN
            <div className="mt-1 text-[12.5px]">{a.reference_demo.note}</div>
          </div>
        )}
        <IntelligenceV2Panel analysis={a} />
        <Disclosure title="Zaman xətti" hint="Tapıntıların il ərzində yerləşməsi, gün hissələri üzrə">
          <WasteTimeline events={list} start={a.dataset_period.start} end={a.dataset_period.end} onPick={pick} />
        </Disclosure>
        <Disclosure title="Texniki cədvəl" hint="Bütün sahələr: sübut ID, aralıq, etibar, metodlar və fərziyyə. Hesabata daxil etmə burada da dəyişdirilə bilər">
          <div className="scroll-thin -mx-6 overflow-x-auto">
            <table className="tbl num">
              <thead>
                <tr>
                  <th>Hesabata</th>
                  <th>Sübut ID</th>
                  <th>Başlanğıc</th>
                  <th>Son</th>
                  <th>Günün hissəsi</th>
                  <th>Növ</th>
                  <th className="text-right">Artıq, kVt·saat</th>
                  <th className="text-right">Aralıq</th>
                  <th className="text-right">+%</th>
                  <th>Etibar</th>
                  <th>Etibar (V2)</th>
                  <th>Fərziyyə</th>
                </tr>
              </thead>
              <tbody>
                {list.map((e) => (
                  <tr key={e.eid} className={`cursor-pointer ${e.eid === evId ? 'bg-brand-soft/60' : ''}`} onClick={() => pick(e.eid)}>
                    <td onClick={(x) => x.stopPropagation()}>
                      <input
                        type="checkbox"
                        aria-label={`${e.eid} hesabata daxil et`}
                        checked={e.selected && !excluded.includes(e.eid)}
                        disabled={!e.selected}
                        title={e.selected ? '' : 'Zəif namizəd — standart hesabata daxil deyil'}
                        onChange={() => toggle(e.eid)}
                      />
                    </td>
                    <td className="whitespace-nowrap">{e.eid}</td>
                    <td className="whitespace-nowrap">{e.start}</td>
                    <td className="whitespace-nowrap">{e.end}</td>
                    <td>
                      <DaypartTag part={e.daypart} />
                    </td>
                    <td>{KIND[e.kind]}</td>
                    <td className="text-right font-semibold text-danger">{num(e.excess_kwh)}</td>
                    <td className="text-right whitespace-nowrap text-body">
                      {num(e.excess_low_kwh)}–{num(e.excess_high_kwh)}
                    </td>
                    <td className="text-right">{e.rel_excess !== null ? num(e.rel_excess * 100, 0) : '—'}</td>
                    <td>
                      <ConfidenceBar value={e.confidence} />
                    </td>
                    <td>
                      <FindingConfidence analysis={a} eid={e.eid} />
                    </td>
                    <td className="max-w-[340px] text-body">{e.hypothesis.cause}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Disclosure>
      </div>

      <AnimatePresence>
        {ev && (
          <>
            <motion.div
              key="scrim"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 z-[79] bg-heading/25"
              onClick={close}
              aria-hidden
            />
            <EvidenceDrawer key={ev.eid} ev={ev} onClose={close} />
          </>
        )}
      </AnimatePresence>
    </div>
  )
}

export default function Waste() {
  return (
    <NeedsAnalysis>
      <WasteInner />
    </NeedsAnalysis>
  )
}
