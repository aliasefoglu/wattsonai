import { useLayoutEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { useFrame } from '@react-three/fiber'
import type { BuildingModel } from '../simulation/building'
import { OUTDOOR } from '../simulation/controls'
import { live } from '../simulation/simulationStore'
import { getMats } from '../explore/materials'
import { siteLayout } from './siteLayout'
import { setMatrix } from './Shell'

/**
 * Landscaped campus of the representative SOCAR-inspired headquarters: entrance plaza with a reflecting pool,
 * flagpoles, stone signage, benches, planters, gardens with trees / shrubs / flower beds, parking, bicycle racks and
 * the outdoor lighting circuits whose brightness follows the SIMULATED outdoor-lighting control (EXT-* devices).
 * Procedural geometry with CC0 PBR textures. Not a replica of a real site.
 */

const LOGO_URL = `${import.meta.env.BASE_URL}live/brand/socar.png`
let logo: THREE.Texture | null = null
export function socarLogoTexture() {
  if (!logo) {
    logo = new THREE.TextureLoader().load(LOGO_URL)
    logo.colorSpace = THREE.SRGBColorSpace
    logo.anisotropy = 8
  }
  return logo
}
export const LOGO_ASPECT = 1024 / 242

/** Lumpy organic sphere for tree crowns and shrubs (deterministic vertex noise). */
function lumpy(detail = 2, amt = 0.18) {
  const g = new THREE.IcosahedronGeometry(1, detail)
  const p = g.attributes.position as THREE.BufferAttribute
  const v = new THREE.Vector3()
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i)
    const n = Math.sin(v.x * 5.1 + v.y * 3.7) * Math.cos(v.z * 4.3 - v.x * 2.1) + Math.sin(v.y * 7.3 + v.z * 1.9) * 0.5
    v.multiplyScalar(1 + amt * n)
    p.setXYZ(i, v.x, v.y, v.z)
  }
  g.computeVertexNormals()
  return g
}

/** Foliage material with a subtle wind sway (vertex shader, per-instance phase from its world position). */
function foliage(color: string) {
  const m = new THREE.MeshStandardMaterial({ color, roughness: 0.85, flatShading: false })
  const uniforms = { uTime: { value: 0 } }
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = uniforms.uTime
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime;').replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      #ifdef USE_INSTANCING
        vec3 ip = instanceMatrix[3].xyz;
        float ph = ip.x * 0.37 + ip.z * 0.23;
        float h = max(0.0, transformed.y + 1.0) * 0.5;
        transformed.x += sin(uTime * 1.3 + ph) * 0.05 * h;
        transformed.z += cos(uTime * 1.1 + ph * 1.3) * 0.04 * h;
      #endif`,
    )
  }
  m.customProgramCacheKey = () => `foliage-${color}`
  return { m, uniforms }
}

const BOX = new THREE.BoxGeometry(1, 1, 1)
const CYL = new THREE.CylinderGeometry(0.5, 0.5, 1, 14)

function Instanced({ geo, mat, items, castShadow = false }: { geo: THREE.BufferGeometry; mat: THREE.Material; items: [number, number, number, number, number, number, number?][]; castShadow?: boolean }) {
  const ref = useRef<THREE.InstancedMesh>(null!)
  useLayoutEffect(() => {
    items.forEach(([x, y, z, sx, sy, sz, ry], i) => setMatrix(ref.current, i, x, y, z, sx, sy, sz, ry ?? 0))
    ref.current.instanceMatrix.needsUpdate = true
    ref.current.computeBoundingSphere()
  }, [items])
  return <instancedMesh ref={ref} args={[geo, mat, Math.max(1, items.length)]} castShadow={castShadow} receiveShadow />
}

export function Site({ m }: { m: BuildingModel }) {
  const L = useMemo(() => siteLayout(m), [m])
  const mats = getMats()
  const { W, D } = m.fp
  const top = m.floors * m.cfg.floor_height_m
  const z0 = L.entrance.z0
  const crownGeo = useMemo(() => lumpy(2, 0.2), [])
  const shrubGeo = useMemo(() => lumpy(1, 0.25), [])
  const leafA = useMemo(() => foliage('#58784A'), [])
  const leafB = useMemo(() => foliage('#6E8E4F'), [])
  const shrubM = useMemo(() => foliage('#4E6E43'), [])
  const bark = useMemo(() => new THREE.MeshStandardMaterial({ color: '#5E4C3D', roughness: 0.95 }), [])
  // trees: tapered trunk + 4 crown lumps, two foliage tones
  const trees = useMemo(() => {
    const trunks: [number, number, number, number, number, number][] = []
    const a: [number, number, number, number, number, number][] = []
    const b: [number, number, number, number, number, number][] = []
    L.trees.forEach((t, i) => {
      const s = t.s
      trunks.push([t.x, 1.4 * s, t.z, 0.32 * s, 2.8 * s, 0.32 * s])
      const list = t.hue > 0.5 ? a : b
      list.push([t.x, 3.9 * s, t.z, 2.0 * s, 1.7 * s, 2.0 * s])
      list.push([t.x + 0.9 * s, 3.4 * s, t.z + 0.4 * s, 1.35 * s, 1.15 * s, 1.35 * s])
      list.push([t.x - 0.7 * s, 4.6 * s, t.z - 0.5 * s, 1.3 * s, 1.1 * s, 1.3 * s])
      list.push([t.x - 0.2 * s, 3.2 * s, t.z + (i % 2 ? 0.9 : -0.9) * s, 1.1 * s, 0.95 * s, 1.1 * s])
    })
    return { trunks, a, b }
  }, [L])
  const shrubs = useMemo(() => L.shrubs.map(([x, z, s]) => [x, 0.45 * s, z, 0.9 * s, 0.6 * s, 0.9 * s] as [number, number, number, number, number, number]), [L])
  const hedge = useMemo(() => {
    const out: [number, number, number, number, number, number][] = []
    for (let x = -L.R + 6; x < L.R - 6; x += 1.5) if (Math.hypot(x, L.hedgeZ) < L.R - 2) out.push([x, 0.55, L.hedgeZ, 1.2, 0.75, 0.9])
    return out
  }, [L])
  const flowerDots = useMemo(() => {
    const byColor = new Map<string, [number, number, number, number, number, number][]>()
    L.flowers.forEach((f, k) => {
      const arr = byColor.get(f.color) ?? []
      for (let j = 0; j < 46; j++) {
        const u = ((j * 0.618 + k * 0.31) % 1) - 0.5
        const v = ((j * 0.414 + k * 0.17) % 1) - 0.5
        arr.push([f.x + u * (f.w - 0.4), 0.32, f.z + v * (f.d - 0.3), 0.16, 0.12, 0.16])
      }
      byColor.set(f.color, arr)
    })
    return [...byColor.entries()]
  }, [L])
  const flowerMats = useMemo(() => new Map(flowerDots.map(([c]) => [c, new THREE.MeshStandardMaterial({ color: c, roughness: 0.7 })])), [flowerDots])
  // parked cars
  const carBodies = useMemo(() => L.parking.cars.map((c) => [c.x, 0.55, c.z, c.sx, 0.72, c.sz] as [number, number, number, number, number, number]), [L])
  const carTops = useMemo(() => L.parking.cars.map((c) => [c.x - 0.2, 1.12, c.z, c.sx * 0.52, 0.5, c.sz * 0.9] as [number, number, number, number, number, number]), [L])
  const carRef = useRef<THREE.InstancedMesh>(null!)
  useLayoutEffect(() => {
    L.parking.cars.forEach((c, i) => carRef.current?.setColorAt(i, new THREE.Color(c.color)))
    if (carRef.current?.instanceColor) carRef.current.instanceColor.needsUpdate = true
  }, [L])
  const lines = useMemo(() => {
    const out: [number, number, number, number, number, number][] = []
    for (const col of [0, 1]) {
      const x = L.parking.x0 + 4 + col * 13
      for (let k = 0; k <= 9; k++) out.push([x, 0.045, L.parking.z0 + 0.45 + k * 3.1, 5, 0.01, 0.12])
    }
    return out
  }, [L])
  // outdoor lighting fixtures (lens brightness follows the simulated circuit level)
  const lampMats = useMemo(() => Object.fromEntries(OUTDOOR.map((o) => [o.id, new THREE.MeshBasicMaterial({ color: '#FFF3D6', toneMapped: false })])) as Record<string, THREE.MeshBasicMaterial>, [])
  const acc = useRef(1)
  useFrame((st, dt) => {
    const t = st.clock.elapsedTime
    leafA.uniforms.uTime.value = t
    leafB.uniforms.uTime.value = t
    shrubM.uniforms.uTime.value = t
    acc.current += dt
    if (acc.current < 0.5) return
    acc.current = 0
    const tw = live.twin
    if (!tw) return
    const e = tw.engine(live.state.view)
    OUTDOOR.forEach((o, k) => {
      const lv = e.outdoorLevel[k]
      lampMats[o.id].color.setRGB(0.32 + 0.68 * lv, 0.31 + 0.64 * lv, 0.29 + 0.55 * lv)
    })
  })
  const logoTex = socarLogoTexture()
  const cw = L.entrance.cw
  const cd = L.entrance.cd
  const ch = L.entrance.ch
  return (
    <group>
      {/* ground: lawn disc, building apron, entrance plaza, garden paths, gravel strip */}
      <mesh position={[0, -0.45, 0]} receiveShadow material={mats.grass}>
        <cylinderGeometry args={[L.R, L.R + 0.6, 0.9, 96]} />
      </mesh>
      <mesh position={[0, 0.012, 0]} rotation-x={-Math.PI / 2} receiveShadow material={mats.gravel}>
        <planeGeometry args={[W + 3.4, D + 3.4]} />
      </mesh>
      <mesh position={[0, 0.02, 0]} rotation-x={-Math.PI / 2} receiveShadow material={mats.paving}>
        <planeGeometry args={[W + 1.2, D + 1.2]} />
      </mesh>
      <mesh position={[0, 0.022, (L.plaza.z0 + L.hedgeZ) / 2]} rotation-x={-Math.PI / 2} receiveShadow material={mats.paving}>
        <planeGeometry args={[L.plaza.x1 - L.plaza.x0, L.hedgeZ - L.plaza.z0]} />
      </mesh>
      <mesh position={[0, 0.024, (L.plaza.z0 + L.hedgeZ) / 2]} rotation-x={-Math.PI / 2} receiveShadow material={mats.granite}>
        <planeGeometry args={[5, L.hedgeZ - L.plaza.z0]} />
      </mesh>
      {/* side paths around the building */}
      {[-1, 1].map((s) => (
        <mesh key={s} position={[s * (W / 2 + 6), 0.018, 0]} rotation-x={-Math.PI / 2} receiveShadow material={mats.paving}>
          <planeGeometry args={[3, D + 16]} />
        </mesh>
      ))}
      <mesh position={[0, 0.018, -D / 2 - 6]} rotation-x={-Math.PI / 2} receiveShadow material={mats.paving}>
        <planeGeometry args={[W + 15, 3]} />
      </mesh>
      {[-1, 1].map((s) => (
        <mesh key={`fp${s}`} position={[s * (16 + 12), 0.018, z0 + 10]} rotation-x={-Math.PI / 2} receiveShadow material={mats.paving}>
          <planeGeometry args={[24, 2.4]} />
        </mesh>
      ))}
      {/* parking */}
      <mesh position={[(L.parking.x0 + L.parking.x1) / 2, 0.03, (L.parking.z0 + L.parking.z1) / 2]} rotation-x={-Math.PI / 2} receiveShadow material={mats.asphalt}>
        <planeGeometry args={[L.parking.x1 - L.parking.x0, L.parking.z1 - L.parking.z0]} />
      </mesh>
      <mesh position={[(L.parking.x0 + W / 2) / 2 + 2, 0.03, z0 + 2]} rotation-x={-Math.PI / 2} receiveShadow material={mats.asphalt}>
        <planeGeometry args={[L.parking.x0 - W / 2 + 4, 6]} />
      </mesh>
      <Instanced geo={BOX} mat={mats.whiteLaminate} items={lines} />
      <instancedMesh ref={carRef} args={[BOX, undefined, Math.max(1, carBodies.length)]} castShadow onUpdate={(me) => {
        carBodies.forEach(([x, y, z, sx, sy, sz], i) => setMatrix(me, i, x, y, z, sx, sy, sz))
        me.instanceMatrix.needsUpdate = true
        me.computeBoundingSphere()
      }}>
        <meshStandardMaterial roughness={0.25} metalness={0.7} />
      </instancedMesh>
      <Instanced geo={BOX} mat={mats.plastic} items={carTops} />
      {/* entrance canopy: steel and glass, SOCAR logo on the fascia (original proportions) */}
      <mesh position={[0, ch, z0 + cd / 2]} castShadow material={mats.graphite}>
        <boxGeometry args={[cw, 0.24, cd]} />
      </mesh>
      <mesh position={[0, ch + 0.14, z0 + cd / 2]} material={mats.glass}>
        <boxGeometry args={[cw - 0.4, 0.04, cd - 0.4]} />
      </mesh>
      {L.canopyColumns.map(([x, z], k) => (
        <mesh key={k} position={[x, ch / 2, z]} castShadow material={mats.graphite}>
          <cylinderGeometry args={[0.13, 0.13, ch, 16]} />
        </mesh>
      ))}
      <mesh position={[0, ch + 0.48, z0 + cd + 0.03]} material={mats.whiteLaminate}>
        <boxGeometry args={[cw, 0.74, 0.1]} />
      </mesh>
      <mesh position={[0, ch + 0.48, z0 + cd + 0.085]}>
        <planeGeometry args={[0.52 * LOGO_ASPECT, 0.52]} />
        <meshStandardMaterial map={logoTex} transparent roughness={0.5} />
      </mesh>
      {/* canopy downlights (entrance circuit) */}
      {[-2.6, 0, 2.6].map((x) => (
        <mesh key={x} position={[x, ch - 0.13, z0 + cd / 2]} rotation-x={Math.PI / 2} material={lampMats['EXT-ENT']}>
          <circleGeometry args={[0.18, 20]} />
        </mesh>
      ))}
      {/* stone base band of the ground floor + facade wash light line (facade circuit) */}
      <mesh position={[0, 0.3, z0 + 0.32]} material={mats.granite}>
        <boxGeometry args={[W + 0.6, 0.6, 0.14]} />
      </mesh>
      {[[0, z0 + 0.42, W, 0.04], [0, -z0 - 0.42, W, 0.04]].map(([x, z, w, d], k) => (
        <mesh key={`wash${k}`} position={[x, 0.62, z]} material={lampMats['EXT-FCD']}>
          <boxGeometry args={[w, 0.03, d]} />
        </mesh>
      ))}
      {[-1, 1].map((s) => (
        <mesh key={`washs${s}`} position={[s * (W / 2 + 0.42), 0.62, 0]} material={lampMats['EXT-FCD']}>
          <boxGeometry args={[0.04, 0.03, D]} />
        </mesh>
      ))}
      {/* large logo on the crown of the front facade */}
      <mesh position={[0, top - 1.25, D / 2 + 0.36]}>
        <planeGeometry args={[1.8 * LOGO_ASPECT, 1.8]} />
        <meshStandardMaterial map={logoTex} transparent roughness={0.5} />
      </mesh>
      {/* reflecting pool */}
      <mesh position={[L.pool.x, 0.22, L.pool.z]} castShadow material={mats.granite}>
        <boxGeometry args={[L.pool.sx, 0.44, L.pool.sz]} />
      </mesh>
      <mesh position={[L.pool.x, 0.45, L.pool.z]} rotation-x={-Math.PI / 2} material={mats.water}>
        <planeGeometry args={[L.pool.sx - 0.5, L.pool.sz - 0.5]} />
      </mesh>
      {/* stone monolith with the logo */}
      <mesh position={[L.sign.x, 1.2, L.sign.z]} castShadow material={mats.stone}>
        <boxGeometry args={[L.sign.sx, 2.4, L.sign.sz]} />
      </mesh>
      <mesh position={[L.sign.x, 1.45, L.sign.z + L.sign.sz / 2 + 0.01]}>
        <planeGeometry args={[0.72 * LOGO_ASPECT, 0.72]} />
        <meshStandardMaterial map={logoTex} transparent roughness={0.5} />
      </mesh>
      {/* flagpoles with logo flags */}
      {L.flags.map(([x, z], k) => (
        <group key={k} position={[x, 0, z]}>
          <mesh position={[0, 4.5, 0]} castShadow material={mats.chrome}>
            <cylinderGeometry args={[0.05, 0.07, 9, 10]} />
          </mesh>
          <Flag y={7.9} logo={logoTex} phase={k * 1.3} />
        </group>
      ))}
      {/* benches (timber on granite) and planters */}
      {L.benches.map((b, k) => (
        <group key={k} position={[b.x, 0, b.z]} rotation-y={b.rot}>
          <mesh position={[0, 0.22, 0]} castShadow material={mats.granite}>
            <boxGeometry args={[0.5, 0.44, 2.0]} />
          </mesh>
          <mesh position={[0, 0.47, 0]} castShadow material={mats.woodPanel}>
            <boxGeometry args={[0.6, 0.06, 2.2]} />
          </mesh>
        </group>
      ))}
      {L.planters.map((p, k) => (
        <group key={k} position={[p.x, 0, p.z]}>
          <mesh position={[0, 0.35, 0]} castShadow material={mats.graphite}>
            <boxGeometry args={[p.sx, 0.7, p.sz]} />
          </mesh>
          <mesh position={[0, 0.71, 0]} material={mats.soil}>
            <boxGeometry args={[p.sx - 0.15, 0.02, p.sz - 0.15]} />
          </mesh>
        </group>
      ))}
      <Instanced geo={shrubGeo} mat={shrubM.m} items={L.planters.map((p) => [p.x, 1.15, p.z, 0.85, 0.6, 0.85])} castShadow />
      {/* flower beds */}
      {L.flowers.map((f, k) => (
        <mesh key={k} position={[f.x, 0.12, f.z]} material={mats.soil}>
          <boxGeometry args={[f.w, 0.24, f.d]} />
        </mesh>
      ))}
      {flowerDots.map(([c, items]) => <Instanced key={c} geo={shrubGeo} mat={flowerMats.get(c)!} items={items} />)}
      {/* trees, shrubs and the hedge to the road */}
      <Instanced geo={CYL} mat={bark} items={trees.trunks} castShadow />
      <Instanced geo={crownGeo} mat={leafA.m} items={trees.a} castShadow />
      <Instanced geo={crownGeo} mat={leafB.m} items={trees.b} castShadow />
      <Instanced geo={shrubGeo} mat={shrubM.m} items={[...shrubs, ...hedge]} castShadow />
      {/* street lights (entrance + parking circuits) and garden bollards (landscape circuit) */}
      {L.lamps.map((l, k) => (
        <group key={k} position={[l.x, 0, l.z]}>
          <mesh position={[0, 2.4, 0]} material={mats.graphite}>
            <cylinderGeometry args={[0.055, 0.08, 4.8, 10]} />
          </mesh>
          <mesh position={[0, 4.85, 0]} material={mats.graphite}>
            <boxGeometry args={[0.28, 0.12, 0.75]} />
          </mesh>
          <mesh position={[0, 4.785, 0]} rotation-x={Math.PI / 2} material={lampMats[l.circuit]}>
            <planeGeometry args={[0.22, 0.62]} />
          </mesh>
        </group>
      ))}
      <Instanced geo={CYL} mat={mats.graphite} items={L.bollards.map(([x, z]) => [x, 0.45, z, 0.18, 0.9, 0.18])} />
      <Instanced geo={CYL} mat={lampMats['EXT-LND']} items={L.bollards.map(([x, z]) => [x, 0.84, z, 0.19, 0.08, 0.19])} />
      {/* bicycle racks */}
      {Array.from({ length: 6 }, (_, k) => (
        <mesh key={k} position={[L.bikes.x - L.bikes.sx / 2 + 0.5 + k * 0.9, 0.42, L.bikes.z]} rotation-y={Math.PI / 2} material={mats.chrome}>
          <torusGeometry args={[0.4, 0.025, 8, 20, Math.PI]} />
        </mesh>
      ))}
      {/* outdoor energy control pillar */}
      <group position={[L.panel.x, 0, L.panel.z]}>
        <mesh position={[0, 0.7, 0]} castShadow material={mats.graphite}>
          <boxGeometry args={[0.45, 1.4, 0.3]} />
        </mesh>
        <mesh position={[0, 1.05, 0.155]}>
          <planeGeometry args={[0.34, 0.24]} />
          <meshBasicMaterial color="#1F6B4A" toneMapped={false} />
        </mesh>
      </group>
      <Road m={m} />
    </group>
  )
}

function Flag({ y, logo, phase }: { y: number; logo: THREE.Texture; phase: number }) {
  const ref = useRef<THREE.Mesh>(null!)
  const geo = useMemo(() => new THREE.PlaneGeometry(1.8, 1.1, 12, 4), [])
  const base = useMemo(() => Float32Array.from(geo.attributes.position.array as Float32Array), [geo])
  useFrame((st) => {
    const p = geo.attributes.position as THREE.BufferAttribute
    const t = st.clock.elapsedTime
    for (let i = 0; i < p.count; i++) {
      const x = base[i * 3] + 0.9
      p.setZ(i, Math.sin(x * 3 - t * 3 + phase) * 0.08 * x)
    }
    p.needsUpdate = true
  })
  return (
    <group position={[0.92, y, 0]}>
      <mesh ref={ref} geometry={geo}>
        <meshStandardMaterial color="#FFFFFF" roughness={0.8} side={THREE.DoubleSide} />
      </mesh>
      <mesh position={[0, 0, 0.012]} geometry={geo}>
        <meshStandardMaterial map={logo} transparent alphaTest={0.05} roughness={0.8} polygonOffset polygonOffsetFactor={-1} />
      </mesh>
    </group>
  )
}

/** Access road beyond the hedge with a few passing cars (decorative traffic). */
function Road({ m }: { m: BuildingModel }) {
  const L = siteLayout(m)
  const mats = getMats()
  const cars = useRef<THREE.InstancedMesh>(null!)
  const cabins = useRef<THREE.InstancedMesh>(null!)
  const span = L.R * 1.6
  const fleet = useMemo(() => Array.from({ length: 6 }, (_, k) => ({ off: (k / 6) * span, dir: k % 2 ? 1 : -1, v: 7 + (k % 3) * 1.5, color: ['#2F3A44', '#D9DCDD', '#6E7F8C', '#1E2326', '#B33A2E', '#E8E6E1'][k] })), [span])
  useLayoutEffect(() => {
    fleet.forEach((c, i) => cars.current.setColorAt(i, new THREE.Color(c.color)))
    if (cars.current.instanceColor) cars.current.instanceColor.needsUpdate = true
  }, [fleet])
  useFrame((st) => {
    const t = st.clock.elapsedTime
    fleet.forEach((c, i) => {
      const x = ((((c.off + c.v * t) % span) + span) % span) - span / 2
      const px = c.dir > 0 ? x : -x
      const pz = L.roadZ + c.dir * 1.7
      setMatrix(cars.current, i, px, 0.6, pz, 4.4, 0.72, 1.85)
      setMatrix(cabins.current, i, px - c.dir * 0.2, 1.15, pz, 2.3, 0.52, 1.65)
    })
    cars.current.instanceMatrix.needsUpdate = true
    cabins.current.instanceMatrix.needsUpdate = true
  })
  return (
    <group>
      <mesh position={[0, 0.035, L.roadZ]} rotation-x={-Math.PI / 2} receiveShadow material={mats.asphalt}>
        <planeGeometry args={[span, 7.5]} />
      </mesh>
      <mesh position={[0, 0.04, L.roadZ]} rotation-x={-Math.PI / 2}>
        <planeGeometry args={[span, 0.12]} />
        <meshBasicMaterial color="#E9E6DA" />
      </mesh>
      <instancedMesh ref={cars} args={[BOX, undefined, fleet.length]} castShadow>
        <meshStandardMaterial roughness={0.25} metalness={0.7} />
      </instancedMesh>
      <instancedMesh ref={cabins} args={[BOX, undefined, fleet.length]}>
        <meshStandardMaterial color="#1D2429" roughness={0.1} metalness={0.4} />
      </instancedMesh>
    </group>
  )
}
