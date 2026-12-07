import * as THREE from 'three'

/** Arc-length parametrised polyline (closed or open). */
export class PathLoop {
  pts: THREE.Vector3[]
  cum: number[]
  length: number
  closed: boolean

  constructor(points: [number, number][] | THREE.Vector3[], closed = true, y = 0) {
    this.pts = (points as Array<[number, number] | THREE.Vector3>).map((p) =>
      Array.isArray(p) ? new THREE.Vector3(p[0], y, p[1]) : p.clone(),
    )
    this.closed = closed
    if (closed) this.pts.push(this.pts[0].clone())
    this.cum = [0]
    for (let i = 1; i < this.pts.length; i++) {
      this.cum.push(this.cum[i - 1] + this.pts[i].distanceTo(this.pts[i - 1]))
    }
    this.length = this.cum[this.cum.length - 1]
  }

  private seg(u: number) {
    const t = this.closed ? ((u % 1) + 1) % 1 : Math.min(Math.max(u, 0), 1)
    const d = t * this.length
    let lo = 0
    let hi = this.cum.length - 1
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (this.cum[mid] < d) lo = mid
      else hi = mid
    }
    const segLen = this.cum[hi] - this.cum[lo] || 1
    return { i: lo, f: (d - this.cum[lo]) / segLen }
  }

  pointAt(u: number, out = new THREE.Vector3()) {
    const { i, f } = this.seg(u)
    return out.copy(this.pts[i]).lerp(this.pts[i + 1], f)
  }

  tangentAt(u: number, out = new THREE.Vector3()) {
    const { i } = this.seg(u)
    return out.copy(this.pts[i + 1]).sub(this.pts[i]).normalize()
  }
}

export function circlePoints(r: number, n = 72, cx = 0, cz = 0, reverse = false): [number, number][] {
  const out: [number, number][] = []
  for (let i = 0; i < n; i++) {
    const a = ((reverse ? -i : i) / n) * Math.PI * 2
    out.push([cx + Math.cos(a) * r, cz + Math.sin(a) * r])
  }
  return out
}

/** Rounded square centred at origin with half-size `h` and corner radius `r`. */
export function roundedSquarePoints(h: number, r: number, perCorner = 8, reverse = false): [number, number][] {
  const out: [number, number][] = []
  const corners: [number, number, number][] = [
    [h - r, h - r, 0],
    [-(h - r), h - r, Math.PI / 2],
    [-(h - r), -(h - r), Math.PI],
    [h - r, -(h - r), (3 * Math.PI) / 2],
  ]
  for (const [cx, cz, a0] of corners) {
    for (let i = 0; i <= perCorner; i++) {
      const a = a0 + (i / perCorner) * (Math.PI / 2)
      out.push([cx + Math.cos(a) * r, cz + Math.sin(a) * r])
    }
  }
  return reverse ? out.reverse() : out
}

/** Elongated loop: out along one lane, U-turn, back on the other lane. */
export function shuttlePoints(a: [number, number], b: [number, number], lane: number): [number, number][] {
  const dx = b[0] - a[0]
  const dz = b[1] - a[1]
  const len = Math.hypot(dx, dz)
  const ux = dx / len
  const uz = dz / len
  const nx = -uz
  const nz = ux
  const pts: [number, number][] = []
  const arc = (c: [number, number], sign: number) => {
    for (let i = 1; i < 8; i++) {
      const t = (i / 8) * Math.PI
      const cs = Math.cos(t)
      const sn = Math.sin(t)
      pts.push([c[0] + sign * (nx * lane * cs + ux * lane * sn * 0.7), c[1] + sign * (nz * lane * cs + uz * lane * sn * 0.7)])
    }
  }
  pts.push([a[0] + nx * lane, a[1] + nz * lane])
  pts.push([b[0] + nx * lane, b[1] + nz * lane])
  arc(b, 1)
  pts.push([b[0] - nx * lane, b[1] - nz * lane])
  pts.push([a[0] - nx * lane, a[1] - nz * lane])
  arc(a, -1)
  return pts
}
