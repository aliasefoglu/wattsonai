import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { ChevronDown, Loader2, RefreshCw } from 'lucide-react'
import { api, type Interpretation } from '../lib/api'
import { RichText } from './chat/AnswerView'
import { Mascot } from './chat/Mascot'
import { getState } from '../state/store'

/**
 * The shared AI interpretation of the active analysis: generated once inside the analysis pipeline from the verified
 * results, every sentence number-checked, stored with the run and reused here (no extra model request per page view).
 */
export function InterpretationCard({ analysisId }: { analysisId: string }) {
  const [it, setIt] = useState<Interpretation | null>(null)
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    setIt(null)
    api
      .interpretation(analysisId)
      .then((r) => getState().analysis?.analysis_id === analysisId && setIt(r))
      .catch(() => undefined)
  }, [analysisId])

  const regenerate = async () => {
    setBusy(true)
    try {
      const r = await api.retryInterpretation(analysisId)
      if (getState().analysis?.analysis_id === analysisId) setIt(r)
    } catch {
      /* keep the previous state */
    } finally {
      setBusy(false)
    }
  }

  if (!it) return null
  const c = it.status === 'ok' ? it.content : undefined
  if (!c)
    return (
      <section className="flex flex-wrap items-center gap-4 rounded-[20px] bg-surface p-5 shadow-[var(--shadow-ds)]">
        <Mascot size={44} animated={false} mood={busy ? 'thinking' : 'idle'} track={false} />
        <div className="min-w-0 flex-1">
          <h2 className="text-[16px] font-semibold text-heading">Qənaətçinin şərhi</h2>
          <p className="mt-0.5 text-[14px] text-body">
            {busy ? 'Şərh hazırlanır — lokal model bir neçə dəqiqə çəkə bilər.' : 'Bu analiz üçün süni intellekt şərhi hazır deyil. Analiz nəticələri ondan asılı deyil.'}
          </p>
        </div>
        <button className="ds-btn ds-btn-secondary ds-btn-sm" onClick={regenerate} disabled={busy}>
          {busy ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />} {it.status === 'none' ? 'Şərh hazırla' : 'Yenidən hazırla'}
        </button>
      </section>
    )

  const more: [string, string[]][] = [
    ['Qanunauyğunluqlar', c.patterns],
    ['Əsas tapıntılar', c.findings],
    ['Tövsiyələr', c.recommendations],
    ['Yoxlanılmalıdır', c.cautions],
  ].filter(([, v]) => (v as string[]).length > 0) as [string, string[]][]

  return (
    <section className="rounded-[20px] bg-surface p-6 shadow-[var(--shadow-ds)]" aria-labelledby="ai-title">
      <div className="flex items-start gap-4">
        <Mascot size={52} animated={false} mood="idle" track={false} className="shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h2 id="ai-title" className="text-[20px] font-semibold tracking-[-0.3px] text-heading">
              Qənaətçinin şərhi
            </h2>
            <span className="text-[13px] text-muted">Süni intellekt şərhi · rəqəmlər analizlə yoxlanılıb · səbəblər fərziyyədir</span>
          </div>
          {c.overview && (
            <div className="mt-2 text-[15px] leading-relaxed text-body">
              <RichText text={c.overview} />
            </div>
          )}
          {more.length > 0 && (
            <button className="mt-3 inline-flex items-center gap-1 text-[14px] font-medium text-brand hover:text-brand-hover" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
              {open ? 'Qısalt' : 'Ətraflı şərh'} <ChevronDown size={15} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
            </button>
          )}
        </div>
      </div>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.2 }} className="overflow-hidden">
            <div className="mt-5 grid gap-6 border-t border-border pt-5 md:grid-cols-2">
              {more.map(([title, items]) => (
                <div key={title}>
                  <h3 className="text-[14px] font-semibold text-heading">{title}</h3>
                  <ul className="mt-2 space-y-2">
                    {items.map((t, i) => (
                      <li key={i} className="flex gap-2 text-[14px] leading-relaxed text-body">
                        <span className="mt-[9px] size-1.5 shrink-0 rounded-full bg-[#73A88A]" aria-hidden />
                        <span>
                          <RichText text={t} />
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  )
}
