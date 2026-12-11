import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { AnimatePresence, motion } from 'framer-motion'
import { Area, Bar, BarChart, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { ArrowRight, BarChart3, ChevronDown, Download, FileSpreadsheet, Table2 } from 'lucide-react'
import '@fontsource-variable/hanken-grotesk'
import { ensureTimeseries, setPageState, useApp } from '../state/store'
import { ActiveFilters, FiltersButton, MonthSelect, useFilters } from '../components/FiltersPopover'
import { applyFilters, daily, filteredKpis, isDefaultFilter, rows } from '../lib/derive'
import { MONTHS_SHORT, dateAz, num, pct, shortDate } from '../lib/format'
import type { Analysis, WasteEvent } from '../lib/types'
import { ConfidenceBar, DaypartTag, NeedsAnalysis, Spinner } from '../components/ui'
import { exportSvgPng } from '../components/charts/ChartCard'
import { EventTimeline } from '../components/charts/EventTimeline'
import { api } from '../lib/api'
import { InterpretationCard } from '../components/Interpretation'
import { FindingConfidence } from '../components/IntelligenceV2'

/* Dashboard colour roles (design system v2) */
const COL = { actual: '#176B49', expected: '#BBD4C4', excess: '#DC4545', grid: '#EEF1EE', axis: '#87938B' }
const AXIS = { fontSize: 12, fill: COL.axis, fontFamily: '"Hanken Grotesk Variable", "Inter Variable", sans-serif' }

/* ------------------------------------------------------------------ building blocks */

function Disclosure({ title, hint, children, defaultOpen = false }: { title: string; hint?: string; children: ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <section className="rounded-[20px] bg-surface shadow-[var(--shadow-ds)]">
      <button className="flex w-full items-center justify-between gap-4 px-6 py-5 text-left" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span>
          <span className="block text-[18px] font-semibold text-heading">{title}</span>
          {hint && <span className="mt-0.5 block text-[14px] text-body">{hint}</span>}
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

function KpiCard({ label, kind, value, unit, note, tone }: { label: string; kind: string; value: string; unit: string; note: ReactNode; tone?: 'danger' | 'brand' }) {
  return (
    <div className={`flex flex-col rounded-[20px] p-6 shadow-[var(--shadow-ds)] ${tone === 'brand' ? 'bg-brand-soft' : 'bg-surface'}`}>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-[15px] font-medium text-heading">{label}</span>
        <span className={`text-[13px] ${tone === 'brand' ? 'text-brand' : 'text-muted'}`}>{kind}</span>
      </div>
      <div className="mt-5 flex flex-wrap items-baseline gap-x-2">
        <span className={`ds-metric text-[34px] ${tone === 'danger' ? 'text-danger' : tone === 'brand' ? 'text-brand' : 'text-heading'}`}>{value}</span>
        <span className="text-[14px] text-body">{unit}</span>
      </div>
      <div className="mt-2 text-[14px] leading-relaxed text-body">{note}</div>
    </div>
  )
}

function Stat({ label, value, note }: { label: string; value: ReactNode; note?: string }) {
  return (
    <div className="rounded-[20px] bg-page p-5">
      <div className="text-[14px] text-body">{label}</div>
      <div className="num mt-2 text-[22px] font-semibold tracking-[-0.4px] text-heading">{value}</div>
      {note && <div className="mt-1 text-[13px] leading-snug text-muted">{note}</div>}
    </div>
  )
}

const FINDING_TITLE: Record<string, string> = {
  'iş saatları': 'İş saatlarında artıq istehlak',
  gecə: 'Gecə saatlarında artıq istehlak',
  'səhər tezdən': 'Səhər tezdən artıq istehlak',
  axşam: 'Axşam saatlarında artıq istehlak',
  'qeyri-iş günü': 'Qeyri-iş günlərində artıq istehlak',
  'bütün gün': 'Gün boyu artıq istehlak',
}

function FindingCard({ e }: { e: WasteEvent }) {
  return (
    <Link to={`/waste?ev=${e.eid}`} className="group flex flex-col rounded-[20px] bg-page p-6 transition-colors hover:bg-brand-soft/60">
      <div className="text-[17px] font-semibold text-heading">{FINDING_TITLE[e.daypart] ?? 'Artıq istehlak dövrü'}</div>
      <div className="mt-1 text-[14px] text-body">
        {dateAz(e.start)} — {dateAz(e.end)}
      </div>
      <div className="mt-5 flex flex-wrap items-baseline gap-x-2">
        <span className="ds-metric text-[28px] text-danger">{num(e.excess_kwh)}</span>
        <span className="text-[14px] text-body">kVt·saat artıq</span>
      </div>
      <span className="mt-5 inline-flex items-center gap-1 text-[14px] font-medium text-brand">
        Sübutlara bax <ArrowRight size={15} className="transition-transform group-hover:translate-x-0.5" />
      </span>
    </Link>
  )
}

/* ------------------------------------------------------------------ chart */

function ChartTip({ active, payload, label, labelFmt }: { active?: boolean; payload?: { name?: string; value?: number; color?: string; dataKey?: string }[]; label?: string; labelFmt?: (l: string) => string }) {
  if (!active || !payload?.length) return null
  return (
    <div className="rounded-[14px] border border-border bg-surface px-4 py-3 text-[13px] shadow-[var(--shadow-pop)]">
      <div className="mb-1.5 font-medium text-heading">{label && labelFmt ? labelFmt(label) : label}</div>
      {payload
        .filter((p) => typeof p.value === 'number' && !(p.dataKey === 'excess' && !p.value))
        .map((p) => (
          <div key={p.dataKey} className="flex items-center justify-between gap-6 text-body">
            <span className="flex items-center gap-2">
              <span className="size-2 rounded-full" style={{ background: p.color }} />
              {p.name}
            </span>
            <span className="num font-medium text-heading">{num(p.value!)} kVt·saat</span>
          </div>
        ))}
    </div>
  )
}

function Legend({ items }: { items: [string, string][] }) {
  return (
    <div className="flex flex-wrap gap-x-5 gap-y-1 text-[13px] text-body">
      {items.map(([l, c]) => (
        <span key={l} className="flex items-center gap-2">
          <span className="size-2.5 rounded-full" style={{ background: c }} />
          {l}
        </span>
      ))}
    </div>
  )
}

function ConsumptionChart({ a, days }: { a: Analysis; days: ReturnType<typeof daily> }) {
  const [view, setView] = useState<'month' | 'day'>('month')
  const [asTable, setAsTable] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const nav = useNavigate()
  const monthly = a.monthly.map((m) => ({ ...m, name: MONTHS_SHORT[+m.period.slice(5, 7) - 1] }))
  const table =
    view === 'month'
      ? { columns: ['Ay', 'Faktiki', 'Gözlənilən'], rows: a.monthly.map((m) => [m.label, m.actual, m.expected] as (string | number)[]) }
      : { columns: ['Tarix', 'Faktiki', 'Gözlənilən', 'Artıq', 'Temp °C'], rows: days.map((d) => [d.date, d.actual, d.expected, d.excess, d.temp] as (string | number)[]) }
  const seg = (on: boolean) => `h-9 rounded-full px-4 text-[13px] font-medium transition-colors ${on ? 'bg-surface text-heading shadow-[0_1px_3px_rgba(20,46,36,.1)]' : 'text-body hover:text-heading'}`
  const icon = 'grid size-10 place-items-center rounded-full text-body transition-colors hover:bg-page hover:text-heading'
  return (
    <section className="rounded-[20px] bg-surface p-6 shadow-[var(--shadow-ds)]" aria-labelledby="chart-title">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 id="chart-title" className="text-[22px] font-semibold tracking-[-0.4px] text-heading">
            Enerji sərfiyyatı
          </h2>
          <p className="mt-1 text-[14px] text-body">
            {view === 'month'
              ? 'Aylar üzrə ölçülmüş istehlak və modelin gözlədiyi normal səviyyə.'
              : 'Gündəlik ölçülmüş və gözlənilən istehlak. Qırmızı sütunlar seçilmiş tapıntı günlərinin artıq istehlakıdır — klikləyin, sübut açılır.'}
          </p>
        </div>
        <div className="flex items-center gap-1">
          <div className="mr-2 flex rounded-full bg-page p-1" role="group" aria-label="Görünüş">
            <button className={seg(view === 'month')} aria-pressed={view === 'month'} onClick={() => setView('month')}>
              Aylıq
            </button>
            <button className={seg(view === 'day')} aria-pressed={view === 'day'} onClick={() => setView('day')}>
              Gündəlik
            </button>
          </div>
          <button className={icon} onClick={() => setAsTable((v) => !v)} aria-pressed={asTable} title={asTable ? 'Qrafik' : 'Cədvəl'} aria-label={asTable ? 'Qrafik görünüşü' : 'Cədvəl görünüşü'}>
            {asTable ? <BarChart3 size={18} /> : <Table2 size={18} />}
          </button>
          {!asTable && (
            <button className={icon} onClick={() => exportSvgPng(box.current, view === 'month' ? 'Aylıq istehlak' : 'Gündəlik istehlak')} title="PNG kimi yüklə" aria-label="PNG kimi yüklə">
              <Download size={18} />
            </button>
          )}
        </div>
      </div>
      {!asTable && (
        <div className="mt-5">
          <Legend
            items={
              view === 'month'
                ? [
                    ['Faktiki (ölçülmüş)', COL.actual],
                    ['Gözlənilən (model)', COL.expected],
                  ]
                : [
                    ['Faktiki (ölçülmüş)', COL.actual],
                    ['Gözlənilən (model)', COL.expected],
                    ['Artıq (tapıntı)', COL.excess],
                  ]
            }
          />
        </div>
      )}
      <div ref={box} className="mt-4 h-[340px]">
        {asTable ? (
          <div className="scroll-thin h-full overflow-auto rounded-[16px] border border-border">
            <table className="tbl num">
              <thead>
                <tr>
                  {table.columns.map((c) => (
                    <th key={c}>{c}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {table.rows.map((r, i) => (
                  <tr key={i}>
                    {r.map((v, j) => (
                      <td key={j}>{typeof v === 'number' ? num(v, Math.abs(v) < 100 ? 1 : 0) : v}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : view === 'month' ? (
          <ResponsiveContainer>
            <BarChart data={monthly} margin={{ top: 8, right: 4, bottom: 0, left: 0 }} barGap={3} barCategoryGap="24%">
              <CartesianGrid stroke={COL.grid} vertical={false} />
              <XAxis dataKey="name" tick={AXIS} axisLine={false} tickLine={false} />
              <YAxis tick={AXIS} axisLine={false} tickLine={false} width={56} tickFormatter={(v) => num(v / 1000) + 'k'} />
              <Tooltip cursor={{ fill: '#F5F6F4' }} content={<ChartTip />} />
              <Bar dataKey="actual" name="Faktiki" fill={COL.actual} radius={[6, 6, 0, 0]} isAnimationActive={false} />
              <Bar dataKey="expected" name="Gözlənilən" fill={COL.expected} radius={[6, 6, 0, 0]} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        ) : (
          <ResponsiveContainer>
            <ComposedChart data={days} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
              <CartesianGrid stroke={COL.grid} vertical={false} />
              <XAxis dataKey="date" tick={AXIS} tickFormatter={shortDate} minTickGap={48} axisLine={false} tickLine={false} />
              <YAxis tick={AXIS} axisLine={false} tickLine={false} width={56} tickFormatter={(v) => num(v)} />
              <Tooltip content={<ChartTip labelFmt={(l) => dateAz(l)} />} />
              {/* linear interpolation: daily totals are drawn as measured, without smoothing */}
              <Area type="linear" dataKey="actual" name="Faktiki" stroke={COL.actual} fill={COL.actual} fillOpacity={0.07} strokeWidth={1.6} isAnimationActive={false} />
              <Line type="linear" dataKey="expected" name="Gözlənilən" stroke={COL.expected} dot={false} strokeWidth={2} isAnimationActive={false} />
              <Bar
                dataKey="excess"
                name="Artıq"
                fill={COL.excess}
                radius={[3, 3, 0, 0]}
                isAnimationActive={false}
                onClick={(d: { payload?: { event?: string } }) => d?.payload?.event && nav(`/waste?ev=${d.payload.event}`)}
                cursor="pointer"
              />
            </ComposedChart>
          </ResponsiveContainer>
        )}
      </div>
    </section>
  )
}

/* ------------------------------------------------------------------ page */

function DashboardInner() {
  const a = useApp((s) => s.analysis)!
  const ts = useApp((s) => s.ts)
  const { f: filters } = useFilters()
  const [details, setDetails] = useState(false)
  useEffect(() => {
    ensureTimeseries()
  }, [a.analysis_id])
  const all = useMemo(() => (ts ? rows(ts) : []), [ts])
  const fr = useMemo(() => applyFilters(all, filters), [all, filters])
  const k = useMemo(() => filteredKpis(fr, a, filters), [fr, a, filters])
  const days = useMemo(() => daily(fr), [fr])
  const filtered = !isDefaultFilter(filters)
  const evs = a.events.filter(
    (e) =>
      e.confidence >= filters.minConfidence &&
      (!filters.from || e.end >= filters.from) &&
      (!filters.to || e.start <= filters.to) &&
      (!filters.dayparts.length || filters.dayparts.includes(e.daypart) || e.daypart === 'bütün gün'),
  )
  const sel = evs.filter((e) => e.selected).sort((x, y) => y.excess_kwh - x.excess_kwh)
  const s = a.savings.scenarios.base
  const q = a.preprocessing_summary.status
  const period = `${dateAz(a.dataset_period.start.slice(0, 10))} — ${dateAz(a.dataset_period.end.slice(0, 10))}`
  useEffect(() => {
    setPageState({ page: 'dashboard', filters, filtered_kpis: { total_kwh: Math.round(k.total), excess_kwh: Math.round(k.excess), events: k.events } })
  }, [filters, k])

  return (
    <div className="type-home mx-auto max-w-[1440px]">
      {/* header */}
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div className="min-w-0">
          <h1 className="text-[30px] leading-tight font-semibold tracking-[-0.8px] text-heading sm:text-[34px]">Enerji icmalı</h1>
          <p className="mt-2 text-[16px] text-body">
            {period} · tarixi sayğac məlumatlarının analizi{' '}
            <button className="ml-1 inline-flex items-center gap-1 font-medium text-brand hover:text-brand-hover" aria-expanded={details} onClick={() => setDetails((v) => !v)}>
              Dataset məlumatları <ChevronDown size={15} className={`transition-transform ${details ? 'rotate-180' : ''}`} />
            </button>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <MonthSelect a={a} />
          <FiltersButton a={a} />
          <a className="ds-btn ds-btn-primary" href={api.exportUrl(a.analysis_id, 'xlsx')}>
            <FileSpreadsheet size={16} /> Excel ixracı
          </a>
        </div>
      </header>

      <AnimatePresence initial={false}>
        {details && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.2 }} className="overflow-hidden">
            <dl className="mt-6 grid gap-x-8 gap-y-4 rounded-[20px] bg-surface p-6 shadow-[var(--shadow-ds)] sm:grid-cols-2 lg:grid-cols-4">
              {(
                [
                  ['Fayl', a.dataset_name],
                  ['Dövr', period],
                  ['Mənbə', 'Tarixi məlumat — canlı sensor deyil'],
                  ['Məlumat keyfiyyəti', `${q === 'ok' ? 'problem yoxdur' : q === 'warning' ? 'xəbərdarlıqlar var' : 'xətalar var'} · ${a.quality_issues.length} qeyd`],
                  ['Analiz yaradılıb', a.created_at.slice(0, 16).replace('T', ' ')],
                  ['Analiz ID', a.analysis_id],
                  ['Model versiyası', a.model_version],
                ] as [string, string][]
              ).map(([l, v]) => (
                <div key={l} className="min-w-0">
                  <dt className="text-[13px] text-muted">{l}</dt>
                  <dd className="mt-0.5 truncate text-[14px] text-heading" title={v}>
                    {v}
                  </dd>
                </div>
              ))}
              <div className="flex items-end">
                <Link to="/data" className="inline-flex items-center gap-1 text-[14px] font-medium text-brand">
                  Keyfiyyət hesabatı <ArrowRight size={15} />
                </Link>
              </div>
            </dl>
          </motion.div>
        )}
      </AnimatePresence>

      <ActiveFilters />

      {!ts ? (
        <div className="grid place-items-center py-24">
          <Spinner label="Saatlıq məlumat yüklənir…" />
        </div>
      ) : (
        <div className="mt-8 space-y-6">
          {/* primary KPIs */}
          <div className="grid gap-4 md:grid-cols-3">
            <KpiCard
              label="Ümumi istehlak"
              kind="Ölçülmüş"
              value={num(k.total)}
              unit="kVt·saat"
              note={filtered ? `Filtrə uyğun ${num(k.hours)} saat üzrə` : `Sayğacın qeydə aldığı ${num(k.hours)} saat üzrə`}
            />
            <KpiCard
              label="Artıq istehlak"
              kind="Model qiymətləndirməsi"
              value={num(k.excess)}
              unit="kVt·saat"
              tone="danger"
              note={<>Ümumi istehlakın {pct(k.share)}-i · {k.official ? 'rəsmi tapıntılar cədvəlinin cəmi' : 'filtrə uyğun saatlar üzrə'}</>}
            />
            <KpiCard
              label="Qənaət potensialı"
              kind="Təxmini"
              value={num(s.total_annual_kwh)}
              unit="kVt·saat / il"
              tone="brand"
              note={
                <>
                  Əsas ssenari{s.total_annual_azn !== null ? ` · ${num(s.total_annual_azn)} AZN/il` : ' · tarif daxil edilməyib'}. Modelləşdirilmiş qiymətləndirmədir, zəmanət deyil.
                </>
              }
            />
          </div>
{a.reference_demo && (
            <div className="mt-3 rounded-2xl bg-[#FFF4E0] px-4 py-3 text-[13.5px] text-[#8A5A00]">
              <b>{a.reference_demo.label}</b> · Ümumi istehlak {num(a.reference_demo.total_kwh, 2)} kVt·saat · Ümumi israf {num(a.reference_demo.excess_kwh)} kVt·saat ·
              İsraf faizi {num(a.reference_demo.waste_share * 100, 2)}% · Tapıntı sayı {a.reference_demo.findings} · İsrafın maliyyə dəyəri {num(a.reference_demo.waste_cost_azn, 2)} AZN
              <div className="mt-1 text-[12.5px]">{a.reference_demo.note}</div>
            </div>
          )}
                    {a.reference_benchmark && (
            <p className="mt-2 text-[13px] text-muted">
              Referans göstəricisi (müqayisə üçün): {num(a.reference_benchmark.total_kwh)} kVt·saat, {a.reference_benchmark.findings} tapıntı · model:{' '}
              {num(a.reference_benchmark.model_kwh)} kVt·saat, {a.reference_benchmark.model_findings} tapıntı ({num(a.reference_benchmark.model_share_of_reference_pct, 1)}%).
            </p>
          )}

          <Disclosure title="Analitik detallar" hint="Gözlənilən istehlak, tapıntı sayı və etibar göstəriciləri">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Stat label="Gözlənilən normal istehlak" value={`${num(k.expected)} kVt·saat`} note="Model: hava, təqvim və insan sayına görə" />
              <Stat label="Seçilmiş tapıntılar" value={num(k.events)} note={filtered ? 'Filtrə uyğun' : 'Rəsmi cədvəldə'} />
              <Stat label="Yüksək etibarlı tapıntılar" value={num(a.kpis.high_confidence)} note="Bütün analiz üzrə · etibar evristikdir, ehtimal deyil" />
              <Stat label="Namizəd hadisələr" value={num(a.kpis.events_candidates)} note="Seçim filtrindən əvvəl" />
            </div>
          </Disclosure>

          <ConsumptionChart a={a} days={days} />

          {/* shared AI interpretation of this analysis (generated once in the pipeline) */}
          <InterpretationCard analysisId={a.analysis_id} />

          {/* main findings */}
          <section className="rounded-[20px] bg-surface p-6 shadow-[var(--shadow-ds)]" aria-labelledby="findings-title">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h2 id="findings-title" className="text-[22px] font-semibold tracking-[-0.4px] text-heading">
                  Əsas tapıntılar
                </h2>
                <p className="mt-1 text-[14px] text-body">Artıq istehlakı ən böyük olan dövrlər. Ehtimal olunan səbəblər sübut panelində təsdiqlənməli fərziyyə kimi göstərilir.</p>
              </div>
              <Link to="/waste" className="ds-btn ds-btn-secondary ds-btn-sm">
                Hamısına bax <ArrowRight size={15} />
              </Link>
            </div>
            {sel.length ? (
              <div className="mt-6 grid gap-4 md:grid-cols-3">
                {sel.slice(0, 3).map((e) => (
                  <FindingCard key={e.eid} e={e} />
                ))}
              </div>
            ) : (
              <p className="mt-6 rounded-[20px] bg-page p-6 text-[14px] text-body">Filtrlərə uyğun tapıntı yoxdur.</p>
            )}
          </section>

          {/* advanced analytics */}
          <Disclosure title="Ətraflı analitika" hint="Anomaliya zaman xətti, etibar göstəriciləri və məlumat keyfiyyəti">
            <div className="space-y-8">
              <div>
                <h3 className="text-[16px] font-semibold text-heading">Anomaliya zaman xətti</h3>
                <p className="mt-0.5 mb-4 text-[14px] text-body">Gün hissələri üzrə aşkarlanmış hadisələr. Zolağa klikləyin — sübut paneli açılır.</p>
                <EventTimeline events={evs} start={a.dataset_period.start} end={a.dataset_period.end} />
              </div>
              <div>
                <h3 className="text-[16px] font-semibold text-heading">Tapıntılar və etibar göstəriciləri</h3>
                <p className="mt-0.5 mb-3 text-[14px] text-body">Etibar 0–1 evristik göstəricidir (statistik güc, metod razılığı, miqyas, müddət), ehtimal deyil.</p>
                <ul className="divide-y divide-border">
                  {sel.slice(0, 10).map((e) => (
                    <li key={e.eid}>
                      <Link to={`/waste?ev=${e.eid}`} className="flex flex-wrap items-center justify-between gap-3 py-3 hover:bg-page/60">
                        <div className="flex min-w-0 items-center gap-3">
                          <DaypartTag part={e.daypart} />
                          <span className="text-[14px] text-heading">
                            {dateAz(e.start)} — {dateAz(e.end)}
                          </span>
                          <span className="text-[13px] text-muted">{e.eid}</span>
                        </div>
                        <div className="flex items-center gap-5">
                          <FindingConfidence analysis={a} eid={e.eid} />
                          <ConfidenceBar value={e.confidence} />
                          <span className="num w-[130px] text-right text-[14px] font-medium text-danger">{num(e.excess_kwh)} kVt·saat</span>
                        </div>
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <h3 className="text-[16px] font-semibold text-heading">Məlumat keyfiyyəti</h3>
                <p className="mt-0.5 text-[14px] text-body">
                  Status: <span className="font-medium text-heading">{q === 'ok' ? 'problem yoxdur' : q === 'warning' ? 'xəbərdarlıqlar var' : 'xətalar var'}</span> ·{' '}
                  {a.quality_issues.length} qeyd.{' '}
                  <Link to="/data" className="font-medium text-brand">
                    Tam hesabat
                  </Link>
                </p>
                {a.quality_issues.length > 0 && (
                  <ul className="mt-3 space-y-1.5 text-[14px] text-body">
                    {a.quality_issues.slice(0, 6).map((i) => (
                      <li key={i.code} className="flex gap-2">
                        <span className={`mt-[7px] size-1.5 shrink-0 rounded-full ${i.severity === 'error' ? 'bg-danger' : i.severity === 'warning' ? 'bg-warning' : 'bg-muted'}`} />
                        <span>
                          {i.message} {i.count ? <span className="text-muted">({num(i.count)})</span> : null}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </Disclosure>
        </div>
      )}
    </div>
  )
}

export default function Dashboard() {
  return (
    <NeedsAnalysis>
      <DashboardInner />
    </NeedsAnalysis>
  )
}
