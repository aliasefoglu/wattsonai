import { useMemo } from 'react'
import type { Room, RoomState } from '../lib/types'
import { footprint, layoutFloor, roomColor, type TwinMode } from './layout'

/** Accessible 2D fallback: top-down plan of one floor with clickable rooms. */
export function FloorPlan2D({ rooms, floorArea, floorH, mode, states, optStates, selectedRoom, onSelectRoom }: {
  rooms: Room[]
  floorArea: number
  floorH: number
  mode: TwinMode
  states?: Map<string, RoomState>
  optStates?: Map<string, RoomState>
  selectedRoom: string | null
  onSelectRoom: (id: string) => void
}) {
  const fp = useMemo(() => footprint(floorArea, floorH), [floorArea, floorH])
  const boxes = useMemo(() => layoutFloor(rooms, fp), [rooms, fp])
  const maxInt = Math.max(0.0001, ...rooms.filter((r) => r.type !== 'server').map((r) => (states?.get(r.id)?.sim_kwh ?? 0) / Math.max(r.area_m2, 1)))
  const pad = 2
  return (
    <svg viewBox={`${-fp.W / 2 - pad} ${-fp.D / 2 - pad} ${fp.W + 2 * pad} ${fp.D + 2 * pad}`} className="h-full w-full" role="group" aria-label="Mərtəbə planı (2D)">
      <rect x={-fp.W / 2} y={-fp.D / 2} width={fp.W} height={fp.D} fill="#F6F8F9" stroke="#102D42" strokeWidth={0.3} />
      <rect x={-fp.coreW / 2} y={-fp.coreD / 2} width={fp.coreW} height={fp.coreD} fill="#C3CBD0" />
      <text x={0} y={0.6} textAnchor="middle" fontSize={1.6} fill="#5B6B78">
        Nüvə: liftlər, pilləkən, şaxtalar
      </text>
      {boxes.map((b, i) => {
        const r = rooms[i]
        const st = states?.get(r.id)
        const w = b.rot ? b.d : b.w
        const d = b.rot ? b.w : b.d
        const col = roomColor(mode === 'exploded' || mode === 'anomaly' ? 'arch' : mode, r, st, optStates?.get(r.id), maxInt)
        const sel = r.id === selectedRoom
        return (
          <g key={r.id}>
            <rect
              x={b.x - w / 2}
              y={-b.z - d / 2}
              width={w}
              height={d}
              fill={col}
              stroke={sel ? '#142E24' : '#9AA8B2'}
              strokeWidth={sel ? 0.45 : 0.12}
              tabIndex={0}
              role="button"
              aria-label={`${r.id} ${r.type_label}`}
              style={{ cursor: 'pointer' }}
              onClick={() => onSelectRoom(r.id)}
              onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && onSelectRoom(r.id)}
            >
              <title>
                {r.id} · {r.type_label} · {r.area_m2} m² {st ? `· ${st.occupancy} nəfər · ${st.sim_kwh.toFixed(2)} kVt·saat (simulyasiya)` : ''}
              </title>
            </rect>
            {w > 2.2 && d > 2.2 && (
              <text x={b.x} y={-b.z + 0.5} textAnchor="middle" fontSize={1.05} fill="#13212C" pointerEvents="none">
                {r.id.slice(-3)}
              </text>
            )}
          </g>
        )
      })}
    </svg>
  )
}
