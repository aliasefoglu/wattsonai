import { RotateCcw } from 'lucide-react'
import { setState, useApp } from '../state/store'
import { DAYPARTS, MONTHS_AZ } from '../lib/format'
import { Segmented } from './ui'

export function FilterBar({ showConfidence = true }: { showConfidence?: boolean }) {
  const f = useApp((s) => s.filters)
  const a = useApp((s) => s.analysis)
  const set = (p: Partial<typeof f>) => setState((s) => ({ filters: { ...s.filters, ...p } }))
  if (!a) return null
  const min = a.dataset_period.start.slice(0, 10)
  const max = a.dataset_period.end.slice(0, 10)
  const year = +min.slice(0, 4)
  const months = Array.from(new Set(a.monthly.map((m) => m.period)))
  const curMonth = f.from && f.to && f.from.slice(0, 7) === f.to.slice(0, 7) && f.from.endsWith('-01') ? f.from.slice(0, 7) : ''
  return (
    <div className="card mb-5 flex flex-wrap items-end gap-x-4 gap-y-3 px-4 py-3" role="group" aria-label="Filtrlər">
      <label className="block">
        <span className="label">Başlanğıc</span>
        <input type="date" className="input mt-1 w-[150px]" min={min} max={max} value={f.from ?? ''} onChange={(e) => set({ from: e.target.value || null })} />
      </label>
      <label className="block">
        <span className="label">Son</span>
        <input type="date" className="input mt-1 w-[150px]" min={min} max={max} value={f.to ?? ''} onChange={(e) => set({ to: e.target.value || null })} />
      </label>
      <label className="block">
        <span className="label">Ay</span>
        <select
          className="input mt-1 w-[150px]"
          value={curMonth}
          onChange={(e) => {
            const p = e.target.value
            if (!p) return set({ from: null, to: null })
            const [y, m] = p.split('-').map(Number)
            const last = new Date(y, m, 0).getDate()
            set({ from: `${p}-01`, to: `${p}-${String(last).padStart(2, '0')}` })
          }}
        >
          <option value="">Bütün dövr</option>
          {months.map((p) => (
            <option key={p} value={p}>
              {MONTHS_AZ[+p.slice(5, 7) - 1]} {+p.slice(0, 4) !== year ? p.slice(0, 4) : ''}
            </option>
          ))}
        </select>
      </label>
      <div>
        <span className="label">Gün tipi</span>
        <div className="mt-1">
          <Segmented
            value={f.workday}
            onChange={(v) => set({ workday: v })}
            options={[
              { value: 'all', label: 'Hamısı' },
              { value: 'work', label: 'İş günü' },
              { value: 'nonwork', label: 'Qeyri-iş günü' },
            ]}
          />
        </div>
      </div>
      <div className="min-w-0">
        <span className="label">Günün hissəsi</span>
        <div className="mt-1 flex flex-wrap gap-1">
          {DAYPARTS.filter((d) => d !== 'bütün gün').map((d) => (
            <button
              key={d}
              className="chip"
              aria-pressed={f.dayparts.includes(d)}
              onClick={() => set({ dayparts: f.dayparts.includes(d) ? f.dayparts.filter((x) => x !== d) : [...f.dayparts, d] })}
            >
              {d}
            </button>
          ))}
        </div>
      </div>
      {showConfidence && (
        <label className="block">
          <span className="label">Min. etibar: {f.minConfidence.toFixed(2)}</span>
          <input type="range" min={0} max={0.95} step={0.05} className="mt-2 block w-[130px]" value={f.minConfidence} onChange={(e) => set({ minConfidence: +e.target.value })} />
        </label>
      )}
      <button className="btn btn-ghost btn-sm ml-auto" onClick={() => set({ from: null, to: null, dayparts: [], workday: 'all', minConfidence: 0 })}>
        <RotateCcw size={13} /> Sıfırla
      </button>
    </div>
  )
}
