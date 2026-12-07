const MONTHS = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avqust', 'sentyabr', 'oktyabr', 'noyabr', 'dekabr']
const WEEKDAYS = ['bazar', 'bazar ertəsi', 'çərşənbə axşamı', 'çərşənbə', 'cümə axşamı', 'cümə', 'şənbə']

/** Number in Azerbaijani notation (space thousands, comma decimal). */
export function num(x: number, nd = 1) {
  if (!Number.isFinite(x)) return '—'
  const s = Math.abs(x).toFixed(nd)
  const [i, d] = s.split('.')
  const int = i.replace(/\B(?=(\d{3})+(?!\d))/g, ' ')
  const body = d && Number(d) !== 0 ? `${int},${d}` : int
  return (x < 0 && Number(s) !== 0 ? '−' : '') + body
}

export const hhmm = (ms: number) => {
  const d = new Date(ms)
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`
}

export const dateLong = (ms: number) => {
  const d = new Date(ms)
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`
}

export const weekday = (ms: number) => WEEKDAYS[new Date(ms).getUTCDay()]

export const isoDate = (ms: number) => new Date(ms).toISOString().slice(0, 10)

export const ordinalFloor = (f: number) => `${f}-${floorSuffix(f)} mərtəbə`

/** Azerbaijani ordinal suffix (vowel harmony): 1-ci, 2-ci, 3-cü, 4-cü, 6-cı, 9-cu, 10-cu ... */
export function floorSuffix(n: number) {
  const last = n % 10
  const tens = Math.floor(n / 10) % 10
  if (n === 0) return 'cı'
  if (last === 0) {
    if (tens === 1 || tens === 3) return 'cu'
    if (tens === 2 || tens === 5 || tens === 7 || tens === 8) return 'ci'
    if (tens === 4) return 'cı'
    if (tens === 6 || tens === 9) return 'cı'
    return 'cu'
  }
  if ([1, 2, 5, 7, 8].includes(last)) return 'ci'
  if (last === 3 || last === 4) return 'cü'
  if (last === 6) return 'cı'
  return 'cu' // 9
}
