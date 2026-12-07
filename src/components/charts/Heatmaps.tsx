import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { MONTHS_SHORT, num, dateAz } from '../../lib/format'

/** Sequential green scale (design system v2): light = low, dark = high. */
const SEQ = ['#E8F3EC', '#C6E0D0', '#A7C9B5', '#7FB096', '#4F8F70', '#2A7553', '#176B49', '#0F4A32']
const FONT = '"Hanken Grotesk Variable", "Inter Variable", sans-serif'

function seqColor(v: number, min: number, max: number) {
  if (max <= min) return SEQ[3]
  const t = Math.max(0, Math.min(0.999, (v - min) / (max - min)))
  return SEQ[Math.floor(t * SEQ.length)]
}
function divColor(v: number, lim: number) {
  // diverging: green (below expected) - neutral - red (above expected)
  const t = Math.max(-1, Math.min(1, v / (lim || 1)))
  if (Math.abs(t) < 0.08) return '#F0F2EF'
  const a = 0.15 + 0.85 * Math.abs(t)
  return t > 0 ? `rgba(220,69,69,${a})` : `rgba(23,107,73,${a})`
}

export function HourMonthHeat({ grid, mode, unit = 'kVt·saat' }: { grid: (number | null)[][]; mode: 'seq' | 'div'; unit?: string }) {
  const [hover, setHover] = useState<{ m: number; h: number; v: number } | null>(null)
  const vals = grid.flat().filter((v): v is number => v !== null)
  const min = Math.min(...vals)
  const max = Math.max(...vals)
  const lim = Math.max(Math.abs(min), Math.abs(max))
  return (
    <div className="relative h-full w-full">
      <svg viewBox="0 0 640 260" className="h-full w-full" role="img" aria-label="Saat × ay istilik xəritəsi">
        {grid.map((row, m) =>
          row.map((v, h) => (
            <rect
              key={`${m}-${h}`}
              x={44 + h * 24}
              y={4 + m * 19}
              width={22}
              height={17}
              rx={3}
              fill={v === null ? '#F5F6F4' : mode === 'seq' ? seqColor(v, min, max) : divColor(v, lim)}
              onMouseEnter={() => v !== null && setHover({ m, h, v })}
              onMouseLeave={() => setHover(null)}
            />
          )),
        )}
        {MONTHS_SHORT.map((l, m) => (
          <text key={l} x={38} y={16 + m * 19} textAnchor="end" fontSize={10} fill="#87938B" fontFamily={FONT}>
            {l}
          </text>
        ))}
        {Array.from({ length: 24 }, (_, h) =>
          h % 3 === 0 ? (
            <text key={h} x={55 + h * 24} y={250} textAnchor="middle" fontSize={10} fill="#87938B" fontFamily={FONT}>
              {h}
            </text>
          ) : null,
        )}
      </svg>
      {hover && (
        <div className="pointer-events-none absolute top-1 right-1 rounded-[12px] border border-border bg-surface px-3 py-2 text-[13px] text-body shadow-[var(--shadow-pop)]">
          {MONTHS_SHORT[hover.m]} · {String(hover.h).padStart(2, '0')}:00 — <b className="num font-medium text-heading">{num(hover.v, 1)}</b> {unit}
        </div>
      )}
    </div>
  )
}

export function CalendarHeat({ days, mode }: { days: { date: string; actual: number; residual: number; event: string; workday: boolean }[]; mode: 'actual' | 'residual' }) {
  const nav = useNavigate()
  const [hover, setHover] = useState<(typeof days)[number] | null>(null)
  if (!days.length) return null
  const first = new Date(days[0].date + 'T00:00:00')
  const offset = (first.getDay() + 6) % 7
  const vals = days.map((d) => (mode === 'actual' ? d.actual : d.residual))
  const min = Math.min(...vals)
  const max = Math.max(...vals)
  const lim = Math.max(Math.abs(min), Math.abs(max))
  const weeks = Math.ceil((days.length + offset) / 7)
  const cell = 12
  return (
    <div className="relative h-full w-full overflow-x-auto">
      <svg viewBox={`0 0 ${40 + weeks * (cell + 2)} ${7 * (cell + 2) + 22}`} className="h-full min-w-[680px]" role="img" aria-label="Təqvim istilik xəritəsi">
        {['B.e', 'Ç.a', 'Ç', 'C.a', 'C', 'Ş', 'B'].map((l, i) => (
          <text key={l} x={30} y={10 + i * (cell + 2)} textAnchor="end" fontSize={8} fill="#87938B" fontFamily={FONT}>
            {l}
          </text>
        ))}
        {days.map((d, i) => {
          const k = i + offset
          const w = Math.floor(k / 7)
          const dow = k % 7
          const v = mode === 'actual' ? d.actual : d.residual
          return (
            <rect
              key={d.date}
              x={36 + w * (cell + 2)}
              y={dow * (cell + 2)}
              width={cell}
              height={cell}
              rx={2.5}
              fill={mode === 'actual' ? seqColor(v, min, max) : divColor(v, lim)}
              stroke={d.event ? '#142E24' : 'none'}
              strokeWidth={d.event ? 1.2 : 0}
              style={{ cursor: d.event ? 'pointer' : 'default' }}
              onMouseEnter={() => setHover(d)}
              onMouseLeave={() => setHover(null)}
              onClick={() => d.event && nav(`/waste?ev=${d.event}`)}
            />
          )
        })}
        {days
          .filter((d) => d.date.endsWith('-01'))
          .map((d) => {
            const i = days.indexOf(d) + offset
            return (
              <text key={d.date} x={36 + Math.floor(i / 7) * (cell + 2)} y={7 * (cell + 2) + 12} fontSize={9} fill="#87938B" fontFamily={FONT}>
                {MONTHS_SHORT[+d.date.slice(5, 7) - 1]}
              </text>
            )
          })}
      </svg>
      {hover && (
        <div className="pointer-events-none absolute top-0 right-1 rounded-[12px] border border-border bg-surface px-3 py-2 text-[13px] text-body shadow-[var(--shadow-pop)]">
          {dateAz(hover.date)} · {hover.workday ? 'iş günü' : 'qeyri-iş günü'} — faktiki <b className="num font-medium text-heading">{num(hover.actual)}</b>, fərq <b className="num font-medium text-heading">{num(hover.residual)}</b> kVt·saat
          {hover.event && <span className="ml-1 text-muted">· {hover.event}</span>}
        </div>
      )}
    </div>
  )
}
