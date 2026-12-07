import { lazy, Suspense, useEffect } from 'react'
import { Route, Routes, useLocation } from 'react-router-dom'
import { AppShell } from './components/layout/AppShell'
import { ChatWidget } from './components/chat/ChatWidget'
import { Spinner } from './components/ui'
import { loadBuilding, refreshActive, refreshAI, useApp } from './state/store'

const Home = lazy(() => import('./pages/Home'))
const Dashboard = lazy(() => import('./pages/Dashboard'))
const DataCenter = lazy(() => import('./pages/DataCenter'))
const Analytics = lazy(() => import('./pages/Analytics'))
const Waste = lazy(() => import('./pages/Waste'))
const Forecast = lazy(() => import('./pages/Forecast'))
const Twin = lazy(() => import('./pages/Twin'))
const Control = lazy(() => import('./pages/Control'))
const Savings = lazy(() => import('./pages/Savings'))
const Assistant = lazy(() => import('./pages/Assistant'))
const Reports = lazy(() => import('./pages/Reports'))
const Methodology = lazy(() => import('./pages/Methodology'))
const Settings = lazy(() => import('./pages/Settings'))

export default function App() {
  const { pathname } = useLocation()
  const reduced = useApp((s) => s.reducedMotion)

  useEffect(() => {
    document.documentElement.classList.toggle('reduce-motion', reduced)
  }, [reduced])

  useEffect(() => {
    window.scrollTo(0, 0)
  }, [pathname])

  useEffect(() => {
    refreshActive()
    refreshAI()
    loadBuilding()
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
            <Route path="/twin" element={<Twin />} />
            <Route path="/control" element={<Control />} />
            <Route path="/savings" element={<Savings />} />
            <Route path="/assistant" element={<Assistant />} />
            <Route path="/reports" element={<Reports />} />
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
