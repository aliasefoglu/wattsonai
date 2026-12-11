import { lazy, Suspense, useEffect } from 'react'
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { AppShell } from './components/layout/AppShell'
import { ChatWidget } from './components/chat/ChatWidget'
import { Spinner } from './components/ui'
import { activateAnalysis, getState, loadBuilding, refreshActive, refreshAI, refreshAlerts, refreshTariff, startAlertPolling, useApp } from './state/store'
import { alertsApi } from './lib/alertsApi'

const Home = lazy(() => import('./pages/Home'))
const Dashboard = lazy(() => import('./pages/Dashboard'))
const DataCenter = lazy(() => import('./pages/DataCenter'))
const Analytics = lazy(() => import('./pages/Analytics'))
const Waste = lazy(() => import('./pages/Waste'))
const Forecast = lazy(() => import('./pages/Forecast'))
const WattsonLive = lazy(() => import('./features/wattson-live/WattsonLivePage'))
const Control = lazy(() => import('./pages/Control'))
const Savings = lazy(() => import('./pages/Savings'))
const Assistant = lazy(() => import('./pages/Assistant'))
const Reports = lazy(() => import('./pages/Reports'))
const EnergyReport = lazy(() => import('./pages/EnergyReport'))
const Methodology = lazy(() => import('./pages/Methodology'))
const Settings = lazy(() => import('./pages/Settings'))
const Engineering = lazy(() => import('./pages/Engineering'))

export default function App() {
  const { pathname } = useLocation()
  const reduced = useApp((s) => s.reducedMotion)

  useEffect(() => {
    document.documentElement.classList.toggle('reduce-motion', reduced)
  }, [reduced])

  useEffect(() => {
    window.scrollTo(0, 0)
  }, [pathname])

  // validated Wattson Live commands from the assistant ("8-ci mərtəbəni göstər", "Bayram ssenarisini aç", ...)
  const navigate = useNavigate()
  useEffect(() => {
    const h = (e: Event) => {
      const a = (e as CustomEvent<Record<string, unknown>>).detail ?? {}
      const q = new URLSearchParams()
      const scen = ['normal', 'meeting', 'holiday', 'chiller', 'afterhours', 'conflict']
      if (typeof a.scenario === 'string' && scen.includes(a.scenario)) q.set('scenario', a.scenario)
      if (typeof a.floor === 'number' && Number.isInteger(a.floor) && a.floor > 0 && a.floor < 200) q.set('floor', String(a.floor))
      if (typeof a.finding === 'string' && /^(top|EV-[A-F0-9]{6}-\d{2})$/.test(a.finding)) q.set('finding', a.finding)
      if (a.select === 'meeting_room') q.set('select', 'meeting_room')
      navigate(`/live${q.toString() ? `?${q}` : ''}`)
    }
    window.addEventListener('wattson:live', h)
    return () => window.removeEventListener('wattson:live', h)
  }, [navigate])

  // e-mail deep links (?alert=<opaque token>): open the analysis the alert belongs to, then the finding and its moment
  const { search } = useLocation()
  useEffect(() => {
    const tok = new URLSearchParams(search).get('alert')
    if (!tok) return
    let cancelled = false
    ;(async () => {
      try {
        const l = await alertsApi.link(tok)
        if (cancelled) return
        await refreshActive()   // the link may have re-opened the workspace that owns the analysis
        if (l.analysis_id && getState().analysis?.analysis_id !== l.analysis_id) await activateAnalysis(l.analysis_id).catch(() => null)
        void refreshAlerts()
        if (pathname.startsWith('/waste')) navigate(l.finding_id ? `/waste?ev=${encodeURIComponent(l.finding_id)}` : '/waste', { replace: true })
        else {
          const q = new URLSearchParams()
          if (l.finding_id) q.set('finding', l.finding_id)
          if (l.at) q.set('at', l.at.slice(0, 16))
          navigate(`/live?${q}`, { replace: true })
        }
      } catch (e) {
        if ((e as { status?: number }).status === 403) {
          // a link into a visitor's private analysis: only the administrator may open it
          try {
            sessionStorage.setItem('wattson-link-pending', tok)
          } catch {
            /* ignore */
          }
          navigate('/settings', { replace: true })
        } else navigate(pathname, { replace: true })
      }
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search])

  useEffect(() => {
    refreshActive()
    refreshAI()
    loadBuilding()
    refreshTariff()
    startAlertPolling()
    const t = window.setInterval(() => {
      refreshAI()
    }, 30000)
    return () => window.clearInterval(t)
  }, [])

  return (
    <>
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[100] focus:rounded-lg focus:bg-navy focus:px-4 focus:py-2 focus:text-white">
        Məzmuna keç
      </a>
      <AppShell>
        <Suspense fallback={<div className="grid min-h-[60dvh] place-items-center"><Spinner label="Səhifə yüklənir…" /></div>}>
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/dashboard" element={<Dashboard />} />
            <Route path="/data" element={<DataCenter />} />
            <Route path="/analytics" element={<Analytics />} />
            <Route path="/waste" element={<Waste />} />
            <Route path="/forecast" element={<Forecast />} />
            <Route path="/engineering" element={<Engineering />} />
            <Route path="/live" element={<WattsonLive />} />
            <Route path="/twin" element={<Navigate to="/live" replace />} />
            <Route path="/control" element={<Control />} />
            <Route path="/savings" element={<Savings />} />
            <Route path="/assistant" element={<Assistant />} />
            <Route path="/reports" element={<Reports />} />
            <Route path="/resources/energy-report" element={<EnergyReport />} />
            <Route path="/methodology" element={<Methodology />} />
            <Route path="/settings" element={<Settings />} />
            <Route path="*" element={<Home />} />
          </Routes>
        </Suspense>
      </AppShell>
      <ChatWidget />
    </>
  )
}
