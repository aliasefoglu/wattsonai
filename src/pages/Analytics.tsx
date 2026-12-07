import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Area, Bar, BarChart, Brush, CartesianGrid, ComposedChart, Line, LineChart, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis, ZAxis, Cell, ReferenceLine,
} from 'recharts'
import '@fontsource-variable/hanken-grotesk'
import { ensureTimeseries, useApp, setPageState } from '../state/store'
import { applyFilters, daily, heatHourMonth, hourProfile, rows, scatterSample } from '../lib/derive'
import { MONTHS_SHORT, dateAz, num, shortDate } from '../lib/format'
import { NeedsAnalysis, Spinner } from '../components/ui'
import { ActiveFilters, FiltersButton } from '../components/FiltersPopover'
import { AXIS2 as AXIS, ChartTip, PAL, Panel, Seg } from '../components/charts/Panel'
import { CalendarHeat, HourMonthHeat } from '../components/charts/Heatmaps'
import { EventTimeline } from '../components/charts/EventTimeline'
import { Metric } from '../components/ds'

type Tab = 'profile' | 'baseline' | 'drivers' | 'maps' | 'equipment'
type Res = 'hour' | 'day' | 'month'

const TABS: [Tab, string][] = [
  ['profile', 'İstehlak'],
  ['baseline', 'Baza xətti'],
  ['drivers', 'Asılılıqlar'],
  ['maps', 'Xəritələr'],
  ['equipment', 'Avadanlıq və qənaət'],
]

const hourLabel = (l: string) => {
  const [d, t] = l.split('T')
  return `${dateAz(d)} · ${t?.slice(0, 5) ?? ''}`
}
const BRUSH = { height: 26, stroke: PAL.actual, fill: '#F5F6F4', travellerWidth: 8 }

function Tabs({ value, onChange }: { value: Tab; onChange: (t: Tab) => void }) {
  return (
    <div className="scroll-thin -mx-1 overflow-x-auto px-1">
      <div className="flex min-w-max gap-1 border-b border-border" role="tablist" aria-label="Analitika bölmələri">
        {TABS.map(([v, l]) => {
          const on = v === value
          return (
            <button
              key={v}
              role="tab"
              aria-selected={on}
              onClick={() => onChange(v)}
              className={`relative px-4 pt-2 pb-3.5 text-[15px] font-medium transition-colors ${on ? 'text-heading' : 'text-body hover:text-heading'}`}
            >
              {l}
              {on && <span className="absolute inset-x-3 -bottom-px h-[2px] rounded-full bg-brand" />}
            </button>
          )
        })}
      </div>
    </div>
  )
}

function AnalyticsInner() {
  const a = useApp((s) => s.analysis)!
  const ts = useApp((s) => s.ts)
  const filters = useApp((s) => s.filters)
  const nav = useNavigate()
  const [tab, setTab] = useState<Tab>('profile')
  const [res, setRes] = useState<Res>('month')
  const [heatMode, setHeatMode] = useState<'actual' | 'residual'>('actual')
  useEffect(() => {
    ensureTimeseries()
  }, [a.analysis_id])
  useEffect(() => setPageState({ page: 'analytics', tab, filters }), [tab, filters])
  const all = useMemo(() => (ts ? rows(ts) : []), [ts])
  const fr = useMemo(() => applyFilters(all, filters), [all, filters])
  const days = useMemo(() => daily(fr), [fr])
  const hp = useMemo(() => hourProfile(fr), [fr])
  const heat = useMemo(() => heatHourMonth(fr, heatMode), [fr, heatMode])
  const sc = useMemo(() => scatterSample(fr.filter((r) => r.actual !== null)), [fr])
  const hourly = useMemo(
    () => fr.map((r) => ({ ts: r.ts, actual: r.actual, expected: r.model, band: [r.lower, r.upper] as [number, number], resid: r.actual !== null ? r.actual - r.expected : null, ev: r.event, temp: r.temp })),
    [fr],
  )
  const cumulative = useMemo(() => {
    let c = 0
    return days.map((d) => ({ date: d.date, cum: (c += d.excess) }))
  }, [days])
  const period = `${dateAz(a.dataset_period.start.slice(0, 10))} — ${dateAz(a.dataset_period.end.slice(0, 10))}`

  const scWork = sc.filter((r) => r.workday && r.part === 'iş saatları' && !r.event)
  const scOff = sc.filter((r) => !(r.workday && r.part === 'iş saatları') && !r.event)
  const scEv = sc.filter((r) => r.event)
  const base = a.savings.scenarios.base
  const optMonthly = a.monthly.map((m) => ({ name: MONTHS_SHORT[+m.period.slice(5, 7) - 1], actual: m.actual, period: m.period }))
  // distribute base-scenario savings to months by the excess that falls in each month
  const exByMonth = new Map<string, number>()
  for (const d of days) exByMonth.set(d.date.slice(0, 7), (exByMonth.get(d.date.slice(0, 7)) ?? 0) + d.excess)
  const totEx = [...exByMonth.values()].reduce((s, v) => s + v, 0) || 1
  const recoverable = base.items.filter((i) => i.key !== 'occupancy').reduce((s, i) => s + i.saved_kwh, 0)
  const opt = optMonthly.map((m) => ({ ...m, optimized: m.actual - (recoverable * (exByMonth.get(m.period) ?? 0)) / totEx }))
  const cv = a.validation_metadata.baseline_cv.models
  const monthly = a.monthly.map((m) => ({ ...m, name: MONTHS_SHORT[+m.period.slice(5, 7) - 1] }))
  // excess comes only from the analysis' findings (hours flagged with a finding), not from every positive residual
  const dayChart = days.map((d) => ({ ...d, band: d.excess > 0 ? ([d.actual - d.excess, d.actual] as [number, number]) : null, excessTop: d.excess > 0 ? d.actual : null }))
  const monthChart = monthly.map((m) => {
    const ex = exByMonth.get(m.period) ?? 0
    return { ...m, excess: ex, normal: Math.max(0, m.actual - ex) }
  })

  const consumption = {
    hour: {
      subtitle: `${num(fr.length)} saatlıq ölçü, azaldılmadan. Dövrü seçmək və yaxınlaşdırmaq üçün aşağıdakı sürgüdən istifadə edin.`,
      table: { columns: ['Vaxt', 'Faktiki'], rows: hourly.slice(0, 2000).map((h) => [h.ts, h.actual]) },
    },
    day: {
      subtitle: 'Gündəlik faktiki və gözlənilən istehlak; qırmızı zona aşkarlanan artıq istehlakdır.',
      table: { columns: ['Tarix', 'Faktiki', 'Gözlənilən', 'Aşkarlanan artıq'], rows: days.map((d) => [d.date, d.actual, d.expected, d.excess]) },
    },
    month: {
      subtitle: 'Aylar üzrə faktiki istehlak; qırmızı hissə aşkarlanan artıq istehlakdır.',
      table: { columns: ['Ay', 'Faktiki', 'Gözlənilən', 'Aşkarlanan artıq'], rows: a.monthly.map((m) => [m.label, m.actual, m.expected, exByMonth.get(m.period) ?? 0]) },
    },
  }[res]

  return (
    <div className="type-home mx-auto max-w-[1440px]">
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div className="min-w-0">
          <h1 className="text-[30px] leading-tight font-semibold tracking-[-0.8px] text-heading sm:text-[34px]">Enerji analitikası</h1>
          <p className="mt-2 text-[16px] text-body">{period} · aktiv datasetin saatlıq ölçüləri əsasında</p>
        </div>
        <FiltersButton a={a} showConfidence={false} />
      </header>

      <div className="mt-8 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Metric label="Ümumi istehlak" tag="Ölçülmüş" value={num(a.kpis.total_kwh)} unit="kVt·saat" note="Analiz dövrü üzrə cəmi" />
        <Metric label="Gözlənilən istehlak" tag="Model" value={num(a.kpis.expected_kwh)} unit="kVt·saat" note="Eyni şəraitdə normal istehlak" />
        <Metric label="Aşkarlanan artıq istehlak" tag="Model" tone="danger" value={num(a.kpis.excess_kwh)} unit="kVt·saat" note={`${a.kpis.events_selected} tapıntı · istehlakın ${num((a.kpis.waste_share ?? 0) * 100, 1)}%-i`} />
        <Metric label="Qənaət potensialı" tag="Əsas ssenari" tone="brand" value={num(a.kpis.annual_savings_kwh_base)} unit="kVt·saat/il" note="Model qiymətləndirməsi, zəmanət deyil" />
      </div>

      <div className="mt-8">
        <Tabs value={tab} onChange={setTab} />
      </div>
      <ActiveFilters />

      {!ts ? (
        <div className="grid place-items-center py-24">
          <Spinner label="Saatlıq məlumat yüklənir…" />
        </div>
      ) : (
        <div className="mt-6" role="tabpanel">
          {tab === 'profile' && (
            <div className="grid gap-6">
              <Panel
                title="Elektrik istehlakı"
                kind={res === 'hour' ? 'measured' : 'mixed'}
                subtitle={consumption.subtitle}
                height={380}
                table={consumption.table}
                legend={
                  res === 'hour'
                    ? undefined
                    : res === 'day'
                      ? [
                          ['Faktiki', PAL.actual, 'line'],
                          ['Gözlənilən', PAL.secondary, 'dashed'],
                          ['Aşkarlanan artıq', PAL.excess, 'line'],
                        ]
                      : [
                          ['Faktiki', PAL.actual],
                          ['Aşkarlanan artıq', PAL.excess],
                          ['Gözlənilən', PAL.secondary, 'dashed'],
                        ]
                }
                controls={
                  <Seg
                    label="Zaman addımı"
                    value={res}
                    onChange={setRes}
                    options={[
                      ['hour', 'Saatlıq'],
                      ['day', 'Gündəlik'],
                      ['month', 'Aylıq'],
                    ]}
                  />
                }
                info="Sayğacın qeydə aldığı faktiki istehlak, kVt·saat. Saatlıq qrafik bütün nöqtələri göstərir; cədvəl görünüşü ilk 2 000 saatı göstərir."
              >
                <ResponsiveContainer>
                  {res === 'hour' ? (
                    <LineChart data={hourly} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
                      <CartesianGrid stroke={PAL.grid} vertical={false} />
                      <XAxis dataKey="ts" tick={AXIS} tickFormatter={(t) => shortDate(String(t))} minTickGap={60} axisLine={false} tickLine={false} />
                      <YAxis tick={AXIS} axisLine={false} tickLine={false} width={48} tickFormatter={(v) => num(v)} />
                      <Tooltip content={<ChartTip labelFmt={hourLabel} />} />
                      <Line dataKey="actual" name="Faktiki" stroke={PAL.actual} dot={false} strokeWidth={1} isAnimationActive={false} />
                      <Brush dataKey="ts" {...BRUSH} tickFormatter={(t) => shortDate(String(t))} />
                    </LineChart>
                  ) : res === 'day' ? (
                    <ComposedChart data={dayChart} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
                      <CartesianGrid stroke={PAL.grid} vertical={false} />
                      <XAxis dataKey="date" tick={AXIS} tickFormatter={shortDate} minTickGap={48} axisLine={false} tickLine={false} />
                      <YAxis tick={AXIS} axisLine={false} tickLine={false} width={52} tickFormatter={(v) => num(v)} />
                      <Tooltip content={<ChartTip labelFmt={(l) => dateAz(l)} />} />
                      <Area dataKey="band" name="Artıq istehlak zonası" stroke="none" fill="#FCEEEE" fillOpacity={1} isAnimationActive={false} activeDot={false} />
                      <Line dataKey="expected" name="Gözlənilən" stroke={PAL.secondary} strokeDasharray="5 4" strokeWidth={1.5} dot={false} isAnimationActive={false} />
                      <Line dataKey="actual" name="Faktiki" stroke={PAL.actual} strokeWidth={1.6} dot={false} isAnimationActive={false} />
                      <Line dataKey="excessTop" name="Artıq istehlak" stroke={PAL.excess} strokeWidth={2} dot={false} connectNulls={false} isAnimationActive={false} />
                    </ComposedChart>
                  ) : (
                    <ComposedChart data={monthChart} margin={{ top: 8, right: 4, bottom: 0, left: 0 }} barCategoryGap="28%">
                      <CartesianGrid stroke={PAL.grid} vertical={false} />
                      <XAxis dataKey="name" tick={AXIS} axisLine={false} tickLine={false} />
                      <YAxis tick={AXIS} axisLine={false} tickLine={false} width={52} tickFormatter={(v) => num(v / 1000) + 'k'} />
                      <Tooltip cursor={{ fill: '#F5F6F4' }} content={<ChartTip />} />
                      <Bar dataKey="normal" name="Faktiki (artıq istisna)" stackId="m" fill={PAL.actual} isAnimationActive={false} />
                      <Bar dataKey="excess" name="Aşkarlanan artıq" stackId="m" fill={PAL.excess} radius={[6, 6, 0, 0]} isAnimationActive={false} />
                      <Line dataKey="expected" name="Gözlənilən" stroke={PAL.secondary} strokeDasharray="5 4" strokeWidth={2} dot={{ r: 2.5, fill: PAL.secondary, strokeWidth: 0 }} isAnimationActive={false} />
                    </ComposedChart>
                  )}
                </ResponsiveContainer>
              </Panel>
              <Panel
                title="Xarici temperatur"
                kind="measured"
                subtitle="Gündəlik orta, °C"
                height={200}
                table={{ columns: ['Tarix', '°C'], rows: days.map((d) => [d.date, d.temp]) }}
              >
                <ResponsiveContainer>
                  <LineChart data={days} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
                    <CartesianGrid stroke={PAL.grid} vertical={false} />
                    <XAxis dataKey="date" tick={AXIS} tickFormatter={shortDate} minTickGap={48} axisLine={false} tickLine={false} />
                    <YAxis tick={AXIS} axisLine={false} tickLine={false} width={40} unit="°" />
                    <Tooltip content={<ChartTip unit="°C" labelFmt={(l) => dateAz(l)} />} />
                    <Line dataKey="temp" name="Orta temperatur" stroke={PAL.temp} dot={false} strokeWidth={1.8} isAnimationActive={false} />
                  </LineChart>
                </ResponsiveContainer>
              </Panel>
            </div>
          )}

          {tab === 'baseline' && (
            <div className="grid gap-6">
              <Panel
                title="Faktiki və gözlənilən istehlak"
                kind="mixed"
                subtitle="Saatlıq. Zolaq baza xəttinin 95% normal diapazonudur; son 3 həftə göstərilir, sürgü ilə dəyişin."
                legend={[
                  ['Faktiki (ölçülmüş)', PAL.actual, 'line'],
                  ['Gözlənilən (model)', PAL.secondary, 'dashed'],
                  ['95% diapazon (model)', PAL.secondary, 'band'],
                ]}
                info="Diapazonun bloklu yoxlamada ölçülmüş faktiki örtüyü Metodologiya səhifəsindədir."
                height={360}
              >
                <ResponsiveContainer>
                  <ComposedChart data={hourly} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
                    <CartesianGrid stroke={PAL.grid} vertical={false} />
                    <XAxis dataKey="ts" tick={AXIS} tickFormatter={(t) => shortDate(String(t))} minTickGap={60} axisLine={false} tickLine={false} />
                    <YAxis tick={AXIS} axisLine={false} tickLine={false} width={48} tickFormatter={(v) => num(v)} />
                    <Tooltip content={<ChartTip labelFmt={hourLabel} />} />
                    <Area dataKey="band" name="95% diapazon" stroke="none" fill={PAL.secondary} fillOpacity={0.3} isAnimationActive={false} />
                    <Line dataKey="expected" name="Gözlənilən" stroke={PAL.secondary} dot={false} strokeDasharray="4 3" strokeWidth={1.3} isAnimationActive={false} />
                    <Line dataKey="actual" name="Faktiki" stroke={PAL.actual} dot={false} strokeWidth={1.1} isAnimationActive={false} />
                    <Brush dataKey="ts" {...BRUSH} startIndex={Math.max(0, hourly.length - 24 * 21)} tickFormatter={(t) => shortDate(String(t))} />
                  </ComposedChart>
                </ResponsiveContainer>
              </Panel>
              <div className="grid gap-6 xl:grid-cols-2">
                <Panel
                  title="Saatlıq qalıqlar"
                  kind="model"
                  subtitle="Faktiki − gözlənilən. Qırmızı sütunlar seçilmiş tapıntıya aid saatlardır; klikləyin, sübut açılır."
                  legend={[
                    ['Tapıntı saatı', PAL.excess],
                    ['Digər saatlar', PAL.neutral],
                  ]}
                >
                  <ResponsiveContainer>
                    <BarChart data={hourly} margin={{ top: 6, right: 4, bottom: 0, left: 0 }}>
                      <CartesianGrid stroke={PAL.grid} vertical={false} />
                      <XAxis dataKey="ts" tick={AXIS} tickFormatter={(t) => shortDate(String(t))} minTickGap={60} axisLine={false} tickLine={false} />
                      <YAxis tick={AXIS} axisLine={false} tickLine={false} width={48} tickFormatter={(v) => num(v)} />
                      <ReferenceLine y={0} stroke="#B9C3BC" />
                      <Tooltip content={<ChartTip labelFmt={hourLabel} />} />
                      <Bar dataKey="resid" name="Qalıq" isAnimationActive={false} onClick={(d: { payload?: { ev?: string } }) => d?.payload?.ev && nav(`/waste?ev=${d.payload.ev}`)}>
                        {hourly.map((h, i) => (
                          <Cell key={i} fill={h.ev ? PAL.excess : PAL.neutral} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </Panel>
                <Panel
                  title="Kumulyativ artıq istehlak"
                  kind="model"
                  subtitle="Seçilmiş tapıntılar üzrə toplanan artıq enerji."
                  table={{ columns: ['Tarix', 'Kumulyativ'], rows: cumulative.map((c) => [c.date, c.cum]) }}
                >
                  <ResponsiveContainer>
                    <ComposedChart data={cumulative} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
                      <CartesianGrid stroke={PAL.grid} vertical={false} />
                      <XAxis dataKey="date" tick={AXIS} tickFormatter={shortDate} minTickGap={48} axisLine={false} tickLine={false} />
                      <YAxis tick={AXIS} axisLine={false} tickLine={false} width={52} tickFormatter={(v) => num(v / 1000) + 'k'} />
                      <Tooltip content={<ChartTip labelFmt={(l) => dateAz(l)} />} />
                      <Area dataKey="cum" name="Kumulyativ artıq" stroke={PAL.excess} fill={PAL.excess} fillOpacity={0.1} strokeWidth={2} isAnimationActive={false} />
                    </ComposedChart>
                  </ResponsiveContainer>
                </Panel>
              </div>
            </div>
          )}

          {tab === 'drivers' && (
            <div className="grid gap-6 xl:grid-cols-2">
              <Panel
                title="Temperatur və enerji"
                kind="measured"
                subtitle="Soyuqda isitmə, istidə soyutma yükü. Tapıntı saatları qırmızıdır."
                legend={[
                  ['İş saatları', PAL.actual],
                  ['Qeyri-iş saatları', PAL.secondary],
                  ['Tapıntı saatı', PAL.excess],
                ]}
                info="Hər nöqtə bir saatdır. Çox nöqtə olduqda tapıntı saatlarının hamısı və digər saatların bərabər addımlı nümunəsi göstərilir."
                height={320}
              >
                <ResponsiveContainer>
                  <ScatterChart margin={{ top: 6, right: 8, bottom: 6, left: 0 }}>
                    <CartesianGrid stroke={PAL.grid} />
                    <XAxis type="number" dataKey="temp" name="Temperatur" unit="°C" tick={AXIS} axisLine={false} tickLine={false} />
                    <YAxis type="number" dataKey="actual" name="Enerji" tick={AXIS} axisLine={false} tickLine={false} width={48} />
                    <ZAxis range={[10, 10]} />
                    <Tooltip cursor={false} content={<ChartTip units={{ temp: '°C', actual: 'kVt·saat' }} />} />
                    <Scatter name="Qeyri-iş saatları" data={scOff} fill={PAL.secondary} isAnimationActive={false} />
                    <Scatter name="İş saatları" data={scWork} fill={PAL.actual} isAnimationActive={false} />
                    <Scatter name="Tapıntı" data={scEv} fill={PAL.excess} isAnimationActive={false} />
                  </ScatterChart>
                </ResponsiveContainer>
              </Panel>
              <Panel
                title="İnsan sayı və enerji"
                kind="measured"
                subtitle="Aşağı doluluqda yüksək istehlak qırmızı nöqtələrlə görünür."
                legend={[
                  ['Digər saatlar', PAL.actual],
                  ['Tapıntı saatı', PAL.excess],
                ]}
                height={320}
              >
                <ResponsiveContainer>
                  <ScatterChart margin={{ top: 6, right: 8, bottom: 6, left: 0 }}>
                    <CartesianGrid stroke={PAL.grid} />
                    <XAxis type="number" dataKey="occ" name="İnsan sayı" tick={AXIS} axisLine={false} tickLine={false} />
                    <YAxis type="number" dataKey="actual" name="Enerji" tick={AXIS} axisLine={false} tickLine={false} width={48} />
                    <ZAxis range={[10, 10]} />
                    <Tooltip cursor={false} content={<ChartTip units={{ occ: 'nəfər', actual: 'kVt·saat' }} />} />
                    <Scatter name="Normal" data={[...scOff, ...scWork]} fill={PAL.actual} fillOpacity={0.45} isAnimationActive={false} />
                    <Scatter name="Tapıntı" data={scEv} fill={PAL.excess} isAnimationActive={false} />
                  </ScatterChart>
                </ResponsiveContainer>
              </Panel>
              <Panel
                title="Orta gündəlik yük profili"
                kind="mixed"
                subtitle="Saat üzrə orta yük: iş günü və qeyri-iş günü."
                legend={[
                  ['İş günü', PAL.actual, 'line'],
                  ['Qeyri-iş günü', PAL.secondary, 'line'],
                  ['Gözlənilən orta (model)', PAL.temp, 'dashed'],
                ]}
                table={{ columns: ['Saat', 'İş günü', 'Qeyri-iş günü', 'Gözlənilən'], rows: hp.map((h) => [h.hour, h.work, h.nonwork, h.expected]) }}
              >
                <ResponsiveContainer>
                  <LineChart data={hp} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
                    <CartesianGrid stroke={PAL.grid} vertical={false} />
                    <XAxis dataKey="hour" tick={AXIS} axisLine={false} tickLine={false} interval={2} />
                    <YAxis tick={AXIS} axisLine={false} tickLine={false} width={48} tickFormatter={(v) => num(v)} />
                    <Tooltip content={<ChartTip unit="kVt·saat/saat" />} />
                    <Line dataKey="work" name="İş günü" stroke={PAL.actual} strokeWidth={2} dot={false} isAnimationActive={false} />
                    <Line dataKey="nonwork" name="Qeyri-iş günü" stroke={PAL.secondary} strokeWidth={2.2} dot={false} isAnimationActive={false} />
                    <Line dataKey="expected" name="Gözlənilən" stroke={PAL.secondary} strokeDasharray="4 3" strokeWidth={1.4} dot={false} isAnimationActive={false} />
                  </LineChart>
                </ResponsiveContainer>
              </Panel>
              <Panel
                title="İsitmə və soyutma tələbatı"
                kind="model"
                subtitle="İş saatlarında gözlənilən yükün temperaturdan asılılığı: sol tərəf isitmə, sağ tərəf soyutma."
              >
                <ResponsiveContainer>
                  <ScatterChart margin={{ top: 6, right: 8, bottom: 6, left: 0 }}>
                    <CartesianGrid stroke={PAL.grid} />
                    <XAxis type="number" dataKey="temp" name="Temperatur" unit="°C" tick={AXIS} axisLine={false} tickLine={false} />
                    <YAxis type="number" dataKey="model" name="Gözlənilən" tick={AXIS} axisLine={false} tickLine={false} width={48} />
                    <ZAxis range={[10, 10]} />
                    <Tooltip cursor={false} content={<ChartTip units={{ temp: '°C', model: 'kVt·saat' }} />} />
                    <Scatter name="Gözlənilən (iş saatı)" data={sc.filter((r) => r.workday && r.part === 'iş saatları')} fill={PAL.actual} fillOpacity={0.55} isAnimationActive={false} />
                  </ScatterChart>
                </ResponsiveContainer>
              </Panel>
            </div>
          )}

          {tab === 'maps' && (
            <div className="grid gap-6">
              <Panel
                title={heatMode === 'actual' ? 'Saat və ay üzrə orta yük' : 'Saat və ay üzrə orta qalıq'}
                kind={heatMode === 'actual' ? 'measured' : 'mixed'}
                subtitle={heatMode === 'actual' ? 'Açıq xana aşağı, tünd xana yüksək yükdür.' : 'Faktiki − gözlənilən: qırmızı gözləniləndən yuxarı, yaşıl aşağı, boz normal.'}
                controls={
                  <Seg
                    label="Göstərici"
                    value={heatMode}
                    onChange={setHeatMode}
                    options={[
                      ['actual', 'Yük'],
                      ['residual', 'Qalıq'],
                    ]}
                  />
                }
                height={300}
              >
                <HourMonthHeat grid={heat} mode={heatMode === 'actual' ? 'seq' : 'div'} />
              </Panel>
              <Panel title="Təqvim xəritəsi" subtitle="Hər xana bir gündür; tünd çərçivəli günlər tapıntı günləridir, klikləyin." height={150}>
                <CalendarHeat days={days} mode={heatMode} />
              </Panel>
            </div>
          )}

          {tab === 'equipment' && (
            <div className="grid gap-6 xl:grid-cols-2">
              {a.equipment ? (
                <Panel
                  title="Avadanlıq qrupları üzrə illik istehlak"
                  kind="measured"
                  subtitle="Alt-sayğac illik cəmləri."
                  info="Bu paylar konkret saatlıq anomaliyanın səbəbini sübut etmir."
                  table={{ columns: ['Qrup', 'kVt·saat', '%'], rows: a.equipment.map((e) => [e.group, e.kwh, e.share_calc_pct]) }}
                >
                  <ResponsiveContainer>
                    <BarChart data={a.equipment} layout="vertical" margin={{ top: 4, right: 30, bottom: 0, left: 8 }}>
                      <CartesianGrid stroke={PAL.grid} horizontal={false} />
                      <XAxis type="number" tick={AXIS} axisLine={false} tickLine={false} tickFormatter={(v) => num(v / 1000) + 'k'} />
                      <YAxis type="category" dataKey="group" tick={{ ...AXIS, fontSize: 12 }} width={200} axisLine={false} tickLine={false} />
                      <Tooltip cursor={{ fill: '#F5F6F4' }} content={<ChartTip />} />
                      <Bar dataKey="kwh" name="İllik" fill={PAL.actual} radius={[0, 6, 6, 0]} barSize={16} isAnimationActive={false} />
                    </BarChart>
                  </ResponsiveContainer>
                </Panel>
              ) : (
                <div className="rounded-[20px] bg-surface p-6 shadow-[var(--shadow-ds)]">
                  <h3 className="text-[18px] font-semibold text-heading">Avadanlıq qrupları</h3>
                  <p className="mt-2 text-[14px] leading-relaxed text-body">
                    Avadanlıq faylı yüklənməyib. Məlumat mərkəzində illik avadanlıq istehlakı faylını yükləyib analizi təkrarlayın.
                  </p>
                </div>
              )}
              <Panel
                title="Tədbirlər üzrə qənaət"
                kind="estimate"
                subtitle="Əsas ssenari, kVt·saat / il."
                info="Hər tapıntı yalnız bir tədbirə aid edilir, ikiqat sayma yoxdur. Qənaət modelləşdirilmiş qiymətləndirmədir, zəmanət deyil."
                table={{ columns: ['Tədbir', 'kVt·saat/il'], rows: base.items.map((i) => [i.name, i.annual_kwh]) }}
              >
                <ResponsiveContainer>
                  <BarChart data={base.items} layout="vertical" margin={{ top: 4, right: 30, bottom: 0, left: 8 }}>
                    <CartesianGrid stroke={PAL.grid} horizontal={false} />
                    <XAxis type="number" tick={AXIS} axisLine={false} tickLine={false} tickFormatter={(v) => num(v / 1000) + 'k'} />
                    <YAxis type="category" dataKey="name" tick={{ ...AXIS, fontSize: 11.5 }} width={220} axisLine={false} tickLine={false} />
                    <Tooltip cursor={{ fill: '#F5F6F4' }} content={<ChartTip unit="kVt·saat/il" />} />
                    <Bar dataKey="annual_kwh" name="İllik qənaət" fill={PAL.secondary} radius={[0, 6, 6, 0]} barSize={16} isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              </Panel>
              <Panel
                title="Optimallaşdırmadan əvvəl və sonra"
                kind="estimate"
                subtitle="Aylıq. Sonrakı dəyər faktikidən bərpa oluna bilən artıq istehlakın çıxılmasıdır."
                legend={[
                  ['Faktiki (ölçülmüş)', PAL.actual],
                  ['Optimallaşdırılmış (model)', PAL.secondary],
                ]}
                info="Əsas ssenarinin bərpa oluna bilən artıq istehlakı aylara tapıntıların düşdüyü aylar üzrə paylanıb."
                table={{ columns: ['Ay', 'Faktiki', 'Optimallaşdırılmış'], rows: opt.map((o) => [o.name, o.actual, o.optimized]) }}
              >
                <ResponsiveContainer>
                  <BarChart data={opt} margin={{ top: 6, right: 4, bottom: 0, left: 0 }} barGap={3} barCategoryGap="22%">
                    <CartesianGrid stroke={PAL.grid} vertical={false} />
                    <XAxis dataKey="name" tick={AXIS} axisLine={false} tickLine={false} />
                    <YAxis tick={AXIS} axisLine={false} tickLine={false} width={52} tickFormatter={(v) => num(v / 1000) + 'k'} />
                    <Tooltip cursor={{ fill: '#F5F6F4' }} content={<ChartTip />} />
                    <Bar dataKey="actual" name="Faktiki" fill={PAL.actual} radius={[5, 5, 0, 0]} isAnimationActive={false} />
                    <Bar dataKey="optimized" name="Optimallaşdırılmış" fill={PAL.secondary} radius={[5, 5, 0, 0]} isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              </Panel>
              <Panel
                title="Baza xətti modellərinin xətası"
                kind="model"
                subtitle="Orta mütləq xəta (MAE), kVt·saat. Aşağı dəyər daha yaxşıdır."
                info="Zaman bloklu çarpaz yoxlama, yalnız təmiz saatlar üzrə. Cədvəldə WAPE də göstərilir."
                table={{ columns: ['Model', 'MAE', 'WAPE %'], rows: Object.entries(cv).map(([k, v]) => [k, v.mae, v.wape * 100]) }}
              >
                <ResponsiveContainer>
                  <BarChart data={Object.entries(cv).map(([k, v]) => ({ name: k, mae: v.mae }))} layout="vertical" margin={{ top: 4, right: 30, bottom: 0, left: 8 }}>
                    <CartesianGrid stroke={PAL.grid} horizontal={false} />
                    <XAxis type="number" tick={AXIS} axisLine={false} tickLine={false} />
                    <YAxis type="category" dataKey="name" tick={{ ...AXIS, fontSize: 12 }} width={200} axisLine={false} tickLine={false} />
                    <Tooltip cursor={{ fill: '#F5F6F4' }} content={<ChartTip />} />
                    <Bar dataKey="mae" name="MAE" fill={PAL.actual} radius={[0, 6, 6, 0]} barSize={16} isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              </Panel>
              <section className="rounded-[20px] bg-surface p-6 shadow-[var(--shadow-ds)] xl:col-span-2">
                <h3 className="text-[18px] font-semibold tracking-[-0.3px] text-heading">Aşkarlanmış anomaliyalar</h3>
                <p className="mt-1 mb-5 text-[14px] text-body">
                  <span className="text-heading">Model hesablaması</span>
                  <span className="text-muted"> · </span>Gün hissələri üzrə zaman xətti; zolağa klikləyin, sübut açılır.
                </p>
                <EventTimeline events={a.events} start={a.dataset_period.start} end={a.dataset_period.end} />
              </section>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export default function Analytics() {
  return (
    <NeedsAnalysis>
      <AnalyticsInner />
    </NeedsAnalysis>
  )
}
