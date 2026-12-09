import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Pause, Play, RotateCcw, SkipForward } from 'lucide-react'
import { SCENARIOS, type ScenarioId } from '../simulation/scenarios'
import { anomalyStarts, jumpDays, jumpTo, jumpToAnomaly, live, play, replayRange, resetLive, setLive, setScenario, stepMinutes, useLive, type Speed } from '../simulation/simulationStore'
import { hhmm, isoDate, num } from './fmt'

const SPEEDS: Speed[] = [1, 10, 60, 600]

/** Power of both control runs over the simulated day so far (and the measured building load during a replay). */
function DayChart() {
  useLive((s) => s.version)
  const view = useLive((s) => s.view)
  const h = live.history
  const tw = live.twin
  if (!tw || h.length < 2) return <div className="h-12" />
  const day = Math.floor(h[0].t / 86400000) * 86400000
  const t0 = Math.min(h[0].t, day + 6 * 3600000)
  const t1 = Math.max(h[h.length - 1].t, t0 + 6 * 3600000)
  const max = Math.max(1, ...h.map((p) => Math.max(p.base, p.opt, p.measured ?? 0))) * 1.1
  const X = (t: number) => ((t - t0) / (t1 - t0)) * 1000
  const Y = (v: number) => 48 - (v / max) * 44
  const path = (k: 'base' | 'opt' | 'measured') =>
    h.filter((p) => p[k] !== null).map((p, i) => `${i ? 'L' : 'M'}${X(p.t).toFixed(1)},${Y(p[k] as number).toFixed(1)}`).join('')
  const hasMeasured = h.some((p) => p.measured !== null)
  return (
    <svg viewBox="0 0 1000 50" preserveAspectRatio="none" className="h-12 w-full" role="img" aria-label="Simulyasiya edilən gün ərzində enerji yükü">
      {hasMeasured && <path d={path('measured')} fill="none" stroke="#142E24" strokeWidth={1.4} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />}
      <path d={path('base')} fill="none" stroke="#A1ABA5" strokeWidth={1.6} vectorEffect="non-scaling-stroke" />
      <path d={path('opt')} fill="none" stroke={view === 'wattson' ? '#176B49' : '#43A578'} strokeWidth={2} vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

export function Timeline() {
  useLive((s) => s.version)
  const playing = useLive((s) => s.playing)
  const speed = useLive((s) => s.speed)
  const scenarioId = useLive((s) => s.scenarioId)
  const tw = live.twin
  const range = replayRange()
  if (!tw) return null
  const t = tw.t
  const day = Math.floor(t / 86400000) * 86400000
  const minutes = Math.round((t - day) / 60000)
  return (
    <div className="live-timeline rounded-[20px] border border-border bg-surface px-3 py-3 shadow-[var(--shadow-ds)] sm:px-4">
      <div className="flex flex-wrap items-center gap-2 sm:gap-3">
        <button
          onClick={() => play(!playing)}
          className="grid size-11 shrink-0 place-items-center rounded-full bg-brand text-white transition-colors hover:bg-brand-hover"
          aria-label={playing ? 'Dayandır' : 'Başlat'}
          title={playing ? 'Dayandır' : 'Başlat'}
        >
          {playing ? <Pause size={18} /> : <Play size={18} className="translate-x-px" />}
        </button>
        <button onClick={() => stepMinutes(15)} className="grid size-9 shrink-0 place-items-center rounded-full border border-border text-body hover:text-heading" aria-label="15 dəqiqə irəli" title="15 dəqiqə irəli">
          <SkipForward size={15} />
        </button>
        <div className="min-w-[64px] text-[22px] font-semibold tracking-[-0.5px] text-heading tabular-nums">{hhmm(t)}</div>
        <div className="flex items-center gap-1" role="group" aria-label="Tarix naviqasiyası">
          <button onClick={() => jumpDays(-1)} className="grid size-9 place-items-center rounded-full border border-border text-body hover:text-heading" aria-label="Əvvəlki gün" title="Əvvəlki gün">
            <ChevronLeft size={15} />
          </button>
          <button onClick={() => jumpDays(1)} className="grid size-9 place-items-center rounded-full border border-border text-body hover:text-heading" aria-label="Növbəti gün" title="Növbəti gün">
            <ChevronRight size={15} />
          </button>
          {scenarioId === 'replay' && anomalyStarts().length > 0 && (
            <>
              <button onClick={() => jumpToAnomaly(-1)} className="inline-flex h-9 items-center gap-0.5 rounded-full border border-border px-2.5 text-[12px] text-body hover:text-heading" title="Əvvəlki anomaliya">
                <ChevronsLeft size={14} /> Anomaliya
              </button>
              <button onClick={() => jumpToAnomaly(1)} className="inline-flex h-9 items-center gap-0.5 rounded-full border border-border px-2.5 text-[12px] text-body hover:text-heading" title="Növbəti anomaliya">
                Anomaliya <ChevronsRight size={14} />
              </button>
            </>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <input
            type="date"
            className="live-input h-9"
            aria-label="Tarix"
            value={isoDate(t)}
            min={range ? isoDate(range.from) : undefined}
            max={range ? isoDate(range.to) : undefined}
            onChange={(e) => {
              const d = Date.parse(e.target.value + 'T00:00:00Z')
              if (Number.isFinite(d)) jumpTo(d + minutes * 60000)
            }}
          />
          <input
            type="time"
            step={900}
            className="live-input h-9"
            aria-label="Saat"
            value={hhmm(t)}
            onChange={(e) => {
              const [hh, mm] = e.target.value.split(':').map(Number)
              if (Number.isFinite(hh) && Number.isFinite(mm)) jumpTo(day + (hh * 60 + mm) * 60000)
            }}
          />
        </div>
        <div className="ds-segmented !shadow-none" role="group" aria-label="Sürət">
          {SPEEDS.map((s) => (
            <button key={s} onClick={() => setLive({ speed: s })} aria-pressed={speed === s} className={`ds-seg !h-8 !px-2.5 tabular-nums ${speed === s ? 'bg-brand text-white' : ''}`}>
              {s}×
            </button>
          ))}
        </div>
        <select
          className="live-scenario-select live-input h-9 min-w-0 flex-1 sm:max-w-[260px]"
          aria-label="Ssenari"
          value={scenarioId}
          onChange={(e) => setScenario(e.target.value as ScenarioId)}
        >
          {SCENARIOS.map((s, i) => (
            <option key={s.id} value={s.id}>
              {i === 0 ? s.title : `${i}. ${s.title}`}
            </option>
          ))}
          {range && <option value="replay">Tarixi məlumat (yüklənmiş dataset)</option>}
        </select>
        <button onClick={resetLive} className="ds-btn ds-btn-secondary ds-btn-sm !px-3" title="Ssenarini başlanğıca qaytar">
          <RotateCcw size={14} /> Sıfırla
        </button>
      </div>
      <div className="relative mt-3">
        <DayChart />
        <input
          type="range"
          min={0}
          max={1439}
          step={15}
          value={minutes}
          aria-label="Günün vaxtı"
          className="live-range absolute inset-x-0 bottom-0 w-full"
          onChange={(e) => jumpTo(day + Number(e.target.value) * 60000)}
        />
        <div className="mt-1 flex justify-between text-[11px] text-muted tabular-nums">
          {[0, 6, 12, 18, 24].map((x) => (
            <span key={x}>{String(x).padStart(2, '0')}:00</span>
          ))}
        </div>
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-muted">
        <span className="flex items-center gap-1.5"><span className="h-0.5 w-4 bg-brand" /> Wattson AI idarəetməsi: {num(tw.opt.totalKw)} kW</span>
        <span className="flex items-center gap-1.5"><span className="h-0.5 w-4 bg-[#A1ABA5]" /> Adi idarəetmə: {num(tw.base.totalKw)} kW</span>
        {tw.measured?.buildingKw != null && (
          <span className="flex items-center gap-1.5"><span className="h-0.5 w-4 border-t border-dashed border-heading" /> Ölçülmüş bina yükü: {num(tw.measured.buildingKw)} kW</span>
        )}
        <span className="ml-auto">Simulyasiya saatı — real vaxt deyil</span>
      </div>
    </div>
  )
}
