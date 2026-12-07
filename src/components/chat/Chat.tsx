import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useLocation } from 'react-router-dom'
import { AnimatePresence, motion } from 'framer-motion'
import { ArrowUp, Check, Copy, RotateCcw, Square, WifiOff } from 'lucide-react'
import { api } from '../../lib/api'
import type { ChatResponse } from '../../lib/types'
import { getState, refreshAI, subscribe as subscribeApp, useApp } from '../../state/store'
import { AnswerView, Markdown } from './AnswerView'
import { Mascot, type MascotMood } from './Mascot'

export const GREETING =
  'Salam! Mən Qənaətçiyəm. Binanızın enerji istehlakını birlikdə araşdıraq: harada israf olduğunu, mümkün səbəbləri və necə qənaət edə biləcəyinizi izah edə bilərəm.'

export interface Msg {
  role: 'user' | 'assistant'
  content: string
  res?: ChatResponse
  error?: string
  aborted?: boolean
  streaming?: boolean
  startedAt?: number
  /** true while building data is being looked up for this answer (from the backend's routing events) */
  fetching?: boolean
}

/* ------------------------------------------------------------------ shared conversation store
 * One conversation shared by the floating widget and the assistant page. Every state change here
 * comes from the real request (fetch start, streamed tokens, final fact-checked answer, error, abort). */
let msgs: Msg[] = []
let busy = false
let ctrl: AbortController | null = null
let doneAt = 0
let warming = false
const subs = new Set<() => void>()
const emit = () => subs.forEach((f) => f())
const subscribe = (f: () => void) => {
  subs.add(f)
  return () => {
    subs.delete(f)
  }
}
export const useChat = () => useSyncExternalStore(subscribe, () => msgs)
export const useBusy = () => useSyncExternalStore(subscribe, () => busy)
const useDoneAt = () => useSyncExternalStore(subscribe, () => doneAt)
const useWarming = () => useSyncExternalStore(subscribe, () => warming)

let startedAt = 0
/** Cancels the running answer. Ignored in the first 700 ms: the stop button appears where the send button was,
 * so a double-click on "send" must not cancel the request it just started. */
export function stopChat() {
  if (performance.now() - startedAt < 700) return
  ctrl?.abort()
}

export function clearChat() {
  if (busy) {
    // start fresh even mid-answer: cancel the request, then clear once it has settled
    const off = subscribe(() => {
      if (!busy) {
        off()
        msgs = []
        emit()
      }
    })
    ctrl?.abort()
    return
  }
  msgs = []
  doneAt = 0
  emit()
}

function patchLast(p: Partial<Msg>) {
  msgs = [...msgs.slice(0, -1), { ...msgs[msgs.length - 1], ...p }]
}

/** Friendly wording for transport errors; the original message stays available as a tooltip. */
function friendly(e: Error): string {
  const m = e.message || ''
  if (/qoşulmaq mümkün olmadı|Failed to fetch|NetworkError/i.test(m)) return 'Serverlə əlaqə qurulmadı. Bir az sonra yenidən cəhd edin.'
  if (/yarımçıq/i.test(m)) return 'Cavab yarımçıq qaldı. Yenidən cəhd edin.'
  if ((e as { status?: number }).status === 429 && m) return m // fair-use limit of the public demo, already in Azerbaijani
  return 'Cavab hazırlanarkən xəta baş verdi. Yenidən cəhd edin.'
}

export async function sendChat(text: string, page: string) {
  if (busy || !text.trim()) return
  const history = [...msgs, { role: 'user' as const, content: text.trim() }]
    .filter((m) => !m.error)
    .map((m) => ({ role: m.role, content: m.role === 'assistant' ? (m.res?.answer.answer_az ?? m.content) : m.content }))
  msgs = [...msgs, { role: 'user', content: text.trim() }, { role: 'assistant', content: '', streaming: true, startedAt: performance.now() }]
  busy = true
  emit()
  ctrl = new AbortController()
  startedAt = performance.now()
  // batch token updates to one render per frame
  let pending = ''
  let raf = 0
  const flush = () => {
    raf = 0
    if (!pending) return
    patchLast({ content: msgs[msgs.length - 1].content + pending })
    pending = ''
    emit()
  }
  try {
    const res = await api.chatStream(
      history,
      page,
      getState().pageState,
      (piece) => {
        pending += piece
        if (!raf) raf = requestAnimationFrame(flush)
      },
      ctrl.signal,
      (p) => {
        const want = !!(p.fetching || p.analytic)
        if (msgs[msgs.length - 1].fetching !== want) {
          patchLast({ fetching: want })
          emit()
        }
      },
    )
    if (raf) cancelAnimationFrame(raf)
    patchLast({ content: res.answer.answer_az, res, streaming: false, fetching: false })
    doneAt = Date.now()
    // allowlisted Wattson Live command (validated again by the app before navigating)
    if (res.action && res.action.type === 'live') window.dispatchEvent(new CustomEvent('wattson:live', { detail: res.action }))
    if (!res.ok) refreshAI()
  } catch (e) {
    if (raf) cancelAnimationFrame(raf)
    const partial = msgs[msgs.length - 1].content + pending
    const aborted = (e as Error).name === 'AbortError'
    patchLast({ content: partial, streaming: false, fetching: false, aborted, error: aborted ? 'Cavab dayandırıldı.' : friendly(e as Error) })
    if (!aborted) refreshAI()
  } finally {
    busy = false
    ctrl = null
    emit()
  }
}

/** Re-asks the question behind the last (failed or stopped) answer. */
export function retryLast(page: string) {
  if (busy) return
  const i = msgs.length - 1
  if (i < 1 || msgs[i].role !== 'assistant' || msgs[i - 1].role !== 'user') return
  const q = msgs[i - 1].content
  msgs = msgs.slice(0, i - 1)
  emit()
  sendChat(q, page)
}

/* ------------------------------------------------------------------ availability (real backend health) */

export type Availability = 'checking' | 'online' | 'preparing' | 'offline'
export const AVAIL_LABEL: Record<Availability, string> = {
  checking: 'Yoxlanılır',
  online: 'Onlayn',
  preparing: 'Hazırlanır',
  offline: 'Müvəqqəti əlçatan deyil',
}

export function useAvailability(): Availability {
  const ai = useApp((s) => s.ai)
  const w = useWarming()
  if (!ai) return 'checking'
  if (!ai.model_available) return 'offline'
  if (w) return 'preparing'
  return 'online'
}

/** Loads the local model into memory in the background when it is installed but not loaded yet (once per session). */
let warmedOnce = false
export async function ensureModelReady() {
  await refreshAI()
  const ai = getState().ai
  if (warmedOnce || !ai?.model_available || ai.loaded) return
  warmedOnce = true
  warming = true
  emit()
  try {
    await api.aiWarmup()
    await refreshAI()
  } catch {
    /* health check below reports the real state */
  } finally {
    warming = false
    emit()
  }
}

export function StatusDot({ state, className = '' }: { state: Availability; className?: string }) {
  const color = state === 'online' ? 'bg-brand' : state === 'preparing' ? 'bg-[#D99A25]' : state === 'offline' ? 'bg-danger' : 'bg-muted'
  return (
    <span className={`relative inline-flex size-2 ${className}`}>
      {state === 'preparing' && <span className={`absolute inset-0 animate-ping rounded-full ${color} opacity-50 motion-reduce:hidden`} />}
      <span className={`relative inline-block size-2 rounded-full ${color}`} />
    </span>
  )
}

/* ------------------------------------------------------------------ mascot mood from the real lifecycle */

export function useMascotMood(typing = false): MascotMood {
  const list = useChat()
  const isBusy = useBusy()
  const finished = useDoneAt()
  const [, tick] = useState(0)
  const since = Date.now() - finished
  const flashing = finished > 0 && since < 1800
  useEffect(() => {
    if (!flashing) return
    const t = window.setTimeout(() => tick((x) => x + 1), 1800 - since + 20)
    return () => window.clearTimeout(t)
  }, [flashing, since])
  const last = list[list.length - 1]
  if (isBusy) return last?.content ? 'responding' : 'thinking'
  if (typing) return 'listening'
  if (last?.role === 'assistant' && ((last.error && !last.aborted) || (last.res && !last.res.ok))) return 'error'
  if (flashing) return 'done'
  return 'idle'
}

/* ------------------------------------------------------------------ messages */

function Thinking({ since, fetching }: { since: number; fetching?: boolean }) {
  const [s, setS] = useState(0)
  useEffect(() => {
    const t = window.setInterval(() => setS(Math.floor((performance.now() - since) / 1000)), 1000)
    return () => window.clearInterval(t)
  }, [since])
  return (
    <span className="flex items-center gap-2.5 text-[14.5px] text-body" role="status">
      {fetching ? 'Məlumatları araşdırıram' : 'Düşünürəm'}
      <span className="typing flex gap-[3px] text-[18px] leading-none text-brand" aria-hidden>
        <span>•</span>
        <span>•</span>
        <span>•</span>
      </span>
      {s >= 5 && <span className="num text-[13px] text-muted">{s} san</span>}
    </span>
  )
}

function CopyButton({ text }: { text: string }) {
  const [ok, setOk] = useState(false)
  return (
    <button
      className="inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-[13px] text-muted transition-colors hover:bg-page hover:text-heading"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          setOk(true)
          window.setTimeout(() => setOk(false), 1600)
        } catch {
          /* clipboard blocked: nothing to do */
        }
      }}
      aria-label="Cavabı kopyala"
    >
      {ok ? <Check size={14} className="text-brand" /> : <Copy size={14} />}
      {ok ? 'Kopyalandı' : 'Kopyala'}
    </button>
  )
}

export function MessageList({ compact = false, mood, onFollowup, quietAvatars = false }: { compact?: boolean; mood: MascotMood; onFollowup: (q: string) => void; quietAvatars?: boolean }) {
  const list = useChat()
  const isBusy = useBusy()
  const { pathname } = useLocation()
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const last = list[list.length - 1]
  // follow the stream only while the reader is at the bottom
  useLayoutEffect(() => {
    const el = scroller.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [list.length, last?.content.length, last?.res])
  useEffect(() => {
    stick.current = true
    const el = scroller.current
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }, [list.length])
  const avatar = compact ? 26 : 32
  return (
    <div
      ref={scroller}
      onScroll={(e) => {
        const el = e.currentTarget
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
      }}
      className={`scroll-thin min-h-0 flex-1 overflow-y-auto overscroll-contain ${compact ? 'px-4 py-4' : 'px-1 py-6 sm:px-2'}`}
      aria-live="polite"
    >
      <div className={`mx-auto space-y-7 ${compact ? '' : 'max-w-[760px]'}`}>
        {list.map((m, i) => {
          const isLast = i === list.length - 1
          if (m.role === 'user')
            return (
              <motion.div key={i} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2 }} className="flex justify-end">
                <div className={`max-w-[85%] rounded-[20px] rounded-br-[6px] bg-brand-soft px-4 py-2.5 leading-relaxed whitespace-pre-wrap text-heading ${compact ? 'text-[14px]' : 'text-[15px]'}`}>{m.content}</div>
              </motion.div>
            )
          const failed = !!m.error
          return (
            <motion.div key={i} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2 }} className="flex gap-3">
              <Mascot size={avatar} animated={isLast && !quietAvatars} mood={isLast && !quietAvatars ? mood : 'idle'} float={false} className="mt-[-2px] shrink-0" />
              <div className={`min-w-0 flex-1 leading-relaxed text-heading ${compact ? 'text-[14px]' : 'text-[15.5px]'}`}>
                {m.res ? (
                  <AnswerView res={m.res} compact={compact} />
                ) : m.content ? (
                  <Markdown text={m.content} caret={m.streaming} />
                ) : m.streaming ? (
                  <Thinking since={m.startedAt ?? performance.now()} fetching={m.fetching} />
                ) : null}
                {failed && (
                  <div className={`flex flex-wrap items-center gap-x-3 gap-y-1 text-[14px] ${m.content ? 'mt-3' : ''} ${m.aborted ? 'text-muted' : 'text-[#9A3B3B]'}`}>
                    <span title={m.error}>{m.error}</span>
                  </div>
                )}
                {!m.streaming && (
                  <div className="mt-2 -ml-2.5 flex flex-wrap items-center gap-1">
                    {(m.res?.answer.answer_az || m.content) && <CopyButton text={m.res?.answer.answer_az ?? m.content} />}
                    {isLast && !isBusy && (failed || (m.res && !m.res.ok)) && (
                      <button className="inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-[13px] font-medium text-brand hover:bg-brand-soft" onClick={() => retryLast(pathname)}>
                        <RotateCcw size={14} /> Yenidən cəhd et
                      </button>
                    )}
                  </div>
                )}
                {isLast && !isBusy && m.res && m.res.answer.suggested_followups.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {m.res.answer.suggested_followups.slice(0, 3).map((s) => (
                      <button key={s} className="rounded-full border border-border bg-surface px-3.5 py-1.5 text-left text-[13.5px] text-body transition-colors hover:border-brand/30 hover:text-heading" onClick={() => onFollowup(s)}>
                        {s}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </motion.div>
          )
        })}
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ composer */

export function Composer({
  onSend,
  onTyping,
  compact = false,
  autoFocus = false,
  id,
}: {
  onSend: (text: string) => void
  onTyping?: (typing: boolean) => void
  compact?: boolean
  autoFocus?: boolean
  id: string
}) {
  const isBusy = useBusy()
  const [text, setText] = useState('')
  const [focus, setFocus] = useState(false)
  const ta = useRef<HTMLTextAreaElement>(null)
  const max = compact ? 120 : 200
  useLayoutEffect(() => {
    const el = ta.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, max)}px`
  }, [text, max])
  const typing = focus && text.trim().length > 0
  useEffect(() => onTyping?.(typing), [typing, onTyping])
  const submit = () => {
    if (isBusy || !text.trim()) return
    onSend(text)
    setText('')
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <div
        className={`flex items-end gap-2 rounded-[28px] border bg-surface p-2 pl-5 transition-[border-color,box-shadow] duration-200 ${
          focus ? 'border-brand/40 shadow-[0_6px_28px_rgba(23,107,73,0.10)]' : 'border-border shadow-[var(--shadow-ds)]'
        }`}
      >
        <label className="sr-only" htmlFor={id}>
          Sual
        </label>
        <textarea
          id={id}
          ref={ta}
          rows={1}
          autoFocus={autoFocus}
          className={`scroll-thin flex-1 resize-none bg-transparent py-2.5 leading-relaxed text-heading outline-none placeholder:text-muted ${compact ? 'min-h-[40px] text-[14px]' : 'min-h-[44px] text-[15.5px]'}`}
          placeholder="Enerji haqqında istədiyinizi soruşun..."
          value={text}
          onFocus={() => setFocus(true)}
          onBlur={() => setFocus(false)}
          onChange={(e) => setText(e.target.value.slice(0, 1500))}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              submit()
            }
          }}
        />
        <AnimatePresence mode="wait" initial={false}>
          {isBusy ? (
            <motion.button
              key="stop"
              type="button"
              initial={{ scale: 0.8, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.8, opacity: 0 }}
              transition={{ duration: 0.12 }}
              className={`grid shrink-0 place-items-center rounded-full bg-heading text-white hover:bg-[#1F3F33] ${compact ? 'size-10' : 'size-11'}`}
              onClick={stopChat}
              aria-label="Cavabı dayandır"
              title="Dayandır"
            >
              <Square size={13} fill="currentColor" />
            </motion.button>
          ) : (
            <motion.button
              key="send"
              type="submit"
              initial={{ scale: 0.8, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.8, opacity: 0 }}
              transition={{ duration: 0.12 }}
              className={`grid shrink-0 place-items-center rounded-full bg-brand text-white transition-[background-color,opacity] hover:bg-brand-hover disabled:opacity-30 ${compact ? 'size-10' : 'size-11'}`}
              disabled={!text.trim()}
              aria-label="Göndər"
            >
              <ArrowUp size={19} strokeWidth={2.3} />
            </motion.button>
          )}
        </AnimatePresence>
      </div>
    </form>
  )
}

export function OfflineNote({ className = '' }: { className?: string }) {
  const state = useAvailability()
  if (state !== 'offline') return null
  return (
    <div className={`flex items-start gap-2 text-[13px] leading-snug text-[#7A5210] ${className}`}>
      <WifiOff size={14} className="mt-0.5 shrink-0" />
      <span>Qənaətçi müvəqqəti əlçatan deyil. Suallara analiz nəticələrinə əsaslanan qısa cavablar veriləcək.</span>
    </div>
  )
}

/* ------------------------------------------------------------------ compact panel (floating widget) */

const QUICK = ['Binada ən böyük enerji israfı haradadır?', 'İllik nə qədər qənaət etmək mümkündür?', 'Qeyri-iş günlərində hansı problemlər var?']

export function ChatPanel({ onMood }: { onMood?: (m: MascotMood) => void }) {
  const list = useChat()
  const analysis = useApp((s) => s.analysis)
  const { pathname } = useLocation()
  const [typing, setTyping] = useState(false)
  const mood = useMascotMood(typing)
  useEffect(() => onMood?.(mood), [mood, onMood])
  const ask = (q: string) => sendChat(q, pathname)
  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      {list.length === 0 ? (
        <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-5 py-5">
          <p className="text-[14px] leading-relaxed text-heading">{GREETING}</p>
          {!analysis && <p className="mt-2 text-[13px] text-body">Hələ aktiv analiz yoxdur — əvvəlcə məlumat yükləyin.</p>}
          <div className="mt-4 flex flex-col items-start gap-2">
            {QUICK.map((s) => (
              <button key={s} className="rounded-full border border-border bg-surface px-3.5 py-2 text-left text-[13.5px] text-body transition-colors hover:border-brand/30 hover:text-heading" onClick={() => ask(s)}>
                {s}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <MessageList compact mood={mood} onFollowup={ask} />
      )}
      <div className="px-3 pt-1 pb-3">
        <OfflineNote className="mb-2 px-2" />
        <Composer id="chat-in-w" compact onSend={ask} onTyping={setTyping} />
      </div>
    </div>
  )
}

// A conversation about one analysis must not carry its figures over to another dataset: when the active analysis is
// replaced (new dataset analysed, another one reopened, or a new analysis started), the conversation starts fresh.
let chatFor: string | null | undefined
subscribeApp(() => {
  const s = getState()
  if (s.lifecycle === null) return
  const id = s.analysis?.analysis_id ?? null
  if (chatFor === undefined) {
    chatFor = id
    return
  }
  if (id !== chatFor) {
    const prev = chatFor
    chatFor = id
    if (prev !== null) clearChat()
  }
})
