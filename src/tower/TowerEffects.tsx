import { useLayoutEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { useFrame } from '@react-three/fiber'
import { fx } from '../city/fx'
import { useApp } from '../city/cityState'
import { PathLoop } from '../lib/path'
import { mulberry32 } from '../lib/random'
import { setInstance } from '../lib/geometry'
import { BODY, D, FH, FLOORS, RISER, TOP, TOWER_STATUS_COLORS, TRANSFORMER, W, Y0 } from './layout'

const GY = Y0 + 0.03

/** Grid supply: transformer → building → vertical riser → every floor. Solar: roof array → plant room. */
function usePaths() {
  return useMemo(() => {
    const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z)
    const grid = new PathLoop(
      [v(TRANSFORMER.x - TRANSFORMER.w / 2, GY, TRANSFORMER.z), v(3.75, GY, TRANSFORMER.z), v(3.75, GY, RISER.z), v(RISER.x + 0.02, GY, RISER.z), v(RISER.x + 0.02, TOP, RISER.z)],
      false,
    )
    const solar = new PathLoop([v(2.6, TOP + 0.12, 1.15), v(0.2, TOP + 0.12, 1.15), v(0.2, TOP + 0.12, -0.75), v(-0.25, TOP + 0.12, -0.75)], false)
    return { grid, solar }
  }, [])
}

export function TowerEnergyFlow() {
  const { grid, solar } = usePaths()
  const flow = useRef<THREE.InstancedMesh>(null!)
  const sun = useRef<THREE.InstancedMesh>(null!)
  const nodes = useRef<THREE.InstancedMesh>(null!)
  const riserMat = useRef<THREE.MeshBasicMaterial>(null!)
  const groundMat = useMemo(() => new THREE.MeshBasicMaterial({ color: '#7CCB9A', transparent: true, opacity: 0.3, depthWrite: false, toneMapped: false }), [])
  const pulse = useRef<THREE.InstancedMesh>(null!)
  const GRID_N = 26
  const SUN_N = 9
  const TRAIL = 7
  const p = useMemo(() => new THREE.Vector3(), [])

  // ground conduit as thin boxes along the horizontal part of the grid path
  const conduit = useMemo(() => {
    const pts = grid.pts.slice(0, 4)
    return pts.slice(1).map((b, i) => {
      const a = pts[i]
      const len = a.distanceTo(b)
      return { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2, sx: Math.abs(a.x - b.x) > 0.01 ? len : 0.07, sz: Math.abs(a.z - b.z) > 0.01 ? len : 0.07 }
    })
  }, [grid])

  useLayoutEffect(() => {
    for (let f = 0; f < FLOORS; f++) setInstance(nodes.current, f, RISER.x + 0.02, BODY + f * FH + 0.02, RISER.z, 0.05, 0.05, 0.05)
    nodes.current.instanceMatrix.needsUpdate = true
  }, [])

  useFrame(() => {
    const f = fx.flow
    const vis = f > 0.02
    flow.current.visible = vis
    sun.current.visible = vis
    nodes.current.visible = vis
    riserMat.current.opacity = f * (0.35 + fx.night * 0.35)
    groundMat.opacity = f * (0.3 + fx.night * 0.3)
    if (vis) {
      const speed = 0.55 + 0.45 * fx.motion
      for (let i = 0; i < GRID_N; i++) {
        const u = (i / GRID_N + (fx.time * speed * 1.6) / grid.length) % 1
        grid.pointAt(u, p)
        const s = 0.055 * f
        setInstance(flow.current, i, p.x, p.y + 0.02, p.z, s, s, s)
      }
      flow.current.instanceMatrix.needsUpdate = true
      for (let i = 0; i < SUN_N; i++) {
        const u = (i / SUN_N + (fx.time * speed * 1.1) / solar.length) % 1
        solar.pointAt(u, p)
        const s = 0.05 * f
        setInstance(sun.current, i, p.x, p.y, p.z, s, s, s)
      }
      sun.current.instanceMatrix.needsUpdate = true
      // floor taps glow as the riser feeds each floor
      const k = (fx.time * speed * 0.35) % 1
      for (let fl = 0; fl < FLOORS; fl++) {
        const d = Math.abs(k - fl / FLOORS)
        const s = (0.045 + Math.max(0, 0.12 - d) * 0.5) * f
        setInstance(nodes.current, fl, RISER.x + 0.03, BODY + fl * FH + 0.02, RISER.z, s, s, s)
      }
      nodes.current.instanceMatrix.needsUpdate = true
    }
    // distribution pulse during the upload sequence: bright packet climbing the riser
    const pv = fx.pulse >= 0
    pulse.current.visible = pv
    if (pv) {
      for (let k = 0; k < TRAIL; k++) {
        const u = THREE.MathUtils.clamp(fx.pulse * 1.05 - k * 0.018, 0, 1)
        grid.pointAt(u, p)
        const s = (0.13 - k * 0.015) * (u > 0 && u < 1 ? 1 : 0.001)
        setInstance(pulse.current, k, p.x, p.y + 0.03, p.z, s, s, s)
      }
      pulse.current.instanceMatrix.needsUpdate = true
    }
  })

  return (
    <group>
      {conduit.map((c, i) => (
        <mesh key={i} position={[c.x, GY - 0.012, c.z]} renderOrder={1} material={groundMat}>
          <boxGeometry args={[c.sx, 0.01, c.sz]} />
        </mesh>
      ))}
      <mesh position={[RISER.x + 0.01, (Y0 + TOP) / 2, RISER.z]}>
        <boxGeometry args={[0.035, TOP - Y0, 0.035]} />
        <meshBasicMaterial ref={riserMat} color="#7CCB9A" transparent opacity={0.4} depthWrite={false} toneMapped={false} />
      </mesh>
      <instancedMesh ref={flow} args={[undefined, undefined, GRID_N]} frustumCulled={false}>
        <sphereGeometry args={[1, 10, 8]} />
        <meshBasicMaterial color={new THREE.Color('#5FD68F').multiplyScalar(1.6)} toneMapped={false} />
      </instancedMesh>
      <instancedMesh ref={sun} args={[undefined, undefined, SUN_N]} frustumCulled={false}>
        <sphereGeometry args={[1, 10, 8]} />
        <meshBasicMaterial color={new THREE.Color('#F5B942').multiplyScalar(1.5)} toneMapped={false} />
      </instancedMesh>
      <instancedMesh ref={nodes} args={[undefined, undefined, FLOORS]} frustumCulled={false}>
        <sphereGeometry args={[1, 10, 8]} />
        <meshBasicMaterial color={new THREE.Color('#9BE3B6').multiplyScalar(1.4)} toneMapped={false} />
      </instancedMesh>
      <instancedMesh ref={pulse} args={[undefined, undefined, TRAIL]} frustumCulled={false} visible={false}>
        <sphereGeometry args={[1, 12, 8]} />
        <meshBasicMaterial color={new THREE.Color('#C8F5D8').multiplyScalar(2.2)} toneMapped={false} />
      </instancedMesh>
    </group>
  )
}

/** The uploaded file dissolves into data particles that stream into the building through the roof. */
export function TowerUploadParticles({ count = 110 }: { count?: number }) {
  const mesh = useRef<THREE.InstancedMesh>(null!)
  const seeds = useMemo(() => {
    const r = mulberry32(99)
    return Array.from({ length: count }, () => ({
      delay: r() * 0.45,
      ox: (r() - 0.5) * 2.2,
      oy: (r() - 0.5) * 1.4,
      oz: (r() - 0.5) * 2.2,
      spin: 2 + r() * 3,
      rad: 0.8 + r() * 1.6,
      size: 0.045 + r() * 0.05,
      color: r(),
    }))
  }, [count])
  useLayoutEffect(() => {
    const c = new THREE.Color()
    seeds.forEach((s, i) => {
      c.set(s.color < 0.55 ? '#5FD68F' : s.color < 0.85 ? '#F5B942' : '#A8D4EE').multiplyScalar(1.8)
      mesh.current.setColorAt(i, c)
    })
    if (mesh.current.instanceColor) mesh.current.instanceColor.needsUpdate = true
  }, [seeds])
  const p = useMemo(() => new THREE.Vector3(), [])
  const start = useMemo(() => new THREE.Vector3(), [])
  const roof = useMemo(() => new THREE.Vector3(0.6, TOP + 0.8, 0), [])
  const inside = useMemo(() => new THREE.Vector3(0, TOP - 1.2, 0), [])

  useFrame(() => {
    const t = fx.ingest
    mesh.current.visible = t >= 0
    if (t < 0) return
    seeds.forEach((s, i) => {
      const lt = THREE.MathUtils.clamp((t - s.delay) / 0.55, 0, 1)
      start.copy(fx.ingestOrigin).add(p.set(s.ox, s.oy, s.oz))
      const e = lt * lt * (3 - 2 * lt)
      if (e < 0.8) {
        const k = e / 0.8
        p.copy(start).lerp(roof, k)
        const a = k * s.spin * Math.PI + i
        const r = s.rad * (1 - k) * Math.sin(k * Math.PI) + 0.2 * (1 - k)
        p.x += Math.cos(a) * r
        p.z += Math.sin(a) * r
        p.y += Math.sin(k * Math.PI) * 0.9
      } else {
        p.copy(roof).lerp(inside, (e - 0.8) / 0.2)
      }
      const sc = lt <= 0 ? 0.001 : s.size * (lt > 0.96 ? (1 - lt) * 25 : 1)
      setInstance(mesh.current, i, p.x, p.y, p.z, sc, sc, sc, lt * 6, lt * 4, 0)
    })
    mesh.current.instanceMatrix.needsUpdate = true
  })

  return (
    <instancedMesh ref={mesh} args={[undefined, undefined, count]} frustumCulled={false} visible={false}>
      <boxGeometry />
      <meshBasicMaterial toneMapped={false} />
    </instancedMesh>
  )
}

/** Inspection band sweeping up the facade (analysis scan phase and when the waste map is switched on). */
export function TowerScan() {
  const band = useRef<THREE.Mesh>(null!)
  const mat = useRef<THREE.MeshBasicMaterial>(null!)
  const status = useApp((s) => s.status.tower ?? 'nodata')
  useFrame(() => {
    const s = fx.scan
    band.current.visible = s >= 0
    if (s < 0) return
    band.current.position.y = Y0 + s * (TOP + 0.4 - Y0)
    mat.current.opacity = 0.55 * Math.sin(Math.min(s, 1) * Math.PI)
  })
  return (
    <mesh ref={band} visible={false} renderOrder={4}>
      <boxGeometry args={[W + 0.22, 0.05, D + 0.22]} />
      <meshBasicMaterial ref={mat} color={new THREE.Color(TOWER_STATUS_COLORS[status === 'nodata' ? 'efficient' : status]).multiplyScalar(1.5)} transparent opacity={0} depthWrite={false} toneMapped={false} blending={THREE.AdditiveBlending} />
    </mesh>
  )
}
