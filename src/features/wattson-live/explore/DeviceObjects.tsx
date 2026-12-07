import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { useFrame } from '@react-three/fiber'
import type { BuildingModel } from '../simulation/building'
import { live } from '../simulation/simulationStore'
import { hhmm } from '../components/fmt'
import { roomFrame, furnish } from '../scene/geom'
import { ceilingH } from './Interiors'
import { getMats } from './materials'
import { FLOOR_TOP, type FloorWorld } from './world'

/**
 * Interactive building devices of the walk-through, drawn from the shared device registry spots (world.ts):
 * wall light switches (LED = simulated light state), motorised blinds (height = simulated blind position),
 * corridor lighting panels, electrical distribution boards and the BMS video wall with live (simulated) values.
 * Every value shown here is read from the simulation — nothing is a real sensor reading.
 */

const _m = new THREE.Matrix4()
const _q = new THREE.Quaternion()
const _p = new THREE.Vector3()
const _s = new THREE.Vector3()
const _e = new THREE.Euler()
const _c = new THREE.Color()
const BOX = new THREE.BoxGeometry(1, 1, 1)

function slatTexture() {
  const c = document.createElement('canvas')
  c.width = 32
  c.height = 64
  const g = c.getContext('2d')!
  for (let y = 0; y < 64; y += 8) {
    const gr = g.createLinearGradient(0, y, 0, y + 8)
    gr.addColorStop(0, '#F1EFEA')
    gr.addColorStop(0.7, '#D9D6CF')
    gr.addColorStop(1, '#A7A49D')
    g.fillStyle = gr
    g.fillRect(0, y, 32, 8)
  }
  const t = new THREE.CanvasTexture(c)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.colorSpace = THREE.SRGBColorSpace
  return t
}
let slats: THREE.CanvasTexture | null = null

export function DeviceObjects({ m, w }: { m: BuildingModel; w: FloorWorld }) {
  const switches = useMemo(() => w.spots.filter((s) => s.kind === 'switch'), [w])
  const panels = useMemo(() => w.spots.filter((s) => s.kind === 'corridor' || s.kind === 'panelboard'), [w])
  const bms = useMemo(() => w.spots.find((s) => s.kind === 'bms') ?? null, [w])
  // blinds: one panel per facade window band of each room, hanging from the ceiling
  const blinds = useMemo(() => {
    const H = ceilingH(m)
    return w.spots
      .filter((s) => s.kind === 'blinds')
      .map((s) => {
        const f = roomFrame(m.boxes.get(s.roomId!)!)
        return { i: m.roomIndex.get(s.roomId!)!, x: s.pos[0] - s.normal[0] * 0.06, z: s.pos[1] - s.normal[1] * 0.06, ry: Math.atan2(s.normal[0], s.normal[1]), len: Math.max(0.5, f.len - 0.25), H }
      })
  }, [m, w])
  const sw = useRef<THREE.InstancedMesh>(null!)
  const led = useRef<THREE.InstancedMesh>(null!)
  const bl = useRef<THREE.InstancedMesh>(null!)
  const box = useRef<THREE.InstancedMesh>(null!)
  const pled = useRef<THREE.InstancedMesh>(null!)
  const blindMat = useMemo(() => {
    if (!slats) slats = slatTexture()
    return new THREE.MeshStandardMaterial({ map: slats, roughness: 0.7, side: THREE.DoubleSide })
  }, [])
  useLayoutEffect(() => {
    switches.forEach((s, i) => {
      _q.setFromEuler(_e.set(0, Math.atan2(s.normal[0], s.normal[1]), 0))
      sw.current.setMatrixAt(i, _m.compose(_p.set(s.pos[0], w.y + FLOOR_TOP + s.h, s.pos[1]), _q, _s.set(0.085, 0.12, 0.012)))
      led.current.setMatrixAt(i, _m.compose(_p.set(s.pos[0] + s.normal[0] * 0.008, w.y + FLOOR_TOP + s.h + 0.035, s.pos[1] + s.normal[1] * 0.008), _q, _s.set(0.012, 0.012, 0.004)))
    })
    panels.forEach((s, i) => {
      _q.setFromEuler(_e.set(0, Math.atan2(s.normal[0], s.normal[1]), 0))
      const big = s.kind === 'panelboard'
      const d = big ? 0.22 : 0.03
      box.current.setMatrixAt(i, _m.compose(_p.set(s.pos[0] + s.normal[0] * d / 2, w.y + FLOOR_TOP + (big ? 0.95 : s.h), s.pos[1] + s.normal[1] * d / 2), _q, _s.set(big ? 0.75 : 0.22, big ? 1.8 : 0.3, d)))
      pled.current.setMatrixAt(i, _m.compose(_p.set(s.pos[0] + s.normal[0] * (d + 0.004), w.y + FLOOR_TOP + (big ? 1.55 : s.h + 0.08), s.pos[1] + s.normal[1] * (d + 0.004)), _q, _s.set(big ? 0.3 : 0.14, big ? 0.06 : 0.05, 0.004)))
    })
    for (const r of [sw, led, box, pled]) {
      r.current.instanceMatrix.needsUpdate = true
      r.current.computeBoundingSphere()
    }
  }, [switches, panels, w])
  const acc = useRef(1)
  useFrame((_, dt) => {
    acc.current += dt
    if (acc.current < 0.3) return
    acc.current = 0
    const tw = live.twin
    if (!tw) return
    const e = tw.engine(live.state.view)
    switches.forEach((s, k) => {
      const i = m.roomIndex.get(s.roomId!)!
      led.current.setColorAt(k, _c.set(e.lights[i] === 1 ? '#5BE09A' : '#E0634F'))
    })
    if (led.current.instanceColor) led.current.instanceColor.needsUpdate = true
    blinds.forEach((b, k) => {
      const drop = Math.max(0.04, e.blind[b.i] * (b.H - 0.15))
      _q.setFromEuler(_e.set(0, b.ry, 0))
      bl.current.setMatrixAt(k, _m.compose(_p.set(b.x, w.y + FLOOR_TOP + b.H - drop / 2, b.z), _q, _s.set(b.len, drop, 0.02)))
    })
    if (blinds.length) {
      bl.current.instanceMatrix.needsUpdate = true
      bl.current.computeBoundingSphere()
    }
    const f = w.floor - 1
    panels.forEach((s, k) => {
      const reduced = s.kind === 'corridor' && e.ctl && e.ctl.corridor[f] === 1
      pled.current.setColorAt(k, _c.set(s.kind === 'panelboard' ? '#3FD08A' : reduced ? '#F2C14E' : '#5BE09A'))
    })
    if (pled.current.instanceColor) pled.current.instanceColor.needsUpdate = true
  })
  return (
    <group>
      <instancedMesh ref={sw} args={[BOX, undefined, Math.max(1, switches.length)]}>
        <meshStandardMaterial color="#F6F5F1" roughness={0.35} />
      </instancedMesh>
      <instancedMesh ref={led} args={[BOX, undefined, Math.max(1, switches.length)]}>
        <meshBasicMaterial toneMapped={false} />
      </instancedMesh>
      <instancedMesh ref={bl} args={[BOX, blindMat, Math.max(1, blinds.length)]} castShadow />
      <instancedMesh ref={box} args={[BOX, getMats().cabinetGray, Math.max(1, panels.length)]} />
      <instancedMesh ref={pled} args={[BOX, undefined, Math.max(1, panels.length)]}>
        <meshBasicMaterial toneMapped={false} />
      </instancedMesh>
      {bms && <BmsRoom m={m} w={w} roomId={bms.roomId!} />}
    </group>
  )
}

/** Live (simulated) building overview for the BMS video wall: per-floor load bars, totals, outdoor conditions. */
function drawWall(c: HTMLCanvasElement, m: BuildingModel) {
  const g = c.getContext('2d')!
  const W = c.width
  const H = c.height
  g.fillStyle = '#0E1A22'
  g.fillRect(0, 0, W, H)
  const tw = live.twin
  g.fillStyle = '#7FD3A8'
  g.font = 'bold 30px Inter, Arial'
  g.fillText('Wattson AI · Bina idarəetmə mərkəzi', 24, 44)
  g.fillStyle = '#8FA3AE'
  g.font = '18px Inter, Arial'
  g.fillText('Simulyasiya · real sensor oxunuşu deyil', 24, 72)
  if (!tw) return
  const e = tw.engine(live.state.view)
  g.fillStyle = '#FFFFFF'
  g.font = 'bold 26px Inter, Arial'
  g.fillText(hhmm(tw.t), W - 120, 44)
  // KPIs
  const kpi: [string, string][] = [
    ['Ümumi yük', `${e.totalKw.toFixed(0)} kW`],
    ['Bayır', `${tw.outdoor.toFixed(1)} °C`],
    ['Xarici işıq', `${e.outdoorKw.toFixed(1)} kW`],
  ]
  kpi.forEach(([k, v], j) => {
    const x = 24 + j * 230
    g.fillStyle = '#16303D'
    g.fillRect(x, 92, 215, 78)
    g.fillStyle = '#8FA3AE'
    g.font = '17px Inter, Arial'
    g.fillText(k, x + 12, 118)
    g.fillStyle = '#FFFFFF'
    g.font = 'bold 28px Inter, Arial'
    g.fillText(v, x + 12, 156)
  })
  // per-floor load bars
  const n = m.floors
  const per: number[] = []
  for (let f = 0; f < n; f++) {
    let s = e.floorCommonKw[f] ?? 0
    for (const r of m.byFloor[f]) {
      const i = m.roomIndex.get(r.id)!
      s += e.lightKw[i] + e.plugKw[i] + e.hvacKw[i] + e.fanKw[i]
    }
    per.push(s)
  }
  const mx = Math.max(1, ...per)
  const top = 196
  const bh = Math.min(26, (H - top - 20) / n - 4)
  per.forEach((v, f) => {
    const y = top + f * (bh + 4)
    g.fillStyle = '#8FA3AE'
    g.font = `${Math.min(17, bh)}px Inter, Arial`
    g.fillText(`${f + 1}`, 24, y + bh - 4)
    g.fillStyle = '#1C3442'
    g.fillRect(60, y, W - 200, bh)
    g.fillStyle = v / mx > 0.8 ? '#E8893A' : '#3FB07D'
    g.fillRect(60, y, ((W - 200) * v) / mx, bh)
    g.fillStyle = '#FFFFFF'
    g.fillText(`${v.toFixed(0)} kW`, W - 128, y + bh - 4)
  })
}

function BmsRoom({ m, w, roomId }: { m: BuildingModel; w: FloorWorld; roomId: string }) {
  const r = m.rooms[m.roomIndex.get(roomId)!]
  const f = roomFrame(m.boxes.get(roomId)!)
  const furn = useMemo(() => furnish(r, f), [r, f])
  const wall = furn.walls[0]
  const tex = useMemo(() => {
    const c = document.createElement('canvas')
    c.width = 1024
    c.height = 560
    const t = new THREE.CanvasTexture(c)
    t.colorSpace = THREE.SRGBColorSpace
    t.anisotropy = 4
    return t
  }, [])
  useEffect(() => () => tex.dispose(), [tex])
  const acc = useRef(10)
  useFrame((_, dt) => {
    acc.current += dt
    if (acc.current < 2) return
    acc.current = 0
    drawWall(tex.image as HTMLCanvasElement, m)
    tex.needsUpdate = true
  })
  if (!wall) return null
  const len = Math.max(Math.abs(Math.sin(wall.rot)) > 0.5 ? wall.sz : wall.sx, 1.5)
  // the video wall stands near the facade and faces the operator desks (towards the corridor side of the room)
  const ry = Math.atan2(f.ix, f.iz)
  const nx = f.ix
  const nz = f.iz
  return (
    <group>
      <mesh position={[wall.x, w.y + FLOOR_TOP + 1.35, wall.z]} rotation-y={ry} castShadow material={getMats().graphite}>
        <boxGeometry args={[len, 1.7, 0.12]} />
      </mesh>
      <mesh position={[wall.x + nx * 0.065, w.y + FLOOR_TOP + 1.35, wall.z + nz * 0.065]} rotation-y={ry}>
        <planeGeometry args={[len - 0.1, ((len - 0.1) * 560) / 1024 > 1.6 ? 1.6 : ((len - 0.1) * 560) / 1024]} />
        <meshBasicMaterial map={tex} toneMapped={false} />
      </mesh>
    </group>
  )
}
