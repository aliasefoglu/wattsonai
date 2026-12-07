import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { useFrame, useThree } from '@react-three/fiber'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { live } from '../simulation/simulationStore'
import type { Plan } from './Interiors'
import { ex, useExplore, type Quality } from './exploreStore'

/**
 * Architectural lighting of the walk-through:
 *  - image-based ambient/reflections from a procedural studio room (three.js RoomEnvironment — no downloaded HDRI),
 *  - sky/ground hemisphere fill,
 *  - a sun whose direction and strength follow the SIMULATED time of day, casting soft shadows around the visitor
 *    (sun patches through the curtain wall, furniture shadows),
 *  - a small pool of point lights moved to the ceiling panels nearest to the visitor that are switched on,
 *    so light falls off naturally along corridors and inside rooms (cost independent of the floor size).
 */

export const QUALITY: Record<Quality, { dpr: number; shadow: number; pool: number; people: number; label: string }> = {
  low: { dpr: 1, shadow: 0, pool: 2, people: 6, label: 'Aşağı' },
  medium: { dpr: 1.25, shadow: 1024, pool: 3, people: 10, label: 'Orta' },
  high: { dpr: 1.75, shadow: 2048, pool: 5, people: 14, label: 'Yüksək' },
  ultra: { dpr: 2, shadow: 4096, pool: 7, people: 22, label: 'Ultra' },
}

/**
 * Adaptive resolution: the internal pixel ratio starts at the quality's target and is lowered in small steps
 * (never below 1.0 = the CSS size, so the image is never upscaled/blurred) while the frame rate stays under 45 fps;
 * it is raised again when there is headroom.
 */
function useAdaptiveDpr(target: number) {
  const setDpr = useThree((s) => s.setDpr)
  const cur = useRef(target)
  const win = useRef({ t: 0, n: 0 })
  useEffect(() => {
    cur.current = target
    setDpr(target)
  }, [target, setDpr])
  useFrame((_, dt) => {
    const w = win.current
    w.t += dt
    w.n++
    if (w.t < 1.5) return
    const fps = w.n / w.t
    w.t = 0
    w.n = 0
    let next = cur.current
    if (fps < 45 && cur.current > 1) next = Math.max(1, cur.current - 0.25)
    else if (fps > 57 && cur.current < target) next = Math.min(target, cur.current + 0.25)
    if (next !== cur.current) {
      cur.current = next
      setDpr(next)
    }
  })
}

export function RenderSettings() {
  const quality = useExplore((u) => u.quality)
  const { gl, scene } = useThree()
  useAdaptiveDpr(Math.max(1, Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, QUALITY[quality].dpr)))
  useEffect(() => {
    gl.outputColorSpace = THREE.SRGBColorSpace
    gl.toneMapping = THREE.ACESFilmicToneMapping
    gl.toneMappingExposure = 1.05
    const pmrem = new THREE.PMREMGenerator(gl)
    const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
    scene.environment = env
    scene.environmentIntensity = 0.42
    return () => {
      scene.environment = null
      env.dispose()
      pmrem.dispose()
    }
  }, [gl, scene])
  useEffect(() => {
    const q = QUALITY[quality]
    const on = q.shadow > 0
    gl.shadowMap.type = THREE.PCFShadowMap // (soft PCF was removed from this three.js version)
    if (gl.shadowMap.enabled === on) return
    gl.shadowMap.enabled = on
    gl.shadowMap.needsUpdate = true
    // materials must recompile only when shadows are switched on/off
    scene.traverse((o) => {
      const mat = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined
      if (!mat) return
      for (const mm of Array.isArray(mat) ? mat : [mat]) mm.needsUpdate = true
    })
  }, [quality, gl, scene])
  return null
}

/** Sun direction for the simulated clock: east in the morning, south (front facade, +z) at noon, west in the evening. */
function sunAt(t: number) {
  const d = new Date(t)
  const h = d.getUTCHours() + d.getUTCMinutes() / 60
  const a = (Math.PI * (h - 6)) / 13
  const up = Math.sin(a)
  if (up <= 0.02) return { dir: new THREE.Vector3(0, 1, 0), k: 0 }
  const dir = new THREE.Vector3(-Math.cos(a), up * 0.85 + 0.15, Math.sin(a) * 0.75).normalize()
  return { dir, k: Math.min(1, up * 1.6) }
}

export function Lights({ plan }: { plan: Plan | null }) {
  const quality = useExplore((u) => u.quality)
  const q = QUALITY[quality]
  const sun = useRef<THREE.DirectionalLight>(null!)
  const hemi = useRef<THREE.HemisphereLight>(null!)
  const target = useMemo(() => new THREE.Object3D(), [])
  const pool = useRef<(THREE.PointLight | null)[]>([])
  const acc = useRef(1)
  const { scene } = useThree()
  useEffect(() => {
    scene.add(target)
    return () => void scene.remove(target)
  }, [scene, target])
  useFrame((_, dt) => {
    const p = ex.player
    const tw = live.twin
    const s = tw ? sunAt(tw.t) : { dir: new THREE.Vector3(0.3, 0.8, 0.5).normalize(), k: 1 }
    target.position.set(p.x, p.y, p.z)
    sun.current.position.set(p.x + s.dir.x * 40, p.y + s.dir.y * 40, p.z + s.dir.z * 40)
    sun.current.intensity = 2.6 * s.k
    hemi.current.intensity = 0.35 + 0.55 * s.k
    if (scene.environmentIntensity !== undefined) scene.environmentIntensity = 0.22 + 0.25 * s.k
    // point-light pool: nearest switched-on ceiling panels
    acc.current += dt
    if (acc.current < 0.25 || !plan || !tw) return
    acc.current = 0
    const e = tw.engine(live.state.view)
    const near: { d: number; i: number }[] = []
    plan.lights.forEach((l, i) => {
      if (Math.abs(l.y - (p.y + 3.3)) > 2.5) return
      if (l.room >= 0 && e.lightKw[l.room] <= 0.002) return
      near.push({ d: (l.x - p.x) ** 2 + (l.z - p.z) ** 2, i })
    })
    near.sort((a, b) => a.d - b.d)
    // (lights are never hidden — a changing light count would recompile every material; unused ones go dark)
    pool.current.forEach((pl, k) => {
      if (!pl) return
      const n = near[k]
      pl.intensity = n && n.d < 18 * 18 ? 4.2 : 0
      if (!n) return
      const l = plan.lights[n.i]
      pl.position.set(l.x, l.y - 0.35, l.z)
    })
  })
  pool.current.length = q.pool
  return (
    <>
      <hemisphereLight ref={hemi} args={['#F2F5F7', '#B9AE9E', 0.8]} />
      <directionalLight
        ref={sun}
        target={target}
        color="#FFF1DC"
        castShadow={q.shadow > 0}
        shadow-mapSize={[Math.max(512, q.shadow), Math.max(512, q.shadow)]}
        shadow-bias={-0.0004}
        shadow-normalBias={0.03}
        shadow-camera-left={-22}
        shadow-camera-right={22}
        shadow-camera-top={22}
        shadow-camera-bottom={-22}
        shadow-camera-near={1}
        shadow-camera-far={110}
      />
      {Array.from({ length: q.pool }, (_, k) => (
        <pointLight key={`${quality}-${k}`} ref={(x) => void (pool.current[k] = x)} color="#FFF4E2" intensity={4.2} distance={7.5} decay={1.7} />
      ))}
    </>
  )
}
