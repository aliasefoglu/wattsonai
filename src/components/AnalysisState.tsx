import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { motion, useReducedMotion } from 'framer-motion'
import { Loader2, RefreshCw, Square, Upload } from 'lucide-react'
import type { Lifecycle } from '../lib/api'
import { cancelAnalysis, refreshActive, startAnalysis, useApp } from '../state/store'

/** Lightweight line illustration: a building with a rising energy line, in the brand greens. */
function Illustration({ tone = 'brand', pulse = false }: { tone?: 'brand' | 'warn'; pulse?: boolean }) {
  const reduced = useReducedMotion()
  const c = tone === 'warn' ? '#D99A32' : '#176B49'
  return (
    <svg width="132" height="104" viewBox="0 0 132 104" fill="none" aria-hidden>
      <ellipse cx="66" cy="96" rx="52" ry="6" fill="#E8F3EC" />
      <rect x="34" y="22" width="40" height="72" rx="6" fill="#FFFFFF" stroke="#A6C5B2" strokeWidth="2" />
      <rect x="78" y="44" width="22" height="50" rx="5" fill="#FFFFFF" stroke="#A6C5B2" strokeWidth="2" />
      {[0, 1, 2, 3].map((r) =>
        [0, 1].map((k) => <rect key={`${r}${k}`} x={42 + k * 14} y={32 + r * 14} width="10" height="7" rx="2" fill={r === 1 && k === 1 ? c : '#E8F3EC'} />),
      )}
      {[0, 1].map((r) => <rect key={r} x="84" y={54 + r * 14} width="10" height="7" rx="2" fill="#E8F3EC" />)}
      <motion.path
        d="M14 70 L30 62 L44 66 L60 46 L76 52 L96 30 L118 22"
        stroke={c}
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        initial={reduced ? false : { pathLength: 0 }}
        animate={reduced ? undefined : pulse ? { pathLength: [0.2, 1, 0.2] } : { pathLength: 1 }}
        transition={pulse ? { duration: 2.4, repeat: Infinity, ease: 'easeInOut' } : { duration: 1.1, ease: 'easeOut' }}
      />
      <circle cx="118" cy="22" r="4" fill={c} />
    </svg>
  )
}

function Shell({ children, tone, pulse }: { children: ReactNode; tone?: 'brand' | 'warn'; pulse?: boolean }) {
  return (
    <div className="type-home grid min-h-[56vh] place-items-center px-4 py-12">
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.3 }}
        className="flex w-full max-w-[460px] flex-col items-center text-center"
      >
        <Illustration tone={tone} pulse={pulse} />
        {children}
      </motion.div>
    </div>
  )
}

const UploadButton = ({ label = 'Dataset yüklə' }: { label?: string }) => (
  <Link to="/data" className="ds-btn ds-btn-primary mt-7">
    <Upload size={16} /> {label}
  </Link>
)

const PHASE_AZ: Record<string, string> = {
  validating: 'Məlumatlar yoxlanılır',
  analyzing: 'Modellər bu dataset üzərində öyrədilir',
  interpreting: 'Qənaətçi nəticələri şərh edir',
  finalizing: 'Nəticələr dərc olunur',
}

/** What an analytical page shows instead of results, for every lifecycle state other than "completed". */
export function AnalysisStateView({ lc }: { lc: Lifecycle | null }) {
  const backend = useApp((s) => s.backend)
  if (backend === 'down')
    return (
      <Shell tone="warn">
        <h2 className="mt-6 text-[24px] font-semibold tracking-[-0.4px] text-heading">Server əlçatan deyil</h2>
        <p className="mt-2 text-[15px] leading-relaxed text-body">Analiz serveri cavab vermir. Tətbiqi yenidən başladıb səhifəni yeniləyin.</p>
        <button className="ds-btn ds-btn-secondary mt-7" onClick={() => refreshActive()}>
          <RefreshCw size={15} /> Yenidən yoxla
        </button>
      </Shell>
    )
  if (!lc)
    return (
      <div className="grid min-h-[56vh] place-items-center" aria-busy>
        <Loader2 size={22} className="animate-spin text-brand" aria-label="Yüklənir" />
      </div>
    )

  const job = lc.job
  switch (lc.state) {
    case 'validating':
    case 'analyzing':
    case 'interpreting':
    case 'finalizing': {
      const keys = Object.keys(job?.stage_labels ?? {})
      const done = job ? keys.filter((k) => job.stages?.[k]?.status === 'done').length : 0
      return (
        <Shell pulse>
          <h2 className="mt-6 text-[24px] font-semibold tracking-[-0.4px] text-heading">Analiz gedir</h2>
          <p className="mt-2 text-[15px] leading-relaxed text-body">
            {PHASE_AZ[lc.state]}
            {job?.dataset_name ? ` · ${job.dataset_name}` : ''}. Nəticələr tam hazır olanda burada görünəcək.
          </p>
          {keys.length > 0 && (
            <div className="mt-6 w-full max-w-[320px]" role="progressbar" aria-valuemin={0} aria-valuemax={keys.length} aria-valuenow={done}>
              <div className="h-1.5 overflow-hidden rounded-full bg-border">
                <motion.div className="h-full rounded-full bg-brand" animate={{ width: `${(done / keys.length) * 100}%` }} transition={{ duration: 0.4 }} />
              </div>
              <div className="num mt-2 text-[13px] text-muted">
                {done} / {keys.length} mərhələ
              </div>
            </div>
          )}
          <button className="ds-btn ds-btn-secondary ds-btn-sm mt-6" onClick={() => cancelAnalysis()} disabled={job?.cancel_requested}>
            <Square size={13} /> {job?.cancel_requested ? 'Dayandırılır…' : 'Dayandır'}
          </button>
        </Shell>
      )
    }
    case 'ready':
      return (
        <Shell>
          <h2 className="mt-6 text-[24px] font-semibold tracking-[-0.4px] text-heading">Dataset analizə hazırdır</h2>
          <p className="mt-2 text-[15px] leading-relaxed text-body">
            {lc.dataset?.name ? <span className="font-medium text-heading">{lc.dataset.name}</span> : 'Fayl'} yoxlanıldı. Nəticələri görmək üçün analizi başladın.
          </p>
          <button className="ds-btn ds-btn-primary mt-7" onClick={() => lc.dataset && startAnalysis({ dataset_id: lc.dataset.id }).catch(() => refreshActive())}>
            Analizi başlat
          </button>
        </Shell>
      )
    case 'uploaded':
      return (
        <Shell tone="warn">
          <h2 className="mt-6 text-[24px] font-semibold tracking-[-0.4px] text-heading">Sütunları təsdiqləyin</h2>
          <p className="mt-2 text-[15px] leading-relaxed text-body">Faylın sütunları avtomatik tanınmadı. Məlumat mərkəzində uyğunlaşdırmanı tamamlayın.</p>
          <UploadButton label="Məlumat mərkəzinə keç" />
        </Shell>
      )
    case 'failed':
    case 'cancelled': {
      const failed = lc.state === 'failed'
      const ds = job?.dataset_id ?? lc.dataset?.id
      return (
        <Shell tone="warn">
          <h2 className="mt-6 text-[24px] font-semibold tracking-[-0.4px] text-heading">{failed ? 'Analiz tamamlanmadı' : 'Analiz dayandırıldı'}</h2>
          <p className="mt-2 text-[15px] leading-relaxed text-body">
            {failed ? (job?.error && job.error_kind !== 'internal' ? job.error : 'Analiz zamanı xəta baş verdi. Yenidən cəhd edin.') : 'Heç bir nəticə dərc olunmadı.'}
          </p>
          <div className="mt-7 flex flex-wrap justify-center gap-3">
            {ds && !(failed && job?.error_kind === 'data') && (
              <button className="ds-btn ds-btn-primary" onClick={() => startAnalysis({ dataset_id: ds }).catch(() => refreshActive())}>
                <RefreshCw size={15} /> {failed ? 'Yenidən cəhd et' : 'Yenidən başlat'}
              </button>
            )}
            <Link to="/data" className={`ds-btn ${failed && job?.error_kind === 'data' ? 'ds-btn-primary' : 'ds-btn-secondary'}`}>
              <Upload size={16} /> Dataset yüklə
            </Link>
          </div>
        </Shell>
      )
    }
    default:
      return (
        <Shell>
          <h2 className="mt-6 text-[24px] font-semibold tracking-[-0.4px] text-heading">Enerji analizinizi başladın</h2>
          <p className="mt-2 text-[15px] leading-relaxed text-body">Binanızın enerji məlumatlarını yükləyərək nəticələri kəşf edin.</p>
          <UploadButton />
        </Shell>
      )
  }
}

/** Renders its children only when a completed analysis of the current dataset is active. */
export function RequireAnalysis({ children }: { children: ReactNode }) {
  const a = useApp((s) => s.analysis)
  const lc = useApp((s) => s.lifecycle)
  const loading = useApp((s) => s.analysisLoading)
  if (a && lc?.state === 'completed' && lc.analysis?.analysis_id === a.analysis_id) return <>{children}</>
  if (loading && !lc) return <AnalysisStateView lc={null} />
  return <AnalysisStateView lc={lc} />
}

/** The active analysis, but only when it is a completed analysis of the current dataset (else null). */
export function useCompletedAnalysis() {
  const a = useApp((s) => s.analysis)
  const lc = useApp((s) => s.lifecycle)
  return a && lc?.state === 'completed' && lc.analysis?.analysis_id === a.analysis_id ? a : null
}
