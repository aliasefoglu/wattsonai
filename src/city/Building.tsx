import { useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { useFrame, type ThreeEvent } from '@react-three/fiber'
import { FLOOR_H, SCHOOL_WING, buildingHeight, type BuildingDef } from './cityLayout'
import { StaticInstances, type InstanceItem } from './StaticInstances'
import { fx, STATUS_COLORS } from './fx'
import { requestFocus, setState, useApp } from './cityState'

interface Volume { x: number; z: number; w: number; d: number; floors: number }

const SKY = new THREE.Color('#80B8DA')
const LEAF = new THREE.Color('#76B947')

function solarItems(v: Volume, top: number, cover = 0.8): InstanceItem[] {
  const items: InstanceItem[] = []
  const pw = 0.55
  const pd = 0.34
  const nx = Math.max(1, Math.floor(((v.w - 0.6) * cover) / (pw + 0.08)))
  const nz = Math.max(1, Math.floor(((v.d - 0.6) * cover) / (pd + 0.18)))
  for (let i = 0; i < nx; i++)
    for (let j = 0; j < nz; j++) {
      const x = v.x - ((nx - 1) * (pw + 0.08)) / 2 + i * (pw + 0.08)
      const z = v.z - ((nz - 1) * (pd + 0.18)) / 2 + j * (pd + 0.18)
      items.push({ p: [x, top + 0.14, z], s: [pw, 0.03, pd], r: [-0.42, 0, 0] })
    }
  return items
}

function VolumeMesh({ v, def, bodyMat, roofKind }: { v: Volume; def: BuildingDef; bodyMat: THREE.Material; roofKind: BuildingDef['roof'] }) {
  const H = v.floors * FLOOR_H
  const slabs = useMemo<InstanceItem[]>(() => {
    const out: InstanceItem[] = []
    for (let k = 1; k <= v.floors; k++) out.push({ p: [v.x, k * FLOOR_H, v.z], s: [v.w + 0.18, 0.07, v.d + 0.18] })
    return out
  }, [v])
  const panels = useMemo(
    () => (roofKind === 'garden' ? [] : solarItems(v, H + 0.25, roofKind === 'mixed' ? 0.5 : 0.85)),
    [v, H, roofKind],
  )
  const shrubs = useMemo<InstanceItem[]>(() => {
    if (roofKind === 'solar') return []
    const out: InstanceItem[] = []
    const n = 7
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2
      out.push({
        p: [v.x + Math.cos(a) * (v.w / 2 - 0.45), H + 0.42, v.z + Math.sin(a) * (v.d / 2 - 0.45)],
        s: [0.22 + (i % 3) * 0.05, 0.2, 0.22 + (i % 2) * 0.06],
        color: ['#6FAE45', '#8CC267', '#E9B949', '#5E9E3A'][i % 4],
      })
    }
    return out
  }, [v, H, roofKind])

  return (
    <group>
      {/* glazed lobby */}
      <mesh position={[v.x, FLOOR_H / 2, v.z]} castShadow receiveShadow>
        <boxGeometry args={[v.w - 0.25, FLOOR_H, v.d - 0.25]} />
        <meshStandardMaterial color="#6F8F94" roughness={0.25} metalness={0.35} />
      </mesh>
      {/* main body */}
      <mesh position={[v.x, FLOOR_H + (H - FLOOR_H) / 2, v.z]} material={bodyMat} castShadow receiveShadow>
        <boxGeometry args={[v.w, H - FLOOR_H, v.d]} />
      </mesh>
      {/* floor slabs / balconies */}
      <StaticInstances items={slabs} castShadow receiveShadow>
        <boxGeometry />
        <meshStandardMaterial color="#FBF9F4" roughness={0.7} />
      </StaticInstances>
      {/* accent stair core */}
      <mesh position={[v.x + v.w * 0.18, H / 2 + 0.1, v.z + v.d / 2 + 0.06]} castShadow>
        <boxGeometry args={[Math.min(0.7, v.w * 0.2), H + 0.2, 0.14]} />
        <meshStandardMaterial color={def.accent} roughness={0.7} />
      </mesh>
      {/* corner fins */}
      {[-1, 1].map((sx) => (
        <mesh key={sx} position={[v.x + sx * (v.w / 2 + 0.02), H / 2, v.z + v.d / 2 + 0.02]} castShadow>
          <boxGeometry args={[0.1, H, 0.1]} />
          <meshStandardMaterial color="#FBF9F4" />
        </mesh>
      ))}
      {/* parapet cap + roof */}
      <mesh position={[v.x, H + 0.125, v.z]} castShadow receiveShadow>
        <boxGeometry args={[v.w + 0.18, 0.25, v.d + 0.18]} />
        <meshStandardMaterial color="#F7F4EE" roughness={0.8} />
      </mesh>
      <mesh position={[v.x, H + 0.26, v.z]} receiveShadow>
        <boxGeometry args={[v.w - 0.15, 0.02, v.d - 0.15]} />
        <meshStandardMaterial color={roofKind === 'solar' ? '#CFCBC2' : '#9CC874'} roughness={1} />
      </mesh>
      {roofKind !== 'garden' && (
        <mesh position={[v.x - v.w / 2 + 0.55, H + 0.45, v.z - v.d / 2 + 0.5]} castShadow>
          <boxGeometry args={[0.6, 0.38, 0.5]} />
          <meshStandardMaterial color="#E4E0D7" />
        </mesh>
      )}
      {panels.length > 0 && (
        <StaticInstances items={panels} castShadow>
          <boxGeometry />
          <meshStandardMaterial color="#2E4D6E" roughness={0.3} metalness={0.5} />
        </StaticInstances>
      )}
      {shrubs.length > 0 && (
        <StaticInstances items={shrubs} castShadow>
          <icosahedronGeometry args={[1, 0]} />
          <meshStandardMaterial roughness={0.9} flatShading />
        </StaticInstances>
      )}
    </group>
  )
}

export function Building({ def }: { def: BuildingDef }) {
  const [hovered, setHovered] = useState(false)
  const selected = useApp((s) => s.selectedBuilding === def.id)
  const diagnostics = useApp((s) => s.diagnostics)
  const status = useApp((s) => s.status[def.id] ?? 'nodata')
  const H = buildingHeight(def)

  const volumes = useMemo<Volume[]>(() => {
    const main = { x: def.x, z: def.z, w: def.w, d: def.d, floors: def.floors }
    return def.kind === 'school' ? [main, SCHOOL_WING] : [main]
  }, [def])

  const bodyMat = useMemo(() => new THREE.MeshStandardMaterial({ color: def.color, roughness: 0.82 }), [def.color])
  const base = useMemo(() => new THREE.Color(def.color), [def.color])
  const statusCol = useMemo(() => new THREE.Color(STATUS_COLORS[status]), [status])
  const halo = useRef<THREE.Mesh>(null!)
  const haloMat = useRef<THREE.MeshBasicMaterial>(null!)
  const marker = useRef<THREE.Group>(null!)
  const dist = Math.hypot(def.x, def.z)
  const haloR = Math.max(def.w, def.d) * 0.72 + 0.6
  const tmp = useMemo(() => new THREE.Color(), [])

  useFrame((_, dt) => {
    const diagAmt = diagnostics ? fx.diag : 0
    // scan wave flash
    let flash = 0
    if (fx.scan >= 0) {
      const r = fx.scan * 34
      flash = Math.exp(-(((r - dist) / 2.4) ** 2))
    }
    const arrival = fx.pulse >= 0 ? THREE.MathUtils.smoothstep(fx.pulse, 0.75, 1) : 0
    tmp.copy(base).lerp(statusCol, status === 'nodata' ? 0.15 * diagAmt : 0.38 * diagAmt)
    bodyMat.color.copy(tmp)
    bodyMat.emissive.copy(SKY).multiplyScalar(flash * 0.55).add(tmp.copy(LEAF).multiplyScalar(arrival * 0.25))
    // halo
    const targetOpacity = selected ? 0.85 : hovered ? 0.6 : diagAmt * 0.75
    haloMat.current.opacity = THREE.MathUtils.damp(haloMat.current.opacity, targetOpacity, 8, dt)
    haloMat.current.color.set(diagAmt > 0.05 ? STATUS_COLORS[status] : '#174D3C')
    const pulse = 1 + Math.sin(fx.time * 2.4) * 0.04 * fx.motion
    halo.current.scale.setScalar(pulse)
    if (marker.current) {
      const s = THREE.MathUtils.damp(marker.current.scale.x, diagAmt > 0.05 ? 1 : 0.001, 6, dt)
      marker.current.scale.setScalar(s)
      marker.current.position.y = H + 1.3 + Math.sin(fx.time * 2 + dist) * 0.15 * fx.motion
      marker.current.rotation.y += dt * 0.8 * fx.motion
    }
  })

  const onClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation()
    setState({ selectedBuilding: selected ? null : def.id })
    if (!selected) requestFocus(def.id)
  }

  return (
    <group
      onClick={onClick}
      onPointerOver={(e) => {
        e.stopPropagation()
        setHovered(true)
        document.body.style.cursor = 'pointer'
      }}
      onPointerOut={() => {
        setHovered(false)
        document.body.style.cursor = ''
      }}
    >
      {volumes.map((v, i) => (
        <VolumeMesh key={i} v={v} def={def} bodyMat={bodyMat} roofKind={def.roof} />
      ))}
      {def.kind === 'school' && <SchoolDetails />}
      <mesh ref={halo} rotation-x={-Math.PI / 2} position={[def.x, 0.13, def.z]}>
        <ringGeometry args={[haloR, haloR + 0.22, 64]} />
        <meshBasicMaterial ref={haloMat} transparent opacity={0} depthWrite={false} toneMapped={false} />
      </mesh>
      <group ref={marker} position={[def.x, H + 1.3, def.z]} scale={0.001}>
        <mesh>
          <octahedronGeometry args={[0.5, 0]} />
          <meshStandardMaterial color={STATUS_COLORS[status]} emissive={STATUS_COLORS[status]} emissiveIntensity={0.9} flatShading />
        </mesh>
        <mesh position={[0, -0.75, 0]}>
          <cylinderGeometry args={[0.025, 0.025, 1, 6]} />
          <meshBasicMaterial color={STATUS_COLORS[status]} transparent opacity={0.6} />
        </mesh>
      </group>
    </group>
  )
}

function SchoolDetails() {
  // entrance canopy, flag pole and a colourful accent stripe
  return (
    <group>
      <mesh position={[-11.2, 0.75, -14.75]} castShadow>
        <boxGeometry args={[2.4, 0.08, 1.0]} />
        <meshStandardMaterial color="#E9B949" />
      </mesh>
      {[-12.2, -10.2].map((x) => (
        <mesh key={x} position={[x, 0.38, -14.4]} castShadow>
          <cylinderGeometry args={[0.04, 0.04, 0.75, 8]} />
          <meshStandardMaterial color="#FBF9F4" />
        </mesh>
      ))}
      <mesh position={[-8.4, 1.4, -14.2]} castShadow>
        <cylinderGeometry args={[0.03, 0.03, 2.8, 6]} />
        <meshStandardMaterial color="#DAD6CE" metalness={0.5} />
      </mesh>
      <mesh position={[-8.1, 2.55, -14.2]} castShadow>
        <boxGeometry args={[0.55, 0.34, 0.02]} />
        <meshStandardMaterial color="#80B8DA" />
      </mesh>
    </group>
  )
}
