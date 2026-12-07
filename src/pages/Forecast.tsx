import { useEffect, useMemo, useState } from 'react'
import { Area, CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { AlertTriangle, CalendarDays, Gauge, Info, LineChart as LineIcon, RefreshCw, TrendingUp, Zap } from 'lucide-react'
import '@fontsource-variable/hanken-grotesk'
import { api } from '../lib/api'
import type { Forecast } from '../lib/types'
import { dateAz, num, shortDate } from '../lib/format'
import { setPageState, useApp } from '../state/store'
import { NeedsAnalysis, Spinner } from '../components/ui'
import { AXIS2 as AXIS, ChartTip, PAL, Panel, Seg } from '../components/charts/Panel'
import { Disclosure, InlineState, Metric, PageTitle } from '../components/ds'

type Res = 'hour' | 'day'

const hourLabel = (l: string) => {
  const [d, t] = l.split('T')
  return `${dateAz(d)} · ${t?.slice(0, 5) ?? ''}`
}

function useForecast(id: string) {
  const [fc, setFc] = useState<Forecast | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [n, setN] = useState(0)
  useEffect(() => {
    let live = true
    setFc(null)
    setErr(null)
    api
      .forecast(id)
      .then((r) => live && r.analysis_id === id && setFc(r))
      .catch((e: Error) => live && setErr(e.message))
    return () => {
      live = false
    }
  }, [id, n])
  return { fc, err, retry: () => setN((v) => v + 1) }
}

function ForecastInner() {
  const a = useApp((s) => s.analysis)!
  const { fc, err, retry } = useForecast(a.analysis_id)
  const [res, setRes] = useState<Res>('day')
  useEffect(() => setPageState({ page: 'forecast', resolution: res }), [res])

  const hourly = useMemo(() => {
    if (!fc?.hourly) return []
    const h = fc.hourly
    const histN = 24 * 7 // one week of measured history before the boundary
    const start = Math.max(0, h.history_ts.length - histN)
    const out: { ts: string; history: number | null; forecast: number | null; band: [number, number] | null }[] = []
    for (let i = start; i < h.history_ts.length; i++) out.push({ ts: h.history_ts[i], history: h.history[i], forecast: null, band: null })
    // connect the two lines at the boundary
    if (out.length) out[out.length - 1].forecast = out[out.length - 1].history
    h.ts.forEach((t, i) => out.push({ ts: t, history: null, forecast: h.forecast[i], band: [h.lower[i], h.upper[i]] }))
    return out
  }, [fc])

  const daily = useMemo(() => {
    if (!fc?.daily) return []
    const out: { ts: string; history: number | null; forecast: number | null; band: [number, number] | null; workday?: boolean }[] = fc.daily.history.map((d) => ({
      ts: d.date,
      history: d.kwh,
      forecast: null,
      band: null,
    }))
    if (out.length) out[out.length - 1].forecast = out[out.length - 1].history
    fc.daily.forecast.forEach((d) => out.push({ ts: d.date, history: null, forecast: d.kwh, band: [d.lower, d.upper], workday: d.workday }))
    return out
  }, [fc])

  const period = `${dateAz(a.dataset_period.start.slice(0, 10))} — ${dateAz(a.dataset_period.end.slice(0, 10))}`

  if (err)
    return (
      <div className="type-home mx-auto max-w-[1440px]">
        <PageTitle title="Enerji proqnozu" sub={period} />
        <div className="mt-8">
          <InlineState icon={AlertTriangle} tone="warning" title="Proqnoz yüklənmədi" text={err} action={<button className="ds-btn ds-btn-secondary ds-btn-sm" onClick={retry}><RefreshCw size={15} /> Yenidən cəhd et</button>} />
        </div>
      </div>
    )
  if (!fc)
    return (
      <div className="type-home mx-auto max-w-[1440px]">
        <PageTitle title="Enerji proqnozu" sub={period} />
        <div className="grid place-items-center py-28">
          <Spinner label="Proqnoz modeli hazırlanır…" />
        </div>
      </div>
    )
  if (fc.status !== 'ok' || !fc.totals || !fc.hourly)
    return (
      <div className="type-home mx-auto max-w-[1440px]">
        <PageTitle title="Enerji proqnozu" sub={period} />
        <div className="mt-8">
          <InlineState
            icon={TrendingUp}
            tone="warning"
            title="Etibarlı proqnoz üçün məlumat kifayət deyil"
            text={<>{fc.reason ?? 'Bu dataset üçün proqnoz qurula bilmədi.'} Gələcək dəyərlər uydurulmur.</>}
          />
        </div>
      </div>
    )

  const t = fc.totals
  const v = fc.validation!
  const data = res === 'hour' ? hourly : daily
  const boundary = res === 'hour' ? fc.hourly.history_ts[fc.hourly.history_ts.length - 1] : fc.daily!.history[fc.daily!.history.length - 1]?.date
  const change = t.previous_period_kwh ? (t.forecast_kwh - t.previous_period_kwh) / t.previous_period_kwh : null
  const peak = t.peak_hour.split('T')
  const tickFmt = (x: string) => (res === 'hour' ? shortDate(x.slice(0, 10)) : shortDate(x))

  return (
    <div className="type-home mx-auto max-w-[1440px]">
      <PageTitle
        title="Enerji proqnozu"
        sub={
          <>
            Növbəti {fc.horizon_days} gün · {dateAz(fc.forecast_start!.slice(0, 10))} — {dateAz(fc.forecast_end!.slice(0, 10))} · aktiv datasetin son ölçüsündən sonra
          </>
        }
      />

      <div className="mt-8">
        <Panel
          title="Ölçülmüş və proqnozlaşdırılan istehlak"
          kind="mixed"
          subtitle={res === 'hour' ? 'Son 7 günün saatlıq ölçüsü və növbəti günlərin saatlıq proqnozu.' : 'Son 4 həftənin gündəlik cəmi və növbəti günlərin gündəlik proqnozu.'}
          height={400}
          legend={[
            ['Ölçülmüş istehlak', PAL.actual, 'line'],
            ['Proqnoz', PAL.forecast, 'dashed'],
            ['80% qeyri-müəyyənlik intervalı', '#9EC3DE', 'band'],
          ]}
          controls={<Seg label="Zaman addımı" value={res} onChange={setRes} options={[['day', 'Gündəlik'], ['hour', 'Saatlıq']]} />}
          table={{
            columns: ['Tarix', 'Ölçülmüş', 'Proqnoz', 'Aşağı hədd', 'Yuxarı hədd'],
            rows: data.map((d) => [res === 'hour' ? d.ts.replace('T', ' ') : d.ts, d.history, d.history === null ? d.forecast : null, d.band?.[0] ?? null, d.band?.[1] ?? null]),
          }}
          info={
            <>
              {fc.interval}. Hava proqnozu istifadə olunmur: model yalnız ölçülmüş istehlakı və təqvimi görür. Proqnoz modeli: {fc.model?.name}.
            </>
          }
        >
          <ResponsiveContainer>
            <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
              <CartesianGrid stroke={PAL.grid} vertical={false} />
              <XAxis dataKey="ts" tick={AXIS} tickLine={false} axisLine={false} tickFormatter={tickFmt} minTickGap={36} />
              <YAxis tick={AXIS} tickLine={false} axisLine={false} width={56} tickFormatter={(x) => num(x)} />
              <Tooltip
                content={<ChartTip labelFmt={res === 'hour' ? hourLabel : (l) => dateAz(l)} />}
                cursor={{ stroke: PAL.axis, strokeDasharray: '3 3' }}
              />
              <Area dataKey="band" name="80% interval" stroke="none" fill={PAL.forecastSoft} fillOpacity={1} isAnimationActive={false} />
              <ReferenceLine x={boundary} stroke="#B9C3BD" strokeDasharray="3 4" label={{ value: 'Bu gün →', position: 'insideTopRight', fill: PAL.axis, fontSize: 12 }} />
              <Line dataKey="history" name="Ölçülmüş" stroke={PAL.actual} strokeWidth={res === 'hour' ? 1.4 : 2} dot={false} connectNulls={false} isAnimationActive={false} />
              <Line dataKey="forecast" name="Proqnoz" stroke={PAL.forecast} strokeWidth={res === 'hour' ? 1.5 : 2} strokeDasharray="6 4" dot={false} connectNulls={false} isAnimationActive={false} />
            </ComposedChart>
          </ResponsiveContainer>
        </Panel>
      </div>

      <div className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Metric
          label={`${fc.horizon_days} günlük proqnoz`}
          tag="Model qiymətləndirməsi"
          tone="forecast"
          icon={TrendingUp}
          value={num(t.forecast_kwh)}
          unit="kVt·saat"
          note={
            <>
              80% interval: <span className="num">{num(t.lower_kwh)} – {num(t.upper_kwh)}</span>
            </>
          }
        />
        <Metric label="Orta gündəlik istehlak" tag="Model qiymətləndirməsi" icon={CalendarDays} value={num(t.mean_daily_kwh)} unit="kVt·saat" note="Proqnoz dövrü üzrə gündəlik orta" />
        <Metric label="Gözlənilən pik saat" tag="Model qiymətləndirməsi" icon={Zap} value={num(t.peak_kwh)} unit="kVt·saat" note={`${dateAz(peak[0])}, ${peak[1]?.slice(0, 5)}`} />
        <Metric
          label="Əvvəlki eyni müddətlə müqayisə"
          tag="Ölçülmüş ilə"
          icon={Gauge}
          value={change === null ? '—' : `${change > 0 ? '+' : ''}${num(change * 100, 1)}%`}
          note={t.previous_period_kwh ? <>Son {fc.horizon_days} günün ölçülmüş istehlakı: <span className="num">{num(t.previous_period_kwh)}</span> kVt·saat</> : 'Müqayisə üçün ölçü yoxdur'}
        />
      </div>

      <div className="mt-6 grid gap-4 lg:grid-cols-[1.15fr_1fr]">
        <section className="rounded-[18px] border border-border bg-surface p-5 sm:p-6">
          <h2 className="flex items-center gap-2 text-[16px] font-semibold text-heading">
            <LineIcon size={17} className="text-forecast" aria-hidden /> Proqnoz nə dərəcədə etibarlıdır?
          </h2>
          <p className="mt-2 text-[14px] leading-relaxed text-body">
            Model bu binanın öz tarixçəsi üzrə {v.origins} dəfə yoxlanılıb: hər dəfə yalnız müəyyən tarixə qədərki məlumatı görüb, sonrakı {fc.horizon_days} günü proqnozlaşdırıb və nəticə faktiki ölçü ilə müqayisə edilib.
          </p>
          <dl className="mt-5 grid grid-cols-2 gap-4">
            <div className="rounded-[14px] bg-forecast-soft p-4">
              <dt className="text-[13px] text-[#2E5F84]">Orta nisbi xəta (WAPE)</dt>
              <dd className="num mt-1 text-[22px] font-semibold text-forecast sm:text-[26px]">{num((v.wape ?? 0) * 100, 1)}%</dd>
            </div>
            <div className="rounded-[14px] bg-page p-4">
              <dt className="text-[13px] text-body">Sadə modelə nisbətən</dt>
              <dd className="num mt-1 text-[22px] font-semibold text-heading sm:text-[26px]">{v.skill_vs_naive !== null ? `${num(v.skill_vs_naive * 100, 0)}% az xəta` : '—'}</dd>
            </div>
          </dl>
          <p className="mt-4 text-[13px] leading-relaxed text-muted">Bu, keçmiş məlumat üzərində yoxlamadır; gələcək dövrün dəqiqliyinə zəmanət vermir.</p>
        </section>

        <section className="rounded-[18px] border border-[#F3E2C2] bg-warning-soft p-5 sm:p-6">
          <h2 className="flex items-center gap-2 text-[16px] font-semibold text-heading">
            <Info size={17} className="text-warning" aria-hidden /> Fərziyyələr
          </h2>
          <ul className="mt-3 space-y-2.5 text-[14px] leading-relaxed text-[#5E4A26]">
            {(fc.assumptions ?? []).map((x) => (
              <li key={x} className="flex gap-2.5">
                <span className="mt-2 size-1.5 shrink-0 rounded-full bg-warning" aria-hidden />
                {x}
              </li>
            ))}
          </ul>
          {fc.assumed_nonworking_days && fc.assumed_nonworking_days.length > 0 && (
            <p className="mt-3 text-[13px] text-[#7A6339]">Qeyri-iş günü kimi qəbul edilən günlər: {fc.assumed_nonworking_days.map((d) => shortDate(d)).join(', ')}</p>
          )}
        </section>
      </div>

      <div className="mt-6">
        <Disclosure title="Texniki məlumatlar" hint="Model müqayisəsi, yoxlama metodu və versiya">
          <p className="text-[14px] leading-relaxed text-body">{v.method}</p>
          <div className="scroll-thin mt-4 overflow-x-auto rounded-[14px] border border-border">
            <table className="tbl num">
              <thead>
                <tr>
                  <th>Model</th>
                  <th>Təsvir</th>
                  <th>WAPE</th>
                  <th>MAE, kVt·saat</th>
                  <th>Yoxlama sayı</th>
                </tr>
              </thead>
              <tbody>
                {(v.models ?? []).map((m) => (
                  <tr key={m.key}>
                    <td className="font-medium whitespace-nowrap text-heading">
                      {m.name}
                      {m.key === fc.model?.key && <span className="ml-2 rounded-full bg-forecast-soft px-2 py-0.5 text-[11px] text-forecast">seçildi</span>}
                    </td>
                    <td className="min-w-[240px] text-body">{m.description}</td>
                    <td>{m.wape !== null ? `${num(m.wape * 100, 1)}%` : '—'}</td>
                    <td>{num(m.mae, 1)}</td>
                    <td>{m.origins}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <dl className="mt-4 grid gap-x-8 gap-y-2 text-[13px] text-body sm:grid-cols-2">
            <div>
              <dt className="inline text-muted">Tarixçə: </dt>
              <dd className="num inline">{fc.history_days} gün (minimum {fc.min_history_days})</dd>
            </div>
            <div>
              <dt className="inline text-muted">Hava məlumatı: </dt>
              <dd className="inline">istifadə olunmur</dd>
            </div>
            <div>
              <dt className="inline text-muted">Interval: </dt>
              <dd className="inline">{fc.interval}</dd>
            </div>
            <div>
              <dt className="inline text-muted">Versiya: </dt>
              <dd className="inline font-mono text-[12px]">{fc.version}</dd>
            </div>
          </dl>
        </Disclosure>
      </div>
    </div>
  )
}

export default function ForecastPage() {
  return (
    <NeedsAnalysis>
      <ForecastInner />
    </NeedsAnalysis>
  )
}
