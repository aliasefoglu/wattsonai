import { useMemo, useRef } from 'react'
import * as THREE from 'three'
import { useFrame } from '@react-three/fiber'
import { BUILDINGS, SUBSTATION } from './cityLayout'
import { PathLoop } from '../lib/path'
import { ribbonGeometry, setInstance } from '../lib/geometry'
import { fx } from './fx'

const Y = 0.135

interface Conduit { pts: [number, number][]; path: PathLoop; feeder: boolean }

/** Underground distribution network: substation → energy core → every building. */
export function buildConduits(): Conduit[] {
  const out: Conduit[] = []
  const feeder: [number, number][] = [
    [SUBSTATION.x - 2.5, SUBSTATION.z + 2.2],
    [0.55, SUBSTATION.z + 2.2],
    [0.55, 0],
  ]
  out.push({ pts: feeder, path: new PathLoop(feeder, false, Y), feeder: true })
  for (const b of BUILDINGS) {
    const sx = Math.sign(b.x) || 1
    const sz = Math.sign(b.z) || 1
    let pts: [number, number][]
    if (Math.abs(b.x) >= Math.abs(b.z)) {
      const o = -0.55 * sz
      pts = [[0, o], [b.x, o], [b.x, b.z]]
    } else {
      const o = -0.55 * sx
      pts = [[o, 0], [o, b.z], [b.x, b.z]]
    }
    out.push({ pts, path: new PathLoop(pts, false, Y), feeder: false })
  }
  return out
}

export function EnergyFlow() {
  const conduits = useMemo(buildConduits, [])
  const ribbons = useMemo(() => conduits.map((c) => ribbonGeometry(c.pts, 0.12)), [conduits])
  const glows = useMemo(() => conduits.map((c) => ribbonGeometry(c.pts, 0.55)), [conduits])
  const ribbonMat = useMemo(
    () => new THREE.MeshBasicMaterial({ color: '#9BD86B', transparent: true, opacity: 0.3, depthWrite: false, toneMapped: false }),
    [],
  )
  const glowMat = useMemo(
    () => new THREE.MeshBasicMaterial({ color: '#C8F0A0', transparent: true, opacity: 0.1, depthWrite: false, toneMapped: false }),
    [],
  )

  const particles = useMemo(() => {
    const out: { c: number; off: number; speed: number }[] = []
    conduits.forEach((c, ci) => {
      const n = Math.max(3, Math.round(c.path.length / 2.4))
      for (let i = 0; i < n; i++) out.push({ c: ci, off: i / n, speed: 1.8 })
    })
    return out
  }, [conduits])
  const flowMesh = useRef<THREE.InstancedMesh>(null!)
  const pulseMesh = useRef<THREE.InstancedMesh>(null!)
  const TRAIL = 6
  const p = useMemo(() => new THREE.Vector3(), [])

  useFrame(() => {
    const flow = fx.flow
    const n = fx.night
    ribbonMat.opacity = flow * (0.22 + n * 0.3) + (fx.pulse >= 0 ? 0.25 : 0)
    glowMat.opacity = flow * (0.08 + n * 0.22)
    // travelling energy particles
    const vis = flow > 0.02
    flowMesh.current.visible = vis
    if (vis) {
      particles.forEach((pt, i) => {
        const c = conduits[pt.c]
        const u = (pt.off + (fx.time * pt.speed * (0.4 + 0.6 * fx.motion)) / c.path.length) % 1
        c.path.pointAt(u, p)
        const s = 0.075 * flow * (0.75 + 0.25 * Math.sin(u * 40))
        setInstance(flowMesh.current, i, p.x, p.y + 0.05, p.z, s, s, s)
      })
      flowMesh.current.instanceMatrix.needsUpdate = true
    }
    // distribution pulse during the upload sequence
    const pv = fx.pulse >= 0
    pulseMesh.current.visible = pv
    if (pv) {
      conduits.forEach((c, ci) => {
        for (let k = 0; k < TRAIL; k++) {
          const u = THREE.MathUtils.clamp(fx.pulse * 1.08 - k * 0.025, 0, 1)
          c.path.pointAt(c.feeder ? 1 - u : u, p)
          const s = (0.2 - k * 0.025) * (u > 0 && u < 1 ? 1 : 0.001)
          setInstance(pulseMesh.current, ci * TRAIL + k, p.x, p.y + 0.12, p.z, s, s, s)
        }
      })
      pulseMesh.current.instanceMatrix.needsUpdate = true
    }
  })

  return (
    <group>
      {ribbons.map((g, i) => (
        <mesh key={i} geometry={g} position={[0, Y, 0]} material={ribbonMat} renderOrder={1} />
      ))}
      {glows.map((g, i) => (
        <mesh key={`g${i}`} geometry={g} position={[0, Y - 0.004, 0]} material={glowMat} renderOrder={0} />
      ))}
      <instancedMesh ref={flowMesh} args={[undefined, undefined, particles.length]} frustumCulled={false}>
        <sphereGeometry args={[1, 8, 6]} />
        <meshBasicMaterial color={new THREE.Color('#F2CE5C').multiplyScalar(2.2)} toneMapped={false} />
      </instancedMesh>
      <instancedMesh ref={pulseMesh} args={[undefined, undefined, conduits.length * TRAIL]} frustumCulled={false} visible={false}>
        <sphereGeometry args={[1, 12, 8]} />
        <meshBasicMaterial color={new THREE.Color('#C6F59A').multiplyScalar(2.6)} toneMapped={false} />
      </instancedMesh>
    </group>
  )
}
