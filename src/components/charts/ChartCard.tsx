import { useRef, useState, type ReactNode } from 'react'
import { BarChart3, Download, Table2 } from 'lucide-react'
import { Prov } from '../ui'
import type { ProvKind } from '../../lib/format'
import { num } from '../../lib/format'

export const AXIS = { fontSize: 11, fill: '#8795A1', fontFamily: 'IBM Plex Mono, monospace' }

export interface LegendItem {
  label: string
  color: string
  dashed?: boolean
  band?: boolean
}

/** Downloads the first SVG inside `el` as a PNG (white background, 2x). */
export function exportSvgPng(el: HTMLElement | null, name: string) {
  const svg = el?.querySelector('svg.recharts-surface, svg') as SVGSVGElement | null
  if (!svg) return
  const clone = svg.cloneNode(true) as SVGSVGElement
  const { width, height } = svg.getBoundingClientRect()
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  clone.setAttribute('width', String(width))
  clone.setAttribute('height', String(height))
  const data = new XMLSerializer().serializeToString(clone)
  const img = new Image()
  img.onload = () => {
    const c = document.createElement('canvas')
    c.width = width * 2
    c.height = height * 2
    const ctx = c.getContext('2d')!
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, c.width, c.height)
    ctx.scale(2, 2)
    ctx.drawImage(img, 0, 0)
    const a = document.createElement('a')
    a.href = c.toDataURL('image/png')
    a.download = `${name}.png`
    a.click()
  }
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(data)
}

export function ChartCard({
  title,
  takeaway,
  legend,
  table,
  prov,
  children,
  height = 280,
  className = '',
  actions,
}: {
  title: string
  takeaway?: ReactNode
  legend?: LegendItem[]
  table?: { columns: string[]; rows: (string | number | null)[][] }
  prov?: ProvKind[]
  children: ReactNode
  height?: number
  className?: string
  actions?: ReactNode
}) {
  const [asTable, setAsTable] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  return (
    <figure className={`card min-w-0 px-5 py-4 ${className}`}>
      <figcaption className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-[14.5px] font-bold tracking-tight text-navy">{title}</h3>
          {takeaway && <p className="mt-0.5 max-w-[640px] text-[12.5px] leading-snug text-slate">{takeaway}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {prov?.map((p) => <Prov key={p} kind={p} />)}
          {actions}
          {table && (
            <button onClick={() => setAsTable((v) => !v)} className="btn btn-outline btn-sm" aria-pressed={asTable} title="Cədvəl / qrafik">
              {asTable ? <BarChart3 size={13} /> : <Table2 size={13} />}
              <span className="sr-only">{asTable ? 'Qrafik' : 'Cədvəl'}</span>
            </button>
          )}
          {!asTable && (
            <button onClick={() => exportSvgPng(box.current, title)} className="btn btn-outline btn-sm" title="PNG kimi yüklə">
              <Download size={13} />
              <span className="sr-only">PNG yüklə</span>
            </button>
          )}
        </div>
      </figcaption>
      {legend && legend.length > 1 && !asTable && (
        <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-[11.5px] text-slate">
          {legend.map((l) => (
            <span key={l.label} className="flex items-center gap-1.5">
              {l.dashed ? (
                <svg width="16" height="4" aria-hidden>
                  <line x1="0" y1="2" x2="16" y2="2" stroke={l.color} strokeWidth="2" strokeDasharray="4 3" />
                </svg>
              ) : l.band ? (
                <span className="h-2.5 w-4 rounded-sm" style={{ background: l.color, opacity: 0.35 }} />
              ) : (
                <span className="h-2.5 w-2.5 rounded-[3px]" style={{ background: l.color }} />
              )}
              {l.label}
            </span>
          ))}
        </div>
      )}
      <div ref={box} className="mt-3" style={{ height }}>
        {asTable && table ? (
          <div className="scroll-thin h-full overflow-auto rounded-lg border border-line">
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

interface TipPayload {
  name?: string
  value?: number | string | (number | string)[]
  color?: string
  dataKey?: string | number
  payload?: Record<string, unknown>
}

export function Tip({ active, payload, label, unit = 'kVt·saat', labelFmt }: { active?: boolean; payload?: TipPayload[]; label?: string | number; unit?: string; labelFmt?: (l: string | number) => string }) {
  if (!active || !payload?.length) return null
  return (
    <div className="rounded-lg bg-navy px-3 py-2 text-[12px] text-white shadow-[var(--shadow-float)]">
      <div className="mb-1 font-mono text-[10.5px] text-white/60">{label !== undefined && labelFmt ? labelFmt(label) : label}</div>
      {payload
        .filter((p) => p.value !== undefined && p.value !== null && !Array.isArray(p.value))
        .map((p) => (
          <div key={String(p.dataKey) + p.name} className="flex items-center justify-between gap-5">
            <span className="flex items-center gap-1.5">
              <span className="size-2 rounded-full" style={{ background: p.color }} />
              {p.name}
            </span>
            <span className="num font-semibold">
              {typeof p.value === 'number' ? num(p.value, Math.abs(p.value) < 100 ? 1 : 0) : String(p.value)} {unit}
            </span>
          </div>
        ))}
    </div>
  )
}
