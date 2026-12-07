import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { useFrame, useLoader } from '@react-three/fiber'
import type { BuildingModel } from '../simulation/building'
import { live } from '../simulation/simulationStore'
import { num } from '../components/fmt'
import { FLOOR_TOP, type FloorWorld } from './world'
import { ceilingH, frameAt, Parts, plant, type Part } from './Interiors'
import { getMats } from './materials'

/**
 * Ground-floor entrance lobby: double-height space, stone floor, reception desk in front of a stone brand wall with
 * the SOCAR logo (original artwork, proportions kept), the Wattson AI building display (live simulated values),
 * visitor lounge, planters, columns, entrance doors and a floor directory beside the lifts.
 * A representative design — not a replica of a real SOCAR building.
 */

const LOGO_URL = `${import.meta.env.BASE_URL}live/brand/socar.png`
const WATTSON_URL = `${import.meta.env.BASE_URL}brand/wattson-logo.png`
export const SOCAR_ASPECT = 1024 / 242

function canvasTex(w: number, h: number) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 8
  return t
}

function drawDisplay(t: THREE.CanvasTexture, logo: HTMLImageElement | null) {
  const c = t.image as HTMLCanvasElement
  const g = c.getContext('2d')!
  const W = c.width
  const H = c.height
  const grd = g.createLinearGradient(0, 0, W, H)
  grd.addColorStop(0, '#0E2A20')
  grd.addColorStop(1, '#123A2C')
  g.fillStyle = grd
  g.fillRect(0, 0, W, H)
  if (logo && logo.complete && logo.naturalWidth) {
    const lh = 64
    g.drawImage(logo, 36, 30, (logo.naturalWidth / logo.naturalHeight) * lh, lh)
  }
  g.fillStyle = '#FFFFFF'
  g.font = '600 46px Inter, Arial'
  g.fillText('Wattson AI', 120, 76)
  g.font = '400 24px Inter, Arial'
  g.fillStyle = '#9CCBB4'
  g.fillText('Binanın enerji idarəetməsi · simulyasiya', 120, 110)
  const tw = live.twin
  const tiles: [string, string][] = tw
    ? (() => {
        const e = tw.engine(live.state.view)
        let kw = 0
        let occ = 0
        for (let i = 0; i < e.T.length; i++) {
          kw += e.hvacKw[i] + e.lightKw[i] + e.plugKw[i] + e.fanKw[i]
          occ += tw.occ[i]
        }
        const d = new Date(tw.t)
        const hh = `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`
        return [
          ['Saat', hh],
          ['Bina yükü', `${num(kw, 0)} kW`],
          ['İnsan sayı', `${num(occ, 0)}`],
          ['Xarici hava', `${num(tw.outdoor)}°C`],
        ]
      })()
    : []
  tiles.forEach(([k, v], i) => {
    const x = 36 + (i % 2) * ((W - 90) / 2 + 18)
    const y = 150 + Math.floor(i / 2) * 150
    g.fillStyle = 'rgba(255,255,255,0.07)'
    g.beginPath()
    g.roundRect(x, y, (W - 90) / 2, 130, 18)
    g.fill()
    g.fillStyle = '#9CCBB4'
    g.font = '400 24px Inter, Arial'
    g.fillText(k, x + 22, y + 42)
    g.fillStyle = '#FFFFFF'
    g.font = '600 52px Inter, Arial'
    g.fillText(v, x + 22, y + 104)
  })
  g.fillStyle = '#6E9D86'
  g.font = '400 18px Inter, Arial'
  g.fillText('Göstəricilər modelləşdirilmiş simulyasiyadır, sensor ölçüsü deyil.', 36, H - 22)
  t.needsUpdate = true
}

function drawDirectory(t: THREE.CanvasTexture, floors: number) {
  const c = t.image as HTMLCanvasElement
  const g = c.getContext('2d')!
  g.fillStyle = '#1F2B27'
  g.fillRect(0, 0, c.width, c.height)
  g.fillStyle = '#FFFFFF'
  g.font = '600 34px Inter, Arial'
  g.fillText('Mərtəbələr', 28, 52)
  g.font = '400 22px Inter, Arial'
  const rows = Math.min(floors, 14)
  for (let k = 0; k < rows; k++) {
    const f = floors - k
    const y = 96 + k * ((c.height - 120) / rows)
    g.fillStyle = '#7FD3A8'
    g.fillText(String(f), 28, y)
    g.fillStyle = '#D5DED9'
    g.fillText(f === 1 ? 'Foye · Qəbul · Konfrans' : f === floors ? 'Ofislər · Texniki mərtəbə' : 'Ofislər · İclas otaqları', 80, y)
  }
}

export function Lobby({ m, w }: { m: BuildingModel; w: FloorWorld }) {
  const lob = w.lobby!
  const mats = getMats()
  const logo = useLoader(THREE.TextureLoader, LOGO_URL)
  logo.colorSpace = THREE.SRGBColorSpace
  logo.anisotropy = 8
  const y0 = w.y + FLOOR_TOP
  const H = ceilingH(m)
  const LH = lob.height
  const parts = useMemo(() => {
    const out: Part[] = []
    for (const it of lob.items) {
      const F = frameAt(it.x, it.z, it.rot)
      if (it.kind === 'desk') {
        // reception: stone counter over a dark-wood body, with a raised transaction ledge
        out.push(F('darkWood', 'box', 0, y0 + 0.52, 0, it.sx, 1.04, it.sz, { shadow: true }))
        out.push(F('stone', 'box', 0, y0 + 1.07, 0.08, it.sx + 0.08, 0.05, it.sz * 0.62))
        out.push(F('stone', 'box', 0, y0 + 0.76, -0.12, it.sx - 0.2, 0.04, it.sz * 0.7))
        out.push(F('chrome', 'box', 0, y0 + 0.06, it.sz / 2 + 0.01, it.sx, 0.02, 0.01))
        out.push(F('plastic', 'box', -0.9, y0 + 0.98, -0.18, 0.5, 0.3, 0.03))
        out.push(F('plastic', 'box', 0.9, y0 + 0.98, -0.18, 0.5, 0.3, 0.03))
      } else if (it.kind === 'sofa') {
        out.push(F('leather', 'box', 0, y0 + 0.22, 0, it.sx, 0.26, it.sz, { shadow: true }))
        out.push(F('leather', 'box', 0, y0 + 0.43, 0.04, it.sx - 0.1, 0.14, it.sz - 0.15))
        out.push(F('leather', 'box', 0, y0 + 0.62, -it.sz / 2 + 0.09, it.sx, 0.5, 0.18))
        for (const s of [-1, 1]) out.push(F('leather', 'box', (s * it.sx) / 2, y0 + 0.4, 0, 0.12, 0.36, it.sz))
        for (const s of [-1, 1]) out.push(F('chrome', 'box', s * (it.sx / 2 - 0.1), y0 + 0.04, 0, 0.04, 0.08, it.sz - 0.2))
      } else if (it.kind === 'table') {
        out.push(F('stone', 'box', 0, y0 + 0.4, 0, it.sx, 0.04, it.sz))
        out.push(F('chrome', 'cyl', 0, y0 + 0.2, 0, 0.08, 0.38, 0.08))
        out.push(F('chrome', 'cyl', 0, y0 + 0.01, 0, 0.5, 0.02, 0.5))
      } else if (it.kind === 'planter') {
        plant(out, it.x, it.z, y0, 1.6)
      } else if (it.kind === 'bench') {
        out.push(F('darkWood', 'box', 0, y0 + 0.44, 0, it.sx, 0.06, it.sz))
        for (const s of [-1, 1]) out.push(F('chrome', 'box', (s * it.sx) / 2.6, y0 + 0.21, 0, 0.06, 0.42, it.sz - 0.05))
      } else if (it.kind === 'column') {
        out.push(F('stone', 'box', 0, y0 + LH / 2, 0, it.sx, LH, it.sz, { shadow: true }))
        out.push(F('chrome', 'box', 0, y0 + 0.06, 0, it.sx + 0.03, 0.12, it.sz + 0.03))
      }
    }
    // brand wall: stone panel framed in dark wood on the core face, display panel on the other side of the lifts
    const z = lob.z0 + 0.06
    out.push({ m: 'darkWood', g: 'box', x: lob.brandWall.x, y: y0 + LH / 2 - 0.05, z, sx: lob.brandWall.width + 0.3, sy: LH - 0.1, sz: 0.1 })
    out.push({ m: 'stone', g: 'box', x: lob.brandWall.x, y: y0 + 2.6, z: z + 0.06, sx: lob.brandWall.width - 0.3, sy: 2.6, sz: 0.04 })
    out.push({ m: 'darkWood', g: 'box', x: lob.display.x, y: y0 + LH / 2 - 0.05, z, sx: lob.display.width + 0.9, sy: LH - 0.1, sz: 0.1 })
    out.push({ m: 'plastic', g: 'box', x: lob.display.x, y: y0 + 2.35, z: z + 0.07, sx: lob.display.width + 0.08, sy: lob.display.width * 0.5625 + 0.08, sz: 0.05 })
    // lift hall portal: brushed metal surround over both lifts
    const lx = w.elevators.length ? w.elevators.map((e) => e.x) : [0]
    const x0 = Math.min(...lx) - 1.1
    const x1 = Math.max(...lx) + 1.1
    out.push({ m: 'brushed', g: 'box', x: (x0 + x1) / 2, y: y0 + 2.62, z: z + 0.02, sx: x1 - x0, sy: 0.14, sz: 0.06 })
    // entrance: aluminium-framed double glass doors and a dark entrance mat
    const ex0 = lob.entrance.x - lob.entrance.width / 2
    for (let k = 0; k <= 4; k++) out.push({ m: 'aluminium', g: 'box', x: ex0 + (k * lob.entrance.width) / 4, y: y0 + 1.25, z: lob.z1 - 0.06, sx: 0.07, sy: 2.5, sz: 0.08 })
    out.push({ m: 'aluminium', g: 'box', x: lob.entrance.x, y: y0 + 2.52, z: lob.z1 - 0.06, sx: lob.entrance.width + 0.1, sy: 0.1, sz: 0.1 })
    for (const s of [-1, 1]) out.push({ m: 'chrome', g: 'box', x: lob.entrance.x + s * 0.18, y: y0 + 1.05, z: lob.z1 - 0.12, sx: 0.03, sy: 0.9, sz: 0.03 })
    out.push({ m: 'plastic', g: 'box', x: lob.entrance.x, y: y0 + 0.004, z: lob.z1 - 1.2, sx: lob.entrance.width, sy: 0.01, sz: 2.0 })
    // tall lobby ceiling with a wood slat feature
    const cz = (lob.z0 + lob.z1) / 2
    out.push({ m: 'ceiling', g: 'box', x: 0, y: w.y + LH + 0.03, z: cz, sx: lob.x1 - lob.x0, sy: 0.06, sz: lob.z1 - lob.z0 })
    for (let x = lob.x0 + 0.6; x < lob.x1 - 0.5; x += 0.42) out.push({ m: 'woodPanel', g: 'box', x, y: w.y + LH - 0.08, z: cz, sx: 0.07, sy: 0.16, sz: (lob.z1 - lob.z0) * 0.72 })
    // bulkheads where the lobby meets the normal ceiling height of the side wings
    for (const x of [lob.x0, lob.x1]) out.push({ m: 'plaster', g: 'box', x, y: w.y + H + (LH - H) / 2, z: cz, sx: 0.14, sy: LH - H, sz: lob.z1 - lob.z0 })
    return out
  }, [lob, y0, LH, H, w])

  // live building display (canvas re-drawn every 2 s) and floor directory
  const disp = useMemo(() => canvasTex(1024, 576), [])
  const dir = useMemo(() => canvasTex(512, 640), [])
  const wlogo = useMemo(() => {
    const im = new Image()
    im.src = WATTSON_URL
    return im
  }, [])
  useEffect(() => {
    drawDirectory(dir, m.floors)
    dir.needsUpdate = true
    return () => {
      disp.dispose()
      dir.dispose()
    }
  }, [disp, dir, m.floors])
  const acc = useRef(5)
  useFrame((_, dt) => {
    acc.current += dt
    if (acc.current < 2) return
    acc.current = 0
    drawDisplay(disp, wlogo)
  })
  const lw = Math.min(lob.brandWall.width - 0.8, 3.6)
  const z = lob.z0 + 0.06
  const lx = w.elevators.length ? Math.max(...w.elevators.map((e) => e.x)) + 1.9 : 2
  return (
    <group>
      <mesh position={[0, w.y + FLOOR_TOP / 2 - 0.005, (lob.z0 + lob.z1) / 2]} receiveShadow material={mats.lobbyFloor}>
        <boxGeometry args={[lob.x1 - lob.x0, FLOOR_TOP + 0.002, lob.z1 - lob.z0]} />
      </mesh>
      <Parts parts={parts} />
      {/* SOCAR logo on the brand wall (transparent PNG over the stone panel) */}
      <mesh position={[lob.brandWall.x, y0 + 2.62, z + 0.085]}>
        <planeGeometry args={[lw, lw / SOCAR_ASPECT]} />
        <meshStandardMaterial map={logo} transparent roughness={0.4} metalness={0.1} />
      </mesh>
      {/* warm wall-washer above the brand wall */}
      <mesh position={[lob.brandWall.x, y0 + 4.05, z + 0.12]}>
        <boxGeometry args={[lob.brandWall.width - 0.4, 0.03, 0.03]} />
        <meshBasicMaterial color="#FFE7C2" toneMapped={false} />
      </mesh>
      <pointLight position={[lob.brandWall.x, y0 + 3.6, z + 1.2]} intensity={6} distance={7} decay={2} color="#FFE2B8" />
      {/* Wattson AI building display */}
      <mesh position={[lob.display.x, y0 + 2.35, z + 0.1]}>
        <planeGeometry args={[lob.display.width, lob.display.width * 0.5625]} />
        <meshBasicMaterial map={disp} toneMapped={false} />
      </mesh>
      {/* floor directory beside the lifts */}
      <mesh position={[lx, y0 + 1.5, z + 0.05]}>
        <planeGeometry args={[0.6, 0.75]} />
        <meshBasicMaterial map={dir} toneMapped={false} />
      </mesh>
      {/* glass entrance leaves */}
      <mesh position={[lob.entrance.x, y0 + 1.25, lob.z1 - 0.06]} material={mats.glass}>
        <boxGeometry args={[lob.entrance.width, 2.5, 0.02]} />
      </mesh>
      {/* pendant ring lights of the double-height space */}
      {[-0.28, 0.28].map((f) => (
        <group key={f} position={[(lob.x1 - lob.x0) * f, w.y + LH - 1.3, (lob.z0 + lob.z1) / 2 + 1]}>
          <mesh rotation={[Math.PI / 2, 0, 0]}>
            <torusGeometry args={[0.9, 0.035, 10, 48]} />
            <meshBasicMaterial color="#FFF4DE" toneMapped={false} />
          </mesh>
          <mesh position={[0, 0.65, 0]}>
            <cylinderGeometry args={[0.008, 0.008, 1.3, 6]} />
            <meshStandardMaterial color="#222" />
          </mesh>
          <pointLight position={[0, -0.3, 0]} intensity={9} distance={11} decay={2} color="#FFEBD0" />
        </group>
      ))}
    </group>
  )
}
