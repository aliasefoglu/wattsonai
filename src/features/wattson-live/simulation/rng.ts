/** Seeded, reproducible randomness. Never Math.random(): the same scenario + seed gives the same simulation. */
export function hash32(s: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

export function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** A deterministic number in [0, 1) for a key tuple. */
export function rand01(...keys: (string | number)[]): number {
  return mulberry32(hash32(keys.join('|')))()
}

/** Deterministic approximately normal value (sum of uniforms). */
export function randn(...keys: (string | number)[]): number {
  const r = mulberry32(hash32(keys.join('|')))
  return r() + r() + r() + r() - 2
}
