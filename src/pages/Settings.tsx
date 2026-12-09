import { useEffect, useState } from 'react'
import { Save } from 'lucide-react'
import { api } from '../lib/api'
import type { BuildingConfig } from '../lib/types'
import { loadBuilding, refreshAI, setState, useApp, setPageState } from '../state/store'
import { Card, Notice, PageHeader, Prov, Spinner } from '../components/ui'
import { num } from '../lib/format'
import { NotificationSettingsCard, TariffCard } from '../components/SettingsAlerts'

const PRESETS: { label: string; floors: number; rooms: number }[] = [
  { label: '12 × 55 (referans)', floors: 12, rooms: 55 },
  { label: '8 × 40', floors: 8, rooms: 40 },
  { label: '16 × 60', floors: 16, rooms: 60 },
]

function NumField({ label, value, onChange, step = 1, min, max, suffix }: { label: string; value: number; onChange: (v: number) => void; step?: number; min?: number; max?: number; suffix?: string }) {
  return (
    <label className="block">
      <span className="label">
        {label} {suffix && <span className="text-slate-2">({suffix})</span>}
      </span>
      <input type="number" className="input mt-1" value={value} step={step} min={min} max={max} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  )
}

function AiCard() {
  const ai = useApp((s) => s.ai)
  const [model, setModel] = useState(ai?.model ?? 'qwen3:30b')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => {
    if (ai?.model) setModel(ai.model)
  }, [ai?.model])
  const apply = async (body: { model?: string; think?: boolean }) => {
    setBusy(true)
    setErr(null)
    try {
      setState({ ai: await api.aiConfig(body) })
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card title="Lokal AI (Ollama)">
      <dl className="grid grid-cols-[120px_1fr] gap-y-1.5 text-[12.5px]">
        <dt className="text-slate">Vəziyyət</dt>
        <dd>{ai?.message ?? '—'}</dd>
        <dt className="text-slate">Yaddaşda</dt>
        <dd>{ai?.loaded ? 'bəli' : 'xeyr (ilk sorğuda yüklənir)'}</dd>
        <dt className="text-slate">Quraşdırılıb</dt>
        <dd className="font-mono text-[11.5px]">{ai?.installed_models?.join(', ') || '—'}</dd>
      </dl>
      <label className="label mt-3 block" htmlFor="ai-model">
        Model
      </label>
      <div className="mt-1 flex gap-2">
        <input id="ai-model" className="input font-mono" list="ai-models" value={model} onChange={(e) => setModel(e.target.value)} />
        <datalist id="ai-models">
          {(ai?.installed_models ?? []).map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
        <button className="btn btn-outline btn-sm" disabled={busy || !model.trim()} onClick={() => apply({ model: model.trim() })}>
          Tətbiq et
        </button>
      </div>
      <label className="mt-3 flex items-center gap-2 text-[12.5px]">
        <input type="checkbox" checked={!!ai?.think} disabled={busy} onChange={(e) => apply({ think: e.target.checked })} /> Düşünmə rejimi (reasoning) — daha yavaş
      </label>
      <p className="mt-2 text-[11.5px] leading-snug text-slate">
        Bu kompüterdə (yalnız CPU) qwen3:30b cavabı 1–3 dəqiqə çəkir. Daha kiçik model üçün əvvəlcə <code>ollama pull qwen3:8b</code> icra edin. Ölçülmüş rəqəmlər həmişə analitik backend-dən gəlir.
      </p>
      {err && <p className="mt-2 text-[12px] text-red">{err}</p>}
    </Card>
  )
}

export default function Settings() {
  const building = useApp((s) => s.building)
  const inventory = useApp((s) => s.inventory)
  const reduced = useApp((s) => s.reducedMotion)
  const low = useApp((s) => s.lowGraphics)
  const ai = useApp((s) => s.ai)
  const analysis = useApp((s) => s.analysis)
  const [cfg, setCfg] = useState<BuildingConfig | null>(building)
  const [perFloor, setPerFloor] = useState('')
  const [msg, setMsg] = useState<{ tone: 'info' | 'error'; text: string } | null>(null)
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    if (building) {
      setCfg(building)
      setPerFloor(building.rooms_by_floor ? building.rooms_by_floor.join(', ') : '')
    }
  }, [building])
  useEffect(() => {
    refreshAI()
    setPageState({ page: 'settings' })
  }, [])
  if (!cfg) return <Spinner label="Konfiqurasiya yüklənir…" />
  const set = (p: Partial<BuildingConfig>) => setCfg({ ...cfg, ...p })
  const save = async () => {
    setSaving(true)
    setMsg(null)
    try {
      const list = perFloor.trim() ? perFloor.split(/[,;\s]+/).filter(Boolean).map(Number) : null
      const r = await api.putBuilding({ ...cfg, rooms_by_floor: list, floor_areas_m2: null })
      await loadBuilding()
      setMsg({ tone: 'info', text: `Yadda saxlanıldı: ${r.inventory.total_rooms} otaq. ${r.note}` })
    } catch (e) {
      setMsg({ tone: 'error', text: (e as Error).message })
    } finally {
      setSaving(false)
    }
  }
  return (
    <>
      <PageHeader
        eyebrow="12 · Tənzimləmələr"
        title="Bina konfiqurasiyası və sistem parametrləri"
        intro="Mərtəbə və otaq sayı hakaton günü dəyişə bilər — kodu dəyişmədən buradan təyin edin. Rəqəmsal əkiz, otaq inventarı və simulyasiya dərhal yenilənir; ölçülmüş istehlak dəyişmir."
      />
      <div className="grid gap-5 xl:grid-cols-[1.3fr_1fr]">
        <Card title="Bina konfiqurasiyası" actions={<Prov kind="assumption" />}>
          <div className="mb-4 flex flex-wrap gap-2">
            {PRESETS.map((p) => (
              <button key={p.label} className="chip" aria-pressed={cfg.floors === p.floors && cfg.rooms_per_floor === p.rooms && !perFloor} onClick={() => {
                set({ floors: p.floors, rooms_per_floor: p.rooms })
                setPerFloor('')
              }}>
                {p.label}
              </button>
            ))}
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <NumField label="Mərtəbə sayı" value={cfg.floors} min={1} max={120} onChange={(v) => set({ floors: v })} />
            <NumField label="Otaq / mərtəbə" value={cfg.rooms_per_floor} min={1} max={400} onChange={(v) => set({ rooms_per_floor: v })} />
            <NumField label="Ümumi sahə" suffix="m²" value={cfg.gross_area_m2} step={100} onChange={(v) => set({ gross_area_m2: v })} />
            <NumField label="Mərtəbə hündürlüyü" suffix="m" value={cfg.floor_height_m} step={0.1} onChange={(v) => set({ floor_height_m: v })} />
            <NumField label="Ştat sayı" value={cfg.staff_count} onChange={(v) => set({ staff_count: v })} />
            <NumField label="Ümumi sahə payı (dəhliz, pilləkən…)" value={cfg.common_area_share} step={0.01} min={0.1} max={0.6} onChange={(v) => set({ common_area_share: v })} />
            <NumField label="İş başlanğıcı" suffix="saat" value={cfg.work_start_hour} min={0} max={23} onChange={(v) => set({ work_start_hour: v })} />
            <NumField label="İş sonu" suffix="saat" value={cfg.work_end_hour} min={1} max={24} onChange={(v) => set({ work_end_hour: v })} />
            <NumField label="Növbətçi heyət (maks.)" value={cfg.duty_staff_max} onChange={(v) => set({ duty_staff_max: v })} />
          </div>
          <label className="mt-3 block">
            <span className="label">Mərtəbələr üzrə fərqli otaq sayı (isteğe bağlı, vergüllə: məs. 30, 55, 55, …)</span>
            <input className="input mt-1" value={perFloor} onChange={(e) => setPerFloor(e.target.value)} placeholder="boş — hər mərtəbədə eyni" />
          </label>
          <div className="mt-3 rounded-lg bg-[#FAFBFC] px-3 py-2 text-[12px] text-slate">
            Mərtəbə başına ümumi sahə: <b className="num text-navy">{num(cfg.gross_area_m2 / Math.max(cfg.floors, 1))} m²</b> · otaqlara düşən faydalı sahə:{' '}
            <b className="num text-navy">{num((cfg.gross_area_m2 / Math.max(cfg.floors, 1)) * (1 - cfg.common_area_share))} m²</b>. Otaq sahələri simulyasiya edilir (hər otaq eyni deyil), cəmi mərtəbə sahəsini keçmir.
          </div>
          {msg && (
            <div className="mt-3">
              <Notice tone={msg.tone}>{msg.text}</Notice>
            </div>
          )}
          <div className="mt-4 flex justify-end">
            <button className="btn btn-primary" onClick={save} disabled={saving}>
              <Save size={15} /> {saving ? 'Saxlanılır…' : 'Yadda saxla və əkizi yenilə'}
            </button>
          </div>
          {analysis && (
            <p className="mt-2 text-[11.5px] text-slate-2">
              Qeyd: iş saatları dəyişsə, analizi Məlumat mərkəzində yenidən işə salın (iş/qeyri-iş saatı xüsusiyyətləri yenidən hesablanır).
            </p>
          )}
        </Card>
        <div className="space-y-5">
          <TariffCard />
          <NotificationSettingsCard />
          {inventory && (
            <Card title="Otaq inventarı (simulyasiya)" actions={<Prov kind="sim" />}>
              <dl className="grid grid-cols-2 gap-y-1 text-[12.5px]">
                <dt className="text-slate">Otaq sayı</dt>
                <dd className="num font-semibold">{inventory.total_rooms}</dd>
                <dt className="text-slate">Otaqlara ayrılmış sahə</dt>
                <dd className="num font-semibold">{num(inventory.check.assigned_room_area_m2)} m²</dd>
                <dt className="text-slate">Ümumi sahə daxilində</dt>
                <dd className="font-semibold">{inventory.check.within_gross ? 'bəli' : 'xeyr'}</dd>
              </dl>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {Object.entries(
                  inventory.rooms.reduce<Record<string, number>>((m, r) => {
                    m[r.type_label] = (m[r.type_label] ?? 0) + 1
                    return m
                  }, {}),
                ).map(([k, v]) => (
                  <span key={k} className="chip">
                    {k}: {v}
                  </span>
                ))}
              </div>
            </Card>
          )}
          <Card title="Görünüş və performans">
            <label className="flex items-center gap-2 text-[13px]">
              <input type="checkbox" checked={reduced} onChange={(e) => setState({ reducedMotion: e.target.checked })} /> Azaldılmış hərəkət (animasiyalar söndürülür)
            </label>
            <label className="mt-2 flex items-center gap-2 text-[13px]">
              <input type="checkbox" checked={low} onChange={(e) => setState({ lowGraphics: e.target.checked })} /> Yüngül qrafika — 3D əvəzinə 2D mərtəbə planı
            </label>
          </Card>
          <AiCard />
          <Card title="Məxfilik və saxlama">
            <ul className="list-disc space-y-1 pl-5 text-[12.5px] text-slate">
              <li>Backend yalnız 127.0.0.1 ünvanında dinləyir; CORS yalnız lokal frontendə icazə verir.</li>
              <li>E-poçt məlumatları (SMTP) yalnız serverin şəxsi mühit faylında saxlanılır, brauzerə heç vaxt göndərilmir.</li>
              <li>Yüklənmiş fayllar data/uploads, nəticələr outputs/runs qovluğundadır; Məlumat mərkəzindən silinə bilər.</li>
              <li>Heç bir məlumat xarici xidmətə göndərilmir; AI lokal Ollama ilə işləyir.</li>
            </ul>
          </Card>
        </div>
      </div>
    </>
  )
}
