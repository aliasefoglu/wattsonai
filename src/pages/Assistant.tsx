import { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from 'framer-motion'
import { Lightbulb, PiggyBank, ScanSearch, SquarePen, TrendingUp, type LucideIcon } from 'lucide-react'
import '@fontsource-variable/hanken-grotesk'
import { refreshAI, setPageState, useApp } from '../state/store'
import { Mascot, type MascotMood } from '../components/chat/Mascot'
import {
  AVAIL_LABEL, Composer, MessageList, OfflineNote, StatusDot, clearChat, ensureModelReady, sendChat, useAvailability, useBusy, useChat, useMascotMood,
  type Availability,
} from '../components/chat/Chat'

const PROMPTS: { title: string; q: string; icon: LucideIcon }[] = [
  { title: 'Enerji israfını araşdıraq', q: 'Binada ən böyük enerji israfı haradadır?', icon: ScanSearch },
  { title: 'Qənaət imkanları', q: 'İllik nə qədər qənaət etmək mümkündür?', icon: PiggyBank },
  { title: 'İstehlakı anlayaq', q: 'İyul ayında enerji istehlakı niyə yüksəkdir?', icon: TrendingUp },
  { title: 'Ağıllı tövsiyələr', q: 'İnsanların rahatlığını pozmadan necə qənaət edə bilərik?', icon: Lightbulb },
]

/** Without an analysis only general energy questions make sense: nothing building-specific is suggested. */
const GENERAL_PROMPTS: { title: string; q: string; icon: LucideIcon }[] = [
  { title: 'Ofisdə enerji israfı', q: 'İnzibati binalarda enerji israfının ən çox rast gəlinən səbəbləri hansılardır?', icon: ScanSearch },
  { title: 'Ağıllı idarəetmə', q: 'İnsan sayına əsaslanan işıq və iqlim idarəetməsi necə işləyir?', icon: Lightbulb },
  { title: 'İsitmə və soyutma', q: 'İsitmə və soyutmanın eyni vaxtda işləməsinin qarşısını necə almaq olar?', icon: TrendingUp },
  { title: 'Hansı məlumat lazımdır?', q: 'Binamı analiz etmək üçün hansı məlumatları yükləməliyəm?', icon: PiggyBank },
]

/** true from the lg breakpoint: the large persistent character gets its own column. */
function useWide() {
  const q = '(min-width: 1024px)'
  const [wide, setWide] = useState(() => window.matchMedia(q).matches)
  useEffect(() => {
    const m = window.matchMedia(q)
    const on = () => setWide(m.matches)
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])
  return wide
}

/** Clickable character: a poke plays a short happy reaction. */
function Companion({ size, mood, track, ambient = false }: { size: number; mood: MascotMood; track: 'always' | 'hover'; ambient?: boolean }) {
  const [poke, setPoke] = useState(0)
  return (
    <button
      type="button"
      onClick={() => setPoke((n) => n + 1)}
      className="rounded-full outline-none focus-visible:ring-2 focus-visible:ring-brand/30"
      aria-label="Qənaətçi — salamlaş"
      title="Salam!"
    >
      <Mascot size={size} mood={mood} track={track} ambient={ambient} reactKey={poke} float={size >= 48} />
    </button>
  )
}

function Presence({ avail }: { avail: Availability }) {
  return (
    <div className="flex items-center gap-1.5 text-[13px] text-body" aria-live="polite">
      <StatusDot state={avail} /> {AVAIL_LABEL[avail]}
    </div>
  )
}

export default function Assistant() {
  const list = useChat()
  const busy = useBusy()
  const analysis = useApp((s) => s.analysis)
  const avail = useAvailability()
  const { pathname } = useLocation()
  const reduce = useReducedMotion()
  const wide = useWide()
  const [typing, setTyping] = useState(false)
  const mood = useMascotMood(typing)
  const started = list.length > 0

  useEffect(() => {
    setPageState({ page: 'assistant' })
    // health check + background model load happen automatically; no buttons for the user
    ensureModelReady()
  }, [])
  // keep the availability indicator honest while the page is open
  useEffect(() => {
    if (busy) return
    const id = window.setInterval(refreshAI, 30000)
    return () => window.clearInterval(id)
  }, [busy])

  const ask = (q: string) => sendChat(q, pathname)
  const fade = reduce ? { duration: 0 } : { duration: 0.35, ease: [0.22, 1, 0.36, 1] as const }

  return (
    <div className="type-home mx-auto -mb-20 flex h-[calc(100dvh-124px)] min-h-[520px] max-w-[1280px] gap-6 sm:h-[calc(100dvh-140px)] xl:gap-10">
      {/* persistent character (desktop) */}
      {wide && (
        <aside className="flex w-[280px] shrink-0 flex-col items-center justify-center pb-10 xl:w-[320px]" aria-label="Qənaətçi">
          <Companion size={272} mood={mood} track="always" ambient />
          <div className="mt-1 text-[22px] font-semibold tracking-[-0.4px] text-heading">Qənaətçi</div>
          <div className="mt-1">
            <Presence avail={avail} />
          </div>
        </aside>
      )}

      {/* conversation */}
      <section className="flex min-w-0 flex-1 flex-col">
        <LayoutGroup>
          <div className="flex h-12 shrink-0 items-center justify-between gap-3">
            {!wide ? (
              <div className="flex min-w-0 items-center gap-3">
                {started && (
                  <motion.div layoutId="qenaetci" transition={fade} className="shrink-0">
                    <Companion size={42} mood={mood} track="hover" />
                  </motion.div>
                )}
                <div className="min-w-0">
                  <h1 className="text-[17px] leading-tight font-semibold text-heading">Qənaətçi</h1>
                  <Presence avail={avail} />
                </div>
              </div>
            ) : (
              <h1 className="sr-only">Qənaətçi</h1>
            )}
            {started && (
              <button className="ds-btn ds-btn-secondary ds-btn-sm ml-auto" onClick={clearChat}>
                <SquarePen size={14} /> Yeni söhbət
              </button>
            )}
          </div>

          <AnimatePresence mode="popLayout" initial={false}>
            {!started ? (
              <motion.div
                key="welcome"
                exit={{ opacity: 0, y: -12 }}
                transition={fade}
                className="scroll-thin flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-1 pt-2 pb-6 text-center"
              >
                <div className="my-auto flex w-full flex-col items-center">
                  {!wide && (
                    <motion.div layoutId="qenaetci" transition={fade} className="mb-4">
                      <Companion size={132} mood={mood} track="always" />
                    </motion.div>
                  )}
                  <h2 className="text-[30px] leading-tight font-semibold tracking-[-0.8px] text-heading sm:text-[38px]">Salam, mən Qənaətçiyəm!</h2>
                  <p className="mt-2 text-[16.5px] text-body">Binanızın enerjisini birlikdə daha ağıllı idarə edək.</p>
                  <p className="mt-6 text-[15px] font-medium text-heading">Bu gün sizə necə kömək edə bilərəm?</p>
                  {!analysis && (
                    <p className="mt-2 text-[14px] text-body">
                      Hələ aktiv analiz yoxdur —{' '}
                      <Link to="/data" className="font-medium text-brand underline underline-offset-2">
                        əvvəlcə məlumat yükləyin
                      </Link>
                      .
                    </p>
                  )}
                  <div className="mt-6 grid w-full max-w-[720px] gap-3 sm:grid-cols-2">
                    {(analysis ? PROMPTS : GENERAL_PROMPTS).map((p, i) => (
                      <motion.button
                        key={p.title}
                        initial={reduce ? false : { opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ duration: 0.3, delay: reduce ? 0 : 0.05 + i * 0.05 }}
                        whileHover={reduce ? undefined : { y: -2 }}
                        onClick={() => ask(p.q)}
                        className="group flex items-start gap-4 rounded-[20px] border border-border bg-surface p-5 text-left shadow-[var(--shadow-ds)] transition-colors hover:border-brand/30 focus-visible:border-brand/50"
                      >
                        <span className="grid size-10 shrink-0 place-items-center rounded-[12px] bg-brand-soft text-brand transition-colors group-hover:bg-brand group-hover:text-white">
                          <p.icon size={19} strokeWidth={1.8} />
                        </span>
                        <span className="min-w-0">
                          <span className="block text-[15px] font-semibold text-heading">{p.title}</span>
                          <span className="mt-1 block text-[13.5px] leading-snug text-body">{p.q}</span>
                        </span>
                      </motion.button>
                    ))}
                  </div>
                </div>
              </motion.div>
            ) : (
              <motion.div key="chat" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={fade} className="flex min-h-0 flex-1 flex-col">
                <MessageList mood={mood} onFollowup={ask} quietAvatars={wide} />
              </motion.div>
            )}
          </AnimatePresence>
        </LayoutGroup>

        <div className="shrink-0 pt-2 pb-2">
          <div className="mx-auto max-w-[760px]">
            <OfflineNote className="mb-2 px-3" />
            <Composer id="chat-in-p" onSend={ask} onTyping={setTyping} autoFocus />
            <p className="mt-2 text-center text-[12.5px] text-muted">Rəqəmlər analiz nəticələrindən götürülür; Qənaətçi onları izah edir.</p>
          </div>
        </div>
      </section>
    </div>
  )
}
