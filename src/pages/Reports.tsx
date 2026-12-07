import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { AnimatePresence, motion } from 'framer-motion'
import {
  AlertCircle, ArrowUpRight, Check, CheckCircle2, ChevronDown, Code2, Download, Eye, FileArchive, FileSpreadsheet, FileText,
  Loader2, Presentation, RotateCcw, SlidersHorizontal, X, type LucideIcon,
} from 'lucide-react'
import '@fontsource-variable/hanken-grotesk'
import { api, type Synthetic } from '../lib/api'
import { setState, useApp, setPageState } from '../state/store'
import { ConfidenceBar, DaypartTag, NeedsAnalysis } from '../components/ui'
import { dateAz, kwh, num, pct } from '../lib/format'

type Row = Record<string, string | number>
type Official = { rows: Row[]; errors: string[]; fingerprint: string }
type Fmt = 'xlsx' | 'csv' | 'package' | 'presentation' | 'slides'

/** Column order of the official findings table — identical to backend OFFICIAL_COLUMNS. */
const COLS = ['№', 'Başlanğıc tarixi', 'Son tarix', 'Günün hissəsi', 'Artıq istehlak, kVt·saat', 'Ehtimal olunan səbəb', 'Sübut (qısa)']
const MAX_ROWS = 25

/** Official-format rules. Each rule fails when the backend validator reports a matching error. */
const RULES: { label: string; fails: (errors: string[], rows: number) => boolean }[] = [
  { label: 'Rəsmi 7 sütun, düzgün ardıcıllıqla', fails: (e) => e.some((x) => x.startsWith('Sütunlar')) },
  { label: `Ən çox ${MAX_ROWS} sətir`, fails: (e, n) => n > MAX_ROWS || e.some((x) => x.includes('25 sətir')) },
  { label: 'Tarixlər YYYY-MM-DD formatında', fails: (e) => e.some((x) => x.includes('tarix')) },
  { label: 'Yalnız rəsmi gün hissələri', fails: (e) => e.some((x) => x.includes('gün hissəsi')) },
  { label: 'Hər sətirdə sübut', fails: (e) => e.some((x) => x.includes('sübut')) },
]

/** Developer-only tools (presentation exports, preparation checklist): enable with ?dev=1, disable with ?dev=0. */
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

/* ------------------------------------------------------------------ building blocks */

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

function Stat({ label, value, tone }: { label: string; value: ReactNode; tone?: 'danger' }) {
  return (
    <div>
      <div className="text-[13px] text-body">{label}</div>
      <div className={`num mt-1.5 text-[20px] font-semibold tracking-[-0.3px] ${tone === 'danger' ? 'text-danger' : 'text-heading'}`}>{value}</div>
    </div>
  )
}

function StatusPill({ state, count }: { state: 'loading' | 'ok' | 'error'; count: number }) {
  if (state === 'loading')
    return (
      <span className="inline-flex items-center gap-2 text-[13px] text-muted">
        <Loader2 size={14} className="animate-spin" /> Yoxlanılır
      </span>
    )
  return state === 'ok' ? (
    <span className="inline-flex items-center gap-2 text-[13px] font-medium text-brand">
      <CheckCircle2 size={15} /> Format yoxlanıldı
    </span>
  ) : (
    <span className="inline-flex items-center gap-2 text-[13px] font-medium text-danger">
      <AlertCircle size={15} /> {count} düzəliş tələb olunur
    </span>
  )
}

function DownloadCard({ href, icon: Icon, title, text, ext, disabled }: { href: string; icon: LucideIcon; title: string; text: string; ext: string; disabled?: boolean }) {
  return (
    <a
      href={href}
      aria-disabled={disabled}
      className={`group flex items-center gap-4 rounded-[20px] border border-border bg-surface p-6 transition-colors hover:border-brand/40 ${disabled ? 'pointer-events-none opacity-45' : ''}`}
    >
      <span className="grid size-11 shrink-0 place-items-center rounded-[14px] bg-brand-soft text-brand">
        <Icon size={20} strokeWidth={1.75} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span className="text-[15px] font-semibold text-heading">{title}</span>
          <span className="text-[12px] text-muted">{ext}</span>
        </span>
        <span className="mt-0.5 block text-[13.5px] text-body">{text}</span>
      </span>
      <Download size={18} className="shrink-0 text-muted transition-colors group-hover:text-brand" />
    </a>
  )
}

/** Right-side panel or centred modal, both closed with Escape or the backdrop. */
function Overlay({ kind, title, subtitle, onClose, children, footer }: { kind: 'drawer' | 'modal'; title: string; subtitle?: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  const panel =
    kind === 'drawer'
      ? 'fixed inset-y-0 right-0 w-[min(720px,100vw)]'
      : 'fixed inset-x-3 top-[5vh] bottom-[5vh] mx-auto max-w-[1180px] rounded-[20px]'
  return (
    <>
      <motion.div className="fixed inset-0 z-[79] bg-heading/25" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} />
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`type-home z-[80] flex flex-col overflow-hidden bg-page shadow-[-24px_0_60px_rgba(20,46,36,0.14)] ${panel}`}
        initial={kind === 'drawer' ? { x: '100%' } : { opacity: 0, y: 16 }}
        animate={kind === 'drawer' ? { x: 0 } : { opacity: 1, y: 0 }}
        exit={kind === 'drawer' ? { x: '100%' } : { opacity: 0, y: 16 }}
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
        <div className="scroll-thin flex-1 overflow-y-auto p-6">{children}</div>
        {footer && <footer className="flex flex-wrap justify-end gap-3 border-t border-border bg-surface px-6 py-4">{footer}</footer>}
      </motion.div>
    </>
  )
}

/* ------------------------------------------------------------------ preview */

function PreviewTable({ rows }: { rows: Row[] }) {
  if (!rows.length) return <p className="py-10 text-center text-[14px] text-body">Hesabata heç bir tapıntı daxil edilməyib.</p>
  return (
    <div className="overflow-x-auto rounded-[20px] border border-border bg-surface">
      <table className="w-full min-w-[900px] text-left text-[13.5px]">
        <thead>
          <tr className="border-b border-border">
            {COLS.map((c) => (
              <th key={c} className={`px-4 py-3.5 text-[12.5px] font-medium text-muted ${c.startsWith('Artıq') ? 'text-right' : ''}`}>
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={String(r['№'])} className="border-b border-border last:border-0 align-top">
              <td className="num px-4 py-4 text-muted">{r['№']}</td>
              <td className="num px-4 py-4 whitespace-nowrap text-heading">{r['Başlanğıc tarixi']}</td>
              <td className="num px-4 py-4 whitespace-nowrap text-heading">{r['Son tarix']}</td>
              <td className="px-4 py-4">
                <DaypartTag part={String(r['Günün hissəsi'])} />
              </td>
              <td className="num px-4 py-4 text-right font-semibold whitespace-nowrap text-danger">{num(Number(r['Artıq istehlak, kVt·saat']), 1)}</td>
              <td className="max-w-[260px] px-4 py-4 text-body">{r['Ehtimal olunan səbəb']}</td>
              <td className="max-w-[360px] px-4 py-4 text-[13px] text-body">{r['Sübut (qısa)']}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/* ------------------------------------------------------------------ report settings */

function FindingsTab({ include, onToggle, custom, onReset }: { include: string[]; onToggle: (eid: string) => void; custom: boolean; onReset: () => void }) {
  const a = useApp((s) => s.analysis)!
  const events = a.events.slice().sort((x, y) => x.rank - y.rank)
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[14px] text-body">
          {num(include.length)} / {num(events.length)} tapıntı daxil edilib
          {include.length > MAX_ROWS && <span className="text-danger"> · limit {MAX_ROWS}</span>}
        </p>
        {custom && (
          <button className="ds-btn ds-btn-secondary ds-btn-sm" onClick={onReset}>
            <RotateCcw size={14} /> Standart seçim
          </button>
        )}
      </div>
      <ul className="mt-4 space-y-2">
        {events.map((e) => {
          const on = include.includes(e.eid)
          return (
            <li key={e.eid} className={`flex items-center gap-4 rounded-[16px] border bg-surface p-4 transition-colors ${on ? 'border-brand/35' : 'border-border'}`}>
              <label className="relative inline-flex shrink-0 cursor-pointer">
                <input type="checkbox" role="switch" className="peer sr-only" checked={on} onChange={() => onToggle(e.eid)} aria-label={`${e.eid} hesabata daxil et`} />
                <span className="h-6 w-11 rounded-full bg-border transition-colors peer-checked:bg-brand peer-focus-visible:ring-2 peer-focus-visible:ring-brand/30" />
                <span className="absolute top-0.5 left-0.5 size-5 rounded-full bg-white shadow transition-transform peer-checked:translate-x-5" />
              </label>
              <span className="num w-7 shrink-0 text-[13px] text-muted">#{e.rank}</span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="num text-[14px] font-medium text-heading">
                    {dateAz(e.start)} — {dateAz(e.end)}
                  </span>
                  <DaypartTag part={e.daypart} />
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-body">
                  <span className="num font-medium text-danger">{kwh(e.excess_kwh)}</span>
                  <ConfidenceBar value={e.confidence} />
                  <span>
                    {e.methods.agreeing_methods}/{e.methods.total_methods} metod
                  </span>
                  {!e.selected && <span className="text-muted">Zəif namizəd</span>}
                </div>
              </div>
              <Link to={`/waste?ev=${e.eid}`} className="inline-flex shrink-0 items-center gap-1 text-[13px] font-medium text-brand hover:underline">
                Sübut <ArrowUpRight size={14} />
              </Link>
            </li>
          )
        })}
      </ul>
      <p className="mt-4 text-[13px] text-muted">Sıralama: etibar × log(artıq kVt·saat). Zəif namizədləri sübutu yoxladıqdan sonra əlavə edin.</p>
    </>
  )
}

function CheckRow({ ok, children }: { ok: boolean; children: ReactNode }) {
  return (
    <li className="flex items-center gap-3 py-2.5 text-[14px]">
      <span className={`grid size-5 shrink-0 place-items-center rounded-full ${ok ? 'bg-brand-soft text-brand' : 'bg-danger/10 text-danger'}`}>
        {ok ? <Check size={12} strokeWidth={3} /> : <X size={12} strokeWidth={3} />}
      </span>
      <span className={ok ? 'text-heading' : 'text-danger'}>{children}</span>
    </li>
  )
}

function ValidationTab({ table, rows, syn }: { table: Official | null; rows: number; syn: Synthetic | null | undefined }) {
  const a = useApp((s) => s.analysis)!
  const best = Object.entries(a.validation_metadata.baseline_cv.models).sort((x, y) => x[1].wape - y[1].wape)[0]
  const seeds = (syn as (Synthetic & { held_out_seeds?: unknown[] }) | null | undefined)?.held_out_seeds?.length
  return (
    <div className="space-y-4">
      <section className="rounded-[20px] bg-surface p-6">
        <h3 className="text-[16px] font-semibold text-heading">Rəsmi format</h3>
        {!table ? (
          <p className="mt-3 flex items-center gap-2 text-[14px] text-muted">
            <Loader2 size={14} className="animate-spin" /> Yoxlanılır
          </p>
        ) : (
          <>
            <ul className="mt-2 divide-y divide-border">
              {RULES.map((r) => (
                <CheckRow key={r.label} ok={!r.fails(table.errors, rows)}>
                  {r.label}
                </CheckRow>
              ))}
            </ul>
            {table.errors.length > 0 && (
              <ul className="mt-3 space-y-1 rounded-[14px] bg-danger/5 p-4 text-[13px] text-danger">
                {table.errors.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            )}
          </>
        )}
      </section>

      <section className="rounded-[20px] bg-surface p-6">
        <h3 className="text-[16px] font-semibold text-heading">Aşkarlama metodunun yoxlanması</h3>
        {syn === undefined ? (
          <p className="mt-3 flex items-center gap-2 text-[14px] text-muted">
            <Loader2 size={14} className="animate-spin" /> Yüklənir
          </p>
        ) : syn === null ? (
          <p className="mt-2 text-[14px] text-body">Yoxlama nəticələri mövcud deyil.</p>
        ) : (
          <>
            <p className="mt-1 text-[14px] text-body">
              Məlum israf yerləşdirilmiş sintetik məlumat üzərində{seeds ? `, ${seeds} gizli saxlanılmış test dəsti üzrə orta` : ''}. Real binalarda dəqiqlik fərqli ola bilər.
            </p>
            <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3">
              <Stat label="Dəqiqlik (precision)" value={pct(syn.aggregate.precision, 0)} />
              <Stat label="Tamlıq (recall)" value={pct(syn.aggregate.recall, 0)} />
              <Stat label="F1" value={num(syn.aggregate.f1, 2)} />
              <Stat label="Enerji ±30% daxilində" value={pct(syn.aggregate.energy_within_30, 0)} />
              {'false_positives_on_clean_building' in syn.aggregate && (
                <Stat label="Təmiz binada yalançı siqnal" value={num(syn.aggregate.false_positives_on_clean_building)} />
              )}
            </dl>
          </>
        )}
      </section>

      {best && (
        <section className="rounded-[20px] bg-surface p-6">
          <h3 className="text-[16px] font-semibold text-heading">Baza xətti modeli</h3>
          <p className="mt-1 text-[14px] text-body">
            Çarpaz yoxlama: {a.validation_metadata.baseline_cv.scheme}, {a.validation_metadata.baseline_cv.folds} blok.
          </p>
          <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3">
            <Stat label="Ən yaxşı model" value={best[0]} />
            <Stat label="WAPE" value={pct(best[1].wape, 1)} />
            <Stat label="MAE" value={`${num(best[1].mae, 2)} kVt·saat`} />
          </dl>
        </section>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ page */

const PREP_STEPS = ['Final dataseti yüklə', 'Analizi işə sal', 'Tapıntıları nəzərdən keçir', 'Sübutları yoxla', 'Sıralamanı qiymətləndir', 'Dəstəklənməyənləri çıxar', 'Rəsmi cədvəli yoxla', 'Excel / CSV ixrac et', 'Paket və təqdimat']

function ReportsInner() {
  const a = useApp((s) => s.analysis)!
  const excluded = useApp((s) => s.excluded)
  const dev = useDevMode()
  const [extra, setExtra] = useState<string[]>([])
  const [table, setTable] = useState<Official | null>(null)
  const [syn, setSyn] = useState<Synthetic | null | undefined>(undefined)
  const [panel, setPanel] = useState<null | 'preview' | 'settings'>(null)
  const [tab, setTab] = useState<'findings' | 'validation'>('findings')

  const selected = a.events.filter((e) => e.selected)
  const include = [...selected.filter((e) => !excluded.includes(e.eid)).map((e) => e.eid), ...extra]
  const custom = excluded.length > 0 || extra.length > 0
  const tooMany = include.length > MAX_ROWS
  const totalExc = a.events.filter((e) => include.includes(e.eid)).reduce((s, e) => s + e.excess_kwh, 0)
  const url = (fmt: Fmt) => api.exportUrl(a.analysis_id, fmt, [], include)

  useEffect(() => {
    setTable(null)
    api.official(a.analysis_id, [], include).then(setTable).catch(() => setTable({ rows: [], errors: ['Cədvəl yaradıla bilmədi.'], fingerprint: '' }))
    setPageState({ page: 'reports', rows: include.length, excluded, added_weak: extra })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [a.analysis_id, include.join(',')])
  useEffect(() => {
    api.validation().then((v) => setSyn(v.synthetic)).catch(() => setSyn(null))
  }, [a.analysis_id])

  const toggle = (eid: string) => {
    const ev = a.events.find((e) => e.eid === eid)!
    const on = include.includes(eid)
    if (ev.selected) setState((s) => ({ excluded: on ? [...s.excluded, eid] : s.excluded.filter((x) => x !== eid) }))
    else setExtra((x) => (on ? x.filter((i) => i !== eid) : [...x, eid]))
  }
  const reset = () => {
    setState({ excluded: [] })
    setExtra([])
  }
  const issues = (table?.errors.length ?? 0) + (tooMany && !table?.errors.some((e) => e.includes('25 sətir')) ? 1 : 0)
  const status: 'loading' | 'ok' | 'error' = !table ? 'loading' : issues === 0 ? 'ok' : 'error'
  const period = `${dateAz(a.dataset_period.start.slice(0, 10))} — ${dateAz(a.dataset_period.end.slice(0, 10))}`
  const openSettings = (t: 'findings' | 'validation') => {
    setTab(t)
    setPanel('settings')
  }

  return (
    <div className="type-home mx-auto max-w-[1440px]">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[30px] leading-tight font-semibold tracking-[-0.8px] text-heading sm:text-[34px]">Hesabatlar</h1>
          <p className="mt-2 max-w-[620px] text-[16px] leading-relaxed text-body">Aktiv analizin nəticələrini yükləyin və paylaşın.</p>
        </div>
        <button className="ds-btn ds-btn-secondary" onClick={() => openSettings('findings')}>
          <SlidersHorizontal size={16} /> Hesabat parametrləri
        </button>
      </header>

      {/* main report card */}
      <section className="mt-8 rounded-[20px] bg-surface p-6 shadow-[var(--shadow-ds)]">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-center gap-4">
            <span className="grid size-12 shrink-0 place-items-center rounded-[14px] bg-brand-soft text-brand">
              <FileText size={22} strokeWidth={1.75} />
            </span>
            <div>
              <h2 className="text-[22px] font-semibold tracking-[-0.4px] text-heading">Enerji analizi hesabatı</h2>
              <p className="mt-0.5 text-[14px] text-body">{a.dataset_name}</p>
            </div>
          </div>
          <button className="rounded-full px-1 hover:opacity-80" onClick={() => openSettings('validation')} title="Yoxlama təfərrüatları">
            <StatusPill state={status} count={issues} />
          </button>
        </div>

        <dl className="mt-8 grid gap-6 border-t border-border pt-6 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="Analiz dövrü" value={<span className="text-[17px]">{period}</span>} />
          <Stat label="Ümumi istehlak" value={kwh(a.kpis.total_kwh)} />
          <Stat label="Təxmini artıq istehlak" value={kwh(totalExc)} tone="danger" />
          <Stat label="Seçilmiş tapıntılar" value={num(include.length)} />
        </dl>

        <div className="mt-8 flex flex-wrap items-center gap-3">
          <a className={`ds-btn ds-btn-primary ${tooMany ? 'pointer-events-none opacity-45' : ''}`} href={url('xlsx')} aria-disabled={tooMany}>
            <Download size={16} /> Hesabatı yüklə
          </a>
          <button className="ds-btn ds-btn-secondary" onClick={() => setPanel('preview')}>
            <Eye size={16} /> Önizləmə
          </button>
          {custom && (
            <span className="ml-1 text-[13px] text-muted">
              Seçim əl ilə dəyişdirilib ·{' '}
              <button className="font-medium text-brand hover:underline" onClick={reset}>
                standarta qaytar
              </button>
            </span>
          )}
          {tooMany && <span className="text-[13px] text-danger">Ən çox {MAX_ROWS} tapıntı daxil edilə bilər.</span>}
        </div>
      </section>

      {/* downloads */}
      <h2 className="mt-10 text-[18px] font-semibold text-heading">Yükləmələr</h2>
      <div className="mt-4 grid gap-4 md:grid-cols-3">
        <DownloadCard href={url('xlsx')} icon={FileSpreadsheet} title="Excel" ext="XLSX" text="Tapıntılar, sübutlar və əlavə vərəqlər" disabled={tooMany} />
        <DownloadCard href={url('csv')} icon={FileText} title="CSV" ext="CSV" text="Tapıntılar cədvəli" disabled={tooMany} />
        <DownloadCard href={url('package')} icon={FileArchive} title="Tam paket" ext="ZIP" text="Bütün fayllar bir arxivdə" />
      </div>

      <div className="mt-6 space-y-4">
        <Disclosure title="Əlavə ixrac seçimləri" hint="Təmizlənmiş saatlıq məlumat və baza xətti">
          <a href={api.exportUrl(a.analysis_id, 'cleaned')} className="group flex items-center justify-between gap-4 rounded-[16px] bg-page p-4 hover:bg-brand-soft">
            <span>
              <span className="block text-[14px] font-medium text-heading">Təmizlənmiş saatlıq məlumat və baza xətti</span>
              <span className="block text-[13px] text-body">Ölçülmüş və gözlənilən istehlak, saatlıq · CSV</span>
            </span>
            <Download size={18} className="shrink-0 text-muted group-hover:text-brand" />
          </a>
          <p className="mt-3 text-[13px] text-muted">Qrafikləri hər qrafik kartının menyusundan PNG kimi yükləyə bilərsiniz.</p>
        </Disclosure>

        <Disclosure title="Texniki məlumat" hint="Analiz identifikatoru, versiyalar və fayl strukturu">
          <dl className="grid gap-x-8 gap-y-4 text-[14px] sm:grid-cols-2">
            {[
              ['Analiz ID', a.analysis_id],
              ['Dataset barmaq izi', a.dataset_fingerprint],
              ['Model versiyası', a.model_version],
              ['Yaradılıb', a.created_at.replace('T', ' ').slice(0, 16)],
              ['Rəsmi cədvəl', `${COLS.length} sütun, ən çox ${MAX_ROWS} sətir, tarixlər YYYY-MM-DD`],
              ['Excel vərəqləri', 'Tapıntılar, Ətraflı sübut, Qənaət fərziyyələri, Məlumat keyfiyyəti, Avadanlıq, Metadata'],
            ].map(([k, v]) => (
              <div key={k}>
                <dt className="text-[13px] text-muted">{k}</dt>
                <dd className="mt-0.5 break-all text-heading">{v}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-4 text-[13px] text-muted">Hər ixrac faylı analiz ID və dataset barmaq izi ilə işarələnir; köhnə dataset nəticələri ixrac olunmur.</p>
        </Disclosure>

        {dev && (
          <Disclosure title="Tərtibatçı alətləri" hint="Təqdimat ixracı və hazırlıq siyahısı · ?dev=0 ilə gizlədin">
            <div className="flex flex-wrap gap-3">
              <a className="ds-btn ds-btn-secondary ds-btn-sm" href={url('slides')} target="_blank" rel="noreferrer">
                <Presentation size={15} /> 7 slaydlıq təqdimat (HTML → PDF)
              </a>
              <a className="ds-btn ds-btn-secondary ds-btn-sm" href={url('presentation')}>
                <Code2 size={15} /> Təqdimat mətni (.md)
              </a>
            </div>
            <ol className="mt-5 grid gap-2 text-[13.5px] text-body sm:grid-cols-3">
              {PREP_STEPS.map((s, i) => (
                <li key={s} className="flex items-center gap-2">
                  <span className="num grid size-5 place-items-center rounded-full bg-brand-soft text-[11px] text-brand">{i + 1}</span> {s}
                </li>
              ))}
            </ol>
          </Disclosure>
        )}
      </div>

      <AnimatePresence>
        {panel === 'preview' && (
          <Overlay
            kind="modal"
            title="Hesabat önizləməsi"
            subtitle={`${num(table?.rows.length ?? include.length)} tapıntı · cəm ${kwh(totalExc)}`}
            onClose={() => setPanel(null)}
            footer={
              <>
                <a className={`ds-btn ds-btn-secondary ds-btn-sm ${tooMany ? 'pointer-events-none opacity-45' : ''}`} href={url('csv')}>
                  <Download size={15} /> CSV
                </a>
                <a className={`ds-btn ds-btn-primary ds-btn-sm ${tooMany ? 'pointer-events-none opacity-45' : ''}`} href={url('xlsx')}>
                  <Download size={15} /> Hesabatı yüklə
                </a>
              </>
            }
          >
            {!table ? (
              <div className="grid place-items-center py-16 text-muted">
                <Loader2 className="animate-spin" />
              </div>
            ) : (
              <>
                {issues > 0 && (
                  <p className="mb-4 flex items-center gap-2 rounded-[14px] bg-danger/5 px-4 py-3 text-[13.5px] text-danger">
                    <AlertCircle size={15} className="shrink-0" /> {table.errors[0] ?? `Ən çox ${MAX_ROWS} tapıntı daxil edilə bilər.`}
                  </p>
                )}
                <PreviewTable rows={table.rows} />
              </>
            )}
          </Overlay>
        )}
        {panel === 'settings' && (
          <Overlay kind="drawer" title="Hesabat parametrləri" subtitle="Tapıntı seçimi və yoxlama" onClose={() => setPanel(null)}>
            <div className="ds-segmented mb-5">
              <button className="ds-seg" aria-pressed={tab === 'findings'} onClick={() => setTab('findings')}>
                Tapıntılar
              </button>
              <button className="ds-seg" aria-pressed={tab === 'validation'} onClick={() => setTab('validation')}>
                Yoxlama
              </button>
            </div>
            {tab === 'findings' ? (
              <FindingsTab include={include} onToggle={toggle} custom={custom} onReset={reset} />
            ) : (
              <ValidationTab table={table} rows={include.length} syn={syn} />
            )}
          </Overlay>
        )}
      </AnimatePresence>
    </div>
  )
}

export default function Reports() {
  return (
    <NeedsAnalysis>
      <ReportsInner />
    </NeedsAnalysis>
  )
}
