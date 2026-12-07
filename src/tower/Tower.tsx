import { useLayoutEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { useFrame, type ThreeEvent } from '@react-three/fiber'
import { RoundedBox } from '@react-three/drei'
import { StaticInstances, type InstanceItem } from '../city/StaticInstances'
import { fx } from '../city/fx'
import { useApp } from '../city/cityState'
import { mulberry32 } from '../lib/random'
import { setInstance } from '../lib/geometry'
import {
  BAYS_X, BAYS_Z, BODY, D, FH, FLOORS, LOBBY, PARAPET, PIER, SITE, TOP, TOWER_STATUS_COLORS, TRANSFORMER, W, Y0, roundedRingGeometry,
} from './layout'

const STONE = '#E6E2DA'
const STONE_DARK = '#D5D1C8'
const SLAB = '#EFECE6'
const MULLION = '#B9C1BD'

/* ------------------------------------------------------------------ site */

function Site() {
  const trees = useMemo(
    () =>
      [
        [-5.0, -3.3, 0.66],
        [-4.6, -0.4, 0.56],
        [-5.2, 1.5, 0.62],
        [5.0, 0.4, 0.58],
        [4.7, 3.7, 0.64],
      ] as [number, number, number][],
    [],
  )
  const trunks = useMemo<InstanceItem[]>(() => trees.map(([x, z, r]) => ({ p: [x, Y0 + 0.35, z], s: [0.09, 0.7, 0.09] })), [trees])
  const crowns = useMemo<InstanceItem[]>(
    () => trees.map(([x, z, r], i) => ({ p: [x, Y0 + 0.75 + r * 0.8, z], s: [r, r * 1.08, r], color: i % 2 ? '#7FA77A' : '#6F9A6B' })),
    [trees],
  )
  return (
    <group>
      <RoundedBox args={[SITE.w, Y0, SITE.d]} radius={0.12} smoothness={3} position={[0, Y0 / 2, SITE.z]} receiveShadow>
        <meshStandardMaterial color="#E8EBE7" roughness={0.95} />
      </RoundedBox>
      {/* lawns */}
      <mesh position={[-4.9, Y0 + 0.012, -1.15]} receiveShadow>
        <boxGeometry args={[2.4, 0.025, 6.3]} />
        <meshStandardMaterial color="#C7D6BF" roughness={1} />
      </mesh>
      <mesh position={[4.9, Y0 + 0.012, 1.8]} receiveShadow>
        <boxGeometry args={[2.4, 0.025, 5.6]} />
        <meshStandardMaterial color="#C7D6BF" roughness={1} />
      </mesh>
      {/* entrance walk */}
      <mesh position={[0, Y0 + 0.006, D / 2 + 1.8]} receiveShadow>
        <boxGeometry args={[2.2, 0.012, 3.6]} />
        <meshStandardMaterial color="#F3F2EE" roughness={0.9} />
      </mesh>
      <StaticInstances items={trunks} castShadow>
        <boxGeometry />
        <meshStandardMaterial color="#8C7A66" roughness={0.9} />
      </StaticInstances>
      <StaticInstances items={crowns} castShadow receiveShadow>
        <icosahedronGeometry args={[1, 2]} />
        <meshStandardMaterial roughness={0.95} />
      </StaticInstances>
      {/* utility transformer (energy-flow source) */}
      <mesh position={[TRANSFORMER.x, Y0 + TRANSFORMER.h / 2, TRANSFORMER.z]} castShadow receiveShadow>
        <boxGeometry args={[TRANSFORMER.w, TRANSFORMER.h, TRANSFORMER.d]} />
        <meshStandardMaterial color="#D9DDD9" roughness={0.7} />
      </mesh>
      <mesh position={[TRANSFORMER.x, Y0 + TRANSFORMER.h + 0.02, TRANSFORMER.z]}>
        <boxGeometry args={[TRANSFORMER.w + 0.06, 0.04, TRANSFORMER.d + 0.06]} />
        <meshStandardMaterial color="#C5CBC6" />
      </mesh>
    </group>
  )
}

/* -------------------------------------------------------------- building */

interface Pane { x: number; y: number; z: number; w: number; h: number; ry: number; floor: number; lit: number; warm: boolean }

function buildPanes(): Pane[] {
  const rnd = mulberry32(12)
  const out: Pane[] = []
  const spanX = W - 2 * PIER
  const spanZ = D - 2 * PIER
  const bx = spanX / BAYS_X
  const bz = spanZ / BAYS_Z
  const gx = W / 2 - 0.1 + 0.006
  const gz = D / 2 - 0.1 + 0.006
  for (let f = 0; f < FLOORS; f++) {
    const y = BODY + f * FH + FH / 2 + 0.02
    // occupancy pattern: lower and middle floors more lit, a few dark offices
    const floorBias = 0.6 - (f / FLOORS) * 0.25
    for (let i = 0; i < BAYS_X; i++) {
      const x = -spanX / 2 + bx * (i + 0.5)
      for (const s of [1, -1]) out.push({ x, y, z: s * gz, w: bx - 0.06, h: FH - 0.12, ry: s > 0 ? 0 : Math.PI, floor: f, lit: rnd() < floorBias ? 0.45 + rnd() * 0.45 : 0, warm: rnd() < 0.7 })
    }
    for (let k = 0; k < BAYS_Z; k++) {
      const z = -spanZ / 2 + bz * (k + 0.5)
      for (const s of [1, -1]) out.push({ x: s * gx, y, z, w: bz - 0.06, h: FH - 0.12, ry: s > 0 ? Math.PI / 2 : -Math.PI / 2, floor: f, lit: rnd() < floorBias ? 0.45 + rnd() * 0.45 : 0, warm: rnd() < 0.7 })
    }
  }
  return out
}

const WARM = new THREE.Color('#FFD8A3')
const COOL = new THREE.Color('#E8F1FF')
const PULSE = new THREE.Color('#7EE0A8')

/** Lit-window overlay: night lighting, waste-map tint and the floor-by-floor distribution pulse. */
function WindowGlow() {
  const panes = useMemo(buildPanes, [])
  const mesh = useRef<THREE.InstancedMesh>(null!)
  const status = useApp((s) => s.status.tower ?? 'nodata')
  const statusCol = useMemo(() => new THREE.Color(TOWER_STATUS_COLORS[status]), [status])
  const c = useMemo(() => new THREE.Color(), [])
  const tmp = useMemo(() => new THREE.Color(), [])

  useLayoutEffect(() => {
    panes.forEach((p, i) => setInstance(mesh.current, i, p.x, p.y, p.z, p.w, p.h, 1, 0, p.ry, 0))
    mesh.current.instanceMatrix.needsUpdate = true
    mesh.current.computeBoundingSphere()
  }, [panes])

  useFrame(() => {
    const n = fx.night
    const diag = fx.diag
    const pulse = fx.pulse
    const scanY = fx.scan >= 0 ? BODY + fx.scan * (TOP - BODY + 0.6) : -1
    const on = n > 0.01 || diag > 0.01 || pulse >= 0 || scanY > 0
    mesh.current.visible = on
    if (!on) return
    panes.forEach((p, i) => {
      c.setRGB(0, 0, 0)
      if (n > 0.01 && p.lit) c.add(tmp.copy(p.warm ? WARM : COOL).multiplyScalar(p.lit * n * (1 - diag * 0.45)))
      if (diag > 0.01) c.add(tmp.copy(statusCol).multiplyScalar(diag * (0.3 - n * 0.2)))
      if (pulse >= 0) {
        const k = pulse * 1.2 - p.floor / FLOORS
        if (k > 0 && k < 0.35) c.add(tmp.copy(PULSE).multiplyScalar((1 - k / 0.35) * 0.9))
      }
      if (scanY > 0) {
        const dy = Math.abs(p.y - scanY)
        if (dy < FH * 1.2) c.add(tmp.copy(statusCol).lerp(PULSE, 0.35).multiplyScalar((1 - dy / (FH * 1.2)) * 0.7))
      }
      mesh.current.setColorAt(i, c)
    })
    if (mesh.current.instanceColor) mesh.current.instanceColor.needsUpdate = true
  })

  return (
    <instancedMesh ref={mesh} args={[undefined, undefined, panes.length]} frustumCulled={false} renderOrder={2}>
      <planeGeometry />
      <meshBasicMaterial transparent blending={THREE.AdditiveBlending} depthWrite={false} toneMapped={false} />
    </instancedMesh>
  )
}

function Facade() {
  const officeH = FLOORS * FH
  const glassMat = useRef<THREE.MeshStandardMaterial>(null!)
  const lobbyMat = useRef<THREE.MeshStandardMaterial>(null!)
  const crownMat = useRef<THREE.MeshStandardMaterial>(null!)
  const status = useApp((s) => s.status.tower ?? 'nodata')
  const statusCol = useMemo(() => new THREE.Color(TOWER_STATUS_COLORS[status]), [status])
  const lobbyGlow = useMemo(() => new THREE.Color('#CFEBD9'), [])

  const mullions = useMemo<InstanceItem[]>(() => {
    const out: InstanceItem[] = []
    const spanX = W - 2 * PIER
    const spanZ = D - 2 * PIER
    const y = BODY + officeH / 2
    for (let i = 1; i < BAYS_X; i++) {
      const x = -spanX / 2 + (spanX / BAYS_X) * i
      for (const s of [1, -1]) out.push({ p: [x, y, s * (D / 2 - 0.07)], s: [0.04, officeH, 0.07] })
    }
    for (let k = 1; k < BAYS_Z; k++) {
      const z = -spanZ / 2 + (spanZ / BAYS_Z) * k
      for (const s of [1, -1]) out.push({ p: [s * (W / 2 - 0.07), y, z], s: [0.07, officeH, 0.04] })
    }
    return out
  }, [officeH])

  const slabs = useMemo<InstanceItem[]>(() => {
    const out: InstanceItem[] = []
    for (let k = 0; k <= FLOORS; k++) {
      const h = k === 0 ? 0.14 : 0.07
      out.push({ p: [0, BODY + k * FH, 0], s: [W - 0.02, h, D - 0.02] })
    }
    return out
  }, [])

  const piers = useMemo<InstanceItem[]>(() => {
    const out: InstanceItem[] = []
    const h = TOP + PARAPET - Y0
    for (const sx of [1, -1]) for (const sz of [1, -1]) out.push({ p: [sx * (W / 2 - PIER / 2), Y0 + h / 2, sz * (D / 2 - PIER / 2)], s: [PIER, h, PIER] })
    return out
  }, [])

  const parapet = useMemo<InstanceItem[]>(() => {
    const y = TOP + PARAPET / 2
    const t = 0.14
    return [
      { p: [0, y, D / 2 - t / 2], s: [W, PARAPET, t] },
      { p: [0, y, -D / 2 + t / 2], s: [W, PARAPET, t] },
      { p: [W / 2 - t / 2, y, 0], s: [t, PARAPET, D] },
      { p: [-W / 2 + t / 2, y, 0], s: [t, PARAPET, D] },
    ]
  }, [])

  const solar = useMemo<InstanceItem[]>(() => {
    const out: InstanceItem[] = []
    for (let i = 0; i < 4; i++)
      for (let j = 0; j < 4; j++) out.push({ p: [0.55 + i * 0.68, TOP + 0.2, -1.35 + j * 0.78], s: [0.6, 0.035, 0.44], r: [-0.32, 0, 0] })
    return out
  }, [])

  const shrubs = useMemo<InstanceItem[]>(() => {
    const out: InstanceItem[] = []
    const cols = ['#7FA77A', '#8DB386', '#6F9A6B']
    for (let i = 0; i < 6; i++) out.push({ p: [-2.25 + (i % 3) * 0.5, TOP + 0.17, 1.05 + Math.floor(i / 3) * 0.42], s: [0.2 + (i % 2) * 0.05, 0.16, 0.2], color: cols[i % 3] })
    return out
  }, [])

  useFrame(() => {
    const n = fx.night
    glassMat.current.emissive.copy(statusCol)
    glassMat.current.emissiveIntensity = fx.diag * 0.22 + fx.dragTarget * 0.08
    lobbyMat.current.emissive.copy(lobbyGlow)
    lobbyMat.current.emissiveIntensity = 0.1 + n * 0.9 + fx.core * 0.5 + fx.dragTarget * 0.3
    crownMat.current.emissiveIntensity = n * 1.6 + fx.core * 0.9
  })

  return (
    <group>
      {/* lobby (double height, recessed glass) */}
      <mesh position={[0, Y0 + LOBBY / 2, 0]} castShadow receiveShadow>
        <boxGeometry args={[W - 0.9, LOBBY, D - 0.9]} />
        <meshStandardMaterial ref={lobbyMat} color="#6E8A8A" roughness={0.12} metalness={0.3} emissive="#CFEBD9" emissiveIntensity={0.1} />
      </mesh>
      {/* entrance canopy and doors */}
      <mesh position={[0, Y0 + LOBBY - 0.16, D / 2 + 0.2]} castShadow receiveShadow>
        <boxGeometry args={[2.4, 0.06, 1.2]} />
        <meshStandardMaterial color={SLAB} roughness={0.6} />
      </mesh>
      <mesh position={[0, Y0 + 0.33, D / 2 - 0.44]}>
        <boxGeometry args={[1.1, 0.66, 0.02]} />
        <meshStandardMaterial color="#47605E" roughness={0.1} metalness={0.4} />
      </mesh>

      {/* office curtain wall */}
      <mesh position={[0, BODY + officeH / 2, 0]} castShadow receiveShadow>
        <boxGeometry args={[W - 0.2, officeH, D - 0.2]} />
        <meshStandardMaterial ref={glassMat} color="#8FAEB6" roughness={0.08} metalness={0.35} envMapIntensity={1.2} />
      </mesh>
      <WindowGlow />
      <StaticInstances items={mullions} castShadow>
        <boxGeometry />
        <meshStandardMaterial color={MULLION} roughness={0.45} metalness={0.4} />
      </StaticInstances>
      <StaticInstances items={slabs} castShadow receiveShadow>
        <boxGeometry />
        <meshStandardMaterial color={SLAB} roughness={0.75} />
      </StaticInstances>
      <StaticInstances items={piers} castShadow receiveShadow>
        <boxGeometry />
        <meshStandardMaterial color={STONE} roughness={0.85} />
      </StaticInstances>

      {/* roof: deck, parapet, crown light, plant room, solar array, small garden */}
      <mesh position={[0, TOP + 0.03, 0]} receiveShadow>
        <boxGeometry args={[W - 0.1, 0.06, D - 0.1]} />
        <meshStandardMaterial color="#DCDDD8" roughness={0.9} />
      </mesh>
      <StaticInstances items={parapet} castShadow receiveShadow>
        <boxGeometry />
        <meshStandardMaterial color={STONE} roughness={0.85} />
      </StaticInstances>
      <mesh position={[0, TOP - 0.02, D / 2 + 0.001]}>
        <boxGeometry args={[W - 2 * PIER, 0.025, 0.01]} />
        <meshStandardMaterial ref={crownMat} color="#F4F1E8" emissive="#FFE3B0" emissiveIntensity={0} toneMapped={false} />
      </mesh>
      <mesh position={[-1.35, TOP + 0.06 + 0.3, -0.75]} castShadow receiveShadow>
        <boxGeometry args={[2.2, 0.6, 1.6]} />
        <meshStandardMaterial color={STONE_DARK} roughness={0.85} />
      </mesh>
      <StaticInstances items={solar} castShadow>
        <boxGeometry />
        <meshStandardMaterial color="#2F4A5C" roughness={0.3} metalness={0.5} />
      </StaticInstances>
      <mesh position={[-1.75, TOP + 0.09, 1.25]} receiveShadow>
        <boxGeometry args={[1.8, 0.06, 1.05]} />
        <meshStandardMaterial color="#A9C49E" roughness={1} />
      </mesh>
      <StaticInstances items={shrubs} castShadow>
        <icosahedronGeometry args={[1, 1]} />
        <meshStandardMaterial roughness={0.95} />
      </StaticInstances>
    </group>
  )
}

/* ------------------------------------------- drop target, status halo, hit proxy */

function Halos() {
  const dropGeo = useMemo(() => roundedRingGeometry(W + 1.6, D + 1.6, 0.6, 0.08), [])
  const statusGeo = useMemo(() => roundedRingGeometry(W + 0.9, D + 0.9, 0.4, 0.12), [])
  const drop = useRef<THREE.Mesh>(null!)
  const dropMat = useRef<THREE.MeshBasicMaterial>(null!)
  const statusMat = useRef<THREE.MeshBasicMaterial>(null!)
  const status = useApp((s) => s.status.tower ?? 'nodata')
  const hasFile = useApp((s) => s.hasFile)
  useFrame(() => {
    const t = fx.time
    const k = (t * 0.7) % 1
    const drag = Math.max(fx.drag * 0.6, fx.dragTarget)
    drop.current.scale.setScalar(1 + k * 0.08 * fx.motion)
    dropMat.current.opacity = drag * (1 - k) * 0.85 + (hasFile ? 0 : 0)
    dropMat.current.color.set(fx.dragTarget > 0.5 ? '#D99A32' : '#2E9E6A')
    statusMat.current.opacity = fx.diag * 0.75
  })
  return (
    <group position={[0, Y0 + 0.02, 0]}>
      <mesh ref={drop} geometry={dropGeo} renderOrder={3}>
        <meshBasicMaterial ref={dropMat} transparent opacity={0} depthWrite={false} toneMapped={false} />
      </mesh>
      <mesh geometry={statusGeo} renderOrder={3}>
        <meshBasicMaterial ref={statusMat} color={TOWER_STATUS_COLORS[status]} transparent opacity={0} depthWrite={false} toneMapped={false} />
      </mesh>
    </group>
  )
}

export function Tower({ proxyRef, onActivate }: { proxyRef: React.RefObject<THREE.Mesh | null>; onActivate: () => void }) {
  const click = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation()
    onActivate()
  }
  const h = TOP + PARAPET + 0.6
  return (
    <group>
      <Site />
      <Facade />
      <Halos />
      {/* invisible click & drag target around the building */}
      <mesh
        ref={proxyRef}
        position={[0, h / 2, 0]}
        onClick={click}
        onPointerOver={(e) => {
          e.stopPropagation()
          document.body.style.cursor = 'pointer'
        }}
        onPointerOut={() => {
          document.body.style.cursor = ''
        }}
      >
        <boxGeometry args={[W + 1.2, h, D + 1.2]} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} colorWrite={false} />
      </mesh>
    </group>
  )
}
