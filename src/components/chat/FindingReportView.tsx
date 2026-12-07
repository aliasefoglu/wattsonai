import type { FindingReportResponse } from '../../lib/api'
import { num } from '../../lib/format'
import { Notice, Prov } from '../ui'
import { RichText } from './AnswerView'

function Block({ title, items, tone }: { title: string; items: string[]; tone?: 'confirm' | 'measured' | 'model' }) {
  if (!items?.length) return null
  return (
    <div className="rounded-xl border border-line bg-white p-3">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-[12px] font-bold text-navy">{title}</h4>
        {tone && <Prov kind={tone} />}
      </div>
      <ul className="mt-1.5 list-disc space-y-1 pl-4 text-[12.5px] leading-relaxed text-ink">
        {items.map((x, i) => (
          <li key={i}>
            <RichText text={x} />
          </li>
        ))}
      </ul>
    </div>
  )
}

const PRIORITY: Record<string, string> = { yüksək: 'bg-red/10 text-red', orta: 'bg-amber/15 text-[#8A5A00]', aşağı: 'bg-green/10 text-green' }

/** Structured per-finding engineering report. Numbers in "Hesablanmış qənaət" come from the backend
 *  (excess × recovery factor), never from the language model. */
export function FindingReportView({ res }: { res: FindingReportResponse }) {
  const a = res.answer
  const iv = res.facts?.təyin_olunmuş_tədbir
  return (
    <div className="mt-3 space-y-3">
      {res.source !== 'qwen' && (
        <Notice tone="warn">Lokal AI əlçatan deyil ({res.reason}). Aşağıdakı xülasə dil modeli olmadan, analiz nəticələrindən deterministik qurulub.</Notice>
      )}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="max-w-[860px] text-[13.5px] leading-relaxed font-semibold text-navy">
          <RichText text={a.problem_az} />
        </p>
        {a.priority && <span className={`rounded-full px-2.5 py-1 text-[11.5px] font-bold ${PRIORITY[a.priority] ?? 'bg-paper text-slate'}`}>Prioritet: {a.priority}</span>}
      </div>
      <div className="grid gap-3 lg:grid-cols-2">
        <Block title="Təsdiqlənmiş faktlar (ölçülmüş / hesablanmış)" items={a.confirmed_facts} tone="measured" />
        <Block title="Fərziyyələr — sahədə təsdiqlənməlidir" items={a.hypotheses} tone="confirm" />
      </div>
      {a.confidence_explanation && (
        <p className="rounded-xl bg-paper px-3 py-2 text-[12.5px] text-slate">
          <b className="text-navy">Etibar və qeyri-müəyyənlik: </b>
          {a.confidence_explanation}
        </p>
      )}
      <Block title="Mühəndis tədbirləri" items={a.engineering_interventions} />
      <div className="grid gap-3 lg:grid-cols-3">
        <Block title="Təcili (0–7 gün)" items={a.immediate_actions} />
        <Block title="Qısa müddətli (1–3 ay)" items={a.short_term_actions} />
        <Block title="Uzun müddətli" items={a.long_term_actions} />
      </div>
      {iv && (
        <div className="rounded-xl border border-line bg-white p-3">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-[12px] font-bold text-navy">Hesablanmış qənaət imkanı · {iv.ad}</h4>
            <Prov kind="model" />
          </div>
          <table className="tbl num mt-2">
            <thead>
              <tr>
                <th>Ssenari</th>
                <th>Bərpa əmsalı</th>
                <th>Potensial qənaət, kVt·saat</th>
                <th>AZN</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(iv.ssenarilər).map(([k, v]) => (
                <tr key={k}>
                  <td>{k}</td>
                  <td>{num(v.bərpa_əmsalı * 100)}%</td>
                  <td>{num(v.potensial_qənaət_kVt_saat)}</td>
                  <td>{v.potensial_qənaət_AZN === null ? 'tarif daxil edilməyib' : num(v.potensial_qənaət_AZN)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-1.5 text-[11px] text-slate-2">Bərpa əmsalları fərziyyədir; nəticə zəmanət deyil. Çətinlik: {iv.çətinlik} · {iv.komfort}</p>
        </div>
      )}
      {(a.saving_opportunity || a.financial_impact) && (
        <p className="text-[12.5px] leading-relaxed text-slate">
          {a.saving_opportunity && <RichText text={a.saving_opportunity} />} {a.financial_impact && <RichText text={a.financial_impact} />}
        </p>
      )}
      <Block title="Yoxlama addımları" items={a.verification_steps} tone="confirm" />
      {!!a.unsupported_numbers?.length && (
        <Notice tone="warn">Avtomatik yoxlama: bu rəqəmlər təsdiqlənmiş kontekstdə tapılmadı və etibar edilməməlidir — {a.unsupported_numbers.join(', ')}</Notice>
      )}
      {!!a.limitations?.length && <p className="text-[11.5px] text-slate-2">Məhdudiyyətlər: {a.limitations.join(' · ')}</p>}
      <p className="font-mono text-[10.5px] text-slate-2">
        {res.source === 'qwen' ? `Model: ${res.meta?.model ?? ''}${res.meta?.latency_s ? ` · ${res.meta.latency_s} s` : ''}${res.meta?.disk_cached ? ' · əvvəlcədən hazırlanıb' : ''}` : 'Deterministik'}
        {res.generated_at ? ` · ${res.generated_at}` : ''}
      </p>
    </div>
  )
}
