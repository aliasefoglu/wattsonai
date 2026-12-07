import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { BarChart3, Download, Info, MoreHorizontal, Table2 } from 'lucide-react'
import { num } from '../../lib/format'
import { exportSvgPng } from './ChartCard'

/** Chart colour roles, design system v2. */
export const PAL = {
  actual: '#176B49',
  secondary: '#A4B5AA',
  forecast: '#427EAA',
  forecastSoft: '#EAF2F8',
  excess: '#DC4545',
  temp: '#64736B',
  grid: '#EEF1EE',
  axis: '#87938B',
  neutral: '#CBD5CE',
}
export const AXIS2 = { fontSize: 12, fill: PAL.axis, fontFamily: '"Hanken Grotesk Variable", "Inter Variable", sans-serif' }

export type DataKind = 'measured' | 'model' | 'mixed' | 'estimate'
const KIND: Record<DataKind, string> = {
  measured: 'Ölçülmüş',
  model: 'Model hesablaması',
  mixed: 'Ölçülmüş və model',
  estimate: 'Model qiymətləndirməsi · fərziyyələrə əsaslanır',
}

/* ------------------------------------------------------------------ tooltip */

interface TipItem {
  name?: string
  value?: unknown
  color?: string
  fill?: string
  dataKey?: string | number
}

export function ChartTip({
  active,
  payload,
  label,
  labelFmt,
  unit = 'kVt·saat',
  units,
}: {
  active?: boolean
  payload?: TipItem[]
  label?: string | number
  labelFmt?: (l: string) => string
  unit?: string
  units?: Record<string, string>
}) {
  if (!active || !payload?.length) return null
  const items = payload.filter((p) => typeof p.value === 'number')
  if (!items.length) return null
  return (
    <div className="rounded-[14px] border border-border bg-surface px-4 py-3 text-[13px] shadow-[var(--shadow-pop)]">
      {label !== undefined && label !== '' && <div className="mb-1.5 font-medium text-heading">{labelFmt ? labelFmt(String(label)) : label}</div>}
      {items.map((p) => {
        const v = p.value as number
        const u = units?.[String(p.dataKey)] ?? unit
        return (
          <div key={String(p.dataKey) + p.name} className="flex items-center justify-between gap-6 text-body">
            <span className="flex items-center gap-2">
              <span className="size-2 rounded-full" style={{ background: p.color || p.fill }} />
              {p.name}
            </span>
            <span className="num font-medium text-heading">
              {num(v, Math.abs(v) < 100 && !Number.isInteger(v) ? 1 : 0)} {u}
            </span>
          </div>
        )
      })}
    </div>
  )
}

/* ------------------------------------------------------------------ legend + segmented */

export type LegendEntry = [label: string, color: string, style?: 'dot' | 'line' | 'dashed' | 'band']

export function Legend({ items }: { items: LegendEntry[] }) {
  return (
    <div className="flex flex-wrap gap-x-5 gap-y-1.5 text-[13px] text-body">
      {items.map(([l, c, st = 'dot']) => (
        <span key={l} className="flex items-center gap-2">
          {st === 'dot' ? (
            <span className="size-2.5 rounded-full" style={{ background: c }} />
          ) : st === 'band' ? (
            <span className="h-2.5 w-4 rounded-[3px]" style={{ background: c, opacity: 0.45 }} />
          ) : (
            <svg width="16" height="4" aria-hidden>
              <line x1="0" y1="2" x2="16" y2="2" stroke={c} strokeWidth="2.2" strokeDasharray={st === 'dashed' ? '4 3' : undefined} strokeLinecap="round" />
            </svg>
          )}
          {l}
        </span>
      ))}
    </div>
  )
}

export function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="flex rounded-full bg-page p-1" role="group" aria-label={label}>
      {options.map(([v, l]) => (
        <button
          key={v}
          aria-pressed={value === v}
          onClick={() => onChange(v)}
          className={`h-8 rounded-full px-3.5 text-[13px] font-medium whitespace-nowrap transition-colors ${
            value === v ? 'bg-surface text-heading shadow-[0_1px_3px_rgba(20,46,36,.1)]' : 'text-body hover:text-heading'
          }`}
        >
          {l}
        </button>
      ))}
    </div>
  )
}

/* ------------------------------------------------------------------ overflow menu */

function PanelMenu({ asTable, canTable, onTable, onPng, info }: { asTable: boolean; canTable: boolean; onTable: () => void; onPng: () => void; info?: ReactNode }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const h = (e: PointerEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false)
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('pointerdown', h)
    document.addEventListener('keydown', k)
    return () => {
      document.removeEventListener('pointerdown', h)
      document.removeEventListener('keydown', k)
    }
  }, [open])
  const item = 'flex w-full items-center gap-2.5 rounded-[10px] px-3 py-2 text-left text-[14px] text-heading hover:bg-page'
  return (
    <div ref={ref} className="relative">
      <button
        className="grid size-9 place-items-center rounded-full text-body transition-colors hover:bg-page hover:text-heading"
        aria-label="Qrafik seçimləri"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <MoreHorizontal size={18} />
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 4 }}
            transition={{ duration: 0.14 }}
            className="absolute top-full right-0 z-30 mt-1.5 w-[280px] rounded-[16px] border border-border bg-surface p-1.5 shadow-[var(--shadow-pop)]"
            role="menu"
          >
            {canTable && (
              <button role="menuitem" className={item} onClick={() => (onTable(), setOpen(false))}>
                {asTable ? <BarChart3 size={16} className="text-body" /> : <Table2 size={16} className="text-body" />}
                {asTable ? 'Qrafik kimi göstər' : 'Cədvəl kimi göstər'}
              </button>
            )}
            {!asTable && (
              <button role="menuitem" className={item} onClick={() => (onPng(), setOpen(false))}>
                <Download size={16} className="text-body" /> PNG kimi yüklə
              </button>
            )}
            {info && (
              <div className="mt-1 flex gap-2.5 border-t border-border px-3 pt-2.5 pb-2 text-[13px] leading-relaxed text-body">
                <Info size={16} className="mt-0.5 shrink-0 text-muted" />
                <div>{info}</div>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

/* ------------------------------------------------------------------ panel */

export function Panel({
  title,
  subtitle,
  kind,
  legend,
  controls,
  table,
  info,
  height = 300,
  className = '',
  children,
}: {
  title: string
  subtitle?: ReactNode
  kind?: DataKind
  legend?: LegendEntry[]
  controls?: ReactNode
  table?: { columns: string[]; rows: (string | number | null)[][] }
  /** secondary / technical notes, shown in the "⋯" menu */
  info?: ReactNode
  height?: number
  className?: string
  children: ReactNode
}) {
  const [asTable, setAsTable] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  return (
    <figure className={`min-w-0 rounded-[20px] bg-surface p-6 shadow-[var(--shadow-ds)] ${className}`}>
      <figcaption className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="min-w-0 flex-1 basis-[260px]">
          <h3 className="text-[18px] font-semibold tracking-[-0.3px] text-heading">{title}</h3>
          {(subtitle || kind) && (
            <p className="mt-1 text-[14px] leading-relaxed text-body">
              {kind && <span className={kind === 'measured' ? 'text-brand' : 'text-heading'}>{KIND[kind]}</span>}
              {kind && subtitle && <span className="text-muted"> · </span>}
              {subtitle}
            </p>
          )}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {controls}
          <PanelMenu asTable={asTable} canTable={!!table} onTable={() => setAsTable((v) => !v)} onPng={() => exportSvgPng(box.current, title)} info={info} />
        </div>
      </figcaption>
      {legend && legend.length > 0 && !asTable && (
        <div className="mt-4">
          <Legend items={legend} />
        </div>
      )}
      <div ref={box} className="mt-4" style={{ height }}>
        {asTable && table ? (
          <div className="scroll-thin h-full overflow-auto rounded-[14px] border border-border">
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
                      <td key={j}>{typeof v === 'number' ? num(v, Math.abs(v) < 100 ? 1 : 0) : (v ?? '—')}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          children
        )}
      </div>
    </figure>
  )
}
