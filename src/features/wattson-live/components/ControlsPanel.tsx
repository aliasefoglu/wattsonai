import { Box, Building, Cpu, DoorOpen, Footprints, Gauge, Layers, ScanLine, Sparkles, Thermometer, Users, Wrench, Zap, type LucideIcon } from 'lucide-react'
import type { BuildingModel } from '../simulation/building'
import type { LayerId, ViewMode } from '../simulation/scenarios'
import { selectFloor, setAuto, setLive, setViewMode, useLive } from '../simulation/simulationStore'
import { ordinalFloor } from './fmt'
import { enterExplore, exitExplore, getUi, useExplore } from '../explore/exploreStore'
import { live } from '../simulation/simulationStore'

export const VIEW_MODES: { id: ViewMode; label: string; icon: LucideIcon }[] = [
  { id: 'exterior', label: 'Ümumi görünüş', icon: Building },
  { id: 'section', label: 'Kəsik görünüş', icon: ScanLine },
  { id: 'floor', label: 'Mərtəbə görünüşü', icon: Layers },
  { id: 'room', label: 'Otaq görünüşü', icon: DoorOpen },
  { id: 'equipment', label: 'Avadanlıq görünüşü', icon: Wrench },
]

export const LAYERS: { id: LayerId; label: string; icon: LucideIcon }[] = [
  { id: 'normal', label: 'Normal', icon: Box },
  { id: 'temperature', label: 'Temperatur xəritəsi', icon: Thermometer },
  { id: 'energy', label: 'Enerji xəritəsi', icon: Zap },
  { id: 'occupancy', label: 'Doluluq xəritəsi', icon: Users },
  { id: 'equipment', label: 'Avadanlıq xəritəsi', icon: Cpu },
  { id: 'decisions', label: 'AI qərarları', icon: Sparkles },
]

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-1.5 px-1 text-[11.5px] font-medium tracking-wide text-muted uppercase">{title}</div>
      {children}
    </div>
  )
}

function Item({ active, onClick, icon: Icon, label }: { active: boolean; onClick: () => void; icon: LucideIcon; label: string }) {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      className={`flex h-9 w-full shrink-0 items-center gap-2.5 rounded-[12px] px-2.5 text-left text-[13px] font-medium whitespace-nowrap transition-colors max-[900px]:w-auto ${
        active ? 'bg-brand-soft text-brand' : 'text-body hover:bg-page hover:text-heading'
      }`}
    >
      <Icon size={15} strokeWidth={1.8} aria-hidden />
      <span>{label}</span>
    </button>
  )
}

/** Compact left column: viewing modes, visual layers, floor selector and quality. Collapses to chip rows on mobile. */
export function ControlsPanel({ m }: { m: BuildingModel }) {
  const viewMode = useLive((s) => s.viewMode)
  const layer = useLive((s) => s.layer)
  const floor = useLive((s) => s.floor)
  const low = useLive((s) => s.lowQuality)
  const auto = useLive((s) => s.auto)
  const exploring = useExplore((u) => u.active)
  const pick = (v: ViewMode) => {
    if (getUi().active) exitExplore()
    setViewMode(v)
  }
  return (
    <aside className="live-controls flex flex-col gap-4 rounded-[20px] border border-border bg-surface p-3 shadow-[var(--shadow-ds)]" aria-label="Görünüş və qatlar">
      <Group title="Görünüş">
        <div className="live-chiprow flex flex-col gap-0.5">
          {VIEW_MODES.map((v) => (
            <Item key={v.id} active={!exploring && viewMode === v.id} onClick={() => pick(v.id)} icon={v.icon} label={v.label} />
          ))}
          <Item active={exploring} onClick={() => (exploring ? exitExplore() : enterExplore(m, live.state.floor, live.state.room))} icon={Footprints} label="Canlı gəzinti" />
        </div>
      </Group>
      <Group title="Xəritə">
        <div className="live-chiprow flex flex-col gap-0.5">
          {LAYERS.map((l) => (
            <Item key={l.id} active={layer === l.id} onClick={() => setLive({ layer: l.id })} icon={l.icon} label={l.label} />
          ))}
        </div>
      </Group>
      <Group title="Mərtəbə">
        <div className="live-floors grid grid-cols-4 gap-1">
          <button
            onClick={() => {
              if (getUi().active) exitExplore()
              selectFloor(null)
            }}
            className={`col-span-4 h-8 rounded-[10px] text-[12.5px] font-medium ${floor === null ? 'bg-brand text-white' : 'bg-page text-body hover:text-heading'}`}
          >
            Bütün bina
          </button>
          {Array.from({ length: m.floors }, (_, i) => m.floors - i).map((f) => (
            <button
              key={f}
              onClick={() => (getUi().active ? enterExplore(m, f, null) : selectFloor(f))}
              aria-label={ordinalFloor(f)}
              aria-pressed={floor === f}
              className={`h-8 rounded-[10px] text-[12.5px] font-medium tabular-nums transition-colors ${floor === f ? 'bg-brand text-white' : 'bg-page text-body hover:bg-brand-soft hover:text-brand'}`}
            >
              {f}
            </button>
          ))}
        </div>
      </Group>
      <div className="mt-auto flex flex-col gap-2 border-t border-border pt-3">
        <label className="flex cursor-pointer items-center justify-between gap-2 px-1 text-[12.5px] text-body">
          <span className="flex items-center gap-1.5"><Sparkles size={14} className="text-brand" /> Avtomatik qərar</span>
          <input type="checkbox" className="accent-[#176B49]" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
        </label>
        <label className="flex cursor-pointer items-center justify-between gap-2 px-1 text-[12.5px] text-body">
          <span className="flex items-center gap-1.5"><Gauge size={14} className="text-brand" /> Yüngül qrafika</span>
          <input type="checkbox" className="accent-[#176B49]" checked={low} onChange={(e) => setLive({ lowQuality: e.target.checked })} />
        </label>
      </div>
    </aside>
  )
}
