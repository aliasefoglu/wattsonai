import { useEffect, useState } from 'react'
import { KeyRound, Mail, Save, Send } from 'lucide-react'
import { Card, Notice } from './ui'
import { alertsApi, type AlertSettings, type AlertSettingsResponse } from '../lib/alertsApi'
import { refreshAlerts, setTariff, useApp } from '../state/store'

/** The ONE electricity tariff used by every money figure (dashboard, savings, findings, alerts, chat, exports). */
export function TariffCard() {
  const t = useApp((s) => s.tariff)
  const [text, setText] = useState('')
  const [msg, setMsg] = useState<{ tone: 'info' | 'error'; text: string } | null>(null)
  useEffect(() => {
    if (t) setText(String(t.azn_per_kwh))
  }, [t])
  const save = async (reset = false) => {
    setMsg(null)
    const v = Number(text.replace(',', '.'))
    if (!reset && (!Number.isFinite(v) || v <= 0 || v > 10)) {
      setMsg({ tone: 'error', text: '0-dan böyük, 10-dan kiçik dəyər daxil edin (AZN/kVt·saat).' })
      return
    }
    try {
      await setTariff(reset ? null : v)
      setMsg({ tone: 'info', text: 'Tarif yeniləndi. Bütün maliyyə göstəriciləri yeni tariflə hesablanır; kVt·saat dəyərləri dəyişmir.' })
    } catch (e) {
      setMsg({ tone: 'error', text: (e as Error).message })
    }
  }
  return (
    <Card title="Elektrik tarifi">
      <div className="flex flex-wrap items-end gap-2">
        <label className="block">
          <span className="label">Tarif (AZN/kVt·saat)</span>
          <input className="input mt-1 w-[160px] font-mono" inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} aria-label="Tarif AZN/kVt·saat" />
        </label>
        <button className="btn btn-primary" onClick={() => save(false)}>
          <Save size={15} /> Tətbiq et
        </button>
        {t && !t.is_default && (
          <button className="btn" onClick={() => save(true)}>
            Standarta qaytar (0,125)
          </button>
        )}
      </div>
      {t && (
        <dl className="mt-3 grid grid-cols-[110px_1fr] gap-y-1 text-[12px]">
          <dt className="text-slate">Qəpik/kVt·saat</dt>
          <dd className="num">{t.qepik_per_kwh.toLocaleString('az-AZ')}</dd>
          <dt className="text-slate">Kateqoriya</dt>
          <dd>{t.category}</dd>
          <dt className="text-slate">Mənbə</dt>
          <dd>{t.source}</dd>
          <dt className="text-slate">Status</dt>
          <dd className="text-[#7A5414]">{t.status}</dd>
        </dl>
      )}
      <p className="mt-2 text-[11.5px] text-slate-2">Maliyyə qənaəti = enerji qənaəti (kVt·saat) × tarif. Cəmlər yuvarlaqlaşdırılmamış dəyərlərdən hesablanır, göstərişdə 2 onluq.</p>
      {msg && (
        <div className="mt-2">
          <Notice tone={msg.tone}>{msg.text}</Notice>
        </div>
      )}
    </Card>
  )
}

function Toggle({ label, checked, onChange, disabled, hint }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; hint?: string }) {
  return (
    <label className={`flex items-start gap-2 text-[13px] ${disabled ? 'opacity-55' : ''}`}>
      <input type="checkbox" className="mt-0.5" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>
        {label}
        {hint && <span className="block text-[11.5px] text-slate-2">{hint}</span>}
      </span>
    </label>
  )
}

/** Bildiriş parametrləri: visible to everybody, changeable only with the administrator token. */
export function NotificationSettingsCard() {
  const [data, setData] = useState<AlertSettingsResponse | null>(null)
  const [s, setS] = useState<AlertSettings | null>(null)
  const [token, setToken] = useState(() => localStorage.getItem('wattson-admin') || '')
  const [msg, setMsg] = useState<{ tone: 'info' | 'error' | 'warn'; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const load = async () => {
    try {
      const r = await alertsApi.settings()
      setData(r)
      setS(r.settings)
    } catch (e) {
      setMsg({ tone: 'error', text: (e as Error).message })
    }
  }
  const [pendingLink] = useState(() => {
    try {
      return sessionStorage.getItem('wattson-link-pending')
    } catch {
      return null
    }
  })
  useEffect(() => {
    void load()
  }, [])
  const admin = !!data?.admin
  const set = (p: Partial<AlertSettings>) => setS((x) => (x ? { ...x, ...p } : x))
  const save = async () => {
    if (!s) return
    setBusy(true)
    setMsg(null)
    try {
      await alertsApi.putSettings(s)
      setMsg({ tone: 'info', text: 'Bildiriş parametrləri yadda saxlanıldı.' })
      await load()
      void refreshAlerts()
    } catch (e) {
      setMsg({ tone: 'error', text: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }
  const test = async () => {
    if (!window.confirm(`Konfiqurasiya edilmiş ünvana (${data?.email.recipient ?? data?.email.recipient_masked}) BİR test e-poçtu göndərilsin?`)) return
    setBusy(true)
    setMsg(null)
    try {
      const r = await alertsApi.testEmail()
      setMsg({ tone: 'info', text: `Test e-poçtu göndərildi: ${r.to}` })
      await load()
    } catch (e) {
      setMsg({ tone: 'error', text: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }
  const applyToken = async () => {
    if (token.trim()) localStorage.setItem('wattson-admin', token.trim())
    else localStorage.removeItem('wattson-admin')
    await load()
    void refreshAlerts()
  }
  if (!data || !s) return <Card title="Bildiriş parametrləri"><p className="text-[13px] text-slate">Yüklənir…</p></Card>
  const em = data.email
  return (
    <Card title="Bildiriş parametrləri" subtitle="Wattson Alert — tarixi analiz, tarixi təkrar və simulyasiya xəbərdarlıqları">
      <div className="mb-3 rounded-lg bg-[#FAFBFC] px-3 py-2 text-[12.5px]">
        <div className="flex items-center gap-1.5 font-medium text-navy"><Mail size={14} /> E-poçt kanalı: {em.configured ? 'konfiqurasiya edilib' : 'konfiqurasiya edilməyib'}</div>
        <div className="mt-0.5 text-slate">
          Alıcı: {admin && em.recipient ? em.recipient : em.recipient_masked} · {em.transport}
          {em.last_sent_at ? ` · son göndərilmə: ${em.last_sent_at.replace('T', ' ').slice(0, 16)}` : ' · hələ göndərilməyib'}
          {` · son saat: ${em.sent_last_hour}, son gün: ${em.sent_last_day}`}
        </div>
        {admin && (
          <div className="mt-0.5 text-[11.5px] text-slate-2">
            SMTP: {em.host}:{em.port} · istifadəçi {em.username_set ? 'təyin edilib' : 'yoxdur'} · tətbiq parolu {em.password_set ? 'təyin edilib' : 'yoxdur'} · WATTSON_EMAIL_ENABLED={String(em.enabled_env)}
          </div>
        )}
      </div>
      <fieldset disabled={!admin || busy} className="space-y-2">
        <Toggle label="E-poçt bildirişləri" checked={s.email_enabled} onChange={(v) => set({ email_enabled: v })} disabled={!em.configured} hint={!em.configured ? 'Əvvəlcə server tərəfində SMTP məlumatlarını təyin edin (README).' : undefined} />
        <Toggle label="Tarixi analiz xəbərdarlıqları" checked={s.historical_enabled} onChange={(v) => set({ historical_enabled: v })} />
        <Toggle label="Simulyasiya xəbərdarlıqları (tarixi təkrar və demo ssenarilər)" checked={s.simulation_enabled} onChange={(v) => set({ simulation_enabled: v })} />
        <Toggle label="Tamamlanmış analizdən avtomatik xülasə e-poçtu (ictimai ziyarətçilər daxil, limitlə)" checked={s.public_auto_enabled ?? true} onChange={(v) => set({ public_auto_enabled: v })} hint={`Hər iş sahəsi üçün gündə ən çox ${s.public_max_per_session_day ?? 2}, ümumilikdə ${s.public_max_per_day ?? 15}; eyni dataset ${s.public_dedup_hours ?? 24} saatda bir dəfə.`} />
        <Toggle label="Canlı monitorinq xəbərdarlıqları" checked={s.live_enabled} onChange={(v) => set({ live_enabled: v })} disabled hint="Real telemetriya mənbəyi qoşulmayıb — bu növ xəbərdarlıq yaradılmır." />
        <div className="grid gap-2 pt-1 sm:grid-cols-3">
          <label className="block">
            <span className="label">Minimum səviyyə</span>
            <select className="input mt-1" value={s.min_severity} onChange={(e) => set({ min_severity: e.target.value as AlertSettings['min_severity'] })}>
              <option value="info">Məlumat</option>
              <option value="warning">Xəbərdarlıq</option>
              <option value="critical">Kritik</option>
            </select>
          </label>
          <label className="block">
            <span className="label">Təkrar bildiriş intervalı (dəq.)</span>
            <input type="number" className="input mt-1" min={1} max={1440} value={s.cooldown_minutes} onChange={(e) => set({ cooldown_minutes: Math.max(1, Number(e.target.value) || 15) })} />
          </label>
          <label className="block">
            <span className="label">Tarixi analiz e-poçtu</span>
            <select className="input mt-1" value={s.historical_mode} onChange={(e) => set({ historical_mode: e.target.value as AlertSettings['historical_mode'] })}>
              <option value="summary">Bir xülasə məktubu</option>
              <option value="individual">Hər tapıntı üçün ayrıca məktub (ən çox {s.individual_max_per_analysis ?? 5})</option>
            </select>
          </label>
        </div>
      </fieldset>
      <div className="mt-3 flex flex-wrap gap-2">
        <button className="btn btn-primary" onClick={save} disabled={!admin || busy}>
          <Save size={15} /> Yadda saxla
        </button>
        <button className="btn" onClick={test} disabled={!admin || busy || !em.configured}>
          <Send size={15} /> Test emaili göndər
        </button>
      </div>
      {!admin && (
        <p className="mt-2 text-[11.5px] text-slate-2">
          Parametrləri yalnız administrator dəyişə bilər. İctimai ziyarətçilər e-poçt göndərə, alıcını və ya məzmunu dəyişə bilməz. Tamamlanmış analizin xülasəsi server tərəfindən, limitlərlə, yalnız layihə operatorunun sabit ünvanına göndərilə bilər.
        </p>
      )}
      <div className="mt-3 border-t border-line pt-3">
        <label className="block">
          <span className="label flex items-center gap-1"><KeyRound size={13} /> Administrator açarı (yalnız bu brauzerdə saxlanılır)</span>
          <div className="mt-1 flex gap-2">
            <input type="password" className="input font-mono" value={token} onChange={(e) => setToken(e.target.value)} placeholder={data.admin_configured ? 'WATTSON_ADMIN_TOKEN' : 'serverdə administrator açarı təyin edilməyib'} autoComplete="off" />
            <button className="btn" onClick={applyToken}>Tətbiq et</button>
          </div>
        </label>
        <p className="mt-1 text-[11.5px] text-slate-2">Status: {admin ? 'administrator' : 'ictimai ziyarətçi'}.</p>
      </div>
      {pendingLink && (
        <div className="mt-3">
          <Notice tone="warn">
            E-poçt keçidi ziyarətçinin şəxsi analizinə aparır və yalnız administrator üçün açılır. Administrator açarını tətbiq edin, sonra{' '}
            <a
              className="font-medium text-brand underline"
              href={`/live?alert=${encodeURIComponent(pendingLink)}`}
              onClick={() => {
                try {
                  sessionStorage.removeItem('wattson-link-pending')
                } catch {
                  /* ignore */
                }
              }}
            >
              keçidi yenidən açın
            </a>
            .
          </Notice>
        </div>
      )}
      {msg && (
        <div className="mt-3">
          <Notice tone={msg.tone}>{msg.text}</Notice>
        </div>
      )}
    </Card>
  )
}
