import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { AnimatePresence, motion } from 'framer-motion'
import {
  AlertTriangle, ArrowRight, Check, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, CircleDashed, Download, FileSpreadsheet, FileText,
  GitCompare, Info, Loader2, Paperclip, Play, RefreshCw, Search, Settings2, Trash2, Upload, X, XCircle,
} from 'lucide-react'
import '@fontsource-variable/hanken-grotesk'
import { api, type AnalysisListItem, type DatasetMeta, type Job, type Preview } from '../lib/api'
import type { Analysis, QualityIssue } from '../lib/types'
import { activateAnalysis, cancelAnalysis, refreshActive, startAnalysis, useApp, setPageState } from '../state/store'
import { MONTHS_AZ, dateAz, kwh, num, pct } from '../lib/format'

type Tab = 'new' | 'active' | 'history'
type Summary = Record<string, number | string | null>
type Quality = { summary?: Summary; issues?: QualityIssue[]; transformations?: string[]; error?: string }

const ACCEPT = '.xlsx,.xls,.xlsm,.csv,.txt,.tsv'

const CANON: { key: string; label: string; required?: boolean }[] = [
  { key: 'date', label: 'Tarix' },
  { key: 'hour', label: 'Saat' },
  { key: 'datetime', label: 'Tarix və saat (birləşmiş)' },
  { key: 'energy_kwh', label: 'Elektrik sərfiyyatı (kVt·saat)', required: true },
  { key: 'day_type', label: 'İş / qeyri-iş günü' },
  { key: 'hour_type', label: 'İş / qeyri-iş saatı' },
  { key: 'temperature', label: 'Xarici temperatur (°C)' },
  { key: 'occupancy', label: 'İnsan sayı' },
]

/* ------------------------------------------------------------------ plain-language data-quality labels */

/** problem = missing or invalid records; limit = missing optional data / assumptions; unusual = valid but uncommon values. */
const ISSUE: Record<string, { title: string; group: 'problem' | 'limit' | 'unusual' }> = {
  invalid_timestamp: { title: 'Oxunmayan tarix və ya saat', group: 'problem' },
  duplicate_timestamp: { title: 'Təkrarlanan vaxtlar', group: 'problem' },
  missing_hours: { title: 'Çatışmayan saatlar', group: 'problem' },
  missing_energy: { title: 'Boş enerji dəyərləri', group: 'problem' },
  negative_energy: { title: 'Mənfi enerji dəyərləri', group: 'problem' },
  implausible_temperature: { title: 'Qeyri-real temperatur dəyərləri', group: 'problem' },
  negative_occupancy: { title: 'Mənfi insan sayı', group: 'problem' },
  zero_energy: { title: 'Sıfır istehlak saatları', group: 'problem' },
  coarse_frequency: { title: 'Ölçmə intervalı saatlıqdan seyrəkdir', group: 'limit' },
  subhourly: { title: 'Ölçmələr saatlıq intervala toplandı', group: 'limit' },
  unit_suspect: { title: 'Ölçü vahidi yoxlanılmalıdır', group: 'limit' },
  no_temperature: { title: 'Temperatur məlumatı yoxdur', group: 'limit' },
  no_calendar: { title: 'İş təqvimi məlumatı yoxdur', group: 'limit' },
  no_occupancy: { title: 'İnsan sayı məlumatı yoxdur', group: 'limit' },
  unknown_day_type: { title: 'Naməlum gün tipi', group: 'limit' },
  inconsistent_calendar: { title: 'Uyğunsuz təqvim etiketləri', group: 'limit' },
  suspicious_occupancy: { title: 'Gözləniləndən çox insan sayı', group: 'limit' },
  extreme_energy: { title: 'Qeyri-adi, lakin etibarlı ölçülər', group: 'unusual' },
  hour_type_mismatch: { title: 'İş saatı etiketləri təqvimdən fərqlənir', group: 'unusual' },
}
const issueInfo = (q: QualityIssue) => ISSUE[q.code] ?? { title: q.message, group: q.severity === 'info' ? ('unusual' as const) : ('limit' as const) }

/** "0 days 01:00:00" → "1 saat" */
function stepAz(v: unknown) {
  const m = String(v ?? '').match(/(\d+) days? (\d+):(\d+):(\d+)/)
  if (!m) return String(v ?? '—')
  const [d, h, mi] = [+m[1], +m[2], +m[3]]
  const parts = [d && `${d} gün`, h && `${h} saat`, mi && `${mi} dəq`].filter(Boolean)
  return parts.length ? parts.join(' ') : '—'
}
const n = (v: unknown) => (typeof v === 'number' ? v : v === null || v === undefined || v === '' ? null : Number(v))
const periodText = (start: string, end: string) => `${dateAz(start.slice(0, 10))} — ${dateAz(end.slice(0, 10))}`
const bytesText = (b: number) => (b >= 1048576 ? `${num(b / 1048576, 1)} MB` : `${num(Math.max(1, Math.round(b / 1024)))} KB`)
const dateTimeAz = (iso: string) => `${dateAz(iso.slice(0, 10))}, ${iso.slice(11, 16)}`

/** Title from the analysis period: a full calendar year reads "2025 il", otherwise "Yanvar — Mart 2025". */
function analysisTitle(p: { start: string; end: string }) {
  const s = new Date(p.start.replace(' ', 'T'))
  const e = new Date(p.end.replace(' ', 'T'))
  if (isNaN(+s) || isNaN(+e)) return 'Enerji analizi'
  if (s.getFullYear() === e.getFullYear() && s.getMonth() === 0 && s.getDate() === 1 && e.getMonth() === 11 && e.getDate() === 31) return `${s.getFullYear()} il üzrə analiz`
  const a = `${MONTHS_AZ[s.getMonth()]}${s.getFullYear() !== e.getFullYear() ? ` ${s.getFullYear()}` : ''}`
  return `${a} — ${MONTHS_AZ[e.getMonth()]} ${e.getFullYear()} analizi`
}

const STAGE_AZ: Record<string, string> = {
  validate: 'Fayl yoxlanılır',
  schema: 'Sütunlar tanınır',
  clean: 'Məlumatlar təmizlənir',
  features: 'Təqvim və hava amilləri hazırlanır',
  baseline: 'Binanın normal istehlak modeli öyrədilir',
  scoring: 'Qeyri-adi saatlar axtarılır',
  events: 'Tapıntılar birləşdirilir',
  savings: 'Qənaət potensialı hesablanır',
  forecast: 'Proqnoz modeli qurulur və yoxlanılır',
  evidence: 'Sübutlar hazırlanır',
  report: 'Hesabat hazırlanır',
  interpret: 'Qənaətçi nəticələri şərh edir',
  finalize: 'Nəticələr dərc olunur',
}

/* ------------------------------------------------------------------ small building blocks */

function Disclosure({ title, hint, children, defaultOpen = false }: { title: string; hint?: string; children: ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <section className="rounded-[20px] border border-border bg-surface">
      <button className="flex w-full items-center justify-between gap-4 px-6 py-5 text-left" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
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

function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <section className={`rounded-[20px] bg-surface p-6 shadow-[var(--shadow-ds)] ${className}`}>{children}</section>
}

function Alert({ tone, children }: { tone: 'error' | 'warn' | 'info'; children: ReactNode }) {
  const st = { error: 'bg-danger/[0.06] text-danger', warn: 'bg-[#FDF6EA] text-[#8A5A12]', info: 'bg-brand-soft text-brand' }[tone]
  const Icon = tone === 'error' ? XCircle : tone === 'warn' ? AlertTriangle : Info
  return (
    <div className={`flex items-start gap-3 rounded-[14px] px-4 py-3 text-[14px] ${st}`}>
      <Icon size={17} className="mt-0.5 shrink-0" />
      <div className="min-w-0">{children}</div>
    </div>
  )
}

function FileIcon({ name, size = 20 }: { name: string; size?: number }) {
  const csv = /\.(csv|txt|tsv)$/i.test(name)
  const Icon = csv ? FileText : FileSpreadsheet
  return (
    <span className="grid size-11 shrink-0 place-items-center rounded-[14px] bg-brand-soft text-brand">
      <Icon size={size} strokeWidth={1.75} />
    </span>
  )
}

function Stat({ label, value, tone }: { label: string; value: ReactNode; tone?: 'danger' | 'brand' }) {
  return (
    <div className="rounded-[16px] bg-page px-4 py-3.5">
      <div className="text-[13px] text-body">{label}</div>
      <div className={`num mt-1 text-[17px] font-semibold ${tone === 'danger' ? 'text-danger' : tone === 'brand' ? 'text-brand' : 'text-heading'}`}>{value}</div>
    </div>
  )
}

function FilePicker({ onFile, children, className, disabled, label }: { onFile: (f: File) => void; children: ReactNode; className: string; disabled?: boolean; label: string }) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <button className={className} disabled={disabled} onClick={() => input.current?.click()}>
        {children}
      </button>
      <input
        ref={input}
        type="file"
        accept={ACCEPT}
        className="sr-only"
        aria-label={label}
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) onFile(f)
          e.target.value = ''
        }}
      />
    </>
  )
}

function ConfirmDialog({ title, children, confirm, onConfirm, onClose, danger }: { title: string; children: ReactNode; confirm?: string; onConfirm?: () => void; onClose: () => void; danger?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  return (
    <>
      <motion.div className="fixed inset-0 z-[79] bg-heading/25" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} />
      <motion.div
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
        className="type-home fixed top-1/2 left-1/2 z-[80] w-[min(460px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 rounded-[20px] bg-surface p-6 shadow-[0_24px_60px_rgba(20,46,36,0.18)]"
        initial={{ opacity: 0, scale: 0.97 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.97 }}
        transition={{ duration: 0.16 }}
      >
        <h2 className="text-[18px] font-semibold text-heading">{title}</h2>
        <div className="mt-2 text-[14px] leading-relaxed text-body">{children}</div>
        <div className="mt-6 flex justify-end gap-3">
          <button className="ds-btn ds-btn-secondary ds-btn-sm" onClick={onClose}>
            {onConfirm ? 'Ləğv et' : 'Bağla'}
          </button>
          {onConfirm && (
            <button className={`ds-btn ds-btn-sm text-white ${danger ? 'bg-danger hover:bg-[#C63B3B]' : 'ds-btn-primary'}`} onClick={onConfirm}>
              {confirm}
            </button>
          )}
        </div>
      </motion.div>
    </>
  )
}

/* ------------------------------------------------------------------ new analysis: steps */

function Stepper({ step }: { step: 1 | 2 | 3 | 4 }) {
  const steps = ['Yüklə', 'Yoxla', 'Analiz et']
  return (
    <ol className="flex items-center justify-center gap-2 sm:gap-3">
      {steps.map((s, i) => {
        const idx = i + 1
        const done = step > idx
        const current = step === idx
        return (
          <li key={s} className="flex items-center gap-2 sm:gap-3">
            <span className="flex items-center gap-2.5">
              <span
                className={`grid size-8 place-items-center rounded-full text-[14px] font-semibold transition-colors ${
                  done ? 'bg-brand text-white' : current ? 'bg-brand-soft text-brand ring-2 ring-brand/30' : 'bg-surface text-muted ring-1 ring-border'
                }`}
              >
                {done ? <Check size={15} strokeWidth={3} /> : idx}
              </span>
              <span className={`text-[15px] font-medium ${done || current ? 'text-heading' : 'text-muted'}`}>{s}</span>
            </span>
            {idx < steps.length && <span className={`h-px w-8 sm:w-16 ${done ? 'bg-brand' : 'bg-border'}`} />}
          </li>
        )
      })}
    </ol>
  )
}

function DropZone({ onFile, busy }: { onFile: (f: File) => void; busy: boolean }) {
  const [over, setOver] = useState(false)
  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setOver(false)
    const f = e.dataTransfer.files?.[0]
    if (f && !busy) onFile(f)
  }
  return (
    <div
      onDragOver={(e) => {
        e.preventDefault()
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={onDrop}
      className={`rounded-[20px] border-2 border-dashed px-6 py-12 text-center transition-colors ${over ? 'border-brand bg-brand-soft' : 'border-border bg-surface'}`}
    >
      <span className="mx-auto grid size-16 place-items-center rounded-[18px] bg-brand-soft text-brand">
        {busy ? <Loader2 size={28} className="animate-spin" /> : <FileSpreadsheet size={30} strokeWidth={1.6} />}
      </span>
      <h2 className="mt-5 text-[20px] font-semibold text-heading">{busy ? 'Fayl yüklənir və yoxlanılır…' : 'Saatlıq enerji faylını buraya atın'}</h2>
      <p className="mt-1.5 text-[15px] text-body">{busy ? 'Böyük fayllar bir neçə saniyə çəkə bilər.' : 'və ya kompüterinizdən seçin'}</p>
      {!busy && (
        <FilePicker onFile={onFile} className="ds-btn ds-btn-primary mt-6" label="Enerji faylını seç">
          <Upload size={16} /> Fayl seç
        </FilePicker>
      )}
      <p className="mt-5 text-[13px] text-muted">Excel (.xlsx, .xls) və ya CSV · fayl yalnız lokal serverdə emal olunur</p>
      <p className="mx-auto mt-1.5 max-w-[560px] text-[12px] text-muted">
        Analiz tamamlananda layihə operatoruna tapıntıların qısa xülasəsi (tarixlər, kVt·saat, AZN) e-poçtla göndərilə bilər. Faylın özü və şəxsi məlumatlar göndərilmir.
      </p>
    </div>
  )
}

function UploadedFile({ meta, onReplace, onRemove, disabled }: { meta: DatasetMeta; onReplace: (f: File) => void; onRemove: () => void; disabled: boolean }) {
  return (
    <Card className="flex flex-wrap items-center gap-4">
      <FileIcon name={meta.name} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[15px] font-semibold text-heading" title={meta.name}>
          {meta.name}
        </div>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-3 text-[13px] text-body">
          <span>{bytesText(meta.bytes)}</span>
          {meta.ok ? (
            <span className="inline-flex items-center gap-1 font-medium text-brand">
              <CheckCircle2 size={14} /> Yükləndi
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 font-medium text-[#B45309]">
              <AlertTriangle size={14} /> Sütunlar tanınmadı
            </span>
          )}
        </div>
      </div>
      <div className="flex gap-2">
        <FilePicker onFile={onReplace} className="ds-btn ds-btn-secondary ds-btn-sm" disabled={disabled} label="Faylı dəyiş">
          <RefreshCw size={14} /> Dəyiş
        </FilePicker>
        <button className="grid size-[38px] place-items-center rounded-full border border-border text-body hover:text-danger disabled:opacity-40" onClick={onRemove} disabled={disabled} aria-label="Faylı çıxar" title="Faylı çıxar">
          <X size={16} />
        </button>
      </div>
    </Card>
  )
}

/** The backend includes the active equipment file in every analysis, so it is shown here and can be replaced, not detached. */
function EquipmentRow({ equip, busy, onFile, disabled }: { equip: DatasetMeta | null; busy: boolean; onFile: (f: File) => void; disabled: boolean }) {
  const [open, setOpen] = useState(false)
  const groups = equip?.equipment ?? []
  return (
    <div className="rounded-[20px] border border-border bg-surface px-5 py-4">
      <div className="flex flex-wrap items-center gap-3">
        <Paperclip size={17} className="shrink-0 text-muted" />
        {equip ? (
          <div className="min-w-0 flex-1">
            <div className="truncate text-[14px] font-medium text-heading" title={equip.name}>
              {equip.name}
            </div>
            <div className="text-[13px] text-body">
              Analizə daxil edilir · {bytesText(equip.bytes)}
              {groups.length > 0 && (
                <>
                  {' · '}
                  <button className="font-medium text-brand hover:underline" onClick={() => setOpen((v) => !v)}>
                    {groups.length} qrup
                  </button>
                </>
              )}
            </div>
          </div>
        ) : (
          <div className="min-w-0 flex-1">
            <div className="text-[14px] font-medium text-heading">Avadanlıq istehlakı faylı</div>
            <div className="text-[13px] text-body">İsteğe bağlı · illik alt-sayğac cəmləri</div>
          </div>
        )}
        {busy ? (
          <Loader2 size={18} className="animate-spin text-brand" />
        ) : equip ? (
          <FilePicker onFile={onFile} className="ds-btn ds-btn-secondary ds-btn-sm" disabled={disabled} label="Avadanlıq faylını dəyiş">
            <RefreshCw size={14} /> Dəyiş
          </FilePicker>
        ) : (
          <FilePicker onFile={onFile} className="ds-btn ds-btn-secondary ds-btn-sm" disabled={disabled} label="Avadanlıq faylını seç">
            Əlavə et
          </FilePicker>
        )}
      </div>
      {open && groups.length > 0 && (
        <ul className="mt-3 divide-y divide-border border-t border-border pt-1 text-[14px]">
          {groups.map((g) => (
            <li key={g.group} className="flex justify-between gap-3 py-2">
              <span className="text-body">{g.group}</span>
              <span className="num font-medium whitespace-nowrap text-heading">
                {kwh(g.kwh)} · {num(g.share_calc_pct, 1)}%
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ validation */

function IssueList({ issues }: { issues: QualityIssue[] }) {
  const groups = [
    { key: 'problem', title: 'Çatışmayan və ya yanlış qeydlər', tone: 'warn' as const },
    { key: 'limit', title: 'Nəzərə alınmalı məhdudiyyətlər', tone: 'warn' as const },
    { key: 'unusual', title: 'Qeyri-adi, lakin etibarlı ölçülər', tone: 'info' as const },
  ]
  return (
    <div className="space-y-4">
      {groups.map((g) => {
        const items = issues.filter((q) => issueInfo(q).group === g.key)
        if (!items.length) return null
        return (
          <div key={g.key}>
            <h4 className="text-[14px] font-semibold text-heading">{g.title}</h4>
            <ul className="mt-2 space-y-2">
              {items.map((q) => (
                <li key={q.code}>
                  <Alert tone={q.severity === 'error' ? 'error' : g.tone}>
                    <div className="font-medium">
                      {issueInfo(q).title}
                      {q.count > 0 && <span className="num font-normal"> · {num(q.count)}</span>}
                    </div>
                    <div className="mt-0.5 opacity-90">{q.message}</div>
                  </Alert>
                </li>
              ))}
            </ul>
          </div>
        )
      })}
    </div>
  )
}

function readiness(ok: boolean, q: Quality | null) {
  if (!ok) return { tone: 'error' as const, title: 'Sütunlar avtomatik tanınmadı', text: 'Aşağıda enerji və vaxt sütunlarını əl ilə seçin.' }
  const issues = q?.issues ?? []
  if (issues.some((x) => x.severity === 'error')) return { tone: 'warn' as const, title: 'Analiz edilə bilər, lakin nəticələr məhdud etibarlı olacaq', text: 'Aşağıdakı ciddi problemləri nəzərdən keçirin.' }
  if (issues.some((x) => issueInfo(x).group === 'problem' || (issueInfo(x).group === 'limit' && x.severity === 'warning')))
    return { tone: 'ok' as const, title: 'Analizə hazırdır', text: 'Bir neçə xəbərdarlıq var; analiz onları nəzərə alır.' }
  return { tone: 'ok' as const, title: 'Analizə hazırdır', text: 'Məlumatlarda problem aşkarlanmadı.' }
}

function Details({ s, pv }: { s: Summary | undefined; pv?: Preview }) {
  const rows: [string, string][] = []
  if (s) {
    const add = (k: string, v: string | null) => v !== null && rows.push([k, v])
    add('Xam sətir sayı', n(s.rows_raw) !== null ? num(n(s.rows_raw)) : null)
    add('Təmizlənmiş sətir sayı', n(s.rows_clean) !== null ? num(n(s.rows_clean)) : null)
    add('Ölçmə intervalı', s.hourly_step ? stepAz(s.hourly_step) : null)
    add('Günlər (iş / qeyri-iş)', n(s.days) !== null ? `${num(n(s.days))} (${num(n(s.workdays))} / ${num(n(s.nonworkdays))})` : null)
    add('Ümumi istehlak', n(s.total_kwh) !== null ? kwh(n(s.total_kwh), 0) : null)
    add('Saatlıq istehlak: orta / median', n(s.mean_kwh) !== null ? `${num(n(s.mean_kwh), 1)} / ${num(n(s.median_kwh), 1)} kVt·saat` : null)
    add('Saatlıq istehlak: min / maks', n(s.min_kwh) !== null ? `${num(n(s.min_kwh), 1)} / ${num(n(s.max_kwh), 1)} kVt·saat` : null)
    add('Xarici temperatur', n(s.temp_min) !== null ? `${num(n(s.temp_min), 1)} … ${num(n(s.temp_max), 1)} °C` : null)
    add('İnsan sayı: orta / maks', n(s.occ_mean) !== null ? `${num(n(s.occ_mean), 0)} / ${num(n(s.occ_max), 0)}` : null)
  }
  return (
    <div className="space-y-6">
      {rows.length > 0 && (
        <dl className="grid gap-x-8 gap-y-3 text-[14px] sm:grid-cols-2">
          {rows.map(([k, v]) => (
            <div key={k} className="flex justify-between gap-4 border-b border-border pb-2.5">
              <dt className="text-body">{k}</dt>
              <dd className="num text-right font-medium text-heading">{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {pv?.ok && (
        <div>
          <h4 className="text-[14px] font-semibold text-heading">Tanınan sütunlar</h4>
          <ul className="mt-2 grid gap-2 text-[14px] sm:grid-cols-2">
            {CANON.filter((c) => pv.mapping?.[c.key]).map((c) => (
              <li key={c.key} className="flex min-w-0 items-start gap-2.5">
                <Check size={15} className="mt-0.5 shrink-0 text-brand" />
                <span className="min-w-0">
                  <span className="block text-[13px] text-body">{c.label}</span>
                  <span className="block truncate font-medium text-heading" title={pv.mapping[c.key]}>
                    {pv.mapping[c.key]}
                  </span>
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[13px] text-muted">
            {pv.file_kind && `${/csv/i.test(pv.file_kind) ? 'CSV' : /excel|xls/i.test(pv.file_kind) ? 'Excel' : pv.file_kind} faylı · `}
            {pv.sheet ? `vərəq “${pv.sheet}” · ` : ''}
            başlıq Excel-də {(pv.header_row ?? 0) + 1}-ci sətirdə
          </p>
        </div>
      )}
      {pv?.metadata && Object.keys(pv.metadata).length > 0 && (
        <div>
          <h4 className="text-[14px] font-semibold text-heading">Fayldakı əlavə məlumat</h4>
          <dl className="mt-2 grid gap-x-6 gap-y-1.5 text-[14px] sm:grid-cols-[200px_1fr]">
            {Object.entries(pv.metadata).map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-body">{k}</dt>
                <dd className="break-words text-heading">{v}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      {pv?.head && pv.head.length > 0 && (
        <div>
          <h4 className="text-[14px] font-semibold text-heading">İlk sətirlər</h4>
          <div className="scroll-thin mt-2 max-h-[260px] overflow-auto rounded-[14px] border border-border">
            <table className="w-full text-left text-[13px]">
              <thead className="sticky top-0 bg-page">
                <tr>
                  {pv.columns.map((c) => (
                    <th key={c} className="px-3 py-2 font-medium whitespace-nowrap text-body">
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {pv.head.map((r, i) => (
                  <tr key={i} className="border-t border-border">
                    {pv.columns.map((c) => (
                      <td key={c} className="num px-3 py-1.5 whitespace-nowrap text-heading">
                        {r[c]}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}

function MappingEditor({ pv, manual, setManual, headerRow, setHeaderRow, onApply, busy }: {
  pv: Preview
  manual: Record<string, string>
  setManual: (f: (m: Record<string, string>) => Record<string, string>) => void
  headerRow: string
  setHeaderRow: (v: string) => void
  onApply: () => void
  busy: boolean
}) {
  return (
    <div>
      <div className="grid gap-4 sm:grid-cols-2">
        {CANON.map((c) => (
          <label key={c.key} className="block">
            <span className="text-[14px] text-body">
              {c.label} {c.required && <span className="text-danger">*</span>}
            </span>
            <select
              className="mt-1 h-10 w-full rounded-[12px] border border-border bg-surface px-3 text-[14px] text-heading"
              value={manual[c.key] ?? ''}
              onChange={(e) => setManual((m) => ({ ...m, [c.key]: e.target.value }))}
            >
              <option value="">— istifadə olunmur —</option>
              {pv.columns.map((col) => (
                <option key={col} value={col}>
                  {col}
                </option>
              ))}
            </select>
          </label>
        ))}
        <label className="block">
          <span className="text-[14px] text-body">Başlıq sətri (Excel sətri)</span>
          <input
            className="mt-1 h-10 w-full rounded-[12px] border border-border bg-surface px-3 text-[14px] text-heading"
            inputMode="numeric"
            value={headerRow === '' ? '' : String(Number(headerRow) + 1)}
            onChange={(e) => {
              const v = e.target.value.replace(/\D/g, '')
              setHeaderRow(v === '' ? '' : String(Math.max(0, Number(v) - 1)))
            }}
          />
        </label>
      </div>
      <div className="mt-5 flex justify-end">
        <button className="ds-btn ds-btn-primary ds-btn-sm" onClick={onApply} disabled={busy}>
          {busy ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />} Tətbiq et və yenidən yoxla
        </button>
      </div>
    </div>
  )
}

function Validation({ meta, quality, mappingProps }: { meta: DatasetMeta; quality: Quality | null; mappingProps: Omit<Parameters<typeof MappingEditor>[0], 'pv'> }) {
  const pv = meta.preview!
  const s = quality?.summary
  const issues = quality?.issues ?? []
  const r = readiness(meta.ok, quality)
  const invalid = s && n(s.rows_clean) !== null && n(s.valid_energy_rows) !== null ? Math.max(0, (n(s.rows_clean) as number) - (n(s.valid_energy_rows) as number)) : null
  const dropped = s && n(s.rows_raw) !== null && n(s.rows_clean) !== null ? Math.max(0, (n(s.rows_raw) as number) - (n(s.rows_clean) as number)) : 0
  const bad = invalid === null ? null : invalid + dropped
  return (
    <Card>
      <div className="flex items-start gap-3">
        <span className={`grid size-9 shrink-0 place-items-center rounded-full ${r.tone === 'ok' ? 'bg-brand-soft text-brand' : r.tone === 'warn' ? 'bg-[#FDF6EA] text-[#B45309]' : 'bg-danger/10 text-danger'}`}>
          {r.tone === 'ok' ? <CheckCircle2 size={18} /> : r.tone === 'warn' ? <AlertTriangle size={18} /> : <XCircle size={18} />}
        </span>
        <div>
          <h3 className="text-[18px] font-semibold text-heading">{r.title}</h3>
          <p className="mt-0.5 text-[14px] text-body">{r.text}</p>
        </div>
      </div>

      {meta.ok && s && (
        <div className="mt-6 grid gap-3 sm:grid-cols-3">
          <Stat label="Analiz dövrü" value={s.start && s.end ? <span className="text-[15px]">{periodText(String(s.start), String(s.end))}</span> : '—'} />
          <Stat label="Etibarlı qeydlər" value={num(n(s.valid_energy_rows))} tone="brand" />
          <Stat label="Çatışmayan və ya yanlış" value={bad ? num(bad) : 'Yoxdur'} tone={bad ? 'danger' : undefined} />
        </div>
      )}
      {meta.ok && !s && (
        <div className="mt-5 text-[14px] text-body">
          {num(pv.rows)} sətir tanındı. {quality?.error ? `Ətraflı yoxlama alınmadı: ${quality.error}` : 'Ətraflı keyfiyyət yoxlaması analiz zamanı aparılacaq.'}
        </div>
      )}

      {(pv.warnings?.length ?? 0) > 0 && (
        <div className="mt-5 space-y-2">
          {pv.warnings!.map((w) => (
            <Alert key={w} tone="warn">
              {w}
            </Alert>
          ))}
        </div>
      )}
      {!meta.ok && pv.error && (
        <div className="mt-5">
          <Alert tone="error">{pv.error}</Alert>
        </div>
      )}
      {issues.length > 0 && (
        <div className="mt-6">
          <IssueList issues={issues} />
        </div>
      )}

      {!meta.ok && (
        <div className="mt-6 border-t border-border pt-6">
          <h4 className="mb-4 text-[16px] font-semibold text-heading">Sütunları uyğunlaşdırın</h4>
          <MappingEditor pv={pv} {...mappingProps} />
        </div>
      )}

      {meta.ok && (
        <div className="mt-6 space-y-3">
          <Disclosure title="Ətraflı məlumat" hint="Statistika, tanınan sütunlar və ilk sətirlər">
            <Details s={s} pv={pv} />
          </Disclosure>
          <Disclosure title="Sütun uyğunlaşdırması" hint="Sütunlar səhv tanınıbsa, əl ilə düzəldin">
            <MappingEditor pv={pv} {...mappingProps} />
          </Disclosure>
        </div>
      )}
    </Card>
  )
}

/* ------------------------------------------------------------------ analysis progress */

function Progress({ job }: { job: Job }) {
  const keys = Object.keys(job.stage_labels ?? {})
  const elapsed = ((job.finished ?? Date.now() / 1000) - job.started).toFixed(0)
  const current = job.current && job.status === 'running' ? STAGE_AZ[job.current] ?? job.stage_labels[job.current] : null
  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="text-[15px] font-medium text-heading">
          {job.status === 'done'
            ? 'Analiz tamamlandı'
            : job.status === 'error'
              ? 'Analiz tamamlanmadı'
              : job.status === 'cancelled'
                ? 'Analiz dayandırıldı — heç bir nəticə dərc olunmadı'
                : job.cancel_requested
                  ? 'Dayandırılır…'
                  : `${current ?? 'Başlayır'}…`}
        </div>
        <div className="num text-[13px] text-muted">{elapsed} san</div>
      </div>
      <ol className="mt-4 space-y-2.5">
        {keys.map((k) => {
          const st = job.stages?.[k]?.status ?? 'pending'
          const failed = job.status === 'error' && job.current === k
          const info = job.stages?.[k]?.info as Record<string, unknown> | null | undefined
          const note =
            info && st === 'done'
              ? k === 'clean'
                ? `${num(info.rows_clean as number)} sətir`
                : k === 'events'
                  ? `${num(info.selected as number)} tapıntı`
                  : k === 'scoring'
                    ? `${num(info.candidates as number)} namizəd`
                    : k === 'savings'
                      ? kwh(info.detected_excess_kwh as number)
                      : k === 'baseline'
                        ? `${num(info.excluded_rows as number)} sətir öyrədilmədən kənarda`
                        : k === 'forecast'
                          ? info.status === 'ok'
                            ? 'hazırdır'
                            : 'məlumat kifayət deyil'
                          : null
              : null
          return (
            <li key={k} className="flex items-center gap-3 text-[14px]">
              {failed ? (
                <XCircle size={18} className="shrink-0 text-danger" />
              ) : st === 'done' ? (
                <CheckCircle2 size={18} className="shrink-0 text-brand" />
              ) : st === 'running' ? (
                <Loader2 size={18} className="shrink-0 animate-spin text-brand" />
              ) : (
                <CircleDashed size={18} className="shrink-0 text-border" />
              )}
              <span className={st === 'pending' && !failed ? 'text-muted' : 'text-heading'}>{STAGE_AZ[k] ?? job.stage_labels[k]}</span>
              {note && <span className="num ml-auto text-[13px] text-muted">{note}</span>}
            </li>
          )
        })}
      </ol>
    </div>
  )
}

/* ------------------------------------------------------------------ history */

function CompareCard({ items, onClear }: { items: AnalysisListItem[]; onClear: () => void }) {
  const rows = [
    ['Ümumi istehlak', (k: AnalysisListItem['kpis']) => kwh(k.total_kwh)],
    ['Təxmini artıq istehlak', (k: AnalysisListItem['kpis']) => kwh(k.excess_kwh)],
    ['İsraf payı', (k: AnalysisListItem['kpis']) => pct(k.waste_share)],
    ['Tapıntılar', (k: AnalysisListItem['kpis']) => num(k.events_selected)],
    ['İllik qənaət (əsas ssenari)', (k: AnalysisListItem['kpis']) => kwh(k.annual_savings_kwh_base)],
  ] as const
  return (
    <Card>
      <div className="flex items-center justify-between gap-3">
        <h3 className="flex items-center gap-2 text-[18px] font-semibold text-heading">
          <GitCompare size={18} className="text-brand" /> Müqayisə
        </h3>
        <button className="text-[14px] font-medium text-brand hover:underline" onClick={onClear}>
          Təmizlə
        </button>
      </div>
      <div className="mt-4 overflow-x-auto">
        <table className="w-full min-w-[520px] text-left text-[14px]">
          <thead>
            <tr className="border-b border-border">
              <th className="py-2.5 pr-4 font-medium text-muted" />
              {items.map((c) => (
                <th key={c.analysis_id} className="py-2.5 pr-4 align-bottom font-medium text-heading">
                  {analysisTitle(c.period)}
                  <div className="text-[12.5px] font-normal text-muted">{dateTimeAz(c.created_at)}</div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(([label, f]) => (
              <tr key={label} className="border-b border-border last:border-0">
                <td className="py-2.5 pr-4 text-body">{label}</td>
                {items.map((c) => (
                  <td key={c.analysis_id} className="num py-2.5 pr-4 font-medium text-heading">
                    {f(c.kpis)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  )
}

function QualityReport({ id, active }: { id: string; active: Analysis | null }) {
  const [a, setA] = useState<Analysis | null>(active?.analysis_id === id ? active : null)
  const [err, setErr] = useState(false)
  useEffect(() => {
    if (!a) api.summary(id).then(setA).catch(() => setErr(true))
  }, [id])
  if (err) return <p className="text-[14px] text-body">Keyfiyyət hesabatı yüklənmədi.</p>
  if (!a) return <Loader2 size={16} className="animate-spin text-muted" />
  return (
    <div className="space-y-5">
      {a.quality_issues.length === 0 ? <Alert tone="info">Problem aşkarlanmadı: boşluq, dublikat, mənfi və ya yanlış dəyər yoxdur.</Alert> : <IssueList issues={a.quality_issues} />}
      {a.transformations.length > 0 && (
        <div>
          <h4 className="text-[14px] font-semibold text-heading">Tətbiq olunan çevirmələr</h4>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-[14px] text-body">
            {a.transformations.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </div>
      )}
      {a.equipment_check && (
        <Alert tone={Math.abs(a.equipment_check.difference_pct ?? 0) > 1 ? 'warn' : 'info'}>
          Avadanlıq cəmi {kwh(a.equipment_check.equipment_total_kwh, 2)}, saatlıq ölçü cəmi {kwh(a.equipment_check.hourly_total_kwh, 2)} — fərq {num(a.equipment_check.difference_pct, 3)}%.
        </Alert>
      )}
      <Details s={a.preprocessing_summary} />
    </div>
  )
}

function HistoryItem({ a, active, activeAnalysis, cmp, onCmp, onActivate }: {
  a: AnalysisListItem
  active: boolean
  activeAnalysis: Analysis | null
  cmp: boolean
  onCmp: () => void
  onActivate: () => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  return (
    <li className={`rounded-[20px] bg-surface shadow-[var(--shadow-ds)] ${active ? 'ring-1 ring-brand/30' : ''}`}>
      <div className="flex flex-wrap items-center gap-4 px-6 py-5">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-[16px] font-semibold text-heading">{analysisTitle(a.period)}</h3>
            {active && <span className="rounded-full bg-brand-soft px-2.5 py-0.5 text-[12.5px] font-medium text-brand">Aktiv</span>}
          </div>
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-[13.5px] text-body">
            <span>{periodText(a.period.start, a.period.end)}</span>
            <span className="text-muted">Yaradılıb {dateTimeAz(a.created_at)}</span>
            <span className="num">{num(a.kpis.events_selected)} tapıntı</span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button className={`ds-btn ds-btn-sm ${cmp ? 'border border-brand/40 bg-brand-soft text-brand' : 'ds-btn-secondary'}`} aria-pressed={cmp} onClick={onCmp}>
            <GitCompare size={14} /> {cmp ? 'Müqayisədə' : 'Müqayisə et'}
          </button>
          {!active && (
            <button
              className="ds-btn ds-btn-primary ds-btn-sm"
              disabled={busy}
              onClick={async () => {
                setBusy(true)
                try {
                  await onActivate()
                } finally {
                  setBusy(false)
                }
              }}
            >
              {busy ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />} Aktiv et
            </button>
          )}
          <button className="grid size-[38px] place-items-center rounded-full text-body hover:bg-page" aria-expanded={open} aria-label="Ətraflı" onClick={() => setOpen((v) => !v)}>
            <ChevronDown size={18} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
          </button>
        </div>
      </div>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.2 }} className="overflow-hidden">
            <div className="space-y-6 border-t border-border px-6 py-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <dl className="grid min-w-0 flex-1 gap-x-8 gap-y-3 text-[14px] sm:grid-cols-2">
                  {[
                    ['Orijinal fayl', a.dataset_name],
                    ['Ümumi istehlak', kwh(a.kpis.total_kwh)],
                    ['Təxmini artıq istehlak', kwh(a.kpis.excess_kwh)],
                    ['Analiz ID', a.analysis_id],
                    ['Dataset barmaq izi', a.fingerprint],
                    ...(a.building_id ? [['Bina', a.building_id]] : []),
                  ].map(([k, v]) => (
                    <div key={k} className="min-w-0">
                      <dt className="text-[13px] text-muted">{k}</dt>
                      <dd className="mt-0.5 truncate text-heading" title={v}>
                        {v}
                      </dd>
                    </div>
                  ))}
                </dl>
                <a className="ds-btn ds-btn-secondary ds-btn-sm" href={api.exportUrl(a.analysis_id, 'cleaned')}>
                  <Download size={14} /> Təmizlənmiş məlumat (CSV)
                </a>
              </div>
              <div>
                <h4 className="mb-3 text-[15px] font-semibold text-heading">Məlumat keyfiyyəti</h4>
                <QualityReport id={a.analysis_id} active={activeAnalysis} />
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </li>
  )
}

/* ------------------------------------------------------------------ files */

const PAGE = 8

function FilesTab({ datasets, active, analyses, onDeleted, onUse, inUse }: {
  datasets: DatasetMeta[]
  active: Record<string, string>
  analyses: AnalysisListItem[]
  onDeleted: () => void
  onUse: (d: DatasetMeta) => void
  inUse: string[]
}) {
  const [q, setQ] = useState('')
  const [kind, setKind] = useState<'all' | 'energy' | 'equipment'>('all')
  const [page, setPage] = useState(0)
  const [target, setTarget] = useState<DatasetMeta | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const filtered = datasets.filter((d) => (kind === 'all' || d.kind === kind) && d.name.toLocaleLowerCase('az').includes(q.trim().toLocaleLowerCase('az')))
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE))
  const view = filtered.slice(page * PAGE, page * PAGE + PAGE)
  useEffect(() => setPage(0), [q, kind])
  const isActive = (d: DatasetMeta) => d.id === active.active_dataset || d.id === active.active_equipment
  const blocked = target && (isActive(target) || inUse.includes(target.id))
  const linked = target ? analyses.filter((a) => a.dataset_id === target.id).length : 0

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <label className="relative min-w-[220px] flex-1">
          <Search size={16} className="absolute top-1/2 left-4 -translate-y-1/2 text-muted" />
          <input
            className="h-11 w-full rounded-full border border-border bg-surface pr-4 pl-11 text-[14px] text-heading outline-none focus:border-brand"
            placeholder="Fayl adı ilə axtar"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="Fayl axtar"
          />
        </label>
        <div className="ds-segmented">
          {(
            [
              ['all', 'Hamısı'],
              ['energy', 'Enerji'],
              ['equipment', 'Avadanlıq'],
            ] as const
          ).map(([v, l]) => (
            <button key={v} className="ds-seg" aria-pressed={kind === v} onClick={() => setKind(v)}>
              {l}
            </button>
          ))}
        </div>
      </div>
      {err && <Alert tone="error">{err}</Alert>}

      {view.length === 0 ? (
        <Card className="py-12 text-center text-[14px] text-body">{datasets.length ? 'Axtarışa uyğun fayl yoxdur.' : 'Hələ fayl yüklənməyib.'}</Card>
      ) : (
        <ul className="overflow-hidden rounded-[20px] bg-surface shadow-[var(--shadow-ds)]">
          {view.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center gap-4 border-b border-border px-6 py-4 last:border-0">
              <FileIcon name={d.name} />
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-[15px] font-medium text-heading" title={d.name}>
                    {d.name}
                  </span>
                  {isActive(d) && <span className="shrink-0 rounded-full bg-brand-soft px-2.5 py-0.5 text-[12px] font-medium text-brand">İstifadədə</span>}
                </div>
                <div className="mt-0.5 flex flex-wrap gap-x-3 text-[13px] text-body">
                  <span>{d.kind === 'equipment' ? 'Avadanlıq istehlakı' : 'Saatlıq enerji'}</span>
                  <span>{bytesText(d.bytes)}</span>
                  <span className="text-muted">{dateTimeAz(d.uploaded_at)}</span>
                  {!d.ok && <span className="text-[#B45309]">Sütunlar tanınmadı</span>}
                </div>
              </div>
              <div className="flex items-center gap-2">
                {d.kind === 'energy' && (
                  <button className="ds-btn ds-btn-secondary ds-btn-sm" onClick={() => onUse(d)}>
                    Analiz et
                  </button>
                )}
                {d.last_analysis && (
                  <a className="grid size-[38px] place-items-center rounded-full text-body hover:bg-page hover:text-heading" href={api.exportUrl(d.last_analysis, 'cleaned')} title="Təmizlənmiş məlumat (CSV)" aria-label={`${d.name} — təmizlənmiş məlumatı yüklə`}>
                    <Download size={16} />
                  </a>
                )}
                <button className="grid size-[38px] place-items-center rounded-full text-body hover:bg-danger/10 hover:text-danger" onClick={() => setTarget(d)} aria-label={`${d.name} faylını sil`} title="Sil">
                  <Trash2 size={16} />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {pages > 1 && (
        <div className="flex items-center justify-between text-[14px] text-body">
          <span>
            {num(filtered.length)} fayl · səhifə {page + 1} / {pages}
          </span>
          <div className="flex gap-2">
            <button className="grid size-9 place-items-center rounded-full border border-border bg-surface disabled:opacity-40" disabled={page === 0} onClick={() => setPage((p) => p - 1)} aria-label="Əvvəlki səhifə">
              <ChevronLeft size={16} />
            </button>
            <button className="grid size-9 place-items-center rounded-full border border-border bg-surface disabled:opacity-40" disabled={page >= pages - 1} onClick={() => setPage((p) => p + 1)} aria-label="Növbəti səhifə">
              <ChevronRight size={16} />
            </button>
          </div>
        </div>
      )}

      <AnimatePresence>
        {target &&
          (blocked ? (
            <ConfirmDialog title="Bu fayl silinə bilməz" onClose={() => setTarget(null)}>
              <span className="font-medium break-all text-heading">{target.name}</span>{' '}
              {inUse.includes(target.id) ? 'hazırda yeni analiz üçün seçilib.' : 'aktiv analizdə istifadə olunur.'} Əvvəlcə başqa fayl seçin və ya başqa analizi aktiv edin.
            </ConfirmDialog>
          ) : (
            <ConfirmDialog
              title="Fayl silinsin?"
              danger
              confirm={busy ? 'Silinir…' : 'Sil'}
              onClose={() => setTarget(null)}
              onConfirm={async () => {
                if (busy) return
                setBusy(true)
                setErr(null)
                try {
                  await api.deleteDataset(target.id)
                  setTarget(null)
                  onDeleted()
                } catch (e) {
                  setErr((e as Error).message)
                  setTarget(null)
                } finally {
                  setBusy(false)
                }
              }}
            >
              <span className="font-medium break-all text-heading">{target.name}</span> lokal yaddaşdan silinəcək. Bu əməliyyat geri qaytarıla bilməz.
              {linked > 0 && ` Bu fayldan yaradılmış ${linked} analiz tarixçədə qalacaq.`}
            </ConfirmDialog>
          ))}
      </AnimatePresence>
    </div>
  )
}

/* ------------------------------------------------------------------ page */

/** "Aktiv analiz": the one analysis every analytical page shows, with its identity and data-quality summary. */
function ActiveTab({ analysis, job, onGoUpload }: { analysis: Analysis | null; job: Job | null; onGoUpload: () => void }) {
  const lc = useApp((s) => s.lifecycle)
  const completed = analysis && lc?.state === 'completed' && lc.analysis?.analysis_id === analysis.analysis_id ? analysis : null
  if (job?.status === 'running')
    return (
      <Card>
        <Progress job={job} />
        <div className="mt-5">
          <button className="ds-btn ds-btn-secondary ds-btn-sm" onClick={() => cancelAnalysis()} disabled={job.cancel_requested}>
            <XCircle size={14} /> Dayandır
          </button>
        </div>
      </Card>
    )
  if (!completed)
    return (
      <Card className="py-12 text-center">
        <h3 className="text-[18px] font-semibold text-heading">Aktiv analiz yoxdur</h3>
        <p className="mx-auto mt-2 max-w-[460px] text-[14px] text-body">
          {lc?.state === 'failed' ? 'Son analiz tamamlanmadı. ' : ''}Dataset yükləyib analiz edin və ya tarixçədən əvvəlki analizi açın.
        </p>
        <button className="ds-btn ds-btn-primary mt-6" onClick={onGoUpload}>
          <Upload size={16} /> Dataset yüklə
        </button>
      </Card>
    )
  const a = completed
  const ps = a.preprocessing_summary
  const interp = lc?.analysis?.interpretation
  return (
    <div className="space-y-5">
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-[13px] text-brand">
              <CheckCircle2 size={15} /> Tamamlanıb · {dateTimeAz(a.created_at)}
            </div>
            <h3 className="mt-1 truncate text-[20px] font-semibold text-heading" title={a.dataset_name}>
              {a.dataset_name}
            </h3>
            <p className="mt-0.5 text-[14px] text-body">{periodText(a.dataset_period.start, a.dataset_period.end)}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link to="/dashboard" className="ds-btn ds-btn-primary ds-btn-sm">
              Nəticələrə bax <ArrowRight size={15} />
            </Link>
            <a className="ds-btn ds-btn-secondary ds-btn-sm" href={api.exportUrl(a.analysis_id, 'cleaned')}>
              <Download size={14} /> Təmizlənmiş məlumat
            </a>
          </div>
        </div>
        <dl className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="Saatlıq ölçü" value={num(n(ps.valid_energy_rows) ?? n(ps.rows))} />
          <Stat label="Gün" value={num(n(ps.days))} />
          <Stat label="Seçilmiş tapıntı" value={num(a.kpis.events_selected)} />
          <Stat label="Süni intellekt şərhi" value={interp === 'ok' ? 'Hazırdır' : interp === 'unavailable' ? 'Əlçatan deyil' : '—'} />
        </dl>
      </Card>
      <Disclosure title="Məlumat keyfiyyəti" hint="Aşkarlanan problemlər, çevirmələr və ətraflı statistika">
        <QualityReport id={a.analysis_id} active={a} />
      </Disclosure>
      <Disclosure title="Texniki identifikasiya" hint="Analiz ID, dataset barmaq izi və model versiyası">
        <dl className="grid gap-x-8 gap-y-2 text-[13.5px] sm:grid-cols-2">
          {(
            [
              ['Analiz ID', a.analysis_id],
              ['Dataset barmaq izi', a.dataset_fingerprint],
              ['Model versiyası', a.model_version],
              ['Konfiqurasiya', lc?.analysis?.config_hash ?? '—'],
            ] as const
          ).map(([k, v]) => (
            <div key={k} className="flex justify-between gap-4 border-b border-border py-1.5">
              <dt className="text-body">{k}</dt>
              <dd className="truncate font-mono text-[12.5px] text-heading" title={String(v)}>
                {v}
              </dd>
            </div>
          ))}
        </dl>
      </Disclosure>
    </div>
  )
}

const HIST_PAGE = 8

/** Searchable, paged list of completed analyses (repeated uploads of one file stay together by name). */
function HistoryList({ analyses, analysis, cmp, setCmp, activate }: { analyses: AnalysisListItem[]; analysis: Analysis | null; cmp: string[]; setCmp: (f: (c: string[]) => string[]) => void; activate: (id: string) => Promise<void> }) {
  const [q, setQ] = useState('')
  const [shown, setShown] = useState(HIST_PAGE)
  const filtered = analyses.filter((a) => a.dataset_name.toLocaleLowerCase('az').includes(q.trim().toLocaleLowerCase('az')))
  return (
    <>
      <label className="relative block">
        <Search size={16} className="absolute top-1/2 left-4 -translate-y-1/2 text-muted" aria-hidden />
        <input
          className="h-11 w-full rounded-[12px] border border-border bg-surface pr-4 pl-11 text-[14px] text-heading outline-none placeholder:text-muted focus:border-brand"
          placeholder="Fayl adına görə axtar"
          value={q}
          onChange={(e) => {
            setQ(e.target.value)
            setShown(HIST_PAGE)
          }}
          aria-label="Analiz tarixçəsində axtar"
        />
      </label>
      {filtered.length === 0 ? (
        <Card className="py-10 text-center text-[14px] text-body">{analyses.length ? 'Axtarışa uyğun analiz yoxdur.' : 'Hələ analiz yoxdur.'}</Card>
      ) : (
        <ul className="space-y-3">
          {filtered.slice(0, shown).map((a) => (
            <HistoryItem
              key={a.analysis_id}
              a={a}
              active={analysis?.analysis_id === a.analysis_id}
              activeAnalysis={analysis}
              cmp={cmp.includes(a.analysis_id)}
              onCmp={() => setCmp((c) => (c.includes(a.analysis_id) ? c.filter((x) => x !== a.analysis_id) : [...c, a.analysis_id].slice(-2)))}
              onActivate={() => activate(a.analysis_id)}
            />
          ))}
        </ul>
      )}
      {filtered.length > shown && (
        <div className="text-center">
          <button className="ds-btn ds-btn-secondary ds-btn-sm" onClick={() => setShown((v) => v + HIST_PAGE)}>
            Daha çox göstər ({filtered.length - shown})
          </button>
        </div>
      )}
    </>
  )
}

export default function DataCenter() {
  const analysis = useApp((s) => s.analysis)
  const building = useApp((s) => s.building)
  const [tab, setTab] = useState<Tab>('new')
  const [energy, setEnergy] = useState<DatasetMeta | null>(null)
  const [quality, setQuality] = useState<Quality | null>(null)
  const [equip, setEquip] = useState<DatasetMeta | null>(null)
  const [busy, setBusy] = useState<'energy' | 'equipment' | 'mapping' | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const lifecycle = useApp((s) => s.lifecycle)
  const [list, setList] = useState<{ datasets: DatasetMeta[]; analyses: AnalysisListItem[]; active: Record<string, string> } | null>(null)
  const [manual, setManual] = useState<Record<string, string>>({})
  const [headerRow, setHeaderRow] = useState<string>('')
  const [cmp, setCmp] = useState<string[]>([])
  const [histView, setHistView] = useState<'analyses' | 'files'>('analyses')

  const loadList = useCallback(() => api.datasets().then(setList).catch(() => undefined), [])
  useEffect(() => {
    loadList()
  }, [loadList])
  const activeEquip = list?.active.active_equipment
  useEffect(() => {
    if (activeEquip && equip?.id !== activeEquip && busy !== 'equipment')
      api.datasetMeta(activeEquip).then((m) => m.kind === 'equipment' && setEquip(m)).catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeEquip])
  useEffect(() => {
    setPageState({ page: 'data', dataset: energy?.name, preview_ok: energy?.ok, preview_error: energy?.preview?.error, warnings: energy?.preview?.warnings })
  }, [energy])

  /** Data check for the selected file: from the upload preview, or (older uploads) from its last analysis. */
  const adopt = async (m: DatasetMeta) => {
    setEnergy(m)
    setManual(m.preview?.mapping ?? {})
    setHeaderRow(m.preview?.header_row !== undefined && m.preview?.header_row !== null ? String(m.preview.header_row) : '')
    const q = m.preview?.quality
    if (q) setQuality(q)
    else if (m.last_analysis && m.ok) {
      setQuality(null)
      api.datasetQuality(m.id).then(setQuality).catch(() => setQuality(null))
    } else setQuality(null)
  }

  const upload = async (f: File, kind: 'energy' | 'equipment') => {
    setErr(null)
    setBusy(kind)
    try {
      const m = await api.upload(f, kind)
      if (kind === 'energy') await adopt(m)
      else setEquip(m)
      loadList()
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  const applyMapping = async () => {
    if (!energy) return
    setErr(null)
    setBusy('mapping')
    try {
      const clean = Object.fromEntries(Object.entries(manual).filter(([, v]) => v))
      const m = await api.setMapping(energy.id, clean, headerRow === '' ? null : Number(headerRow))
      await adopt(m)
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  // the authoritative job (backend status, polled by the store) for the dataset shown here
  const job: Job | null = lifecycle?.job && energy && lifecycle.job.dataset_id === energy.id ? lifecycle.job : null
  const run = async () => {
    if (!energy) return
    setErr(null)
    try {
      await startAnalysis({ dataset_id: energy.id, equipment_id: equip?.id ?? null })
    } catch (e) {
      setErr((e as Error).message)
      refreshActive()
    }
  }
  // the history list follows the active analysis (a run finished, or another one was reopened)
  useEffect(() => {
    loadList()
  }, [loadList, lifecycle?.analysis?.analysis_id, lifecycle?.job?.status])
  // after a refresh, show the dataset the application is currently working on
  useEffect(() => {
    const cur = lifecycle?.dataset?.id
    if (cur && !energy && busy === null) api.datasetMeta(cur).then(adopt).catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lifecycle?.dataset?.id])

  const activate = async (id: string) => {
    try {
      await activateAnalysis(id)
    } catch (e) {
      setErr((e as Error).message)
    }
  }

  const pickFile = async (d: DatasetMeta) => {
    setErr(null)
    setTab('new')
    try {
      await adopt(await api.datasetMeta(d.id))
    } catch (e) {
      setErr((e as Error).message)
    }
  }

  const running = job?.status === 'running'
  const step: 1 | 2 | 3 | 4 = job?.status === 'done' ? 4 : job ? 3 : energy?.ok ? 3 : energy ? 2 : 1
  const cmpItems = list?.analyses.filter((a) => cmp.includes(a.analysis_id)) ?? []
  const inUse = useMemo(() => [energy?.id, equip?.id].filter(Boolean) as string[], [energy, equip])

  const TABS: [Tab, string, number | null][] = [
    ['new', 'Dataset yüklə', null],
    ['active', 'Aktiv analiz', null],
    ['history', 'Analiz tarixçəsi', list?.analyses.length ?? null],
  ]

  return (
    <div className="type-home mx-auto max-w-[1440px]">
      <header>
        <h1 className="text-[30px] leading-tight font-semibold tracking-[-0.8px] text-heading sm:text-[34px]">Məlumat mərkəzi</h1>
        <p className="mt-2 text-[16px] text-body">Enerji məlumatlarınızı yükləyin və analiz edin.</p>
      </header>

      <div className="scroll-thin mt-8 overflow-x-auto">
        <div className="flex min-w-max gap-1 border-b border-border" role="tablist" aria-label="Məlumat mərkəzi bölmələri">
          {TABS.map(([v, l, c]) => {
            const on = v === tab
            return (
              <button
                key={v}
                role="tab"
                aria-selected={on}
                onClick={() => setTab(v)}
                className={`relative px-4 pt-2 pb-3.5 text-[15px] font-medium transition-colors ${on ? 'text-heading' : 'text-body hover:text-heading'}`}
              >
                {l}
                {c !== null && c > 0 && <span className="num ml-2 rounded-full bg-surface px-2 py-0.5 text-[12px] text-body">{c}</span>}
                {on && <motion.span layoutId="dc-tab" className="absolute inset-x-3 -bottom-px h-[2px] rounded-full bg-brand" />}
              </button>
            )
          })}
        </div>
      </div>

      {err && (
        <div className="mx-auto mt-6 max-w-[900px]">
          <Alert tone="error">{err}</Alert>
        </div>
      )}

      {tab === 'new' && (
        <div className="mx-auto mt-8 max-w-[900px] space-y-5">
          <Stepper step={step} />

          <div className="pt-3">
            {energy ? (
              <UploadedFile meta={energy} onReplace={(f) => upload(f, 'energy')} disabled={running || busy !== null}
                onRemove={() => {
                  setEnergy(null)
                  setQuality(null)
                }}
              />
            ) : (
              <DropZone onFile={(f) => upload(f, 'energy')} busy={busy === 'energy'} />
            )}
          </div>
          {energy && busy === 'energy' && (
            <p className="flex items-center gap-2 text-[14px] text-body">
              <Loader2 size={15} className="animate-spin text-brand" /> Yeni fayl yüklənir və yoxlanılır…
            </p>
          )}

          <EquipmentRow equip={equip} busy={busy === 'equipment'} onFile={(f) => upload(f, 'equipment')} disabled={running || busy !== null} />

          {energy?.preview && (
            <Validation
              meta={energy}
              quality={quality}
              mappingProps={{ manual, setManual, headerRow, setHeaderRow, onApply: applyMapping, busy: busy === 'mapping' }}
            />
          )}

          {energy?.ok && (
            <Card>
              {!job ? (
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <h3 className="text-[18px] font-semibold text-heading">Analiz</h3>
                    <p className="mt-0.5 text-[14px] text-body">Model bu binanın məlumatları ilə yenidən öyrədilir. Orijinal fayl dəyişdirilmir.</p>
                  </div>
                  <button className="ds-btn ds-btn-primary" onClick={run} disabled={busy !== null}>
                    <Play size={16} /> Analizə başla
                  </button>
                </div>
              ) : (
                <>
                  <Progress job={job} />
                  {job.status === 'running' && (
                    <div className="mt-5">
                      <button className="ds-btn ds-btn-secondary ds-btn-sm" onClick={() => cancelAnalysis()} disabled={job.cancel_requested}>
                        <XCircle size={14} /> Dayandır
                      </button>
                    </div>
                  )}
                  {(job.status === 'error' || job.status === 'cancelled') && (
                    <div className="mt-5 space-y-4">
                      {job.status === 'error' && <Alert tone="error">{job.error}</Alert>}
                      {!(job.status === 'error' && job.error_kind === 'data') && (
                        <button className="ds-btn ds-btn-secondary ds-btn-sm" onClick={run}>
                          <RefreshCw size={14} /> {job.status === 'cancelled' ? 'Yenidən başlat' : 'Yenidən cəhd et'}
                        </button>
                      )}
                    </div>
                  )}
                  {job.status === 'done' && (
                    <div className="mt-6 flex flex-wrap gap-3 border-t border-border pt-5">
                      <Link to="/dashboard" className="ds-btn ds-btn-primary">
                        Nəticələrə bax <ArrowRight size={16} />
                      </Link>
                      <Link to="/waste" className="ds-btn ds-btn-secondary">
                        Tapıntılara bax
                      </Link>
                      {job.analysis_id && (
                        <a className="ds-btn ds-btn-secondary" href={api.exportUrl(job.analysis_id, 'cleaned')}>
                          <Download size={15} /> Təmizlənmiş məlumat
                        </a>
                      )}
                    </div>
                  )}
                </>
              )}
            </Card>
          )}

          <Disclosure title="Əlavə parametrlər" hint="Bina konfiqurasiyası — yalnız simulyasiyalar üçün">
            {building ? (
              <>
                <dl className="grid gap-3 sm:grid-cols-3">
                  <Stat label="Mərtəbə sayı" value={num(building.floors)} />
                  <Stat label="Otaq / mərtəbə" value={building.rooms_by_floor ? 'Fərdi' : num(building.rooms_per_floor)} />
                  <Stat label="Ümumi sahə" value={`${num(building.gross_area_m2)} m²`} />
                  <Stat label="Ştat" value={`${num(building.staff_count)} nəfər`} />
                  <Stat label="İş saatları" value={`${String(building.work_start_hour).padStart(2, '0')}:00–${String(building.work_end_hour).padStart(2, '0')}:00`} />
                </dl>
                <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
                  <p className="flex items-center gap-2 text-[14px] text-body">
                    <Info size={15} className="shrink-0 text-brand" /> Bu parametrlər simulyasiyalarda istifadə olunur və ölçülmüş enerji istehlakını dəyişmir.
                  </p>
                  <Link to="/settings" className="ds-btn ds-btn-secondary ds-btn-sm">
                    <Settings2 size={14} /> Parametrləri dəyiş
                  </Link>
                </div>
              </>
            ) : (
              <Loader2 size={16} className="animate-spin text-muted" />
            )}
          </Disclosure>
        </div>
      )}

      {tab === 'active' && (
        <div className="mx-auto mt-8 max-w-[1000px]">
          <ActiveTab analysis={analysis} job={lifecycle?.job ?? null} onGoUpload={() => setTab('new')} />
        </div>
      )}

      {tab === 'history' && (
        <div className="mx-auto mt-8 max-w-[1000px] space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="ds-segmented" role="group" aria-label="Tarixçə görünüşü">
              <button className="ds-seg" aria-pressed={histView === 'analyses'} onClick={() => setHistView('analyses')}>
                Analizlər {list ? `· ${list.analyses.length}` : ''}
              </button>
              <button className="ds-seg" aria-pressed={histView === 'files'} onClick={() => setHistView('files')}>
                Yüklənmiş fayllar {list ? `· ${list.datasets.length}` : ''}
              </button>
            </div>
            <button className="ds-btn ds-btn-secondary ds-btn-sm" onClick={loadList}>
              <RefreshCw size={14} /> Yenilə
            </button>
          </div>
          {histView === 'analyses' ? (
            <>
              <p className="text-[14px] text-body">
                {cmp.length < 2 ? 'Köhnə analiz yalnız siz “Aç” düyməsini basanda aktiv olur. Müqayisə üçün iki analiz seçin.' : 'İki analiz müqayisə olunur.'}
              </p>
              {cmpItems.length === 2 && <CompareCard items={cmpItems} onClear={() => setCmp([])} />}
              {!list ? <Loader2 className="mx-auto animate-spin text-muted" /> : <HistoryList analyses={list.analyses} analysis={analysis} cmp={cmp} setCmp={setCmp} activate={activate} />}
            </>
          ) : !list ? (
            <Loader2 className="mx-auto animate-spin text-muted" />
          ) : (
            <FilesTab datasets={list.datasets} active={list.active} analyses={list.analyses} onDeleted={loadList} onUse={pickFile} inUse={inUse} />
          )}
        </div>
      )}
    </div>
  )
}
