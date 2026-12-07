import { useLayoutEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { ex } from './exploreStore'
import { useFrame } from '@react-three/fiber'
import type { BuildingModel } from '../simulation/building'
import { live, useLive } from '../simulation/simulationStore'
import { roomColor, type RoomColorCtx } from '../scene/colors'
import { furnish, local, SLAB } from '../scene/geom'
import { decisionSets } from '../scene/Interior'
import { FLOOR_TOP, type FloorWorld } from './world'
import { getMats, type Mats } from './materials'

/**
 * Architecture and furniture of the CURRENT floor of the walk-through, at walking-distance detail.
 * Everything is batched into instanced meshes per (geometry, material), so a floor costs a few dozen draw calls.
 * Furniture is derived from the same `furnish()` plan that the collision world uses.
 */

export const ceilingH = (m: BuildingModel) => m.cfg.floor_height_m - SLAB - 0.06

type Geo = 'box' | 'cyl' | 'sphere' | 'leaf' | 'cone'
export interface Part {
  m: keyof Mats
  g: Geo
  x: number
  y: number
  z: number
  sx: number
  sy: number
  sz: number
  ry?: number
  rz?: number
  rx?: number
  shadow?: boolean
}

const GEO: Record<Geo, THREE.BufferGeometry> = {
  box: new THREE.BoxGeometry(1, 1, 1),
  cyl: new THREE.CylinderGeometry(0.5, 0.5, 1, 18),
  sphere: new THREE.SphereGeometry(0.5, 16, 12),
  leaf: new THREE.SphereGeometry(0.5, 8, 10),
  cone: new THREE.CylinderGeometry(0.38, 0.5, 1, 18),
}

const _m = new THREE.Matrix4()
const _q = new THREE.Quaternion()
const _e = new THREE.Euler()
const _p = new THREE.Vector3()
const _s = new THREE.Vector3()
const _c = new THREE.Color()

/** Render a list of parts as one InstancedMesh per (geometry, material). */
export function Parts({ parts, castShadow = false }: { parts: Part[]; castShadow?: boolean }) {
  const groups = useMemo(() => {
    const g = new Map<string, Part[]>()
    for (const p of parts) {
      const k = `${p.m}|${p.g}`
      const arr = g.get(k)
      if (arr) arr.push(p)
      else g.set(k, [p])
    }
    return [...g.entries()]
  }, [parts])
  return (
    <>
      {groups.map(([k, list]) => (
        <Batch key={k} list={list} castShadow={castShadow} />
      ))}
    </>
  )
}

function Batch({ list, castShadow }: { list: Part[]; castShadow: boolean }) {
  const ref = useRef<THREE.InstancedMesh>(null!)
  const mats = getMats()
  useLayoutEffect(() => {
    list.forEach((p, i) => {
      _e.set(p.rx ?? 0, p.ry ?? 0, p.rz ?? 0, 'YXZ')
      _q.setFromEuler(_e)
      ref.current.setMatrixAt(i, _m.compose(_p.set(p.x, p.y, p.z), _q, _s.set(p.sx, p.sy, p.sz)))
    })
    ref.current.instanceMatrix.needsUpdate = true
    ref.current.computeBoundingSphere()
  }, [list])
  const first = list[0]
  return (
    <instancedMesh
      ref={ref}
      args={[GEO[first.g], mats[first.m] as THREE.Material, list.length]}
      castShadow={castShadow || !!first.shadow}
      receiveShadow
    />
  )
}

/** A local frame for placing parts: origin (x, z), facing angle th (local +z = forward, local +x = right). */
export function frameAt(x: number, z: number, th: number) {
  const c = Math.cos(th)
  const s = Math.sin(th)
  return (m: keyof Mats, g: Geo, a: number, y: number, b: number, sx: number, sy: number, sz: number, extra: Partial<Part> = {}): Part => ({
    m,
    g,
    x: x + a * c + b * s,
    y,
    z: z - a * s + b * c,
    sx,
    sy,
    sz,
    ry: th + (extra.ry ?? 0),
    rz: extra.rz,
    rx: extra.rx,
    shadow: extra.shadow,
  })
}
const facing = (fx: number, fz: number, tx: number, tz: number) => Math.atan2(tx - fx, tz - fz)

/** Potted dracaena-like plant: a ceramic pot and a fan of long smooth leaf blades leaning outwards. */
export function plant(out: Part[], x: number, z: number, y: number, size = 1) {
  out.push({ m: 'pot', g: 'cone', x, y: y + 0.24 * size, z, sx: 0.42 * size, sy: 0.48 * size, sz: 0.42 * size })
  out.push({ m: 'soil', g: 'cyl', x, y: y + 0.485 * size, z, sx: 0.34 * size, sy: 0.01, sz: 0.34 * size })
  const n = Math.round(12 * Math.min(1.6, size))
  const base = y + 0.46 * size
  for (let k = 0; k < n; k++) {
    const a = (k / n) * Math.PI * 2 + ((k * 2.399) % 1) + x * 3.1
    const tilt = 0.18 + ((k * 7) % 5) * 0.09
    const h = (0.55 + ((k * 3) % 4) * 0.14) * size
    out.push({
      m: 'leaf',
      g: 'leaf',
      x: x + Math.sin(a) * Math.sin(tilt) * h * 0.5,
      y: base + Math.cos(tilt) * h * 0.5,
      z: z + Math.cos(a) * Math.sin(tilt) * h * 0.5,
      sx: 0.075 * size,
      sy: h,
      sz: 0.018,
      ry: a,
      rx: tilt,
    })
  }
}

// ---------------------------------------------------------------- per-floor furniture plan
export interface ScreenSlot {
  x: number
  y: number
  z: number
  ry: number
  w: number
  h: number
  room: number
  kind: number // 0..3 office UI variants, 4 = meeting presentation
}
export interface Plan {
  parts: Part[]
  screens: ScreenSlot[]
  leds: { x: number; y: number; z: number; room: number }[]
  lights: { x: number; z: number; y: number; room: number }[]
}

export function floorPlan(m: BuildingModel, w: FloorWorld): Plan {
  const parts: Part[] = []
  const screens: ScreenSlot[] = []
  const leds: Plan['leds'] = []
  const lights: Plan['lights'] = []
  const y0 = w.y + FLOOR_TOP
  const H = ceilingH(m)
  for (const r of w.rooms) {
    if (w.lobby && r.spec.id === w.lobby.roomId) continue
    const i = m.roomIndex.get(r.spec.id)!
    const f = r.frame
    const fu = furnish(r.spec, f)
    const L = f.len
    const Dp = f.dep
    // ceiling LED panels on a ~2.4 m grid
    const nu = Math.max(1, Math.round(L / 2.4))
    const nv = Math.max(1, Math.round((Dp - 0.6) / 2.4))
    for (let a = 0; a < nu; a++)
      for (let b = 0; b < nv; b++) {
        const [x, z] = local(f, -L / 2 + (L / nu) * (a + 0.5), -Dp / 2 + 0.3 + ((Dp - 0.6) / nv) * (b + 0.5))
        lights.push({ x, z, y: w.y + H, room: i })
      }
    // roller blinds at the glass (partly lowered)
    {
      const [x, z] = local(f, 0, -Dp / 2 + 0.12)
      parts.push({ m: 'fabricWarm', g: 'box', x, y: w.y + H - 0.32, z, sx: f.ax ? L - 0.2 : 0.02, sy: 0.6, sz: f.ax ? 0.02 : L - 0.2 })
      parts.push({ m: 'aluminium', g: 'box', x, y: w.y + H - 0.02, z, sx: f.ax ? L - 0.2 : 0.07, sy: 0.07, sz: f.ax ? 0.07 : L - 0.2 })
    }
    if (r.spec.type === 'office') {
      fu.desks.forEach((d, k) => {
        const ch = fu.chairs[k]
        const th = ch ? facing(ch.x, ch.z, d.x, d.z) : d.rot
        const F = frameAt(d.x, d.z, th)
        // desk: oak top on two steel frames, modesty panel
        parts.push(F('deskTop', 'box', 0, y0 + 0.725, 0, 1.4, 0.03, 0.7))
        for (const s of [-1, 1]) parts.push(F('darkMetal', 'box', s * 0.66, y0 + 0.36, 0, 0.04, 0.72, 0.62))
        parts.push(F('whiteLaminate', 'box', 0, y0 + 0.45, 0.3, 1.24, 0.42, 0.02))
        // monitor (stand, frame) + screen slot facing the chair
        parts.push(F('plastic', 'box', 0, y0 + 0.75, 0.2, 0.22, 0.015, 0.16))
        parts.push(F('plastic', 'box', 0, y0 + 0.88, 0.22, 0.04, 0.26, 0.03))
        parts.push(F('plastic', 'box', 0, y0 + 1.06, 0.2, 0.58, 0.35, 0.025))
        const [sx, sz] = [d.x + Math.sin(th) * 0.186, d.z + Math.cos(th) * 0.186]
        screens.push({ x: sx, y: y0 + 1.06, z: sz, ry: th + Math.PI, w: 0.54, h: 0.31, room: i, kind: (k + i) % 4 })
        parts.push(F('plastic', 'box', -0.05, y0 + 0.745, -0.12, 0.44, 0.015, 0.14))
        parts.push(F('plastic', 'box', 0.3, y0 + 0.745, -0.12, 0.06, 0.02, 0.1))
        // desk lamp
        parts.push(F('darkMetal', 'cyl', -0.58, y0 + 0.75, 0.22, 0.12, 0.02, 0.12))
        parts.push(F('darkMetal', 'box', -0.58, y0 + 0.95, 0.22, 0.015, 0.4, 0.015))
        parts.push(F('chrome', 'cone', -0.53, y0 + 1.13, 0.17, 0.12, 0.08, 0.12))
        if (ch) {
          const C = frameAt(ch.x, ch.z, th)
          parts.push(C('fabric', 'box', 0, y0 + 0.47, 0, 0.5, 0.07, 0.47))
          parts.push(C('fabric', 'box', 0, y0 + 0.82, -0.23, 0.47, 0.55, 0.06, { rx: -0.1 }))
          parts.push(C('darkMetal', 'cyl', 0, y0 + 0.26, 0, 0.05, 0.38, 0.05))
          parts.push(C('darkMetal', 'box', 0, y0 + 0.07, 0, 0.6, 0.03, 0.06))
          parts.push(C('darkMetal', 'box', 0, y0 + 0.07, 0, 0.06, 0.03, 0.6))
          for (const s of [-1, 1]) parts.push(C('plastic', 'box', s * 0.26, y0 + 0.64, -0.02, 0.04, 0.03, 0.3))
        }
      })
      // private office: bookshelf against the side wall near the window, storage under the window
      if (r.spec.archetype === 'office' && L > 1.8) {
        const [bx, bz] = local(f, L / 2 - 0.25, -Dp / 2 + 1.0)
        const th = Math.atan2(-f.ax, -f.az)
        const B = frameAt(bx, bz, th)
        parts.push(B('woodPanel', 'box', 0, y0 + 0.95, 0, 0.9, 1.9, 0.34))
        for (let s = 0; s < 4; s++)
          for (let k = 0; k < 6; k++) parts.push(B(k % 3 === 0 ? 'darkWood' : k % 3 === 1 ? 'fabric' : 'whiteLaminate', 'box', -0.33 + k * 0.12, y0 + 0.3 + s * 0.45, 0.16, 0.06 + (k % 2) * 0.02, 0.26 + ((k + s) % 3) * 0.03, 0.24))
      }
    } else if (r.spec.type === 'meeting') {
      for (const t of fu.tables) {
        const F = frameAt(t.x, t.z, t.rot)
        parts.push(F('darkWood', 'box', 0, y0 + 0.74, 0, t.sx, 0.04, t.sz, { shadow: true }))
        for (const s of [-1, 1]) parts.push(F('chrome', 'box', s * (t.sx / 2 - 0.45), y0 + 0.37, 0, 0.12, 0.72, Math.max(0.3, t.sz - 0.6)))
        parts.push(F('plastic', 'box', 0, y0 + 0.765, 0, 0.18, 0.01, 0.1))
      }
      for (const ch of fu.chairs) {
        const t = fu.tables[0]
        const th = t ? facing(ch.x, ch.z, t.x, t.z) : 0
        const C = frameAt(ch.x, ch.z, th)
        parts.push(C('leather', 'box', 0, y0 + 0.47, 0, 0.5, 0.08, 0.48))
        parts.push(C('leather', 'box', 0, y0 + 0.86, -0.23, 0.5, 0.62, 0.07, { rx: -0.08 }))
        parts.push(C('chrome', 'cyl', 0, y0 + 0.24, 0, 0.05, 0.42, 0.05))
        parts.push(C('chrome', 'cyl', 0, y0 + 0.025, 0, 0.55, 0.02, 0.55))
      }
      // wall display on the side wall (presentation screen) + credenza
      const [dx, dz] = local(f, -L / 2 + 0.08, 0)
      const th = Math.atan2(f.ax, f.az)
      const D = frameAt(dx, dz, th)
      const sw = Math.min(1.8, Dp * 0.32)
      parts.push(D('plastic', 'box', 0, y0 + 1.45, 0, sw + 0.06, sw * 0.5625 + 0.06, 0.05))
      screens.push({ x: dx + Math.sin(th) * 0.03, y: y0 + 1.45, z: dz + Math.cos(th) * 0.03, ry: th, w: sw, h: sw * 0.5625, room: i, kind: 4 })
      parts.push(D('darkWood', 'box', 0, y0 + 0.35, 0.22, Math.min(2.2, Dp * 0.4), 0.7, 0.42))
      // reservation panel beside the door (hinge side), on the corridor face — only where the wall is wide enough
      if (L / 2 > 0.95 / 2 + 0.4) {
        const [px, pz] = local(f, -(0.95 / 2) - 0.25, Dp / 2 + 0.075)
        const thp = Math.atan2(-f.ix, -f.iz) + Math.PI
        parts.push(frameAt(px, pz, thp)('plastic', 'box', 0, y0 + 1.4, 0, 0.26, 0.17, 0.02))
        screens.push({ x: px - f.ix * 0.012, y: y0 + 1.4, z: pz - f.iz * 0.012, ry: Math.atan2(-f.ix, -f.iz), w: 0.23, h: 0.14, room: i, kind: 5 })
      }
    } else if (r.spec.type === 'technical') {
      for (const c of fu.cabinets) {
        const [cx, cz] = local(f, 0, 0)
        const th = facing(c.x, c.z, cx, cz)
        const F = frameAt(c.x, c.z, th)
        const server = r.spec.archetype === 'server'
        parts.push(F(server ? 'plastic' : 'cabinetGray', 'box', 0, y0 + 1.0, 0, 0.78, 2.0, 0.66, { shadow: true }))
        parts.push(F('darkMetal', 'box', 0, y0 + 1.0, 0.335, 0.7, 1.9, 0.01))
        parts.push(F('chrome', 'box', 0.3, y0 + 1.05, 0.345, 0.02, 0.22, 0.02))
        for (let k = 0; k < (server ? 8 : 3); k++) {
          const p = F('plastic', 'box', -0.25 + (k % 4) * 0.07, y0 + 1.7 - Math.floor(k / 4) * 0.5, 0.345, 0.025, 0.025, 0.01)
          leds.push({ x: p.x, y: p.y, z: p.z, room: i })
        }
      }
      // ventilation duct and two pipes under the ceiling, along the room
      const [dx, dz] = local(f, 0, Dp * 0.1)
      parts.push({ m: 'duct', g: 'box', x: dx, y: w.y + H - 0.28, z: dz, sx: f.ax ? L - 0.2 : 0.6, sy: 0.38, sz: f.ax ? 0.6 : L - 0.2 })
      for (const [v, mat] of [[Dp * 0.3, 'pipeBlue'], [Dp * 0.3 + 0.22, 'pipeRed']] as const) {
        const [px, pz] = local(f, 0, v)
        parts.push({ m: mat, g: 'cyl', x: px, y: w.y + H - 0.22, z: pz, sx: 0.12, sy: L - 0.2, sz: 0.12, rz: Math.PI / 2, ry: f.rotY })
      }
      // pump skid + control panel for the plant rooms
      if (r.spec.archetype === 'technical' && L > 2) {
        const [qx, qz] = local(f, 0, Dp / 2 - 1.3)
        parts.push({ m: 'pipeBlue', g: 'cyl', x: qx, y: y0 + 0.35, z: qz, sx: 0.36, sy: 0.5, sz: 0.36, rz: Math.PI / 2, ry: f.rotY })
        parts.push({ m: 'darkMetal', g: 'box', x: qx, y: y0 + 0.05, z: qz, sx: 0.7, sy: 0.1, sz: 0.5 })
      }
    } else {
      // common: lounge sofas with low tables, kitchen counter for staff areas
      fu.sofas.forEach((s, k) => {
        const t = fu.tables[k]
        const th = t ? facing(s.x, s.z, t.x, t.z) : s.rot
        const F = frameAt(s.x, s.z, th)
        parts.push(F('fabricWarm', 'box', 0, y0 + 0.22, 0, 1.8, 0.24, 0.8, { shadow: true }))
        parts.push(F('fabricWarm', 'box', 0, y0 + 0.42, 0.02, 1.66, 0.14, 0.7))
        parts.push(F('fabricWarm', 'box', 0, y0 + 0.62, -0.32, 1.8, 0.55, 0.18))
        for (const sd of [-1, 1]) parts.push(F('fabricWarm', 'box', sd * 0.85, y0 + 0.4, 0, 0.12, 0.38, 0.8))
      })
      for (const t of fu.tables) {
        parts.push({ m: 'stone', g: 'box', x: t.x, y: y0 + 0.4, z: t.z, sx: t.sx, sy: 0.04, sz: t.sz, ry: t.rot })
        parts.push({ m: 'darkMetal', g: 'box', x: t.x, y: y0 + 0.2, z: t.z, sx: t.sx * 0.8, sy: 0.38, sz: 0.04, ry: t.rot })
      }
      for (const d of fu.desks) {
        parts.push({ m: 'darkWood', g: 'box', x: d.x, y: y0 + 0.55, z: d.z, sx: d.sx, sy: 1.1, sz: d.sz, ry: d.rot })
        parts.push({ m: 'stone', g: 'box', x: d.x, y: y0 + 1.12, z: d.z, sx: d.sx + 0.06, sy: 0.04, sz: d.sz + 0.06, ry: d.rot })
      }
    }
    // plants (offices, meeting rooms and lounges with room for them)
    if (r.spec.type !== 'technical' && L > 2.4) {
      const [x, z] = local(f, L / 2 - 0.4, -Dp / 2 + 0.45)
      plant(parts, x, z, y0, 1)
    }
  }
  // corridor: ceiling lights along the ring, plants and seating at the corners
  const { W, D, coreW, coreD, band } = m.fp
  const cx = (coreW / 2 + W / 2 - band) / 2
  const cz = (coreD / 2 + D / 2 - band) / 2
  const step = 2.4
  for (const sz of [-1, 1])
    for (let x = -W / 2 + band; x <= W / 2 - band + 1e-6; x += step) {
      if (w.lobby && sz > 0 && x > w.lobby.x0 && x < w.lobby.x1) continue
      lights.push({ x, z: sz * cz, y: w.y + H, room: -1 })
    }
  for (const sx of [-1, 1]) for (let z = -cz + step; z < cz - 1e-6; z += step) lights.push({ x: sx * cx, z, y: w.y + H, room: -1 })
  for (const [px, pz] of [
    [-cx, -cz],
    [cx, -cz],
    [-cx, cz],
    [cx, cz],
  ] as const) {
    if (w.lobby && pz > 0) continue
    const ox = Math.sign(px) * 0.75
    const oz = Math.sign(pz) * 0.75
    plant(parts, px + ox, pz + oz, y0, 1.25)
  }
  return { parts, screens, leds, lights }
}

// ---------------------------------------------------------------- screens (monitors, meeting displays, door panels)
function screenTexture(kind: number) {
  const c = document.createElement('canvas')
  c.width = 256
  c.height = 150
  const g = c.getContext('2d')!
  const bg = ['#F4F6F8', '#0F1B24', '#F7F7F4', '#FFFFFF', '#103B2C', '#14231C'][kind]
  g.fillStyle = bg
  g.fillRect(0, 0, 256, 150)
  if (kind === 0) {
    // spreadsheet
    g.fillStyle = '#1D6F42'
    g.fillRect(0, 0, 256, 14)
    g.strokeStyle = '#D5DADF'
    for (let y = 22; y < 150; y += 10) g.strokeRect(0, y, 256, 0.5)
    for (let x = 0; x < 256; x += 42) g.strokeRect(x, 14, 0.5, 136)
    g.fillStyle = '#8A949C'
    for (let y = 25; y < 150; y += 10) for (let x = 4; x < 256; x += 42) g.fillRect(x, y, 14 + ((x + y) % 20), 3)
  } else if (kind === 1) {
    // dark dashboard
    g.fillStyle = '#1C2D38'
    for (const [x, y, w, h] of [[8, 8, 116, 60], [132, 8, 116, 60], [8, 76, 240, 66]]) g.fillRect(x, y, w, h)
    g.strokeStyle = '#3FB07D'
    g.lineWidth = 2
    g.beginPath()
    for (let x = 0; x <= 232; x += 8) g.lineTo(12 + x, 130 - 22 * Math.abs(Math.sin(x / 30)) - x / 14)
    g.stroke()
    g.fillStyle = '#4B91DC'
    for (let k = 0; k < 8; k++) g.fillRect(140 + k * 13, 60 - ((k * 17) % 40), 8, (k * 17) % 40)
  } else if (kind === 2) {
    // mail / document
    g.fillStyle = '#E6E9EC'
    g.fillRect(0, 0, 70, 150)
    g.fillStyle = '#9AA3AA'
    for (let y = 10; y < 150; y += 14) g.fillRect(8, y, 54, 4)
    g.fillStyle = '#5B656D'
    for (let y = 14; y < 150; y += 9) g.fillRect(80, y, 150 - ((y * 7) % 60), 3)
  } else if (kind === 3) {
    // drawing / CAD
    g.strokeStyle = '#4B91DC'
    g.lineWidth = 1
    for (let k = 0; k < 12; k++) g.strokeRect(20 + k * 8, 20 + k * 4, 200 - k * 16, 110 - k * 8)
  } else if (kind === 4) {
    // meeting presentation: energy report slide
    g.fillStyle = '#FFFFFF'
    g.font = 'bold 16px Inter, Arial'
    g.fillText('Enerji hesabatı', 14, 26)
    g.fillStyle = '#7FD3A8'
    for (let k = 0; k < 9; k++) g.fillRect(16 + k * 25, 130 - ((k * 23) % 70) - 20, 16, ((k * 23) % 70) + 20)
  } else {
    // door reservation panel
    g.fillStyle = '#3FB07D'
    g.fillRect(0, 0, 256, 34)
    g.fillStyle = '#FFFFFF'
    g.font = 'bold 22px Inter, Arial'
    g.fillText('Rezervasiya', 12, 25)
    g.font = '18px Inter, Arial'
    g.fillStyle = '#CFE6DA'
    g.fillText('Təqvim · otaq paneli', 12, 70)
    g.fillText('Bu gün', 12, 100)
  }
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 4
  return t
}
let screenTex: THREE.CanvasTexture[] | null = null
const PLANE = new THREE.PlaneGeometry(1, 1)

export function Screens({ plan }: { plan: Plan }) {
  const byKind = useMemo(() => {
    if (!screenTex) screenTex = [0, 1, 2, 3, 4, 5].map(screenTexture)
    return [0, 1, 2, 3, 4, 5].map((k) => plan.screens.filter((s) => s.kind === k))
  }, [plan])
  return (
    <>
      {byKind.map((list, k) => (list.length ? <ScreenBatch key={k} list={list} tex={screenTex![k]} /> : null))}
    </>
  )
}
function ScreenBatch({ list, tex }: { list: ScreenSlot[]; tex: THREE.Texture }) {
  const ref = useRef<THREE.InstancedMesh>(null!)
  useLayoutEffect(() => {
    list.forEach((s, i) => {
      _q.setFromEuler(_e.set(0, s.ry, 0))
      ref.current.setMatrixAt(i, _m.compose(_p.set(s.x, s.y, s.z), _q, _s.set(s.w, s.h, 1)))
      ref.current.setColorAt(i, _c.set('#222'))
    })
    ref.current.instanceMatrix.needsUpdate = true
    ref.current.computeBoundingSphere()
  }, [list])
  const acc = useRef(1)
  useFrame((_, dt) => {
    acc.current += dt
    if (acc.current < 0.5) return
    acc.current = 0
    const tw = live.twin
    if (!tw) return
    // monitors follow the simulated computer state of the room (on / sleep / off), meeting displays the display
    // state, door panels are always on; rooms without a PC state fall back to "in use"
    const e = tw.engine(live.state.view)
    list.forEach((s, i) => {
      let c = '#1A1D1F'
      if (s.kind === 5) c = '#FFFFFF'
      else if (s.kind === 4) c = e.displayOn[s.room] ? '#FFFFFF' : '#15181A'
      else {
        const pc = e.pcState[s.room]
        if (pc === 2 || (pc < 0 && tw.occ[s.room] >= 0.5)) c = '#FFFFFF'
        else if (pc === 1) c = '#2A3440' // sleep: dark, faint backlight
      }
      ref.current.setColorAt(i, _c.set(c))
    })
    if (ref.current.instanceColor) ref.current.instanceColor.needsUpdate = true
  })
  return (
    <instancedMesh ref={ref} args={[PLANE, undefined, list.length]}>
      <meshBasicMaterial map={tex} toneMapped={false} />
    </instancedMesh>
  )
}

/** Ceiling LED panels: on/off follows the simulated lighting of each room (corridors: on while the floor is in use). */
export function CeilingLights({ plan }: { plan: Plan }) {
  const ref = useRef<THREE.InstancedMesh>(null!)
  const frames = useRef<THREE.InstancedMesh>(null!)
  useLayoutEffect(() => {
    plan.lights.forEach((l, i) => {
      _q.identity()
      ref.current.setMatrixAt(i, _m.compose(_p.set(l.x, l.y - 0.004, l.z), _q, _s.set(1.18, 0.012, 0.58)))
      frames.current.setMatrixAt(i, _m.compose(_p.set(l.x, l.y - 0.002, l.z), _q, _s.set(1.24, 0.008, 0.64)))
    })
    ref.current.instanceMatrix.needsUpdate = true
    frames.current.instanceMatrix.needsUpdate = true
    ref.current.computeBoundingSphere()
    frames.current.computeBoundingSphere()
  }, [plan])
  const acc = useRef(1)
  useFrame((_, dt) => {
    acc.current += dt
    if (acc.current < 0.4) return
    acc.current = 0
    const tw = live.twin
    if (!tw) return
    const e = tw.engine(live.state.view)
    // luminance follows the simulated lighting power of the room (dimming, daylight control); corridors follow the
    // corridor-lighting mode of the floor
    const rooms = live.model?.rooms
    const f = ex.world ? ex.world.floor - 1 : 0
    const corDim = e.ctl && e.ctl.corridor[f] === 1 ? 0.45 : 1
    plan.lights.forEach((l, i) => {
      let lv = corDim
      if (l.room >= 0) {
        const r = rooms?.[l.room]
        const full = r ? (r.areaM2 * r.lightingWm2) / 1000 : 0
        lv = full > 0 ? Math.min(1, e.lightKw[l.room] / full) : e.lightKw[l.room] > 0.002 ? 1 : 0
      }
      const k = 0.66 + 0.34 * lv
      ref.current.setColorAt(i, lv > 0.01 ? _c.setRGB(k, k * 0.995, k * 0.965) : _c.set('#A9ABA8'))
    })
    if (ref.current.instanceColor) ref.current.instanceColor.needsUpdate = true
  })
  return (
    <>
      <instancedMesh ref={ref} args={[GEO.box, undefined, Math.max(1, plan.lights.length)]}>
        <meshBasicMaterial toneMapped={false} />
      </instancedMesh>
      <instancedMesh ref={frames} args={[GEO.box, undefined, Math.max(1, plan.lights.length)]}>
        <meshStandardMaterial color="#D9DCDC" metalness={0.6} roughness={0.35} />
      </instancedMesh>
    </>
  )
}

export function StatusLeds({ m, plan }: { m: BuildingModel; plan: Plan }) {
  const ref = useRef<THREE.InstancedMesh>(null!)
  useLayoutEffect(() => {
    plan.leds.forEach((l, i) => {
      _q.identity()
      ref.current.setMatrixAt(i, _m.compose(_p.set(l.x, l.y, l.z), _q, _s.set(0.025, 0.025, 0.012)))
      ref.current.setColorAt(i, _c.set(i % 5 === 3 ? '#F2C14E' : '#3FD08A'))
    })
    ref.current.instanceMatrix.needsUpdate = true
    if (ref.current.instanceColor) ref.current.instanceColor.needsUpdate = true
    ref.current.computeBoundingSphere()
  }, [plan])
  const t = useRef(0)
  useFrame((_, dt) => {
    t.current += dt
    if (!plan.leds.length) return
    // a slow blink on a few "activity" LEDs
    const k = Math.floor(t.current * 3) % plan.leds.length
    ref.current.setColorAt(k, _c.set(Math.floor(t.current * 6) % 2 ? '#3FD08A' : '#1E6B47'))
    if (ref.current.instanceColor) ref.current.instanceColor.needsUpdate = true
  })
  void m
  return (
    <instancedMesh ref={ref} args={[GEO.box, undefined, Math.max(1, plan.leds.length)]}>
      <meshBasicMaterial toneMapped={false} />
    </instancedMesh>
  )
}

// ---------------------------------------------------------------- floors, walls, ceilings, facade
const FLOOR_MAT: Record<string, keyof Mats> = { office: 'carpet', meeting: 'woodFloor', technical: 'concrete', common: 'tiles' }

export function Architecture({ m, w, overlayOpacity }: { m: BuildingModel; w: FloorWorld; overlayOpacity: number }) {
  const H = ceilingH(m)
  const { W, D } = m.fp
  const layer = useLive((s) => s.layer)
  const static_ = useMemo(() => {
    const parts: Part[] = []
    const y = w.y
    for (const r of w.rooms) {
      if (w.lobby && r.spec.id === w.lobby.roomId) continue
      const mat: keyof Mats = r.spec.archetype === 'office' ? 'woodFloor' : r.spec.archetype === 'staff' ? 'tiles' : FLOOR_MAT[r.spec.type] ?? 'carpet'
      parts.push({ m: mat, g: 'box', x: (r.box.x0 + r.box.x1) / 2, y: y + FLOOR_TOP - 0.004, z: (r.box.z0 + r.box.z1) / 2, sx: r.box.x1 - r.box.x0, sy: 0.01, sz: r.box.z1 - r.box.z0 })
    }
    for (const b of w.statics) {
      const cx = (b.x0 + b.x1) / 2
      const cz = (b.z0 + b.z1) / 2
      const sx = b.x1 - b.x0
      const sz = b.z1 - b.z0
      if (b.kind === 'wall') {
        parts.push({ m: 'plaster', g: 'box', x: cx, y: y + H / 2, z: cz, sx, sy: H, sz })
        parts.push({ m: 'darkWood', g: 'box', x: cx, y: y + FLOOR_TOP + 0.05, z: cz, sx: sx + 0.02, sy: 0.1, sz: sz + 0.02 })
      } else if (b.kind === 'core') {
        const tall = w.lobby && cz > 0 && Math.abs(cx) < m.fp.coreW / 2 ? w.lobby.height : H
        parts.push({ m: 'coreWall', g: 'box', x: cx, y: y + tall / 2, z: cz, sx, sy: tall, sz })
      } else if (b.kind === 'glass') {
        // aluminium-framed glass partition with a frosted privacy band
        parts.push({ m: 'aluminium', g: 'box', x: cx, y: y + FLOOR_TOP + 0.04, z: cz, sx: sx + 0.01, sy: 0.08, sz: sz + 0.01 })
        parts.push({ m: 'aluminium', g: 'box', x: cx, y: y + H - 0.03, z: cz, sx: sx + 0.01, sy: 0.06, sz: sz + 0.01 })
        parts.push({ m: 'frosted', g: 'box', x: cx, y: y + 1.25, z: cz, sx: sx * (sx > sz ? 1 : 0.4), sy: 0.5, sz: sz * (sz > sx ? 1 : 0.4) })
      }
    }
    return parts
  }, [w, m, H])
  const glass = useMemo(() => w.statics.filter((b) => b.kind === 'glass'), [w])
  // map layers: a tinted overlay over each room floor (realistic materials stay visible)
  const overlay = useRef<THREE.InstancedMesh>(null!)
  useLayoutEffect(() => {
    w.rooms.forEach((r, i) => {
      _q.identity()
      overlay.current.setMatrixAt(i, _m.compose(_p.set((r.box.x0 + r.box.x1) / 2, w.y + FLOOR_TOP + 0.006, (r.box.z0 + r.box.z1) / 2), _q, _s.set(r.box.x1 - r.box.x0, 0.004, r.box.z1 - r.box.z0)))
    })
    overlay.current.instanceMatrix.needsUpdate = true
    overlay.current.computeBoundingSphere()
  }, [w])
  const acc = useRef(1)
  const t0 = useRef(0)
  useFrame((_, dt) => {
    acc.current += dt
    t0.current += dt
    overlay.current.visible = layer !== 'normal'
    if (layer === 'normal' || acc.current < 0.3) return
    acc.current = 0
    const tw = live.twin
    if (!tw) return
    const e = tw.engine(live.state.view)
    const ctx: RoomColorCtx = { layer, exterior: false, pulse: 0.5 + 0.5 * Math.sin(t0.current * 3), ...decisionSets() }
    w.rooms.forEach((r, k) => {
      roomColor(_c, tw, e, m.roomIndex.get(r.spec.id)!, ctx)
      overlay.current.setColorAt(k, _c)
    })
    if (overlay.current.instanceColor) overlay.current.instanceColor.needsUpdate = true
  })
  const mats = getMats()
  const lobby = w.lobby
  return (
    <group>
      {/* corridor floor (stone) and suspended ceiling */}
      <mesh position={[0, w.y + FLOOR_TOP / 2 - 0.01, 0]} receiveShadow material={mats.corridorFloor}>
        <boxGeometry args={[W, FLOOR_TOP, D]} />
      </mesh>
      {lobby ? (
        <>
          <mesh position={[0, w.y + H + 0.03, (-D / 2 + lobby.z0) / 2]} material={mats.ceiling}>
            <boxGeometry args={[W, 0.06, lobby.z0 + D / 2]} />
          </mesh>
          {[
            [(-W / 2 + lobby.x0) / 2, lobby.x0 + W / 2],
            [(W / 2 + lobby.x1) / 2, W / 2 - lobby.x1],
          ].map(([x, sx], k) => (
            <mesh key={k} position={[x, w.y + H + 0.03, (lobby.z0 + D / 2) / 2]} material={mats.ceiling}>
              <boxGeometry args={[sx, 0.06, D / 2 - lobby.z0]} />
            </mesh>
          ))}
        </>
      ) : (
        <mesh position={[0, w.y + H + 0.03, 0]} material={mats.ceiling}>
          <boxGeometry args={[W, 0.06, D]} />
        </mesh>
      )}
      <Parts parts={static_} />
      {glass.map((b, k) => (
        <mesh key={k} position={[(b.x0 + b.x1) / 2, w.y + H / 2, (b.z0 + b.z1) / 2]} material={mats.glass}>
          <boxGeometry args={[Math.max(0.02, (b.x1 - b.x0) * (b.x1 - b.x0 > b.z1 - b.z0 ? 1 : 0.2)), H, Math.max(0.02, (b.z1 - b.z0) * (b.z1 - b.z0 > b.x1 - b.x0 ? 1 : 0.2))]} />
        </mesh>
      ))}
      <instancedMesh ref={overlay} args={[undefined, undefined, Math.max(1, w.rooms.length)]} renderOrder={2}>
        <boxGeometry />
        <meshBasicMaterial transparent opacity={overlayOpacity} depthWrite={false} toneMapped={false} />
      </instancedMesh>
      <Facade m={m} w={w} />
    </group>
  )
}

/** Curtain wall from the inside: stone spandrel, floor-to-ceiling glass, slim aluminium mullions (taller in the lobby). */
function Facade({ m, w }: { m: BuildingModel; w: FloorWorld }) {
  const { W, D } = m.fp
  const H = ceilingH(m)
  const mats = getMats()
  const parts = useMemo(() => {
    const out: Part[] = []
    const step = 1.5
    const lob = w.lobby
    const tallAt = (x: number, z: number) => (lob && z > 0 && x >= lob.x0 - 0.01 && x <= lob.x1 + 0.01 ? lob.height : H)
    for (let x = -W / 2; x <= W / 2 + 1e-6; x += step)
      for (const z of [D / 2, -D / 2]) {
        const h = tallAt(x, z)
        out.push({ m: 'aluminium', g: 'box', x, y: w.y + h / 2, z, sx: 0.06, sy: h, sz: 0.12 })
      }
    for (let z = -D / 2; z <= D / 2 + 1e-6; z += step) for (const x of [W / 2, -W / 2]) out.push({ m: 'aluminium', g: 'box', x, y: w.y + H / 2, z, sx: 0.12, sy: H, sz: 0.06 })
    // sill / spandrel and transom
    for (const z of [D / 2, -D / 2]) {
      out.push({ m: 'stone', g: 'box', x: 0, y: w.y + 0.3, z, sx: W, sy: 0.6, sz: 0.1 })
      out.push({ m: 'aluminium', g: 'box', x: 0, y: w.y + H - 0.02, z: z - Math.sign(z) * 0.02, sx: W, sy: 0.05, sz: 0.08 })
    }
    for (const x of [W / 2, -W / 2]) out.push({ m: 'stone', g: 'box', x, y: w.y + 0.3, z: 0, sx: 0.1, sy: 0.6, sz: D })
    return out
  }, [W, D, H, w])
  const lob = w.lobby
  return (
    <group>
      <Parts parts={parts} />
      {(
        [
          [0, D / 2, W, 0.03],
          [0, -D / 2, W, 0.03],
          [W / 2, 0, 0.03, D],
          [-W / 2, 0, 0.03, D],
        ] as const
      ).map(([x, z, sx, sz], k) => (
        <mesh key={k} position={[x, w.y + 0.6 + (H - 0.6) / 2, z]} material={mats.facadeGlass}>
          <boxGeometry args={[sx, H - 0.6, sz]} />
        </mesh>
      ))}
      {lob && (
        <mesh position={[0, w.y + H + (lob.height - H) / 2, D / 2]} material={mats.facadeGlass}>
          <boxGeometry args={[lob.x1 - lob.x0, lob.height - H, 0.03]} />
        </mesh>
      )}
    </group>
  )
}
