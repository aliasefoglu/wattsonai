import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Activity, AlertTriangle, CloudSun, Database, Info, Maximize2, PanelLeftClose, PanelLeftOpen, RotateCcw, SmilePlus, Users, Zap } from 'lucide-react'
import { ensureTimeseries, useApp } from '../../state/store'
import { buildModel, DEFAULT_BUILDING } from './simulation/building'
import { SEASON_AZ } from './simulation/controlPolicy'
import { scenarioById, type ScenarioId } from './simulation/scenarios'
import { initLive, jumpToFinding, live, liveMode, openReplayAt, play, resetCamera, selectFloor, selectRoom, setLive, setReplayDetections, setScenario, stopClock, useLive } from './simulation/simulationStore'
import { alertsApi } from '../../lib/alertsApi'
import { refreshAlerts } from '../../state/store'
import { LEGENDS } from './scene/colors'
import { ControlsPanel } from './components/ControlsPanel'
import { Inspector } from './components/Inspector'
import { Timeline } from './components/Timeline'
import { ComparisonPanel, DecisionFeed } from './components/Insights'
import { dateLong, num, weekday } from './components/fmt'
import { Spinner } from '../../components/ui'
import { enterExplore, setUi as setExploreUi, useExplore } from './explore/exploreStore'
import { ControlCenter, DeviceList } from './components/Controls'
import { gotoDevice, showDeviceIn3D } from './explore/navigate'
import { CATEGORY_LABEL, getDevice, type DeviceCategory } from './simulation/devices'

/** Building control: searchable device registry and the control centre, below the 3D workspace. */
function ControlSection({ m, cat, nonce }: { m: ReturnType<typeof buildModel>; cat: DeviceCategory | 'all'; nonce: number }) {
  const [tab, setTab] = useState<'devices' | 'center'>('devices')
  useEffect(() => {
    if (nonce) setTab('devices')
  }, [nonce])
  return (
    <section id="live-control" className="scroll-mt-24 rounded-[20px] border border-border bg-surface p-4 shadow-[var(--shadow-ds)]" aria-label="Binanın idarəetməsi">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-[16px] font-semibold text-heading">Binanın idarəetməsi</h2>
          <p className="text-[12px] text-muted">Vahid cihaz reyestri · siyahı, 3D model və gəzinti eyni ID-lərdən istifadə edir · dəyişikliklər yalnız simulyasiyaya tətbiq olunur</p>
        </div>
        <div className="flex gap-1 rounded-full bg-page p-1">
          {([['devices', 'Avadanlıqlar'], ['center', 'İdarəetmə mərkəzi']] as const).map(([k, l]) => (
            <button key={k} onClick={() => setTab(k)} className={`h-8 rounded-full px-3 text-[12.5px] font-medium ${tab === k ? 'bg-brand text-white' : 'text-heading hover:bg-surface'}`}>{l}</button>
          ))}
        </div>
      </div>
      {tab === 'devices' ? <DeviceList key={`${cat}-${nonce}`} m={m} initialCategory={cat} onPick={(id) => showDeviceIn3D(m, id)} /> : <ControlCenter m={m} onPick={(id) => showDeviceIn3D(m, id)} />}
    </section>
  )
}

const LiveBuildingScene = lazy(() => import('./scene/BuildingScene'))
const ExploreView = lazy(() => import('./explore/ExploreView'))

function hasWebGL() {
  try {
    const c = document.createElement('canvas')
    return !!(c.getContext('webgl2') || c.getContext('webgl'))
  } catch {
    return false
  }
}

const SCENARIO_IDS: ScenarioId[] = ['normal', 'meeting', 'holiday', 'chiller', 'afterhours', 'conflict', 'replay']

function Metric({ icon: Icon, label, value, unit, sub, tone }: { icon: typeof Users; label: string; value: string; unit?: string; sub?: React.ReactNode; tone?: 'danger' | 'brand' }) {
  return (
    <div className="rounded-[20px] border border-border bg-surface px-4 py-3.5 shadow-[var(--shadow-ds)]">
      <div className="flex items-center gap-2 text-[12.5px] text-body">
        <Icon size={15} strokeWidth={1.8} className={tone === 'danger' ? 'text-danger' : 'text-brand'} aria-hidden /> {label}
      </div>
      <div className="mt-1 flex items-baseline gap-1">
        <span className={`text-[26px] leading-none font-semibold tracking-[-0.6px] tabular-nums ${tone === 'danger' ? 'text-danger' : 'text-heading'}`}>{value}</span>
        {unit && <span className="text-[13px] text-body">{unit}</span>}
      </div>
      {sub && <div className="mt-1 truncate text-[11.5px] text-muted">{sub}</div>}
    </div>
  )
}

function LiveMetrics() {
  useLive((s) => s.version)
  const view = useLive((s) => s.view)
  const tw = live.twin
  if (!tw) return null
  const e = tw.engine(view)
  let problems = 0
  let occRooms = 0
  let okRooms = 0
  for (let i = 0; i < e.n; i++) {
    if (e.waste[i] > 0.05 || e.comfort[i] === 0) problems++
    if (e.comfort[i] !== -1) {
      occRooms++
      if (e.comfort[i] === 1) okRooms++
    }
  }
  let eqWarn = 0
  for (let k = 0; k < e.eqStatus.length; k++) if (e.eqStatus[k] === 1 || e.eqStatus[k] === 2) eqWarn++
  const other = tw.engine(view === 'wattson' ? 'baseline' : 'wattson')
  const m = tw.measured
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Metric icon={Users} label="İnsan sayı" value={num(tw.occTotal, 0)} unit="nəfər" sub={m?.occupancy != null ? `Ölçülmüş (bina): ${num(m.occupancy, 0)} · otaqlara bölgü modeldir` : 'Model — sensor məlumatı deyil'} />
      <Metric icon={Zap} label="Enerji yükü" value={num(e.totalKw)} unit="kW" sub={m?.buildingKw != null ? `Ölçülmüş bina yükü: ${num(m.buildingKw)} kW` : `${view === 'wattson' ? 'Adi idarəetmə' : 'Wattson AI'}: ${num(other.totalKw)} kW · simulyasiya`} />
      <Metric icon={AlertTriangle} label="Aktiv problem" value={String(problems + eqWarn)} tone={problems + eqWarn > 0 ? 'danger' : undefined} sub={`${problems} otaq · ${eqWarn} avadanlıq`} />
      <Metric icon={SmilePlus} label="Komfort" value={occRooms ? num((okRooms / occRooms) * 100, 0) : '—'} unit={occRooms ? '%' : undefined} sub={occRooms ? `${occRooms} istifadədə olan otaqdan ${okRooms}-i komfort aralığında` : 'İstifadədə olan otaq yoxdur'} />
    </div>
  )
}

function LiveHeader({ datasetName }: { datasetName: string | null }) {
  useLive((s) => s.version)
  const playing = useLive((s) => s.playing)
  const scenarioId = useLive((s) => s.scenarioId)
  const tw = live.twin
  const isReplay = scenarioId === 'replay'
  return (
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <div className="flex items-center gap-2 text-[13px] font-medium text-brand">
          <span className="relative flex size-2.5">
            {playing && <span className="absolute inline-flex size-full animate-ping rounded-full bg-brand opacity-60" />}
            <span className="relative inline-flex size-2.5 rounded-full bg-brand" />
          </span>
          Wattson Live
        </div>
        <h1 className="mt-1 text-[28px] leading-tight font-semibold tracking-[-0.8px] text-heading sm:text-[32px]">Binanın ağıllı idarəetmə mərkəzi</h1>
        {tw && (
          <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13.5px] text-body">
            <span>{dateLong(tw.t)}, {weekday(tw.t)}</span>
            <span aria-hidden>·</span>
            <span className="flex items-center gap-1"><CloudSun size={14} /> Bayırda {num(tw.outdoor)}°C · {SEASON_AZ[tw.season ?? 'transition']}</span>
            <span aria-hidden>·</span>
            <span className={tw.day.type === 'holiday' ? 'font-medium text-[#9A6A1F]' : ''}>{tw.day.label}</span>
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium ${playing ? 'bg-brand-soft text-brand' : 'bg-page text-body'}`}>
          <Activity size={14} /> {playing ? 'Simulyasiya aktiv' : 'Simulyasiya dayandırılıb'}
        </span>
        <ModeBadge />
        <span className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border bg-surface px-3 text-[12.5px] text-body" title={isReplay ? 'Bina səviyyəli ölçülmüş məlumat; otaq səviyyəsi modelləşdirilir' : 'Real analiz nəticəsi deyil'}>
          <Database size={14} /> {isReplay && datasetName ? `Tarixi məlumat: ${datasetName}` : 'Nümunə simulyasiya'}
        </span>
      </div>
    </header>
  )
}

const MODE_INFO = {
  historical: { k: 'A', label: 'Tarixi müşahidə', hint: 'Yüklənmiş datasetin ölçülmüş məlumatı dəyişdirilmədən təkrarlanır', cls: 'bg-brand-soft text-brand' },
  alternative: { k: 'B', label: 'Alternativ idarəetmə simulyasiyası', hint: 'Tarixi şəraitdən başlayan hipotetik müdaxilə — ölçülmüş məlumat dəyişmir', cls: 'bg-[#EAF2F8] text-[#24506F]' },
  demo: { k: 'C', label: 'Demo simulyasiya', hint: 'Sintetik ssenari — ölçülmüş nəticələrlə qarışdırılmır', cls: 'bg-warning-soft text-[#9A6A1F]' },
} as const

function ModeBadge() {
  useLive((s) => s.version)
  const m = MODE_INFO[liveMode(live.state)]
  return (
    <span className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium ${m.cls}`} title={m.hint}>
      <b className="font-semibold">{m.k}</b> {m.label}
    </span>
  )
}

/** Historical replay -> notification centre (and the administrator's e-mail) when the replay clock reaches the
 * moment the causal detector would have flagged an official finding. Demo scenarios raise labelled synthetic alerts. */
function AlertWatcher({ analysisId }: { analysisId: string | null }) {
  useLive((s) => s.version)
  const scenarioId = useLive((s) => s.scenarioId)
  const playing = useLive((s) => s.playing)
  const ready = useLive((s) => s.ready)
  const [note, setNote] = useState<string | null>(null)
  // causal detection moments of the official findings
  useEffect(() => {
    if (!analysisId || !ready) return
    let on = true
    alertsApi
      .detections(analysisId)
      .then((r) => {
        if (!on) return
        const list = Object.entries(r.detections)
          .filter(([, d]) => d.detected && d.detected_at)
          .map(([eid, d]) => ({ eid, at: Date.parse(d.detected_at!.slice(0, 16) + ':00Z') }))
        setReplayDetections(list, (eid) => {
          alertsApi
            .replay(analysisId, eid)
            .then((x) => {
              if (x.created) setNote(`Simulyasiya xəbərdarlığı: ${eid} — kauzal aşkarlama ${x.detection.detected_on ?? ''}`)
              void refreshAlerts()
            })
            .catch(() => null)
        })
      })
      .catch(() => null)
    return () => {
      on = false
    }
  }, [analysisId, ready])
  // synthetic demo scenarios: one labelled alert per scenario and simulated day when a problem appears
  const sent = useState(() => new Set<string>())[0]
  const tw = live.twin
  useEffect(() => {
    if (!tw || !playing || scenarioId === 'replay' || scenarioId === 'normal') return
    const e = tw.engine('baseline')
    let rooms = 0
    let kw = 0
    const ids: string[] = []
    for (let i = 0; i < e.n; i++) {
      if (e.waste[i] > 0.05) {
        rooms++
        kw += e.waste[i]
        if (ids.length < 5 && live.model) ids.push(live.model.rooms[i].id)
      }
    }
    let eq = 0
    for (let k = 0; k < e.eqStatus.length; k++) if (e.eqStatus[k] === 2) eq++
    if (rooms === 0 && eq === 0) return
    const day = new Date(tw.t).toISOString().slice(0, 10)
    const key = `${scenarioId}|${day}`
    if (sent.has(key)) return
    sent.add(key)
    const scen = scenarioId === 'meeting' ? 'meeting' : scenarioId
    if (!['holiday', 'chiller', 'afterhours', 'conflict', 'meeting'].includes(scen)) return
    alertsApi
      .simulation({ scenario: scen, sim_time: new Date(tw.t).toISOString().slice(0, 16), room_ids: ids, detail: `${rooms} otaqda modelləşdirilmiş israf (≈${kw.toFixed(1)} kW), ${eq} avadanlıqda kritik vəziyyət — nümunə simulyasiya, real ölçmə deyil.` })
      .then((x) => {
        if (x.created) setNote(`Simulyasiya xəbərdarlığı yaradıldı: ${x.alert.title}`)
        void refreshAlerts()
      })
      .catch(() => null)
  })
  useEffect(() => {
    if (!note) return
    const t = window.setTimeout(() => setNote(null), 7000)
    return () => window.clearTimeout(t)
  }, [note])
  if (!note) return null
  return (
    <div role="status" className="fixed right-4 bottom-4 z-[60] max-w-[360px] rounded-[14px] border border-border bg-surface px-4 py-3 text-[12.5px] text-heading shadow-[var(--shadow-pop)]">
      {note}
    </div>
  )
}

function ScenarioBar() {
  const scenarioId = useLive((s) => s.scenarioId)
  const playing = useLive((s) => s.playing)
  const finding = useLive((s) => s.replayFinding)
  const sc = scenarioId === 'replay' ? null : scenarioById(scenarioId)
  const ev = finding ? live.analysis?.events.find((e) => e.eid === finding) : null
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[16px] border border-border bg-surface px-4 py-2.5 text-[13px]">
      <span className="flex-1 font-semibold text-heading sm:flex-none">{sc ? sc.title : 'Tarixi məlumatın təkrarı'}</span>
      <span className="order-3 min-w-0 basis-full text-body sm:order-none sm:basis-0 sm:flex-1">
        {sc
          ? sc.description
          : ev
            ? `${ev.eid}: ${ev.start.slice(0, 10)} — ${ev.end.slice(0, 10)}, ${ev.daypart} — ölçülmüş artıq istehlak ${num(ev.excess_kwh, 0)} kVt·saat. Otaq və avadanlıq səviyyəsi təmsili ssenaridir.`
            : 'Hava, insan sayı və bina yükü yüklənmiş datasetdən oxunur (ölçülmüş); otaqlar üzrə bölgü modelləşdirilir. Retrospektiv təkrar: qərarlar yalnız keçmiş və cari saatlardan istifadə edir.'}
      </span>
      {!playing && (
        <button onClick={() => play(true)} className="ds-btn ds-btn-primary ds-btn-sm !h-8 !px-3">Simulyasiyanı başlat</button>
      )}
    </div>
  )
}

function SceneOverlay({ fallbackNote }: { fallbackNote: boolean }) {
  const layer = useLive((s) => s.layer)
  const compare = useLive((s) => s.compare)
  const [fs, setFs] = useState(false)
  useEffect(() => {
    const h = () => setFs(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', h)
    return () => document.removeEventListener('fullscreenchange', h)
  }, [])
  return (
    <>
      <div className="pointer-events-none absolute inset-x-3 top-3 flex items-start justify-between gap-2">
        <div className="ds-segmented pointer-events-auto !p-1 !shadow-sm" role="group" aria-label="İdarəetmə rejimi">
          {(['baseline', 'wattson'] as const).map((k) => (
            <button
              key={k}
              onClick={() => setLive({ view: k, compare: k })}
              aria-pressed={(compare === 'compare' ? 'wattson' : compare) === k}
              className={`ds-seg !h-7 !px-2.5 !text-[12px] ${(compare === 'compare' ? 'wattson' : compare) === k ? 'bg-brand text-white' : ''}`}
            >
              {k === 'baseline' ? 'Adi idarəetmə' : 'Wattson AI'}
            </button>
          ))}
        </div>
        <div className="pointer-events-auto flex gap-1.5">
          <PanelsToggle />
          <button onClick={resetCamera} className="grid size-9 place-items-center rounded-full border border-border bg-surface/95 text-body shadow-sm hover:text-heading" aria-label="Kameranı sıfırla" title="Kameranı sıfırla">
            <RotateCcw size={15} />
          </button>
          <button
            onClick={() => (fs ? document.exitFullscreen() : document.querySelector('.live-scene')?.requestFullscreen?.())}
            className="hidden size-9 place-items-center rounded-full border border-border bg-surface/95 text-body shadow-sm hover:text-heading sm:grid"
            aria-label="Tam ekran"
            title="Tam ekran"
          >
            <Maximize2 size={15} />
          </button>
        </div>
      </div>
      <div className="pointer-events-none absolute inset-x-3 bottom-3 flex flex-wrap items-end justify-between gap-2">
        <div className="flex max-w-[360px] items-center gap-1.5 rounded-full bg-surface/90 px-3 py-1.5 text-[11.5px] text-body shadow-sm">
          <Info size={13} className="shrink-0 text-brand" />
          {fallbackNote ? 'Bina planı standart konfiqurasiya əsasında modelləşdirilib.' : 'Bina planı mövcud konfiqurasiya əsasında modelləşdirilib.'}
        </div>
        <div className="flex flex-wrap gap-x-3 gap-y-1 rounded-[14px] bg-surface/90 px-3 py-1.5 text-[11.5px] text-body shadow-sm">
          {LEGENDS[layer].map((l) => (
            <span key={l.label} className="flex items-center gap-1.5">
              <span className="size-2.5 rounded-[3px]" style={{ background: l.color }} /> {l.label}
            </span>
          ))}
        </div>
      </div>
    </>
  )
}

export function PanelsToggle() {
  const hidden = useLive((s) => s.panelsHidden)
  return (
    <button
      onClick={() => setLive({ panelsHidden: !hidden })}
      className="hidden size-9 place-items-center rounded-full border border-border bg-surface/95 text-body shadow-sm hover:text-heading min-[901px]:grid"
      aria-label={hidden ? 'Panelləri göstər' : 'Panelləri gizlət'}
      title={hidden ? 'Panelləri göstər' : 'Panelləri gizlət'}
    >
      {hidden ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
    </button>
  )
}

/** 2D fallback for devices without WebGL: the selected floor as a plan, rooms clickable. */
function Plan2D() {
  useLive((s) => s.version)
  const floor = useLive((s) => s.floor) ?? 1
  const m = live.model
  const tw = live.twin
  if (!m || !tw) return null
  const { W, D } = m.fp
  const e = tw.engine(live.state.view)
  return (
    <div className="grid h-full place-items-center p-4">
      <svg viewBox={`${-W / 2 - 1} ${-D / 2 - 1} ${W + 2} ${D + 2}`} className="max-h-full w-full" role="img" aria-label="Mərtəbə planı">
        <rect x={-W / 2} y={-D / 2} width={W} height={D} fill="#F4F6F3" stroke="#C9D3CC" strokeWidth={0.2} />
        {m.byFloor[floor - 1].map((r) => {
          const b = m.boxes.get(r.id)!
          const i = m.roomIndex.get(r.id)!
          const fill = e.waste[i] > 0.05 ? '#F3B4B4' : tw.occ[i] > 0 ? '#BFE0CD' : '#E9EDE9'
          return (
            <rect key={r.id} x={b.x - b.w / 2} y={b.z - b.d / 2} width={b.w} height={b.d} fill={fill} stroke="#fff" strokeWidth={0.15} onClick={() => selectRoom(r.id)} className="cursor-pointer">
              <title>{r.name}</title>
            </rect>
          )
        })}
        <rect x={-m.fp.coreW / 2} y={-m.fp.coreD / 2} width={m.fp.coreW} height={m.fp.coreD} fill="#D9D6CE" />
      </svg>
    </div>
  )
}

export default function WattsonLivePage() {
  const building = useApp((s) => s.building)
  const inventory = useApp((s) => s.inventory)
  const backend = useApp((s) => s.backend)
  const analysis = useApp((s) => s.analysis)
  const analysisLoading = useApp((s) => s.analysisLoading)
  const ts = useApp((s) => s.ts)
  const tsFor = useApp((s) => s.tsFor)
  const reduced = useApp((s) => s.reducedMotion)
  const ready = useLive((s) => s.ready)
  const [params, setParams] = useSearchParams()
  const [ctlCat, setCtlCat] = useState<DeviceCategory | 'all'>('all')
  const [ctlNonce, setCtlNonce] = useState(0)
  const [webgl] = useState(hasWebGL)
  const exploring = useExplore((u) => u.active)
  // both canvases stay mounted once opened (switching only pauses the hidden one): no WebGL context churn
  const [exploreOpened, setExploreOpened] = useState(false)
  useEffect(() => {
    if (exploring) setExploreOpened(true)
    // immersive layout: no page scrolling behind the full-window walk-through
    document.documentElement.classList.toggle('live-immersive', exploring)
    return () => document.documentElement.classList.remove('live-immersive')
  }, [exploring])
  const panelsHidden = useLive((s) => s.panelsHidden)

  const model = useMemo(() => {
    if (building) return buildModel(building, inventory?.rooms ?? null)
    if (backend === 'down') return buildModel(DEFAULT_BUILDING, null)
    return null
  }, [building, inventory, backend])

  useEffect(() => {
    if (analysis) void ensureTimeseries()
  }, [analysis])

  const series = analysis && tsFor === analysis.analysis_id ? ts : null
  const waitSeries = !!analysis && !series
  const aid = analysis?.analysis_id ?? null

  // (re)initialise when the building or the active analysis changes — never replay stale data of another analysis
  useEffect(() => {
    if (!model || analysisLoading || waitSeries) return
    const sc = params.get('scenario') as ScenarioId | null
    initLive(model, analysis, series, {
      scenario: sc && SCENARIO_IDS.includes(sc) ? sc : undefined,
      finding: params.get('finding'),
      floor: Number(params.get('floor')) || null,
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, aid, analysisLoading, waitSeries])

  // commands that arrive while the page is open (chat actions, "3D-də göstər" links)
  useEffect(() => {
    if (!ready || !model) return
    const sc = params.get('scenario') as ScenarioId | null
    const finding = params.get('finding')
    const floor = Number(params.get('floor')) || null
    const sel = params.get('select')
    const mode = params.get('mode')
    const device = params.get('device')
    const go = params.get('goto')
    const cat = params.get('category')
    const atRaw = params.get('at')
    const roomP = params.get('room')
    const atMs = atRaw && /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?/.test(atRaw) ? Date.parse((atRaw.length >= 16 ? atRaw.slice(0, 16) : atRaw.slice(0, 10) + 'T08:00') + ':00Z') : NaN
    if (!sc && !finding && !floor && !sel && !mode && !device && !go && !cat && !atRaw && !roomP) return
    // device navigation (equipment list, analytics, assistant): same registry ids everywhere
    if (device && getDevice(model, device)) showDeviceIn3D(model, device)
    if (go && getDevice(model, go) && webgl) gotoDevice(model, go)
    if (cat && (cat === 'all' || cat in CATEGORY_LABEL)) {
      setCtlCat(cat as DeviceCategory | 'all')
      setCtlNonce((n) => n + 1)
      window.setTimeout(() => document.getElementById('live-control')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 120)
    }
    if (finding) jumpToFinding(finding === 'top' ? (analysis?.events.filter((e) => e.selected).sort((a, b) => b.excess_kwh - a.excess_kwh)[0]?.eid ?? '') : finding)
    else if (sc && SCENARIO_IDS.includes(sc) && sc !== live.state.scenarioId && !(sc === 'replay' && Number.isFinite(atMs))) setScenario(sc)
    // exact historical moment (e-mail / finding links): replay of the uploaded dataset at that date and hour
    if (Number.isFinite(atMs)) openReplayAt(atMs, finding && finding !== 'top' ? finding : undefined)
    if (roomP && model.rooms.some((r) => r.id === roomP)) selectRoom(roomP)
    if (floor && floor >= 1 && floor <= model.floors) selectFloor(floor)
    if (sel === 'meeting_room') {
      const f = floor ?? live.state.floor ?? Math.min(8, model.floors)
      const r = model.byFloor[f - 1]?.find((x) => x.type === 'meeting') ?? model.rooms.find((x) => x.type === 'meeting')
      if (r) selectRoom(r.id)
    }
    if (mode === 'explore' && webgl) enterExplore(model, floor ?? live.state.floor, live.state.room)
    setParams({}, { replace: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params, ready, model])

  useEffect(
    () => () => {
      stopClock()
      setExploreUi({ active: false, panel: null, prompt: null })
    },
    [],
  )

  if (!model || !ready) {
    return (
      <div className="grid min-h-[60dvh] place-items-center">
        <Spinner label={waitSeries ? 'Datasetin saatlıq məlumatı yüklənir…' : 'Bina modeli hazırlanır…'} />
      </div>
    )
  }
  return (
    <div className="live-page mx-auto max-w-[1440px] space-y-4">
      <LiveHeader datasetName={analysis?.dataset_name ?? null} />
      <AlertWatcher analysisId={series ? aid : null} />
      <LiveMetrics />
      <ScenarioBar />
      <div className={`live-workspace${panelsHidden ? ' is-full' : ''}${exploring ? ' is-explore' : ''}`}>
        <ControlsPanel m={model} />
        <div className="live-scene">
          {webgl ? (
            <>
              <div className={exploring ? 'hidden' : 'contents'}>
                <Suspense fallback={<div className="grid h-full place-items-center"><Spinner label="3D model yüklənir…" /></div>}>
                  <LiveBuildingScene m={model} reduced={reduced} paused={exploring} />
                </Suspense>
              </div>
              {(exploring || exploreOpened) && (
                <div className={exploring ? 'contents' : 'hidden'}>
                  <Suspense fallback={<div className="grid h-full place-items-center"><Spinner label="Gəzinti rejimi yüklənir…" /></div>}>
                    <ExploreView m={model} paused={!exploring} />
                  </Suspense>
                </div>
              )}
            </>
          ) : (
            <Plan2D />
          )}
          {!exploring && <SceneOverlay fallbackNote={!model.fromBackend} />}
          {!webgl && (
            <div className="absolute inset-x-3 top-14 rounded-[12px] bg-warning-soft px-3 py-2 text-[12.5px] text-[#9A6A1F]">
              Bu cihazda 3D qrafika (WebGL) dəstəklənmir — sadələşdirilmiş mərtəbə planı göstərilir.
            </div>
          )}
        </div>
        <Inspector m={model} />
      </div>
      <Timeline />
      <ControlSection m={model} cat={ctlCat} nonce={ctlNonce} />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <DecisionFeed />
        <ComparisonPanel />
      </div>
      <p className="pb-4 text-[12px] leading-relaxed text-muted">
        Wattson Live sadələşdirilmiş fiziki model (RC istilik modeli, COP, mövsümi komfort siyasəti) əsasında işləyir. Otaq səviyyəsində temperatur, insan sayı,
        avadanlığın yeri və vəziyyəti modelləşdirilir; yüklənmiş datasetin bina səviyyəli ölçmələri dəyişdirilmir. Qərarlar yalnız simulyasiyada tətbiq olunur —
        real avadanlığa heç bir əmr göndərilmir.
      </p>
    </div>
  )
}
