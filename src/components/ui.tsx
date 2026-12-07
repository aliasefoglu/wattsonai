import type { ReactNode } from 'react'
import { AlertTriangle, FlaskConical, Info, Loader2, Ruler, ShieldQuestion, Cpu } from 'lucide-react'
import { PROVENANCE, type ProvKind } from '../lib/format'
import { RequireAnalysis } from './AnalysisState'

const PROV_STYLE: Record<ProvKind, { cls: string; icon: typeof Info }> = {
  measured: { cls: 'bg-[#E6F0F7] text-navy border-[#C5D9E8]', icon: Ruler },
  model: { cls: 'bg-mint text-green border-[#BFE3D4]', icon: Cpu },
  sim: { cls: 'bg-[#F1F4F2] text-[#4F5F56] border-[#DCE3DE]', icon: FlaskConical },
  assumption: { cls: 'bg-[#FBF3E3] text-[#8A5D0B] border-[#EED9AC]', icon: Info },
  confirm: { cls: 'bg-[#FCEBEB] text-[#A23434] border-[#F2C9C9]', icon: ShieldQuestion },
}

export function Prov({ kind, className = '' }: { kind: ProvKind; className?: string }) {
  const s = PROV_STYLE[kind]
  const I = s.icon
  return (
    <span className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10.5px] font-semibold whitespace-nowrap ${s.cls} ${className}`}>
      <I size={11} aria-hidden /> {PROVENANCE[kind]}
    </span>
  )
}

export function PageHeader({ eyebrow, title, intro, actions, badges }: { eyebrow: string; title: ReactNode; intro?: ReactNode; actions?: ReactNode; badges?: ReactNode }) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-4 border-b border-line pb-5">
      <div className="min-w-0">
        <div className="eyebrow">{eyebrow}</div>
        <h1 className="mt-1.5 text-[26px] leading-tight font-extrabold tracking-[-0.02em] text-navy sm:text-[30px]">{title}</h1>
        {intro && <p className="mt-2 max-w-[760px] text-[14px] leading-relaxed text-slate">{intro}</p>}
        {badges && <div className="mt-3 flex flex-wrap gap-2">{badges}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  )
}

export function Card({ title, subtitle, actions, children, className = '', pad = true }: { title?: ReactNode; subtitle?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; pad?: boolean }) {
  return (
    <section className={`card ${className}`}>
      {(title || actions) && (
        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-3.5">
          <div className="min-w-0">
            {title && <h2 className="text-[15px] font-bold tracking-tight text-navy">{title}</h2>}
            {subtitle && <p className="mt-0.5 text-[12.5px] leading-snug text-slate">{subtitle}</p>}
          </div>
          {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className={pad ? 'card-pad' : ''}>{children}</div>
    </section>
  )
}

export function Kpi({ label, value, unit, sub, prov, tone = 'default' }: { label: string; value: ReactNode; unit?: string; sub?: ReactNode; prov?: ProvKind; tone?: 'default' | 'warn' | 'good' | 'bad' }) {
  const toneCls = { default: 'text-navy', warn: 'text-[#9A6A12]', good: 'text-green', bad: 'text-red' }[tone]
  return (
    <div className="card flex min-w-0 flex-col gap-1 px-4 py-3.5">
      <span className="text-[12px] leading-tight font-semibold text-slate">{label}</span>
      {prov && (
        <span className="-mt-0.5">
          <Prov kind={prov} />
        </span>
      )}
      <div className={`num text-[24px] leading-none font-extrabold tracking-tight ${toneCls}`}>
        {value}
        {unit && <span className="ml-1 text-[12.5px] font-semibold text-slate-2">{unit}</span>}
      </div>
      {sub && <div className="text-[11.5px] leading-snug text-slate-2">{sub}</div>}
    </div>
  )
}

export function Spinner({ label }: { label?: string }) {
  return (
    <span className="inline-flex items-center gap-2 text-[13px] text-slate">
      <Loader2 size={15} className="animate-spin text-teal" /> {label}
    </span>
  )
}

export function Notice({ tone = 'info', children }: { tone?: 'info' | 'warn' | 'error' | 'sim'; children: ReactNode }) {
  const m = {
    info: 'border-[#CFE0EC] bg-[#EAF2F8] text-[#24506F]',
    warn: 'border-[#F1DDB6] bg-[#FFF5E5] text-[#7A5414]',
    error: 'border-[#F2C9C9] bg-[#FCEEEE] text-[#9B2C2C]',
    sim: 'border-[#DCE3DE] bg-[#F4F6F4] text-[#3E4D45]',
  }[tone]
  const I = tone === 'error' || tone === 'warn' ? AlertTriangle : tone === 'sim' ? FlaskConical : Info
  return (
    <div role="note" className={`flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-[12.5px] leading-relaxed ${m}`}>
      <I size={15} className="mt-0.5 shrink-0" aria-hidden />
      <div>{children}</div>
    </div>
  )
}

/** Gate for analytical pages: results only for a completed analysis of the current dataset (see AnalysisState). */
export function NeedsAnalysis({ children }: { children: ReactNode }) {
  return <RequireAnalysis>{children}</RequireAnalysis>
}

export function Segmented<T extends string>({ value, options, onChange, size = 'md' }: { value: T; options: { value: T; label: ReactNode }[]; onChange: (v: T) => void; size?: 'sm' | 'md' }) {
  return (
    <div role="radiogroup" className="inline-flex rounded-[10px] border border-line-2 bg-white p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={`rounded-[8px] font-semibold transition ${size === 'sm' ? 'px-2.5 py-1 text-[11.5px]' : 'px-3 py-1.5 text-[12.5px]'} ${
            value === o.value ? 'bg-navy text-white' : 'text-slate hover:text-navy'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function ConfidenceBar({ value }: { value: number }) {
  const c = value >= 0.85 ? '#176B4D' : value >= 0.6 ? '#087F78' : value >= 0.45 ? '#D99A25' : '#8795A1'
  return (
    <span className="inline-flex items-center gap-1.5" title="Evristik etibar göstəricisi (ehtimal deyil)">
      <span className="h-1.5 w-12 overflow-hidden rounded-full bg-line">
        <span className="block h-full rounded-full" style={{ width: `${Math.round(value * 100)}%`, background: c }} />
      </span>
      <span className="num text-[11.5px] font-semibold text-slate">{value.toFixed(2)}</span>
    </span>
  )
}

export function DaypartTag({ part }: { part: string }) {
  const colors: Record<string, string> = {
    gecə: 'bg-[#E9ECF5] text-[#2E3D66]',
    'səhər tezdən': 'bg-[#EFECF9] text-[#4E428F]',
    'iş saatları': 'bg-mint text-teal',
    axşam: 'bg-[#FBF1E2] text-[#87540F]',
    'bütün gün': 'bg-[#F8E9EF] text-[#8D2F51]',
    'qeyri-iş günü': 'bg-[#EAF0F3] text-[#3D5A6B]',
  }
  return <span className={`inline-block rounded-md px-1.5 py-0.5 text-[11.5px] font-semibold whitespace-nowrap ${colors[part] ?? 'bg-line text-slate'}`}>{part}</span>
}
