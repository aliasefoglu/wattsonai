import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { ChevronDown, RotateCcw, SlidersHorizontal, X } from 'lucide-react'
import { setState, useApp } from '../state/store'
import { isDefaultFilter } from '../lib/derive'
import { DAYPARTS, MONTHS_AZ, dateAz } from '../lib/format'
import type { Analysis } from '../lib/types'

/** Compact filter controls (design system v2): period select, "Filtrlər" popover and removable active-filter chips.
 *  They read and write the same global `filters` state as the classic FilterBar. */
type Filters = ReturnType<typeof useFilters>['f']

export function useFilters() {
  const f = useApp((s) => s.filters)
  const set = (p: Partial<typeof f>) => setState((s) => ({ filters: { ...s.filters, ...p } }))
  const reset = () => set({ from: null, to: null, dayparts: [], workday: 'all', minConfidence: 0 })
  return { f, set, reset }
}

/** "YYYY-MM" when the date filter covers exactly one calendar month, otherwise ''. */
const monthOf = (f: Filters) => (f.from && f.to && f.from.slice(0, 7) === f.to.slice(0, 7) && f.from.endsWith('-01') ? f.from.slice(0, 7) : '')

function setMonth(p: string, set: (x: Partial<Filters>) => void) {
  if (!p) return set({ from: null, to: null })
  const [y, m] = p.split('-').map(Number)
  const last = new Date(y, m, 0).getDate()
  set({ from: `${p}-01`, to: `${p}-${String(last).padStart(2, '0')}` })
}

export function MonthSelect({ a }: { a: Analysis }) {
  const { f, set } = useFilters()
  const year = +a.dataset_period.start.slice(0, 4)
  const months = Array.from(new Set(a.monthly.map((m) => m.period)))
  const cur = monthOf(f)
  const custom = !cur && (f.from || f.to)
  return (
    <label className="relative">
      <span className="sr-only">Dövr</span>
      <select
        className="h-[46px] appearance-none rounded-full border border-border bg-surface pr-10 pl-4 text-[14px] font-medium text-heading outline-none focus-visible:border-brand/40"
        value={custom ? 'custom' : cur}
        onChange={(e) => e.target.value !== 'custom' && setMonth(e.target.value, set)}
      >
        <option value="">Bütün dövr</option>
        {custom && <option value="custom">Seçilmiş tarix aralığı</option>}
        {months.map((p) => (
          <option key={p} value={p}>
            {MONTHS_AZ[+p.slice(5, 7) - 1]} {+p.slice(0, 4) !== year ? p.slice(0, 4) : ''}
          </option>
        ))}
      </select>
      <ChevronDown size={16} className="pointer-events-none absolute top-1/2 right-4 -translate-y-1/2 text-body" />
    </label>
  )
}

/* ------------------------------------------------------------------ filters popover */

function FilterPopover({ a, onClose, showConfidence }: { a: Analysis; onClose: () => void; showConfidence: boolean }) {
  const { f, set, reset } = useFilters()
  const min = a.dataset_period.start.slice(0, 10)
  const max = a.dataset_period.end.slice(0, 10)
  const field = 'mt-1.5 h-11 w-full rounded-[14px] border border-border bg-surface px-3 text-[14px] text-heading outline-none focus:border-brand/40'
  const pill = (on: boolean) => `h-9 rounded-full px-3.5 text-[13px] font-medium transition-colors ${on ? 'bg-brand text-white' : 'bg-page text-body hover:text-heading'}`
  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 4 }}
      transition={{ duration: 0.16 }}
      className="absolute top-full right-0 z-40 mt-2 w-[min(440px,calc(100vw-32px))] rounded-[20px] border border-border bg-surface p-6 shadow-[var(--shadow-pop)]"
      role="dialog"
      aria-label="Filtrlər"
    >
      <div className="flex items-center justify-between">
        <div className="text-[17px] font-semibold text-heading">Filtrlər</div>
        <button className="grid size-9 place-items-center rounded-full text-body hover:bg-page" onClick={onClose} aria-label="Bağla">
          <X size={17} />
        </button>
      </div>
      <div className="mt-5 grid grid-cols-2 gap-3">
        <label className="block text-[13px] font-medium text-body">
          Başlanğıc
          <input type="date" className={field} min={min} max={max} value={f.from ?? ''} onChange={(e) => set({ from: e.target.value || null })} />
        </label>
        <label className="block text-[13px] font-medium text-body">
          Son
          <input type="date" className={field} min={min} max={max} value={f.to ?? ''} onChange={(e) => set({ to: e.target.value || null })} />
        </label>
      </div>
      <label className="mt-4 block text-[13px] font-medium text-body">
        Ay
        <select className={field} value={monthOf(f)} onChange={(e) => setMonth(e.target.value, set)}>
          <option value="">Bütün dövr</option>
          {Array.from(new Set(a.monthly.map((m) => m.period))).map((p) => (
            <option key={p} value={p}>
              {MONTHS_AZ[+p.slice(5, 7) - 1]} {p.slice(0, 4)}
            </option>
          ))}
        </select>
      </label>
      <div className="mt-5 text-[13px] font-medium text-body">Gün tipi</div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {(
          [
            ['all', 'Hamısı'],
            ['work', 'İş günü'],
            ['nonwork', 'Qeyri-iş günü'],
          ] as const
        ).map(([v, l]) => (
          <button key={v} className={pill(f.workday === v)} aria-pressed={f.workday === v} onClick={() => set({ workday: v })}>
            {l}
          </button>
        ))}
      </div>
      <div className="mt-5 text-[13px] font-medium text-body">Günün hissəsi</div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {DAYPARTS.filter((d) => d !== 'bütün gün').map((d) => {
          const on = f.dayparts.includes(d)
          return (
            <button key={d} className={pill(on)} aria-pressed={on} onClick={() => set({ dayparts: on ? f.dayparts.filter((x) => x !== d) : [...f.dayparts, d] })}>
              {d}
            </button>
          )
        })}
      </div>
      {showConfidence && (
      <label className="mt-5 block">
        <span className="flex items-center justify-between text-[13px] font-medium text-body">
          Minimum etibar göstəricisi <span className="num text-heading">{f.minConfidence.toFixed(2)}</span>
        </span>
        <input type="range" min={0} max={0.95} step={0.05} className="mt-2 block w-full" value={f.minConfidence} onChange={(e) => set({ minConfidence: +e.target.value })} />
        <span className="mt-1 block text-[12.5px] text-muted">Evristik 0–1 göstərici (ehtimal deyil).</span>
      </label>
      )}
      <div className="mt-6 flex items-center justify-between">
        <button className="inline-flex items-center gap-1.5 text-[14px] font-medium text-body hover:text-heading" onClick={reset}>
          <RotateCcw size={15} /> Sıfırla
        </button>
        <button className="ds-btn ds-btn-primary ds-btn-sm" onClick={onClose}>
          Tətbiq et
        </button>
      </div>
    </motion.div>
  )
}

export function FiltersButton({ a, showConfidence = true }: { a: Analysis; showConfidence?: boolean }) {
  const [open, setOpen] = useState(false)
  const { f } = useFilters()
  const ref = useRef<HTMLDivElement>(null)
  const count = (f.from || f.to ? 1 : 0) + (f.workday !== 'all' ? 1 : 0) + f.dayparts.length + (f.minConfidence > 0 ? 1 : 0)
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
  return (
    <div ref={ref} className="relative">
      <button className="ds-btn ds-btn-secondary" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <SlidersHorizontal size={16} /> Filtrlər
        {count > 0 && <span className="num grid size-5 place-items-center rounded-full bg-brand text-[11px] text-white">{count}</span>}
      </button>
      <AnimatePresence>{open && <FilterPopover a={a} showConfidence={showConfidence} onClose={() => setOpen(false)} />}</AnimatePresence>
    </div>
  )
}

export function ActiveFilters() {
  const { f, set, reset } = useFilters()
  if (isDefaultFilter(f)) return null
  const chips: { label: string; clear: () => void }[] = []
  const m = monthOf(f)
  if (m) chips.push({ label: `${MONTHS_AZ[+m.slice(5, 7) - 1]} ${m.slice(0, 4)}`, clear: () => set({ from: null, to: null }) })
  else if (f.from || f.to) chips.push({ label: `${f.from ? dateAz(f.from) : '…'} — ${f.to ? dateAz(f.to) : '…'}`, clear: () => set({ from: null, to: null }) })
  if (f.workday !== 'all') chips.push({ label: f.workday === 'work' ? 'İş günü' : 'Qeyri-iş günü', clear: () => set({ workday: 'all' }) })
  for (const d of f.dayparts) chips.push({ label: d, clear: () => set({ dayparts: f.dayparts.filter((x) => x !== d) }) })
  if (f.minConfidence > 0) chips.push({ label: `Etibar ≥ ${f.minConfidence.toFixed(2)}`, clear: () => set({ minConfidence: 0 }) })
  return (
    <div className="mt-6 flex flex-wrap items-center gap-2" aria-label="Aktiv filtrlər">
      <span className="text-[14px] text-body">Filtrlər:</span>
      {chips.map((c) => (
        <span key={c.label} className="inline-flex h-8 items-center gap-1 rounded-full bg-brand-soft pr-1.5 pl-3 text-[13px] font-medium text-brand">
          {c.label}
          <button className="grid size-5 place-items-center rounded-full hover:bg-brand/10" onClick={c.clear} aria-label={`${c.label} filtrini sil`}>
            <X size={13} />
          </button>
        </span>
      ))}
      <button className="ml-1 text-[13px] font-medium text-body underline-offset-2 hover:text-heading hover:underline" onClick={reset}>
        Hamısını sıfırla
      </button>
    </div>
  )
}

