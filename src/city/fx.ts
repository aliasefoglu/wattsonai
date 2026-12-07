import * as THREE from 'three'

/**
 * Mutable per-frame animation values shared by scene components.
 * Updated once per frame by <SceneDriver/>; read inside useFrame callbacks so
 * transitions never trigger React re-renders.
 */
export const fx = {
  time: 0,
  night: 0, // 0 day → 1 night
  flow: 1, // energy flow visibility
  core: 0.15, // energy-core activation
  drag: 0, // file hovering the city (0..1)
  dragTarget: 0, // file hovering the building itself
  ingest: -1, // upload particles progress (−1 inactive)
  pulse: -1, // distribution pulse progress
  scan: -1, // scan wave progress
  diag: 0, // diagnostics colouring amount
  motion: 1, // 0 when reduced motion
  ingestOrigin: new THREE.Vector3(0, 14, 0),
  heroShift: 0, // target: shift the city right while the hero copy is visible
}

/** DOM elements pinned to 3D points; positioned each frame by <ScreenAnchors/>. */
export const anchors = new Map<string, { el: HTMLElement; pos: THREE.Vector3; card?: boolean }>()
export function anchorRef(id: string, pos: [number, number, number], card = false) {
  return (el: HTMLElement | null) => {
    if (el) anchors.set(id, { el, pos: new THREE.Vector3(...pos), card })
    else anchors.delete(id)
  }
}

export const damp = (cur: number, target: number, lambda: number, dt: number) =>
  THREE.MathUtils.damp(cur, target, lambda, dt)

/** Registry the DOM layer uses to hit-test drags against the 3D building. */
export const cityApi: {
  hitCenter: (clientX: number, clientY: number) => boolean
  groundPoint: (clientX: number, clientY: number) => THREE.Vector3 | null
} = {
  hitCenter: () => false,
  groundPoint: () => null,
}

export const STATUS_COLORS = {
  efficient: '#5FA83A',
  warning: '#E3A535',
  critical: '#D9543F',
  nodata: '#A9B0AB',
} as const
