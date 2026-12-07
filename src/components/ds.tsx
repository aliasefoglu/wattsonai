import { useEffect, useId, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'framer-motion'
import { ChevronDown, X, type LucideIcon } from 'lucide-react'

/** Page header used by every analytical page: 30–34 px heading, one line of context, optional actions. */
export function PageTitle({ title, sub, actions }: { title: string; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
      <div className="min-w-0">
        <h1 className="text-[30px] leading-tight font-semibold tracking-[-0.8px] text-heading sm:text-[34px]">{title}</h1>
        {sub && <p className="mt-2 text-[15px] leading-relaxed text-body">{sub}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  )
}

/** Progressive disclosure: secondary or technical content stays one click away. */
export function Disclosure({
  title,
  hint,
  icon: Icon,
  defaultOpen = false,
  children,
}: {
  title: string
  hint?: string
  icon?: LucideIcon
  defaultOpen?: boolean
  children: ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)
  const id = useId()
  return (
    <section className="rounded-[18px] border border-border bg-surface">
      <button className="flex w-full items-center justify-between gap-4 px-5 py-4 text-left sm:px-6" aria-expanded={open} aria-controls={id} onClick={() => setOpen((v) => !v)}>
        <span className="flex min-w-0 items-center gap-3">
          {Icon && (
            <span className="grid size-9 shrink-0 place-items-center rounded-[10px] bg-brand-soft text-brand">
              <Icon size={17} strokeWidth={1.8} aria-hidden />
            </span>
          )}
          <span className="min-w-0">
            <span className="block text-[16px] font-semibold text-heading">{title}</span>
            {hint && <span className="mt-0.5 block text-[13px] text-body">{hint}</span>}
          </span>
        </span>
        <span className="grid size-8 shrink-0 place-items-center rounded-full bg-page text-body">
          <ChevronDown size={17} className={`transition-transform duration-200 ${open ? 'rotate-180' : ''}`} aria-hidden />
        </span>
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div id={id} initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.2 }} className="overflow-hidden">
            <div className="border-t border-border px-5 py-5 sm:px-6">{children}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  )
}

type Tone = 'default' | 'brand' | 'danger' | 'forecast' | 'warning'
const TONE: Record<Tone, { card: string; value: string; tag: string }> = {
  default: { card: 'bg-surface border border-border', value: 'text-heading', tag: 'text-muted' },
  brand: { card: 'bg-brand-soft border border-[#D3E7DA]', value: 'text-brand', tag: 'text-brand' },
  danger: { card: 'bg-surface border border-border', value: 'text-danger', tag: 'text-muted' },
  forecast: { card: 'bg-surface border border-border', value: 'text-forecast', tag: 'text-forecast' },
  warning: { card: 'bg-warning-soft border border-[#F3E2C2]', value: 'text-[#8A5D14]', tag: 'text-[#8A5D14]' },
}

/** Metric card: label, provenance tag, 30–36 px tabular value, one supporting line. */
export function Metric({ label, tag, value, unit, note, tone = 'default', icon: Icon }: { label: string; tag?: string; value: ReactNode; unit?: string; note?: ReactNode; tone?: Tone; icon?: LucideIcon }) {
  const t = TONE[tone]
  return (
    <div className={`flex min-w-0 flex-col rounded-[18px] p-5 sm:p-6 ${t.card}`}>
      <div className="flex items-start justify-between gap-3">
        <span className="flex items-center gap-2 text-[14px] font-medium text-heading">
          {Icon && <Icon size={16} strokeWidth={1.8} className="text-muted" aria-hidden />}
          {label}
        </span>
        {tag && <span className={`shrink-0 text-[12px] ${t.tag}`}>{tag}</span>}
      </div>
      <div className="mt-4 flex flex-wrap items-baseline gap-x-2">
        <span className={`num text-[30px] leading-none font-semibold tracking-[-0.8px] sm:text-[34px] ${t.value}`}>{value}</span>
        {unit && <span className="text-[14px] text-body">{unit}</span>}
      </div>
      {note && <div className="mt-2.5 text-[13px] leading-relaxed text-body">{note}</div>}
    </div>
  )
}

/** Modal dialog (portal) for simulations and settings that should not crowd the default view. */
export function Dialog({ open, onClose, title, sub, wide = false, children }: { open: boolean; onClose: () => void; title: string; sub?: ReactNode; wide?: boolean; children: ReactNode }) {
  useEffect(() => {
    if (!open) return
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    document.addEventListener('keydown', k)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', k)
      document.body.style.overflow = prev
    }
  }, [open, onClose])
  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div className="fixed inset-0 z-[80] flex items-end justify-center bg-[rgba(20,46,36,0.28)] p-0 sm:items-center sm:p-6" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label={title}
            initial={{ y: 16, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 12, opacity: 0 }}
            transition={{ duration: 0.18 }}
            className={`flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-[20px] bg-surface shadow-[var(--shadow-pop)] sm:rounded-[20px] ${wide ? 'sm:max-w-[1040px]' : 'sm:max-w-[680px]'}`}
          >
            <div className="flex items-start justify-between gap-4 border-b border-border px-5 py-4 sm:px-6">
              <div className="min-w-0">
                <h2 className="text-[18px] font-semibold text-heading">{title}</h2>
                {sub && <p className="mt-0.5 text-[13px] text-body">{sub}</p>}
              </div>
              <button onClick={onClose} className="grid size-9 shrink-0 place-items-center rounded-full text-body hover:bg-page hover:text-heading" aria-label="Bağla">
                <X size={18} />
              </button>
            </div>
            <div className="scroll-thin overflow-y-auto px-5 py-5 sm:px-6">{children}</div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  )
}

/** Small inline state (e.g. a section that has no data for this dataset): icon, heading, one sentence. */
export function InlineState({ icon: Icon, title, text, action, tone = 'brand' }: { icon: LucideIcon; title: string; text: ReactNode; action?: ReactNode; tone?: 'brand' | 'warning' }) {
  return (
    <div className="flex flex-col items-center rounded-[18px] border border-border bg-surface px-6 py-12 text-center">
      <span className={`grid size-14 place-items-center rounded-full ${tone === 'warning' ? 'bg-warning-soft text-warning' : 'bg-brand-soft text-brand'}`}>
        <Icon size={24} strokeWidth={1.7} aria-hidden />
      </span>
      <h2 className="mt-5 text-[19px] font-semibold text-heading">{title}</h2>
      <p className="mt-2 max-w-[460px] text-[14px] leading-relaxed text-body">{text}</p>
      {action && <div className="mt-6">{action}</div>}
    </div>
  )
}
