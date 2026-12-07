import { useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { AnimatePresence, motion } from 'framer-motion'
import { SquarePen, X } from 'lucide-react'
import { refreshAI, setState, useApp } from '../../state/store'
import { Mascot, type MascotMood } from './Mascot'
import { AVAIL_LABEL, ChatPanel, StatusDot, clearChat, useAvailability, useChat, useMascotMood } from './Chat'

export function ChatWidget() {
  const open = useApp((s) => s.chatOpen)
  const { pathname } = useLocation()
  const avail = useAvailability()
  const list = useChat()
  const base = useMascotMood()
  const [panelMood, setPanelMood] = useState<MascotMood>('idle')
  useEffect(() => {
    if (open) refreshAI()
  }, [open])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setState({ chatOpen: false })
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  // the assistant page is the full chat: no second launcher there
  if (pathname === '/assistant') return null
  const mood = open ? panelMood : base
  return (
    <div className="no-print fixed right-4 bottom-4 z-[60] sm:right-6 sm:bottom-6">
      <AnimatePresence>
        {open && (
          <motion.div
            role="dialog"
            aria-label="Qənaətçi söhbət paneli"
            initial={{ opacity: 0, y: 12, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.98 }}
            transition={{ duration: 0.18, ease: 'easeOut' }}
            style={{ transformOrigin: 'bottom right' }}
            className="absolute right-0 bottom-[68px] flex h-[min(640px,calc(100dvh-120px))] w-[min(420px,calc(100vw-32px))] flex-col overflow-hidden rounded-[20px] border border-border bg-surface shadow-[var(--shadow-pop)]"
          >
            <div className="flex items-center gap-3 border-b border-border px-5 py-3">
              <Mascot size={38} mood={mood} track="hover" float={false} />
              <div className="min-w-0 flex-1">
                <div className="text-[15px] font-semibold text-heading">Qənaətçi</div>
                <div className="flex items-center gap-1.5 text-[12.5px] text-body">
                  <StatusDot state={avail} /> {AVAIL_LABEL[avail]}
                </div>
              </div>
              {list.length > 0 && (
                <button className="grid size-9 place-items-center rounded-full text-body hover:bg-page hover:text-heading" onClick={clearChat} aria-label="Yeni söhbət" title="Yeni söhbət">
                  <SquarePen size={16} />
                </button>
              )}
              <button className="grid size-9 place-items-center rounded-full text-body hover:bg-page hover:text-heading" onClick={() => setState({ chatOpen: false })} aria-label="Bağla">
                <X size={18} />
              </button>
            </div>
            <ChatPanel onMood={setPanelMood} />
          </motion.div>
        )}
      </AnimatePresence>
      <motion.button
        onClick={() => setState({ chatOpen: !open })}
        whileHover={{ y: -2 }}
        whileTap={{ scale: 0.95 }}
        className="relative grid size-[56px] place-items-center rounded-full border border-border bg-surface shadow-[var(--shadow-pop)]"
        aria-label={open ? 'Qənaətçi panelini bağla' : 'Qənaətçi ilə danış'}
        aria-expanded={open}
        title="Qənaətçi — AI enerji məsləhətçisi"
      >
        <Mascot size={46} mood={mood} track="hover" float={false} />
        <span className="absolute right-0.5 bottom-0.5 grid place-items-center rounded-full border-2 border-white bg-white">
          <StatusDot state={avail} />
        </span>
      </motion.button>
    </div>
  )
}
