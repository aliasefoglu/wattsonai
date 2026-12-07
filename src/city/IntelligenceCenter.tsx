import { useLayoutEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { useFrame, type ThreeEvent } from '@react-three/fiber'
import { CENTER } from './cityLayout'
import { setInstance } from '../lib/geometry'
import { fx } from './fx'
import { useApp } from './cityState'

const R = CENTER.radius
const PODIUM = 0.35
const DRUM_H = 3.8
export const CENTER_TOP = PODIUM + DRUM_H
const TOP = CENTER_TOP

const LEAF = new THREE.Color('#8FD15E')
const SOLAR = new THREE.Color('#F2C14E')
const SKY = new THREE.Color('#9CCBE8')

export function IntelligenceCenter({
  proxyRef,
  onActivate,
}: {
  proxyRef: React.RefObject<THREE.Mesh | null>
  onActivate: () => void
}) {
  const coreMat = useRef<THREE.MeshStandardMaterial>(null!)
  const stripMat = useMemo(
    () => new THREE.MeshStandardMaterial({ color: '#FFF6DC', emissive: '#FFD37A', emissiveIntensity: 0.3, toneMapped: false }),
    [],
  )
  const ringA = useRef<THREE.Mesh>(null!)
  const ringB = useRef<THREE.Mesh>(null!)
  const ringC = useRef<THREE.Mesh>(null!)
  const ringMat = useRef<THREE.MeshStandardMaterial>(null!)
  const bits = useRef<THREE.InstancedMesh>(null!)
  const orb = useRef<THREE.Mesh>(null!)
  const beam = useRef<THREE.Mesh>(null!)
  const beamMat = useRef<THREE.MeshBasicMaterial>(null!)
  const dropRing = useRef<THREE.Mesh>(null!)
  const dropRingMat = useRef<THREE.MeshBasicMaterial>(null!)
  const dropRing2 = useRef<THREE.Mesh>(null!)
  const dropRing2Mat = useRef<THREE.MeshBasicMaterial>(null!)
  const glassMat = useRef<THREE.MeshStandardMaterial>(null!)
  const mullions = useRef<THREE.InstancedMesh>(null!)
  const panels = useRef<THREE.InstancedMesh>(null!)
  const shrubs = useRef<THREE.InstancedMesh>(null!)
  const hasFile = useApp((s) => s.hasFile)
  const tmp = useMemo(() => new THREE.Color(), [])

  const MULLIONS = 36
  const BITS = 28
  const PANELS = 14
  const SHRUBS = 22

  useLayoutEffect(() => {
    for (let i = 0; i < MULLIONS; i++) {
      const a = (i / MULLIONS) * Math.PI * 2
      setInstance(mullions.current, i, Math.cos(a) * (R + 0.01), PODIUM + DRUM_H / 2, Math.sin(a) * (R + 0.01), 0.06, DRUM_H, 0.09, 0, -a, 0)
    }
    mullions.current.instanceMatrix.needsUpdate = true
    for (let i = 0; i < PANELS; i++) {
      const a = (i / PANELS) * Math.PI * 2
      const r = 2.15
      setInstance(panels.current, i, Math.cos(a) * r, TOP + 0.42, Math.sin(a) * r, 0.62, 0.03, 0.4, 0, -a + Math.PI / 2, 0.38)
    }
    panels.current.instanceMatrix.needsUpdate = true
    const c = new THREE.Color()
    const cols = ['#6FAE45', '#8CC267', '#E9B949', '#E08A3C', '#5E9E3A']
    for (let i = 0; i < SHRUBS; i++) {
      const a = (i / SHRUBS) * Math.PI * 2 + 0.1
      const r = 3.05
      const s = 0.18 + ((i * 37) % 10) / 60
      setInstance(shrubs.current, i, Math.cos(a) * r, TOP + 0.35 + s * 0.6, Math.sin(a) * r, s, s * 0.9, s)
      shrubs.current.setColorAt(i, c.set(cols[i % cols.length]))
    }
    shrubs.current.instanceMatrix.needsUpdate = true
    if (shrubs.current.instanceColor) shrubs.current.instanceColor.needsUpdate = true
  }, [])

  useFrame((_, dt) => {
    const t = fx.time
    const core = fx.core
    const m = fx.motion
    // core glow: leaf → solar as it activates
    tmp.copy(LEAF).lerp(SOLAR, THREE.MathUtils.smoothstep(core, 0.5, 1))
    coreMat.current.emissive.copy(tmp)
    coreMat.current.emissiveIntensity = 0.5 + core * 2.6 + fx.night * 0.8 + Math.sin(t * 3) * 0.15 * core * m
    stripMat.emissiveIntensity = 0.2 + fx.night * 2.2 + core * 0.8
    ringMat.current.emissiveIntensity = 0.4 + core * 1.8 + fx.night * 0.6
    const spin = (0.25 + core * 1.6) * m
    ringA.current.rotation.z += dt * spin
    ringB.current.rotation.x += dt * spin * 0.8
    ringC.current.rotation.y += dt * spin * 1.2
    orb.current.scale.setScalar(0.32 + core * 0.18 + Math.sin(t * 2.2) * 0.03 * m)
    // orbiting data elements
    for (let i = 0; i < BITS; i++) {
      const lane = i % 3
      const a = (i / BITS) * Math.PI * 2 + t * (0.4 + lane * 0.25 + core) * m
      const r = 1.25 + lane * 0.45
      const y = PODIUM + 1.1 + lane * 0.9 + Math.sin(a * 2 + i) * 0.12
      const s = 0.07 + core * 0.03
      setInstance(bits.current, i, Math.cos(a) * r, y, Math.sin(a) * r, s, s, s, a, a, 0)
    }
    bits.current.instanceMatrix.needsUpdate = true
    // vertical light beam only while active
    const beamTarget = core > 0.85 ? (core - 0.85) * 6.6 : 0
    beamMat.current.opacity = THREE.MathUtils.damp(beamMat.current.opacity, beamTarget * 0.22, 4, dt)
    beam.current.visible = beamMat.current.opacity > 0.005
    // drop target feedback
    const drag = Math.max(fx.drag * 0.55, fx.dragTarget)
    const k = (t * 0.8) % 1
    dropRing.current.scale.setScalar(1 + k * 0.6 * m)
    dropRingMat.current.opacity = drag * (1 - k) * 0.9 + (hasFile ? 0 : 0.18 * (1 - k))
    dropRingMat.current.color.copy(fx.dragTarget > 0.5 ? SOLAR : LEAF)
    dropRing2.current.scale.setScalar(1 + ((k + 0.5) % 1) * 0.6 * m)
    dropRing2Mat.current.opacity = drag * (1 - ((k + 0.5) % 1)) * 0.7
    glassMat.current.emissive.copy(SKY)
    glassMat.current.emissiveIntensity = fx.dragTarget * 0.35 + core * 0.15
  })

  const click = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation()
    onActivate()
  }

  return (
    <group>
      {/* stepped podium */}
      <mesh position={[0, 0.2, 0]} receiveShadow castShadow>
        <cylinderGeometry args={[R + 0.9, R + 1.0, 0.16, 64]} />
        <meshStandardMaterial color="#E8E2D4" roughness={0.9} />
      </mesh>
      <mesh position={[0, PODIUM / 2 + 0.12, 0]} receiveShadow castShadow>
        <cylinderGeometry args={[R + 0.45, R + 0.5, PODIUM, 64]} />
        <meshStandardMaterial color="#F2EEE6" roughness={0.85} />
      </mesh>

      {/* energy core */}
      <mesh position={[0, PODIUM + DRUM_H / 2, 0]} castShadow>
        <cylinderGeometry args={[0.42, 0.52, DRUM_H, 32]} />
        <meshStandardMaterial ref={coreMat} color="#EAF7DF" emissive="#8FD15E" emissiveIntensity={0.8} toneMapped={false} roughness={0.3} />
      </mesh>
      <group position={[0, PODIUM + 2.0, 0]}>
        <mesh ref={ringA} rotation-x={Math.PI / 2}>
          <torusGeometry args={[1.25, 0.028, 8, 96]} />
          <meshStandardMaterial ref={ringMat} color="#DDEFF8" emissive="#80B8DA" emissiveIntensity={1} toneMapped={false} />
        </mesh>
        <mesh ref={ringB} rotation-y={0.6}>
          <torusGeometry args={[1.7, 0.022, 8, 96]} />
          <meshStandardMaterial color="#F7EBC8" emissive="#E9B949" emissiveIntensity={0.8} toneMapped={false} />
        </mesh>
        <mesh ref={ringC} rotation-x={1.1}>
          <torusGeometry args={[2.1, 0.018, 8, 96]} />
          <meshStandardMaterial color="#E1F1D6" emissive="#76B947" emissiveIntensity={0.8} toneMapped={false} />
        </mesh>
      </group>
      <instancedMesh ref={bits} args={[undefined, undefined, BITS]}>
        <boxGeometry />
        <meshStandardMaterial color="#FFFFFF" emissive="#BFE3F5" emissiveIntensity={1.4} toneMapped={false} />
      </instancedMesh>

      {/* floor plates with architectural light strips */}
      {[PODIUM + 1.3, PODIUM + 2.55, TOP].map((y, i) => (
        <group key={i}>
          <mesh position={[0, y, 0]} castShadow receiveShadow>
            <cylinderGeometry args={[R + (i === 2 ? 0.55 : 0.12), R + 0.12, 0.1, 64]} />
            <meshStandardMaterial color="#FAF8F3" roughness={0.6} />
          </mesh>
          <mesh position={[0, y - 0.07, 0]} rotation-x={Math.PI / 2} material={stripMat}>
            <torusGeometry args={[R + (i === 2 ? 0.55 : 0.13), 0.025, 6, 96]} />
          </mesh>
        </group>
      ))}

      {/* glass drum */}
      <mesh position={[0, PODIUM + DRUM_H / 2, 0]} renderOrder={3}>
        <cylinderGeometry args={[R, R, DRUM_H, 64, 1, true]} />
        <meshStandardMaterial ref={glassMat} color="#B9D9EA" transparent opacity={0.34} roughness={0.05} metalness={0.3} depthWrite={false} side={THREE.DoubleSide} />
      </mesh>
      <instancedMesh ref={mullions} args={[undefined, undefined, MULLIONS]} castShadow>
        <boxGeometry />
        <meshStandardMaterial color="#F4F1EA" roughness={0.5} />
      </instancedMesh>

      {/* green roof with oculus */}
      <mesh position={[0, TOP + 0.17, 0]} receiveShadow castShadow>
        <cylinderGeometry args={[R + 0.4, R + 0.45, 0.16, 64]} />
        <meshStandardMaterial color="#F4F1EA" />
      </mesh>
      <mesh position={[0, TOP + 0.27, 0]} rotation-x={-Math.PI / 2} receiveShadow>
        <ringGeometry args={[1.0, R + 0.3, 64]} />
        <meshStandardMaterial color="#9CC874" roughness={1} />
      </mesh>
      <mesh position={[0, TOP + 0.3, 0]} rotation-x={Math.PI / 2}>
        <torusGeometry args={[0.95, 0.06, 8, 64]} />
        <meshStandardMaterial color="#FAF8F3" />
      </mesh>
      <mesh ref={orb} position={[0, TOP + 0.7, 0]}>
        <icosahedronGeometry args={[1, 3]} />
        <meshStandardMaterial color="#FFF8E1" emissive="#F2C14E" emissiveIntensity={1.6} toneMapped={false} />
      </mesh>
      <instancedMesh ref={panels} args={[undefined, undefined, PANELS]} castShadow>
        <boxGeometry />
        <meshStandardMaterial color="#2E4D6E" roughness={0.3} metalness={0.5} />
      </instancedMesh>
      <instancedMesh ref={shrubs} args={[undefined, undefined, SHRUBS]} castShadow>
        <icosahedronGeometry args={[1, 0]} />
        <meshStandardMaterial roughness={0.9} flatShading />
      </instancedMesh>

      {/* light beam (active state) */}
      <mesh ref={beam} position={[0, TOP + 6, 0]} visible={false}>
        <cylinderGeometry args={[0.25, 0.7, 11, 32, 1, true]} />
        <meshBasicMaterial ref={beamMat} color="#FFE49A" transparent opacity={0} blending={THREE.AdditiveBlending} depthWrite={false} toneMapped={false} side={THREE.DoubleSide} />
      </mesh>

      {/* drop-target rings */}
      <mesh ref={dropRing} rotation-x={-Math.PI / 2} position={[0, 0.3, 0]}>
        <ringGeometry args={[R + 1.15, R + 1.3, 96]} />
        <meshBasicMaterial ref={dropRingMat} color="#8FD15E" transparent opacity={0} depthWrite={false} toneMapped={false} />
      </mesh>
      <mesh ref={dropRing2} rotation-x={-Math.PI / 2} position={[0, 0.3, 0]}>
        <ringGeometry args={[R + 1.15, R + 1.25, 96]} />
        <meshBasicMaterial ref={dropRing2Mat} color="#F2C14E" transparent opacity={0} depthWrite={false} toneMapped={false} />
      </mesh>

      {/* generous invisible hit proxy — click & drag target */}
      <mesh
        ref={proxyRef}
        position={[0, 3, 0]}
        onClick={click}
        onPointerOver={(e) => {
          e.stopPropagation()
          document.body.style.cursor = 'pointer'
          fx.dragTarget = Math.max(fx.dragTarget, 0.25)
        }}
        onPointerOut={() => {
          document.body.style.cursor = ''
        }}
      >
        <cylinderGeometry args={[R + 1.3, R + 1.3, 6.4, 24]} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} colorWrite={false} />
      </mesh>

    </group>
  )
}
