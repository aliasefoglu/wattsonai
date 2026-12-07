import { useLayoutEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { useFrame } from '@react-three/fiber'
import { BUILDINGS, FLOOR_H, SCHOOL_WING } from './cityLayout'
import { mulberry32 } from '../lib/random'
import { setInstance } from '../lib/geometry'
import { fx } from './fx'

interface Win { x: number; y: number; z: number; ry: number; w: number; h: number; lit: boolean; warm: number }

/**
 * All building windows in two instanced meshes: glazing (lit by the sun) and a
 * night overlay that fades in on selectively illuminated windows.
 */
export function Windows() {
  const wins = useMemo(() => {
    const rnd = mulberry32(7)
    const out: Win[] = []
    const vols = BUILDINGS.map((b) => ({ ...b, ribbon: b.kind === 'school' })).concat([
      { ...BUILDINGS.find((b) => b.kind === 'school')!, ...SCHOOL_WING, ribbon: true },
    ])
    for (const v of vols) {
      const faces = [
        { nx: 0, nz: 1, len: v.w, off: v.d / 2 },
        { nx: 0, nz: -1, len: v.w, off: v.d / 2 },
        { nx: 1, nz: 0, len: v.d, off: v.w / 2 },
        { nx: -1, nz: 0, len: v.d, off: v.w / 2 },
      ]
      for (const f of faces) {
        const usable = f.len - 0.5
        const count = v.ribbon ? Math.max(1, Math.floor(usable / 1.1)) : Math.max(1, Math.floor(usable / 0.6))
        const step = usable / count
        const ww = v.ribbon ? step * 0.82 : Math.min(0.36, step * 0.62)
        for (let k = 1; k < v.floors; k++) {
          for (let i = 0; i < count; i++) {
            const t = -usable / 2 + step * (i + 0.5)
            const px = v.x + (f.nx !== 0 ? f.nx * (f.off + 0.012) : t)
            const pz = v.z + (f.nz !== 0 ? f.nz * (f.off + 0.012) : t)
            const ry = f.nx === 1 ? Math.PI / 2 : f.nx === -1 ? -Math.PI / 2 : f.nz === -1 ? Math.PI : 0
            out.push({ x: px, y: k * FLOOR_H + FLOOR_H * 0.52, z: pz, ry, w: ww, h: FLOOR_H * 0.56, lit: rnd() < (v.ribbon ? 0.25 : 0.48), warm: rnd() })
          }
        }
      }
    }
    return out
  }, [])

  const glass = useRef<THREE.InstancedMesh>(null!)
  const lit = useRef<THREE.InstancedMesh>(null!)
  const litMat = useRef<THREE.MeshBasicMaterial>(null!)
  const litList = useMemo(() => wins.filter((w) => w.lit), [wins])

  useLayoutEffect(() => {
    const c = new THREE.Color()
    wins.forEach((w, i) => {
      setInstance(glass.current, i, w.x, w.y, w.z, w.w, w.h, 1, 0, w.ry, 0)
      glass.current.setColorAt(i, c.set(i % 7 === 0 ? '#9DBFCF' : '#7FA3B5'))
    })
    litList.forEach((w, i) => {
      setInstance(lit.current, i, w.x, w.y, w.z, w.w * 0.98, w.h * 0.96, 1, 0, w.ry, 0)
      // warm interior lights with a few cooler LED tones
      lit.current.setColorAt(i, c.set(w.warm < 0.75 ? '#FFC56E' : '#FFE7B8').multiplyScalar(w.warm < 0.75 ? 2.2 : 1.8))
    })
    ;[glass.current, lit.current].forEach((m) => {
      m.instanceMatrix.needsUpdate = true
      if (m.instanceColor) m.instanceColor.needsUpdate = true
      m.computeBoundingSphere()
    })
  }, [wins, litList])

  useFrame(() => {
    // windows light up a little before full darkness, staggered by the shader-free opacity ramp
    litMat.current.opacity = THREE.MathUtils.smoothstep(fx.night, 0.25, 0.85)
    lit.current.visible = fx.night > 0.2
  })

  return (
    <group>
      <instancedMesh ref={glass} args={[undefined, undefined, wins.length]} receiveShadow>
        <planeGeometry />
        <meshStandardMaterial roughness={0.18} metalness={0.4} />
      </instancedMesh>
      <instancedMesh ref={lit} args={[undefined, undefined, litList.length]} position={[0, 0, 0]} renderOrder={2}>
        <planeGeometry />
        <meshBasicMaterial ref={litMat} transparent opacity={0} toneMapped={false} depthWrite={false} polygonOffset polygonOffsetFactor={-1} />
      </instancedMesh>
    </group>
  )
}
