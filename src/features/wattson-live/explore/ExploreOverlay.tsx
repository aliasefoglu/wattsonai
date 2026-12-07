import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, ArrowDown, ArrowUp, Camera, Cpu, Info, Keyboard, Layers, LayoutDashboard, LogOut, Maximize2, Minimize2, Minus, Plus, RotateCcw, Settings2, SlidersHorizontal, Sparkles, Thermometer, X } from 'lucide-react'
import type { BuildingModel } from '../simulation/building'
import { policyTarget, SEASON_AZ } from '../simulation/controlPolicy'
import { live, selectEquipment, setLive, setThermostat, thermostatRange, useLive } from '../simulation/simulationStore'
import { RoomInspector } from '../components/Inspector'
import { ControlCenter, DeviceList, DevicePanel, RoomControl } from '../components/Controls'
import { getDevice } from '../simulation/devices'
import { OUTDOOR } from '../simulation/controls'
import { gotoDevice } from './navigate'
import { LAYERS } from '../components/ControlsPanel'
import { hhmm } from '../components/fmt'
import { num, ordinalFloor } from '../components/fmt'
import { interact } from './ExploreScene'
import { chooseFloor, elevatorAtFloor, ex, exitExplore, input, placePlayer, setQuality, setUi, toggleCam, useExplore, worldOf, type Quality } from './exploreStore'
import { QUALITY } from './Lighting'

const MODE_AZ: Record<string, string> = { occupied: 'İstifadə rejimi', preparing: 'Hazırlıq (öncədən kondisiya)', standby: 'Gözləmə rejimi', holiday: 'Bayram rejimi', maintenance: 'Texniki qulluq' }

function ThermostatPanel({ m, roomId }: { m: BuildingModel; roomId: string }) {
  useLive((s) => s.version)
  const manual = useLive((s) => s.thermostats[roomId])
  const view = useLive((s) => s.view)
  const tw = live.twin
  if (!tw) return null
  const i = m.roomIndex.get(roomId)!
  const r = m.rooms[i]
  const e = tw.engine(view)
  const range = thermostatRange()
  const season = tw.season ?? 'transition'
  const target = manual ?? policyTarget(season)
  const hvac = e.cool[i] > 0.05 ? 'Soyutma' : e.heat[i] > 0.05 ? 'İsitmə' : 'Gözləmə'
  const roomKw = e.hvacKw[i] + e.lightKw[i] + e.plugKw[i] + e.fanKw[i]
  const set = (v: number) => setThermostat(roomId, v)
  const tech = r.type === 'technical'
  return (
    <div className="w-[300px] rounded-[20px] border border-[#E1E7E1] bg-white p-4 shadow-[0_8px_32px_rgba(20,46,36,0.14)]" role="dialog" aria-label="Termostat">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-[15px] font-semibold text-[#142E24]">{r.name}</div>
          <div className="text-[12px] text-[#65736B]">{r.label} · {ordinalFloor(r.floor)}</div>
        </div>
        <button onClick={() => setUi({ panel: null })} className="grid size-8 place-items-center rounded-full text-[#65736B] hover:bg-[#F0F3EF]" aria-label="Bağla">
          <X size={16} />
        </button>
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1.5 text-[12.5px]">
        <dt className="text-[#65736B]">Cari temperatur</dt>
        <dd className="text-right font-medium tabular-nums text-[#142E24]">{num(e.T[i])}°C</dd>
        <dt className="text-[#65736B]">Xarici temperatur</dt>
        <dd className="text-right tabular-nums text-[#142E24]">{num(tw.outdoor)}°C</dd>
        <dt className="text-[#65736B]">İnsan sayı</dt>
        <dd className="text-right tabular-nums text-[#142E24]">{num(tw.occ[i], 0)} / {r.capacity}</dd>
        <dt className="text-[#65736B]">HVAC</dt>
        <dd className="text-right text-[#142E24]">{hvac} · {MODE_AZ[['occupied', 'preparing', 'standby', 'holiday', 'maintenance'][e.mode[i]]]}</dd>
        <dt className="text-[#65736B]">Otağın yükü</dt>
        <dd className="text-right tabular-nums text-[#142E24]">{num(roomKw, 2)} kW</dd>
      </dl>
      {tech ? (
        <p className="mt-3 rounded-[12px] bg-[#F0F3EF] p-2.5 text-[12px] text-[#65736B]">Texniki otağın temperaturu avadanlığın təhlükəsizliyi üçün avtomatik saxlanılır — əl ilə dəyişdirilmir.</p>
      ) : (
        <>
          <div className="mt-4 flex items-center justify-center gap-4">
            <button onClick={() => set(target - 0.5)} disabled={target <= range.lo} className="grid size-11 place-items-center rounded-full border border-[#E1E7E1] text-[#142E24] hover:bg-[#F0F3EF] disabled:opacity-40" aria-label="Azalt">
              <Minus size={18} />
            </button>
            <div className="text-center">
              <div className="text-[34px] leading-none font-semibold tracking-[-1px] tabular-nums text-[#142E24]">{num(target)}°C</div>
              <div className="mt-1 text-[11px] text-[#65736B]">Hədəf · icazə: {range.lo}–{range.hi}°C</div>
            </div>
            <button onClick={() => set(target + 0.5)} disabled={target >= range.hi} className="grid size-11 place-items-center rounded-full border border-[#E1E7E1] text-[#142E24] hover:bg-[#F0F3EF] disabled:opacity-40" aria-label="Artır">
              <Plus size={18} />
            </button>
          </div>
          <div className="mt-3 text-center text-[12px] text-[#65736B]">Rejim: {manual === undefined ? 'Avtomatik' : 'Əl ilə təyin edilib'} · {SEASON_AZ[season]}</div>
          <button
            onClick={() => setThermostat(roomId, null)}
            disabled={manual === undefined}
            className="mt-3 flex h-10 w-full items-center justify-center gap-2 rounded-[12px] bg-[#176B49] text-[13px] font-medium text-white hover:bg-[#104C35] disabled:bg-[#E8F3EC] disabled:text-[#176B49]"
          >
            <Sparkles size={15} /> {manual === undefined ? 'AI tövsiyəsi tətbiq olunur' : 'AI tövsiyəsini tətbiq et'}
          </button>
          <p className="mt-2 text-[11px] leading-snug text-[#65736B]">
            Temperatur dərhal dəyişmir: otaq istilik modelinə görə tədricən yaxınlaşır. Dəyişiklik yalnız simulyasiyadadır.
          </p>
        </>
      )}
    </div>
  )
}

function ElevatorPanel({ m, id }: { m: BuildingModel; id: string }) {
  const floor = useExplore((u) => u.floor)
  return (
    <div className="w-[260px] rounded-[20px] border border-[#E1E7E1] bg-white p-4 shadow-[0_8px_32px_rgba(20,46,36,0.14)]" role="dialog" aria-label="Liftin idarə paneli">
      <div className="flex items-center justify-between">
        <div className="text-[14px] font-semibold text-[#142E24]">Lift {id.replace('EL-', '')} · mərtəbə seçin</div>
        <button onClick={() => setUi({ panel: null })} className="grid size-8 place-items-center rounded-full text-[#65736B] hover:bg-[#F0F3EF]" aria-label="Bağla">
          <X size={16} />
        </button>
      </div>
      <div className="mt-3 grid grid-cols-4 gap-2">
        {Array.from({ length: m.floors }, (_, k) => m.floors - k).map((f) => (
          <button
            key={f}
            onClick={() => chooseFloor(id, f)}
            className={`h-11 rounded-full border text-[14px] font-medium tabular-nums ${f === floor ? 'border-[#176B49] bg-[#E8F3EC] text-[#176B49]' : 'border-[#E1E7E1] text-[#142E24] hover:bg-[#F0F3EF]'}`}
            aria-label={`${ordinalFloor(f)}`}
          >
            {f}
          </button>
        ))}
      </div>
      {!elevatorAtFloor(id, floor) && <p className="mt-2 text-[11.5px] text-[#65736B]">Lift hərəkətdədir…</p>}
    </div>
  )
}

/** Virtual joystick (left thumb) — writes the same `input` the keyboard does. */
function Joystick() {
  const base = useRef<HTMLDivElement>(null)
  const [knob, setKnob] = useState<[number, number]>([0, 0])
  const pid = useRef<number | null>(null)
  const move = (e: React.PointerEvent) => {
    if (pid.current !== e.pointerId || !base.current) return
    const r = base.current.getBoundingClientRect()
    let dx = e.clientX - (r.left + r.width / 2)
    let dy = e.clientY - (r.top + r.height / 2)
    const R = r.width / 2
    const d = Math.hypot(dx, dy)
    if (d > R) {
      dx = (dx / d) * R
      dy = (dy / d) * R
    }
    setKnob([dx, dy])
    input.right = dx / R
    input.fwd = -dy / R
    input.run = d > R * 0.92
  }
  const end = () => {
    pid.current = null
    setKnob([0, 0])
    input.fwd = input.right = 0
    input.run = false
  }
  return (
    <div
      ref={base}
      className="pointer-events-auto relative size-[120px] touch-none rounded-full border border-white/60 bg-[#142E24]/25 backdrop-blur-sm"
      onPointerDown={(e) => {
        pid.current = e.pointerId
        ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
        move(e)
      }}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      aria-label="Hərəkət"
    >
      <div className="absolute top-1/2 left-1/2 size-12 rounded-full bg-white/90 shadow" style={{ transform: `translate(calc(-50% + ${knob[0]}px), calc(-50% + ${knob[1]}px))` }} />
    </div>
  )
}

/** Touch look area (right side): drag to turn. */
function LookPad() {
  const last = useRef<[number, number] | null>(null)
  return (
    <div
      className="pointer-events-auto absolute inset-y-0 right-0 w-1/2 touch-none"
      onPointerDown={(e) => {
        if (e.pointerType !== 'touch') return
        last.current = [e.clientX, e.clientY]
        ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        if (!last.current) return
        input.lookX += (e.clientX - last.current[0]) * 1.6
        input.lookY += (e.clientY - last.current[1]) * 1.6
        last.current = [e.clientX, e.clientY]
      }}
      onPointerUp={() => (last.current = null)}
      onPointerCancel={() => (last.current = null)}
    />
  )
}

/** Live plan of the current floor: rooms, core, lifts and the visitor (redrawn ~8×/s on a small canvas). */
function Minimap({ m }: { m: BuildingModel }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    let raf = 0
    let last = 0
    const draw = (t: number) => {
      raf = requestAnimationFrame(draw)
      if (t - last < 120) return
      last = t
      const c = ref.current
      const w = ex.world
      if (!c || !w) return
      const g = c.getContext('2d')!
      const { W, D, coreW, coreD } = m.fp
      const s = Math.min((c.width - 12) / W, (c.height - 12) / D)
      const X = (x: number) => c.width / 2 + x * s
      const Z = (z: number) => c.height / 2 + z * s
      g.clearRect(0, 0, c.width, c.height)
      g.fillStyle = '#E9EEE9'
      g.fillRect(X(-W / 2), Z(-D / 2), W * s, D * s)
      const tw = live.twin
      for (const r of w.rooms) {
        const i = m.roomIndex.get(r.spec.id)!
        const occ = tw ? tw.occ[i] >= 0.5 : false
        g.fillStyle = r.spec.id === ex.m?.lobbyId ? '#F3EBDD' : occ ? '#BFE0CC' : '#FFFFFF'
        g.strokeStyle = '#C9D2CB'
        g.lineWidth = 1
        g.fillRect(X(r.box.x0), Z(r.box.z0), (r.box.x1 - r.box.x0) * s, (r.box.z1 - r.box.z0) * s)
        g.strokeRect(X(r.box.x0), Z(r.box.z0), (r.box.x1 - r.box.x0) * s, (r.box.z1 - r.box.z0) * s)
      }
      g.fillStyle = '#C7CCC6'
      g.fillRect(X(-coreW / 2), Z(-coreD / 2), coreW * s, coreD * s)
      g.fillStyle = '#176B49'
      for (const e of w.elevators) g.fillRect(X(e.cab.x0), Z(e.cab.z0), (e.cab.x1 - e.cab.x0) * s, (e.cab.z1 - e.cab.z0) * s)
      // visitor
      const p = ex.player
      g.save()
      g.translate(X(p.x), Z(p.z))
      g.rotate(-p.yaw)
      g.fillStyle = 'rgba(23,107,73,0.18)'
      g.beginPath()
      g.moveTo(0, 0)
      g.arc(0, 0, 22, -Math.PI / 2 - 0.55, -Math.PI / 2 + 0.55)
      g.fill()
      g.fillStyle = '#D9643F'
      g.beginPath()
      g.moveTo(0, -6)
      g.lineTo(4.5, 4.5)
      g.lineTo(-4.5, 4.5)
      g.closePath()
      g.fill()
      g.restore()
    }
    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
  }, [m])
  return <canvas ref={ref} width={200} height={130} className="block rounded-[12px]" aria-label="Mərtəbə planı (mini xəritə)" />
}

/** Simulated clock, outdoor air and the room the visitor is in. */
function InfoBar({ m }: { m: BuildingModel }) {
  useLive((s) => s.version)
  const view = useLive((s) => s.view)
  const roomId = useExplore((u) => u.roomId)
  const tw = live.twin
  if (!tw) return null
  const e = tw.engine(view)
  const i = roomId ? m.roomIndex.get(roomId) : undefined
  return (
    <div className="flex items-center gap-3 rounded-full bg-white/92 px-4 py-2 text-[12.5px] text-[#142E24] shadow-sm backdrop-blur-sm">
      <span className="font-semibold tabular-nums">{hhmm(tw.t)}</span>
      <span className="text-[#9AA59E]">·</span>
      <span className="tabular-nums">Bayırda {num(tw.outdoor)}°C</span>
      {i !== undefined && (
        <>
          <span className="text-[#9AA59E]">·</span>
          <span className="tabular-nums">
            Otaqda {num(e.T[i])}°C · {num(tw.occ[i], 0)} nəfər
          </span>
        </>
      )}
      <span className="hidden text-[11px] text-[#65736B] md:inline">simulyasiya</span>
    </div>
  )
}

function useFullscreen() {
  const [fs, setFs] = useState(false)
  useEffect(() => {
    const f = () => setFs(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', f)
    return () => document.removeEventListener('fullscreenchange', f)
  }, [])
  const toggle = () => {
    if (document.fullscreenElement) void document.exitFullscreen()
    else void document.querySelector('.live-scene')?.requestFullscreen?.()
  }
  return [fs, toggle] as const
}

/** Quality, map layer and overlay opacity — one compact popover. */
function ViewMenu({ onClose }: { onClose: () => void }) {
  const quality = useExplore((u) => u.quality)
  const overlay = useExplore((u) => u.overlay)
  const layer = useLive((s) => s.layer)
  return (
    <div className="w-[260px] rounded-[16px] bg-white/97 p-3 text-[12.5px] text-[#142E24] shadow-[0_8px_32px_rgba(20,46,36,0.16)]" role="dialog" aria-label="Görüntü parametrləri">
      <div className="mb-2 flex items-center justify-between font-semibold">
        Görüntü
        <button onClick={onClose} aria-label="Bağla" className="text-[#65736B]">
          <X size={14} />
        </button>
      </div>
      <div className="mb-1 text-[11.5px] text-[#65736B]">Keyfiyyət</div>
      <div className="mb-3 grid grid-cols-4 gap-1">
        {(Object.keys(QUALITY) as Quality[]).map((q) => (
          <button key={q} onClick={() => setQuality(q)} className={`h-8 rounded-[9px] text-[12px] ${quality === q ? 'bg-[#176B49] text-white' : 'bg-[#F0F3EF] hover:bg-[#E5EBE5]'}`}>
            {QUALITY[q].label}
          </button>
        ))}
      </div>
      <div className="mb-1 text-[11.5px] text-[#65736B]">Xəritə qatı</div>
      <div className="grid grid-cols-2 gap-1">
        {LAYERS.map((l) => (
          <button key={l.id} onClick={() => setLive({ layer: l.id })} className={`flex h-8 items-center gap-1.5 rounded-[9px] px-2 text-left text-[12px] ${layer === l.id ? 'bg-[#E4F1EA] font-medium text-[#176B49]' : 'hover:bg-[#F0F3EF]'}`}>
            <l.icon size={13} /> <span className="truncate">{l.label.replace(' xəritəsi', '')}</span>
          </button>
        ))}
      </div>
      {layer !== 'normal' && (
        <label className="mt-3 block text-[11.5px] text-[#65736B]">
          Qatın şəffaflığı
          <input type="range" min={0.2} max={0.8} step={0.05} value={overlay} onChange={(e) => setUi({ overlay: Number(e.target.value) })} className="mt-1 w-full accent-[#176B49]" />
        </label>
      )}
    </div>
  )
}

/** Contextual room information on request (does not cover the world permanently). */
function ContextCard({ m, roomOpen, onCloseRoom }: { m: BuildingModel; roomOpen: boolean; onCloseRoom: () => void }) {
  const room = useExplore((u) => u.roomId)
  const panel = useExplore((u) => u.panel)
  if (!roomOpen || !room || panel) return null
  return (
    <FloatCard title="Otaq məlumatı" onClose={onCloseRoom}>
      <RoomInspector m={m} id={room} />
    </FloatCard>
  )
}

/** Compact floating inspector on the right; the 3D world stays visible. */
function FloatCard({ title, sub, onClose, children, wide = false }: { title: string; sub?: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className={`pointer-events-auto absolute top-16 right-3 flex max-h-[calc(100%-150px)] ${wide ? 'w-[400px]' : 'w-[340px]'} max-w-[calc(100%-24px)] flex-col overflow-hidden rounded-[20px] bg-white/97 shadow-[0_8px_32px_rgba(20,46,36,0.16)]`} role="dialog" aria-label={title}>
      <div className="flex items-start justify-between gap-2 px-4 pt-3 pb-1">
        <div>
          <div className="text-[14.5px] font-semibold text-[#142E24]">{title}</div>
          {sub && <div className="text-[11.5px] text-[#65736B]">{sub}</div>}
        </div>
        <button onClick={onClose} aria-label="Bağla" className="grid size-8 shrink-0 place-items-center rounded-full text-[#65736B] hover:bg-[#F0F3EF]">
          <X size={16} />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">{children}</div>
    </div>
  )
}

function RoomPanel({ m, roomId }: { m: BuildingModel; roomId: string }) {
  const r = m.rooms[m.roomIndex.get(roomId)!]
  return (
    <FloatCard title={`${r.name} · idarəetmə paneli`} sub={`${r.label} · ${ordinalFloor(r.floor)} · simulyasiya`} onClose={() => setUi({ panel: null })}>
      <RoomControl m={m} roomId={roomId} source="virtual_interaction" />
    </FloatCard>
  )
}

/** Number of active problems in the controlled run (rooms with avoidable load, plant warnings, daytime outdoor lights). */
function useProblemCount() {
  useLive((s) => s.version)
  const tw = live.twin
  if (!tw) return 0
  const e = tw.opt
  let n = 0
  for (let i = 0; i < e.n; i++) if (e.waste[i] > 0.05) n++
  for (let k = 0; k < e.eqStatus.length; k++) if (e.eqStatus[k] === 1 || e.eqStatus[k] === 2) n++
  if (tw.solarNow >= 0.02) OUTDOOR.forEach((_, k) => { if (e.outdoorLevel[k] > 0) n++ })
  return n
}

export function ExploreOverlay({ m }: { m: BuildingModel }) {
  const prompt = useExplore((u) => u.prompt)
  const panel = useExplore((u) => u.panel)
  const floor = useExplore((u) => u.floor)
  const camMode = useExplore((u) => u.camMode)
  const roomId = useExplore((u) => u.roomId)
  const locked = useExplore((u) => u.locked)
  const help = useExplore((u) => u.help)
  const msg = useExplore((u) => u.elevatorMsg)
  const [touch] = useState(() => typeof window !== 'undefined' && (matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0))
  const room = roomId ? m.rooms[m.roomIndex.get(roomId)!] : null
  const [fs, toggleFs] = useFullscreen()
  const [menu, setMenu] = useState(false)
  const [roomOpen, setRoomOpen] = useState(false)
  const layer = useLive((s) => s.layer)
  const outside = useExplore((u) => u.outside)
  const toastMsg = useExplore((u) => u.toast)
  const problems = useProblemCount()
  const openControl = () => setUi({ panel: roomId && room && room.type !== 'technical' && !(m.lobbyId === roomId && false) ? { type: 'thermostat', roomId } : { type: 'center' } })
  const resetPos = () => {
    const w = worldOf(1)
    placePlayer(1, w.spawn.x, w.spawn.z, w.spawn.yaw)
  }

  return (
    <div className="pointer-events-none absolute inset-0 select-none">
      {touch && !panel && <LookPad />}
      {/* top bar */}
      <div className="absolute inset-x-3 top-3 flex flex-nowrap items-start justify-between gap-2">
        <div className="pointer-events-auto flex flex-wrap items-center gap-1.5">
          <span className="inline-flex h-9 items-center gap-2 rounded-full bg-white/95 px-3 text-[12.5px] font-medium text-[#142E24] shadow-sm">
            <img src={`${import.meta.env.BASE_URL}brand/wattson-logo.png`} alt="" className="size-5" />
            <span className="hidden sm:inline">Wattson Explore ·</span> {ordinalFloor(floor)}
          </span>
          {room && (
            <span className="inline-flex h-9 items-center rounded-full bg-white/95 px-3 text-[12.5px] whitespace-nowrap text-[#142E24] shadow-sm">
              {room.name}<span className="ml-1 hidden text-[#65736B] sm:inline">· {room.label}</span>
            </span>
          )}
          {!room && outside && (
            <span className="inline-flex h-9 items-center rounded-full bg-white/95 px-3 text-[12.5px] whitespace-nowrap text-[#142E24] shadow-sm">Bina ətrafı · həyət</span>
          )}
          {problems > 0 && (
            <button onClick={() => setUi({ panel: { type: 'center' } })} className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white/95 px-3 text-[12.5px] font-medium text-[#B03A3A] shadow-sm" title="Aktiv problemlər">
              <AlertTriangle size={14} /> {problems}
            </button>
          )}
        </div>
        <div className="pointer-events-auto relative flex gap-1.5">
          <button onClick={openControl} className={`inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium shadow-sm ${panel?.type === 'thermostat' || panel?.type === 'center' ? 'bg-[#176B49] text-white' : 'bg-white/95 text-[#142E24] hover:bg-white'}`} title="Otağın və ya binanın idarəetmə paneli">
            <SlidersHorizontal size={14} /> <span className="hidden sm:inline">İdarəetmə</span>
          </button>
          <button onClick={() => setUi({ panel: panel?.type === 'devices' ? null : { type: 'devices' } })} className={`inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium shadow-sm ${panel?.type === 'devices' ? 'bg-[#176B49] text-white' : 'bg-white/95 text-[#142E24] hover:bg-white'}`} title="Axtarışlı cihaz siyahısı">
            <Cpu size={14} /> <span className="hidden sm:inline">Avadanlıqlar</span>
          </button>
          {room && (
            <button onClick={() => setRoomOpen((v) => !v)} className={`hidden h-9 items-center gap-1.5 rounded-full px-3 text-[12.5px] shadow-sm sm:inline-flex ${roomOpen ? 'bg-[#E4F1EA] text-[#176B49]' : 'bg-white/95 text-[#142E24] hover:bg-white'}`} title="Otaq məlumatı">
              <Info size={14} /> Otaq məlumatı
            </button>
          )}
          <button onClick={() => setMenu((v) => !v)} className={`grid size-9 place-items-center rounded-full shadow-sm ${menu || layer !== 'normal' ? 'bg-[#E4F1EA] text-[#176B49]' : 'bg-white/95 text-[#142E24] hover:bg-white'}`} aria-label="Görüntü parametrləri" title="Keyfiyyət və xəritə qatları">
            {layer !== 'normal' ? <Layers size={15} /> : <Settings2 size={15} />}
          </button>
          <button onClick={toggleFs} className="hidden size-9 place-items-center rounded-full bg-white/95 text-[#142E24] shadow-sm hover:bg-white sm:grid" aria-label={fs ? 'Tam ekrandan çıx' : 'Tam ekran'} title={fs ? 'Tam ekrandan çıx' : 'Tam ekran'}>
            {fs ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </button>
          {menu && (
            <div className="absolute top-11 right-0 z-10">
              <ViewMenu onClose={() => setMenu(false)} />
            </div>
          )}
          <button onClick={toggleCam} className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white/95 px-3 text-[12.5px] text-[#142E24] shadow-sm hover:bg-white" title="Kamera rejimini dəyiş (C)">
            <Camera size={14} /> <span className="hidden sm:inline">{camMode === 'third' ? '3-cü şəxs' : '1-ci şəxs'}</span>
          </button>
          <button onClick={() => setUi({ help: !help })} className="hidden size-9 place-items-center rounded-full bg-white/95 text-[#142E24] shadow-sm sm:grid" aria-label="İdarəetmə düymələri" title="İdarəetmə (H)">
            <Keyboard size={15} />
          </button>
          <button onClick={exitExplore} className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[#176B49] px-3 text-[12.5px] font-medium text-white shadow-sm hover:bg-[#104C35]">
            <LogOut size={14} /> <span className="hidden sm:inline">Çıxış</span>
          </button>
        </div>
      </div>

      {/* help */}
      {help && !touch && (
        <div className="pointer-events-auto absolute top-16 left-3 w-[230px] rounded-[16px] bg-white/95 p-3 text-[12px] text-[#142E24] shadow-sm">
          <div className="mb-1.5 flex items-center justify-between font-semibold">
            İdarəetmə
            <button onClick={() => setUi({ help: false })} aria-label="Gizlət" className="text-[#65736B]">
              <X size={14} />
            </button>
          </div>
          {[
            ['W A S D', 'Hərəkət'],
            ['Siçan', 'Ətrafa bax (klikləyin)'],
            ['Shift', 'Sürətli hərəkət'],
            ['E', 'Qarşılıqlı əlaqə'],
            ['C', 'Kamera rejimini dəyiş'],
            ['Təkər', 'Kameranı yaxınlaşdır / uzaqlaşdır'],
            ['Esc', 'Gəzinti rejimindən çıx'],
          ].map(([k, v]) => (
            <div key={k} className="flex justify-between gap-2 py-[2px]">
              <kbd className="rounded-[5px] bg-[#F0F3EF] px-1.5 font-mono text-[11px]">{k}</kbd>
              <span className="text-[#65736B]">{v}</span>
            </div>
          ))}
          <button onClick={resetPos} className="mt-2 inline-flex items-center gap-1 text-[11.5px] font-medium text-[#176B49] hover:underline">
            <RotateCcw size={12} /> Başlanğıc nöqtəsinə qayıt
          </button>
          <button onClick={() => setUi({ panel: { type: 'center' } })} className="mt-1 ml-3 inline-flex items-center gap-1 text-[11.5px] font-medium text-[#176B49] hover:underline">
            <LayoutDashboard size={12} /> İdarəetmə mərkəzi
          </button>
        </div>
      )}
      {!locked && !touch && !panel && (
        <div className="absolute top-[60px] left-1/2 -translate-x-1/2 rounded-full bg-[#142E24]/70 px-3 py-1 text-[11.5px] whitespace-nowrap text-white">Ətrafa baxmaq üçün səhnəyə klikləyin</div>
      )}
      {locked && <div className="absolute top-1/2 left-1/2 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/90 ring-1 ring-black/20" />}

      {/* elevator travel */}
      {msg && (
        <div className="absolute top-16 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full bg-[#142E24]/85 px-4 py-2 text-[13px] text-white">
          {msg.includes('▲') ? <ArrowUp size={15} /> : <ArrowDown size={15} />} Lift: {msg.replace(/[▲▼]/g, '→')}
        </div>
      )}

      {/* interaction prompt */}
      {prompt && !panel && (
        <div className={touch ? 'absolute right-4 bottom-[178px] max-w-[60%]' : 'absolute bottom-20 left-1/2 -translate-x-1/2'}>
          <button onClick={interact} className="pointer-events-auto rounded-full bg-white/95 px-4 py-2 text-[13px] font-medium text-[#142E24] shadow-[0_8px_32px_rgba(20,46,36,0.16)]">
            {touch ? prompt.label.replace(/^E — /, '') : prompt.label}
          </button>
        </div>
      )}

      {/* device / room / building panels (floating, compact) */}
      {panel?.type === 'thermostat' && <RoomPanel m={m} roomId={panel.roomId} />}
      {panel?.type === 'device' && (
        <FloatCard title={getDevice(m, panel.id)?.name ?? panel.id} sub="Vahid cihaz reyestri · simulyasiya" onClose={() => setUi({ panel: null })}>
          <DevicePanel m={m} id={panel.id} source="virtual_interaction" inExplore />
        </FloatCard>
      )}
      {panel?.type === 'devices' && (
        <FloatCard title="Avadanlıqlar" sub="Bütün interfeyslərdə eyni cihaz ID-ləri" wide onClose={() => setUi({ panel: null })}>
          <DeviceList m={m} inExplore initialCategory={panel.category ?? 'all'} onPick={(id) => setUi({ panel: { type: 'device', id } })} />
        </FloatCard>
      )}
      {panel?.type === 'center' && (
        <FloatCard title="Binanın idarəetmə mərkəzi" sub="Wattson AI · bütün bina · simulyasiya" wide onClose={() => setUi({ panel: null })}>
          <ControlCenter m={m} onPick={(id) => gotoDevice(m, id)} />
        </FloatCard>
      )}
      {toastMsg && (
        <div className="absolute top-16 left-1/2 -translate-x-1/2 rounded-full bg-[#142E24]/85 px-4 py-2 text-[12.5px] text-white shadow">{toastMsg}</div>
      )}

      {/* contextual panels */}
      {panel?.type === 'elevator' && (
        <div className="pointer-events-auto absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2">
          {panel.type === 'elevator' && <ElevatorPanel m={m} id={panel.id} />}
        </div>
      )}

      {/* mobile controls */}
      {touch && !panel && (
        <div className="absolute bottom-4 left-4">
          <Joystick />
        </div>
      )}
      {touch && !panel && prompt && (
        <button onClick={interact} className="pointer-events-auto absolute right-5 bottom-[100px] grid size-16 place-items-center rounded-full bg-[#176B49] text-[13px] font-semibold text-white shadow-lg" aria-label={prompt.label}>
          {prompt.kind === 'thermostat' ? <Thermometer size={22} /> : 'E'}
        </button>
      )}

      <ContextCard m={m} roomOpen={roomOpen} onCloseRoom={() => setRoomOpen(false)} />

      {/* bottom HUD: mini map, clock and conditions */}
      {!touch && (
        <div className="pointer-events-auto absolute bottom-3 left-3 rounded-[16px] bg-white/92 p-1.5 shadow-sm">
          <Minimap m={m} />
        </div>
      )}
      {!touch && (
        <div className="absolute bottom-3 left-1/2 hidden -translate-x-1/2 lg:block">
          <InfoBar m={m} />
        </div>
      )}
      <div className="absolute right-3 bottom-3 hidden rounded-full bg-white/80 px-3 py-1 text-[11px] text-[#65736B] sm:block">
        SOCAR-dan ilhamlanmış təmsili ofis · plan, insanlar və göstəricilər modeldir
      </div>
    </div>
  )
}
