import { useMemo, useRef } from 'react'
import * as THREE from 'three'
import { useFrame, type ThreeEvent } from '@react-three/fiber'
import type { BuildingModel } from '../simulation/building'
import type { EquipmentSpec } from '../simulation/types'
import { live } from '../simulation/simulationStore'
import { EQUIPMENT_STATUS_COLOR } from './colors'
import { SLAB, floorY } from './geom'
import { floorShown, type Visibility } from './Shell'

export { equipmentPosition } from './equipmentPos'
import { equipmentPosition } from './equipmentPos'

const SIZE: Record<EquipmentSpec['type'], [number, number, number]> = {
  chiller: [7.5, 2.3, 3.2],
  boiler: [4.2, 1.9, 2.4],
  ahu: [3.2, 1.9, 1.6],
  pump: [1.6, 1.1, 1.0],
  panel: [0.9, 1.9, 0.35],
  server_cooling: [1.4, 1.9, 0.9],
}

const M = {
  casing: new THREE.MeshStandardMaterial({ color: '#D5DAD7', roughness: 0.45, metalness: 0.55 }),
  casingDark: new THREE.MeshStandardMaterial({ color: '#8F9894', roughness: 0.5, metalness: 0.6 }),
  skid: new THREE.MeshStandardMaterial({ color: '#2F3538', roughness: 0.6, metalness: 0.5 }),
  louver: new THREE.MeshStandardMaterial({ color: '#AEB5B2', roughness: 0.4, metalness: 0.7 }),
  fan: new THREE.MeshStandardMaterial({ color: '#2B3134', roughness: 0.5, metalness: 0.4 }),
  blade: new THREE.MeshStandardMaterial({ color: '#6D7775', roughness: 0.4, metalness: 0.6 }),
  pipeCold: new THREE.MeshStandardMaterial({ color: '#3F79B5', roughness: 0.4, metalness: 0.4 }),
  pipeWarm: new THREE.MeshStandardMaterial({ color: '#C4633F', roughness: 0.4, metalness: 0.4 }),
  cabinet: new THREE.MeshStandardMaterial({ color: '#B9C0BD', roughness: 0.5, metalness: 0.45 }),
  screen: new THREE.MeshBasicMaterial({ color: '#7FD3A8', toneMapped: false }),
}
const BOX = new THREE.BoxGeometry(1, 1, 1)
const CYL = new THREE.CylinderGeometry(0.5, 0.5, 1, 20)

/** Recognisable plant models (dimensions representative), status shown as a lamp + outline, never as a coloured block. */
function Model({ e, sx, sy, sz, fans }: { e: EquipmentSpec; sx: number; sy: number; sz: number; fans: React.RefObject<THREE.Group | null> }) {
  const B = (m: THREE.Material, x: number, y: number, z: number, w: number, h: number, d: number, key: string | number) => (
    <mesh key={key} geometry={BOX} material={m} position={[x, y, z]} scale={[w, h, d]} castShadow />
  )
  if (e.type === 'chiller' || e.type === 'boiler') {
    const n = e.type === 'chiller' ? 3 : 2
    const fx = (k: number) => -sx / 2 + (sx / n) * (k + 0.5)
    return (
      <group>
        {B(M.skid, 0, 0.08, 0, sx + 0.2, 0.16, sz + 0.2, 'skid')}
        {B(M.casing, 0, 0.16 + sy / 2, 0, sx, sy, sz, 'body')}
        {/* condenser coil louvers on both long sides */}
        {Array.from({ length: 7 }, (_, k) => B(M.louver, 0, 0.35 + k * (sy / 8), sz / 2 + 0.01, sx - 0.3, 0.05, 0.03, `l${k}`))}
        {Array.from({ length: 7 }, (_, k) => B(M.louver, 0, 0.35 + k * (sy / 8), -sz / 2 - 0.01, sx - 0.3, 0.05, 0.03, `r${k}`))}
        <group ref={fans} position={[0, 0.16 + sy + 0.12, 0]}>
          {Array.from({ length: n }, (_, k) => (
            <group key={k} position={[fx(k), 0, 0]}>
              <mesh geometry={CYL} material={M.fan} scale={[Math.min(1.9, sz * 0.62), 0.24, Math.min(1.9, sz * 0.62)]} />
              <group position={[0, 0.14, 0]}>
                {[0, 1, 2].map((b) => (
                  <mesh key={b} geometry={BOX} material={M.blade} rotation-y={(b * Math.PI) / 3} scale={[Math.min(1.7, sz * 0.55), 0.02, 0.16]} />
                ))}
              </group>
            </group>
          ))}
        </group>
        {/* water connections */}
        <mesh geometry={CYL} material={M.pipeCold} position={[-sx / 2 - 0.35, 0.7, -sz * 0.2]} rotation-z={Math.PI / 2} scale={[0.22, 0.7, 0.22]} />
        <mesh geometry={CYL} material={M.pipeWarm} position={[-sx / 2 - 0.35, 0.7, sz * 0.2]} rotation-z={Math.PI / 2} scale={[0.22, 0.7, 0.22]} />
      </group>
    )
  }
  if (e.type === 'ahu') {
    // filter | coil | fan sections, access doors, supply duct collar on top
    const secs = [0.28, 0.32, 0.4]
    let x0 = -sx / 2
    return (
      <group>
        {B(M.skid, 0, 0.06, 0, sx + 0.1, 0.12, sz + 0.1, 'skid')}
        {secs.map((f, k) => {
          const w = sx * f
          const cx = x0 + w / 2
          x0 += w
          return (
            <group key={k}>
              {B(k === 1 ? M.casingDark : M.casing, cx, 0.12 + sy / 2, 0, w - 0.03, sy, sz, `s${k}`)}
              {B(M.louver, cx, 0.12 + sy / 2, sz / 2 + 0.015, w * 0.7, sy * 0.75, 0.02, `d${k}`)}
              {B(M.skid, cx + w * 0.28, 0.12 + sy / 2, sz / 2 + 0.035, 0.04, 0.22, 0.04, `h${k}`)}
            </group>
          )
        })}
        {B(M.louver, sx * 0.3, 0.12 + sy + 0.2, 0, sx * 0.25, 0.4, sz * 0.6, 'collar')}
        <group ref={fans} />
      </group>
    )
  }
  if (e.type === 'pump') {
    return (
      <group>
        {B(M.skid, 0, 0.05, 0, sx, 0.1, sz, 'base')}
        <mesh geometry={CYL} material={M.casingDark} position={[-sx * 0.15, 0.45, 0]} rotation-z={Math.PI / 2} scale={[0.5, sx * 0.55, 0.5]} castShadow />
        <mesh geometry={CYL} material={M.pipeCold} position={[sx * 0.28, 0.45, 0]} scale={[0.62, 0.32, 0.62]} rotation-x={Math.PI / 2} castShadow />
        <mesh geometry={CYL} material={M.pipeCold} position={[sx * 0.28, 0.95, 0]} scale={[0.2, 0.7, 0.2]} />
        <mesh geometry={CYL} material={M.pipeCold} position={[sx * 0.62, 0.45, 0]} rotation-z={Math.PI / 2} scale={[0.2, 0.6, 0.2]} />
        <group ref={fans} />
      </group>
    )
  }
  // electrical panel / server-room cooler: cabinet with door, handle, display
  return (
    <group>
      {B(M.cabinet, 0, sy / 2 + 0.02, 0, sx, sy, sz, 'cab')}
      {B(M.casingDark, 0, sy / 2 + 0.02, sz / 2 + 0.006, 0.01, sy * 0.96, 0.01, 'split')}
      {B(M.skid, sx * 0.38, sy * 0.55, sz / 2 + 0.02, 0.03, 0.18, 0.03, 'handle')}
      <mesh geometry={BOX} material={M.screen} position={[-sx * 0.2, sy * 0.78, sz / 2 + 0.012]} scale={[sx * 0.35, 0.14, 0.01]} />
      {e.type === 'server_cooling' && Array.from({ length: 6 }, (_, k) => B(M.louver, 0, 0.3 + k * 0.18, sz / 2 + 0.015, sx * 0.8, 0.05, 0.02, `g${k}`))}
      <group ref={fans} />
    </group>
  )
}

function Unit({ m, e, k, selected, onSelect, showInterior, roofShown, active }: { m: BuildingModel; e: EquipmentSpec; k: number; selected: boolean; onSelect: (id: string) => void; showInterior: boolean; roofShown: boolean; active: boolean }) {
  const [x, y, z] = equipmentPosition(m, e)
  const [sx, sy, sz] = SIZE[e.type]
  const fans = useRef<THREE.Group>(null)
  const ring = useRef<THREE.Mesh>(null!)
  const lamp = useRef<THREE.MeshBasicMaterial>(null!)
  const edge = useRef<THREE.LineBasicMaterial>(null!)
  const rooftop = e.type === 'chiller' || e.type === 'boiler'
  const lift = rooftop ? 0.15 : 0.02
  const edges = useMemo(() => new THREE.EdgesGeometry(new THREE.BoxGeometry(sx + 0.12, sy + 0.12, sz + 0.12)), [sx, sy, sz])
  const acc = useRef(1)
  useFrame((_, dt) => {
    const tw = live.twin
    if (!tw) return
    const eng = tw.engine(live.state.view)
    const run = eng.eqStatus[k] !== 3
    if (fans.current) fans.current.children.forEach((c) => (c.children[1] ? (c.children[1].rotation.y += dt * (run ? 9 : 0)) : null))
    if (ring.current) ring.current.rotation.z += dt * 0.8
    acc.current += dt
    if (acc.current < 0.25) return
    acc.current = 0
    const st = eng.eqStatus[k]
    const col = EQUIPMENT_STATUS_COLOR[st] ?? '#9AA3A0'
    if (lamp.current) lamp.current.color.set(col)
    if (edge.current) {
      edge.current.color.set(selected ? '#176B49' : col)
      edge.current.opacity = selected ? 1 : st === 1 || st === 2 ? 0.55 + 0.35 * Math.sin(performance.now() / 300) : 0.45
    }
  })
  if (rooftop ? !roofShown : !showInterior) return null
  const click = (ev: ThreeEvent<MouseEvent>) => {
    ev.stopPropagation()
    onSelect(e.id)
  }
  return (
    <group position={[x, y + lift, z]}>
      <group onClick={click} onPointerOver={(ev) => { ev.stopPropagation(); document.body.style.cursor = 'pointer' }} onPointerOut={() => (document.body.style.cursor = '')}>
        <Model e={e} sx={sx} sy={sy} sz={sz} fans={fans} />
      </group>
      {/* status lamp (always) and outline (equipment map or selection) */}
      <mesh position={[sx / 2 - 0.12, sy + 0.12, sz / 2 + 0.02]}>
        <sphereGeometry args={[rooftop ? 0.14 : 0.05, 12, 8]} />
        <meshBasicMaterial ref={lamp} color="#43A578" toneMapped={false} />
      </mesh>
      {(active || selected) && (
        <lineSegments geometry={edges} position={[0, sy / 2, 0]}>
          <lineBasicMaterial ref={edge} color="#43A578" transparent opacity={0.5} depthTest={false} />
        </lineSegments>
      )}
      {selected && (
        <mesh ref={ring} position={[0, 0.06, 0]} rotation-x={-Math.PI / 2}>
          <ringGeometry args={[Math.max(sx, sz) * 0.75, Math.max(sx, sz) * 0.75 + 0.18, 48]} />
          <meshBasicMaterial color="#176B49" transparent opacity={0.9} depthTest={false} />
        </mesh>
      )}
    </group>
  )
}

/** Plant equipment, ducts and (equipment view) animated airflow. */
export function EquipmentLayer({ m, vis, active, selected, onSelect }: { m: BuildingModel; vis: Visibility; active: boolean; selected: string | null; onSelect: (id: string) => void }) {
  const top = m.floors * m.cfg.floor_height_m
  const interiorFloors = (f: number) =>
    vis.viewMode === 'equipment' || ((vis.viewMode === 'floor' || vis.viewMode === 'room') && vis.floor === f) || (vis.viewMode === 'section' && floorShown(vis, f))
  const ahus = m.equipment.filter((e) => e.type === 'ahu')
  const particles = useRef<THREE.InstancedMesh>(null!)
  const N = 90
  const seeds = useMemo(() => Array.from({ length: N }, (_, i) => ({ a: (i * 0.618) % 1, lane: i % Math.max(1, ahus.length) })), [ahus.length])
  const dummy = useMemo(() => new THREE.Object3D(), [])
  useFrame((st) => {
    if (!particles.current) return
    const tw = live.twin
    const eng = tw?.engine(live.state.view)
    const t = st.clock.elapsedTime
    seeds.forEach((s, i) => {
      const ahu = ahus[s.lane]
      const k = m.equipment.indexOf(ahu)
      const on = active && eng ? eng.eqStatus[k] !== 3 : false
      const [ax, ay] = equipmentPosition(m, ahu)
      const p = (s.a + t * 0.12) % 1
      // from the roof intake down the riser to the AHU floor, then along the corridor
      const yTop = top
      const yA = ay + 1.6
      const xr = m.fp.coreW / 2 + 0.6
      const legs = (yTop - yA) / (yTop - yA + Math.abs(ax - xr) + 6)
      if (p < legs) dummy.position.set(xr, yTop - (p / legs) * (yTop - yA), -m.fp.coreD / 2 - 0.6)
      else {
        const q = (p - legs) / (1 - legs)
        dummy.position.set(xr + (ax - xr) * q, yA, -m.fp.coreD / 2 - 0.6 + (m.fp.D * 0.08) * q)
      }
      // streaks oriented along the flow (vertical in the riser, horizontal along the floor duct)
      dummy.rotation.set(p < legs ? 0 : 0, 0, p < legs ? 0 : Math.PI / 2)
      dummy.scale.setScalar(on ? 0.13 : 0)
      dummy.updateMatrix()
      particles.current.setMatrixAt(i, dummy.matrix)
    })
    particles.current.instanceMatrix.needsUpdate = true
  })
  return (
    <group>
      {m.equipment.map((e, k) => (
        <Unit key={e.id} m={m} e={e} k={k} active={active} selected={selected === e.id} onSelect={onSelect} showInterior={(e.type !== 'chiller' && e.type !== 'boiler') && interiorFloors(e.floor) && floorShown(vis, e.floor)} roofShown={floorShown(vis, m.floors)} />
      ))}
      {active && (
        <>
          {/* main supply riser in the core and a duct on each AHU floor */}
          <mesh position={[m.fp.coreW / 2 + 0.6, top / 2, -m.fp.coreD / 2 - 0.6]}>
            <boxGeometry args={[0.9, top, 0.9]} />
            <meshStandardMaterial color="#C3CDD1" transparent opacity={0.35} roughness={0.35} metalness={0.5} />
          </mesh>
          {ahus.map((a) => {
            const [, ay] = equipmentPosition(m, a)
            return (
              <mesh key={a.id} position={[0, ay + m.cfg.floor_height_m - SLAB - 0.45, -m.fp.coreD / 2 - 0.6]}>
                <boxGeometry args={[m.fp.W * 0.8, 0.45, 0.7]} />
                <meshStandardMaterial color="#C3CDD1" transparent opacity={0.4} roughness={0.35} metalness={0.5} />
              </mesh>
            )
          })}
          {/* chilled-water supply (blue) and return (warm) risers from the roof plant down the core */}
          {[0, 1].map((r) => (
            <mesh key={r} geometry={CYL} material={r ? M.pipeWarm : M.pipeCold} position={[-m.fp.coreW / 2 - 0.5 - r * 0.45, top / 2, -m.fp.coreD / 2 - 0.5]} scale={[0.28, top, 0.28]} />
          ))}
          <instancedMesh ref={particles} args={[undefined, undefined, N]}>
            <capsuleGeometry args={[0.5, 2.2, 4, 8]} />
            <meshBasicMaterial color="#8CC0EE" transparent opacity={0.8} toneMapped={false} />
          </instancedMesh>
        </>
      )}
    </group>
  )
}
