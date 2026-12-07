import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { AnimatePresence, motion } from 'framer-motion'
import {
  Activity, ArrowRight, CheckCircle2, ChevronDown, CircleDashed, Leaf, LineChart, Loader2, Maximize2, Moon, ScanLine, SearchCheck, Sun, TrendingUp, Upload, X, XCircle, Zap,
} from 'lucide-react'
import '@fontsource-variable/hanken-grotesk'
import { OfficeTower } from '../tower/OfficeTower'
import { getState as cityState, requestFocus, setPhase, setState as setCity, useApp as useCity, type CityStatus } from '../city/cityState'
import { api, type AnalysisListItem, type Job } from '../lib/api'
import type { Analysis } from '../lib/types'
import { activateAnalysis, isBusy, refreshActive, startAnalysis, useApp } from '../state/store'
import { AnalysisStateView } from '../components/AnalysisState'
import { dateAz, num, pct } from '../lib/format'

const ACCEPT = '.csv,.xlsx,.xls'

/**
 * Waste-map state of the 3D building. No thresholds or severity classes: the building is tinted
 * only by the fact the active analysis reports — excess consumption detected (> 0 kWh) or not.
 * Scene keys: 'critical' = excess detected (red), 'efficient' = none detected (green), 'nodata' = no analysis.
 */
const towerStatus = (a: Analysis | null): CityStatus => (!a ? 'nodata' : a.kpis.excess_kwh > 0 ? 'critical' : 'efficient')

/** Latest analysis per dataset / building, newest first. */
function latestAnalyses(analyses: AnalysisListItem[]) {
  const latest = new Map<string, AnalysisListItem>()
  for (const a of analyses) {
    const key = `${a.fingerprint}|${a.building_id ?? ''}`
    const cur = latest.get(key)
    if (!cur || a.created_at > cur.created_at) latest.set(key, a)
  }
  return [...latest.values()].sort((a, b) => (b.created_at > a.created_at ? 1 : -1))
}

type RunState =
  | { phase: 'idle' }
  | { phase: 'upload'; name: string }
  | { phase: 'run'; name: string; job: Job | null }
  | { phase: 'done'; name: string; analysisId: string }
  | { phase: 'error'; name: string; message: string; mapping?: boolean }

/* ----------------------------------------------------------------------------- 3D panel overlays */

function PanelStatus({ run }: { run: RunState }) {
  const drag = useCity((s) => s.dragState)
  let body: ReactNode
  if (drag === 'target') body = <span className="font-medium text-heading">Buraxın — analiz başlayacaq</span>
  else if (drag === 'canvas') body = <span className="text-brand">Faylı binanın üzərinə gətirin</span>
  else if (run.phase === 'upload' || run.phase === 'run') {
    const stages = run.phase === 'run' && run.job ? Object.values(run.job.stages) : []
    const doneN = stages.filter((s) => s.status === 'done').length
    const share = run.phase === 'upload' ? 0.04 : stages.length ? doneN / stages.length : 0.08
    const cur = run.phase === 'run' && run.job?.current ? run.job.stage_labels[run.job.current] : 'Fayl yüklənir'
    body = (
      <span className="block w-[220px]">
        <span className="flex items-center gap-2 text-heading">
          <Loader2 size={14} className="animate-spin text-brand" /> <span className="truncate">{cur}</span>
        </span>
        <span className="mt-2 block h-1 overflow-hidden rounded-full bg-border">
          <motion.span className="block h-full rounded-full bg-brand" animate={{ width: `${share * 100}%` }} transition={{ duration: 0.5 }} />
        </span>
      </span>
    )
  } else
    body = (
      <span className="flex items-center gap-2">
        <Upload size={14} className="text-brand" /> CSV · XLSX faylını binanın üzərinə atın
      </span>
    )
  return <div className={`rounded-2xl px-3.5 py-2.5 text-[13px] text-body shadow-[var(--shadow-ds)] ${drag === 'target' ? 'bg-[#FDF1E2]' : 'bg-surface/95'}`}>{body}</div>
}

/** Waste-map caption: only the measured/estimated values of the active analysis, no classification. */
function WasteCaption({ analysis }: { analysis: Analysis | null }) {
  return (
    <div className="max-w-[300px] rounded-2xl bg-surface/95 px-3.5 py-2.5 text-[13px] text-body shadow-[var(--shadow-ds)]">
      {analysis ? (
        <span className="flex items-start gap-2">
          <span className="mt-[5px] size-2 shrink-0 rounded-full bg-danger" aria-hidden />
          <span>
            Təxmini artıq istehlak: <span className="num font-medium text-heading">{num(analysis.kpis.excess_kwh)} kVt·saat</span> · ölçülmüş istehlakın{' '}
            {pct(analysis.kpis.waste_share)}-i
          </span>
        </span>
      ) : (
        'Aktiv analiz yoxdur — bina rənglənmir.'
      )}
    </div>
  )
}

function SegButton({ active, onClick, icon, label, disabled }: { active?: boolean; onClick: () => void; icon: ReactNode; label: string; disabled?: boolean }) {
  return (
    <button className="ds-seg" onClick={onClick} aria-pressed={active ?? false} disabled={disabled} title={label}>
      {icon}
      <span className="hidden whitespace-nowrap sm:inline lg:hidden xl:inline">{label}</span>
    </button>
  )
}

/* ----------------------------------------------------------------------------- analysis section */

function RunCard({ run, onClose }: { run: RunState; onClose: () => void }) {
  const navigate = useNavigate()
  const analysis = useApp((s) => s.analysis)
  if (run.phase === 'idle') return null
  const busy = run.phase === 'upload' || run.phase === 'run'
  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 8 }} className="ds-card mb-6" aria-live="polite">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="text-[14px] text-body">{busy ? 'Analiz gedir' : run.phase === 'error' ? 'Analiz alınmadı' : 'Analiz tamamlandı'}</div>
          <div className="ds-h3 truncate" title={run.name}>
            {run.name}
          </div>
        </div>
        {!busy && (
          <button className="grid size-9 shrink-0 place-items-center rounded-full text-muted hover:bg-page hover:text-heading" onClick={onClose} aria-label="Bağla">
            <X size={16} />
          </button>
        )}
      </div>
      {run.phase === 'upload' && (
        <div className="mt-4 flex items-center gap-2 text-[14px] text-body">
          <Loader2 size={15} className="animate-spin text-brand" /> Fayl yüklənir və sxem yoxlanılır…
        </div>
      )}
      {run.phase === 'run' && (
        <ol className="mt-4 grid gap-x-6 gap-y-2 text-[14px] sm:grid-cols-2 lg:grid-cols-4">
          {run.job
            ? Object.entries(run.job.stage_labels).map(([key, label]) => {
                const st = run.job!.stages[key]?.status
                return (
                  <li key={key} className={`flex items-center gap-2 ${st === 'pending' ? 'text-muted' : 'text-heading'}`}>
                    {st === 'done' ? <CheckCircle2 size={15} className="shrink-0 text-brand" /> : st === 'running' ? <Loader2 size={15} className="shrink-0 animate-spin text-brand" /> : <CircleDashed size={15} className="shrink-0" />}
                    {label}
                  </li>
                )
              })
            : 'Növbəyə alınır…'}
        </ol>
      )}
      {run.phase === 'done' && analysis && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-4">
          <p className="ds-body">
            <span className="font-medium text-heading">{num(analysis.kpis.events_selected)}</span> tapıntı, təxmini artıq istehlak{' '}
            <span className="num font-medium text-danger">{num(analysis.kpis.excess_kwh)} kVt·saat</span> ({pct(analysis.kpis.waste_share)}).
          </p>
          <div className="flex gap-2">
            <button className="ds-btn ds-btn-primary" onClick={() => navigate('/dashboard')}>
              Nəticələr <ArrowRight size={16} />
            </button>
            <button className="ds-btn ds-btn-secondary" onClick={() => navigate('/waste')}>
              İsraf dövrləri
            </button>
          </div>
        </div>
      )}
      {run.phase === 'error' && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-4">
          <p className="flex items-start gap-2 text-[14px] text-danger">
            <XCircle size={16} className="mt-0.5 shrink-0" /> {run.message}
          </p>
          {run.mapping && (
            <Link to="/data" className="ds-btn ds-btn-secondary">
              Sütunları əl ilə uyğunlaşdır
            </Link>
          )}
        </div>
      )}
    </motion.div>
  )
}

function Tile({ icon, label, value, unit, note, tone, className = '', children }: {
  icon: ReactNode; label: string; value: string; unit?: string; note?: ReactNode; tone?: 'danger' | 'brand'; className?: string; children?: ReactNode
}) {
  const valueColor = tone === 'danger' ? 'text-danger' : tone === 'brand' ? 'text-brand' : 'text-heading'
  return (
    <div className={`flex flex-col rounded-[20px] p-6 ${tone === 'brand' ? 'bg-brand-soft' : 'bg-page'} ${className}`}>
      <div className="flex items-center gap-2 text-[14px] font-medium text-body">
        {icon}
        {label}
      </div>
      <div className="mt-5 flex flex-wrap items-baseline gap-x-2">
        <span className={`ds-metric text-[32px] ${valueColor}`}>{value}</span>
        {unit && <span className="text-[14px] text-body">{unit}</span>}
      </div>
      {note && <div className="mt-1.5 text-[14px] leading-relaxed text-body">{note}</div>}
      {children}
    </div>
  )
}

function DatasetDetails({ analysis }: { analysis: Analysis }) {
  const rows: [string, ReactNode][] = [
    ['Fayl', analysis.dataset_name],
    ['Dövr', `${dateAz(analysis.dataset_period.start.slice(0, 10))} — ${dateAz(analysis.dataset_period.end.slice(0, 10))}`],
    ['Status', 'Aktiv analiz · tarixi məlumat (canlı sensor deyil)'],
    ['Analiz yaradılıb', analysis.created_at.slice(0, 16).replace('T', ' ')],
    ['Analiz ID', analysis.analysis_id],
    ['Model versiyası', analysis.model_version],
  ]
  return (
    <dl className="grid gap-x-8 gap-y-4 rounded-[20px] bg-page p-6 sm:grid-cols-2 lg:grid-cols-3">
      {rows.map(([k, v]) => (
        <div key={k} className="min-w-0">
          <dt className="text-[13px] text-muted">{k}</dt>
          <dd className="mt-0.5 truncate text-[14px] text-heading" title={typeof v === 'string' ? v : undefined}>
            {v}
          </dd>
        </div>
      ))}
    </dl>
  )
}

function EnergyOverview({ analysis }: { analysis: Analysis }) {
  const [open, setOpen] = useState(false)
  const k = analysis.kpis
  const base = analysis.savings.scenarios.base
  const share = Math.min(Math.max(k.waste_share ?? 0, 0), 1)
  return (
    <div className="ds-card">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="ds-h2">Binanızın enerji mənzərəsi</h2>
          <p className="mt-1.5 text-[15px] text-body">
            {dateAz(analysis.dataset_period.start.slice(0, 10))} — {dateAz(analysis.dataset_period.end.slice(0, 10))} dövrünün tarixi məlumatları üzrə
          </p>
        </div>
        <Link to="/dashboard" className="ds-btn ds-btn-primary">
          İdarəetmə paneli <ArrowRight size={16} />
        </Link>
      </div>

      <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1.15fr]">
        <Tile icon={<Activity size={16} strokeWidth={1.75} className="text-muted" />} label="Ölçülmüş istehlak" value={num(k.total_kwh)} unit="kVt·saat" note="Sayğacın qeydə aldığı faktiki istehlak" />
        <Tile icon={<LineChart size={16} strokeWidth={1.75} className="text-muted" />} label="Gözlənilən istehlak" value={num(k.expected_kwh)} unit="kVt·saat" note="Modelin hava, təqvim və insan sayına görə proqnozu" />
        <Tile
          icon={<Leaf size={16} strokeWidth={1.75} className="text-brand" />}
          label="Qənaət potensialı"
          value={base ? num(base.total_annual_kwh) : '—'}
          unit={base ? 'kVt·saat / il' : undefined}
          note="Əsas ssenari üzrə təxmini illik qənaət"
          tone="brand"
          className="sm:col-span-2 lg:col-span-1 lg:row-span-2"
        >
          <p className="mt-auto pt-6 text-[14px] leading-relaxed text-body">Qənaət potensialı modelləşdirilmiş qiymətləndirmədir, zəmanət deyil.</p>
        </Tile>
        <Tile
          icon={<TrendingUp size={16} strokeWidth={1.75} className="text-danger" />}
          label="Təxmini artıq istehlak"
          value={num(k.excess_kwh)}
          unit="kVt·saat"
          note={<>Seçilmiş tapıntılar üzrə cəm · ölçülmüş istehlakın {pct(k.waste_share)}-i</>}
          tone="danger"
          className="sm:col-span-2"
        >
          <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-border" role="img" aria-label={`Ölçülmüş istehlakın ${pct(k.waste_share)}-i`}>
            <div className="h-full rounded-full bg-danger" style={{ width: `${share * 100}%` }} />
          </div>
        </Tile>
      </div>

      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[15px] text-body">
          <span className="flex items-center gap-2">
            <SearchCheck size={16} strokeWidth={1.75} className="text-brand" />
            <span>
              <span className="num font-medium text-heading">{num(k.events_selected)}</span> seçilmiş tapıntı
            </span>
          </span>
          <Link to="/waste" className="inline-flex items-center gap-1 font-medium text-brand hover:text-brand-hover">
            İsraf dövrlərinə bax <ArrowRight size={15} />
          </Link>
        </div>
        <button
          className="inline-flex h-10 items-center gap-1.5 rounded-full px-4 text-[14px] font-medium text-body transition-colors hover:bg-page hover:text-heading"
          aria-expanded={open}
          aria-controls="dataset-details"
          onClick={() => setOpen((v) => !v)}
        >
          Dataset məlumatları <ChevronDown size={16} className={`transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />
        </button>
      </div>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            id="dataset-details"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="overflow-hidden"
          >
            <div className="pt-4">
              <DatasetDetails analysis={analysis} />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

function OtherAnalyses({ items, activeId }: { items: AnalysisListItem[]; activeId: string | null }) {
  const navigate = useNavigate()
  const others = items.filter((a) => a.analysis_id !== activeId).slice(0, 6)
  if (!others.length) return null
  const open = async (a: AnalysisListItem) => {
    await activateAnalysis(a.analysis_id)
    navigate('/dashboard')
  }
  return (
    <div className="mt-6 flex flex-wrap items-center gap-2">
      <span className="mr-1 text-[14px] text-body">Əvvəlki analizlər:</span>
      {others.map((a) => (
        <button
          key={a.analysis_id}
          onClick={() => open(a)}
          className="inline-flex h-9 max-w-[280px] items-center rounded-full bg-surface px-4 text-[14px] text-body shadow-[var(--shadow-ds)] transition-colors hover:text-heading"
          title={`${a.dataset_name} · ${a.period.start.slice(0, 10)} — ${a.period.end.slice(0, 10)} · artıq istehlak ${num(a.kpis.excess_kwh)} kVt·saat (${pct(a.kpis.waste_share)})`}
        >
          <span className="truncate">{a.building_id ? `Bina ${a.building_id}` : a.dataset_name}</span>
        </button>
      ))}
    </div>
  )
}

/* ----------------------------------------------------------------------------- page */

export default function Home() {
  const analysis = useApp((s) => s.analysis)
  const backend = useApp((s) => s.backend)
  const reduced = useApp((s) => s.reducedMotion)
  const night = useCity((s) => s.night)
  const energyFlow = useCity((s) => s.energyFlow)
  const diagnostics = useCity((s) => s.diagnostics)
  const [toast, setToast] = useState<string | null>(null)
  const [run, setRun] = useState<RunState>({ phase: 'idle' })
  const [analyses, setAnalyses] = useState<AnalysisListItem[]>([])
  const input = useRef<HTMLInputElement>(null)
  const lifecycle = useApp((s) => s.lifecycle)
  const busy = run.phase === 'upload' || run.phase === 'run' || isBusy(lifecycle)

  const loadAnalyses = useCallback(async () => {
    try {
      setAnalyses((await api.datasets()).analyses)
    } catch {
      setAnalyses([])
    }
  }, [])

  useEffect(() => {
    loadAnalyses()
  }, [loadAnalyses, analysis?.analysis_id])

  const latest = useMemo(() => latestAnalyses(analyses), [analyses])
  const status = towerStatus(analysis)

  useEffect(() => {
    setCity({ status: { tower: status }, analysisDone: !!analysis, reducedMotion: reduced })
  }, [status, analysis, reduced])

  useEffect(() => {
    if (cityState().sequence === 'done') setPhase('idle')
    return () => setCity({ selectedBuilding: null, dragState: 'none' })
  }, [])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 4500)
    return () => clearTimeout(t)
  }, [toast])

  const openPicker = useCallback(() => input.current?.click(), [])

  /** Real pipeline: upload → validated schema → analysis job (stage progress drives the 3D animation). */
  const handleFile = useCallback(
    async (file: File) => {
      const ext = file.name.toLowerCase().slice(file.name.lastIndexOf('.'))
      if (!['.csv', '.xlsx', '.xls'].includes(ext)) {
        setToast('Yalnız .csv, .xlsx və .xls faylları qəbul olunur.')
        return
      }
      setCity({ selectedBuilding: null, diagnostics: false, hasFile: true })
      requestFocus('center')
      setPhase('focus')
      setRun({ phase: 'upload', name: file.name })
      try {
        const meta = await api.upload(file, 'energy')
        if (!meta.ok) {
          setPhase('idle')
          setRun({ phase: 'error', name: file.name, message: meta.preview?.error ?? 'Sütunlar avtomatik müəyyən edilmədi.', mapping: true })
          return
        }
        setPhase('ingest')
        const { job_id } = await startAnalysis({ dataset_id: meta.id, building_id: meta.preview?.buildings?.[0]?.id ?? null })
        setRun({ phase: 'run', name: file.name, job: null })
        let coreShown = false
        for (;;) {
          const j = await api.job(job_id)
          setRun({ phase: 'run', name: file.name, job: j })
          if (!coreShown && (j.stages.baseline?.status === 'running' || j.stages.baseline?.status === 'done')) {
            coreShown = true
            setPhase('core')
          }
          if (j.status === 'error') throw new Error(j.error || 'Analiz xətası')
          if (j.status === 'cancelled') throw new Error('Analiz dayandırıldı; heç bir nəticə dərc olunmadı.')
          if (j.status === 'done') {
            await refreshActive()
            await loadAnalyses()
            setPhase('distribute')
            await new Promise((r) => setTimeout(r, reduced ? 0 : 1400))
            setPhase('scan')
            setCity({ diagnostics: true })
            await new Promise((r) => setTimeout(r, reduced ? 0 : 1600))
            setPhase('done')
            setRun({ phase: 'done', name: file.name, analysisId: j.analysis_id! })
            return
          }
          await new Promise((r) => setTimeout(r, 500))
        }
      } catch (e) {
        setPhase('idle')
        setCity({ hasFile: false })
        setRun({ phase: 'error', name: file.name, message: (e as Error).message })
        refreshActive()
      }
    },
    [loadAnalyses, reduced],
  )

  return (
    <div className="type-home pb-28">
      {/* ── hero ─────────────────────────────────────────────────────────── */}
      <section className="ds-container pt-10 sm:pt-16" aria-labelledby="hero-title">
        <div className="grid items-center gap-10 lg:grid-cols-[minmax(0,42fr)_minmax(0,58fr)]">
          <div className="min-w-0">
            <h1 id="hero-title" className="ds-h1 hero-title">
              Enerjini anla,
              <br />
              <span className="text-brand">israfı azalt.</span>
            </h1>
            <p className="ds-body mt-6 max-w-[440px] text-[17px]">
              Binanızın enerji sərfiyyatını analiz edin, israfı aşkarlayın və qənaət imkanlarını müəyyənləşdirin.
            </p>
            <div className="mt-10 flex flex-wrap items-center gap-3">
              <button className="ds-btn ds-btn-primary" onClick={openPicker} disabled={busy || backend === 'down'}>
                <Upload size={16} /> Analizə başla
              </button>
              <Link to="/dashboard" className="ds-btn ds-btn-secondary">
                Nəticələrə bax <ArrowRight size={16} />
              </Link>
            </div>
            {backend === 'down' && (
              <p className="mt-4 max-w-[440px] rounded-2xl bg-[#FCECEC] px-4 py-3 text-[14px] text-danger">
                Analitik server əlçatan deyil. <code className="font-medium">start.ps1</code> ilə backend-i işə salın.
              </p>
            )}
          </div>

          <div className="min-w-0">
            <div className="relative h-[clamp(360px,48vw,600px)] overflow-hidden rounded-[20px] border border-border bg-[#EAEFEB] shadow-[var(--shadow-ds)]">
              <OfficeTower
                onActivate={() => !busy && openPicker()}
                onFileDropped={handleFile}
                onDropMiss={() => setToast('Faylı binanın üzərinə atın.')}
              >
                <div className="absolute top-4 left-4 max-sm:hidden">
                  <PanelStatus run={run} />
                </div>
                <AnimatePresence>
                  {diagnostics && (
                    <motion.div initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 4 }} className="absolute bottom-4 left-4">
                      <WasteCaption analysis={analysis} />
                    </motion.div>
                  )}
                </AnimatePresence>
              </OfficeTower>
            </div>
            <div className="mt-4 flex justify-center">
              <div role="toolbar" aria-label="3D görünüş idarəetməsi" className="ds-segmented max-w-full overflow-x-auto">
                <SegButton active={!night} onClick={() => setCity({ night: false })} icon={<Sun size={16} strokeWidth={1.75} />} label="Gündüz" />
                <SegButton active={night} onClick={() => setCity({ night: true })} icon={<Moon size={16} strokeWidth={1.75} />} label="Gecə" />
                <span className="ds-divider" />
                <SegButton active={energyFlow} onClick={() => setCity({ energyFlow: !energyFlow })} icon={<Zap size={16} strokeWidth={1.75} />} label="Enerji axını" />
                <SegButton active={diagnostics} onClick={() => setCity({ diagnostics: !diagnostics, selectedBuilding: null })} icon={<ScanLine size={16} strokeWidth={1.75} />} label="İsraf xəritəsi" disabled={busy} />
                <span className="ds-divider" />
                <SegButton onClick={openPicker} icon={<Upload size={16} strokeWidth={1.75} />} label="Yüklə" disabled={busy} />
                <SegButton onClick={() => requestFocus('overview')} icon={<Maximize2 size={16} strokeWidth={1.75} />} label="Ümumi görünüş" />
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ── Wattson Live (flagship) ───────────────────────────────────────── */}
      <section className="ds-container mt-16" aria-label="Wattson Live">
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-[24px] border border-[#CFE3D7] bg-[#EEF5F0] px-6 py-6 sm:px-8">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-[13px] font-medium text-brand">
              <span className="relative flex size-2" aria-hidden>
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-brand opacity-50 motion-reduce:animate-none" />
                <span className="relative inline-flex size-2 rounded-full bg-brand" />
              </span>
              Wattson Live
            </div>
            <h2 className="ds-h2 mt-1">Binanı canlı idarə et</h2>
            <p className="ds-body mt-1.5 max-w-[620px]">Binanızın enerji vəziyyətini izləyin, AI qərarlarını yoxlayın və optimallaşdırmanı simulyasiya edin.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link to="/live" className="group ds-btn ds-btn-primary">
              Binanı canlı idarə et <ArrowRight size={16} className="transition group-hover:translate-x-0.5" />
            </Link>
            <Link to="/live?mode=explore" className="ds-btn ds-btn-secondary">
              Binanı kəşf et
            </Link>
          </div>
        </div>
      </section>

      {/* ── active analysis ──────────────────────────────────────────────── */}
      <section className="ds-container mt-16" aria-label="Aktiv analizin göstəriciləri">
        <AnimatePresence>{run.phase !== 'idle' && <RunCard run={run} onClose={() => setRun({ phase: 'idle' })} />}</AnimatePresence>

        {analysis ? (
          <EnergyOverview analysis={analysis} />
        ) : run.phase === 'idle' && lifecycle && lifecycle.state !== 'no_dataset' && backend !== 'down' ? (
          <div className="ds-card">
            <AnalysisStateView lc={lifecycle} />
          </div>
        ) : (
          <div className="ds-card flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="ds-h2">Enerji analizinizi başladın</h2>
              <p className="ds-body mt-1.5">Binanızın enerji məlumatlarını yükləyərək nəticələri kəşf edin.</p>
            </div>
            <button className="ds-btn ds-btn-primary" onClick={openPicker} disabled={busy || backend === 'down'}>
              <Upload size={16} /> Dataset yüklə
            </button>
          </div>
        )}
        <OtherAnalyses items={latest} activeId={analysis?.analysis_id ?? null} />
      </section>

      <input
        ref={input}
        type="file"
        accept={ACCEPT}
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) handleFile(f)
          e.target.value = ''
        }}
      />

      <AnimatePresence>
        {toast && (
          <motion.div
            role="status"
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            className="fixed top-[108px] left-1/2 z-40 -translate-x-1/2 rounded-full bg-heading px-5 py-2.5 text-[14px] font-medium text-white shadow-[var(--shadow-pop)]"
          >
            {toast}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
