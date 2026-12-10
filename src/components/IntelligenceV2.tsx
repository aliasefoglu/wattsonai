import { Fragment, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronDown, ShieldCheck, TriangleAlert } from 'lucide-react'
import type { Analysis, IntelligenceV2, V2Finding, V2Scenario } from '../lib/types'
import { dateAz, kwh, num } from '../lib/format'
import { DaypartTag } from './ui'

/** Wattson Intelligence V2 — shown next to V1 (comparison mode). Every number comes from the stored V2 result. */

const LEVEL_TONE: Record<string, string> = {
  Yüksək: 'bg-brand-soft text-brand',
  Orta: 'bg-[#FFF4E0] text-[#8A5A00]',
  Aşağı: 'bg-[#FCECEC] text-danger',
}

export function ConfidenceLevel({ level }: { level: string }) {
  return <span className={`inline-block rounded-full px-2.5 py-0.5 text-[12px] font-semibold whitespace-nowrap ${LEVEL_TONE[level] ?? 'bg-page text-body'}`}>{level} etibar</span>
}

/** V2 finding that confirms a V1 finding (by V1 id), if any. */
export function v2For(a: Analysis, eid: string): V2Finding | undefined {
  const v = a.intelligence
  if (!v || v.status !== 'ok') return undefined
  return v.official_findings?.find((f) => f.v1_eid === eid)
}

/** Evidence-based V2 confidence of a V1 finding (replaces the uniform "N/N metod" badge). */
export function FindingConfidence({ analysis, eid }: { analysis: Analysis; eid: string }) {
  const f = v2For(analysis, eid)
  if (!analysis.intelligence || analysis.intelligence.status !== 'ok') return null
  if (!f) return <span className="text-[12px] whitespace-nowrap text-muted">V2: rəsmi deyil</span>
  return (
    <span title={f.confidence.reasons.join(' ')}>
      <ConfidenceLevel level={f.confidence.level} />
    </span>
  )
}

const azn = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${num(v, 2)} AZN`)
const clamp01 = (x: number) => Math.min(Math.max(x, 0), 1)

function Details({ f, base }: { f: V2Finding; base?: V2Scenario }) {
  const ev = f.evidence
  const nat = ev.natural_experiment
  const cd = ev.causal_detection
  const item = base?.items.find((i) => i.fid === f.fid)
  return (
    <div className="grid gap-4 py-2 text-[13.5px] leading-relaxed text-body lg:grid-cols-2">
      <div className="space-y-2">
        <p>
          <ConfidenceLevel level={f.confidence.level} /> <span className="ml-1">{f.confidence.summary}</span>
        </p>
        <ul className="list-disc space-y-0.5 pl-5">
          {f.confidence.reasons.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
        <p className="text-[12.5px] text-muted">Etibar səviyyəsi sübutların sənədləşdirilmiş birləşməsidir, kalibrlənmiş ehtimal faizi deyil.</p>
      </div>
      <div className="space-y-1.5">
        <p>
          <b className="text-heading">Kateqoriya:</b> {f.category_label} · {f.detector === 'recurring' ? 'Təkrarlanan israf detektoru' : 'Müvəqqəti anomaliya detektoru'}
        </p>
        <p>
          <b className="text-heading">Faktiki / müqayisə:</b> {kwh(f.actual_kwh)} / {kwh(f.comparison_kwh)} ({f.comparison_basis})
        </p>
        <p>
          <b className="text-heading">Rəsmi (ledger) artıq:</b> {kwh(f.excess_kwh, 1)} · <b className="text-heading">Maliyyə təsiri:</b> {azn(f.money_waste_azn)}
        </p>
        {f.allocation_range && (f.allocation_range.start !== f.start || f.allocation_range.end !== f.end) && (
          <p>
            <b className="text-heading">Enerji ayrılan dövr:</b> {dateAz(f.allocation_range.start)} — {dateAz(f.allocation_range.end)} (hadisə dövründən fərqlidir)
          </p>
        )}
        {item && (
          <p>
            <b className="text-heading">Qənaət potensialı (baza ssenarisi):</b> {kwh(item.saved_kwh)} ≈ {azn(item.saved_azn)} · qarşısı alına bilən {kwh(item.preventable_kwh)}
          </p>
        )}
        {ev.savings?.assumption !== undefined && f.detector === 'temporary' && <p className="text-[12.5px] text-muted">{ev.savings.basis}</p>}
        {cd && <p>{cd.detected ? `Kauzal aşkarlama: ${dateAz(cd.detected_on!)} (${cd.lag_days} gün sonra) — yalnız keçmiş məlumatla.` : cd.note}</p>}
        {nat?.available && !nat.contradicts && nat.examples?.length ? (
          <div>
            <b className="text-heading">Təbii eksperiment ({nat.n_matched} oxşar gün):</b>
            <ul className="mt-1 space-y-0.5 text-[12.5px]">
              {nat.examples.slice(0, 3).map((x) => (
                <li key={x.date}>
                  {dateAz(x.date)}: {num(x.actual_kwh)} vs {dateAz(x.comparison_date)}: {num(x.comparison_kwh)} kVt·saat ({num(x.temp_c, 1)} / {num(x.comparison_temp_c, 1)} °C)
                </li>
              ))}
            </ul>
            <p className="text-[12px] text-muted">{nat.note}</p>
          </div>
        ) : (
          <p className="text-[12.5px] text-muted">{nat?.note ?? 'Təbii eksperiment yoxdur.'}</p>
        )}
        <p>
          <b className="text-heading">Necə təsdiqləmək olar:</b> {f.cause.confirmation}
        </p>
        {f.replay && (
          <p>
            <Link to={f.replay.link} className="font-medium text-brand hover:underline">
              3D simulyasiyada göstər ({dateAz(f.replay.date)}, {String(f.replay.hour).padStart(2, '0')}:00)
            </Link>
            <span className="block text-[12px] text-muted">{f.replay.spatial_note}</span>
          </p>
        )}
      </div>
    </div>
  )
}

function Savings({ v }: { v: IntelligenceV2 }) {
  const sv = v.savings!
  const keys = ['conservative', 'base', 'optimistic'] as const
  const [rates, setRates] = useState<Record<string, number>>(() => Object.fromEntries(keys.map((k) => [k, sv.scenarios[k].implementation_rate])))
  const tariff = sv.tariff_azn_per_kwh
  const factor = (fid: string) => {
    const f = v.official_findings?.find((x) => x.fid === fid)
    return f ? (sv.category_rate_factor[f.rate_key ?? 'temporary'] ?? 1) : 1
  }
  const calc = (k: (typeof keys)[number]) => {
    const r = clamp01(rates[k])
    const kwhSaved = sv.scenarios[k].items.reduce((s, it) => s + Math.min(it.preventable_kwh * clamp01(r * factor(it.fid)), it.preventable_kwh), 0)
    return { kwhSaved, money: tariff !== null ? kwhSaved * tariff : null }
  }
  return (
    <div>
      <div className="scroll-thin -mx-6 overflow-x-auto">
        <table className="tbl num">
          <thead>
            <tr>
              <th>Ssenari</th>
              <th className="text-right">İcra faizi, %</th>
              <th className="text-right">Uyğun israf</th>
              <th className="text-right">Qarşısı alına bilən</th>
              <th className="text-right">Enerji qənaəti</th>
              <th className="text-right">Maliyyə qənaəti</th>
            </tr>
          </thead>
          <tbody>
            {keys.map((k) => {
              const s = sv.scenarios[k]
              const c = calc(k)
              return (
                <tr key={k}>
                  <td className="font-medium text-heading">{s.label}</td>
                  <td className="text-right">
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step={5}
                      aria-label={`${s.label} ssenarisinin icra faizi`}
                      className="w-20 rounded-lg border border-border bg-page px-2 py-1 text-right"
                      value={Math.round(rates[k] * 100)}
                      onChange={(e) => setRates((p) => ({ ...p, [k]: clamp01(Number(e.target.value) / 100) }))}
                    />
                  </td>
                  <td className="text-right">{kwh(s.eligible_waste_kwh)}</td>
                  <td className="text-right">{kwh(s.preventable_kwh)}</td>
                  <td className="text-right font-semibold text-heading">{kwh(c.kwhSaved)}</td>
                  <td className="text-right font-semibold text-heading">{azn(c.money)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-[12.5px] text-muted">
        Enerji qənaəti = qarşısı alına bilən israf × icra faizi × kateqoriya əmsalı; maliyyə qənaəti = enerji qənaəti × tarif ({tariff !== null ? `${num(tariff, 3)} AZN/kVt·saat` : 'tarif yoxdur'}).
      </p>
      <ul className="mt-2 list-disc space-y-0.5 pl-5 text-[12.5px] text-body">
        {sv.assumptions.map((x) => (
          <li key={x}>{x}</li>
        ))}
      </ul>
    </div>
  )
}

export function IntelligenceV2Panel({ analysis }: { analysis: Analysis }) {
  const v = analysis.intelligence
  const [open, setOpen] = useState<string | null>(null)
  const [section, setSection] = useState<'findings' | 'explained' | 'additional' | 'equipment' | 'savings' | 'compare'>('findings')
  const official = useMemo(() => (v?.official_findings ?? []).slice().sort((x, y) => x.start.localeCompare(y.start) || x.end.localeCompare(y.end)), [v])
  if (!v) return null
  if (v.status !== 'ok') {
    return (
      <section className="rounded-[20px] bg-surface p-6 shadow-[var(--shadow-ds)]">
        <h2 className="text-[18px] font-semibold text-heading">Wattson Intelligence</h2>
        <p className="mt-2 text-[14px] text-body">{v.status === 'disabled' ? 'V2 mühərriki söndürülüb.' : (v.reason ?? 'V2 nəticəsi mövcud deyil.')} V1 nəticələri dəyişməyib.</p>
      </section>
    )
  }
  const t = v.totals!
  const base = v.savings?.scenarios.base
  const audit = !!v.authoritative
  const title = audit ? 'Wattson Audit — rəsmi analiz' : 'Wattson Intelligence V2'
  const extra = v.additional_candidates ?? []
  const eq = v.equipment_crosscheck
  const warn = v.building_profile?.warnings ?? []
  const tabs: [typeof section, string][] = [
    ['findings', `Rəsmi tapıntılar (${official.length})`],
    ['explained', `Səbəbi olan artımlar (${v.explained_increases?.count ?? 0})`],
    ...(audit ? ([['additional', `Əlavə araşdırılmalı (${extra.length})`]] as [typeof section, string][]) : []),
    ...(eq ? ([['equipment', 'Avadanlıq yoxlaması']] as [typeof section, string][]) : []),
    ['savings', 'Qənaət ssenariləri'],
    ['compare', 'V1 ilə müqayisə'],
  ]
  return (
    <section className="rounded-[20px] bg-surface p-6 shadow-[var(--shadow-ds)]" aria-labelledby="v2-title">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <div>
          <h2 id="v2-title" className="text-[20px] font-semibold text-heading">
            {title}
          </h2>
          <p className="mt-1 max-w-[760px] text-[14px] text-body">
            {audit
              ? 'Boş bina səviyyəsi, insan payı, eyni temperaturda müqayisə və israfın olmadığı nəzarət günləri (təbii eksperiment) ilə ölçülmüş artıq istehlak — vahid saatlıq enerji bölgüsü, ikiqat hesablama olmadan. Bütün səhifələr, Excel, çatbot və xəbərdarlıqlar bu nəticədən istifadə edir.'
              : 'Təkrarlanan israf (boş bina istinadı ilə) və müvəqqəti anomaliyalar (plasebo testi ilə) — vahid enerji bölgüsü, ikiqat hesablama olmadan. V1 ilə yanaşı müqayisə rejimində işləyir.'}
          </p>
        </div>
        <span className="text-[12.5px] text-muted">{v.engine_version}</span>
      </div>

      {warn.length > 0 && (
        <div className="mt-4 rounded-2xl bg-[#FFF4E0] px-4 py-3 text-[13.5px] text-[#8A5A00]">
          {warn.map((w) => (
            <p key={w} className="flex gap-2">
              <TriangleAlert size={16} className="mt-0.5 shrink-0" /> {w}
            </p>
          ))}
        </div>
      )}

      <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[
          ['Rəsmi artıq istehlak', kwh(t.official_kwh), azn(t.official_money_azn)],
          ['Təkrarlanan israf', kwh(t.recurring_kwh), 'boş bina istinadına görə'],
          ['Müvəqqəti anomaliyalar', kwh(t.temporary_kwh), 'öyrənilmiş normaya görə'],
          ['Bütün namizədlər', kwh(t.all_candidates_kwh), t.difference_kwh > 0.5 ? `rəsmi cəmdən ${kwh(t.difference_kwh)} çox` : 'rəsmi cəmlə eyni'],
        ].map(([k, val, sub]) => (
          <div key={k} className="rounded-2xl bg-page px-4 py-3">
            <div className="text-[13px] text-muted">{k}</div>
            <div className="num mt-1 text-[20px] font-semibold text-heading">{val}</div>
            <div className="text-[12.5px] text-body">{sub}</div>
          </div>
        ))}
      </div>
      {analysis.reference_benchmark && (
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <div className="rounded-2xl bg-page px-4 py-3">
            <div className="text-[13px] text-muted">Modelin faktiki nəticəsi</div>
            <div className="num mt-1 text-[20px] font-semibold text-heading">{kwh(analysis.reference_benchmark.model_kwh)}</div>
            <div className="text-[12.5px] text-body">{analysis.reference_benchmark.model_findings} tapıntı · referansın {num(analysis.reference_benchmark.model_share_of_reference_pct, 1)}%-i</div>
          </div>
          <div className="rounded-2xl border border-dashed border-[var(--color-border,#d0d7de)] px-4 py-3">
            <div className="text-[13px] text-muted">Referans göstəricisi (müqayisə üçün)</div>
            <div className="num mt-1 text-[20px] font-semibold text-heading">{kwh(analysis.reference_benchmark.total_kwh)}</div>
            <div className="text-[12.5px] text-body">{analysis.reference_benchmark.findings} tapıntı · {analysis.reference_benchmark.name}</div>
          </div>
          <p className="text-[12.5px] text-muted sm:col-span-2">{analysis.reference_benchmark.note}</p>
        </div>
      )}
      {t.by_category && (
        <div className="scroll-thin mt-3 overflow-x-auto">
          <table className="tbl num">
            <thead>
              <tr>
                <th>Kateqoriya</th>
                <th className="text-right">Artıq istehlak (kVt·saat)</th>
                <th className="text-right">Ümumi istehlakdan payı</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(t.by_category).map(([k, val]) => (
                <tr key={k}>
                  <td>{k}</td>
                  <td className="text-right">{num(val)}</td>
                  <td className="text-right">{analysis.kpis.total_kwh ? `${num((val / analysis.kpis.total_kwh) * 100, 2)}%` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-2 flex items-center gap-1.5 text-[12.5px] text-muted">
        <ShieldCheck size={14} className="text-brand" />
        {v.ledger_checks?.per_interval_within_eligible && v.ledger_checks?.official_matches_ledger
          ? 'Saatlıq enerji bölgüsü yoxlanıldı: heç bir saatda ayrılmış israf uyğun artıq enerjidən çox deyil; rəsmi cəm ledger ilə eynidir.'
          : 'Diqqət: enerji bölgüsü yoxlaması uğursuz oldu.'}
      </p>

      <div role="tablist" aria-label="V2 bölmələri" className="ds-segmented mt-5 max-w-full overflow-x-auto">
        {tabs.map(([k, label]) => (
          <button key={k} role="tab" aria-selected={section === k} aria-pressed={section === k} className="ds-seg whitespace-nowrap" onClick={() => setSection(k)}>
            {label}
          </button>
        ))}
      </div>

      {section === 'findings' && (
        <div className="scroll-thin -mx-6 mt-4 overflow-x-auto">
          <table className="tbl">
            <thead>
              <tr>
                <th>№</th>
                <th>Başlanğıc tarixi</th>
                <th>Son tarix</th>
                <th>Günün hissəsi</th>
                <th className="text-right">Artıq istehlak (kVt·saat)</th>
                <th>Ehtimal olunan səbəb</th>
                <th>Rəqəmli sübut</th>
              </tr>
            </thead>
            <tbody>
              {official.map((f, i) => (
                <Fragment key={f.fid}>
                  <tr className="cursor-pointer align-top" onClick={() => setOpen((o) => (o === f.fid ? null : f.fid))} aria-expanded={open === f.fid}>
                    <td className="num">{i + 1}</td>
                    <td className="num whitespace-nowrap">{f.start}</td>
                    <td className="num whitespace-nowrap">{f.end}</td>
                    <td>
                      <DaypartTag part={f.daypart} />
                    </td>
                    <td className="num text-right font-semibold text-danger">{num(f.excess_kwh, 1)}</td>
                    <td className="max-w-[320px] text-body">{f.cause.text}</td>
                    <td className="max-w-[420px] text-body">
                      {f.evidence_short}
                      <span className="mt-1 flex items-center gap-2">
                        <ConfidenceLevel level={f.confidence.level} />
                        <ChevronDown size={15} className={`text-muted transition-transform ${open === f.fid ? 'rotate-180' : ''}`} />
                      </span>
                    </td>
                  </tr>
                  {open === f.fid && (
                    <tr>
                      <td colSpan={7}>
                        <Details f={f} base={base} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
          <p className="mt-2 px-6 text-[12.5px] text-muted">{t.note}</p>
        </div>
      )}

      {section === 'explained' && (
        <div className="mt-4">
          <p className="text-[13.5px] text-body">
            İnsan fəaliyyəti (gec iş, həftəsonu iş, növbələr, ehtimal olunan tədbirlər) ilə izah olunan artımlar israf sayılmır. Cəmi izah olunan: {kwh(v.explained_increases?.total_explained_kwh)}.
          </p>
          <div className="scroll-thin -mx-6 mt-3 overflow-x-auto">
            <table className="tbl num">
              <thead>
                <tr>
                  <th>Tarix</th>
                  <th>Saat</th>
                  <th className="text-right">Faktiki</th>
                  <th className="text-right">Tipik doluluqla gözlənilən</th>
                  <th className="text-right">İnsan sayı</th>
                  <th className="text-right">İzah olunan</th>
                  <th className="text-right">İzah olunmayan qalıq</th>
                  <th>Səbəb</th>
                  <th>Etibar</th>
                </tr>
              </thead>
              <tbody>
                {(v.explained_increases?.items ?? []).slice(0, 25).map((x) => (
                  <tr key={x.date + x.daypart}>
                    <td className="whitespace-nowrap">{x.date}</td>
                    <td className="whitespace-nowrap">{x.hours}</td>
                    <td className="text-right">{num(x.actual_kwh)}</td>
                    <td className="text-right">{num(x.expected_typical_occupancy_kwh)}</td>
                    <td className="text-right">{num(x.mean_occupancy)}</td>
                    <td className="text-right">{num(x.explained_kwh)}</td>
                    <td className="text-right">{x.unexplained_kwh > 0 ? num(x.unexplained_kwh) : '—'}</td>
                    <td className="max-w-[300px] text-body">{x.reason}</td>
                    <td>{x.confidence}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-[12.5px] text-muted">{v.explained_increases?.note}</p>
        </div>
      )}

      {section === 'additional' && (
        <div className="mt-4">
          <p className="text-[13.5px] text-body">
            Bu dövrlər yoxlanılıb, lakin sübut rəsmi həddə çatmır və ya artım deyil. Heç biri rəsmi cəmə, qənaətə və ya xəbərdarlıqlara daxil edilmir — sahədə yoxlamaq üçün siyahıdır.
          </p>
          {extra.length === 0 ? (
            <p className="mt-3 text-[13.5px] text-muted">Əlavə araşdırılmalı dövr yoxdur.</p>
          ) : (
            <div className="scroll-thin -mx-6 mt-3 overflow-x-auto">
              <table className="tbl num">
                <thead>
                  <tr>
                    <th>Həftə</th>
                    <th>Günün hissəsi</th>
                    <th className="text-right">Kənarlaşma</th>
                    <th className="text-right">Temperatur</th>
                    <th>Qərar</th>
                    <th>İzah</th>
                  </tr>
                </thead>
                <tbody>
                  {extra.map((x) => (
                    <tr key={x.period + x.decision}>
                      <td className="whitespace-nowrap">{x.period}</td>
                      <td>{x.daypart}</td>
                      <td className="text-right">{`${x.deviation > 0 ? '+' : ''}${num(x.deviation * 100)}%`}</td>
                      <td className="text-right">{num(x.temp_c, 1)} °C</td>
                      <td>{x.decision}</td>
                      <td className="max-w-[420px] text-body">{x.text}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {section === 'equipment' && eq && (
        <div className="mt-4">
          <p className="text-[13.5px] text-body">
            Sahə {num(eq.area_m2)} m², işçi sayı {num(eq.staff)}; intensivlik {num(eq.intensity_kwh_per_m2, 1)} kVt·saat/m². Avadanlıq cəmi saatlıq cəmlə{' '}
            {eq.matches_hourly_total ? 'üst-üstə düşür' : 'fərqlənir'}. {eq.note}
          </p>
          <div className="scroll-thin -mx-6 mt-3 overflow-x-auto">
            <table className="tbl num">
              <thead>
                <tr>
                  <th>Qrup</th>
                  <th className="text-right">İllik, kVt·saat</th>
                  <th className="text-right">Pay</th>
                  <th className="text-right">kVt·saat/m²</th>
                  <th className="text-right">Aid edilən tapıntılar</th>
                  <th>Qeyd</th>
                </tr>
              </thead>
              <tbody>
                {eq.groups.map((g) => (
                  <tr key={g.group}>
                    <td>{g.group}</td>
                    <td className="text-right">{num(g.annual_kwh)}</td>
                    <td className="text-right">{g.share_pct != null ? `${num(g.share_pct, 1)}%` : '—'}</td>
                    <td className="text-right">{num(g.kwh_per_m2, 1)}</td>
                    <td className="text-right">{g.related_findings_kwh ? num(g.related_findings_kwh) : '—'}</td>
                    <td className="max-w-[360px] text-body">{g.plausible ? g.note : `Diqqət: ${g.note}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {section === 'savings' && v.savings && (
        <div className="mt-4">
          <Savings v={v} />
        </div>
      )}

      {section === 'compare' && v.comparison_v1 && (
        <div className="mt-4">
          <p className="text-[13.5px] text-body">
            V1: {v.comparison_v1.v1_selected} tapıntı, {kwh(v.comparison_v1.v1_total_kwh)} · V2: {v.comparison_v1.v2_official} rəsmi tapıntı, {kwh(v.comparison_v1.v2_total_kwh)}. {v.comparison_v1.note}
          </p>
          <div className="scroll-thin -mx-6 mt-3 overflow-x-auto">
            <table className="tbl num">
              <thead>
                <tr>
                  <th>V1</th>
                  <th>Dövr</th>
                  <th>Günün hissəsi</th>
                  <th className="text-right">V1, kVt·saat</th>
                  <th>V2</th>
                  <th className="text-right">V2, kVt·saat</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {v.comparison_v1.rows.map((r) => (
                  <tr key={r.v1_eid}>
                    <td>{r.v1_eid}</td>
                    <td className="whitespace-nowrap">
                      {r.start} — {r.end}
                    </td>
                    <td>
                      <DaypartTag part={r.daypart} />
                    </td>
                    <td className="text-right">{num(r.v1_excess_kwh)}</td>
                    <td>{r.v2_fid.join(', ') || '—'}</td>
                    <td className="text-right">{num(r.v2_excess_kwh)}</td>
                    <td>{r.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {v.recurring_assessments && (
            <div className="mt-4">
              <h3 className="text-[15px] font-semibold text-heading">Təkrarlanan israf kateqoriyalarının yoxlanması</h3>
              <ul className="mt-2 space-y-1 text-[13.5px] text-body">
                {Object.entries(v.recurring_assessments)
                  .filter(([, x]) => x.label)
                  .map(([k, x]) => (
                    <li key={k}>
                      <b className="text-heading">{x.label}:</b> {x.status}
                      {typeof x.elevated_share === 'number' ? ` (uyğun günlərin ${num(x.elevated_share * 100)}%-də artıq yük)` : ''}
                    </li>
                  ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {v.limitations && (
        <details className="mt-5 text-[13px] text-body">
          <summary className="cursor-pointer font-medium text-heading">Fərziyyələr və məhdudiyyətlər</summary>
          <ul className="mt-2 list-disc space-y-0.5 pl-5">
            {[...(v.assumptions ?? []), ...v.limitations].map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}
