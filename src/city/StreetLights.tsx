import { useLayoutEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { useFrame } from '@react-three/fiber'
import { AVENUE_START, BLOCK_MAX, PERIM, PLAZA_R, ROAD_W, SIDEWALK } from './cityLayout'
import { radialTexture, setInstance } from '../lib/geometry'
import { fx } from './fx'

interface Lamp { x: number; z: number; ry: number }

export function lampPositions(): Lamp[] {
  const out: Lamp[] = []
  const side = ROAD_W / 2 + SIDEWALK * 0.55
  // avenues — both sides, facing the road
  for (let t = AVENUE_START + 1.2; t < PERIM - 2.5; t += 3.1) {
    for (const sg of [1, -1]) {
      out.push({ x: t * sg, z: side, ry: Math.PI })
      out.push({ x: t * sg, z: -side, ry: 0 })
      out.push({ x: side, z: t * sg, ry: -Math.PI / 2 })
      out.push({ x: -side, z: t * sg, ry: Math.PI / 2 })
    }
  }
  // ring outer edge
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2 + Math.PI / 16
    const r = AVENUE_START + SIDEWALK * 0.5
    out.push({ x: Math.cos(a) * r, z: Math.sin(a) * r, ry: -a - Math.PI / 2 })
  }
  // plaza inner edge
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2
    const r = PLAZA_R + 0.45
    out.push({ x: Math.cos(a) * r, z: Math.sin(a) * r, ry: -a + Math.PI / 2 })
  }
  // perimeter inner edge
  const pi = BLOCK_MAX + SIDEWALK * 0.45
  for (let t = -PERIM + 3; t <= PERIM - 3; t += 4.4) {
    if (Math.abs(t) < 3) continue
    out.push({ x: t, z: pi, ry: 0 })
    out.push({ x: t, z: -pi, ry: Math.PI })
    out.push({ x: pi, z: t, ry: Math.PI / 2 })
    out.push({ x: -pi, z: t, ry: -Math.PI / 2 })
  }
  return out
}

export function StreetLights() {
  const lamps = useMemo(lampPositions, [])
  const pole = useRef<THREE.InstancedMesh>(null!)
  const arm = useRef<THREE.InstancedMesh>(null!)
  const head = useRef<THREE.InstancedMesh>(null!)
  const pool = useRef<THREE.InstancedMesh>(null!)
  const headMat = useRef<THREE.MeshBasicMaterial>(null!)
  const poolMat = useRef<THREE.MeshBasicMaterial>(null!)
  const tex = useMemo(() => radialTexture('rgba(255,214,140,0.9)', 'rgba(255,214,140,0)'), [])
  const dayCol = useMemo(() => new THREE.Color('#E8E4DA'), [])
  const nightCol = useMemo(() => new THREE.Color('#FFD58A').multiplyScalar(3.2), [])

  useLayoutEffect(() => {
    lamps.forEach((l, i) => {
      // arm points along local +z rotated by ry
      const dx = Math.sin(l.ry) * 0.22
      const dz = Math.cos(l.ry) * 0.22
      setInstance(pole.current, i, l.x, 0.7, l.z, 1, 1, 1)
      setInstance(arm.current, i, l.x + dx / 2, 1.38, l.z + dz / 2, 0.03, 0.03, 0.26, 0, l.ry, 0)
      setInstance(head.current, i, l.x + dx, 1.34, l.z + dz, 0.14, 0.04, 0.2, 0, l.ry, 0)
      setInstance(pool.current, i, l.x + dx * 2, 0.135, l.z + dz * 2, 2.4, 2.4, 1, -Math.PI / 2, 0, 0)
    })
    ;[pole, arm, head, pool].forEach((m) => {
      m.current.instanceMatrix.needsUpdate = true
      m.current.computeBoundingSphere()
    })
  }, [lamps])

  useFrame(() => {
    const n = THREE.MathUtils.smoothstep(fx.night, 0.3, 0.9)
    headMat.current.color.copy(dayCol).lerp(nightCol, n)
    poolMat.current.opacity = n * 0.55
    pool.current.visible = n > 0.01
  })

  const count = lamps.length
  return (
    <group>
      <instancedMesh ref={pole} args={[undefined, undefined, count]} castShadow>
        <cylinderGeometry args={[0.025, 0.035, 1.4, 6]} />
        <meshStandardMaterial color="#5E6B66" metalness={0.4} roughness={0.5} />
      </instancedMesh>
      <instancedMesh ref={arm} args={[undefined, undefined, count]}>
        <boxGeometry />
        <meshStandardMaterial color="#5E6B66" metalness={0.4} roughness={0.5} />
      </instancedMesh>
      <instancedMesh ref={head} args={[undefined, undefined, count]}>
        <boxGeometry />
        <meshBasicMaterial ref={headMat} toneMapped={false} />
      </instancedMesh>
      <instancedMesh ref={pool} args={[undefined, undefined, count]} renderOrder={1}>
        <planeGeometry />
        <meshBasicMaterial ref={poolMat} map={tex} transparent opacity={0} depthWrite={false} blending={THREE.AdditiveBlending} toneMapped={false} />
      </instancedMesh>
    </group>
  )
}
