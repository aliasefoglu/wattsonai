import { Fragment, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronDown, Download, Play, RefreshCw } from 'lucide-react'
import { req } from '../lib/api'
import { dateAz, num } from '../lib/format'
import { useApp } from '../state/store'
import { Card, Kpi, Notice, PageHeader, Prov, Spinner } from '../components/ui'
import { RequireAnalysis } from '../components/AnalysisState'

interface EngFinding {
  id: string
  start: string
  end: string
  band: string
  kind: string
  days: number
  hours: string
  waste_kwh: number
  waste_azn: number
  savings_kwh: number
  savings_azn: number
  cause: string
  evidence: string
  equipment: string
  type: string
  mechanism: string
  mean_T: number
  actual_kwh_h: number
  theoretical_kwh_h: number
  rel_excess: number
  daily: { date: string; waste_kwh: number }[]
  wattson_overlap: string[]
}
interface EngResult {
  analysis_id: string
  method_version: string
  tariff_azn_per_kwh: number
  period: { start: string; end: string }
  data: { hours_total: number; hours_used: number; missing_kwh: number; missing_occupancy: number; missing_temperature: number }
  totals: { actual_kwh: number; theoretical_kwh: number; minimum_kwh: number; waste_kwh: number; waste_pct: number; savings_kwh: number; savings_pct: number; waste_azn: number; savings_azn: number; clean_days: number; candidates: number; official: number }
  findings: EngFinding[]
  monthly: { name: string; season: string; mean_T: number; actual_kwh: number; theoretical_kwh: number; waste_kwh: number; savings_kwh: number; savings_azn: number; waste_pct: number | null }[]
  temperature_model: { base_load: { Th: number; Tc: number; a: number; b_heat: number; c_cool: number }; per_person: { Th: number; Tc: number; a: number; b_heat: number; c_cool: number }; k: number; by_temperature: { range: string; base_kwh_h: number; theoretical_per_person: number; minimum_per_person: number; body_effect: number }[] }
  indicators: {
    annual_kwh: number
    annualised: boolean
    eui_kwh_m2: number | null
    area_m2: number | null
    benchmark_elec_kwh_m2: number
    eui_vs_benchmark_pct: number | null
    benchmark_note: string
    occupant_heat: { sensible_w: number; latent_w: number; total_w: number; mean_work_people: number; thermal_kw_work_hours: number; cooling_electric_kw_equiv: number; note: string }
    ventilation: { l_s_person: number; l_s_m2: number; design_people: number; people_basis?: string; people_hours?: number; area_m2?: number | null; people_l_s?: number; area_l_s?: number | null; required_l_s: number | null; note: string }
    efficiency: { cop_reference: number; heating_slope_kwh_per_c_person: number; cooling_slope_kwh_per_c_person: number; base_heating_slope_kwh_per_c: number; base_cooling_slope_kwh_per_c: number; note: string }
  }
  nonwork_accounting?: {
    days: number; complete_days: number; incomplete_days: number; total_eligible_excess_kwh: number; ordinary_level_kwh: number | null; sigma_kwh: number | null
    sigma_method: string | null; episodes_available: boolean; year_round_kwh: number | null; year_round_id: string | null; episodes_kwh: number; episode_ids: string[]
    balanced: boolean; imbalance_kwh?: number; recoverable_share: number; rule: string
  } | null
  comparison: { wattson_findings: number; engineering_findings: number; wattson_excess_kwh: number; engineering_waste_kwh: number; overlap_days: number; wattson_days: number; engineering_days: number; jaccard: number | null; note: string } | null
  assumptions: { topic: string; text: string }[]
  audit: { topic: string; before: string; fix: string }[]
  references: { id: string; title: string; publisher: string; edition: string; category: string; parameter: string; value: string; used_for: string; status_label: string; url: string | null }[]
  reference_label?: string
  reference_source?: string
}
type Status = { status: 'none' } | { status: 'running'; elapsed_s: number } | { status: 'error'; error: string } | { status: 'done'; result: EngResult }

const azn = (x: number) => `${x.toLocaleString('az-AZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} AZN`
const period = (a: string, b: string) => (a === b ? dateAz(a) : `${dateAz(a)} — ${dateAz(b)}`)

function Findings({ rows, refIds = false }: { rows: EngFinding[]; refIds?: boolean }) {
  const [open, setOpen] = useState<string | null>(null)
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[880px] text-[12.5px]">
        <thead>
          <tr className="border-b border-line text-left text-[11.5px] text-slate">
            <th className="py-2 pr-2">№</th>
            <th className="pr-2">Dövr</th>
            <th className="pr-2">Günün hissəsi</th>
            <th className="pr-2 text-right">Artıq, kVt·saat</th>
            <th className="pr-2">Ehtimal olunan səbəb</th>
            <th className="pr-2 text-right">Qənaət, kVt·saat</th>
            <th className="pr-2 text-right">Qənaət, AZN</th>
            <th className="pr-2">{refIds ? 'ID' : 'Wattson ilə'}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((f) => (
            <Fragment key={f.id}>
              <tr className="border-b border-line/70 align-top">
                <td className="py-2 pr-2 font-mono text-[11.5px] whitespace-nowrap">{f.id}</td>
                <td className="pr-2 whitespace-nowrap">{period(f.start, f.end)}</td>
                <td className="pr-2">{f.band}<div className="text-[11px] text-slate-2">{f.hours}</div></td>
                <td className="num pr-2 text-right font-semibold">{num(f.waste_kwh)}</td>
                <td className="pr-2">{f.cause}<div className="text-[11px] text-slate-2">{f.type} · {f.equipment}</div></td>
                <td className="num pr-2 text-right">{num(f.savings_kwh)}</td>
                <td className="num pr-2 text-right">{azn(f.savings_azn)}</td>
                <td className="pr-2 text-[11px]">{f.wattson_overlap.length ? f.wattson_overlap.join(', ') : <span className="text-slate-2">üst-üstə düşmür</span>}</td>
                <td>
                  <button className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11.5px] text-brand hover:bg-brand-soft" onClick={() => setOpen(open === f.id ? null : f.id)} aria-expanded={open === f.id}>
                    Sübut <ChevronDown size={12} className={open === f.id ? 'rotate-180' : ''} />
                  </button>
                </td>
              </tr>
              {open === f.id && (
                <tr className="border-b border-line/70 bg-[#FAFBFC]">
                  <td colSpan={9} className="px-3 py-3">
                    <p className="text-[12.5px] leading-relaxed text-ink">{f.evidence}</p>
                    <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-[12px] sm:grid-cols-4">
                      <dt className="text-slate">Faktiki orta</dt><dd className="num">{num(f.actual_kwh_h, 1)} kVt·saat/saat</dd>
                      <dt className="text-slate">Teorik orta</dt><dd className="num">{num(f.theoretical_kwh_h, 1)} kVt·saat/saat</dd>
                      <dt className="text-slate">Orta temp.</dt><dd className="num">{num(f.mean_T, 1)} °C</dd>
                      <dt className="text-slate">Nisbi artıq</dt><dd className="num">{num(f.rel_excess * 100, 1)}%</dd>
                      <dt className="text-slate">Həll mexanizmi</dt><dd>{f.mechanism}</dd>
                      <dt className="text-slate">İsrafın dəyəri</dt><dd className="num">{azn(f.waste_azn)}</dd>
                    </dl>
                    <div className="mt-2 flex flex-wrap gap-1">
                      {f.daily.map((d) => (
                        <span key={d.date} className="rounded-md bg-surface px-1.5 py-0.5 font-mono text-[10.5px] text-slate ring-1 ring-line">
                          {d.date.slice(5)}: {num(d.waste_kwh)}
                        </span>
                      ))}
                    </div>
                    <div className="mt-2">
                      <Link to={`/live?at=${f.start}T${/^\d\d:\d\d/.test(f.hours) ? f.hours.slice(0, 5) : '12:00'}&scenario=replay`} className="text-[12px] font-medium text-brand hover:underline">
                        3D simulyasiyada göstər (tarixi təkrar)
                      </Link>
                    </div>
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function EngineeringInner() {
  const a = useApp((s) => s.analysis)!
  const tariff = useApp((s) => s.tariff?.azn_per_kwh)
  const [st, setSt] = useState<Status | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const aid = a.analysis_id
  const load = async () => {
    try {
      setSt(await req<Status>(`/engineering/${aid}`))
    } catch (e) {
      setErr((e as Error).message)
    }
  }
  useEffect(() => {
    setSt(null)
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aid, tariff])
  useEffect(() => {
    if (st?.status !== 'running') return
    const t = window.setTimeout(load, 3000)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [st])
  const run = async () => {
    setErr(null)
    try {
      await req(`/engineering/run`, { method: 'POST', json: { analysis_id: aid } })
      setSt({ status: 'running', elapsed_s: 0 })
    } catch (e) {
      setErr((e as Error).message)
    }
  }
  const r = st?.status === 'done' ? st.result : null
  const ref = r?.reference_label ? r : null
  const mp = ref ? undefined : ('model' as const)
  const refTag = <span className="text-[11.5px] text-slate-2">{ref?.reference_label}</span>
  return (
    <>
      <PageHeader
        eyebrow="Analitika · Mühəndislik analizi"
        title="Müstəqil mühəndislik analizi"
        intro="Wattson AI əsas modelindən ayrı metodologiya: temperaturdan asılı sabit yük, change-point temperatur modeli, adam başına normallaşdırılmış referans, ayrıca aşkarlama və qənaət. Eyni yüklənmiş datasetdən yalnız oxuyur; əsas analizin nəticələrini dəyişmir."
        actions={
          <div className="flex flex-wrap gap-2">
            {r && (
              <a className="btn" href={`/api/engineering/${aid}/export.xlsx`}>
                <Download size={15} /> Excel ixracı
              </a>
            )}
            {!ref && (
              <button className="btn btn-primary" onClick={run} disabled={st?.status === 'running'}>
                {r ? <RefreshCw size={15} /> : <Play size={15} />} {r ? 'Yenidən hesabla' : 'Mühəndislik analizini başlat'}
              </button>
            )}
          </div>
        }
        badges={ref ? refTag : <Prov kind="model" />}
      />
      {err && <Notice tone="error">{err}</Notice>}
      {!st && <Spinner label="Yüklənir…" />}
      {st?.status === 'none' && (
        <Card>
          <p className="text-[14px] text-slate">Bu dataset üçün mühəndislik analizi hələ icra olunmayıb. Təxminən 1–3 dəqiqə çəkir və fonda işləyir.</p>
        </Card>
      )}
      {st?.status === 'running' && (
        <Card>
          <Spinner label={`Mühəndislik modeli öyrənilir (iterativ change-point reqressiyası)… ${st.elapsed_s} s`} />
        </Card>
      )}
      {st?.status === 'error' && <Notice tone="error">Mühəndislik analizi alınmadı: {st.error}</Notice>}
      {r && (
        <div className="space-y-5">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Kpi label={ref ? 'İsraf' : 'İsraf (müstəqil model)'} value={num(r.totals.waste_kwh)} unit="kVt·saat" sub={`${num(r.totals.waste_pct, 2)}% · ${azn(r.totals.waste_azn)}`} prov={mp} />
            <Kpi label="Qənaət olunmalı" value={num(r.totals.savings_kwh)} unit="kVt·saat" sub={`${azn(r.totals.savings_azn)} · tarif ${r.tariff_azn_per_kwh} AZN/kVt·saat`} prov={mp} tone="good" />
            <Kpi label="Rəsmi tapıntılar" value={`${r.totals.official}`} sub={ref ? ref.reference_label : `${r.totals.candidates} namizəddən · limit 25`} prov={mp} />
            <Kpi
              label="Enerji intensivliyi"
              value={r.indicators.eui_kwh_m2 != null ? num(r.indicators.eui_kwh_m2, ref ? 2 : 1) : '—'}
              unit="kVt·saat/m²·il"
              sub={r.indicators.eui_vs_benchmark_pct != null ? `${ref ? `Sahə ${num(r.indicators.area_m2 ?? 0)} m² · ` : ''}CIBSE TM46 elektrik benchmark-ının ${num(r.indicators.eui_vs_benchmark_pct, 0)}%-i (95)` : 'Sahə məlum deyil'}
              prov={mp}
            />
          </div>
          <Card title={`Rəsmi tapıntılar (${r.findings.length} / ən çox 25)`} subtitle={`${period(r.period.start, r.period.end)} · istifadə olunan saatlar ${num(r.data.hours_used)} / ${num(r.data.hours_total)}`} pad={false}>
            <div className="px-4 py-2">{r.findings.length ? <Findings rows={r.findings} refIds={!!ref} /> : <p className="py-4 text-[13px] text-slate">Müstəqil model əhəmiyyətli israf dövrü tapmadı.</p>}</div>
          </Card>
          {r.nonwork_accounting && (
            <Card title="Qeyri-iş günləri: enerji bölgüsü" subtitle="Hər kVt·saatın bir sahibi var: epizodlar yalnız adi səviyyədən yuxarı hissəni, il boyu tapıntı qalanını sayır" actions={<Prov kind="model" />}>
              <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 text-[12.5px]">
                <dt className="text-slate">Qeyri-iş günlərinin ümumi artığı ({r.nonwork_accounting.days} gün, {r.nonwork_accounting.complete_days} tam)</dt><dd className="num font-semibold">{num(r.nonwork_accounting.total_eligible_excess_kwh)} kVt·saat</dd>
                <dt className="text-slate">İl boyu tapıntı {r.nonwork_accounting.year_round_id ?? ''}</dt><dd className="num">{r.nonwork_accounting.year_round_kwh != null ? `${num(r.nonwork_accounting.year_round_kwh)} kVt·saat` : '—'}</dd>
                <dt className="text-slate">Epizodlar {r.nonwork_accounting.episode_ids.join(', ')}</dt><dd className="num">{num(r.nonwork_accounting.episodes_kwh)} kVt·saat</dd>
                <dt className="text-slate">Adi qeyri-iş günü artığı (median) / səs-küy σ</dt><dd className="num">{r.nonwork_accounting.ordinary_level_kwh != null ? num(r.nonwork_accounting.ordinary_level_kwh, 1) : '—'} / {r.nonwork_accounting.sigma_kwh != null ? num(r.nonwork_accounting.sigma_kwh, 1) : '—'} kVt·saat/gün</dd>
                <dt className="text-slate">Balans yoxlaması</dt><dd>{r.nonwork_accounting.balanced ? 'Uyğundur' : r.nonwork_accounting.year_round_id ? `Uyğunsuzluq ${num(r.nonwork_accounting.imbalance_kwh ?? 0, 1)} kVt·saat` : 'İl boyu tapıntı yoxdur'}</dd>
              </dl>
              <p className="mt-3 text-[11.5px] text-slate">{r.nonwork_accounting.rule}{r.nonwork_accounting.episodes_available ? '' : ' Bu dataset üçün σ etibarlı hesablana bilmədi — epizod aşkarlanması əlçatan deyil.'}</p>
            </Card>
          )}
          {r.comparison && (
            <Card title="Wattson AI modeli ilə müqayisə" subtitle="İki müstəqil metodologiya — nəticələr bir-birinə uyğunlaşdırılmır">
              <div className="grid gap-3 sm:grid-cols-3">
                <Kpi label="Wattson AI: tapıntı / artıq" value={`${r.comparison.wattson_findings}`} sub={`${num(r.comparison.wattson_excess_kwh)} kVt·saat`} prov="model" />
                <Kpi label="Mühəndislik: tapıntı / israf" value={`${r.comparison.engineering_findings}`} sub={`${num(r.comparison.engineering_waste_kwh)} kVt·saat`} prov="model" />
                <Kpi label="Üst-üstə düşən günlər" value={`${r.comparison.overlap_days}`} sub={`Wattson ${r.comparison.wattson_days} gün · mühəndislik ${r.comparison.engineering_days} gün · Jaccard ${r.comparison.jaccard != null ? num(r.comparison.jaccard, 2) : '—'}`} prov="model" />
              </div>
              <p className="mt-3 text-[12.5px] text-slate">{r.comparison.note}</p>
            </Card>
          )}
          <div className="grid gap-5 xl:grid-cols-2">
            <Card title="Mühəndislik göstəriciləri" actions={<Prov kind="assumption" />}>
              <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 text-[12.5px]">
                <dt className="text-slate">İllik istehlak{r.indicators.annualised ? ' (illikləşdirilmiş)' : ''}</dt><dd className="num font-semibold">{num(r.indicators.annual_kwh)} kVt·saat</dd>
                <dt className="text-slate">İnsan istiliyi (həssas + gizli)</dt><dd className="num">{num(r.indicators.occupant_heat.sensible_w, 1)} + {num(r.indicators.occupant_heat.latent_w, 1)} = {num(r.indicators.occupant_heat.total_w, 1)} Vt/nəfər</dd>
                <dt className="text-slate">İş saatlarında orta insan sayı</dt><dd className="num">{num(r.indicators.occupant_heat.mean_work_people)}</dd>
                <dt className="text-slate">İnsanlardan istilik yükü</dt><dd className="num">{num(r.indicators.occupant_heat.thermal_kw_work_hours, 1)} kW (istilik)</dd>
                <dt className="text-slate">Soyutmada elektrik ekvivalenti (COP {r.indicators.efficiency.cop_reference})</dt><dd className="num">{num(r.indicators.occupant_heat.cooling_electric_kw_equiv, 1)} kW</dd>
                <dt className="text-slate">İstinad xarici hava sərfi (sadələşdirilmiş, ASHRAE 62.1 ofis dəyərləri)</dt><dd className="num font-semibold">{r.indicators.ventilation.required_l_s != null ? `${num(r.indicators.ventilation.required_l_s)} L/s` : '—'}</dd>
                <dt className="pl-3 text-[11.5px] text-slate-2">
                  = {r.indicators.ventilation.l_s_person} L/s × {num(r.indicators.ventilation.design_people, 1)} nəfər + {r.indicators.ventilation.l_s_m2} L/s·m² × {r.indicators.ventilation.area_m2 != null ? num(r.indicators.ventilation.area_m2) : num(r.indicators.area_m2 ?? 0)} m²
                  {r.indicators.ventilation.people_l_s != null && ` = ${num(r.indicators.ventilation.people_l_s)} + ${num(r.indicators.ventilation.area_l_s ?? 0)}`}
                  {r.indicators.ventilation.people_basis && <div>İnsan sayı: {r.indicators.ventilation.people_basis}{r.indicators.ventilation.people_hours ? ` (${num(r.indicators.ventilation.people_hours)} saat)` : ''}</div>}
                </dt><dd />
                <dt className="text-slate">İsitmə meyli (adam başına)</dt><dd className="num">{num(r.indicators.efficiency.heating_slope_kwh_per_c_person, 4)} kVt·saat/°C</dd>
                <dt className="text-slate">Soyutma meyli (adam başına)</dt><dd className="num">{num(r.indicators.efficiency.cooling_slope_kwh_per_c_person, 4)} kVt·saat/°C</dd>
                <dt className="text-slate">Sabit yük meylləri (isitmə / soyutma)</dt><dd className="num">{num(r.indicators.efficiency.base_heating_slope_kwh_per_c, 2)} / {num(r.indicators.efficiency.base_cooling_slope_kwh_per_c, 2)} kVt·saat/°C</dd>
              </dl>
              <ul className="mt-3 list-disc space-y-1 pl-5 text-[11.5px] text-slate">
                <li>{r.indicators.benchmark_note}</li>
                <li>{r.indicators.occupant_heat.note}</li>
                <li>{r.indicators.ventilation.note}</li>
                <li>{r.indicators.efficiency.note}</li>
              </ul>
            </Card>
            <Card title="Temperatur modeli (change-point)" actions={<Prov kind="model" />}>
              <p className="text-[12.5px] text-slate">
                Sabit yük: isitmə nöqtəsi {num(r.temperature_model.base_load.Th, 2)} °C, soyutma nöqtəsi {num(r.temperature_model.base_load.Tc, 2)} °C. Adam başına referans: Th{' '}
                {num(r.temperature_model.per_person.Th, 2)} °C, Tc {num(r.temperature_model.per_person.Tc, 2)} °C, səviyyə əmsalı k = {num(r.temperature_model.k, 3)}.
              </p>
              <div className="mt-2 max-h-[300px] overflow-y-auto">
                <table className="w-full text-[12px]">
                  <thead className="sticky top-0 bg-surface">
                    <tr className="border-b border-line text-left text-slate"><th className="py-1.5">Temp., °C</th><th className="text-right">Sabit yük</th><th className="text-right">Teorik/adam</th><th className="text-right">Bare min./adam</th><th className="text-right">Bədən istiliyi</th></tr>
                  </thead>
                  <tbody>
                    {r.temperature_model.by_temperature.map((t) => (
                      <tr key={t.range} className="border-b border-line/60"><td className="py-1">{t.range}</td><td className="num text-right">{num(t.base_kwh_h, 1)}</td><td className="num text-right">{num(t.theoretical_per_person, 4)}</td><td className="num text-right">{num(t.minimum_per_person, 4)}</td><td className="num text-right">{num(t.body_effect, 4)}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          </div>
          <Card title="Aylıq cədvəl" pad={false}>
            <div className="overflow-x-auto px-4 py-2">
              <table className="w-full min-w-[720px] text-[12.5px]">
                <thead><tr className="border-b border-line text-left text-[11.5px] text-slate"><th className="py-2">Ay</th><th>Fəsil</th><th className="text-right">Temp.</th><th className="text-right">Faktiki</th><th className="text-right">Teorik</th><th className="text-right">İsraf</th><th className="text-right">Qənaət</th><th className="text-right">AZN</th><th className="text-right">İsraf %</th></tr></thead>
                <tbody>
                  {r.monthly.map((m) => (
                    <tr key={m.name} className="border-b border-line/60"><td className="py-1.5">{m.name}</td><td>{m.season}</td><td className="num text-right">{num(m.mean_T, 1)}</td><td className="num text-right">{num(m.actual_kwh)}</td><td className="num text-right">{num(m.theoretical_kwh)}</td><td className="num text-right">{num(m.waste_kwh)}</td><td className="num text-right">{num(m.savings_kwh)}</td><td className="num text-right">{azn(m.savings_azn)}</td><td className="num text-right">{m.waste_pct != null ? num(m.waste_pct, 2) : '—'}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
          <div className="grid gap-5 xl:grid-cols-2">
            <Card title={ref ? 'Metod və etibar' : 'Fərziyyələr'} actions={ref ? refTag : <Prov kind="assumption" />}>
              <dl className="space-y-2 text-[12.5px]">
                {r.assumptions.map((x) => (
                  <div key={x.topic}><dt className="font-semibold text-navy">{x.topic}</dt><dd className="text-slate">{x.text}</dd></div>
                ))}
              </dl>
            </Card>
            <Card title="Təqdim olunmuş kodun auditi" subtitle="israf_qenaet.py — tapılan problemlər və düzəlişlər">
              <ul className="space-y-2 text-[12.5px]">
                {r.audit.map((x) => (
                  <li key={x.topic}><b className="text-navy">{x.topic}:</b> <span className="text-slate">{x.before}</span> → <span className="text-ink">{x.fix}</span></li>
                ))}
              </ul>
            </Card>
          </div>
          <Card title="Mühəndislik istinadları" subtitle="Seçilmiş istinad dəyərlərinin istifadəsi binanın normativlərə tam uyğunluğu demək deyil" pad={false}>
            <div className="overflow-x-auto px-4 py-2">
              <table className="w-full min-w-[900px] text-[12px]">
                <thead><tr className="border-b border-line text-left text-[11.5px] text-slate"><th className="py-2">Mənbə</th><th>Nəşr</th><th>Parametr</th><th>Dəyər</th><th>İstifadə</th><th>Status</th></tr></thead>
                <tbody>
                  {r.references.map((x) => (
                    <tr key={x.id} className="border-b border-line/60 align-top">
                      <td className="py-1.5 pr-2">{x.url ? <a href={x.url} target="_blank" rel="noreferrer" className="text-brand hover:underline">{x.title}</a> : x.title}<div className="text-[11px] text-slate-2">{x.publisher}</div></td>
                      <td className="pr-2">{x.edition}</td><td className="pr-2">{x.parameter}</td><td className="pr-2">{x.value}</td><td className="pr-2">{x.used_for}</td><td className="text-[11px] text-[#7A5414]">{x.status_label}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
          <p className="text-[11.5px] text-slate-2">{ref ? ref.reference_source : `Metod versiyası ${r.method_version}. Qiymətləndirmələr modelə əsaslanır, zəmanət deyil. Səbəb və avadanlıq bina səviyyəli sayğacdan çıxarılmış əsaslandırılmış fərziyyədir.`}</p>
        </div>
      )}
    </>
  )
}

export default function Engineering() {
  return (
    <RequireAnalysis>
      <EngineeringInner />
    </RequireAnalysis>
  )
}
