import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { Area, Bar, BarChart, CartesianGrid, Cell, ComposedChart, LabelList, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import {
  BrainCircuit, Calculator, ChevronDown, Database, Download, FlaskConical, Info, ScanSearch, Scale, TrendingDown, UserCheck, type LucideIcon,
} from 'lucide-react'
import '@fontsource-variable/hanken-grotesk'
import { api, type Synthetic } from '../lib/api'
import type { WasteEvent } from '../lib/types'
import { ensureTimeseries, useApp, setPageState } from '../state/store'
import { useCompletedAnalysis } from '../components/AnalysisState'
import { AXIS2 as AXIS, PAL } from '../components/charts/Panel'
import { dateAz, num, pct } from '../lib/format'

/* ------------------------------------------------------------------ static content */

const STAGES: { title: string; text: string; icon: LucideIcon }[] = [
  { title: 'Məlumatların hazırlanması', text: 'Fayl tanınır, yoxlanılır, təmizlənir və saatlıq sıraya çevrilir.', icon: Database },
  { title: 'Normal istehlakın öyrənilməsi', text: 'Saat, təqvim, hava və insan sayı nəzərə alınmaqla binanın gözlənilən istehlakı öyrənilir.', icon: BrainCircuit },
  { title: 'Anomaliyaların aşkarlanması', text: 'Davamlı artıq istehlak dövrləri tapılır və bir neçə müstəqil üsulla yoxlanılır.', icon: ScanSearch },
  { title: 'Tövsiyə və optimallaşdırma', text: 'Artıq həcm hesablanır, tədbirlər, qənaət ssenariləri və qısa müddətli proqnoz hazırlanır.', icon: TrendingDown },
]

/** The detailed pipeline (technical section). */
const PIPE = [
  ['Qəbul', 'Başlıq sətri və sütunların avtomatik tanınması (AZ/EN adlar, Excel/CSV, ondalıq vergül, BOM).'],
  ['Yoxlama', 'Boşluqlar, dublikatlar, çatışmayan saatlar, mənfi/sıfır dəyərlər, təqvim uyğunsuzluğu. Ekstremal dəyərlər silinmir.'],
  ['Əlamətlər', 'Saat, təqvim, rejim, temperatur (HDD/CDD, 24/72 saatlıq orta — istilik ətaləti), insan sayı. Eyni saatın enerjisi və təqvim mövqeyi istifadə olunmur.'],
  ['Təmiz təlim dəsti', 'Aşağı kvantil modeli + gündəlik CUSUM seqmentləri ilə şübhəli dövrlər təlimdən çıxarılır; hər temperatur zolağında ən azı 45% gün saxlanılır.'],
  ['Baza xətti', 'HGB (L1), Huber reqressiya, kontekstual median profil — üçünün medianı “gözlənilən istehlak”dır.'],
  ['Seqmentasiya', 'Gün hissələri üzrə gündəlik qalıqlar: max-sum/CUSUM nüvələri, sərhəd genişləndirmə, normal intervalda və səviyyə dəyişikliyində bölmə.'],
  ['Rejimlərarası qayda', 'Qeyri-iş günləri eyni temperaturda boş iş günü gecələri ilə müqayisə olunur (sistematik təkrarlanan israf).'],
  ['Təsdiq', 'Alternativ baza xətləri, kNN oxşar saatlar, Isolation Forest (köməkçi) — razılaşma sayı və evristik etibar.'],
  ['Hesablama', 'Artıq = maska üzrə Σ(faktiki − gözlənilən); qeyri-müəyyənlik aralığı = metodlar arası fərq + statistik səs-küy.'],
  ['Proqnoz', 'Təqvim profili modelləri sürüşən başlanğıclı xronoloji geriyə yoxlama ilə seçilir; qeyri-müəyyənlik intervalı yoxlama xətalarından qurulur. Gələcək hava məlumatı istifadə olunmur.'],
  ['Süni intellekt şərhi', 'Lokal dil modeli yalnız yoxlanılmış nəticələrin qısa xülasəsini görür; onun cavabındakı rəqəmlər və sübut ID-ləri analizlə yoxlanılır.'],
  ['Hesabat', 'Rəsmi formatlı tapıntılar cədvəli, rəsmi gün hissələri, sübut ID-ləri və dataset barmaq izi.'],
]

const TYPE_AZ: Record<string, string> = {
  cooling: 'Soyutma səmərəsizliyi',
  heating: 'İsitmə / qızdırıcı',
  degradation: 'Tədrici pisləşmə',
  night: 'Gecə yükü',
  early: 'Erkən start',
  evening: 'Gec söndürmə',
  weekend_period: 'Qeyri-iş günü dövrü',
  spike: 'Qısa sıçrayış',
  allday: 'Bütün gün sabit yük',
}

const ABLATION: { key: 'naive_threshold' | 'hybrid_all_candidates' | 'hybrid_selected'; name: string; detail: string; color: string }[] = [
  { key: 'naive_threshold', name: 'Sadə hədd üsulu', detail: 'Gün hissəsi ortası + 2σ; hava və insan sayı nəzərə alınmır', color: '#CBD5CE' },
  { key: 'hybrid_all_candidates', name: 'Hibrid model', detail: 'Bütün namizədlər, seçim filtri olmadan', color: '#73A88A' },
  { key: 'hybrid_selected', name: 'Wattson AI', detail: 'Hibrid model + tapıntı seçimi', color: '#176B49' },
]

type HeldOut = { seed: number; aggregate: Record<string, number>; recall_by_type: Record<string, number> }
type SynFull = Synthetic & { held_out_seeds?: HeldOut[] }

/** Developer-only diagnostics: enable with ?dev=1 (shared flag with the reports page), disable with ?dev=0. */
function useDevMode() {
  const [dev] = useState(() => {
    const q = new URLSearchParams(window.location.search).get('dev')
    try {
      if (q === '1') localStorage.setItem('wattson.dev', '1')
      if (q === '0') localStorage.removeItem('wattson.dev')
      return localStorage.getItem('wattson.dev') === '1'
    } catch {
      return q === '1'
    }
  })
  return dev
}

function useNarrow() {
  const [n, setN] = useState(() => window.innerWidth < 640)
  useEffect(() => {
    const on = () => setN(window.innerWidth < 640)
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  return n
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

function SectionTitle({ title, sub }: { title: string; sub?: ReactNode }) {
  return (
    <div className="max-w-[720px]">
      <h2 className="text-[22px] font-semibold tracking-[-0.4px] text-heading sm:text-[24px]">{title}</h2>
      {sub && <p className="mt-2 text-[15.5px] leading-relaxed text-body">{sub}</p>}
    </div>
  )
}

function Th({ children, right }: { children?: ReactNode; right?: boolean }) {
  return <th className={`py-2.5 pr-4 text-[13px] font-medium text-muted ${right ? 'text-right' : ''}`}>{children}</th>
}
function Td({ children, right, strong }: { children: ReactNode; right?: boolean; strong?: boolean }) {
  return <td className={`num py-2.5 pr-4 text-[14px] ${right ? 'text-right' : ''} ${strong ? 'font-semibold text-heading' : 'text-heading'}`}>{children}</td>
}

/* ------------------------------------------------------------------ waste detection chart */

interface DayPoint {
  h: string
  actual: number | null
  expected: number
  band: [number, number] | null
  flagged: boolean
}

/** Hourly profile of the most affected day of a real finding (hours the analysis assigned to that finding). */
function useEventDay(ev: WasteEvent | null) {
  const ts = useApp((s) => s.ts)
  return useMemo(() => {
    if (!ts || !ev) return null
    const byDay = new Map<string, number>()
    ts.event.forEach((eid, i) => {
      if (eid !== ev.eid) return
      const act = ts.actual[i]
      if (act == null) return
      const d = ts.ts[i].slice(0, 10)
      byDay.set(d, (byDay.get(d) ?? 0) + (act - ts.expected[i]))
    })
    if (!byDay.size) return null
    const [day] = [...byDay.entries()].sort((a, b) => b[1] - a[1])[0]
    const pts: DayPoint[] = []
    ts.ts.forEach((t, i) => {
      if (!t.startsWith(day)) return
      const act = ts.actual[i]
      const flagged = ts.event[i] === ev.eid && act != null && act > ts.expected[i]
      pts.push({ h: t.slice(11, 16), actual: act, expected: ts.expected[i], band: flagged ? [ts.expected[i], act as number] : null, flagged })
    })
    const excess = pts.reduce((s, p) => s + (p.flagged && p.actual != null ? p.actual - p.expected : 0), 0)
    return { day, pts, excess }
  }, [ts, ev])
}

function DayTip({ active, payload, label }: { active?: boolean; payload?: { payload: DayPoint }[]; label?: string }) {
  if (!active || !payload?.length) return null
  const p = payload[0].payload
  return (
    <div className="rounded-[14px] border border-border bg-surface px-4 py-3 text-[13px] shadow-[var(--shadow-pop)]">
      <div className="mb-1.5 font-medium text-heading">Saat {label}</div>
      <div className="flex justify-between gap-6 text-body">
        <span>Faktiki</span>
        <span className="num font-medium text-heading">{p.actual != null ? `${num(p.actual, 1)} kVt·saat` : '—'}</span>
      </div>
      <div className="flex justify-between gap-6 text-body">
        <span>Gözlənilən</span>
        <span className="num font-medium text-heading">{num(p.expected, 1)} kVt·saat</span>
      </div>
      {p.flagged && p.actual != null && (
        <div className="mt-1 flex justify-between gap-6 text-danger">
          <span>Artıq</span>
          <span className="num font-medium">+{num(p.actual - p.expected, 1)} kVt·saat</span>
        </div>
      )}
    </div>
  )
}

function Illustration() {
  return (
    <div>
      <svg viewBox="0 0 600 220" className="w-full" role="img" aria-label="İllüstrativ sxem: faktiki və gözlənilən istehlak">
        <path d="M20 170 C 120 160, 160 90, 240 80 S 380 70, 440 110 S 540 160, 580 165" fill="none" stroke="#A7C9B5" strokeWidth="3" strokeDasharray="6 5" />
        <path d="M240 80 C 300 40, 360 30, 440 110 L 440 110 C 380 70, 300 75, 240 80Z" fill="#DC4545" fillOpacity=".18" />
        <path d="M20 168 C 120 158, 160 88, 240 80 C 300 40, 360 30, 440 110 S 540 158, 580 162" fill="none" stroke="#176B49" strokeWidth="3" />
      </svg>
      <p className="mt-2 text-center text-[13px] text-muted">İllüstrativ sxem — real məlumat deyil</p>
    </div>
  )
}

function WasteExplainer() {
  const a = useApp((s) => s.analysis)!
  const tsReady = useApp((s) => s.ts)
  useEffect(() => {
    ensureTimeseries()
  }, [a.analysis_id])
  const top = useMemo(() => a.events.filter((e) => e.selected).sort((x, y) => y.excess_kwh - x.excess_kwh).slice(0, 3), [a])
  const [pick, setPick] = useState(0)
  const ev = top[pick] ?? null
  const day = useEventDay(ev)
  const max = day ? Math.max(...day.pts.map((p) => Math.max(p.actual ?? 0, p.expected))) : 0

  return (
    <section className="rounded-[20px] bg-surface p-6 shadow-[var(--shadow-ds)] sm:p-8">
      <div className="grid gap-8 lg:grid-cols-[minmax(0,320px)_1fr]">
        <div>
          <h2 className="text-[22px] font-semibold tracking-[-0.4px] text-heading sm:text-[24px]">Enerji israfını necə müəyyən edirik?</h2>
          <p className="mt-3 text-[15.5px] leading-relaxed text-body">
            Sistem hava şəraitini, iş saatlarını və insan sayını nəzərə alaraq gözlənilən istehlakı hesablayır. Davamlı artıq istehlak potensial israf kimi araşdırılır.
          </p>
          <p className="mt-3 text-[14px] leading-relaxed text-muted">Hər müsbət fərq israf sayılmır: qısa və təsadüfi kənarlaşmalar nəzərə alınmır, səbəb isə sahədə təsdiqlənməlidir.</p>
          <ul className="mt-6 space-y-3 text-[14px]">
            <li className="flex items-center gap-3 text-heading">
              <span className="h-[3px] w-6 rounded-full bg-brand" /> Faktiki istehlak
            </li>
            <li className="flex items-center gap-3 text-heading">
              <span className="h-0 w-6 border-t-[3px] border-dashed border-[#A7C9B5]" /> Gözlənilən istehlak
            </li>
            <li className="flex items-center gap-3 text-heading">
              <span className="h-3 w-6 rounded-[4px] bg-danger/20" /> Artıq istehlak
            </li>
          </ul>
        </div>

        <div className="min-w-0">
          {top.length > 0 && (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div className="text-[14px] text-body">
                {day ? (
                  <>
                    <span className="font-medium text-heading">{dateAz(day.day)}</span> · tapıntı dövrü {dateAz(ev!.start)} — {dateAz(ev!.end)}
                  </>
                ) : (
                  'Ölçülmüş məlumat yüklənir…'
                )}
              </div>
              {top.length > 1 && (
                <div className="ds-segmented" aria-label="Tapıntı seçimi">
                  {top.map((e, i) => (
                    <button key={e.eid} className="ds-seg" aria-pressed={pick === i} onClick={() => setPick(i)}>
                      {i + 1}-ci tapıntı
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {day ? (
            <>
              <div className="h-[300px]">
                <ResponsiveContainer>
                  <ComposedChart data={day.pts} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                    <CartesianGrid stroke={PAL.grid} vertical={false} />
                    <XAxis dataKey="h" tick={AXIS} axisLine={false} tickLine={false} interval={2} />
                    <YAxis tick={AXIS} axisLine={false} tickLine={false} width={44} domain={[0, Math.ceil(max * 1.08)]} tickFormatter={(v) => num(v)} />
                    <Tooltip content={<DayTip />} cursor={{ stroke: '#CBD5CE' }} />
                    <Area dataKey="band" stroke="none" fill="#DC4545" fillOpacity={0.2} isAnimationActive={false} connectNulls={false} />
                    <Line dataKey="expected" stroke="#A7C9B5" strokeWidth={2.5} strokeDasharray="6 5" dot={false} isAnimationActive={false} />
                    <Line dataKey="actual" stroke="#176B49" strokeWidth={2.5} dot={false} isAnimationActive={false} />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
              <p className="mt-3 text-[13.5px] text-body">
                Ölçülmüş saatlıq məlumat və model qiymətləndirməsi. Bu gün tapıntıya aid saatlarda artıq istehlak:{' '}
                <span className="num font-semibold text-danger">{num(day.excess, 0)} kVt·saat</span>.
              </p>
            </>
          ) : !tsReady && top.length > 0 ? (
            <div className="grid h-[300px] place-items-center text-[14px] text-muted">Yüklənir…</div>
          ) : (
            <Illustration />
          )}
        </div>
      </div>
    </section>
  )
}

/* ------------------------------------------------------------------ evaluation */

function Metric({ label, value, text }: { label: string; value: string; text: string }) {
  return (
    <div className="rounded-[20px] bg-surface p-6 shadow-[var(--shadow-ds)]">
      <div className="text-[15px] font-medium text-heading">{label}</div>
      <div className="num mt-2 text-[40px] leading-none font-semibold tracking-[-1px] text-brand">{value}</div>
      <p className="mt-3 text-[14px] leading-relaxed text-body">{text}</p>
    </div>
  )
}

function AblationChart({ syn }: { syn: SynFull }) {
  const abl = syn.ablation
  if (!abl) return null
  const narrow = useNarrow()
  const data = ABLATION.filter((x) => abl[x.key]).map((x) => ({ ...x, f1: abl[x.key].f1 }))
  return (
    <section className="rounded-[20px] bg-surface p-6 shadow-[var(--shadow-ds)]">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-[18px] font-semibold text-heading">Yanaşmaların müqayisəsi · F1</h3>
        <span className="text-[13px] text-muted">Eyni test dəsti, {syn.scenarios.length} ssenari</span>
      </div>
      <div className="mt-4 h-[180px]">
        <ResponsiveContainer>
          <BarChart data={data} layout="vertical" margin={{ top: 0, right: 56, bottom: 0, left: 0 }} barCategoryGap={12}>
            <XAxis type="number" domain={[0, 1]} hide />
            <YAxis type="category" dataKey="name" tick={{ ...AXIS, fontSize: narrow ? 12 : 14, fill: '#142E24' }} axisLine={false} tickLine={false} width={narrow ? 104 : 130} />
            <Bar dataKey="f1" radius={[0, 8, 8, 0]} isAnimationActive={false} background={{ fill: '#F5F6F4', radius: 8 }}>
              {data.map((d) => (
                <Cell key={d.key} fill={d.color} />
              ))}
              <LabelList dataKey="f1" position="right" formatter={(v) => num(Number(v), 2)} style={{ fontSize: 14, fill: '#142E24', fontWeight: 600 }} />
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
      <p className="mt-3 text-[13.5px] leading-relaxed text-body">
        Sadə hədd yay soyutmasını israf sayır və dövr sərhədlərini səhv qiymətləndirir. Bu müqayisə bir test dəsti üzrədir, ona görə yuxarıdakı orta göstəricidən bir qədər fərqlənə bilər.
      </p>
    </section>
  )
}

function BaselineChart({ models }: { models: Record<string, { wape: number }> }) {
  const data = Object.entries(models)
    .map(([name, m]) => ({ name, wape: m.wape }))
    .sort((a, b) => b.wape - a.wape)
  const narrow = useNarrow()
  const best = Math.min(...data.map((d) => d.wape))
  return (
    <div className="h-[230px]">
      <ResponsiveContainer>
        <BarChart data={data} layout="vertical" margin={{ top: 0, right: narrow ? 44 : 56, bottom: 0, left: 0 }} barCategoryGap={8}>
          <XAxis type="number" hide />
          <YAxis type="category" dataKey="name" tick={{ ...AXIS, fontSize: narrow ? 11 : 13, fill: '#142E24' }} axisLine={false} tickLine={false} width={narrow ? 130 : 190} />
          <Bar dataKey="wape" radius={[0, 8, 8, 0]} isAnimationActive={false}>
            {data.map((d) => (
              <Cell key={d.name} fill={d.wape === best ? '#176B49' : d.wape > 0.5 ? '#CBD5CE' : '#A6C5B2'} />
            ))}
            <LabelList dataKey="wape" position="right" formatter={(v) => pct(Number(v), 1)} style={{ fontSize: 13, fill: '#142E24', fontWeight: 600 }} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  )
}

/* ------------------------------------------------------------------ page */

const GENERAL_LIMITS = [
  'Ölçmələr adətən bina səviyyəsində ümumi sayğacdandır; tapıntını konkret avadanlığa və ya mərtəbəyə aid etmək mümkün deyil.',
  'Səbəblər mühəndis fərziyyəsidir və sahədə yoxlanılmalıdır.',
  'Etibar göstəricisi evristik birləşmədir, düzgünlük ehtimalı deyil.',
]

function MethodologyInner() {
  const a = useCompletedAnalysis()
  const dev = useDevMode()
  const [syn, setSyn] = useState<SynFull | null | undefined>(undefined)
  useEffect(() => {
    api
      .validation()
      .then((v) => setSyn(v.synthetic as SynFull | null))
      .catch(() => setSyn(null))
    setPageState({ page: 'methodology' })
  }, [a?.analysis_id])
  const cv = a?.validation_metadata.baseline_cv
  const held = syn?.held_out_seeds ?? []
  const nSets = held.length

  const downloadReport = () => {
    if (!a) return
    const report = {
      analysis_id: a.analysis_id,
      created_at: a.created_at,
      model_version: a.model_version,
      dataset_fingerprint: a.dataset_fingerprint,
      model_parameters: a.model_parameters,
      software: a.software,
      timings_s: a.timings_s,
      baseline_cv: cv,
      synthetic_validation: syn ?? null,
      limitations: a.limitations,
    }
    const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 1)], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `WattsonAI_texniki_hesabat_${a.analysis_id}.json`
    link.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="type-home mx-auto max-w-[1200px]">
      <header>
        <h1 className="text-[30px] leading-tight font-semibold tracking-[-0.8px] text-heading sm:text-[34px]">Wattson AI necə işləyir?</h1>
        <p className="mt-2 text-[16px] text-body">Enerji məlumatlarından əsaslandırılmış qərarlara.</p>
      </header>

      {/* four-stage workflow */}
      <ol className="relative mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <span aria-hidden className="absolute top-[46px] right-[12%] left-[12%] hidden h-px bg-border lg:block" />
        {STAGES.map((s, i) => (
          <motion.li
            key={s.title}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.3, delay: i * 0.06 }}
            className="relative rounded-[20px] bg-surface p-6 shadow-[var(--shadow-ds)]"
          >
            <span className="grid size-12 place-items-center rounded-[16px] bg-brand-soft text-brand">
              <s.icon size={22} strokeWidth={1.75} />
            </span>
            <div className="mt-5 text-[13px] font-medium text-muted">{i + 1}-ci mərhələ</div>
            <h3 className="mt-0.5 text-[18px] font-semibold text-heading">{s.title}</h3>
            <p className="mt-2 text-[14px] leading-relaxed text-body">{s.text}</p>
          </motion.li>
        ))}
      </ol>

      <div className="mt-12">
        {a ? (
          <WasteExplainer />
        ) : (
          <p className="rounded-[18px] border border-border bg-surface px-6 py-5 text-[14px] leading-relaxed text-body">
            Dataset analiz edildikdən sonra burada binanızın öz tapıntısı üzərində israfın necə müəyyən edildiyi addım-addım göstəriləcək.
          </p>
        )}
      </div>

      {/* evaluation */}
      <div className="mt-14">
        <SectionTitle
          title="Modeli necə yoxlamışıq"
          sub={
            <>
              Məlum israf hadisələri yerləşdirilmiş sintetik məlumat üzərində{nSets > 1 ? `, ${nSets} gizli saxlanılmış test dəstinin ortası` : ''}. Bu, real binalarda təsdiqlənmiş dəqiqlik deyil.
            </>
          }
        />
        {syn === undefined ? (
          <p className="mt-6 text-[14px] text-muted">Yüklənir…</p>
        ) : syn === null ? (
          <p className="mt-6 rounded-[20px] bg-surface p-6 text-[14px] text-body">Sintetik yoxlama nəticələri hələ mövcud deyil.</p>
        ) : (
          <>
            <div className="mt-6 grid gap-4 md:grid-cols-3">
              <Metric label="Dəqiqlik (precision)" value={pct(syn.aggregate.precision, 0)} text="Sistemin tapdığı hadisələrin nə qədəri həqiqətən yerləşdirilmiş israf idi." />
              <Metric label="Tamlıq (recall)" value={pct(syn.aggregate.recall, 0)} text="Yerləşdirilmiş israf hadisələrinin nə qədəri tapıldı." />
              <Metric label="F1 göstəricisi" value={num(syn.aggregate.f1, 2)} text="Dəqiqlik və tamlığın balanslaşdırılmış göstəricisi, 0-dan 1-ə qədər. Faiz dəqiqliyi deyil." />
            </div>
          </>
        )}
      </div>

      {/* trust */}
      <div className="mt-14">
        <SectionTitle title="Etibar və şəffaflıq" />
        <div className="mt-6 grid gap-4 md:grid-cols-3">
          {(
            [
              [Calculator, 'Məlumata əsaslanan hesablamalar', 'Bütün kVt·saat dəyərlərini riyazi və maşın öyrənməsi modelləri hesablayır. Dil modeli yalnız nəticələri izah edir, rəqəm hesablamır.'],
              [UserCheck, 'İnsan nəzarəti', 'Avadanlıq səviyyəsində səbəblər fərziyyədir və sahədə yoxlanılmalıdır. Tədbirlər yalnız insan təsdiqi ilə qeydə alınır.'],
              [Scale, 'Ölçmə və simulyasiya ayrılığı', 'Ölçülmüş məlumat, model qiymətləndirməsi və simulyasiya hər yerdə ayrıca işarələnir və bir-birinə qarışdırılmır.'],
            ] as const
          ).map(([Icon, t, d]) => (
            <div key={t} className="rounded-[20px] bg-surface p-6 shadow-[var(--shadow-ds)]">
              <span className="grid size-11 place-items-center rounded-[14px] bg-brand-soft text-brand">
                <Icon size={20} strokeWidth={1.75} />
              </span>
              <h3 className="mt-4 text-[16.5px] font-semibold text-heading">{t}</h3>
              <p className="mt-2 text-[14px] leading-relaxed text-body">{d}</p>
            </div>
          ))}
        </div>
      </div>

      {/* progressive technical details */}
      <div className="mt-14">
        <SectionTitle title="Texniki məlumatlar" sub="Metriklər, çarpaz yoxlama, model müqayisələri, sintetik yoxlama və versiyalar." />
      </div>
      <div className="mt-6 space-y-3">
        <Disclosure title="Yanaşmaların müqayisəsi" hint="Ablasiya: sadə hədd, hibrid model və Wattson AI" icon={Scale}>
          {syn ? <AblationChart syn={syn} /> : <p className="text-[14px] text-body">Sintetik yoxlama nəticələri mövcud deyil.</p>}
          {cv && (
            <div className="mt-6 grid gap-6 border-t border-border pt-6 lg:grid-cols-[minmax(0,300px)_1fr]">
              <div>
                <h3 className="text-[16px] font-semibold text-heading">Kontekst niyə vacibdir</h3>
                <p className="mt-2 text-[14px] leading-relaxed text-body">
                  Yüksək istehlak özlüyündə israf deyil: iyulda soyutma normaldır. Saat, təqvim, hava və insan sayını nəzərə alan modellər “normal”ı qlobal ortadan qat-qat dəqiq proqnozlaşdırır.
                </p>
                <p className="mt-2 text-[13px] text-muted">Bu datasetdə saatlıq proqnoz xətası (WAPE), {cv.folds} zaman blokunda çarpaz yoxlama. Az olan yaxşıdır.</p>
              </div>
              <BaselineChart models={cv.models} />
            </div>
          )}
        </Disclosure>
        {cv && (
        <Disclosure title="İstifadə olunan modellər" hint="Baza xətti modelləri və onların bu datasetdə yoxlanması (MAE, RMSE, WAPE)" icon={BrainCircuit}>
          <p className="text-[14px] leading-relaxed text-body">
            Gözlənilən istehlak üç modelin — HistGradientBoosting (L1), Huber robust reqressiya və kontekstual median profilin — medianıdır. Mövsümi bloklar çıxarıldıqda ağac modelləri ekstrapolyasiya edə bilmədiyi üçün median istifadə olunur. Yekun median bu cədvəldə ayrıca qiymətləndirilməyib.
          </p>
          <p className="mt-2 text-[13px] text-muted">
            {cv.scheme} · {cv.folds} blok · vahid: kVt·saat (saatlıq)
          </p>
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[640px] text-left">
              <thead>
                <tr className="border-b border-border">
                  <Th>Model</Th>
                  <Th right>MAE</Th>
                  <Th right>RMSE</Th>
                  <Th right>Median AE</Th>
                  <Th right>WAPE</Th>
                  <Th right>95% örtük</Th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(cv.models).map(([k, m]) => (
                  <tr key={k} className="border-b border-border last:border-0">
                    <td className="py-2.5 pr-4 text-[14px] font-medium text-heading">{k}</td>
                    <Td right>{num(m.mae, 2)}</Td>
                    <Td right>{num(m.rmse, 2)}</Td>
                    <Td right>{num(m.medae, 2)}</Td>
                    <Td right>{pct(m.wape)}</Td>
                    <Td right>{m.coverage95 !== undefined ? pct(m.coverage95) : '—'}</Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-[13px] text-muted">Qlobal orta və “saat × iş günü ortası” kontekstsiz sadə hədlərdir — onların xətası kontekstin təsirini göstərir.</p>
        </Disclosure>
        )}

        <Disclosure title="Ətraflı test nəticələri" hint="Test dəstləri, enerji dəqiqliyi və hadisə növləri" icon={FlaskConical}>
          {!syn ? (
            <p className="text-[14px] text-body">Sintetik yoxlama nəticələri mövcud deyil.</p>
          ) : (
            <div className="space-y-8">
              <div>
                <h4 className="text-[15px] font-semibold text-heading">Test dəstləri üzrə</h4>
                <div className="mt-2 overflow-x-auto">
                  <table className="w-full min-w-[620px] text-left">
                    <thead>
                      <tr className="border-b border-border">
                        <Th>Test dəsti</Th>
                        <Th right>Dəqiqlik</Th>
                        <Th right>Tamlıq</Th>
                        <Th right>F1</Th>
                        <Th right>Enerji ±30% daxilində</Th>
                        <Th right>Təmiz binada yanlış tapıntı</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {held.map((h, i) => (
                        <tr key={h.seed} className="border-b border-border">
                          <td className="py-2.5 pr-4 text-[14px] text-heading">
                            {i + 1}-ci dəst <span className="text-muted">(seed {h.seed})</span>
                          </td>
                          <Td right>{num(h.aggregate.precision, 2)}</Td>
                          <Td right>{num(h.aggregate.recall, 2)}</Td>
                          <Td right>{num(h.aggregate.f1, 2)}</Td>
                          <Td right>{num(h.aggregate.energy_within_30, 2)}</Td>
                          <Td right>{num(h.aggregate.false_positives_on_clean_building)}</Td>
                        </tr>
                      ))}
                      <tr>
                        <td className="py-2.5 pr-4 text-[14px] font-semibold text-heading">{held.length ? 'Orta' : 'Nəticə'}</td>
                        <Td right strong>{num(syn.aggregate.precision, 2)}</Td>
                        <Td right strong>{num(syn.aggregate.recall, 2)}</Td>
                        <Td right strong>{num(syn.aggregate.f1, 2)}</Td>
                        <Td right strong>{num(syn.aggregate.energy_within_30, 2)}</Td>
                        <Td right strong>{num(syn.aggregate.false_positives_on_clean_building)}</Td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <p className="mt-2 text-[13px] text-muted">
                  Hər dəstdə {syn.scenarios.length} ssenari: hadisələr müxtəlif tarix, müddət, gün hissəsi və intensivliklə yerləşdirilib, biri israfsız “təmiz” binadır. Uyğunluq qaydası: kəsişmə, ən çox 2× uzunluq, düzgün gün hissəsi.
                </p>
              </div>

              <div>
                <h4 className="text-[15px] font-semibold text-heading">Hadisə növləri üzrə tamlıq</h4>
                <p className="mt-1 text-[13px] text-muted">Zəif nəticələr də daxil olmaqla bütün növlər. n — {held.length ? '1-ci dəstdə ' : ''}yerləşdirilmiş hadisə sayı.</p>
                <div className="mt-3 overflow-x-auto">
                  <table className="w-full min-w-[520px] text-left">
                    <thead>
                      <tr className="border-b border-border">
                        <Th>Növ</Th>
                        {held.length ? held.map((h, i) => <Th key={h.seed} right>{`${i + 1}-ci dəst`}</Th>) : <Th right>Tamlıq</Th>}
                        <Th right>n</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {Object.keys(syn.recall_by_type)
                        .sort((x, y) => (syn.recall_by_type[x] ?? 0) - (syn.recall_by_type[y] ?? 0))
                        .map((k) => (
                          <tr key={k} className="border-b border-border last:border-0">
                            <td className="py-2.5 pr-4 text-[14px] text-heading">{TYPE_AZ[k] ?? k}</td>
                            {held.length ? (
                              held.map((h) => {
                                const v = h.recall_by_type[k]
                                return (
                                  <td key={h.seed} className="py-2.5 pr-4 text-right">
                                    <span className="inline-flex items-center gap-2">
                                      <span className="hidden h-1.5 w-20 overflow-hidden rounded-full bg-page sm:inline-block">
                                        <span className={`block h-full rounded-full ${v != null && v < 0.7 ? 'bg-[#D99A25]' : 'bg-brand'}`} style={{ width: `${(v ?? 0) * 100}%` }} />
                                      </span>
                                      <span className="num w-10 text-[14px] text-heading">{v != null ? pct(v, 0) : '—'}</span>
                                    </span>
                                  </td>
                                )
                              })
                            ) : (
                              <Td right>{pct(syn.recall_by_type[k], 0)}</Td>
                            )}
                            <Td right>{syn.n_by_type[k] ?? '—'}</Td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {syn.ablation && (
                <div>
                  <h4 className="text-[15px] font-semibold text-heading">Yanaşmaların tam müqayisəsi</h4>
                  <p className="mt-1 text-[13px] text-muted">
                    Eyni test dəsti{syn.seed ? ` (seed ${syn.seed})` : ''}, eyni uyğunluq qaydası.
                  </p>
                  <div className="mt-2 overflow-x-auto">
                    <table className="w-full min-w-[680px] text-left">
                      <thead>
                        <tr className="border-b border-border">
                          <Th>Yanaşma</Th>
                          <Th right>Dəqiqlik</Th>
                          <Th right>Tamlıq</Th>
                          <Th right>F1</Th>
                          <Th right>Enerji ±30%</Th>
                          <Th right>Təmiz binada yanlış tapıntı</Th>
                        </tr>
                      </thead>
                      <tbody>
                        {ABLATION.map((x) => {
                          const m = syn.ablation?.[x.key]
                          return (
                            <tr key={x.key} className="border-b border-border last:border-0">
                              <td className="py-2.5 pr-4 text-[14px]">
                                <div className="font-medium text-heading">{x.name}</div>
                                <div className="text-[12.5px] text-muted">{x.detail}</div>
                              </td>
                              <Td right>{num(m?.precision, 2)}</Td>
                              <Td right>{num(m?.recall, 2)}</Td>
                              <Td right strong>{num(m?.f1, 2)}</Td>
                              <Td right>{num(m?.energy_within_30, 2)}</Td>
                              <Td right>{m?.false_positives_on_clean_building ?? '—'}</Td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                  <p className="mt-2 text-[13px] text-muted">Isolation Forest kVt·saat vermədiyi üçün yalnız köməkçi siqnal kimi istifadə olunur.</p>
                </div>
              )}
            </div>
          )}
        </Disclosure>

        <Disclosure title="Texniki sənədlər" hint="Analiz mərhələləri və texniki hesabat" icon={Database}>
          <ol className="space-y-3">
            {PIPE.map(([t, d], i) => (
              <li key={t} className="flex gap-4">
                <span className="num grid size-7 shrink-0 place-items-center rounded-full bg-brand-soft text-[13px] font-medium text-brand">{i + 1}</span>
                <div>
                  <div className="text-[14.5px] font-medium text-heading">{t}</div>
                  <p className="mt-0.5 text-[14px] leading-relaxed text-body">{d}</p>
                </div>
              </li>
            ))}
          </ol>
          <p className="mt-4 text-[13.5px] text-body">Analiz deterministikdir: eyni giriş, konfiqurasiya və model versiyası eyni nəticəni verir.</p>
          {a && <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-border pt-5">
            <button className="ds-btn ds-btn-secondary ds-btn-sm" onClick={downloadReport}>
              <Download size={14} /> Texniki hesabatı yüklə (JSON)
            </button>
            <span className="text-[13px] text-muted">Model parametrləri, proqram versiyaları, icra vaxtı və yoxlama nəticələri</span>
          </div>}
          {dev && a && (
            <div className="mt-6 rounded-[16px] bg-page p-5">
              <h4 className="flex items-center gap-2 text-[14px] font-semibold text-heading">
                <Info size={15} className="text-brand" /> Tərtibatçı diaqnostikası
              </h4>
              <dl className="mt-3 grid gap-x-6 gap-y-1.5 text-[13px] sm:grid-cols-2">
                {[
                  ...Object.entries(a.model_parameters).map(([k, v]) => [k, String(v)]),
                  ...Object.entries(a.software).map(([k, v]) => [k, String(v)]),
                  ...Object.entries(a.timings_s).map(([k, v]) => [`vaxt: ${k}`, `${v} s`]),
                ].map(([k, v]) => (
                  <div key={k} className="flex justify-between gap-4 border-b border-border py-1">
                    <dt className="text-body">{k}</dt>
                    <dd className="num text-heading">{v}</dd>
                  </div>
                ))}
              </dl>
            </div>
          )}
        </Disclosure>

        <Disclosure title="Modelin məhdudiyyətləri" hint="Nəticələri şərh edərkən nəzərə alın" icon={Info}>
          <ul className="space-y-2.5 text-[14px] leading-relaxed text-body">
            {(a?.limitations ?? GENERAL_LIMITS).map((l) => (
              <li key={l} className="flex gap-3">
                <span className="mt-2 size-1.5 shrink-0 rounded-full bg-brand" />
                {l}
              </li>
            ))}
            <li className="flex gap-3">
              <span className="mt-2 size-1.5 shrink-0 rounded-full bg-brand" />
              Yoxlama sintetik məlumat üzərində aparılıb; real binalarda dəqiqlik məlum deyil və 100% aşkarlama vəd edilmir.
            </li>
            <li className="flex gap-3">
              <span className="mt-2 size-1.5 shrink-0 rounded-full bg-brand" />
              Bir-birinə bitişik, eyni intensivlikli iki müstəqil hadisə bir tapıntı kimi görünə bilər; əksinə, pilləli bir hadisə bir neçə tapıntıya bölünə bilər (həcmlər toplanır).
            </li>
          </ul>
        </Disclosure>
      </div>
    </div>
  )
}

/** General methodology is always available; metrics of a specific dataset appear only for a completed analysis. */
export default function Methodology() {
  return <MethodologyInner />
}
