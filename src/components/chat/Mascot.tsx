import { useEffect, useId, useRef, useState } from 'react'
import { motion, useReducedMotion, type Transition } from 'framer-motion'

/**
 * Qənaətçi — Wattson AI's assistant mascot: a chubby little robot with a forest-green visor,
 * expressive mint eyes, small arms and a lightning badge on its chest.
 *
 * The expression follows the real chat lifecycle (`mood`); nothing here starts or fakes work.
 *  idle       gentle float, occasional blink, small antenna sway
 *  listening  the user is typing: head tilts slightly, eyes look down at the composer
 *  thinking   a request is in flight and no text has arrived yet: eyes scan, antenna pulses, thought dots
 *  responding text is streaming in: happy eyes, mouth moves
 *  done       just finished: a short wide smile (the caller returns to idle)
 *  error      the request failed: concerned brows and a small frown
 * Under prefers-reduced-motion every loop stops; only the static expression changes.
 */
export type MascotMood = 'idle' | 'listening' | 'thinking' | 'responding' | 'done' | 'error'

const MOUTH = {
  smile: 'M44 45.2 Q48 48.6 52 45.2',
  wide: 'M42.8 44.6 Q48 50.6 53.2 44.6',
  open: 'M44 44.8 Q48 50.2 52 44.8',
  flat: 'M44.8 46 Q48 46.8 51.2 46',
  frown: 'M44.6 47.4 Q48 44.6 51.4 47.4',
}

export function Mascot({
  size = 56,
  animated = true,
  mood = 'idle',
  track = false,
  float,
  ambient = false,
  reactKey = 0,
  className = '',
}: {
  size?: number
  /** false renders a still robot (only the expression for `mood`). */
  animated?: boolean
  mood?: MascotMood
  /** 'always': eyes follow the pointer anywhere on the page; 'hover': only while hovered; false: never. */
  track?: 'always' | 'hover' | false
  /** idle float; defaults to on for large mascots, off for small avatars (no constant motion while reading). */
  float?: boolean
  /** occasional unprompted gestures (a wave, a head tilt) for the large persistent character. */
  ambient?: boolean
  /** change this value (e.g. on click) to play a short happy reaction. */
  reactKey?: number
  className?: string
}) {
  const uid = useId().replace(/:/g, '')
  const reduce = useReducedMotion()
  const live = animated && !reduce
  const ref = useRef<SVGSVGElement>(null)
  const [look, setLook] = useState({ x: 0, y: 0 })
  const [hover, setHover] = useState(false)
  const [blink, setBlink] = useState(false)
  const [sway, setSway] = useState(0)
  const doFloat = live && (float ?? size >= 48)
  const [tilt, setTilt] = useState(0)
  const [waving, setWaving] = useState(false)
  const [joy, setJoy] = useState(false)

  // short happy reaction when poked (reactKey changes)
  useEffect(() => {
    if (!reactKey) return
    setJoy(true)
    const t = window.setTimeout(() => setJoy(false), 1300)
    return () => window.clearTimeout(t)
  }, [reactKey])

  // ambient life while idle: an occasional head tilt and, more rarely, a wave
  useEffect(() => {
    if (!live || !ambient || mood !== 'idle') return setTilt(0)
    let t1: number, t2: number
    const tiltLoop = () => {
      t1 = window.setTimeout(() => {
        setTilt(Math.random() < 0.55 ? 0 : (Math.random() < 0.5 ? -1 : 1) * (2.5 + Math.random() * 2))
        tiltLoop()
      }, 4500 + Math.random() * 5000)
    }
    const waveLoop = () => {
      t2 = window.setTimeout(() => {
        setWaving(true)
        window.setTimeout(() => setWaving(false), 1200)
        waveLoop()
      }, 16000 + Math.random() * 18000)
    }
    tiltLoop()
    waveLoop()
    return () => {
      window.clearTimeout(t1)
      window.clearTimeout(t2)
    }
  }, [live, ambient, mood])

  // occasional, irregular blinking (paused while thinking: the eyes are scanning)
  useEffect(() => {
    if (!live || mood === 'thinking') return
    let t: number
    const next = () => {
      t = window.setTimeout(() => {
        setBlink(true)
        window.setTimeout(() => setBlink(false), 140)
        // now and then a double blink
        if (Math.random() < 0.18) window.setTimeout(() => setBlink(true), 300), window.setTimeout(() => setBlink(false), 430)
        next()
      }, 2600 + Math.random() * 4200)
    }
    next()
    return () => window.clearTimeout(t)
  }, [live, mood])

  // small, irregular antenna sway while idle
  useEffect(() => {
    if (!live || mood !== 'idle') return setSway(0)
    const id = window.setInterval(() => setSway((Math.random() - 0.5) * 12), 3800)
    return () => window.clearInterval(id)
  }, [live, mood])

  // eyes follow the pointer, within a small range
  const following = live && (track === 'always' || (track === 'hover' && hover)) && (mood === 'idle' || mood === 'listening' || mood === 'done')
  useEffect(() => {
    if (!following) return setLook({ x: 0, y: 0 })
    let raf = 0
    const on = (e: PointerEvent) => {
      if (raf) return
      raf = requestAnimationFrame(() => {
        raf = 0
        const r = ref.current?.getBoundingClientRect()
        if (!r) return
        const dx = e.clientX - (r.left + r.width / 2)
        const dy = e.clientY - (r.top + r.height * 0.4)
        const d = Math.hypot(dx, dy) || 1
        const k = Math.min(1, d / 260)
        setLook({ x: (dx / d) * 2.4 * k, y: (dy / d) * 1.8 * k })
      })
    }
    window.addEventListener('pointermove', on)
    return () => {
      window.removeEventListener('pointermove', on)
      if (raf) cancelAnimationFrame(raf)
    }
  }, [following])

  const green = '#176B49'
  const deep = '#11563A'
  const mint = '#E8F3EC'
  const fb = { transformBox: 'fill-box' as const, transformOrigin: 'center' }
  const soft: Transition = { type: 'spring', stiffness: 170, damping: 18 }

  const eyeTarget =
    mood === 'thinking'
      ? live
        ? { x: [-2.2, 2.2, -2.2], y: -1.4, transition: { duration: 2.4, repeat: Infinity, ease: 'easeInOut' as const } }
        : { x: 1.6, y: -1.4 }
      : mood === 'listening'
        ? { x: look.x * 0.5, y: 1.4 + look.y * 0.3, transition: soft }
        : { x: look.x, y: look.y, transition: soft }
  const happy = joy || mood === 'responding' || mood === 'done' || (hover && mood === 'idle')
  const eyeScale = blink ? 0.1 : joy || mood === 'done' ? 0.5 : mood === 'responding' ? 0.78 : mood === 'error' ? 0.82 : 1
  const mouth =
    mood === 'error' ? MOUTH.frown : mood === 'thinking' ? MOUTH.flat : joy || mood === 'done' || (hover && mood === 'idle') ? MOUTH.wide : MOUTH.smile

  return (
    <svg
      ref={ref}
      viewBox="0 0 96 96"
      width={size}
      height={size}
      className={`overflow-visible ${className}`}
      role="img"
      aria-label="Qənaətçi"
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
    >
      <defs>
        <linearGradient id={`${uid}-visor`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={green} />
          <stop offset="1" stopColor={deep} />
        </linearGradient>
      </defs>
      {/* ground shadow */}
      <motion.ellipse
        cx="48"
        cy="90"
        rx="17"
        ry="2.6"
        fill="#142E24"
        style={fb}
        initial={false}
        animate={doFloat ? { scaleX: [1, 0.9, 1], opacity: [0.08, 0.05, 0.08] } : { scaleX: 1, opacity: 0.08 }}
        transition={doFloat ? { duration: 3.6, repeat: Infinity, ease: 'easeInOut' } : { duration: 0.3 }}
      />
      <motion.g initial={false} animate={doFloat ? { y: [0, -1.8, 0] } : { y: 0 }} transition={doFloat ? { duration: 3.6, repeat: Infinity, ease: 'easeInOut' } : { duration: 0.3 }}>
        <motion.g
          style={{ transformBox: 'view-box', transformOrigin: '48px 86px' }}
          initial={false}
          animate={joy && live ? { y: [0, -9, 0, -3, 0], scaleY: [1, 1.03, 0.96, 1.01, 1], transition: { duration: 0.9, ease: 'easeOut' } } : { y: 0, scaleY: 1 }}
        >
        <motion.g
          style={{ transformBox: 'view-box', transformOrigin: '48px 84px' }}
          initial={false}
          animate={{ rotate: mood === 'listening' && live ? -4 : mood === 'error' ? 2 : live ? tilt : 0 }}
          transition={soft}
        >
          {/* antenna */}
          <motion.g style={{ transformBox: 'view-box', transformOrigin: '48px 19.5px' }} initial={false} animate={{ rotate: joy && live ? [0, -14, 12, -6, 0] : mood === 'listening' ? 6 : sway }} transition={{ type: 'spring', stiffness: 60, damping: 8 }}>
            <path d="M48 19.5V12" stroke={green} strokeWidth="2.6" strokeLinecap="round" />
            <motion.circle
              cx="48"
              cy="9.5"
              r="4.2"
              stroke={green}
              strokeWidth="2.2"
              style={fb}
              initial={false}
              animate={
                mood === 'thinking'
                  ? live
                    ? { fill: [mint, '#9FD3B4', mint], scale: [1, 1.18, 1], transition: { duration: 1.3, repeat: Infinity, ease: 'easeInOut' } }
                    : { fill: '#9FD3B4', scale: 1 }
                  : { fill: mood === 'error' ? '#F6D9D9' : mint, scale: 1 }
              }
            />
          </motion.g>
          {/* thought dots */}
          {mood === 'thinking' &&
            [0, 1, 2].map((i) => (
              <motion.circle
                key={i}
                cx={60 + i * 6.5}
                cy={12 - i * 3}
                r={1.5 + i * 0.5}
                fill={green}
                initial={{ opacity: 0 }}
                animate={live ? { opacity: [0.15, 0.85, 0.15] } : { opacity: 0.5 }}
                transition={live ? { duration: 1.2, repeat: Infinity, delay: i * 0.2 } : undefined}
              />
            ))}
          {/* arms (behind the body); the right one waves on hover */}
          <rect x="19" y="58" width="11" height="17" rx="5.5" fill={mint} stroke={green} strokeWidth="2.4" transform="rotate(18 24.5 58)" />
          <motion.g style={{ transformBox: 'view-box', transformOrigin: '71.5px 59px' }} initial={false} animate={live && (joy || ((hover || waving) && mood === 'idle')) ? { rotate: [0, -38, -18, -38, 0] } : { rotate: 0 }} transition={{ duration: 1.1, ease: 'easeInOut' }}>
            <rect x="66" y="58" width="11" height="17" rx="5.5" fill={mint} stroke={green} strokeWidth="2.4" transform="rotate(-18 71.5 58)" />
          </motion.g>
          {/* body */}
          <rect x="27" y="52" width="42" height="33" rx="16.5" fill="#FFFFFF" stroke={green} strokeWidth="2.6" />
          <ellipse cx="48" cy="72" rx="13" ry="8.5" fill={mint} />
          {/* lightning badge */}
          <circle cx="48" cy="69.5" r="7.4" fill={green} />
          <path d="M49.6 63.8l-5 7h3.3l-1.4 5.1 5.3-7.3h-3.4z" fill="#FFFFFF" />
          {/* head */}
          <rect x="16" y="18.5" width="64" height="41" rx="20.5" fill="#FFFFFF" stroke={green} strokeWidth="2.6" />
          <circle cx="16.5" cy="39" r="3.6" fill={mint} stroke={green} strokeWidth="2.2" />
          <circle cx="79.5" cy="39" r="3.6" fill={mint} stroke={green} strokeWidth="2.2" />
          {/* visor */}
          <rect x="24" y="26" width="48" height="26" rx="13" fill={`url(#${uid}-visor)`} />
          <path d="M30 30.5c3-2 7-2.8 11-2.8" stroke="#FFFFFF" strokeOpacity=".22" strokeWidth="2" strokeLinecap="round" fill="none" />
          {/* concerned brows */}
          <motion.g initial={false} animate={{ opacity: mood === 'error' ? 1 : 0 }} transition={{ duration: 0.2 }}>
            <path d="M34.6 31.6 L42.6 29.8" stroke={mint} strokeWidth="1.8" strokeLinecap="round" />
            <path d="M53.4 29.8 L61.4 31.6" stroke={mint} strokeWidth="1.8" strokeLinecap="round" />
          </motion.g>
          {/* eyes: outer group looks around, inner group blinks / squints */}
          <motion.g initial={false} animate={eyeTarget}>
            <motion.g style={{ transformBox: 'view-box', transformOrigin: '48px 38.5px' }} initial={false} animate={{ scaleY: eyeScale }} transition={{ duration: blink ? 0.07 : 0.18 }}>
              <ellipse cx="39" cy="38.5" rx="4.6" ry="5.6" fill={mint} />
              <ellipse cx="57" cy="38.5" rx="4.6" ry="5.6" fill={mint} />
              <circle cx="40.6" cy="36.4" r="1.6" fill="#FFFFFF" />
              <circle cx="58.6" cy="36.4" r="1.6" fill="#FFFFFF" />
            </motion.g>
          </motion.g>
          {/* cheeks + mouth */}
          <motion.g initial={false} animate={{ opacity: happy ? 0.6 : 0.35 }}>
            <ellipse cx="31.5" cy="45" rx="3" ry="1.8" fill={mint} />
            <ellipse cx="64.5" cy="45" rx="3" ry="1.8" fill={mint} />
          </motion.g>
          <motion.path
            stroke={mint}
            strokeWidth="2.2"
            strokeLinecap="round"
            fill="none"
            initial={false}
            animate={
              mood === 'responding' && live
                ? { d: [MOUTH.smile, MOUTH.open, MOUTH.smile], transition: { duration: 0.5, repeat: Infinity, ease: 'easeInOut' } }
                : { d: mood === 'responding' ? MOUTH.open : mouth, transition: { duration: 0.25 } }
            }
          />
          {/* a few small sparkles on a poke */}
          {joy &&
            live &&
            [
              [14, 18, 0],
              [82, 16, 0.08],
              [86, 34, 0.16],
            ].map(([x, y, delay]) => (
              <motion.path
                key={x}
                d={`M${x} ${y - 3.2}v6.4M${x - 3.2} ${y}h6.4`}
                stroke={green}
                strokeWidth="1.8"
                strokeLinecap="round"
                style={fb}
                initial={{ opacity: 0, scale: 0.4 }}
                animate={{ opacity: [0, 1, 0], scale: [0.4, 1.1, 0.8] }}
                transition={{ duration: 0.9, delay }}
              />
            ))}
        </motion.g>
        </motion.g>
      </motion.g>
    </svg>
  )
}
