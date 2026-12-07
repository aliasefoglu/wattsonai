export const MONTHS_AZ = ['Yanvar', 'Fevral', 'Mart', 'Aprel', 'May', 'İyun', 'İyul', 'Avqust', 'Sentyabr', 'Oktyabr', 'Noyabr', 'Dekabr']
export const MONTHS_SHORT = ['Yan', 'Fev', 'Mar', 'Apr', 'May', 'İyn', 'İyl', 'Avq', 'Sen', 'Okt', 'Noy', 'Dek']
export const DAYPARTS = ['gecə', 'səhər tezdən', 'iş saatları', 'axşam', 'bütün gün', 'qeyri-iş günü'] as const

const nf = (d: number) => new Intl.NumberFormat('az-AZ', { maximumFractionDigits: d, minimumFractionDigits: d })
const cache = new Map<number, Intl.NumberFormat>()

export function num(v: number | null | undefined, d = 0): string {
  if (v === null || v === undefined || Number.isNaN(v)) return '—'
  let f = cache.get(d)
  if (!f) {
    f = nf(d)
    cache.set(d, f)
  }
  return f.format(v)
}

export const kwh = (v: number | null | undefined, d = 0) => `${num(v, d)} kVt·saat`
export const pct = (v: number | null | undefined, d = 1) => (v === null || v === undefined ? 'mövcud deyil' : `${num(v * 100, d)}%`)

export function dateAz(iso: string) {
  const d = new Date(iso.length <= 10 ? iso + 'T00:00:00' : iso)
  return `${d.getDate()} ${MONTHS_AZ[d.getMonth()]} ${d.getFullYear()}`
}

export function shortDate(iso: string) {
  const d = new Date(iso.length <= 10 ? iso + 'T00:00:00' : iso)
  return `${d.getDate()} ${MONTHS_SHORT[d.getMonth()]}`
}

export function daysBetween(a: string, b: string) {
  return Math.round((new Date(b).getTime() - new Date(a).getTime()) / 86400000) + 1
}

export const DAYPART_COLORS: Record<string, string> = {
  gecə: '#2F4F44',
  'səhər tezdən': '#78A88A',
  'iş saatları': '#176B49',
  axşam: '#D99A32',
  'bütün gün': '#DC4545',
  'qeyri-iş günü': '#A4B5AA',
}
/** Validated categorical order (dataviz reference palette) */
export const SERIES = ['#176B49', '#427EAA', '#D99A32', '#78A88A', '#DC4545', '#A4B5AA', '#2F4F44', '#87938B']
export const C = { actual: '#176B49', expected: '#A4B5AA', excess: '#DC4545', grid: '#EEF1EE', axis: '#87938B' }
export const SEQ = ['#cce3fd', '#9dc8f7', '#6aabf1', '#338ced', '#2370cd', '#1757ac', '#0e3d7e']

export const PROVENANCE = {
  measured: 'Ölçülmüş məlumat',
  model: 'Model tərəfindən hesablanıb',
  sim: 'Simulyasiya',
  assumption: 'Fərziyyə',
  confirm: 'Təsdiqlənməlidir',
} as const
export type ProvKind = keyof typeof PROVENANCE
