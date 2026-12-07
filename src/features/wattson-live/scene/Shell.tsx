import { useLayoutEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { useFrame, type ThreeEvent } from '@react-three/fiber'
import type { BuildingModel } from '../simulation/building'
import type { ViewMode } from '../simulation/scenarios'
import { rand01 } from '../simulation/rng'
import { SLAB, floorY } from './geom'

const _m = new THREE.Matrix4()
const _q = new THREE.Quaternion()
const _p = new THREE.Vector3()
const _s = new THREE.Vector3()
const _e = new THREE.Euler()

export function setMatrix(mesh: THREE.InstancedMesh, i: number, x: number, y: number, z: number, sx: number, sy: number, sz: number, ry = 0) {
  _q.setFromEuler(_e.set(0, ry, 0))
  _m.compose(_p.set(x, y, z), _q, _s.set(sx, sy, sz))
  mesh.setMatrixAt(i, _m)
}

export type Side = 'front' | 'back' | 'left' | 'right'
export interface Visibility {
  viewMode: ViewMode
  floor: number | null
}

export function floorShown(v: Visibility, f: number) {
  return !((v.viewMode === 'floor' || v.viewMode === 'room') && v.floor !== null && f > v.floor)
}
function glassShown(v: Visibility, f: number, side: Side) {
  if (!floorShown(v, f)) return false
  if (v.viewMode === 'section') return side !== 'front'
  if ((v.viewMode === 'floor' || v.viewMode === 'room') && f === v.floor) return false
  return true
}

const SIDES: Side[] = ['front', 'back', 'left', 'right']

/** Curtain-wall office tower: slab edges, glass, mullions, columns, entrance canopy and roof parapet. */
export function BuildingShell({ m, vis, onFloor, fromFloor = 1 }: { m: BuildingModel; vis: Visibility; onFloor: (f: number) => void; fromFloor?: number }) {
  const { W, D } = m.fp
  const H = m.cfg.floor_height_m
  const F = m.floors
  const top = F * H
  const slabs = useRef<THREE.InstancedMesh>(null!)
  const glass = useRef<THREE.InstancedMesh>(null!)
  const mull = useRef<THREE.InstancedMesh>(null!)
  const ghost = vis.viewMode === 'equipment'

  const mullPerFloor = useMemo(() => {
    const out: { side: Side; t: number }[] = []
    const step = 1.8
    for (const side of SIDES) {
      const len = side === 'front' || side === 'back' ? W : D
      const n = Math.floor(len / step)
      for (let k = 1; k < n; k++) out.push({ side, t: -len / 2 + (len / n) * k })
    }
    return out
  }, [W, D])

  useLayoutEffect(() => {
    for (let f = 1; f <= F + 1; f++) {
      const shown = (f <= F ? floorShown(vis, f) : floorShown(vis, F)) && f >= fromFloor
      const y = f === F + 1 ? top : floorY(m, f)
      // slab edge + spandrel band (opaque stone) — reads as the horizontal rhythm of a curtain-wall office building
      const band = f === 1 ? SLAB : 0.62
      setMatrix(slabs.current, f - 1, 0, y - band / 2 + (f === 1 ? 0 : 0.12), 0, shown ? W + 0.5 : 0, band, shown ? D + 0.5 : 0)
    }
    slabs.current.instanceMatrix.needsUpdate = true
    let gi = 0
    let mi = 0
    for (let f = 1; f <= F; f++) {
      const y0 = floorY(m, f)
      const h = (f === 1 ? H : H - SLAB) - 0.02
      const yc = y0 + h / 2
      for (const side of SIDES) {
        const show = glassShown(vis, f, side) && f >= fromFloor
        const s = show ? 1 : 0
        if (side === 'front' || side === 'back') setMatrix(glass.current, gi++, 0, yc, (side === 'front' ? 1 : -1) * (D / 2 + 0.05), W * s, h * s, 0.06 * s)
        else setMatrix(glass.current, gi++, (side === 'right' ? 1 : -1) * (W / 2 + 0.05), yc, 0, 0.06 * s, h * s, D * s)
      }
      for (const mu of mullPerFloor) {
        const show = glassShown(vis, f, mu.side) && f >= fromFloor ? 1 : 0
        // deep vertical aluminium fins (architectural depth and shading)
        if (mu.side === 'front' || mu.side === 'back') setMatrix(mull.current, mi++, mu.t, yc, (mu.side === 'front' ? 1 : -1) * (D / 2 + 0.24), 0.07 * show, (h + 0.64) * show, 0.4 * show)
        else setMatrix(mull.current, mi++, (mu.side === 'right' ? 1 : -1) * (W / 2 + 0.24), yc, mu.t, 0.4 * show, (h + 0.64) * show, 0.07 * show)
      }
    }
    glass.current.instanceMatrix.needsUpdate = true
    mull.current.instanceMatrix.needsUpdate = true
  }, [vis, m, F, H, W, D, top, mullPerFloor, fromFloor])

  const click = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation()
    const f = Math.min(F, Math.max(1, Math.floor(e.point.y / H) + 1))
    onFloor(f)
  }
  const upper = vis.floor !== null && (vis.viewMode === 'floor' || vis.viewMode === 'room') && vis.floor < F
  return (
    <group>
      <instancedMesh ref={slabs} args={[undefined, undefined, F + 1]} castShadow receiveShadow onClick={click}>
        <boxGeometry />
        <meshStandardMaterial color="#3A4044" roughness={0.38} metalness={0.65} transparent={ghost} opacity={ghost ? 0.35 : 1} />
      </instancedMesh>
      <instancedMesh ref={glass} args={[undefined, undefined, F * 4]} onClick={click} renderOrder={2}>
        <boxGeometry />
        <meshPhysicalMaterial color="#8FAAB4" roughness={0.03} metalness={0.35} transparent opacity={ghost ? 0.07 : 0.42} depthWrite={false} envMapIntensity={2.2} clearcoat={1} />
      </instancedMesh>
      <instancedMesh ref={mull} args={[undefined, undefined, Math.max(1, F * mullPerFloor.length)]} castShadow>
        <boxGeometry />
        <meshStandardMaterial color="#5A6266" roughness={0.3} metalness={0.8} transparent={ghost} opacity={ghost ? 0.15 : 1} />
      </instancedMesh>
      {/* corner columns */}
      {!ghost &&
        [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([sx, sz], k) => (
          <mesh key={k} position={[sx * (W / 2 + 0.1), (upper ? floorY(m, vis.floor! + 1) : top) / 2, sz * (D / 2 + 0.1)]} castShadow>
            <boxGeometry args={[0.7, upper ? floorY(m, vis.floor! + 1) : top, 0.7]} />
            <meshStandardMaterial color="#2C3236" roughness={0.4} metalness={0.7} />
          </mesh>
        ))}
      {/* ghost of the hidden upper floors keeps the building's silhouette while one floor is isolated */}
      {upper && (
        <mesh position={[0, (floorY(m, vis.floor! + 1) + top) / 2 + 0.6, 0]}>
          <boxGeometry args={[W + 0.5, top - floorY(m, vis.floor! + 1) - 1.2, D + 0.5]} />
          <meshStandardMaterial color="#C9D6D0" transparent opacity={0.08} depthWrite={false} />
        </mesh>
      )}
      {/* roof parapet */}
      {floorShown(vis, F) && (
        <group position={[0, top, 0]}>
          {[
            [0, D / 2 + 0.15, W + 0.8, 0.3],
            [0, -D / 2 - 0.15, W + 0.8, 0.3],
          ].map(([x, z, w, d], k) => (
            <mesh key={`pz${k}`} position={[x, 0.55, z]} castShadow>
              <boxGeometry args={[w, 1.1, d]} />
              <meshStandardMaterial color="#2F3539" roughness={0.4} metalness={0.7} transparent={ghost} opacity={ghost ? 0.3 : 1} />
            </mesh>
          ))}
          {[-1, 1].map((s) => (
            <mesh key={`px${s}`} position={[s * (W / 2 + 0.25), 0.55, 0]} castShadow>
              <boxGeometry args={[0.3, 1.1, D + 0.6]} />
              <meshStandardMaterial color="#2F3539" roughness={0.4} metalness={0.7} transparent={ghost} opacity={ghost ? 0.3 : 1} />
            </mesh>
          ))}
        </group>
      )}
    </group>
  )
}

/** The landscaped campus (moved to Site.tsx: one layout for drawing and for walking collisions). */
export { Site as Landscape } from './Site'
