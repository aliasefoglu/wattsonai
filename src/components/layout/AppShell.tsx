import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, NavLink, useLocation } from 'react-router-dom'
import { AnimatePresence, motion } from 'framer-motion'
import {
  Bot, ChevronDown, Cpu, Database, FileSpreadsheet, FileText, FlaskConical, LayoutDashboard, LineChart, Menu, PiggyBank, Ruler, SearchCheck, Settings, TrendingUp, Upload, X,
  type LucideIcon,
} from 'lucide-react'
import { useApp } from '../../state/store'
import { NotificationBell } from './NotificationBell'
import { dateAz } from '../../lib/format'

interface NavItem { to: string; label: string; hint: string; icon: LucideIcon }
interface NavGroup { label: string; items: NavItem[] }

/** Navigation groups. Every route of the app stays reachable from here. */
export const NAV_GROUPS: NavGroup[] = [
  {
    label: 'Analitika',
    items: [
      { to: '/dashboard', label: 'Enerji icmalı', hint: 'Əsas göstəricilər bir baxışda', icon: LayoutDashboard },
      { to: '/analytics', label: 'Enerji analitikası', hint: 'İstehlak, temperatur və insan sayı', icon: LineChart },
      { to: '/waste', label: 'İsrafın aşkarlanması', hint: 'Artıq istehlak dövrləri və sübutlar', icon: SearchCheck },
      { to: '/engineering', label: 'Mühəndislik analizi', hint: 'Müstəqil change-point modeli, istinadlar və müqayisə', icon: Ruler },
      { to: '/forecast', label: 'Enerji proqnozu', hint: 'Yaxın günlər üçün gözlənilən istehlak', icon: TrendingUp },
      { to: '/data', label: 'Məlumat mərkəzi', hint: 'Dataset yükləmə, yoxlama və tarixçə', icon: Database },
    ],
  },
  {
    label: 'Optimallaşdırma',
    items: [
      { to: '/control', label: 'Ağıllı idarəetmə', hint: 'Tövsiyələr və idarəetmə simulyasiyası', icon: Cpu },
      { to: '/savings', label: 'Enerji və maliyyə qənaəti', hint: 'Qənaət ssenariləri və tədbirlər', icon: PiggyBank },
    ],
  },
  {
    label: 'Resurslar',
    items: [
      { to: '/reports', label: 'Hesabatlar', hint: 'Hesabat, Excel və CSV ixracı', icon: FileSpreadsheet },
      { to: '/resources/energy-report', label: 'Rəsmi enerji hesabatı', hint: 'Nazirlər Kabinetinin 258 nömrəli qərarına uyğun hesabat', icon: FileText },
      { to: '/methodology', label: 'Necə işləyir?', hint: 'Metod, dəqiqlik və məhdudiyyətlər', icon: FlaskConical },
      { to: '/assistant', label: 'Qənaətçi AI', hint: 'Enerji köməkçisi ilə söhbət', icon: Bot },
    ],
  },
]

/** Brand mark: the selected Wattson AI logo (unaltered) plus the brand name. */
export function Logo() {
  return (
    <span className="flex items-center gap-2.5">
      <img src="/brand/wattson-logo.png" alt="" width={46} height={40} className="h-10 w-auto shrink-0" draggable={false} />
      <span className="text-[18px] leading-none font-semibold tracking-[-0.4px] whitespace-nowrap text-heading">Wattson AI</span>
    </span>
  )
}

function useOutside(ref: React.RefObject<HTMLElement | null>, onOut: () => void, active: boolean) {
  useEffect(() => {
    if (!active) return
    const h = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onOut()
    }
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onOut()
    document.addEventListener('pointerdown', h)
    document.addEventListener('keydown', k)
    return () => {
      document.removeEventListener('pointerdown', h)
      document.removeEventListener('keydown', k)
    }
  }, [ref, onOut, active])
}

const linkBase = 'inline-flex h-10 items-center gap-1 rounded-full px-4 text-[14px] font-medium transition-colors'

function Dropdown({ group, open, onOpen, onClose }: { group: NavGroup; open: boolean; onOpen: () => void; onClose: () => void }) {
  const { pathname } = useLocation()
  const active = group.items.some((i) => pathname.startsWith(i.to))
  const timer = useRef<number | undefined>(undefined)
  const enter = () => {
    window.clearTimeout(timer.current)
    onOpen()
  }
  const leave = () => {
    timer.current = window.setTimeout(onClose, 140)
  }
  return (
    <div className="relative" onPointerEnter={(e) => e.pointerType === 'mouse' && enter()} onPointerLeave={(e) => e.pointerType === 'mouse' && leave()}>
      <button
        className={`${linkBase} ${active || open ? 'text-heading' : 'text-body hover:text-heading'} ${active ? 'bg-page' : ''}`}
        aria-expanded={open}
        aria-haspopup="true"
        onClick={() => (open ? onClose() : onOpen())}
      >
        {group.label}
        <ChevronDown size={15} strokeWidth={1.75} className={`transition-transform duration-200 ${open ? 'rotate-180' : ''}`} aria-hidden />
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 4 }}
            transition={{ duration: 0.16, ease: 'easeOut' }}
            className="absolute top-full left-1/2 z-50 w-[340px] -translate-x-1/2 pt-3"
          >
            <ul className="rounded-[20px] border border-border bg-surface p-2 shadow-[var(--shadow-pop)]">
              {group.items.map((it) => (
                <li key={it.to}>
                  <NavLink
                    to={it.to}
                    onClick={onClose}
                    className={({ isActive }) => `flex items-start gap-3 rounded-[14px] px-3 py-2.5 transition-colors ${isActive ? 'bg-brand-soft' : 'hover:bg-page'}`}
                  >
                    <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-[10px] bg-brand-soft text-brand">
                      <it.icon size={16} strokeWidth={1.75} aria-hidden />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-[14px] font-medium text-heading">{it.label}</span>
                      <span className="block text-[12.5px] leading-snug text-muted">{it.hint}</span>
                    </span>
                  </NavLink>
                </li>
              ))}
            </ul>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

/** Top-level flagship entry: restrained green treatment with a small live indicator. */
function LiveLink() {
  return (
    <NavLink
      to="/live"
      className={({ isActive }) =>
        `${linkBase} gap-2 ${isActive ? 'bg-brand-soft text-brand' : 'text-brand hover:bg-brand-soft'}`
      }
    >
      <span className="relative flex size-2" aria-hidden>
        <span className="absolute inline-flex size-full animate-ping rounded-full bg-brand opacity-50 motion-reduce:animate-none" />
        <span className="relative inline-flex size-2 rounded-full bg-brand" />
      </span>
      Wattson Live
    </NavLink>
  )
}

function StatusMenu() {
  const backend = useApp((s) => s.backend)
  const ai = useApp((s) => s.ai)
  const analysis = useApp((s) => s.analysis)
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useOutside(ref, () => setOpen(false), open)
  const ok = backend === 'ok' && !!ai?.model_available
  const dot = (good: boolean, warn?: boolean) => <span className={`inline-block size-2 shrink-0 rounded-full ${good ? 'bg-brand' : warn ? 'bg-warning' : 'bg-danger'}`} aria-hidden />
  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label="Sistem statusu"
        title="Sistem statusu"
        className="grid size-10 place-items-center rounded-full text-body transition-colors hover:bg-page hover:text-heading"
      >
        <span className={`size-2.5 rounded-full ${ok ? 'bg-brand' : backend === 'unknown' || !ai ? 'bg-warning' : 'bg-danger'} ring-4 ${ok ? 'ring-brand-soft' : 'ring-[#FDF1E2]'}`} />
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 4 }}
            transition={{ duration: 0.16 }}
            className="absolute top-full right-0 z-50 w-[300px] pt-3"
          >
            <div className="space-y-3 rounded-[20px] border border-border bg-surface p-4 text-[13px] text-body shadow-[var(--shadow-pop)]">
              <div className="text-[14px] font-semibold text-heading">Sistem statusu</div>
              <div className="flex items-center gap-2">
                {dot(backend === 'ok', backend === 'unknown')} Analitik server: {backend === 'ok' ? 'işləyir' : backend === 'down' ? 'əlçatan deyil' : 'yoxlanılır'}
              </div>
              <div className="flex items-center gap-2">
                {dot(!!ai?.model_available, !ai)} Qənaətçi AI: {ai?.model_available ? 'hazırdır' : 'əlçatan deyil'}
              </div>
              {analysis && (
                <div className="rounded-[14px] bg-page px-3 py-2.5">
                  <div className="text-[12px] text-muted">Tarixi məlumatların analizi</div>
                  <div className="truncate font-medium text-heading" title={analysis.dataset_name}>
                    {analysis.dataset_name}
                  </div>
                  <div className="text-[12px] text-muted">
                    {dateAz(analysis.dataset_period.start.slice(0, 10))} — {dateAz(analysis.dataset_period.end.slice(0, 10))}
                  </div>
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

function MobileMenu({ onClose }: { onClose: () => void }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: -8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -8 }}
      transition={{ duration: 0.18 }}
      className="absolute inset-x-0 top-full mt-2 max-h-[calc(100dvh-120px)] overflow-y-auto rounded-[20px] border border-border bg-surface p-3 shadow-[var(--shadow-pop)] lg:hidden"
    >
      <NavLink to="/" end onClick={onClose} className={({ isActive }) => `block rounded-[14px] px-3 py-2.5 text-[15px] font-medium ${isActive ? 'bg-brand-soft text-brand' : 'text-heading hover:bg-page'}`}>
        Ana səhifə
      </NavLink>
      <NavLink to="/live" onClick={onClose} className={({ isActive }) => `mt-1 flex items-center gap-2 rounded-[14px] px-3 py-2.5 text-[15px] font-medium ${isActive ? 'bg-brand-soft text-brand' : 'text-brand hover:bg-page'}`}>
        <span className="size-2 rounded-full bg-brand" aria-hidden /> Wattson Live
      </NavLink>
      {NAV_GROUPS.map((g) => (
        <div key={g.label} className="mt-2">
          <div className="px-3 pt-2 pb-1 text-[12px] text-muted">{g.label}</div>
          {g.items.map((it) => (
            <NavLink
              key={it.to}
              to={it.to}
              onClick={onClose}
              className={({ isActive }) => `flex items-center gap-3 rounded-[14px] px-3 py-2.5 text-[14px] font-medium ${isActive ? 'bg-brand-soft text-brand' : 'text-heading hover:bg-page'}`}
            >
              <it.icon size={16} strokeWidth={1.75} className="text-brand" aria-hidden /> {it.label}
            </NavLink>
          ))}
        </div>
      ))}
      <NavLink to="/settings" onClick={onClose} className="mt-2 flex items-center gap-3 rounded-[14px] px-3 py-2.5 text-[14px] font-medium text-heading hover:bg-page">
        <Settings size={16} strokeWidth={1.75} className="text-brand" aria-hidden /> Tənzimləmələr
      </NavLink>
    </motion.div>
  )
}

function TopNav() {
  const [openGroup, setOpenGroup] = useState<string | null>(null)
  const [mobile, setMobile] = useState(false)
  const { pathname } = useLocation()
  const ref = useRef<HTMLElement>(null)
  useOutside(ref, () => {
    setOpenGroup(null)
    setMobile(false)
  }, openGroup !== null || mobile)
  useEffect(() => {
    setOpenGroup(null)
    setMobile(false)
  }, [pathname])

  return (
    <div className="no-print pointer-events-none sticky top-0 z-50 px-4 pt-4 sm:px-6 sm:pt-6">
      <nav
        ref={ref}
        aria-label="Əsas naviqasiya"
        className="pointer-events-auto relative mx-auto flex h-[60px] max-w-[1440px] items-center justify-between gap-4 rounded-[40px] border border-border bg-surface/95 pr-2.5 pl-5 shadow-[var(--shadow-ds)] backdrop-blur sm:h-[68px] sm:pr-3 sm:pl-6"
      >
        <Link to="/" aria-label="Wattson AI — ana səhifə" className="shrink-0 rounded-xl">
          <Logo />
        </Link>

        <div className="absolute left-1/2 hidden -translate-x-1/2 items-center gap-1 lg:flex">
          <NavLink to="/" end className={({ isActive }) => `${linkBase} ${isActive ? 'bg-page text-heading' : 'text-body hover:text-heading'}`}>
            Ana səhifə
          </NavLink>
          {NAV_GROUPS.map((g, gi) => [
            gi === 0 && <LiveLink key="live" />,
            <Dropdown
              key={g.label}
              group={g}
              open={openGroup === g.label}
              onOpen={() => setOpenGroup(g.label)}
              onClose={() => setOpenGroup((cur) => (cur === g.label ? null : cur))}
            />,
          ])}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <NotificationBell />
          <StatusMenu />
          <NavLink
            to="/settings"
            aria-label="Tənzimləmələr"
            title="Tənzimləmələr"
            className={({ isActive }) => `hidden size-10 place-items-center rounded-full transition-colors sm:grid ${isActive ? 'bg-brand-soft text-brand' : 'text-body hover:bg-page hover:text-heading'}`}
          >
            <Settings size={18} strokeWidth={1.75} />
          </NavLink>
          <Link to="/data" className="ds-btn ds-btn-primary ml-1 hidden sm:inline-flex lg:hidden xl:inline-flex">
            <Upload size={16} strokeWidth={2} aria-hidden /> Dataset yüklə
          </Link>
          <button
            className="grid size-10 place-items-center rounded-full text-heading hover:bg-page lg:hidden"
            onClick={() => setMobile((v) => !v)}
            aria-label={mobile ? 'Menyunu bağla' : 'Menyunu aç'}
            aria-expanded={mobile}
          >
            {mobile ? <X size={20} /> : <Menu size={20} />}
          </button>
        </div>

        <AnimatePresence>{mobile && <MobileMenu onClose={() => setMobile(false)} />}</AnimatePresence>
      </nav>
    </div>
  )
}

export function AppShell({ children }: { children: ReactNode }) {
  const { pathname } = useLocation()
  const home = pathname === '/'
  return (
    <div className="min-h-dvh">
      <TopNav />
      <main id="main">
        {home ? children : <div className="mx-auto max-w-[1536px] px-5 pt-8 pb-24 md:px-8 xl:px-12">{children}</div>}
      </main>
    </div>
  )
}
