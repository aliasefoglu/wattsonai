import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { useFrame } from '@react-three/fiber'
import { Reflector } from 'three/examples/jsm/objects/Reflector.js'
import type { BuildingModel } from '../simulation/building'
import { floorY } from '../scene/geom'
import { ex, useExplore } from './exploreStore'
import type { ElevatorSpec } from './world'
import { FLOOR_TOP } from './world'

const RES = { low: 0, medium: 384, high: 640, ultra: 1024 } as const

/**
 * Real planar mirror on the back wall of an elevator cab (three.js Reflector: a second render of the scene from the
 * mirrored camera). Created only while the visitor is in or right in front of that cab, and never at "low" quality
 * (there a brushed-steel panel is shown instead), so it costs nothing elsewhere in the building.
 */
export function ElevatorMirror({ m, spec, floorWorldY }: { m: BuildingModel; spec: ElevatorSpec; floorWorldY: number }) {
  const quality = useExplore((u) => u.quality)
  const res = RES[quality]
  const near = useRef(false)
  const holder = useRef<THREE.Group>(null!)
  const cw = spec.cab.x1 - spec.cab.x0
  const mirror = useMemo(() => {
    if (!res) return null
    const r = new Reflector(new THREE.PlaneGeometry(cw - 0.36, 1.5), { textureWidth: res, textureHeight: Math.round(res * (1.5 / (cw - 0.36))), color: 0xb9c0c4, clipBias: 0.003 })
    r.position.set(spec.x, FLOOR_TOP + 1.42, spec.cab.z0 + 0.04)
    r.visible = false
    return r
  }, [res, cw, spec])
  useEffect(() => {
    if (!mirror) return
    holder.current.add(mirror)
    return () => {
      holder.current?.remove(mirror)
      mirror.getRenderTarget().dispose()
      mirror.geometry.dispose()
      ;(mirror.material as THREE.Material).dispose()
    }
  }, [mirror])
  useFrame(() => {
    if (!mirror) return
    const e = ex.elevators.find((x) => x.id === spec.id)
    const p = ex.player
    if (!e) return
    holder.current.position.y = floorY(m, e.cab)
    const cabHere = Math.abs(floorY(m, e.cab) - floorWorldY) < 0.05
    const inside = p.inCab === spec.id
    const inFront = cabHere && e.door > 0.3 && Math.abs(p.x - spec.x) < 2.2 && p.z - spec.z < 3 && p.z > spec.cab.z0 - 0.2
    near.current = inside || inFront
    mirror.visible = near.current
  })
  return <group ref={holder} />
}
