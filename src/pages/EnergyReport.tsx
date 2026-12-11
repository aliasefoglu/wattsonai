import { useEffect, useMemo, useRef, useState } from 'react'
import { Download, Eye, FilePen, FileText, RefreshCw } from 'lucide-react'
import { req } from '../lib/api'
import { num } from '../lib/format'
import { useApp } from '../state/store'
import { Card, Kpi, Notice, PageHeader, Spinner } from '../components/ui'
import { RequireAnalysis } from '../components/AnalysisState'

interface Cell { code: string; col: number; value: string; source: string; section: string; label: string }
interface Missing { section: string; label: string; field: string }
interface ReportModel {
  mode: 'actual' | 'demo'
  year: string
  building_name: string
  staff: number | null
  staff_source: string
  demo_count: number
  building_type: string | null
  total_kwh: number
  area_m2: number | null
  area_source: string
  equipment_count: number
  analysis_id: string
  dataset_name: string
  is_reference: boolean
  savings_source: string
  measures_total_kwh: number
  cells: Cell[]
  missing: Missing[]
  auto_count: number
  user_count: number
  missing_count: number
  inputs: Record<string, unknown>
  filename: string
  template_available?: boolean
}

type Field = { key: string; label: string; type?: 'text' | 'number' | 'yesno' | 'area' | 'meter' | 'check'; hint?: string; when?: string }
const GROUPS: { title: string; fields: Field[] }[] = [
  {
    title: 'Müəssisə',
    fields: [
      { key: 'legal_name', label: 'Hüquqi adı' },
      { key: 'voen', label: 'VÖEN' },
      { key: 'legal_address', label: 'Hüquqi ünvan' },
      { key: 'head_name', label: 'Rəhbərin adı, soyadı, atasının adı' },
      { key: 'responsible_name', label: 'Məsul şəxs' },
      { key: 'responsible_contact', label: 'Məsul şəxsin əlaqə məlumatı' },
      { key: 'confirm_code_16', label: 'Sətir 16: enerji idarəçisi təyin etmək öhdəliyimiz var (təsdiq edirəm)', type: 'check' },
    ],
  },
  {
    title: 'Bina və sayğac',
    fields: [
      { key: 'building_address', label: 'Binanın ünvanı' },
      { key: 'commissioning_date', label: 'İstismara verilmə tarixi' },
      { key: 'area_m2', label: 'Bina sahəsi, m² (konfiqurasiyadan fərqlidirsə)', type: 'number' },
      { key: 'building_class', label: 'Enerji effektivliyi sinfi (sənəd əsasında)' },
      { key: 'heat_supply', label: 'İstilik enerjisi ilə təminat', type: 'yesno' },
      { key: 'gas_supply', label: 'Təbii qazla təminat', type: 'yesno' },
      { key: 'electricity_meter', label: 'Elektrik sayğacının növü', type: 'meter' },
      { key: 'prev_year_kwh', label: 'Əvvəlki ilin faktiki elektrik istehlakı, kVt·saat', type: 'number' },
      { key: 'gas_m3', label: 'Təbii qaz, hesabat ili, kubmetr', type: 'number' },
      { key: 'prev_gas_m3', label: 'Təbii qaz, əvvəlki il, kubmetr', type: 'number' },
      { key: 'renewables_status', label: 'Bərpa olunan enerji mənbəyi var', type: 'yesno' },
    ],
  },
  {
    title: 'Menecment, idarəçi və audit',
    fields: [
      { key: 'ems_status', label: 'Enerji menecmenti sistemi yaradılıb', type: 'yesno' },
      { key: 'ems_cert_year', label: 'Sertifikatlaşdırma ili', when: 'ems_status' },
      { key: 'ems_results', label: 'Ölçülə bilən nəticələr (hər sətirdə biri)', when: 'ems_status' },
      { key: 'manager_status', label: 'Enerji idarəçisi təyin edilib', type: 'yesno' },
      { key: 'manager_date', label: 'Təyin edildiyi tarix', when: 'manager_status' },
      { key: 'manager_name', label: 'Enerji idarəçisinin adı və soyadı', when: 'manager_status' },
      { key: 'audit_status', label: 'Enerji auditi keçirilib', type: 'yesno' },
      { key: 'audit_year', label: 'Auditin ili', when: 'audit_status' },
      { key: 'audit_contract', label: 'Müqavilənin nömrəsi və müddəti', when: 'audit_status' },
      { key: 'audit_org', label: 'Audit təşkilatı', when: 'audit_status' },
      { key: 'audit_savings', label: 'Audit üzrə illik qənaət', when: 'audit_status' },
      { key: 'audit_actual_savings', label: 'Əldə edilmiş faktiki illik qənaət', when: 'audit_status' },
      { key: 'audit_actual_value', label: 'Dəyər ifadəsində', when: 'audit_status' },
      { key: 'audit_measures', label: 'Həyata keçirilmiş tədbirlər (hər sətirdə biri)', when: 'audit_status' },
    ],
  },
  {
    title: 'Xidmətlər, stimullar, öhdəliklər',
    fields: [
      { key: 'service_status', label: 'Enerji effektivliyi xidmətindən istifadə edilib', type: 'yesno' },
      { key: 'service_contract', label: 'Müqavilə', when: 'service_status' },
      { key: 'service_org', label: 'Xidmət göstərən təşkilat', when: 'service_status' },
      { key: 'service_guaranteed', label: 'Zəmanətli qənaət', when: 'service_status' },
      { key: 'service_actual', label: 'Faktiki illik qənaət', when: 'service_status' },
      { key: 'service_value', label: 'Dəyər ifadəsində', when: 'service_status' },
      { key: 'service_measures', label: 'Tədbirlər (hər sətirdə biri)', when: 'service_status' },
      { key: 'incentive_status', label: 'Stimullaşdırıcı tədbirdən istifadə edilib', type: 'yesno' },
      { key: 'incentive_type', label: 'Növü', when: 'incentive_status' },
      { key: 'incentive_goal', label: 'Məqsədi', when: 'incentive_status' },
      { key: 'incentive_result', label: 'Əldə ediləcək nəticə', when: 'incentive_status' },
      { key: 'incentive_work', label: 'Görülmüş işlər', when: 'incentive_status' },
      { key: 'obligation_status', label: 'Səmərəli istifadəyə dair öhdəlik müəyyən edilib', type: 'yesno' },
      { key: 'obligations', label: 'Öhdəliklər (hər sətirdə biri)', when: 'obligation_status' },
    ],
  },
  {
    title: 'Tədbirlər (bölmə 14)',
    fields: [
      { key: 'measures_start_date', label: 'Tədbirlərin başlama tarixi' },
      { key: 'emission_factor_kg_per_kwh', label: 'Təsdiqlənmiş CO₂ emissiya əmsalı, kq/kVt·saat', type: 'number', hint: 'Boş qalsa CO₂ sütunları doldurulmur.' },
    ],
  },
]
const METERS: [string, string][] = [
  ['', '—'], ['remote', 'Ağıllı — məsafədən oxunan'], ['transmit', 'Ağıllı — məlumatları ötürən'], ['memory', 'Ağıllı — yaddaşlı'], ['mechanical', 'Mexaniki'], ['none', 'Sayğacsız'],
]
const MULTI = new Set(['ems_results', 'audit_measures', 'service_measures', 'obligations', 'incentive_work'])

function Input({ f, v, set }: { f: Field; v: unknown; set: (x: unknown) => void }) {
  const cls = 'w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px] text-ink outline-none focus:border-brand'
  if (f.type === 'check')
    return (
      <label className="flex items-start gap-2 text-[13px] text-ink">
        <input type="checkbox" className="mt-0.5 accent-[#176B49]" checked={v === true} onChange={(e) => set(e.target.checked)} /> {f.label}
      </label>
    )
  const label = <span className="mb-1 block text-[12px] font-semibold text-slate">{f.label}</span>
  if (f.type === 'yesno' || f.type === 'meter') {
    const opts = f.type === 'meter' ? METERS : ([['', '—'], ['yes', 'Bəli'], ['no', 'Xeyr']] as [string, string][])
    return (
      <label className="block">
        {label}
        <select className={cls} value={(v as string) ?? ''} onChange={(e) => set(e.target.value || undefined)}>
          {opts.map(([k, t]) => <option key={k} value={k}>{t}</option>)}
        </select>
      </label>
    )
  }
  return (
    <label className="block">
      {label}
      {MULTI.has(f.key) ? (
        <textarea rows={3} className={cls} value={(v as string) ?? ''} onChange={(e) => set(e.target.value)} />
      ) : (
        <input className={cls} inputMode={f.type === 'number' ? 'decimal' : undefined} value={v == null ? '' : String(v)} onChange={(e) => set(e.target.value)} />
      )}
      {f.hint && <span className="mt-1 block text-[11px] text-slate-2">{f.hint}</span>}
    </label>
  )
}

function EnergyReportInner() {
  const aid = useApp((s) => s.analysis)!.analysis_id
  const [m, setM] = useState<ReportModel | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [view, setView] = useState<'none' | 'preview' | 'form'>('none')
  const [form, setForm] = useState<Record<string, unknown>>({})
  const [msg, setMsg] = useState<string | null>(null)
  const [mode, setMode] = useState<'actual' | 'demo'>('actual')
  const dirty = useRef(false)

  const load = async () => {
    setErr(null)
    try {
      const r = await req<ReportModel>(`/reports/energy-efficiency?mode=${mode}`)
      setM(r)
      if (!dirty.current) setForm(r.inputs || {})
    } catch (e) {
      setErr((e as Error).message)
    }
  }
  useEffect(() => {
    setM(null)
    dirty.current = false
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aid, mode])
  // entered data is saved automatically; the Word document is always generated from the current data
  useEffect(() => {
    if (!dirty.current) return
    const t = window.setTimeout(() => void save(true), 900)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form])

  const save = async (auto = false) => {
    if (!auto) setBusy(true)
    setMsg(null)
    try {
      const r = await req<ReportModel>('/reports/energy-efficiency/inputs', { method: 'PUT', json: { inputs: form, mode } })
      setM(r)
      if (!auto) setForm(r.inputs || {})
      setMsg(auto ? 'Yadda saxlanıldı — Word sənədi yeni məlumatlarla hazırlanacaq.' : 'Məlumatlar yadda saxlanıldı.')
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const download = async () => {
    setBusy(true)
    setErr(null)
    try {
      const res = await fetch('/api/reports/energy-efficiency/docx', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ inputs: form, mode }) })
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { detail?: string }).detail || `Xəta ${res.status}`)
      const blob = await res.blob()
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = m?.filename || 'WattsonAI_Enerji_Effektivliyi_Hesabati.docx'
      a.click()
      URL.revokeObjectURL(a.href)
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const bySection = useMemo(() => {
    const g = new Map<string, Cell[]>()
    for (const c of m?.cells ?? []) g.set(c.section, [...(g.get(c.section) ?? []), c])
    return [...g.entries()]
  }, [m])

  return (
    <>
      <PageHeader
        eyebrow="Resurslar · Rəsmi enerji hesabatı"
        title="İllik enerji effektivliyi hesabatı"
        intro="Enerji məlumatlarınız əsasında rəsmi hesabat formasını avtomatik hazırlayın."
        actions={
          <div className="flex flex-wrap gap-2">
            <button className="btn btn-primary" onClick={() => { void load(); setView('preview') }} disabled={busy}>
              <RefreshCw size={15} /> Hesabatı hazırla
            </button>
            <button className="btn" onClick={() => setView(view === 'preview' ? 'none' : 'preview')} disabled={!m}>
              <Eye size={15} /> Önizləmə
            </button>
            <button className="btn" onClick={() => setView(view === 'form' ? 'none' : 'form')} disabled={!m}>
              <FilePen size={15} /> Məlumatları tamamla
            </button>
            <button className="btn" onClick={download} disabled={!m || busy || m.template_available === false}>
              <Download size={15} /> Word yüklə (.docx)
            </button>
          </div>
        }
        badges={<span className="inline-flex items-center gap-1.5 text-[11.5px] text-slate-2"><FileText size={13} /> Nazirlər Kabinetinin 1 avqust 2023-cü il tarixli 258 nömrəli qərarı ilə təsdiq edilmiş forma</span>}
      />
      {err && <Notice tone="error">{err}</Notice>}
      {!m && !err && <Spinner label="Hesabat məlumatları hazırlanır…" />}
      {m && (
        <div className="space-y-5">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Kpi label="Hesabat ili" value={m.year || '—'} sub={m.dataset_name} />
            <Kpi label="Bina adı" value={<span className="text-[20px]">{m.building_name}</span>} sub={m.building_type ?? undefined} />
            <Kpi label="Ümumi illik enerji istehlakı" value={num(m.total_kwh)} unit="kVt·saat" sub="Faktiki dataset" />
            <Kpi label="Bina sahəsi" value={m.area_m2 != null ? num(m.area_m2) : '—'} unit="m²" sub={m.area_source} />
            <Kpi label="İşçi sayı" value={m.staff != null ? num(m.staff) : '—'} unit="nəfər" sub={m.staff_source} />
            <Kpi label="Avadanlıq kateqoriyaları" value={`${m.equipment_count}`} sub="Avadanlıq inventarı" />
            <Kpi label="Avtomatik doldurulmuş xanalar" value={`${m.auto_count}`} sub={`+ ${m.user_count} istifadəçi${m.mode === 'demo' ? ` · ${m.demo_count} nümunə` : ''}`} tone="good" />
            <Kpi label="Əlavə məlumat tələb edən xanalar" value={`${m.missing_count}`} sub="Sənəddə status ilə qeyd olunur" tone={m.missing_count ? 'warn' : 'good'} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[12px] font-semibold text-slate">Hesabat növü:</span>
            {([['actual', 'Faktiki məlumatlar əsasında hesabat'], ['demo', 'Nümunə müəssisə üçün nümayiş hesabatı']] as const).map(([k, t]) => (
              <button key={k} onClick={() => setMode(k)} className={`rounded-full border px-3 py-1.5 text-[12.5px] font-semibold ${mode === k ? 'border-[#176B49] bg-[#176B49] text-white' : 'border-line bg-surface text-slate hover:border-[#176B49]'}`}>
                {t}
              </button>
            ))}
            {mode === 'demo' && <span className="text-[11.5px] text-slate-2">Çatışmayan məlumatlar «nümunə» kimi işarələnmiş fərziyyələrlə doldurulur; rəsmi təqdim üçün deyil.</span>}
          </div>
          {msg && <Notice tone="info">{msg}</Notice>}
          {view === 'form' && (
            <Card title="Məlumatları tamamla" subtitle="Datasetdə olmayan məlumatlar. Daxil edilməyən məlumatlar sənəddə status ilə qeyd olunur; sıfırla doldurulmur. Dəyişikliklər avtomatik yadda saxlanılır." pad>
              <div className="space-y-5">
                {GROUPS.map((g) => (
                  <div key={g.title}>
                    <div className="mb-2 text-[12.5px] font-bold text-navy">{g.title}</div>
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                      {g.fields
                        .filter((f) => !f.when || form[f.when] === 'yes')
                        .map((f) => (
                          <div key={f.key} className={f.type === 'check' || MULTI.has(f.key) ? 'sm:col-span-2 lg:col-span-3' : ''}>
                            <Input f={f} v={form[f.key]} set={(x) => { dirty.current = true; setForm((s) => ({ ...s, [f.key]: x })) }} />
                          </div>
                        ))}
                    </div>
                  </div>
                ))}
                <div className="flex gap-2">
                  <button className="btn btn-primary" onClick={() => void save()} disabled={busy}>Yadda saxla</button>
                  <button className="btn" onClick={() => setView('preview')}>Önizləmə</button>
                </div>
              </div>
            </Card>
          )}
          {view === 'preview' && (
            <Card title="Önizləmə" subtitle="Rəsmi formada doldurulacaq xanalar və mənbələri" pad={false}>
              <div className="overflow-x-auto px-4 py-2">
                <table className="w-full min-w-[720px] text-[12.5px]">
                  <thead>
                    <tr className="border-b border-line text-left text-[11.5px] text-slate">
                      <th className="py-2 pr-2">Bölmə</th><th className="pr-2">Sətir</th><th className="pr-2">Göstərici</th><th className="pr-2">Dəyər</th><th>Mənbə</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bySection.map(([sec, cs]) =>
                      cs.map((c, i) => (
                        <tr key={`${sec}-${i}`} className="border-b border-line/60 align-top">
                          <td className="py-1.5 pr-2 text-slate">{i === 0 ? sec : ''}</td>
                          <td className="pr-2 font-mono text-[11.5px]">{c.code === 'HEADER' ? '—' : c.code}</td>
                          <td className="pr-2">{c.label}</td>
                          <td className="num pr-2 font-semibold">{c.value}</td>
                          <td className="text-[11.5px] text-slate">{c.source}</td>
                        </tr>
                      )),
                    )}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
          {m.missing.length > 0 && (
            <Card title="Əlavə məlumat tələb edən xanalar" subtitle="Sənəddə «Təsdiq tələb olunur» və ya «Məlumat təqdim edilməyib» kimi qeyd olunur" actions={<button className="btn" onClick={() => setView('form')}>Tamamla</button>}>
              <ul className="grid gap-x-6 gap-y-1 text-[12.5px] text-slate sm:grid-cols-2">
                {m.missing.map((x) => (
                  <li key={x.field + x.label}><span className="font-mono text-[11px] text-slate-2">Bölmə {x.section}</span> · {x.label}</li>
                ))}
              </ul>
            </Card>
          )}
          <p className="text-[11.5px] text-slate-2">
            Bütün rəqəmlər aktiv analizdən və təsdiqlədiyiniz məlumatlardan götürülür. Bölmə 14-də qənaət yalnız hədəf kimi yazılır; faktiki nəticə sütunları ölçülmüş
            məlumat olmadan boş qalır. Wattson AI analizi rəsmi enerji auditi deyil. Hesabat heç bir quruma avtomatik göndərilmir.
          </p>
        </div>
      )}
    </>
  )
}

export default function EnergyReport() {
  return (
    <RequireAnalysis>
      <EnergyReportInner />
    </RequireAnalysis>
  )
}
