import * as THREE from 'three'

/**
 * Dimensions of the single administrative office building on the home page.
 * Scene units: 1 unit ≈ 5.6 m. The site slab top sits at y = Y0.
 * 12 storeys = a double-height lobby + 11 office floors.
 */
export const Y0 = 0.3
export const W = 6.4 // facade width (x)
export const D = 4.2 // facade depth (z)
export const LOBBY = 0.95
export const FH = 0.56
export const FLOORS = 11
export const STOREYS = FLOORS + 1
export const BODY = Y0 + LOBBY // first office floor level
export const TOP = BODY + FLOORS * FH // roof level
export const PIER = 0.34
export const PARAPET = 0.32

/** Facade bays between the stone corner piers. */
export const BAYS_X = 9
export const BAYS_Z = 5

/** Site slab (centred slightly forward so the entrance plaza is deeper than the back yard). */
export const SITE = { w: 13, d: 10.4, z: 0.5 }

export const TRANSFORMER = { x: 4.9, z: -2.9, w: 1.0, h: 0.55, d: 0.8 }
export const RISER = { x: W / 2 + 0.03, z: -1.2 }

export const TOWER_STATUS_COLORS = {
  efficient: '#2E9E6A',
  warning: '#D99A32',
  critical: '#DC4545',
  nodata: '#A9B0AB',
} as const

/** Flat rounded-rectangle outline (XZ plane after rotation) used for drop-target and status halos. */
export function roundedRingGeometry(w: number, d: number, r: number, thickness: number) {
  const rr = (s: THREE.Shape | THREE.Path, hw: number, hd: number, rad: number) => {
    s.moveTo(-hw + rad, -hd)
    s.lineTo(hw - rad, -hd)
    s.quadraticCurveTo(hw, -hd, hw, -hd + rad)
    s.lineTo(hw, hd - rad)
    s.quadraticCurveTo(hw, hd, hw - rad, hd)
    s.lineTo(-hw + rad, hd)
    s.quadraticCurveTo(-hw, hd, -hw, hd - rad)
    s.lineTo(-hw, -hd + rad)
    s.quadraticCurveTo(-hw, -hd, -hw + rad, -hd)
  }
  const shape = new THREE.Shape()
  rr(shape, w / 2, d / 2, r)
  const hole = new THREE.Path()
  rr(hole, w / 2 - thickness, d / 2 - thickness, Math.max(0.01, r - thickness))
  shape.holes.push(hole)
  const g = new THREE.ShapeGeometry(shape, 12)
  g.rotateX(-Math.PI / 2)
  return g
}
