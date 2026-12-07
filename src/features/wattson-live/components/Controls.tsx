import { useMemo, useState } from 'react'
import { Box, Footprints, History, Minus, Plus, RotateCcw, Search, ShieldCheck, Sparkles, Undo2, Wrench } from 'lucide-react'
import type { BuildingModel } from '../simulation/building'
import { OUTDOOR } from '../simulation/controls'
import { AUTOMATION, applyPlan, controlDevice, proposeRoomPlan, resetControls, roomMode, setOverrideHours, setPolicy, sourceLabel, undoEvent, useControlEvents, type PlanStep } from '../simulation/controlStore'
import { CATEGORY_LABEL, deviceLive, deviceRegistry, getDevice, roomDeviceList, type BuildingDevice, type DeviceCategory } from '../simulation/devices'
import { POLICY_TEXT } from '../simulation/decisions'
import { policyTarget } from '../simulation/controlPolicy'
import { live, thermostatRange, useLive } from '../simulation/simulationStore'
import { gotoDevice, showDeviceIn3D } from '../explore/navigate'
import { hhmm, num, ordinalFloor } from './fmt'

/**
 * Control interfaces shared by the 3D overview, the walk-through and the device list. They all read the same engine
 * state and write through the single validated dispatcher (controlDevice) — no component keeps its own copy of a value.
 */

const STATUS_TXT: Record<string, [string, string]> = {
  normal: ['Normal', '#43A578'],
  warning: ['Diqqət tələb edir', '#D89A38'],
  fault: ['Nasaz', '#DC4545'],
  off: ['Söndürülüb', '#A1ABA5'],
  waste: ['Lazımsız istehlak', '#DC4545'],
}

function Chip({ children, tone = 'neutral' }: { children: React.ReactNode; tone?: 'neutral' | 'brand' | 'warn' }) {
  const cls = tone === 'brand' ? 'bg-brand-soft text-brand' : tone === 'warn' ? 'bg-warning-soft text-[#9A6A1F]' : 'bg-page text-body'
  return <span className={`inline-flex h-5 items-center rounded-full px-2 text-[11px] font-medium ${cls}`}>{children}</span>
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 py-1 text-[12.5px]">
      <span className="text-body">{label}</span>
      <span className="text-right font-medium text-heading tabular-nums">{value}</span>
    </div>
  )
}

function useToast() {
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const show = (ok: boolean, text: string) => {
    setMsg({ ok, text })
    window.setTimeout(() => setMsg((m) => (m?.text === text ? null : m)), 5000)
  }
  const node = msg && (
    <div role="status" className={`rounded-[10px] px-2.5 py-1.5 text-[12px] ${msg.ok ? 'bg-brand-soft text-brand' : 'bg-danger-soft text-danger'}`}>
      {msg.text}
    </div>
  )
  return { show, node }
}

/** Equipment-specific controls of ONE device (modes, sliders, maintenance, thermostat). */
export function DeviceControls({ d, source, compact = false }: { d: BuildingDevice; source: 'virtual_interaction' | 'equipment_panel' | 'room_panel'; compact?: boolean }) {
  useLive((s) => s.version)
  const view = useLive((s) => s.view)
  const thermo = useLive((s) => (d.roomId ? s.thermostats[d.roomId] : undefined))
  const tw = live.twin
  const toast = useToast()
  if (!tw) return null
  const st = deviceLive(tw, view, d)
  const act = (action: Parameters<typeof controlDevice>[0]['action'], value?: string | number | boolean) => {
    const r = controlDevice({ deviceId: d.id, action, value, source })
    toast.show(r.ok, r.message)
  }
  if (!d.controllable)
    return (
      <div className="flex items-start gap-2 rounded-[12px] bg-page px-3 py-2 text-[12px] text-body">
        <ShieldCheck size={14} className="mt-0.5 shrink-0 text-brand" />
        {d.critical ? 'Kritik infrastruktur: yalnız baxış. Təhlükəsizlik üçün simulyasiyada belə söndürülmür.' : 'Bu cihaz idarə olunmur.'}
      </div>
    )
  const range = thermostatRange()
  const target = thermo ?? policyTarget(tw.season ?? 'transition')
  return (
    <div className="space-y-2">
      {d.modes && d.modes.length > 1 && (
        <div className="flex flex-wrap gap-1" role="group" aria-label="Rejim">
          {d.modes.map(([k, label]) => (
            <button
              key={k}
              onClick={() => act('set_mode', k)}
              aria-pressed={st.mode === k}
              className={`h-7 rounded-full border px-2.5 text-[12px] font-medium ${st.mode === k ? 'border-brand bg-brand text-white' : 'border-border bg-surface text-heading hover:border-brand'}`}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {d.category === 'lighting' && d.roomId && (
        <Slider label="Parlaqlıq" value={st.level ?? 1} min={0.1} max={1} step={0.1} onChange={(v) => act('set_brightness', v)} />
      )}
      {d.category === 'blinds' && (
        <>
          <div className="flex flex-wrap gap-1" role="group" aria-label="Jalüz mövqeyi">
            {([['Açıq', 0], ['Yarı', 0.5], ['Bağlı', 1]] as const).map(([l, v]) => (
              <button key={l} onClick={() => act('set_position', v)} aria-pressed={st.manual && Math.abs((st.level ?? 0) - v) < 0.05} className={`h-7 rounded-full border px-2.5 text-[12px] font-medium ${st.manual && Math.abs((st.level ?? 0) - v) < 0.05 ? 'border-brand bg-brand text-white' : 'border-border bg-surface text-heading hover:border-brand'}`}>{l}</button>
            ))}
            <button onClick={() => act('set_mode', 'auto')} aria-pressed={!st.manual} className={`h-7 rounded-full border px-2.5 text-[12px] font-medium ${!st.manual ? 'border-brand bg-brand text-white' : 'border-border bg-surface text-heading hover:border-brand'}`}>Avtomatik (günəşə görə)</button>
          </div>
          <Slider label="Bağlılıq" value={st.level ?? 0} min={0} max={1} step={0.1} onChange={(v) => act('set_position', v)} />
        </>
      )}
      {d.category === 'hvac' && (
        <>
          <div className="flex items-center justify-between gap-2 rounded-[12px] border border-border px-2 py-1.5">
            <button onClick={() => act('set_temperature', target - 0.5)} disabled={target <= range.lo} className="grid size-7 place-items-center rounded-full border border-border hover:bg-page disabled:opacity-40" aria-label="Hədəfi azalt"><Minus size={13} /></button>
            <div className="text-center">
              <div className="text-[17px] leading-none font-semibold tabular-nums text-heading">{num(target)}°C</div>
              <div className="text-[10.5px] text-muted">hədəf · icazə {range.lo}–{range.hi}°C</div>
            </div>
            <button onClick={() => act('set_temperature', target + 0.5)} disabled={target >= range.hi} className="grid size-7 place-items-center rounded-full border border-border hover:bg-page disabled:opacity-40" aria-label="Hədəfi artır"><Plus size={13} /></button>
          </div>
          {!compact && (
            <div className="flex items-center gap-1 text-[12px]">
              <span className="mr-1 text-body">Ventilyator:</span>
              {([[0.5, 'Aşağı'], [0.75, 'Orta'], [1, 'Yüksək']] as const).map(([v, l]) => (
                <button key={v} onClick={() => act('set_speed', v)} aria-pressed={Math.abs((st.level ?? 1) - v) < 0.01} className={`h-6 rounded-full border px-2 ${Math.abs((st.level ?? 1) - v) < 0.01 ? 'border-brand bg-brand-soft text-brand' : 'border-border'}`}>{l}</button>
              ))}
            </div>
          )}
        </>
      )}
      {d.range && (d.category === 'ahu' || d.category === 'pump') && (
        <Slider label="Sürət" value={st.level ?? 1} min={d.range[0]} max={d.range[1]} step={d.range[2]} onChange={(v) => act('set_speed', v)} />
      )}
      {d.actions.includes('simulate_maintenance') && (
        <button onClick={() => act('simulate_maintenance', !st.rows.some((r) => r[0] === 'Texniki xidmət'))} className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border px-2.5 text-[12px] font-medium text-heading hover:border-brand">
          <Wrench size={12} /> {st.rows.some((r) => r[0] === 'Texniki xidmət') ? 'Hipotetik xidməti ləğv et' : 'Texniki xidməti simulyasiya et'}
        </button>
      )}
      {toast.node}
    </div>
  )
}

function Slider({ label, value, min, max, step, onChange }: { label: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void }) {
  const [v, setV] = useState<number | null>(null)
  const cur = v ?? value
  return (
    <label className="block text-[12px] text-body">
      <span className="flex justify-between">{label} <b className="font-semibold text-heading tabular-nums">{Math.round(cur * 100)}%</b></span>
      <input
        type="range" min={min} max={max} step={step} value={cur} className="mt-1 w-full accent-[var(--color-brand)]"
        onChange={(e) => setV(Number(e.target.value))}
        onPointerUp={() => { if (v !== null) { onChange(v); setV(null) } }}
        onKeyUp={() => { if (v !== null) { onChange(v); setV(null) } }}
      />
    </label>
  )
}

/** Full inspector of any device (plant, room devices, outdoor circuits). */
export function DevicePanel({ m, id, source = 'equipment_panel', inExplore = false }: { m: BuildingModel; id: string; source?: 'virtual_interaction' | 'equipment_panel' | 'room_panel'; inExplore?: boolean }) {
  useLive((s) => s.version)
  const view = useLive((s) => s.view)
  const tw = live.twin
  const d = getDevice(m, id)
  if (!tw || !d) return <p className="text-[12.5px] text-muted">Cihaz tapılmadı.</p>
  const st = deviceLive(tw, view, d)
  const [stTxt, color] = STATUS_TXT[st.status] ?? STATUS_TXT.normal
  const room = d.roomId ? m.rooms[m.roomIndex.get(d.roomId)!] : null
  const loc = d.floor === 0 ? 'Bina ətrafı (həyət)' : d.floor > m.floors ? 'Dam' : `${ordinalFloor(d.floor)}${room ? ` · ${room.name}` : ''}`
  const findings = (live.decisions?.decisions ?? []).filter((x) => x.status !== 'rejected' && (x.affectedEquipmentIds.includes(d.id) || (d.roomId && x.affectedRoomIds.includes(d.roomId))))
  const cause = deviceAdvice(d, st.status)
  return (
    <div className="space-y-2.5">
      <div>
        <div className="text-[11.5px] font-medium text-muted">{CATEGORY_LABEL[d.category]} · {d.id}</div>
        <h3 className="text-[16px] leading-tight font-semibold text-heading">{d.name}</h3>
        <div className="mt-1 flex flex-wrap gap-1">
          <Chip>{d.dataSource === 'simulated' ? 'Simulyasiya' : 'Təxmini'}</Chip>
          <Chip>Yer təmsilidir</Chip>
          {d.critical && <Chip tone="warn">Kritik</Chip>}
          {st.manual && <Chip tone="brand">Əl ilə{st.until ? ` · ${hhmm(st.until)}-dək` : ''}</Chip>}
        </div>
      </div>
      <div className="divide-y divide-border/60">
        <Row label="Məkan" value={loc} />
        <Row label="Vəziyyət" value={<span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full" style={{ background: color }} />{stTxt}</span>} />
        <Row label="Rejim" value={st.modeLabel} />
        <Row label="Cari güc" value={`${num(st.powerKw, 2)} kVt`} />
        {st.rows.map(([k, v]) => <Row key={k} label={k} value={v} />)}
      </div>
      {view === 'baseline' && <p className="rounded-[10px] bg-page px-2.5 py-1.5 text-[11.5px] text-body">“Adi idarəetmə” istinad simulyasiyasıdır. Dəyişiklik edəndə görünüş “Wattson AI” idarəetməsinə keçir.</p>}
      <DeviceControls d={d} source={source} />
      {(cause || findings.length > 0) && (
        <div className="border-t border-border pt-2 text-[12.5px] leading-relaxed text-heading">
          <div className="mb-0.5 text-[11.5px] font-medium text-muted">Analiz və AI tövsiyəsi</div>
          {cause && <p>{cause}</p>}
          {findings.slice(0, 2).map((f) => (
            <p key={f.id} className="mt-1 text-body"><Sparkles size={11} className="mr-1 inline text-brand" />{f.title} — {f.status === 'verified' ? 'təsdiqlənib' : f.status === 'simulated' ? 'simulyasiya olunur' : 'təklif'}</p>
          ))}
        </div>
      )}
      <div className="flex flex-wrap gap-1.5 border-t border-border pt-2">
        {!inExplore && (
          <button onClick={() => showDeviceIn3D(m, d.id)} className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border px-3 text-[12px] font-medium text-heading hover:border-brand hover:text-brand"><Box size={13} /> 3D binada göstər</button>
        )}
        <button onClick={() => gotoDevice(m, d.id)} className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border px-3 text-[12px] font-medium text-heading hover:border-brand hover:text-brand"><Footprints size={13} /> Avadanlığın yanına get</button>
      </div>
    </div>
  )
}

function deviceAdvice(d: BuildingDevice, status: string): string | null {
  if (d.category === 'chiller' && (status === 'warning' || status === 'fault')) return `Səmərəlilik (COP) gözləniləndən aşağıdır. Mümkün səbəblər: çirklənmiş kondensator, filtrlər, soyuducu agent təzyiqi. ${POLICY_TEXT.maintenance.action}`
  if (status === 'waste' && d.category === 'outdoor_lighting') return 'Gün işığında xarici işıqlandırma yanılıdır — taymer gün işığını nəzərə almır. “Gün işığına görə” rejimi tövsiyə olunur.'
  if (status === 'waste' && d.category === 'lighting') return 'Otaq boşdur, işıq yanır. Avtomatik söndürmə və ya “boş otaq” siyasəti tövsiyə olunur.'
  if (status === 'waste' && d.category === 'hvac') return 'Boş otaq komfort rejimində saxlanılır. Gözləmə rejimi tövsiyə olunur (yaxında rezervasiya yoxdursa).'
  if (status === 'waste' && d.category === 'ventilation') return 'Boş otaqda tam hava sərfi — minimum rejim kifayətdir.'
  if (status === 'waste' && d.category === 'display') return 'Boş iclas otağında ekran yanılıdır.'
  if (d.category === 'ahu') return 'Fan gücü sürətin təxminən kvadratı ilə dəyişir (sadələşdirilmiş affinitet qanunu). İnsan olan otaqlarda adam başına minimum hava sərfi qorunur.'
  return null
}

// ---------------------------------------------------------------- unified room panel
export function RoomControl({ m, roomId, source = 'room_panel' }: { m: BuildingModel; roomId: string; source?: 'room_panel' | 'virtual_interaction' }) {
  useLive((s) => s.version)
  const view = useLive((s) => s.view)
  const [planState, setPlan] = useState<{ steps: PlanStep[]; notes: string[] } | null>(null)
  const [open, setOpen] = useState<string | null>(`HV-${roomId}`)
  const toast = useToast()
  const tw = live.twin
  const ri = m.roomIndex.get(roomId)
  if (!tw || ri === undefined) return null
  const r = m.rooms[ri]
  const e = tw.engine(view)
  const devs = roomDeviceList(m, roomId)
  const load = e.lightKw[ri] + e.hvacKw[ri] + e.plugKw[ri] + e.fanKw[ri]
  return (
    <div className="space-y-2.5">
      <div className="grid grid-cols-2 gap-1.5 text-[12px]">
        <Tile label="Temperatur" value={`${num(e.T[ri])}°C`} />
        <Tile label="İnsan sayı" value={r.capacity ? `${Math.round(tw.occ[ri])} / ${r.capacity}` : `${Math.round(tw.occ[ri])}`} />
        <Tile label="Enerji yükü" value={`${num(load, 2)} kVt`} />
        <Tile label="Komfort" value={e.comfort[ri] === -1 ? 'Qiymətləndirilmir' : e.comfort[ri] === 1 ? 'Normal' : 'Pozulub'} tone={e.comfort[ri] === 0 ? 'bad' : undefined} />
      </div>
      <ul className="divide-y divide-border/60 rounded-[12px] border border-border">
        {devs.map((d) => {
          const st = deviceLive(tw, view, d)
          const [, color] = STATUS_TXT[st.status] ?? STATUS_TXT.normal
          return (
            <li key={d.id} className="px-2.5 py-1.5">
              <button className="flex w-full items-center justify-between gap-2 text-left text-[12.5px]" onClick={() => setOpen(open === d.id ? null : d.id)} aria-expanded={open === d.id}>
                <span className="flex items-center gap-1.5 text-heading"><span className="size-2 rounded-full" style={{ background: color }} />{CATEGORY_LABEL[d.category].split(' (')[0]}</span>
                <span className="text-body">{st.modeLabel}{d.category === 'blinds' ? ` · ${Math.round((st.level ?? 0) * 100)}%` : ''}</span>
              </button>
              {open === d.id && (
                <div className="mt-2">
                  <DeviceControls d={d} source={source} compact />
                </div>
              )}
            </li>
          )
        })}
      </ul>
      {!r.essential && r.type !== 'technical' && (
        <div className="flex flex-wrap gap-1.5">
          <button onClick={() => setPlan(proposeRoomPlan(roomId))} className="inline-flex h-8 items-center gap-1.5 rounded-full bg-brand px-3 text-[12px] font-medium text-white hover:bg-brand-hover"><Sparkles size={13} /> AI ilə optimallaşdır</button>
          <button onClick={() => { roomMode(roomId, 'work', source); toast.show(true, 'İş rejimi: bütün sistemlər avtomatik idarəyə qaytarıldı.') }} className="inline-flex h-8 items-center rounded-full border border-border px-3 text-[12px] font-medium text-heading hover:border-brand">İş rejimi</button>
          <button onClick={() => { roomMode(roomId, 'standby', source); toast.show(true, 'Gözləmə rejimi tətbiq edildi (insan varsa minimum ventilyasiya qorunur).') }} className="inline-flex h-8 items-center rounded-full border border-border px-3 text-[12px] font-medium text-heading hover:border-brand">Gözləmə rejimi</button>
        </div>
      )}
      {toast.node}
      {planState && (
        <div className="space-y-2 rounded-[14px] border border-brand/40 bg-brand-soft/40 p-2.5">
          <div className="text-[12.5px] font-semibold text-heading">AI təklifi — {r.name}</div>
          {planState.notes.map((n) => <p key={n} className="text-[11.5px] leading-snug text-body">{n}</p>)}
          {planState.steps.length > 0 && (
            <ul className="space-y-1">
              {planState.steps.map((s, k) => (
                <li key={k} className="rounded-[10px] bg-surface px-2 py-1.5 text-[12px]">
                  <b className="text-heading">{s.device}: {s.change}</b>
                  <div className="text-body">{s.reason}</div>
                </li>
              ))}
            </ul>
          )}
          <div className="flex gap-1.5">
            {planState.steps.length > 0 && (
              <button
                onClick={() => {
                  const r2 = applyPlan(planState.steps)
                  toast.show(r2.failed.length === 0, r2.failed.length ? `${r2.ok} dəyişiklik tətbiq edildi; rədd edilən: ${r2.failed.join(' ')}` : `${r2.ok} dəyişiklik simulyasiyada tətbiq edildi.`)
                  setPlan(null)
                }}
                className="inline-flex h-8 items-center rounded-full bg-brand px-3 text-[12px] font-medium text-white"
              >
                Təsdiqlə və tətbiq et
              </button>
            )}
            <button onClick={() => setPlan(null)} className="inline-flex h-8 items-center rounded-full border border-border bg-surface px-3 text-[12px]">Bağla</button>
          </div>
        </div>
      )}
    </div>
  )
}

function Tile({ label, value, tone }: { label: string; value: string; tone?: 'bad' }) {
  return (
    <div className="rounded-[10px] bg-page px-2.5 py-1.5">
      <div className="text-[11px] text-muted">{label}</div>
      <div className={`font-semibold tabular-nums ${tone === 'bad' ? 'text-danger' : 'text-heading'}`}>{value}</div>
    </div>
  )
}

// ---------------------------------------------------------------- searchable device list
const CATS: (DeviceCategory | 'all')[] = ['all', 'chiller', 'heat_pump', 'ahu', 'pump', 'electrical_panel', 'server_cooling', 'outdoor_lighting', 'lighting', 'hvac', 'ventilation', 'blinds', 'computer', 'display']

export function DeviceList({ m, onPick, initialCategory = 'all', inExplore = false }: { m: BuildingModel; onPick: (id: string) => void; initialCategory?: DeviceCategory | 'all'; inExplore?: boolean }) {
  useLive((s) => s.version)
  const view = useLive((s) => s.view)
  const [q, setQ] = useState('')
  const [cat, setCat] = useState<DeviceCategory | 'all'>(initialCategory)
  const [floor, setFloor] = useState<number | 'all'>('all')
  const [problems, setProblems] = useState(false)
  const tw = live.twin
  const all = deviceRegistry(m).list
  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase()
    return all.filter((d) => (cat === 'all' || d.category === cat) && (floor === 'all' || d.floor === floor) && (!s || d.id.toLowerCase().includes(s) || d.name.toLowerCase().includes(s)))
  }, [all, q, cat, floor])
  if (!tw) return null
  const rows = (problems ? filtered.filter((d) => { const st = deviceLive(tw, view, d).status; return st === 'waste' || st === 'warning' || st === 'fault' }) : filtered).slice(0, 120)
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1.5 rounded-[12px] border border-border px-2.5">
        <Search size={14} className="text-muted" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Axtar: AHU-01, Otaq 704, işıq…" className="h-8 min-w-0 flex-1 bg-transparent text-[12.5px] outline-none" aria-label="Cihaz axtarışı" />
      </div>
      <div className="flex flex-wrap gap-1.5 text-[12px]">
        <select className="live-input !h-7 !py-0 text-[12px]" value={cat} onChange={(e) => setCat(e.target.value as DeviceCategory | 'all')} aria-label="Kateqoriya">
          {CATS.map((c) => <option key={c} value={c}>{c === 'all' ? 'Bütün kateqoriyalar' : CATEGORY_LABEL[c]}</option>)}
        </select>
        <select className="live-input !h-7 !py-0 text-[12px]" value={floor} onChange={(e) => setFloor(e.target.value === 'all' ? 'all' : Number(e.target.value))} aria-label="Mərtəbə">
          <option value="all">Bütün mərtəbələr</option>
          <option value={0}>Həyət</option>
          {Array.from({ length: m.floors + 1 }, (_, k) => k + 1).map((f) => <option key={f} value={f}>{f > m.floors ? 'Dam' : ordinalFloor(f)}</option>)}
        </select>
        <label className="inline-flex items-center gap-1 text-body"><input type="checkbox" checked={problems} onChange={(e) => setProblems(e.target.checked)} /> Yalnız problemlər</label>
      </div>
      <div className="text-[11px] text-muted">{filtered.length} cihaz{rows.length < filtered.length && !problems ? ` · ilk ${rows.length} göstərilir` : ''} · bütün yerlər təmsilidir</div>
      <ul className="max-h-[46vh] divide-y divide-border/60 overflow-y-auto rounded-[12px] border border-border">
        {rows.map((d) => {
          const st = deviceLive(tw, view, d)
          const [txt, color] = STATUS_TXT[st.status] ?? STATUS_TXT.normal
          return (
            <li key={d.id} className="flex items-center gap-2 px-2.5 py-1.5 text-[12px]">
              <span className="size-2 shrink-0 rounded-full" style={{ background: color }} title={txt} />
              <button onClick={() => onPick(d.id)} className="min-w-0 flex-1 text-left">
                <div className="truncate font-medium text-heading">{d.name}</div>
                <div className="truncate text-muted">{d.id} · {st.modeLabel} · {num(st.powerKw, 2)} kVt</div>
              </button>
              {!inExplore && <button onClick={() => showDeviceIn3D(m, d.id)} className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[11px] hover:border-brand hover:text-brand" title="3D binada göstər"><Box size={12} /></button>}
              <button onClick={() => gotoDevice(m, d.id)} className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[11px] hover:border-brand hover:text-brand" title="Avadanlığın yanına get"><Footprints size={12} /></button>
            </li>
          )
        })}
        {rows.length === 0 && <li className="px-3 py-3 text-[12px] text-muted">Uyğun cihaz tapılmadı.</li>}
      </ul>
    </div>
  )
}

// ---------------------------------------------------------------- building-wide control centre
export function ControlCenter({ m, onPick }: { m: BuildingModel; onPick: (id: string) => void }) {
  useLive((s) => s.version)
  const hrs = useLive((s) => s.overrideHours)
  const events = useControlEvents()
  const [tab, setTab] = useState<'overview' | 'problems' | 'auto' | 'history'>('overview')
  const tw = live.twin
  if (!tw) return null
  const b = tw.base
  const o = tw.opt
  // energy reconciliation of the controlled run: rooms + corridors per floor, shared plant, outdoor = building total
  const floors = Array.from({ length: m.floors }, (_, f) => {
    let rooms = 0
    for (const r of m.byFloor[f]) {
      const i = m.roomIndex.get(r.id)!
      rooms += o.lightKw[i] + o.hvacKw[i] + o.plugKw[i] + o.fanKw[i]
    }
    return { f: f + 1, rooms, common: o.floorCommonKw[f] }
  })
  const sumFloors = floors.reduce((s, x) => s + x.rooms + x.common, 0)
  const shared = o.pumpKw + o.serverKw + o.outdoorKw
  const save = b.metrics.energyKwh - o.metrics.energyKwh
  const problems: { id: string; text: string; kw: number }[] = []
  for (let i = 0; i < o.n; i++) if (o.waste[i] > 0.05) problems.push({ id: o.lights[i] ? `LT-${m.rooms[i].id}` : `HV-${m.rooms[i].id}`, text: `${m.rooms[i].name}: ${o.lights[i] ? 'boş otaqda işıq' : 'boş otaqda HVAC/ventilyasiya'}${o.conflict[i] ? ' · isitmə+soyutma' : ''}`, kw: o.waste[i] })
  o.eqStatus.forEach((s, k) => { if (s === 1 || s === 2) problems.push({ id: m.equipment[k].id, text: `${m.equipment[k].label}: səmərəlilik azalıb`, kw: o.eqPower[k] - o.eqExpected[k] }) })
  OUTDOOR.forEach((x, k) => { if (o.outdoorLevel[k] > 0 && tw.solarNow >= 0.02) problems.push({ id: x.id, text: `${x.label}: gündüz yanılıdır`, kw: x.kw * o.outdoorLevel[k] }) })
  problems.sort((a, z) => z.kw - a.kw)
  let baseProblems = 0
  for (let i = 0; i < b.n; i++) if (b.waste[i] > 0.05) baseProblems++
  return (
    <div className="space-y-2.5">
      <div className="ds-segmented !p-1" role="tablist">
        {([['overview', 'İcmal'], ['problems', `Problemlər (${problems.length})`], ['auto', 'Avtomatika'], ['history', 'Tarixçə']] as const).map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`ds-seg !h-7 !px-2.5 !text-[12px] ${tab === k ? 'bg-brand text-white' : ''}`}>{l}</button>
        ))}
      </div>
      {tab === 'overview' && (
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-1.5 text-[12px]">
            <Tile label="Bina yükü (Wattson)" value={`${num(o.totalKw)} kVt`} />
            <Tile label="Adi idarəetmə" value={`${num(b.totalKw)} kVt`} />
            <Tile label="Enerji (bu simulyasiya)" value={`${num(o.metrics.energyKwh, 0)} / ${num(b.metrics.energyKwh, 0)} kVt·s`} />
            <Tile label="Hesablanmış qənaət" value={`${num(save, 1)} kVt·s (${b.metrics.energyKwh > 0 ? num((save / b.metrics.energyKwh) * 100, 1) : '0'}%)`} />
            <Tile label="Pik yük" value={`${num(o.metrics.peakKw)} / ${num(b.metrics.peakKw)} kVt`} />
            <Tile label="Komfort pozuntusu" value={`${num(o.metrics.comfortViolationMin, 0)} / ${num(b.metrics.comfortViolationMin, 0)} otaq·dəq`} tone={o.metrics.comfortViolationMin > b.metrics.comfortViolationMin ? 'bad' : undefined} />
            <Tile label="Lazımsız yük olan otaq" value={`${problems.filter((p) => p.id.startsWith('LT-') || p.id.startsWith('HV-')).length} / ${baseProblems}`} />
            <Tile label="Avadanlıq qorunması" value={o.eqStatus.some((s) => s === 2) ? 'Nasaz avadanlıq var' : 'Limitlər daxilində'} tone={o.eqStatus.some((s) => s === 2) ? 'bad' : undefined} />
          </div>
          <p className="text-[11px] leading-snug text-muted">Müqayisə: eyni hava, insan sayı və rezervasiyalarla iki simulyasiya (Wattson / adi idarəetmə). Ölçülmüş tarixi məlumat dəyişdirilmir.</p>
          <div className="rounded-[12px] border border-border p-2 text-[12px]">
            <div className="mb-1 font-medium text-heading">Enerji balansı (anlıq, kVt)</div>
            <div className="mb-1 max-h-[22vh] overflow-y-auto border-b border-border/70 pb-1">
              {floors.map((x) => <Row key={x.f} label={ordinalFloor(x.f)} value={`${num(x.rooms, 1)} + ${num(x.common, 1)} dəhliz`} />)}
            </div>
            <Row label="Nasoslar + server soyutması + xarici işıq" value={`${num(shared, 1)}`} />
            <Row label="Cəm = bina yükü" value={`${num(sumFloors + shared, 1)} = ${num(o.totalKw, 1)}`} />
            <p className="mt-1 text-[10.5px] text-muted">Çiller/AHU gücü otaqların HVAC və ventilyasiya payından hesablanır — ayrıca əlavə edilmir (ikiqat sayma yoxdur).</p>
          </div>
        </div>
      )}
      {tab === 'problems' && (
        <ul className="max-h-[50vh] space-y-1 overflow-y-auto">
          {problems.slice(0, 40).map((p) => (
            <li key={p.id}>
              <button onClick={() => onPick(p.id)} className="flex w-full items-center justify-between gap-2 rounded-[10px] bg-page px-2.5 py-1.5 text-left text-[12px] hover:bg-brand-soft">
                <span className="text-heading">{p.text}</span>
                <span className="shrink-0 text-danger tabular-nums">{num(p.kw, 2)} kVt</span>
              </button>
            </li>
          ))}
          {problems.length === 0 && <li className="text-[12px] text-muted">Aktiv problem yoxdur.</li>}
        </ul>
      )}
      {tab === 'auto' && (
        <div className="space-y-1.5">
          {AUTOMATION.map((a) => {
            const on = o.policies.has(a.key)
            return (
              <div key={a.key} className="rounded-[12px] border border-border px-2.5 py-1.5 text-[12px]">
                <div className="flex items-center justify-between gap-2">
                  <b className="text-heading">{a.name}</b>
                  <button onClick={() => setPolicy(a.key, !on)} aria-pressed={on} className={`h-6 shrink-0 rounded-full px-2.5 text-[11.5px] font-medium ${on ? 'bg-brand text-white' : 'border border-border text-heading'}`}>{on ? 'Aktiv' : 'Deaktiv'}</button>
                </div>
                <div className="text-body">Tətik: {a.trigger} · Cihazlar: {a.devices}</div>
                <div className="text-muted">{POLICY_TEXT[a.key].action}</div>
                <div className="text-muted">Məhdudiyyət: {POLICY_TEXT[a.key].constraints.join('; ')}</div>
              </div>
            )
          })}
          <label className="flex items-center justify-between gap-2 text-[12px] text-body">
            Əl ilə idarənin müddəti (avtomatika gözləyir)
            <select className="live-input !h-7 !py-0" value={hrs} onChange={(e) => setOverrideHours(Number(e.target.value))}>
              {[1, 2, 4, 8, 0].map((h) => <option key={h} value={h}>{h ? `${h} saat` : 'Dəyişənə qədər'}</option>)}
            </select>
          </label>
        </div>
      )}
      {tab === 'history' && (
        <div className="space-y-1.5">
          <div className="flex justify-end">
            <button onClick={resetControls} className="inline-flex h-7 items-center gap-1 rounded-full border border-border px-2.5 text-[12px] hover:border-brand"><RotateCcw size={12} /> Əl ilə idarəetmələri sıfırla</button>
          </div>
          <EventList />
        </div>
      )}
    </div>
  )

  function EventList() {
    return (
      <ul className="max-h-[50vh] space-y-1 overflow-y-auto">
        {events.slice(0, 60).map((e) => (
          <li key={e.id} className={`rounded-[10px] px-2.5 py-1.5 text-[12px] ${e.ok ? 'bg-page' : 'bg-danger-soft'}`}>
            <div className="flex items-start justify-between gap-2">
              <span className="text-heading"><b className="tabular-nums">{hhmm(e.t)}</b> — {e.text}</span>
              {e.undo && !e.undone && <button onClick={() => undoEvent(e.id)} className="shrink-0 text-muted hover:text-brand" title="Geri qaytar" aria-label="Geri qaytar"><Undo2 size={13} /></button>}
            </div>
            <div className="text-muted">{e.deviceId} · {sourceLabel(e.source)} · {e.prev || '—'} → {e.next || '—'} · {e.ok ? (e.undone ? 'geri qaytarılıb' : 'tətbiq edildi') : `rədd edildi: ${e.message}`}</div>
          </li>
        ))}
        {events.length === 0 && <li className="flex items-center gap-1.5 text-[12px] text-muted"><History size={13} /> Hələ heç bir idarəetmə əməliyyatı yoxdur.</li>}
      </ul>
    )
  }
}

