import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AnimatePresence, motion } from 'framer-motion'
import { Bell, Box, CheckCheck, ChevronDown, Mail } from 'lucide-react'
import { refreshAlerts, useApp } from '../../state/store'
import { alertsApi, type WattsonAlert } from '../../lib/alertsApi'
import { dateAz } from '../../lib/format'

const SEV: Record<WattsonAlert['severity'], { label: string; cls: string }> = {
  critical: { label: 'Kritik', cls: 'bg-danger-soft text-danger' },
  warning: { label: 'Xəbərdarlıq', cls: 'bg-warning-soft text-[#9A6A1F]' },
  info: { label: 'Məlumat', cls: 'bg-page text-body' },
}
const DELIVERY: Record<WattsonAlert['deliveryStatus'], string> = {
  sent: 'E-poçt göndərilib',
  pending: 'E-poçt göndərilir…',
  failed: 'E-poçt göndərilmədi',
  suppressed: 'E-poçt göndərilməyib',
  not_configured: 'E-poçt konfiqurasiya edilməyib',
}

const n0 = (x: number) => x.toLocaleString('az-AZ', { maximumFractionDigits: 0 })
const n2 = (x: number) => x.toLocaleString('az-AZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** Deep link of an alert into Wattson Live: the finding and the exact moment (causal detection time or start). */
export function alertLiveUrl(a: WattsonAlert): string {
  const q = new URLSearchParams()
  if (a.findingId) q.set('finding', a.findingId)
  else if (a.scenario && a.scenario !== 'policy') q.set('scenario', a.scenario)
  const at = a.detectedAt || a.eventStartAt
  if (at && a.source !== 'synthetic_simulation') q.set('at', at.slice(0, 16))
  if (a.roomIds[0]) q.set('room', a.roomIds[0])
  return `/live?${q}`
}

function Item({ a, onGo }: { a: WattsonAlert; onGo: (url: string) => void }) {
  const [open, setOpen] = useState(false)
  const sev = SEV[a.severity]
  const read = async () => {
    await alertsApi.read(a.id).catch(() => null)
    void refreshAlerts()
  }
  return (
    <li className={`rounded-[14px] border px-3 py-2.5 ${a.read ? 'border-border bg-surface' : 'border-brand/25 bg-brand-soft/40'}`}>
      <div className="flex items-start gap-2">
        {!a.read && <span className="mt-1.5 size-2 shrink-0 rounded-full bg-brand" aria-label="Oxunmayıb" />}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className={`rounded-full px-2 py-0.5 font-semibold ${sev.cls}`}>{sev.label}</span>
            <span className="rounded-full bg-page px-2 py-0.5 text-body">{a.sourceLabel}</span>
          </div>
          <div className="mt-1 text-[13px] leading-snug font-medium text-heading">{a.title}</div>
          <div className="mt-0.5 text-[11.5px] text-muted">
            {dateAz(a.eventStartAt.slice(0, 10))}
            {a.eventEndAt && a.eventEndAt.slice(0, 10) !== a.eventStartAt.slice(0, 10) ? ` — ${dateAz(a.eventEndAt.slice(0, 10))}` : ''}
            {a.hours ? ` · ${a.hours}` : ''}
            {a.excessEnergyKwh != null ? ` · ${n0(a.excessEnergyKwh)} kVt·saat` : ''}
            {a.estimatedFinancialImpactAzn != null ? ` · ${n2(a.estimatedFinancialImpactAzn)} AZN` : ''}
          </div>
        </div>
      </div>
      {open && (
        <div className="mt-2 space-y-1 rounded-[10px] bg-page px-2.5 py-2 text-[12px] leading-relaxed text-body">
          {a.description && <p>{a.description}</p>}
          {a.source === 'historical_replay' && (
            <p>
              Təxmini başlanğıc: {a.eventStartAt.replace('T', ' ').slice(0, 16)} · Kauzal aşkarlama:{' '}
              {a.detectedAt ? a.detectedAt.replace('T', ' ').slice(0, 16) : 'aşkarlanmadı (retrospektiv nəticə)'}
            </p>
          )}
          {a.causeHypothesis && <p><b className="text-heading">Ehtimal olunan səbəb:</b> {a.causeHypothesis}</p>}
          {a.recommendation && <p><b className="text-heading">Tövsiyə:</b> {a.recommendation}</p>}
          <p className="text-muted">{a.locationNote}</p>
          <p className="flex items-center gap-1 text-muted"><Mail size={12} /> {DELIVERY[a.deliveryStatus]}{a.deliveryNote ? ` — ${a.deliveryNote}` : ''}</p>
        </div>
      )}
      <div className="mt-2 flex flex-wrap gap-1.5">
        <button onClick={() => setOpen((v) => !v)} className="inline-flex h-7 items-center gap-1 rounded-full border border-border px-2.5 text-[12px] text-heading hover:bg-page">
          Ətraflı bax <ChevronDown size={12} className={open ? 'rotate-180' : ''} />
        </button>
        {(a.findingId || a.scenario) && (
          <button
            onClick={() => {
              void read()
              onGo(alertLiveUrl(a))
            }}
            className="inline-flex h-7 items-center gap-1 rounded-full bg-brand px-2.5 text-[12px] font-medium text-white hover:bg-brand-hover"
          >
            <Box size={12} /> 3D simulyasiyada göstər
          </button>
        )}
        {!a.read && (
          <button onClick={read} className="inline-flex h-7 items-center rounded-full px-2.5 text-[12px] text-body hover:bg-page hover:text-heading">
            Oxunmuş kimi işarələ
          </button>
        )}
      </div>
    </li>
  )
}

export function NotificationBell() {
  const data = useApp((s) => s.alerts)
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const navigate = useNavigate()
  useEffect(() => {
    if (!open) return
    void refreshAlerts()
    const h = (e: PointerEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false)
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('pointerdown', h)
    document.addEventListener('keydown', k)
    return () => {
      document.removeEventListener('pointerdown', h)
      document.removeEventListener('keydown', k)
    }
  }, [open])
  const unread = data?.unread ?? 0
  const list = (data?.alerts ?? []).filter((a) => !a.title.startsWith('Analiz xülasəsi'))
  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={`Bildirişlər${unread ? ` (${unread} oxunmamış)` : ''}`}
        title="Bildirişlər"
        className="relative grid size-10 place-items-center rounded-full text-body transition-colors hover:bg-page hover:text-heading"
      >
        <Bell size={18} strokeWidth={1.75} />
        {unread > 0 && (
          <span className="absolute top-1 right-1 grid h-[17px] min-w-[17px] place-items-center rounded-full bg-danger px-1 text-[10px] leading-none font-semibold text-white tabular-nums">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 4 }}
            transition={{ duration: 0.16 }}
            className="fixed inset-x-3 top-[84px] z-50 sm:absolute sm:inset-x-auto sm:top-full sm:right-0 sm:w-[400px] sm:pt-3"
          >
            <div className="rounded-[20px] border border-border bg-surface shadow-[var(--shadow-pop)]">
              <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
                <div>
                  <div className="text-[14px] font-semibold text-heading">Bildirişlər</div>
                  <div className="text-[11.5px] text-muted">
                    {data?.email.configured ? (data.email.enabled ? 'E-poçt bildirişləri aktivdir' : 'E-poçt bildirişləri söndürülüb') : 'E-poçt kanalı konfiqurasiya edilməyib'}
                    {data?.email.last_sent_at ? ` · son göndərilmə ${data.email.last_sent_at.replace('T', ' ').slice(0, 16)}` : ''}
                  </div>
                </div>
                {unread > 0 && (
                  <button
                    onClick={async () => {
                      await alertsApi.readAll().catch(() => null)
                      void refreshAlerts()
                    }}
                    className="inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-[12px] text-brand hover:bg-brand-soft"
                  >
                    <CheckCheck size={14} /> Hamısını oxu
                  </button>
                )}
              </div>
              <ul className="max-h-[min(70dvh,560px)] space-y-2 overflow-y-auto p-3">
                {list.length === 0 ? (
                  <li className="px-2 py-6 text-center text-[13px] text-muted">
                    Hələ bildiriş yoxdur. Analiz tapıntıları, tarixi təkrar və simulyasiya xəbərdarlıqları burada görünəcək.
                  </li>
                ) : (
                  list.map((a) => (
                    <Item
                      key={a.id}
                      a={a}
                      onGo={(url) => {
                        setOpen(false)
                        navigate(url)
                      }}
                    />
                  ))
                )}
              </ul>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
