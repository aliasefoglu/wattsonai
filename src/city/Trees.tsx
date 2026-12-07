import { useLayoutEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { useFrame } from '@react-three/fiber'
import { BLOCK_MIN, AVENUE_START, PERIM, PLINTH, POND, isFree } from './cityLayout'
import { mulberry32 } from '../lib/random'
import { setInstance } from '../lib/geometry'
import { fx } from './fx'

type Shape = 'round' | 'cone' | 'column'
interface Tree { x: number; z: number; s: number; h: number; shape: Shape; color: string; phase: number }

const PALETTE: [string, number][] = [
  ['#76B947', 0.2], ['#5E9E3A', 0.16], ['#8CC267', 0.12], ['#4E8A3A', 0.08],
  ['#E9B949', 0.13], ['#E08A3C', 0.13], ['#D2553F', 0.1], ['#E67E65', 0.05], ['#F0A3A0', 0.03],
]

function pickColor(r: number) {
  let acc = 0
  for (const [c, w] of PALETTE) {
    acc += w
    if (r < acc) return c
  }
  return PALETTE[0][0]
}

/** Exclusion around power pylons / turbines in the outer band. */
function nearInfra(x: number, z: number) {
  if (x > PERIM + 1.5 && z > -22 && z < 19) return Math.abs(((z + 21) % 9) - 0) < 1.4
  if (z > PERIM + 1.5 && x > -14 && x < 19) return Math.abs(((x + 13) % 9) - 0) < 1.4
  if (x < -PERIM - 1.5 && z < -4) return true
  if (z < -PERIM - 1.5 && x < -12) return true
  return false
}

export function generateTrees(): Tree[] {
  const rnd = mulberry32(2026)
  const trees: Tree[] = []
  const add = (x: number, z: number, scale = 1, shape?: Shape) => {
    const r = rnd()
    const sh: Shape = shape ?? (r < 0.58 ? 'round' : r < 0.85 ? 'cone' : 'column')
    trees.push({
      x, z,
      s: (0.45 + rnd() * 0.35) * scale,
      h: 0.45 + rnd() * 0.35,
      shape: sh,
      color: pickColor(rnd()),
      phase: rnd() * Math.PI * 2,
    })
  }
  // plaza planting arcs
  for (let i = 0; i < 20; i++) {
    const a = (i / 20) * Math.PI * 2 + 0.16
    const q = ((a % (Math.PI / 2)) + Math.PI / 2) % (Math.PI / 2)
    if (q < 0.34 || q > Math.PI / 2 - 0.34) continue
    add(Math.cos(a) * 5.7, Math.sin(a) * 5.7, 0.75)
  }
  // avenue rows
  for (let t = AVENUE_START + 1.6; t < PERIM - 2.4; t += 2.3) {
    for (const sg of [1, -1]) {
      for (const side of [1, -1]) {
        const o = BLOCK_MIN + 0.55
        if (isFree(t * sg, o * side, 0.25)) add(t * sg, o * side, 0.85, 'round')
        if (isFree(o * side, t * sg, 0.25)) add(o * side, t * sg, 0.85, 'round')
      }
    }
  }
  // outer band ring
  const band = PERIM + 3.0
  for (let t = -PLINTH + 1.5; t < PLINTH - 1.5; t += 2.1) {
    for (const [x, z] of [[t, band], [t, -band], [band, t], [-band, t]] as [number, number][]) {
      const jx = x + (rnd() - 0.5) * 0.5
      const jz = z + (rnd() - 0.5) * 0.5
      if (!nearInfra(jx, jz)) add(jx, jz, 1.05)
    }
  }
  // park
  let tries = 0
  let placed = 0
  while (placed < 64 && tries < 1500) {
    tries++
    const x = -20 + rnd() * 17.5
    const z = 3 + rnd() * 17.5
    const dp = Math.hypot(x - POND.x, z - POND.z)
    if (dp > POND.r + 1.0 && dp < POND.r + 2.3) continue
    if (!isFree(x, z, 0.7)) continue
    if (trees.some((t) => Math.hypot(t.x - x, t.z - z) < 1.15)) continue
    add(x, z, 1.1)
    placed++
  }
  // general infill
  tries = 0
  placed = 0
  while (placed < 70 && tries < 3000) {
    tries++
    const x = (rnd() * 2 - 1) * 20.4
    const z = (rnd() * 2 - 1) * 20.4
    if (x < 0 && z > 0) continue // park done
    if (!isFree(x, z, 0.9)) continue
    if (trees.some((t) => Math.hypot(t.x - x, t.z - z) < 1.5)) continue
    add(x, z, 1)
    placed++
  }
  return trees
}

export function Trees() {
  const trees = useMemo(generateTrees, [])
  const groups = useMemo(() => {
    const g: Record<Shape, Tree[]> = { round: [], cone: [], column: [] }
    trees.forEach((t) => g[t.shape].push(t))
    return g
  }, [trees])

  const trunk = useRef<THREE.InstancedMesh>(null!)
  const round = useRef<THREE.InstancedMesh>(null!)
  const cone = useRef<THREE.InstancedMesh>(null!)
  const column = useRef<THREE.InstancedMesh>(null!)
  const meshes = { round, cone, column }

  const place = (sway: boolean) => {
    const t = fx.time
    ;(Object.keys(groups) as Shape[]).forEach((shape) => {
      const mesh = meshes[shape].current
      groups[shape].forEach((tr, i) => {
        const a = sway ? Math.sin(t * 1.3 + tr.phase) * 0.035 + Math.sin(t * 2.9 + tr.phase * 2) * 0.012 : 0
        const b = sway ? Math.cos(t * 1.1 + tr.phase) * 0.03 : 0
        const H = tr.h + 0.1
        if (shape === 'round') setInstance(mesh, i, tr.x + a * 2, H + tr.s * 0.9, tr.z + b * 2, tr.s, tr.s * 1.05, tr.s, b, 0, -a)
        else if (shape === 'cone') setInstance(mesh, i, tr.x + a * 2.5, H + tr.s * 1.2, tr.z + b * 2.5, tr.s * 0.85, tr.s * 1.25, tr.s * 0.85, b, tr.phase, -a)
        else setInstance(mesh, i, tr.x + a * 3, H + tr.s * 1.25, tr.z + b * 3, tr.s * 0.55, tr.s * 1.4, tr.s * 0.55, b, 0, -a)
      })
      mesh.instanceMatrix.needsUpdate = true
    })
  }

  useLayoutEffect(() => {
    const c = new THREE.Color()
    trees.forEach((tr, i) => setInstance(trunk.current, i, tr.x, (tr.h + 0.1) / 2, tr.z, 0.07, tr.h + 0.1, 0.07))
    trunk.current.instanceMatrix.needsUpdate = true
    ;(Object.keys(groups) as Shape[]).forEach((shape) => {
      const mesh = meshes[shape].current
      groups[shape].forEach((tr, i) => mesh.setColorAt(i, c.set(tr.color)))
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    })
    place(false)
    ;[round, cone, column, trunk].forEach((m) => m.current.computeBoundingSphere())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trees, groups])

  const frame = useRef(0)
  useFrame(() => {
    if (fx.motion < 0.5) return
    // update every other frame — sway is slow, halves the matrix work
    frame.current = (frame.current + 1) % 2
    if (frame.current === 0) place(true)
  })

  return (
    <group>
      <instancedMesh ref={trunk} args={[undefined, undefined, trees.length]} castShadow>
        <cylinderGeometry args={[0.6, 1, 1, 6]} />
        <meshStandardMaterial color="#8A6A4F" roughness={1} />
      </instancedMesh>
      <instancedMesh ref={round} args={[undefined, undefined, groups.round.length]} castShadow receiveShadow>
        <icosahedronGeometry args={[1, 1]} />
        <meshStandardMaterial roughness={0.85} flatShading />
      </instancedMesh>
      <instancedMesh ref={cone} args={[undefined, undefined, groups.cone.length]} castShadow receiveShadow>
        <coneGeometry args={[1, 2, 7]} />
        <meshStandardMaterial roughness={0.85} flatShading />
      </instancedMesh>
      <instancedMesh ref={column} args={[undefined, undefined, groups.column.length]} castShadow receiveShadow>
        <sphereGeometry args={[1, 10, 8]} />
        <meshStandardMaterial roughness={0.85} flatShading />
      </instancedMesh>
    </group>
  )
}
