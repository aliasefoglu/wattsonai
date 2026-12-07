import { DevicePanel, RoomControl } from './Controls'
import { useState } from 'react'
import { CalendarClock, ChevronDown, Footprints, Minus, Pencil, Plus, Sparkles, Trash2, X } from 'lucide-react'
import type { BuildingModel } from '../simulation/building'
import { POLICY_TEXT } from '../simulation/decisions'
import type { Twin } from '../simulation/engine'
import { cancelReservation, live, reservationStatus, roomReservations, saveReservation, selectEquipment, selectRoom, setThermostat, thermostatRange, useLive, type ReservationDraft } from '../simulation/simulationStore'
import { policyTarget } from '../simulation/controlPolicy'
import { enterExplore } from '../explore/exploreStore'
import type { ControlView } from '../simulation/types'
import { STATUS_COLORS } from '../scene/colors'
import { hhmm, isoDate, num, ordinalFloor } from './fmt'

export function SourceChip({ kind }: { kind: 'measured' | 'modelled' | 'simulated' }) {
  const t = { measured: ['Ölçülmüş', 'bg-brand-soft text-brand'], modelled: ['Modelləşdirilmiş', 'bg-page text-body'], simulated: ['Simulyasiya', 'bg-page text-body'] }[kind]
  return <span className={`inline-flex h-5 items-center rounded-full px-2 text-[11px] font-medium ${t[1]}`}>{t[0]}</span>
}

function Row({ label, value, dot }: { label: string; value: React.ReactNode; dot?: string }) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5 text-[13px]">
      <span className="text-body">{label}</span>
      <span className="flex items-center gap-1.5 font-medium text-heading tabular-nums">
        {dot && <span className="size-2 rounded-full" style={{ background: dot }} aria-hidden />}
        {value}
      </span>
    </div>
  )
}

function Section({ title, children, right }: { title: string; children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="border-t border-border pt-3">
      <div className="mb-1 flex items-center justify-between text-[12px] font-medium text-muted">
        {title}
        {right}
      </div>
      {children}
    </div>
  )
}

export function roomStatus(tw: Twin, v: ControlView, i: number): { label: string; color: string } {
  const e = tw.engine(v)
  const occ = tw.occ[i]
  if (e.comfort[i] === 0 || e.waste[i] > 0.05) return { label: 'Problem aşkarlanıb', color: STATUS_COLORS.waste }
  if (e.mode[i] === 1) return { label: 'Hazırlanır', color: STATUS_COLORS.reserved }
  if (occ > 0) return { label: 'İstifadədədir', color: STATUS_COLORS.normal }
  if (e.mode[i] === 3) return { label: 'Bayram rejimi', color: STATUS_COLORS.standby }
  const day = Math.floor(tw.t / 86400000) * 86400000
  const id = tw.m.rooms[i].id
  if (tw.allReservations(day, tw.day.type).some((r) => r.roomId === id && r.startTime > tw.t)) return { label: 'Rezerv edilib', color: STATUS_COLORS.reserved }
  if (e.mode[i] === 2) return { label: 'Gözləmə rejimi', color: STATUS_COLORS.standby }
  return { label: 'Boş', color: STATUS_COLORS.standby }
}

function rationale(tw: Twin, v: ControlView, i: number): string {
  const e = tw.engine(v)
  const r = tw.m.rooms[i]
  if (r.archetype === 'server') return 'Server otağı daim soyudulur — kritik yük, dəyişdirilmir.'
  if (r.essential) return 'Kritik otaq: növbətçi heyət üçün komfort rejimi saxlanılır.'
  if (e.conflict[i]) return 'İsitmə və soyutma eyni vaxtda işləyir — hədəflər üst-üstə düşür.'
  if (e.mode[i] === 1) return 'Rezervasiyaya görə otaq əvvəlcədən hazırlanır: hazırlıq vaxtı istilik modelindən hesablanıb.'
  if (e.waste[i] > 0.05) return `Otaq ${Math.round(e.emptyMin[i])} dəqiqədir boşdur, amma ${e.lights[i] ? 'işıq' : 'kondisioner'} işləyir.`
  if (tw.occ[i] > 0) return e.comfort[i] === 0 ? 'Otaqda insan var, temperatur komfort aralığından kənardadır.' : 'Otaq istifadə edildiyi üçün komfort rejimi saxlanılır.'
  if (e.mode[i] === 3) return 'Bayram günü: boş otaq gözləmə rejimindədir, şaxtadan qoruma aktivdir.'
  if (e.mode[i] === 2) return 'Otaq boşdur — gözləmə rejimi: işıq sönülü, temperatur hədəfi genişləndirilib.'
  return 'Otaq qrafik üzrə komfort rejimindədir.'
}

const RES_STATUS = { scheduled: 'Planlaşdırılıb', preparing: 'Hazırlanır', occupied: 'Davam edir', completed: 'Bitib' } as const

/** Target temperature of a room — the same control as the wall thermostat in "Canlı gəzinti". */
function ThermostatControl({ roomId }: { roomId: string }) {
  const manual = useLive((s) => s.thermostats[roomId])
  const tw = live.twin
  if (!tw) return null
  const range = thermostatRange()
  const target = manual ?? policyTarget(tw.season ?? 'transition')
  return (
    <Section title="Termostat" right={<span className="text-[11.5px] text-muted">{manual === undefined ? 'Avtomatik' : 'Əl ilə'}</span>}>
      <div className="flex items-center justify-between gap-2">
        <button onClick={() => setThermostat(roomId, target - 0.5)} disabled={target <= range.lo} className="grid size-8 place-items-center rounded-full border border-border text-heading hover:bg-page disabled:opacity-40" aria-label="Hədəfi azalt">
          <Minus size={14} />
        </button>
        <div className="text-center">
          <div className="text-[20px] leading-none font-semibold tabular-nums text-heading">{num(target)}°C</div>
          <div className="mt-0.5 text-[11px] text-muted">icazə: {range.lo}–{range.hi}°C</div>
        </div>
        <button onClick={() => setThermostat(roomId, target + 0.5)} disabled={target >= range.hi} className="grid size-8 place-items-center rounded-full border border-border text-heading hover:bg-page disabled:opacity-40" aria-label="Hədəfi artır">
          <Plus size={14} />
        </button>
      </div>
      {manual !== undefined && (
        <button onClick={() => setThermostat(roomId, null)} className="mt-2 inline-flex items-center gap-1 text-[12px] font-medium text-brand hover:underline">
          <Sparkles size={12} /> AI tövsiyəsini tətbiq et
        </button>
      )}
    </Section>
  )
}

function ReservationPanel({ roomId, capacity }: { roomId: string; capacity: number }) {
  useLive((s) => s.version)
  const tw = live.twin
  const list = roomReservations(roomId)
  const [draft, setDraft] = useState<(ReservationDraft & { id?: string }) | null>(null)
  const [err, setErr] = useState<string | null>(null)
  if (!tw) return null
  const startNew = () => {
    const t = Math.ceil((tw.t + 30 * 60000) / 1800000) * 1800000
    setErr(null)
    setDraft({ roomId, date: isoDate(t), start: hhmm(t), end: hhmm(t + 3600000), people: Math.min(6, capacity), title: '', preferredTemperatureC: null })
  }
  const submit = () => {
    if (!draft) return
    const r = saveReservation(draft, draft.id)
    if (!r.ok) setErr(r.error)
    else {
      setDraft(null)
      setErr(null)
    }
  }
  return (
    <Section
      title="Rezervasiya"
      right={
        !draft && (
          <button onClick={startNew} className="inline-flex h-7 items-center gap-1 rounded-full bg-brand px-2.5 text-[12px] font-medium text-white hover:bg-brand-hover">
            <Plus size={13} /> Rezervasiya et
          </button>
        )
      }
    >
      {list.length === 0 && !draft && <div className="py-1 text-[12.5px] text-muted">Bu gün rezervasiya yoxdur.</div>}
      <ul className="space-y-1">
        {list.map((r) => (
          <li key={r.id} className="flex items-center gap-2 rounded-[10px] bg-page px-2.5 py-1.5 text-[12.5px]">
            <CalendarClock size={13} className="shrink-0 text-[#4388CE]" />
            <span className="font-medium text-heading tabular-nums">{hhmm(r.startTime)} – {hhmm(r.endTime)}</span>
            <span className="min-w-0 flex-1 truncate text-body" title={r.title}>
              {r.expectedPeople} nəfər · {r.kind === 'calendar' ? 'Təqvim (model)' : r.title}
              {r.preferredTemperatureC !== undefined && ` · ${num(r.preferredTemperatureC)}°C`}
            </span>
            <span className="shrink-0 rounded-full bg-surface px-1.5 text-[10.5px] text-muted">{RES_STATUS[reservationStatus(r)]}</span>
            {r.kind !== 'calendar' && (
              <>
                <button aria-label="Redaktə et" className="text-muted hover:text-heading" onClick={() => setDraft({ id: r.id, roomId, date: isoDate(r.startTime), start: hhmm(r.startTime), end: hhmm(r.endTime), people: r.expectedPeople, title: r.title, preferredTemperatureC: r.preferredTemperatureC ?? null })}>
                  <Pencil size={13} />
                </button>
                <button aria-label="Ləğv et" className="text-muted hover:text-danger" onClick={() => cancelReservation(r.id)}>
                  <Trash2 size={13} />
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
      {draft && (
        <div className="mt-2 space-y-2 rounded-[14px] border border-border p-2.5">
          <div className="flex items-center justify-between text-[12.5px] font-medium text-heading">
            {draft.id ? 'Rezervasiyanı dəyiş' : 'Yeni rezervasiya'}
            <button aria-label="Bağla" onClick={() => setDraft(null)} className="text-muted hover:text-heading"><X size={14} /></button>
          </div>
          <input className="live-input w-full" placeholder="Mövzu (məs. Layihə iclası)" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} maxLength={60} />
          <div className="grid grid-cols-3 gap-1.5">
            <label className="col-span-3 text-[11.5px] text-muted">Tarix
              <input type="date" className="live-input mt-0.5 w-full" value={draft.date} onChange={(e) => setDraft({ ...draft, date: e.target.value })} />
            </label>
            <label className="text-[11.5px] text-muted">Başlama
              <input type="time" step={900} className="live-input mt-0.5 w-full" value={draft.start} onChange={(e) => setDraft({ ...draft, start: e.target.value })} />
            </label>
            <label className="text-[11.5px] text-muted">Bitmə
              <input type="time" step={900} className="live-input mt-0.5 w-full" value={draft.end} onChange={(e) => setDraft({ ...draft, end: e.target.value })} />
            </label>
            <label className="text-[11.5px] text-muted">Nəfər
              <input type="number" min={1} max={capacity} className="live-input mt-0.5 w-full" value={draft.people} onChange={(e) => setDraft({ ...draft, people: Number(e.target.value) })} />
            </label>
            <label className="col-span-3 text-[11.5px] text-muted">Komfort temperaturu ({thermostatRange().lo}–{thermostatRange().hi}°C)
              <select
                className="live-input mt-0.5 w-full"
                value={draft.preferredTemperatureC ?? ''}
                onChange={(e) => setDraft({ ...draft, preferredTemperatureC: e.target.value === '' ? null : Number(e.target.value) })}
              >
                <option value="">Avtomatik (mövsümi siyasət)</option>
                {Array.from({ length: (thermostatRange().hi - thermostatRange().lo) * 2 + 1 }, (_, k) => thermostatRange().lo + k / 2).map((v) => (
                  <option key={v} value={v}>{num(v)}°C</option>
                ))}
              </select>
            </label>
          </div>
          {err && <div role="alert" className="rounded-[10px] bg-danger-soft px-2.5 py-1.5 text-[12px] text-danger">{err}</div>}
          <button onClick={submit} className="ds-btn ds-btn-primary ds-btn-sm w-full">Yadda saxla</button>
        </div>
      )}
    </Section>
  )
}

export function RoomInspector({ m, id }: { m: BuildingModel; id: string }) {
  useLive((s) => s.version)
  const view = useLive((s) => s.view)
  const [tech, setTech] = useState(false)
  const tw = live.twin
  const i = m.roomIndex.get(id)
  if (!tw || i === undefined) return null
  const r = m.rooms[i]
  const st = tw.roomState(view, i)
  const status = roomStatus(tw, view, i)
  const load = st.lightingPowerKw + st.hvacPowerKw + st.plugLoadKw + st.ventilationPowerKw
  const target = st.coolingKw > 0.05 ? `${num(st.coolingSetpointC)}°C` : st.heatingKw > 0.05 ? `${num(st.heatingSetpointC)}°C` : `${num(st.heatingSetpointC)}–${num(st.coolingSetpointC)}°C`
  const affecting = (live.decisions?.decisions ?? []).find((d) => d.affectedRoomIds.includes(id) && d.status !== 'rejected')
  return (
    <div className="space-y-3">
      <div>
        <div className="flex items-start justify-between gap-2">
          <h2 className="text-[19px] leading-tight font-semibold tracking-[-0.3px] text-heading">{r.name}</h2>
          <button aria-label="Seçimi ləğv et" onClick={() => selectRoom(null)} className="text-muted hover:text-heading"><X size={16} /></button>
        </div>
        <div className="mt-0.5 text-[12.5px] text-body">{ordinalFloor(r.floor)} · {r.label} · {num(r.areaM2, 0)} m²</div>
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <SourceChip kind="simulated" />
          <span className="text-[11px] text-muted">yenilənib: {hhmm(tw.t)} (simulyasiya saatı)</span>
        </div>
      </div>
      <div className="flex items-center gap-2 rounded-[12px] bg-page px-3 py-2 text-[13px] font-medium text-heading">
        <span className="size-2.5 rounded-full" style={{ background: status.color }} aria-hidden /> {status.label}
      </div>
      <div className="divide-y divide-border/60">
        {r.capacity > 0 && <Row label="İnsan sayı" value={`${Math.round(st.occupancy)} / ${r.capacity}`} />}
        <Row label="Temperatur" value={`${num(st.temperatureC)}°C`} dot={st.comfortOk === false ? STATUS_COLORS.waste : undefined} />
        <Row label="Hədəf" value={target} />
        <Row label="Enerji yükü" value={`${num(load)} kW`} />
        {r.type !== 'technical' && <Row label="CO₂ (təxmini)" value={`${num(tw.engine(view).co2[i], 0)} ppm`} dot={tw.engine(view).co2[i] > 1000 ? STATUS_COLORS.warning : undefined} />}
        <Row label="Rütubət" value={<span className="font-normal text-muted">Sensor yoxdur</span>} />
      </div>
      <Section title="Sistemlər">
        <Row label="İşıqlandırma" value={st.lightsOn ? 'Aktiv' : 'Sönülü'} dot={st.lightsOn ? STATUS_COLORS.normal : STATUS_COLORS.standby} />
        <Row label="Ventilyasiya" value={{ full: 'Aktiv', min: 'Minimum', off: 'Sönülü' }[st.ventilation]} dot={st.ventilation === 'off' ? STATUS_COLORS.standby : STATUS_COLORS.normal} />
        <Row label={st.heatingKw > 0.05 && st.coolingKw <= 0.05 ? 'İsitmə' : 'Soyutma'} value={st.coolingKw > 0.05 || st.heatingKw > 0.05 ? (st.coolingKw > 0.05 && st.heatingKw > 0.05 ? 'İsitmə + soyutma' : 'Aktiv') : 'Gözləmədə'} dot={st.coolingKw > 0.05 && st.heatingKw > 0.05 ? STATUS_COLORS.warning : st.coolingKw > 0.05 || st.heatingKw > 0.05 ? STATUS_COLORS.normal : STATUS_COLORS.standby} />
      </Section>
      {r.type !== 'technical' && <ThermostatControl roomId={id} />}
      {r.type === 'meeting' && <ReservationPanel roomId={id} capacity={r.capacity} />}
      <Section title="AI qərarı">
        <p className="text-[13px] leading-relaxed text-heading">{rationale(tw, view, i)}</p>
        {affecting && (
          <a href="#live-decisions" className="mt-1.5 inline-flex items-center gap-1 text-[12.5px] font-medium text-brand hover:underline">
            <Sparkles size={13} /> Qərarı yoxla: {affecting.title}
          </a>
        )}
      </Section>
      <button
        onClick={() => enterExplore(m, r.floor, id)}
        className="flex h-9 w-full items-center justify-center gap-2 rounded-[12px] border border-border text-[13px] font-medium text-heading hover:border-brand hover:text-brand"
      >
        <Footprints size={14} /> Otağa daxil ol (canlı gəzinti)
      </button>
      <div className="border-t border-border pt-2">
        <button onClick={() => setTech((v) => !v)} className="flex w-full items-center justify-between py-1 text-[12.5px] font-medium text-body hover:text-heading" aria-expanded={tech}>
          Texniki məlumatlar <ChevronDown size={14} className={`transition-transform ${tech ? 'rotate-180' : ''}`} />
        </button>
        {tech && (
          <div className="mt-1 space-y-0.5 text-[12px]">
            <Row label="Sahə" value={`${num(r.areaM2)} m²`} />
            <Row label="İsitmə (istilik)" value={`${num(st.heatingKw, 2)} kW`} />
            <Row label="Soyutma (istilik)" value={`${num(st.coolingKw, 2)} kW`} />
            <Row label="HVAC elektrik" value={`${num(st.hvacPowerKw, 2)} kW`} />
            <Row label="İşıqlandırma" value={`${num(st.lightingPowerKw, 2)} kW`} />
            <Row label="Avadanlıq (rozetka)" value={`${num(st.plugLoadKw, 2)} kW`} />
            <Row label="Ventilyator" value={`${num(st.ventilationPowerKw, 2)} kW`} />
            <Row label="İsitmə / soyutma hədəfi" value={`${num(st.heatingSetpointC)} / ${num(st.coolingSetpointC)}°C`} />
            <div className="flex flex-wrap items-center gap-1.5 pt-1.5"><SourceChip kind="modelled" /><span className="text-muted">Otaq səviyyəsində dəyərlər ölçülməyib.</span></div>
          </div>
        )}
      </div>
    </div>
  )
}

const EQ_STATUS = ['Normal', 'Diqqət tələb olunur', 'Nasaz', 'Söndürülüb']

export function EquipmentInspector({ m, id }: { m: BuildingModel; id: string }) {
  useLive((s) => s.version)
  const view = useLive((s) => s.view)
  const tw = live.twin
  const k = m.equipment.findIndex((e) => e.id === id)
  if (!tw || k < 0) return null
  const e = m.equipment[k]
  const st = tw.equipmentState(view, k)
  const sev = ['normal', 'warning', 'fault', 'off'].indexOf(st.status)
  const effTxt = e.type === 'chiller' || e.type === 'boiler' || e.type === 'server_cooling' ? `COP ${num(st.efficiency, 2)}${e.type === 'chiller' ? (st.healthScore < 88 ? ' · azalıb' : ' · normal') : ''}` : '—'
  const loc = e.floor > m.floors ? 'Dam' : ordinalFloor(e.floor)
  const advice =
    e.type === 'chiller' && st.healthScore < 88
      ? POLICY_TEXT.maintenance.action
      : e.type === 'ahu'
        ? 'Hava axını otaqların ventilyasiya rejimini izləyir. Boş otaqlarda minimum axın kifayətdir.'
        : 'Avadanlıq normal işləyir.'
  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="text-[19px] leading-tight font-semibold text-heading">{e.id}</h2>
          <div className="mt-0.5 text-[12.5px] text-body">{e.label}</div>
        </div>
        <button aria-label="Seçimi ləğv et" onClick={() => selectEquipment(null)} className="text-muted hover:text-heading"><X size={16} /></button>
      </div>
      <div className="divide-y divide-border/60">
        <Row label="Məkan" value={loc} />
        <Row label="Vəziyyət" value={EQ_STATUS[sev]} dot={['#43A578', '#D89A38', '#DC4545', '#A1ABA5'][sev]} />
        <Row label="Enerji yükü" value={`${num(st.powerKw)} kW`} />
        {e.type === 'chiller' && <Row label="Normal yük" value={`${num(st.expectedPowerKw)} kW`} />}
        <Row label="Səmərəlilik" value={effTxt} />
        <Row label="Sağlamlıq göstəricisi" value={`${st.healthScore} / 100`} />
        <Row label="İşləmə saatı (bu run)" value={`${num(st.operatingHours)} saat`} />
        <Row label="Xidmət etdiyi otaqlar" value={e.servedRoomIds.length} />
      </div>
      <Section title="AI tövsiyəsi">
        <p className="text-[13px] leading-relaxed text-heading">{advice}</p>
      </Section>
      <div className="flex flex-wrap items-center gap-1.5 border-t border-border pt-2 text-[12px] text-muted">
        <span>Məlumat mənbəyi:</span> <SourceChip kind="simulated" />
        <span>Model, gücü və yeri təmsilidir.</span>
      </div>
    </div>
  )
}

function FloorSummary({ m, floor }: { m: BuildingModel; floor: number }) {
  useLive((s) => s.version)
  const view = useLive((s) => s.view)
  const tw = live.twin
  if (!tw) return null
  const e = tw.engine(view)
  const rooms = m.byFloor[floor - 1]
  let occ = 0
  let load = 0
  const problems: number[] = []
  for (const r of rooms) {
    const i = m.roomIndex.get(r.id)!
    occ += tw.occ[i]
    load += e.lightKw[i] + e.hvacKw[i] + e.plugKw[i] + e.fanKw[i]
    if (e.waste[i] > 0.05 || e.comfort[i] === 0) problems.push(i)
  }
  return (
    <div className="space-y-3">
      <div>
        <h2 className="text-[19px] font-semibold text-heading">{ordinalFloor(floor)}</h2>
        <div className="text-[12.5px] text-body">{rooms.length} otaq · {num(rooms.reduce((s, r) => s + r.areaM2, 0), 0)} m² faydalı sahə</div>
      </div>
      <div className="divide-y divide-border/60">
        <Row label="İnsan sayı" value={Math.round(occ)} />
        <Row label="Enerji yükü" value={`${num(load)} kW`} />
        <Row label="Problemli otaq" value={problems.length} dot={problems.length ? STATUS_COLORS.waste : STATUS_COLORS.normal} />
      </div>
      {problems.length > 0 && (
        <Section title="Diqqət tələb edən otaqlar">
          <ul className="space-y-1">
            {problems.slice(0, 6).map((i) => (
              <li key={i}>
                <button onClick={() => selectRoom(m.rooms[i].id)} className="flex w-full items-center justify-between rounded-[10px] bg-page px-2.5 py-1.5 text-[12.5px] hover:bg-brand-soft">
                  <span className="font-medium text-heading">{m.rooms[i].name}</span>
                  <span className="text-danger tabular-nums">{e.waste[i] > 0.05 ? `${num(e.waste[i], 2)} kW israf` : 'komfort'}</span>
                </button>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <p className="text-[12px] text-muted">Otağa klikləyin — vəziyyəti, sistemləri və rezervasiyaları burada açılacaq.</p>
    </div>
  )
}

function BuildingSummary({ m }: { m: BuildingModel }) {
  return (
    <div className="space-y-3">
      <div>
        <h2 className="text-[19px] font-semibold text-heading">{m.cfg.name}</h2>
        <div className="text-[12.5px] text-body">{m.cfg.building_type} · {m.cfg.city}</div>
      </div>
      <div className="divide-y divide-border/60">
        <Row label="Mərtəbə sayı" value={m.floors} />
        <Row label="Otaq sayı" value={m.rooms.length} />
        <Row label="Ümumi sahə" value={`${num(m.cfg.gross_area_m2, 0)} m²`} />
        <Row label="İşçi sayı" value={num(m.cfg.staff_count, 0)} />
        <Row label="İş saatları" value={`${String(m.cfg.work_start_hour).padStart(2, '0')}:00 – ${String(m.cfg.work_end_hour).padStart(2, '0')}:00`} />
      </div>
      <p className="text-[12px] leading-relaxed text-muted">Binaya klikləyin və ya mərtəbə seçin. Otaq və avadanlıq birbaşa 3D modeldə seçilir.</p>
    </div>
  )
}

export function Inspector({ m }: { m: BuildingModel }) {
  const room = useLive((s) => s.room)
  const eq = useLive((s) => s.equipment)
  const floor = useLive((s) => s.floor)
  return (
    <div className="live-inspector rounded-[20px] border border-border bg-surface p-4 shadow-[var(--shadow-ds)]" aria-live="polite">
      {eq ? (
        <>
          <DevicePanel m={m} id={eq} />
          {m.equipment.some((e) => e.id === eq) && (
            <details className="mt-3 border-t border-border pt-2">
              <summary className="cursor-pointer text-[12px] font-medium text-muted">Texniki göstəricilər</summary>
              <div className="mt-2"><EquipmentInspector m={m} id={eq} /></div>
            </details>
          )}
        </>
      ) : room ? (
        <>
          <RoomInspector m={m} id={room} />
          <details className="mt-3 border-t border-border pt-2" open>
            <summary className="cursor-pointer text-[12.5px] font-semibold text-heading">Otağın idarəetmə paneli</summary>
            <div className="mt-2"><RoomControl m={m} roomId={room} /></div>
          </details>
        </>
      ) : floor ? <FloorSummary m={m} floor={floor} /> : <BuildingSummary m={m} />}
    </div>
  )
}
