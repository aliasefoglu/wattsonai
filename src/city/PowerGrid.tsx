import { useMemo, useRef } from 'react'
import * as THREE from 'three'
import { useFrame } from '@react-three/fiber'
import { PERIM, SUBSTATION } from './cityLayout'
import { StaticInstances, type InstanceItem } from './StaticInstances'
import { fx } from './fx'

const STEEL = '#8E9893'
const PYLON_H = 4.2

export const PYLONS: [number, number][] = [
  ...[-21, -12, -3, 6, 15].map((z) => [PERIM + 3.3, z] as [number, number]),
  ...[-13, -4, 5, 14].map((x) => [x, PERIM + 3.3] as [number, number]),
]

/** Simplified lattice pylon: tapered legs, cross-bracing and three cross-arms. */
function Pylon({ x, z, ry }: { x: number; z: number; ry: number }) {
  return (
    <group position={[x, 0, z]} rotation-y={ry}>
      {[[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sz], i) => (
        <mesh key={i} position={[sx * 0.18, PYLON_H / 2, sz * 0.18]} rotation={[sz * 0.07, 0, -sx * 0.07]} castShadow>
          <boxGeometry args={[0.05, PYLON_H, 0.05]} />
          <meshStandardMaterial color={STEEL} metalness={0.6} roughness={0.4} />
        </mesh>
      ))}
      {[1.0, 1.9, 2.8].map((y) => (
        <mesh key={y} position={[0, y, 0]}>
          <boxGeometry args={[0.46 - y * 0.06, 0.03, 0.46 - y * 0.06]} />
          <meshStandardMaterial color={STEEL} metalness={0.6} roughness={0.4} />
        </mesh>
      ))}
      {[3.3, 3.85].map((y, i) => (
        <mesh key={y} position={[0, y, 0]} castShadow>
          <boxGeometry args={[i === 0 ? 1.7 : 1.2, 0.05, 0.06]} />
          <meshStandardMaterial color={STEEL} metalness={0.6} roughness={0.4} />
        </mesh>
      ))}
      <mesh position={[0, PYLON_H + 0.1, 0]}>
        <coneGeometry args={[0.1, 0.4, 4]} />
        <meshStandardMaterial color={STEEL} metalness={0.6} roughness={0.4} />
      </mesh>
    </group>
  )
}

function catenary(a: THREE.Vector3, b: THREE.Vector3, sag: number, n = 16) {
  const pts: THREE.Vector3[] = []
  for (let i = 0; i <= n; i++) {
    const t = i / n
    const p = a.clone().lerp(b, t)
    p.y -= Math.sin(t * Math.PI) * sag
    pts.push(p)
  }
  return pts
}

function Wires() {
  const geom = useMemo(() => {
    const segs: THREE.Vector3[] = []
    const chains: { pts: [number, number][]; axis: 'z' | 'x' }[] = [
      { pts: [...PYLONS.slice(0, 5)], axis: 'z' },
      { pts: [...PYLONS.slice(5)], axis: 'x' },
    ]
    for (const ch of chains) {
      for (let i = 0; i < ch.pts.length - 1; i++) {
        for (const [off, y] of [[-0.8, 3.3], [0.8, 3.3], [0, 3.85]] as [number, number][]) {
          const [ax, az] = ch.pts[i]
          const [bx, bz] = ch.pts[i + 1]
          const a = ch.axis === 'z' ? new THREE.Vector3(ax + off, y - 0.05, az) : new THREE.Vector3(ax, y - 0.05, az + off)
          const b = ch.axis === 'z' ? new THREE.Vector3(bx + off, y - 0.05, bz) : new THREE.Vector3(bx, y - 0.05, bz + off)
          const c = catenary(a, b, 0.45)
          for (let k = 0; k < c.length - 1; k++) segs.push(c[k], c[k + 1])
        }
      }
    }
    // drop lines into the substation
    const s = new THREE.Vector3(SUBSTATION.x + 1.2, 2.0, SUBSTATION.z + 1.2)
    for (const [px, pz] of [PYLONS[4], PYLONS[8]]) {
      const c = catenary(new THREE.Vector3(px, 3.25, pz), s, 0.3)
      for (let k = 0; k < c.length - 1; k++) segs.push(c[k], c[k + 1])
    }
    return new THREE.BufferGeometry().setFromPoints(segs)
  }, [])
  return (
    <lineSegments geometry={geom}>
      <lineBasicMaterial color="#56625D" transparent opacity={0.7} />
    </lineSegments>
  )
}

function Substation() {
  const { x, z, w, d } = SUBSTATION
  const transformers = useMemo<InstanceItem[]>(
    () => [
      { p: [x - 1.2, 0.45, z - 0.8], s: [0.9, 0.8, 0.7] },
      { p: [x + 0.1, 0.45, z - 0.8], s: [0.9, 0.8, 0.7] },
      { p: [x - 1.2, 0.45, z + 0.6], s: [0.9, 0.8, 0.7] },
    ],
    [x, z],
  )
  const fins = useMemo<InstanceItem[]>(() => {
    const out: InstanceItem[] = []
    for (const t of transformers) for (let i = 0; i < 5; i++) out.push({ p: [t.p[0] - 0.36 + i * 0.18, 0.42, t.p[2] + 0.4], s: [0.04, 0.6, 0.12] })
    return out
  }, [transformers])
  const fence = useMemo<InstanceItem[]>(() => {
    const out: InstanceItem[] = []
    const posts = 10
    for (let i = 0; i <= posts; i++) {
      const t = -w / 2 + (i / posts) * w
      out.push({ p: [x + t, 0.35, z - d / 2], s: [0.04, 0.7, 0.04] }, { p: [x + t, 0.35, z + d / 2], s: [0.04, 0.7, 0.04] })
      out.push({ p: [x - w / 2, 0.35, z + t], s: [0.04, 0.7, 0.04] }, { p: [x + w / 2, 0.35, z + t], s: [0.04, 0.7, 0.04] })
    }
    return out
  }, [x, z, w, d])
  const insulators = useMemo<InstanceItem[]>(() => {
    const out: InstanceItem[] = []
    for (const t of transformers) for (let i = -1; i <= 1; i++) out.push({ p: [t.p[0] + i * 0.25, 1.0, t.p[2]], s: [0.05, 0.3, 0.05], color: '#B7653F' })
    return out
  }, [transformers])

  return (
    <group>
      <StaticInstances items={transformers} castShadow receiveShadow>
        <boxGeometry />
        <meshStandardMaterial color="#B9C2BE" metalness={0.3} roughness={0.5} />
      </StaticInstances>
      <StaticInstances items={fins} castShadow>
        <boxGeometry />
        <meshStandardMaterial color="#9AA5A0" metalness={0.3} roughness={0.6} />
      </StaticInstances>
      <StaticInstances items={insulators}>
        <cylinderGeometry args={[1, 1, 1, 8]} />
        <meshStandardMaterial color="#B7653F" roughness={0.4} />
      </StaticInstances>
      <StaticInstances items={fence}>
        <boxGeometry />
        <meshStandardMaterial color="#8E9893" metalness={0.5} />
      </StaticInstances>
      {/* fence mesh panels */}
      {[
        [x, z - d / 2, w, 0],
        [x, z + d / 2, w, 0],
        [x - w / 2, z, d, Math.PI / 2],
        [x + w / 2, z, d, Math.PI / 2],
      ].map(([px, pz, len, ry], i) => (
        <mesh key={i} position={[px, 0.35, pz]} rotation-y={ry}>
          <planeGeometry args={[len, 0.6]} />
          <meshStandardMaterial color="#AFB8B3" transparent opacity={0.28} side={THREE.DoubleSide} depthWrite={false} />
        </mesh>
      ))}
      {/* busbar gantry */}
      {[-0.9, 0.9].map((o) => (
        <mesh key={o} position={[x + 1.2 + o, 1.0, z + 1.2]} castShadow>
          <boxGeometry args={[0.07, 2.0, 0.07]} />
          <meshStandardMaterial color={STEEL} metalness={0.6} />
        </mesh>
      ))}
      <mesh position={[x + 1.2, 2.0, z + 1.2]} castShadow>
        <boxGeometry args={[1.9, 0.07, 0.07]} />
        <meshStandardMaterial color={STEEL} metalness={0.6} />
      </mesh>
      {/* control house */}
      <mesh position={[x + 1.3, 0.45, z - 1.0]} castShadow receiveShadow>
        <boxGeometry args={[1.5, 0.9, 1.4]} />
        <meshStandardMaterial color="#F0EBE1" />
      </mesh>
      <mesh position={[x + 1.3, 0.94, z - 1.0]} castShadow>
        <boxGeometry args={[1.7, 0.08, 1.6]} />
        <meshStandardMaterial color="#174D3C" />
      </mesh>
      <mesh position={[x + 1.3, 0.5, z - 0.29]}>
        <planeGeometry args={[0.36, 0.56]} />
        <meshStandardMaterial color="#E9B949" />
      </mesh>
    </group>
  )
}

function WindTurbine({ x, z, h = 6.5, phase = 0 }: { x: number; z: number; h?: number; phase?: number }) {
  const rotor = useRef<THREE.Group>(null!)
  useFrame((_, dt) => {
    rotor.current.rotation.z += dt * 1.2 * fx.motion
  })
  return (
    <group position={[x, 0, z]} rotation-y={Math.PI / 4}>
      <mesh position={[0, h / 2, 0]} castShadow>
        <cylinderGeometry args={[0.07, 0.15, h, 12]} />
        <meshStandardMaterial color="#F7F5F0" roughness={0.5} />
      </mesh>
      <mesh position={[0, h, 0.1]} castShadow>
        <boxGeometry args={[0.2, 0.2, 0.55]} />
        <meshStandardMaterial color="#F7F5F0" />
      </mesh>
      <group ref={rotor} position={[0, h, 0.4]} rotation-z={phase}>
        <mesh>
          <sphereGeometry args={[0.11, 12, 8]} />
          <meshStandardMaterial color="#E9B949" />
        </mesh>
        {[0, 1, 2].map((i) => (
          <group key={i} rotation-z={(i / 3) * Math.PI * 2}>
            <mesh position={[0, 1.05, 0]} castShadow>
              <boxGeometry args={[0.13, 2.1, 0.03]} />
              <meshStandardMaterial color="#FBFAF7" />
            </mesh>
          </group>
        ))}
      </group>
    </group>
  )
}

export function PowerGrid() {
  return (
    <group>
      {PYLONS.map(([x, z], i) => (
        <Pylon key={i} x={x} z={z} ry={i < 5 ? 0 : Math.PI / 2} />
      ))}
      <Wires />
      <Substation />
      <WindTurbine x={-25.4} z={-19} phase={0.3} />
      <WindTurbine x={-25.4} z={-9.5} h={5.8} phase={1.4} />
      <WindTurbine x={-19} z={-25.4} h={6.1} phase={2.2} />
    </group>
  )
}
