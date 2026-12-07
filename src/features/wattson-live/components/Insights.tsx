import { useState } from 'react'
import { CheckCircle2, ChevronDown, CircleDashed, FlaskConical, MapPin, Sparkles, XCircle } from 'lucide-react'
import { POLICY_TEXT, STATUS_AZ } from '../simulation/decisions'
import { applyDecision, jumpToFinding, live, rejectDecision, selectEquipment, setLive, useLive, type CompareMode } from '../simulation/simulationStore'
import type { ControlDecision } from '../simulation/types'
import { hhmm, num } from './fmt'
import { SourceChip } from './Inspector'

const STATUS_STYLE: Record<ControlDecision['status'], string> = {
  proposed: 'bg-warning-soft text-[#9A6A1F]',
  simulated: 'bg-forecast-soft text-forecast',
  verified: 'bg-brand-soft text-brand',
  rejected: 'bg-page text-muted',
}
const STATUS_ICON = { proposed: CircleDashed, simulated: FlaskConical, verified: CheckCircle2, rejected: XCircle }

function DecisionCard({ d }: { d: ControlDecision }) {
  const [open, setOpen] = useState(false)
  const Icon = STATUS_ICON[d.status]
  const actionable = d.status === 'proposed' && d.actionType !== 'investigate'
  return (
    <li className="rounded-[16px] border border-border bg-surface p-3">
      <div className="flex items-start gap-3">
        <div className="w-11 shrink-0 pt-0.5 text-[12px] font-medium text-muted tabular-nums">{d.source === 'analysis' ? 'Analiz' : hhmm(d.timestamp)}</div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[13.5px] font-semibold text-heading">{d.title}</span>
            <span className={`inline-flex h-5 items-center gap-1 rounded-full px-2 text-[11px] font-medium ${STATUS_STYLE[d.status]}`}>
              <Icon size={11} /> {STATUS_AZ[d.status]}
            </span>
          </div>
          <p className="mt-0.5 text-[12.5px] leading-relaxed text-body">{d.reason}</p>
          {d.verifyNote && <p className="mt-1 text-[12.5px] font-medium text-heading">{d.verifyNote}</p>}
          {d.estimatedSavingsKwh !== undefined && d.status !== 'proposed' && (
            <p className={`mt-1 text-[12.5px] tabular-nums ${d.estimatedSavingsKwh >= 0 ? 'text-brand' : 'text-danger'}`}>
              Tətbiqdən bəri hesablanmış fərq: {d.estimatedSavingsKwh >= 0 ? '−' : '+'}{num(Math.abs(d.estimatedSavingsKwh))} kVt·saat
            </p>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {actionable && (
              <>
                <button onClick={() => applyDecision(d.id)} className="ds-btn ds-btn-primary ds-btn-sm !h-8 !px-3">
                  <Sparkles size={13} /> Simulyasiyada tətbiq et
                </button>
                <button onClick={() => rejectDecision(d.id)} className="ds-btn ds-btn-secondary ds-btn-sm !h-8 !px-3">Rədd et</button>
              </>
            )}
            {d.evidenceIds.map((eid) => (
              <button key={eid} onClick={() => jumpToFinding(eid)} className="ds-btn ds-btn-secondary ds-btn-sm !h-8 !px-3">
                <MapPin size={13} /> 3D-də göstər
              </button>
            ))}
            {d.affectedEquipmentIds.map((id) => (
              <button key={id} onClick={() => selectEquipment(id)} className="ds-btn ds-btn-secondary ds-btn-sm !h-8 !px-3">{id} göstər</button>
            ))}
            <button onClick={() => setOpen((v) => !v)} aria-expanded={open} className="inline-flex h-8 items-center gap-1 px-2 text-[12.5px] font-medium text-body hover:text-heading">
              Sübut <ChevronDown size={13} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
            </button>
          </div>
          {open && (
            <div className="mt-2 space-y-2 rounded-[12px] bg-page p-2.5 text-[12.5px]">
              <div>
                <div className="font-medium text-heading">Sübut</div>
                <ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-body">
                  {d.evidence.map((x, i) => <li key={i}>{x}</li>)}
                </ul>
              </div>
              {d.actionType !== 'investigate' && (
                <div>
                  <div className="font-medium text-heading">Tövsiyə olunan tədbir</div>
                  <p className="text-body">{POLICY_TEXT[d.actionType].action}</p>
                </div>
              )}
              {d.comfortConstraints.length > 0 && (
                <div>
                  <div className="font-medium text-heading">Qorunan məhdudiyyətlər</div>
                  <ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-body">{d.comfortConstraints.map((x, i) => <li key={i}>{x}</li>)}</ul>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-1.5 text-muted">
                Mənbə: <SourceChip kind={d.source === 'analysis' ? 'measured' : 'simulated'} />
                {d.source === 'analysis' && <span>Ölçülmüş bina səviyyəli tapıntı; otaq/avadanlıq lokallaşdırılmayıb.</span>}
                {d.confidence !== undefined && <span>Etibar: {num(d.confidence, 2)}</span>}
              </div>
            </div>
          )}
        </div>
      </div>
    </li>
  )
}

export function DecisionFeed() {
  useLive((s) => s.version)
  const list = live.decisions?.decisions ?? []
  const sim = list.filter((d) => d.source !== 'analysis')
  const an = list.filter((d) => d.source === 'analysis')
  return (
    <section id="live-decisions" className="rounded-[20px] border border-border bg-surface p-4 shadow-[var(--shadow-ds)]" aria-label="AI qərarları">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-[16px] font-semibold text-heading">AI qərarları</h2>
        <span className="text-[12px] text-muted">Aşkarla → anla → qərar ver → simulyasiya et → yoxla</span>
      </div>
      {sim.length === 0 && an.length === 0 && (
        <p className="rounded-[14px] bg-page px-3 py-4 text-center text-[13px] text-body">
          Hələ problem aşkarlanmayıb. Simulyasiyanı başladın — Wattson binanın vəziyyətini hər 5 simulyasiya dəqiqəsində yoxlayır.
        </p>
      )}
      <ul className="space-y-2">{sim.map((d) => <DecisionCard key={d.id} d={d} />)}</ul>
      {an.length > 0 && (
        <>
          <h3 className="mt-4 mb-2 text-[13px] font-semibold text-heading">Analizdən gələn tövsiyələr</h3>
          <ul className="space-y-2">{an.map((d) => <DecisionCard key={d.id} d={d} />)}</ul>
        </>
      )}
    </section>
  )
}

export function ComparisonPanel() {
  useLive((s) => s.version)
  const compare = useLive((s) => s.compare)
  const tw = live.twin
  if (!tw) return null
  const b = tw.base.metrics
  const o = tw.opt.metrics
  const saved = b.energyKwh - o.energyKwh
  const pct = b.energyKwh > 0 ? (saved / b.energyKwh) * 100 : 0
  const hours = (tw.t - tw.startMs) / 3600000
  const setMode = (c: CompareMode) => setLive({ compare: c, view: c === 'baseline' ? 'baseline' : 'wattson' })
  const rows: { label: string; b: string; o: string; better?: boolean | null }[] = [
    { label: 'Enerji sərfi', b: `${num(b.energyKwh)} kVt·saat`, o: `${num(o.energyKwh)} kVt·saat`, better: o.energyKwh < b.energyKwh ? true : o.energyKwh > b.energyKwh ? false : null },
    { label: 'Pik elektrik gücü', b: `${num(b.peakKw)} kW`, o: `${num(o.peakKw)} kW`, better: o.peakKw < b.peakKw ? true : o.peakKw > b.peakKw ? false : null },
    { label: 'Komfort pozuntusu', b: `${num(b.comfortViolationMin, 0)} otaq-dəq`, o: `${num(o.comfortViolationMin, 0)} otaq-dəq`, better: o.comfortViolationMin < b.comfortViolationMin ? true : o.comfortViolationMin > b.comfortViolationMin ? false : null },
    { label: 'Avadanlıq işləmə saatı', b: `${num(b.equipmentHours)} saat`, o: `${num(o.equipmentHours)} saat`, better: o.equipmentHours < b.equipmentHours ? true : o.equipmentHours > b.equipmentHours ? false : null },
    { label: 'İsitmə+soyutma konflikti', b: `${num(b.heatingCoolingConflictMin, 0)} otaq-dəq`, o: `${num(o.heatingCoolingConflictMin, 0)} otaq-dəq`, better: o.heatingCoolingConflictMin < b.heatingCoolingConflictMin ? true : null },
  ]
  return (
    <section className="rounded-[20px] border border-border bg-surface p-4 shadow-[var(--shadow-ds)]" aria-label="Müqayisə">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[16px] font-semibold text-heading">Optimallaşdırmanın təsiri</h2>
        <div className="ds-segmented !shadow-none" role="group" aria-label="İdarəetmə">
          {([['baseline', 'Adi idarəetmə'], ['wattson', 'Wattson AI'], ['compare', 'Müqayisə']] as [CompareMode, string][]).map(([k, l]) => (
            <button key={k} onClick={() => setMode(k)} aria-pressed={compare === k} className={`ds-seg !h-8 !px-3 ${compare === k ? 'bg-brand text-white' : ''}`}>{l}</button>
          ))}
        </div>
      </div>
      <div className="rounded-[16px] bg-page p-3.5">
        <div className="text-[12.5px] text-body">Simulyasiya üzrə hesablanmış qənaət · son {num(hours, 1)} saat</div>
        <div className={`mt-0.5 text-[28px] font-semibold tracking-[-0.6px] tabular-nums ${saved > 0.05 ? 'text-brand' : saved < -0.05 ? 'text-danger' : 'text-heading'}`}>
          {saved < -0.05 ? '+' : ''}{num(Math.abs(saved))} kVt·saat <span className="text-[16px]">({saved < 0 ? '+' : saved > 0 ? '−' : ''}{num(Math.abs(pct))}%)</span>
        </div>
        {saved < -0.05 && <div className="text-[12.5px] text-danger">Wattson idarəetməsi bu dövrdə daha çox enerji sərf edib (məs. komfortu bərpa etmək üçün).</div>}
      </div>
      {compare === 'compare' ? (
        <table className="mt-3 w-full text-[12.5px]">
          <thead>
            <tr className="text-left text-muted">
              <th className="py-1 font-medium" />
              <th className="py-1 font-medium">Adi</th>
              <th className="py-1 font-medium">Wattson AI</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/70">
            {rows.map((r) => (
              <tr key={r.label}>
                <td className="py-1.5 pr-2 text-body">{r.label}</td>
                <td className="py-1.5 pr-2 text-heading tabular-nums">{r.b}</td>
                <td className={`py-1.5 font-medium tabular-nums ${r.better === true ? 'text-brand' : r.better === false ? 'text-danger' : 'text-heading'}`}>{r.o}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="mt-3 divide-y divide-border/70 text-[12.5px]">
          {rows.map((r) => (
            <div key={r.label} className="flex justify-between py-1.5">
              <span className="text-body">{r.label}</span>
              <span className="font-medium text-heading tabular-nums">{compare === 'baseline' ? r.b : r.o}</span>
            </div>
          ))}
        </div>
      )}
      <p className="mt-3 text-[11.5px] leading-relaxed text-muted">
        Hər iki hesablama eyni hava, insan sayı, rezervasiya, başlanğıc şərtləri və avadanlıq fərziyyələri ilə aparılır — fərq yalnız idarəetmə siyasətindədir. Bu, təsdiqlənmiş maliyyə qənaəti deyil.
      </p>
    </section>
  )
}
