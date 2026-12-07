import { useLayoutEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { useFrame } from '@react-three/fiber'
import { AVENUE_START, BLOCK_MAX, PERIM, POND, ROAD_W, SIDEWALK, SPORTS_FIELD } from './cityLayout'
import { PathLoop, circlePoints, roundedSquarePoints, shuttlePoints } from '../lib/path'
import { mulberry32 } from '../lib/random'
import { setInstance } from '../lib/geometry'
import { fx } from './fx'

const CLOTHES = ['#174D3C', '#E67E65', '#80B8DA', '#E9B949', '#76B947', '#F4F1EA', '#5B6B78', '#C9573F', '#3E6E86']
const SKIN = ['#F1C9A5', '#D9A27E', '#B57A55', '#8D5A3B', '#F5D7BC']

interface Walker { path: PathLoop; u: number; speed: number; lane: number; body: string; skin: string; phase: number }

function walkingPaths() {
  const sw = PERIM - ROAD_W / 2 - SIDEWALK / 2 // inner perimeter sidewalk
  const swOut = PERIM + ROAD_W / 2 + SIDEWALK / 2
  const avenueSide = ROAD_W / 2 + SIDEWALK / 2
  const paths: PathLoop[] = [
    new PathLoop(circlePoints(7.4, 96)),
    new PathLoop(circlePoints(4.6, 72, 0, 0, true)),
    new PathLoop(circlePoints(AVENUE_START + SIDEWALK / 2, 96, 0, 0, true)),
    new PathLoop(roundedSquarePoints(sw, 0.6)),
    new PathLoop(roundedSquarePoints(swOut, 1.2, 8, true)),
    new PathLoop(circlePoints(POND.r + 1.5, 72, POND.x, POND.z)),
    new PathLoop(roundedSquarePoints(1, 0.5).map(([x, z]) => [SPORTS_FIELD.x + x * (SPORTS_FIELD.w / 2 + 0.25), SPORTS_FIELD.z + z * (SPORTS_FIELD.d / 2 + 0.25)] as [number, number])),
  ]
  for (const sg of [1, -1]) {
    paths.push(new PathLoop(shuttlePoints([sg * (AVENUE_START + 0.8), 0], [sg * (BLOCK_MAX - 0.2), 0], avenueSide)))
    paths.push(new PathLoop(shuttlePoints([0, sg * (AVENUE_START + 0.8)], [0, sg * (BLOCK_MAX - 0.2)], avenueSide)))
  }
  return paths
}

export function Pedestrians({ count = 90 }: { count?: number }) {
  const walkers = useMemo<Walker[]>(() => {
    const rnd = mulberry32(11)
    const paths = walkingPaths()
    const weights = [10, 5, 12, 16, 8, 12, 6, 5, 5, 5, 5]
    const total = weights.reduce((a, b) => a + b, 0)
    const out: Walker[] = []
    for (let i = 0; i < count; i++) {
      let r = rnd() * total
      let pi = 0
      while (r > weights[pi]) {
        r -= weights[pi]
        pi++
      }
      out.push({
        path: paths[Math.min(pi, paths.length - 1)],
        u: rnd(),
        speed: 0.22 + rnd() * 0.18,
        lane: (rnd() - 0.5) * 0.45,
        body: CLOTHES[Math.floor(rnd() * CLOTHES.length)],
        skin: SKIN[Math.floor(rnd() * SKIN.length)],
        phase: rnd() * 10,
      })
    }
    return out
  }, [count])

  const body = useRef<THREE.InstancedMesh>(null!)
  const head = useRef<THREE.InstancedMesh>(null!)
  const p = useMemo(() => new THREE.Vector3(), [])
  const tg = useMemo(() => new THREE.Vector3(), [])

  useLayoutEffect(() => {
    const c = new THREE.Color()
    walkers.forEach((w, i) => {
      body.current.setColorAt(i, c.set(w.body))
      head.current.setColorAt(i, c.set(w.skin))
    })
    body.current.instanceColor!.needsUpdate = true
    head.current.instanceColor!.needsUpdate = true
  }, [walkers])

  useFrame((_, dt) => {
    const m = fx.motion
    walkers.forEach((w, i) => {
      w.u += (dt * w.speed * m) / w.path.length
      w.path.pointAt(w.u, p)
      w.path.tangentAt(w.u, tg)
      const nx = -tg.z
      const nz = tg.x
      const x = p.x + nx * w.lane
      const z = p.z + nz * w.lane
      const bob = Math.abs(Math.sin(fx.time * 9 * w.speed * 3 + w.phase)) * 0.025 * m
      const ry = Math.atan2(tg.x, tg.z)
      setInstance(body.current, i, x, 0.29 + bob, z, 1, 1, 1, 0, ry, 0)
      setInstance(head.current, i, x, 0.52 + bob, z, 1, 1, 1)
    })
    body.current.instanceMatrix.needsUpdate = true
    head.current.instanceMatrix.needsUpdate = true
  })

  return (
    <group>
      <instancedMesh ref={body} args={[undefined, undefined, walkers.length]} castShadow frustumCulled={false}>
        <capsuleGeometry args={[0.075, 0.24, 3, 8]} />
        <meshStandardMaterial roughness={0.8} />
      </instancedMesh>
      <instancedMesh ref={head} args={[undefined, undefined, walkers.length]} castShadow frustumCulled={false}>
        <sphereGeometry args={[0.065, 10, 8]} />
        <meshStandardMaterial roughness={0.7} />
      </instancedMesh>
    </group>
  )
}

/** Cyclists ride the outer perimeter greenway. */
export function Cyclists({ count = 8 }: { count?: number }) {
  const path = useMemo(() => new PathLoop(roundedSquarePoints(PERIM + ROAD_W / 2 + SIDEWALK / 2 + 0.05, 1.2)), [])
  const riders = useMemo(() => {
    const rnd = mulberry32(5)
    return Array.from({ length: count }, (_, i) => ({
      u: i / count + rnd() * 0.05,
      speed: 0.9 + rnd() * 0.35,
      color: CLOTHES[(i * 3) % CLOTHES.length],
      bike: ['#174D3C', '#E67E65', '#E9B949', '#80B8DA'][i % 4],
    }))
  }, [count])
  const refs = useRef<THREE.Group[]>([])
  const p = useMemo(() => new THREE.Vector3(), [])
  const tg = useMemo(() => new THREE.Vector3(), [])

  useFrame((_, dt) => {
    riders.forEach((r, i) => {
      const g = refs.current[i]
      if (!g) return
      r.u += (dt * r.speed * fx.motion) / path.length
      path.pointAt(r.u, p)
      path.tangentAt(r.u, tg)
      g.position.set(p.x, 0.08, p.z)
      g.rotation.y = Math.atan2(tg.x, tg.z)
      const wheels = g.children as THREE.Object3D[]
      wheels[0].rotation.x += dt * 8 * fx.motion
      wheels[1].rotation.x += dt * 8 * fx.motion
    })
  })

  return (
    <group>
      {riders.map((r, i) => (
        <group key={i} ref={(el) => { if (el) refs.current[i] = el }}>
          <mesh position={[0, 0.11, 0.17]} rotation-y={Math.PI / 2} castShadow>
            <torusGeometry args={[0.1, 0.018, 6, 16]} />
            <meshStandardMaterial color="#2B3330" />
          </mesh>
          <mesh position={[0, 0.11, -0.17]} rotation-y={Math.PI / 2} castShadow>
            <torusGeometry args={[0.1, 0.018, 6, 16]} />
            <meshStandardMaterial color="#2B3330" />
          </mesh>
          <mesh position={[0, 0.17, 0]} castShadow>
            <boxGeometry args={[0.03, 0.03, 0.34]} />
            <meshStandardMaterial color={r.bike} />
          </mesh>
          <mesh position={[0, 0.36, -0.03]} rotation-x={0.35} castShadow>
            <capsuleGeometry args={[0.065, 0.2, 3, 8]} />
            <meshStandardMaterial color={r.color} />
          </mesh>
          <mesh position={[0, 0.54, 0.04]} castShadow>
            <sphereGeometry args={[0.06, 10, 8]} />
            <meshStandardMaterial color="#F1C9A5" />
          </mesh>
        </group>
      ))}
    </group>
  )
}
