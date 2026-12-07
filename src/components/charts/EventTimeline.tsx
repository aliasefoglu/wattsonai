import { useNavigate } from 'react-router-dom'
import type { WasteEvent } from '../../lib/types'
import { DAYPARTS, DAYPART_COLORS, MONTHS_SHORT, kwh, dateAz } from '../../lib/format'

/** Gantt-style timeline: one lane per official daypart, one bar per event. Click opens evidence. */
export function EventTimeline({ events, start, end, onPick }: { events: WasteEvent[]; start: string; end: string; onPick?: (eid: string) => void }) {
  const nav = useNavigate()
  const t0 = new Date(start.slice(0, 10)).getTime()
  const t1 = new Date(end.slice(0, 10)).getTime() + 86400000
  const span = t1 - t0
  const x = (d: string) => ((new Date(d).getTime() - t0) / span) * 100
  const lanes = DAYPARTS.filter((p) => events.some((e) => e.daypart === p))
  const months: { label: string; left: number }[] = []
  const d = new Date(t0)
  d.setDate(1)
  while (d.getTime() < t1) {
    if (d.getTime() >= t0) months.push({ label: MONTHS_SHORT[d.getMonth()], left: ((d.getTime() - t0) / span) * 100 })
    d.setMonth(d.getMonth() + 1)
  }
  if (!lanes.length) return <p className="py-8 text-center text-[13px] text-slate">Seçilmiş filtrlərdə hadisə yoxdur.</p>
  return (
    <div className="w-full">
      <div className="relative ml-[112px] h-5 border-b border-line">
        {months.map((m) => (
          <span key={m.left} className="absolute top-0 font-mono text-[10px] text-slate-2" style={{ left: `${m.left}%` }}>
            {m.label}
          </span>
        ))}
      </div>
      {lanes.map((lane) => (
        <div key={lane} className="flex items-center border-b border-line/60">
          <div className="w-[112px] shrink-0 py-2 pr-2 text-[11.5px] font-semibold text-slate">{lane}</div>
          <div className="relative h-8 flex-1">
            {months.map((m) => (
              <span key={m.left} className="absolute inset-y-0 w-px bg-line/70" style={{ left: `${m.left}%` }} />
            ))}
            {events
              .filter((e) => e.daypart === lane)
              .map((e) => {
                const l = x(e.start)
                const w = Math.max(x(new Date(new Date(e.end).getTime() + 86400000).toISOString().slice(0, 10)) - l, 0.5)
                return (
                  <button
                    key={e.eid}
                    title={`${e.eid}: ${dateAz(e.start)} — ${dateAz(e.end)} · ${kwh(e.excess_kwh)}`}
                    aria-label={`${e.eid} ${e.daypart} ${e.start}–${e.end}`}
                    onClick={() => (onPick ? onPick(e.eid) : nav(`/waste?ev=${e.eid}`))}
                    className="absolute top-1.5 h-5 rounded-[4px] border-2 border-white transition hover:brightness-110 focus-visible:outline-2"
                    style={{
                      left: `${l}%`,
                      width: `${w}%`,
                      minWidth: 6,
                      background: DAYPART_COLORS[e.daypart],
                      opacity: e.selected ? 1 : 0.45,
                      backgroundImage: e.selected ? undefined : 'repeating-linear-gradient(45deg, rgba(255,255,255,.55) 0 3px, transparent 3px 6px)',
                    }}
                  />
                )
              })}
          </div>
        </div>
      ))}
      <p className="mt-2 text-[11px] text-slate-2">Dolğun zolaq — rəsmi təqdimata seçilmiş tapıntı; ştrixli — zəif namizəd. Klikləyin: sübut paneli açılır.</p>
    </div>
  )
}
