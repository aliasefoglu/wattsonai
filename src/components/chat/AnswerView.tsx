import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, Info } from 'lucide-react'
import type { ChatResponse } from '../../lib/types'

const PAGES = 'dashboard|data|analytics|waste|twin|control|savings|assistant|reports|methodology|settings'
const PAGE_RE = new RegExp(`(\\/(?:${PAGES}))\\b`, 'g')

/** Renders plain text with page paths turned into in-app links (no HTML is ever injected). */
export function RichText({ text }: { text: string }) {
  const parts = text.split(PAGE_RE)
  return (
    <>
      {parts.map((p, i) =>
        new RegExp(`^\\/(${PAGES})$`).test(p) ? (
          <Link key={i} to={p} className="font-medium text-brand underline decoration-brand/30 underline-offset-2">
            {p}
          </Link>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </>
  )
}

/* ------------------------------------------------------------------ safe Markdown subset */

// **bold**, evidence IDs, page paths and energy figures (number + unit). Everything else stays plain text.
const INLINE = new RegExp(
  [
    String.raw`\*\*([^*\n]+)\*\*`,
    String.raw`(EV-[A-F0-9]{6}-\d{2})`,
    String.raw`(\/(?:${PAGES}))\b`,
    String.raw`(\d{1,3}(?:[ ,. ]\d{3})*(?:[.,]\d+)?\s?(?:kVt·saat|kVt|MVt·saat|AZN|%|°C|ton))`,
  ].join('|'),
  'g',
)

function Inline({ text }: { text: string }) {
  const out: ReactNode[] = []
  let last = 0
  let k = 0
  for (const m of text.matchAll(INLINE)) {
    const i = m.index ?? 0
    if (i > last) out.push(text.slice(last, i))
    if (m[1] != null) out.push(<strong key={k++} className="font-semibold text-heading"><Inline text={m[1]} /></strong>)
    else if (m[2] != null)
      out.push(
        <Link key={k++} to={`/waste?ev=${m[2]}`} className="num rounded-md bg-brand-soft px-1.5 py-px text-[0.9em] font-medium whitespace-nowrap text-brand hover:bg-[#D9ECE0]">
          {m[2]}
        </Link>,
      )
    else if (m[3] != null)
      out.push(
        <Link key={k++} to={m[3]} className="font-medium text-brand underline decoration-brand/30 underline-offset-2">
          {m[3]}
        </Link>,
      )
    else if (m[4] != null) out.push(<span key={k++} className="num font-semibold whitespace-nowrap text-heading">{m[4]}</span>)
    last = i + m[0].length
  }
  if (last < text.length) out.push(text.slice(last))
  return <>{out}</>
}

type Block = { t: 'p'; lines: string[] } | { t: 'h'; text: string } | { t: 'ul' | 'ol'; items: string[] } | { t: 'table'; rows: string[][] }

function parse(src: string): Block[] {
  const blocks: Block[] = []
  const lines = src.replace(/\r/g, '').split('\n')
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    const line = raw.trim()
    const prev = blocks[blocks.length - 1]
    if (!line) {
      blocks.push({ t: 'p', lines: [] }) // paragraph break marker (dropped below when empty)
      continue
    }
    if (/^\|.*\|?$/.test(line) && line.includes('|', 1)) {
      if (/^\|?\s*:?-{2,}/.test(line.replace(/^\|/, '').trim())) continue // separator row
      const cells = line.replace(/^\||\|$/g, '').split('|').map((c) => c.trim())
      if (prev?.t === 'table') prev.rows.push(cells)
      else blocks.push({ t: 'table', rows: [cells] })
      continue
    }
    const h = line.match(/^#{1,4}\s+(.*)$/)
    if (h) {
      blocks.push({ t: 'h', text: h[1] })
      continue
    }
    const ul = line.match(/^[-*•]\s+(.*)$/)
    if (ul) {
      if (prev?.t === 'ul') prev.items.push(ul[1])
      else blocks.push({ t: 'ul', items: [ul[1]] })
      continue
    }
    const ol = line.match(/^\d+[.)]\s+(.*)$/)
    if (ol) {
      if (prev?.t === 'ol') prev.items.push(ol[1])
      else blocks.push({ t: 'ol', items: [ol[1]] })
      continue
    }
    if (prev?.t === 'p') prev.lines.push(line)
    else blocks.push({ t: 'p', lines: [line] })
  }
  return blocks.filter((b) => b.t !== 'p' || b.lines.length)
}

/** Answer text renderer: paragraphs, headings, lists, simple pipe tables; inline bold, links and figures. Never injects HTML. */
export function Markdown({ text, caret = false }: { text: string; caret?: boolean }) {
  const blocks = parse(text)
  const tail = caret ? <span className="caret ml-0.5 inline-block h-[1.05em] w-[2px] translate-y-[3px] rounded bg-brand" aria-hidden /> : null
  return (
    <div className="space-y-3">
      {blocks.map((b, i) => {
        const end = i === blocks.length - 1 ? tail : null
        if (b.t === 'h')
          return (
            <h4 key={i} className="pt-1 text-[15px] font-semibold text-heading">
              <Inline text={b.text} />
              {end}
            </h4>
          )
        if (b.t === 'ul' || b.t === 'ol') {
          const L = b.t === 'ul' ? 'ul' : 'ol'
          return (
            <L key={i} className={`space-y-1.5 pl-5 ${b.t === 'ul' ? 'list-disc marker:text-brand/60' : 'list-decimal marker:text-body'}`}>
              {b.items.map((x, j) => (
                <li key={j} className="pl-1">
                  <Inline text={x} />
                  {j === b.items.length - 1 && end}
                </li>
              ))}
            </L>
          )
        }
        if (b.t === 'table') {
          const [head, ...rows] = b.rows
          return (
            <div key={i} className="scroll-thin overflow-x-auto rounded-[14px] border border-border">
              <table className="w-full text-left text-[13.5px]">
                <thead className="bg-page">
                  <tr>
                    {head.map((c, j) => (
                      <th key={j} className="px-3 py-2 font-medium text-body">
                        <Inline text={c} />
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, j) => (
                    <tr key={j} className="border-t border-border">
                      {r.map((c, k) => (
                        <td key={k} className="px-3 py-2 text-heading">
                          <Inline text={c} />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              {end}
            </div>
          )
        }
        return (
          <p key={i}>
            {(b as { lines: string[] }).lines.map((l, j) => (
              <span key={j}>
                {j > 0 && <br />}
                <Inline text={l} />
              </span>
            ))}
            {end}
          </p>
        )
      })}
      {!blocks.length && tail}
    </div>
  )
}

function Note({ tone, children }: { tone: 'info' | 'warn'; children: ReactNode }) {
  const I = tone === 'warn' ? AlertTriangle : Info
  return (
    <div role="note" className={`flex items-start gap-2 text-[13px] leading-relaxed ${tone === 'warn' ? 'text-[#7A5210]' : 'text-body'}`}>
      <I size={14} className={`mt-[3px] shrink-0 ${tone === 'warn' ? 'text-[#C08A2A]' : 'text-muted'}`} aria-hidden />
      <div>{children}</div>
    </div>
  )
}

function List({ title, items }: { title: string; items: string[] }) {
  if (!items?.length) return null
  return (
    <div>
      <div className="text-[14px] font-semibold text-heading">{title}</div>
      <ul className="mt-1.5 list-disc space-y-1 pl-5 marker:text-brand/60">
        {items.map((x, i) => (
          <li key={i} className="pl-1">
            <Inline text={x} />
          </li>
        ))}
      </ul>
    </div>
  )
}

/** A finished, fact-checked answer. The checks (fallback source, corrected IDs, unsupported figures) are always shown. */
export function AnswerView({ res, compact = false }: { res: ChatResponse; compact?: boolean }) {
  const a = res.answer
  const inText = new Set(a.answer_az.match(/EV-[A-F0-9]{6}-\d{2}/g) ?? [])
  const extraIds = a.evidence_ids.filter((id) => !inText.has(id))
  return (
    <div className="space-y-3">
      {res.source === 'deterministic' && (
        <Note tone="warn">Qənaətçi hazırda əlçatan deyil. Bu qısa cavab birbaşa analiz nəticələrindən hazırlanıb.</Note>
      )}
      <Markdown text={a.answer_az} />
      {!!a.corrected_references?.length && (
        <Note tone="info">Tapıntı istinadı tarixlərə görə avtomatik düzəldildi: {a.corrected_references.join('; ')}.</Note>
      )}
      {(!!a.unsupported_numbers?.length || !!a.mismatched_references?.length) && (
        <Note tone="warn">
          Avtomatik yoxlama:{' '}
          {!!a.unsupported_numbers?.length && <>bu rəqəmlər analiz nəticələrində tapılmadı — {a.unsupported_numbers.join(', ')}. </>}
          {!!a.mismatched_references?.length && <>tapıntı və tarix uyğunsuzluğu — {a.mismatched_references.join('; ')}. </>}
          Dəqiq rəqəmlər üçün <Link to="/waste" className="font-medium text-brand underline underline-offset-2">İsraf aşkarlama</Link> səhifəsinə baxın.
        </Note>
      )}
      {!compact && (
        <>
          <List title="Ehtimal olunan səbəblər (təsdiqlənməlidir)" items={a.possible_causes} />
          <List title="Tövsiyələr" items={a.recommendations} />
          <List title="Yoxlama addımları" items={a.verification_actions} />
          {/* the fact-check warnings are already shown above as notes; don't repeat them here */}
          <List title="Məhdudiyyətlər" items={a.limitations.filter((l) => !l.startsWith('Diqqət: cavab'))} />
        </>
      )}
      {extraIds.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-[12.5px] text-muted">
          Sübut:
          {extraIds.map((id) => (
            <Link key={id} to={`/waste?ev=${id}`} className="num rounded-md bg-brand-soft px-1.5 py-px font-medium text-brand hover:bg-[#D9ECE0]">
              {id}
            </Link>
          ))}
        </div>
      )}
    </div>
  )
}
