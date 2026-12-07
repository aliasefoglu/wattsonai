import { useLayoutEffect, useRef, type ReactNode } from 'react'
import * as THREE from 'three'
import { setInstance } from '../lib/geometry'

export interface InstanceItem {
  p: [number, number, number]
  s?: [number, number, number]
  r?: [number, number, number]
  color?: string
}

/** Instanced mesh for static decorations — one draw call per call site. */
export function StaticInstances({
  items,
  children,
  castShadow = false,
  receiveShadow = false,
}: {
  items: InstanceItem[]
  children: ReactNode
  castShadow?: boolean
  receiveShadow?: boolean
}) {
  const ref = useRef<THREE.InstancedMesh>(null!)
  useLayoutEffect(() => {
    const m = ref.current
    const c = new THREE.Color()
    items.forEach((it, i) => {
      const [x, y, z] = it.p
      const [sx, sy, sz] = it.s ?? [1, 1, 1]
      const [rx, ry, rz] = it.r ?? [0, 0, 0]
      setInstance(m, i, x, y, z, sx, sy, sz, rx, ry, rz)
      if (it.color) m.setColorAt(i, c.set(it.color))
    })
    m.instanceMatrix.needsUpdate = true
    if (m.instanceColor) m.instanceColor.needsUpdate = true
    m.computeBoundingSphere()
  }, [items])
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, items.length]} castShadow={castShadow} receiveShadow={receiveShadow}>
      {children}
    </instancedMesh>
  )
}
