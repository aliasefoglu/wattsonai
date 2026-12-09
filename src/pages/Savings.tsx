import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import {
  Bookmark, CalendarClock, ChevronDown, Flame, Info, Leaf, Lightbulb, Loader2, RotateCcw, ShieldCheck, SlidersHorizontal, Snowflake, Thermometer, Wallet, Wrench, X, type LucideIcon,
} from 'lucide-react'
import '@fontsource-variable/hanken-grotesk'
import { api } from '../lib/api'
import type { Intervention, SavingsItem, SavingsResult, SavingsSettings } from '../lib/types'
import { useApp, setPageState, setTariff as setGlobalTariff, tariffValue } from '../state/store'
import { NeedsAnalysis } from '../components/ui'
import { kwh, num, pct } from '../lib/format'
import { Dialog } from '../components/ds'

type Scn = 'conservative' | 'base' | 'optimistic'
const SCN: Scn[] = ['conservative', 'base', 'optimistic']
const SCN_COLOR: Record<Scn, string> = { conservative: '#A6C5B2', base: '#176B49', optimistic: '#73A88A' }

/** Plain-language titles for the backend's measures; the original measure name stays in the details. */
const MEASURE: Record<string, { title: string; icon: LucideIcon }> = {
  cooling: { title: 'Soyutma sisteminin optimallaşdırılması', icon: Snowflake },
  schedule: { title: 'İş rejiminin optimallaşdırılması', icon: CalendarClock },
  deadband: { title: 'İsitmə və soyutma balansı', icon: Thermometer },
  heating: { title: 'İsitmə sisteminə nəzarət', icon: Flame },
  occupancy: { title: 'Ağıllı işıqlandırma', icon: Lightbulb },
}
const measure = (it: Intervention) => MEASURE[it.key] ?? { title: it.name, icon: Wrench }

/** Parses a positive decimal typed with "," or "."; anything else is "not entered". */
function parsePositive(v: string): number | null {
  const x = Number(v.replace(',', '.').trim())
  return v.trim() !== '' && Number.isFinite(x) && x > 0 ? x : null
}

/* ------------------------------------------------------------------ building blocks */

function Disclosure({ title, hint, icon: Icon, children }: { title: string; hint?: string; icon?: LucideIcon; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <section className="rounded-[20px] border border-border bg-surface">
      <button className="flex w-full items-center justify-between gap-4 px-6 py-5 text-left" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="flex items-center gap-3">
          {Icon && <Icon size={18} className="shrink-0 text-brand" />}
          <span>
            <span className="block text-[16px] font-semibold text-heading">{title}</span>
            {hint && <span className="mt-0.5 block text-[14px] text-body">{hint}</span>}
          </span>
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

function InfoPop({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false)
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', esc)
    }
  }, [open])
  return (
    <span ref={ref} className="relative inline-flex">
      <button className="grid size-7 place-items-center rounded-full text-muted hover:bg-page hover:text-heading" aria-label={label} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Info size={16} />
      </button>
      <AnimatePresence>
        {open && (
          <motion.span
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 4 }}
            transition={{ duration: 0.14 }}
            role="dialog"
            className="absolute top-9 right-0 z-30 block w-[min(340px,80vw)] rounded-[16px] border border-border bg-surface p-4 text-left text-[13.5px] leading-relaxed font-normal text-body shadow-[var(--shadow-pop)]"
          >
            {children}
          </motion.span>
        )}
      </AnimatePresence>
    </span>
  )
}

function NumberField({ label, value, onChange, suffix, placeholder, invalid }: { label: string; value: string; onChange: (v: string) => void; suffix: string; placeholder?: string; invalid?: boolean }) {
  return (
    <label className="block">
      <span className="text-[14px] font-medium text-heading">{label}</span>
      <span className={`mt-2 flex h-12 items-center rounded-[14px] border bg-surface px-4 transition-colors focus-within:border-brand ${invalid ? 'border-danger/60' : 'border-border'}`}>
        <input
          className="num min-w-0 flex-1 bg-transparent text-[16px] text-heading outline-none placeholder:text-muted"
          inputMode="decimal"
          placeholder={placeholder}
          value={value}
          onChange={(e) => onChange(e.target.value.replace(/[^\d.,]/g, ''))}
        />
        <span className="ml-3 shrink-0 text-[14px] text-muted">{suffix}</span>
      </span>
    </label>
  )
}

/* ------------------------------------------------------------------ savings summary */

function Ring({ share }: { share: number }) {
  const r = 52
  const c = 2 * Math.PI * r
  const v = Math.max(0, Math.min(1, share))
  return (
    <svg viewBox="0 0 128 128" className="size-[132px] shrink-0" role="img" aria-label={`İstehlakın ${num(v * 100, 1)}%-i`}>
      <circle cx="64" cy="64" r={r} fill="none" stroke="#fff" strokeWidth="12" />
      <motion.circle
        cx="64"
        cy="64"
        r={r}
        fill="none"
        stroke="#176B49"
        strokeWidth="12"
        strokeLinecap="round"
        strokeDasharray={c}
        initial={false}
        animate={{ strokeDashoffset: c * (1 - v) }}
        transition={{ duration: 0.5, ease: 'easeOut' }}
        transform="rotate(-90 64 64)"
      />
      <text x="64" y="62" textAnchor="middle" fontSize="22" fontWeight="650" fill="#142E24" className="num">
        {num(v * 100, 1)}%
      </text>
      <text x="64" y="82" textAnchor="middle" fontSize="11" fill="#64736B">
        istehlakdan
      </text>
    </svg>
  )
}

/* ------------------------------------------------------------------ measures */

function MeasureCard({ it, item, scenario, tariffSet }: { it: Intervention; item: SavingsItem | undefined; scenario: Scn; tariffSet: boolean }) {
  const [open, setOpen] = useState(false)
  const m = measure(it)
  const annual = item?.annual_kwh ?? 0
  const sim = Boolean(it.provenance)
  return (
    <article className="flex flex-col rounded-[18px] border border-border bg-surface p-5">
      <div className="flex items-start gap-3.5">
        <span className="grid size-10 shrink-0 place-items-center rounded-[12px] bg-brand-soft text-brand">
          <m.icon size={19} strokeWidth={1.75} aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-[15px] leading-snug font-semibold text-heading">{m.title}</h3>
          <span className="text-[12.5px] text-muted">{sim ? 'Simulyasiya · tapıntılardan kənar saatlar' : `${it.events.length} tapıntıya əsaslanır`}</span>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap items-baseline gap-x-1.5">
        <span className={`num text-[26px] font-semibold tracking-[-0.5px] ${annual > 0 ? 'text-brand' : 'text-muted'}`}>{num(annual)}</span>
        <span className="text-[13px] text-body">kVt·saat/il</span>
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-3 text-[13px]">
        <div>
          <dt className="text-muted">Bərpa olunan pay</dt>
          <dd className="num font-medium text-heading">{Math.round((item?.recovery ?? 0) * 100)}%</dd>
        </div>
        <div>
          <dt className="text-muted">Tətbiq çətinliyi</dt>
          <dd className="font-medium text-heading">{it.difficulty}</dd>
        </div>
      </dl>
      <p className="mt-3 flex items-start gap-1.5 text-[13px] leading-relaxed text-body">
        <ShieldCheck size={14} className="mt-0.5 shrink-0 text-brand" aria-hidden /> {it.comfort}
      </p>
      <button className="mt-auto flex items-center gap-1 pt-4 text-[13.5px] font-medium text-brand hover:underline" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {open ? 'Gizlət' : 'Ətraflı bax'} <ChevronDown size={15} className={`transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.2 }} className="overflow-hidden">
            <div className="mt-3 space-y-1.5 rounded-[12px] bg-page p-3.5 text-[13px] text-body">
              <p>
                <span className="text-muted">Tədbir:</span> {it.name}
              </p>
              <p>
                <span className="text-muted">Tətbiq sahəsi:</span> {it.applies}
              </p>
              <p className="num">
                <span className="text-muted">Uyğun artıq enerji ({scenario === 'base' ? 'əsas' : 'bu ssenari'}):</span> {kwh(item?.eligible_kwh)}
              </p>
              {it.eligible_high_kwh > 0 && (
                <p className="num">
                  <span className="text-muted">Aralıq:</span> {num(it.eligible_low_kwh)} – {num(it.eligible_high_kwh)} kVt·saat
                </p>
              )}
              {it.assumption && (
                <p>
                  <span className="text-muted">Fərziyyə:</span> {it.assumption}
                </p>
              )}
              <p>
                <span className="text-muted">Geri ödəmə:</span>{' '}
                {item?.payback_years != null ? `${num(item.payback_years, 1)} il` : tariffSet ? 'tətbiq xərci daxil edilməyib' : 'tarif və xərc lazımdır'}
              </p>
              <p>
                <span className="text-muted">Mənbə:</span> {item?.provenance ?? it.provenance}
              </p>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </article>
  )
}

/** Horizontal bars, one per scenario: simple, label-safe on every width. */
function ScenarioBars({ res, scenario, onPick }: { res: SavingsResult; scenario: Scn; onPick: (s: Scn) => void }) {
  const max = Math.max(...SCN.map((k) => res.scenarios[k].total_annual_kwh), 1)
  return (
    <ul className="space-y-3.5">
      {SCN.map((k) => {
        const v = res.scenarios[k].total_annual_kwh
        const on = k === scenario
        return (
          <li key={k}>
            <button className="block w-full text-left" onClick={() => onPick(k)} aria-pressed={on}>
              <span className="flex items-baseline justify-between gap-3 text-[13.5px]">
                <span className={on ? 'font-semibold text-heading' : 'text-body'}>{res.scenarios[k].label}</span>
                <span className="num font-medium text-heading">{num(v)} kVt·saat</span>
              </span>
              <span className="mt-1.5 block h-2.5 overflow-hidden rounded-full bg-page">
                <motion.span className="block h-full rounded-full" style={{ background: on ? '#176B49' : SCN_COLOR[k] }} initial={false} animate={{ width: `${(v / max) * 100}%` }} transition={{ duration: 0.35 }} />
              </span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}

/* ------------------------------------------------------------------ page */

function SavingsInner() {
  const a = useApp((s) => s.analysis)!
  const defaults = useMemo<SavingsSettings>(() => ({ ...a.savings.settings, recovery_overrides: {}, implementation_cost_azn: {}, tariff_azn_per_kwh: tariffValue() }), [a.analysis_id])
  const [st, setSt] = useState<SavingsSettings>(defaults)
  const [res, setRes] = useState<SavingsResult>(a.savings)
  const [busy, setBusy] = useState(false)
  const [scenario, setScenario] = useState<Scn>('base')
  const [saved, setSaved] = useState<{ label: string; res: SavingsResult } | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  // text inputs are kept as typed; only valid positive values reach the calculation
  const [tariffText, setTariffText] = useState(() => String(tariffValue()))
  const [efText, setEfText] = useState(defaults.emission_factor_kg_per_kwh != null ? String(defaults.emission_factor_kg_per_kwh) : '')
  const [efSource, setEfSource] = useState('')
  const [costText, setCostText] = useState<Record<string, string>>({})
  const timer = useRef<number | undefined>(undefined)

  const resetAll = () => {
    setSt({ ...defaults, tariff_azn_per_kwh: tariffValue() })
    setTariffText(String(tariffValue()))
    setEfText(defaults.emission_factor_kg_per_kwh != null ? String(defaults.emission_factor_kg_per_kwh) : '')
    setCostText({})
  }
  useEffect(() => {
    resetAll()
    setRes(a.savings)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [a.analysis_id])
  useEffect(() => {
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(async () => {
      setBusy(true)
      setErr(null)
      try {
        setRes(await api.savings(a.analysis_id, st))
      } catch (e) {
        setErr((e as Error).message)
      } finally {
        setBusy(false)
      }
    }, 250)
  }, [st, a.analysis_id])
  const sc = res.scenarios[scenario]
  useEffect(() => {
    setPageState({ page: 'savings', scenario, tariff: st.tariff_azn_per_kwh, total_annual_kwh: Math.round(sc.total_annual_kwh), recovery_overrides: st.recovery_overrides })
  }, [scenario, st, sc.total_annual_kwh])

  const tariffTimer = useRef<number | undefined>(undefined)
  const setTariff = (v: string) => {
    setTariffText(v)
    const x = parsePositive(v)
    setSt((s) => (s.tariff_azn_per_kwh === x ? s : { ...s, tariff_azn_per_kwh: x }))
    // one tariff everywhere: a valid value here becomes the selected tariff of the whole app
    window.clearTimeout(tariffTimer.current)
    if (x != null && x <= 10) tariffTimer.current = window.setTimeout(() => void setGlobalTariff(x).catch(() => null), 600)
  }
  const setEf = (v: string) => {
    setEfText(v)
    const x = parsePositive(v)
    setSt((s) => (s.emission_factor_kg_per_kwh === x ? s : { ...s, emission_factor_kg_per_kwh: x }))
  }
  const setRec = (k: string, v: number) => setSt((s) => ({ ...s, recovery_overrides: { ...s.recovery_overrides, [k]: v } }))
  const setCost = (k: string, v: string) => {
    setCostText((c) => ({ ...c, [k]: v }))
    const x = Number(v.replace(',', '.'))
    setSt((s) => {
      const c = { ...s.implementation_cost_azn }
      if (v.trim() === '' || !Number.isFinite(x)) delete c[k]
      else c[k] = Math.max(0, x)
      return { ...s, implementation_cost_azn: c }
    })
  }

  const ints = res.interventions
  const itemOf = (k: string, s: Scn = scenario) => res.scenarios[s].items.find((x) => x.key === k)
  const ranked = ints.slice().sort((x, y) => (itemOf(y.key)?.annual_kwh ?? 0) - (itemOf(x.key)?.annual_kwh ?? 0))
  const active = ranked.filter((it) => (itemOf(it.key)?.annual_kwh ?? 0) > 0)
  const zero = ranked.filter((it) => (itemOf(it.key)?.annual_kwh ?? 0) <= 0)
  const tariffSet = st.tariff_azn_per_kwh != null
  const tariffInvalid = tariffText.trim() !== '' && !tariffSet
  const efSet = st.emission_factor_kg_per_kwh != null
  const co2 = efSet && efSource.trim() ? (sc.total_annual_kwh * (st.emission_factor_kg_per_kwh ?? 0)) / 1000 : null
  const paybacks = sc.items.filter((i) => i.payback_years != null)
  const isSim = (k: string) => Boolean(ints.find((x) => x.key === k)?.provenance)

  // non-overlapping accounting, read from the backend result (every hour belongs to at most one measure)
  const eligible = sc.items.filter((i) => !isSim(i.key)).reduce((t, i) => t + i.eligible_kwh * res.annualisation_factor, 0)
  const fromFindings = sc.items.filter((i) => !isSim(i.key)).reduce((t, i) => t + i.annual_kwh, 0)
  const fromSim = sc.items.filter((i) => isSim(i.key)).reduce((t, i) => t + i.annual_kwh, 0)

  /** Scenario rule, read back from the backend result (ratio of a measure's recovery to its base value). */
  const factor = (s: Scn) => {
    const b = res.scenarios.base.items.find((i) => i.recovery > 0 && i.recovery * 1.2 < 0.95)
    const x = b && res.scenarios[s].items.find((i) => i.key === b.key)
    return b && x ? x.recovery / b.recovery : null
  }

  const steps: { label: string; value: number; tone: string; note: string }[] = [
    { label: 'Aşkarlanan artıq istehlak', value: res.detected_excess_kwh, tone: 'text-danger', note: 'Ölçülmüş − model, analiz dövrü' },
    { label: 'Tədbirlərə uyğun həcm', value: eligible, tone: 'text-heading', note: 'Texniki cəhətdən bərpa oluna bilən, illik' },
    { label: 'Təxmini qənaət', value: fromFindings, tone: 'text-brand', note: 'Uyğun həcm × bərpa əmsalı' },
    { label: 'Əlavə simulyasiya qənaəti', value: fromSim, tone: 'text-heading', note: 'Tapıntılardan kənar saatlar' },
  ]

  return (
    <div className="type-home mx-auto max-w-[1440px]">
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div className="min-w-0">
          <h1 className="text-[30px] leading-tight font-semibold tracking-[-0.8px] text-heading sm:text-[34px]">Enerji və maliyyə qənaəti</h1>
          <p className="mt-2 text-[15px] text-body">Aşkarlanmış artıq istehlakdan hesablanan qənaət ssenariləri. Model qiymətləndirməsidir, zəmanət deyil.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {busy && <Loader2 size={16} className="animate-spin text-muted" aria-label="Yenidən hesablanır" />}
          <div className="ds-segmented" role="radiogroup" aria-label="Ssenari">
            {SCN.map((k) => (
              <button key={k} role="radio" aria-checked={scenario === k} className="ds-seg px-4" aria-pressed={scenario === k} onClick={() => setScenario(k)}>
                {res.scenarios[k].label}
              </button>
            ))}
          </div>
          <button className="ds-btn ds-btn-secondary ds-btn-sm" onClick={() => setSettingsOpen(true)}>
            <SlidersHorizontal size={15} /> Parametrlər
          </button>
        </div>
      </header>
      {err && <p className="mt-4 rounded-[14px] bg-danger-soft px-4 py-3 text-[14px] text-danger">{err}</p>}

      {/* hero */}
      <section className="mt-8 rounded-[20px] border border-[#D3E7DA] bg-brand-soft p-6 sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-6">
          <div className="min-w-0">
            <div className="text-[15px] font-medium text-brand">Təxmini illik bərpa oluna bilən enerji · {sc.label} ssenari</div>
            <div className="mt-2 flex flex-wrap items-baseline gap-x-3">
              <span className="num text-[44px] leading-none font-semibold tracking-[-1.4px] text-brand sm:text-[48px]">{num(sc.total_annual_kwh)}</span>
              <span className="text-[17px] font-medium text-body">kVt·saat/il</span>
            </div>
            <p className="mt-3 text-[15px] text-body">
              Ümumi istehlakın <span className="num font-semibold text-heading">{pct(sc.share_of_consumption)}</span>-i
              {tariffSet && sc.total_annual_azn != null && (
                <>
                  {' '}· təxminən <span className="num font-semibold text-heading">{num(sc.total_annual_azn)} AZN/il</span>
                </>
              )}
              .
            </p>
          </div>
          <Ring share={sc.share_of_consumption ?? 0} />
        </div>
        <ol className="mt-7 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {steps.map((x, i) => (
            <li key={x.label} className="rounded-[14px] bg-surface p-4">
              <div className="flex items-center gap-2 text-[13px] text-body">
                <span className="num grid size-5 place-items-center rounded-full bg-page text-[11px] text-muted">{i + 1}</span>
                {x.label}
              </div>
              <div className={`num mt-1.5 text-[22px] font-semibold tracking-[-0.4px] ${x.tone}`}>
                {num(x.value)} <span className="text-[13px] font-normal text-body">kVt·saat</span>
              </div>
              <div className="mt-0.5 text-[12px] text-muted">{x.note}</div>
            </li>
          ))}
        </ol>
        <p className="mt-4 text-[13px] text-body">Eyni saat birdən çox tədbirə aid edilmir, ona görə ikiqat sayılma yoxdur. Təxmini qənaət + əlavə simulyasiya qənaəti = yuxarıdakı illik dəyər.</p>
      </section>

      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <section aria-labelledby="measures-h">
          <div className="flex items-baseline justify-between gap-3">
            <h2 id="measures-h" className="text-[18px] font-semibold text-heading">Qənaət tədbirləri</h2>
            <span className="text-[13px] text-muted">illik qənaətə görə</span>
          </div>
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            {active.map((it) => (
              <MeasureCard key={it.key} it={it} item={itemOf(it.key)} scenario={scenario} tariffSet={tariffSet} />
            ))}
          </div>
          {active.length === 0 && <p className="rounded-[18px] border border-border bg-surface p-6 text-center text-[14px] text-body">Bu parametrlərlə qənaət imkanı hesablanmadı.</p>}
          {zero.length > 0 && (
            <p className="mt-4 text-[13px] text-muted">
              Hazırda qənaət göstərməyən tədbirlər: {zero.map((it) => measure(it).title).join(', ')}. Bu datasetdə onlara uyğun artıq istehlak tapılmayıb.
            </p>
          )}
        </section>

        <aside className="space-y-4">
          <section className="rounded-[18px] border border-border bg-surface p-5">
            <h2 className="text-[16px] font-semibold text-heading">Ssenarilər</h2>
            <p className="mt-1 mb-4 text-[13px] text-body">Ssenarilər yalnız bərpa fərziyyələri ilə fərqlənir.</p>
            <ScenarioBars res={res} scenario={scenario} onPick={setScenario} />
          </section>

          <section className="rounded-[18px] border border-border bg-surface p-5">
            <h2 className="flex items-center gap-2 text-[16px] font-semibold text-heading">
              <Wallet size={17} className="text-brand" aria-hidden /> Maliyyə qənaəti
            </h2>
            {tariffSet && sc.total_annual_azn != null ? (
              <>
                <div className="num mt-3 text-[28px] font-semibold tracking-[-0.6px] text-brand">
                  {num(sc.total_annual_azn)} <span className="text-[14px] font-normal text-body">AZN/il</span>
                </div>
                <p className="num mt-1 text-[13px] text-muted">Tarif: {num(st.tariff_azn_per_kwh, 3)} AZN/kVt·saat (vahid tarif — Tənzimləmələr)</p>
                {paybacks.length > 0 && (
                  <ul className="mt-3 space-y-1.5 border-t border-border pt-3 text-[13px]">
                    {paybacks.map((i) => {
                      const it = ints.find((x) => x.key === i.key)
                      return (
                        <li key={i.key} className="flex justify-between gap-2">
                          <span className="text-body">{it ? measure(it).title : i.name}</span>
                          <span className="num whitespace-nowrap text-heading">{num(i.payback_years, 1)} il</span>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </>
            ) : (
              <>
                <p className="mt-2 text-[13.5px] leading-relaxed text-body">Maliyyə qənaəti yalnız etibarlı tarif daxil edildikdə hesablanır. Tarif avtomatik təyin edilmir.</p>
                <button className="ds-btn ds-btn-secondary ds-btn-sm mt-4" onClick={() => setSettingsOpen(true)}>
                  Tarifi daxil et
                </button>
              </>
            )}
          </section>

          <section className="rounded-[18px] border border-border bg-surface p-5">
            <h2 className="flex items-center gap-2 text-[16px] font-semibold text-heading">
              <Leaf size={17} className="text-brand" aria-hidden /> CO₂ azalması
            </h2>
            {co2 != null ? (
              <>
                <div className="num mt-3 text-[28px] font-semibold tracking-[-0.6px] text-heading">
                  {num(co2, 1)} <span className="text-[14px] font-normal text-body">ton/il</span>
                </div>
                <p className="mt-1 text-[13px] text-muted">Mənbə: {efSource}</p>
              </>
            ) : (
              <p className="mt-2 text-[13.5px] leading-relaxed text-body">Sənədləşdirilmiş emissiya əmsalı və mənbəyi daxil edildikdə hesablanır.</p>
            )}
          </section>
        </aside>
      </div>

      <div className="mt-8 space-y-4">
        <Disclosure title="Tədbirlər üzrə ssenari müqayisəsi" hint="Hər tədbirin üç ssenaridə illik qənaəti">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-[14px]">
              <thead>
                <tr className="border-b border-border">
                  <th className="py-2.5 pr-4 font-medium text-muted">Tədbir</th>
                  {SCN.map((k) => (
                    <th key={k} className="py-2.5 pr-4 text-right font-medium text-muted">
                      {res.scenarios[k].label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {ints.map((it) => (
                  <tr key={it.key} className="border-b border-border">
                    <td className="py-2.5 pr-4 text-heading">{measure(it).title}</td>
                    {SCN.map((k) => (
                      <td key={k} className="num py-2.5 pr-4 text-right text-heading">
                        {num(itemOf(it.key, k)?.annual_kwh)}
                      </td>
                    ))}
                  </tr>
                ))}
                <tr>
                  <td className="py-2.5 pr-4 font-semibold text-heading">Cəmi, kVt·saat/il</td>
                  {SCN.map((k) => (
                    <td key={k} className="num py-2.5 pr-4 text-right font-semibold text-heading">
                      {num(res.scenarios[k].total_annual_kwh)}
                    </td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
          <div className="mt-5 flex flex-wrap items-center gap-3">
            <button className="ds-btn ds-btn-secondary ds-btn-sm" onClick={() => setSaved({ label: `${sc.label} · ${new Date().toLocaleTimeString('az-AZ', { hour: '2-digit', minute: '2-digit' })}`, res })}>
              <Bookmark size={14} /> Müqayisə üçün saxla
            </button>
            {!saved && <span className="text-[13px] text-muted">Cari nəticəni saxlayın, sonra parametrləri dəyişib müqayisə edin.</span>}
          </div>
          {saved && (
            <div className="mt-4 rounded-[16px] bg-page p-5">
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-[15px] font-semibold text-heading">Saxlanılmış nəticə ilə müqayisə</h3>
                <button className="grid size-8 place-items-center rounded-full text-muted hover:text-heading" onClick={() => setSaved(null)} aria-label="Saxlanılmış nəticəni sil">
                  <X size={16} />
                </button>
              </div>
              <p className="text-[13px] text-muted">{saved.label}</p>
              <table className="mt-3 w-full text-left text-[14px]">
                <thead>
                  <tr className="border-b border-border">
                    <th className="py-2 pr-4 font-medium text-muted" />
                    <th className="py-2 pr-4 text-right font-medium text-muted">Saxlanılmış</th>
                    <th className="py-2 text-right font-medium text-muted">Cari</th>
                  </tr>
                </thead>
                <tbody>
                  {SCN.map((k) => (
                    <tr key={k} className="border-b border-border">
                      <td className="py-2 pr-4 text-body">{res.scenarios[k].label}, kVt·saat/il</td>
                      <td className="num py-2 pr-4 text-right text-heading">{num(saved.res.scenarios[k].total_annual_kwh)}</td>
                      <td className="num py-2 text-right font-semibold text-heading">{num(res.scenarios[k].total_annual_kwh)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Disclosure>

        <Disclosure title="Ssenarilər necə hesablanır" hint="Fərziyyələr və məhdudiyyətlər" icon={Info}>
          <ul className="space-y-3 text-[14px] leading-relaxed text-body">
            <li>
              <span className="font-medium text-heading">Əsas:</span> hər tədbirin uyğun artıq enerjisi × onun bərpa əmsalı.
            </li>
            <li>
              <span className="font-medium text-heading">Ehtiyatlı:</span> uyğun enerjinin aşağı qiymətləndirməsi, bərpa əmsalları
              {factor('conservative') != null && <> × {num(factor('conservative'), 2)}</>}.
            </li>
            <li>
              <span className="font-medium text-heading">Optimist:</span> uyğun enerjinin yuxarı qiymətləndirməsi, bərpa əmsalları
              {factor('optimistic') != null && <> × {num(factor('optimistic'), 2)}</>} (ən çox 95%).
            </li>
            <li>{res.overlap_method}</li>
            <li>
              Bütün kVt·saat dəyərləri backend tərəfindən deterministik hesablanır və aşkarlanmış artıq istehlakla ({kwh(res.detected_excess_kwh)}) məhdudlaşır — insan sayına əsaslanan simulyasiya qatı istisnadır.
            </li>
            <li>Bərpa əmsalları dəyişdirilə bilən fərziyyələrdir, ölçülmüş səmərəlilik deyil. Real qənaət tətbiqdən sonra yeni məlumatla yoxlanılmalıdır.</li>
          </ul>
        </Disclosure>
      </div>

      <Dialog open={settingsOpen} onClose={() => setSettingsOpen(false)} title="Qənaət parametrləri" sub="Dəyişikliklər nəticəyə dərhal tətbiq olunur" wide>
        <div className="space-y-8">
          <section>
            <div className="flex items-center justify-between gap-3">
              <h3 className="flex items-center gap-2 text-[15px] font-semibold text-heading">
                <Wallet size={16} className="text-brand" /> Elektrik tarifi
              </h3>
              <InfoPop label="Tarif haqqında">
                Tarif avtomatik təyin edilmir. Tarif Şurasının rəsmi qərarına görə istehlakçı kateqoriyasını, qüvvəyə minmə tarixini və ƏDV-nin daxil olub-olmamasını yoxlayıb daxil edin.
              </InfoPop>
            </div>
            <div className="mt-3 max-w-[360px]">
              <NumberField label="Tarif" suffix="AZN/kVt·saat" placeholder="Tarifinizi daxil edin" value={tariffText} onChange={setTariff} invalid={tariffInvalid} />
              {tariffInvalid && <p className="mt-1.5 text-[13px] text-danger">Sıfırdan böyük rəqəm daxil edin.</p>}
            </div>
          </section>

          <section>
            <h3 className="text-[15px] font-semibold text-heading">Tədbirlər: bərpa əmsalı və tətbiq xərci</h3>
            <p className="mt-1 text-[13px] text-muted">Bərpa əmsalı uyğun artıq enerjinin aradan qaldırıla biləcəyi ehtimal olunan paydır — dəyişdirilə bilən fərziyyə, ölçülmüş səmərəlilik deyil.</p>
            <ul className="mt-4 divide-y divide-border rounded-[14px] border border-border">
              {ints.map((it) => {
                const rec = st.recovery_overrides[it.key] ?? it.recovery
                return (
                  <li key={it.key} className="grid items-end gap-4 p-4 md:grid-cols-[1fr_220px]">
                    <label className="block">
                      <span className="flex justify-between gap-3 text-[14px]">
                        <span className="font-medium text-heading">{measure(it).title}</span>
                        <span className="num font-semibold text-heading">{Math.round(rec * 100)}%</span>
                      </span>
                      <input type="range" min={0} max={0.95} step={0.05} value={rec} aria-label={`${measure(it).title} bərpa əmsalı`} onChange={(e) => setRec(it.key, +e.target.value)} className="mt-2 w-full accent-[#176B49]" />
                    </label>
                    <NumberField label="Tətbiq xərci" suffix="AZN" placeholder="Smeta üzrə" value={costText[it.key] ?? ''} onChange={(v) => setCost(it.key, v)} />
                  </li>
                )
              })}
            </ul>
          </section>

          <section>
            <h3 className="flex items-center gap-2 text-[15px] font-semibold text-heading">
              <Lightbulb size={16} className="text-brand" /> İnsan sayına əsaslanan idarəetmə (simulyasiya)
            </h3>
            <p className="mt-1 text-[13px] text-muted">Yalnız heç bir tapıntıya düşməyən aşağı doluluqlu iş saatlarına tətbiq olunur, ona görə tapıntılara əsaslanan qənaətlə üst-üstə düşmür.</p>
            <label className="mt-4 flex items-center gap-3 text-[14px] text-heading">
              <span className="relative inline-flex">
                <input type="checkbox" role="switch" className="peer sr-only" checked={st.occupancy_control_enabled} onChange={(e) => setSt((s) => ({ ...s, occupancy_control_enabled: e.target.checked }))} />
                <span className="h-6 w-11 rounded-full bg-border transition-colors peer-checked:bg-brand peer-focus-visible:ring-2 peer-focus-visible:ring-brand/30" />
                <span className="absolute top-0.5 left-0.5 size-5 rounded-full bg-white shadow transition-transform peer-checked:translate-x-5" />
              </span>
              Aktivdir
            </label>
            <div className={`mt-4 grid gap-5 sm:grid-cols-2 ${st.occupancy_control_enabled ? '' : 'pointer-events-none opacity-50'}`}>
              <label className="block">
                <span className="flex justify-between text-[14px]">
                  <span className="text-body">İşıqlandırma/rozetka yükündə azalma</span>
                  <span className="num font-semibold text-heading">{Math.round(st.occupancy_control_reduction * 100)}%</span>
                </span>
                <input type="range" min={0} max={0.6} step={0.05} className="mt-2 w-full accent-[#176B49]" value={st.occupancy_control_reduction} onChange={(e) => setSt((s) => ({ ...s, occupancy_control_reduction: +e.target.value }))} />
              </label>
              <label className="block">
                <span className="flex justify-between text-[14px]">
                  <span className="text-body">Aşağı doluluq həddi (tipik dəyərin)</span>
                  <span className="num font-semibold text-heading">{Math.round(st.low_occupancy_ratio * 100)}%</span>
                </span>
                <input type="range" min={0.2} max={0.9} step={0.05} className="mt-2 w-full accent-[#176B49]" value={st.low_occupancy_ratio} onChange={(e) => setSt((s) => ({ ...s, low_occupancy_ratio: +e.target.value }))} />
              </label>
            </div>
            <p className="mt-3 text-[13px] text-muted">İşıqlandırma və rozetka payı: {pct(st.occupancy_lighting_share)} (avadanlıq faylından).</p>
          </section>

          <section>
            <h3 className="flex items-center gap-2 text-[15px] font-semibold text-heading">
              <Leaf size={16} className="text-brand" /> Emissiya əmsalı
            </h3>
            <div className="mt-3 grid gap-5 sm:grid-cols-2">
              <NumberField label="Əmsal" suffix="kq CO₂/kVt·saat" placeholder="Sənədləşdirilmiş dəyər" value={efText} onChange={setEf} invalid={efText.trim() !== '' && !efSet} />
              <label className="block">
                <span className="text-[14px] font-medium text-heading">Mənbə</span>
                <input
                  className="mt-2 h-12 w-full rounded-[12px] border border-border bg-surface px-4 text-[15px] text-heading outline-none placeholder:text-muted focus:border-brand"
                  placeholder="Məsələn, rəsmi hesabat və ili"
                  value={efSource}
                  onChange={(e) => setEfSource(e.target.value)}
                />
              </label>
            </div>
            <p className="mt-2 text-[13px] text-muted">Əmsal avtomatik təyin edilmir; CO₂ yalnız əmsal və mənbə daxil edildikdə hesablanır.</p>
          </section>

          <div className="flex justify-between border-t border-border pt-5">
            <button className="ds-btn ds-btn-secondary ds-btn-sm" onClick={resetAll}>
              <RotateCcw size={14} /> Standart dəyərlər
            </button>
            <button className="ds-btn ds-btn-primary ds-btn-sm" onClick={() => setSettingsOpen(false)}>
              Hazırdır
            </button>
          </div>
        </div>
      </Dialog>
    </div>
  )
}

export default function Savings() {
  return (
    <NeedsAnalysis>
      <SavingsInner />
    </NeedsAnalysis>
  )
}
