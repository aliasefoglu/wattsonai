import { useLayoutEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { useFrame } from '@react-three/fiber'
import { AVENUE_START, PERIM, RING_R } from './cityLayout'
import { PathLoop, circlePoints, roundedSquarePoints, shuttlePoints } from '../lib/path'
import { setInstance } from '../lib/geometry'
import { fx } from './fx'

const COLORS = ['#F4F1EA', '#E67E65', '#80B8DA', '#E9B949', '#174D3C', '#9AA6A0', '#FFFFFF', '#3E6E86', '#C9573F', '#76B947']

interface Car { path: PathLoop; u: number; speed: number; color: string; bus: boolean }

export function Vehicles() {
  const cars = useMemo<Car[]>(() => {
    const loops: { path: PathLoop; n: number; speed: number }[] = [
      { path: new PathLoop(circlePoints(RING_R + 0.55, 120, 0, 0, true)), n: 5, speed: 2.1 },
      { path: new PathLoop(circlePoints(RING_R - 0.55, 120, 0, 0, true)), n: 4, speed: 1.9 },
      { path: new PathLoop(roundedSquarePoints(PERIM + 0.6, 2.4, 10)), n: 7, speed: 2.6 },
      { path: new PathLoop(roundedSquarePoints(PERIM - 0.6, 1.8, 10, true)), n: 6, speed: 2.4 },
    ]
    for (const sg of [1, -1]) {
      loops.push({ path: new PathLoop(shuttlePoints([sg * (AVENUE_START + 0.6), 0], [sg * (PERIM - 1.6), 0], 0.6)), n: 2, speed: 2 })
      loops.push({ path: new PathLoop(shuttlePoints([0, sg * (AVENUE_START + 0.6)], [0, sg * (PERIM - 1.6)], 0.6)), n: 2, speed: 2 })
    }
    const out: Car[] = []
    let k = 0
    loops.forEach((l) => {
      for (let i = 0; i < l.n; i++) {
        out.push({ path: l.path, u: i / l.n + (k % 3) * 0.013, speed: l.speed, color: COLORS[k % COLORS.length], bus: k % 9 === 4 })
        k++
      }
    })
    return out
  }, [])

  const body = useRef<THREE.InstancedMesh>(null!)
  const cabin = useRef<THREE.InstancedMesh>(null!)
  const wheels = useRef<THREE.InstancedMesh>(null!)
  const head = useRef<THREE.InstancedMesh>(null!)
  const tail = useRef<THREE.InstancedMesh>(null!)
  const headMat = useRef<THREE.MeshBasicMaterial>(null!)
  const tailMat = useRef<THREE.MeshBasicMaterial>(null!)
  const p = useMemo(() => new THREE.Vector3(), [])
  const tg = useMemo(() => new THREE.Vector3(), [])

  useLayoutEffect(() => {
    const c = new THREE.Color()
    cars.forEach((car, i) => {
      body.current.setColorAt(i, c.set(car.color))
      cabin.current.setColorAt(i, c.set(car.bus ? '#DCEBF2' : '#3F5560'))
    })
    body.current.instanceColor!.needsUpdate = true
    cabin.current.instanceColor!.needsUpdate = true
  }, [cars])

  useFrame((_, dt) => {
    cars.forEach((car, i) => {
      car.u += (dt * car.speed * fx.motion) / car.path.length
      car.path.pointAt(car.u, p)
      car.path.tangentAt(car.u + 0.002, tg)
      const ry = Math.atan2(tg.x, tg.z)
      const L = car.bus ? 1.5 : 0.9
      setInstance(body.current, i, p.x, 0.25, p.z, 0.46, 0.24, L, 0, ry, 0)
      setInstance(cabin.current, i, p.x - tg.x * (car.bus ? 0 : 0.06), car.bus ? 0.44 : 0.42, p.z - tg.z * (car.bus ? 0 : 0.06), 0.42, car.bus ? 0.18 : 0.16, car.bus ? L * 0.96 : 0.5, 0, ry, 0)
      setInstance(wheels.current, i, p.x, 0.15, p.z, 0.5, 0.12, L * 0.72, 0, ry, 0)
      setInstance(head.current, i, p.x + tg.x * (L / 2 + 0.005), 0.26, p.z + tg.z * (L / 2 + 0.005), 0.36, 0.06, 1, 0, ry, 0)
      setInstance(tail.current, i, p.x - tg.x * (L / 2 + 0.005), 0.28, p.z - tg.z * (L / 2 + 0.005), 0.36, 0.05, 1, 0, ry + Math.PI, 0)
    })
    ;[body, cabin, wheels, head, tail].forEach((m) => (m.current.instanceMatrix.needsUpdate = true))
    headMat.current.opacity = 0.25 + fx.night * 0.75
    tailMat.current.opacity = 0.3 + fx.night * 0.7
  })

  const n = cars.length
  return (
    <group>
      <instancedMesh ref={body} args={[undefined, undefined, n]} castShadow frustumCulled={false}>
        <boxGeometry />
        <meshStandardMaterial roughness={0.4} metalness={0.15} />
      </instancedMesh>
      <instancedMesh ref={cabin} args={[undefined, undefined, n]} castShadow frustumCulled={false}>
        <boxGeometry />
        <meshStandardMaterial roughness={0.2} metalness={0.3} />
      </instancedMesh>
      <instancedMesh ref={wheels} args={[undefined, undefined, n]} frustumCulled={false}>
        <boxGeometry />
        <meshStandardMaterial color="#26302C" roughness={0.9} />
      </instancedMesh>
      <instancedMesh ref={head} args={[undefined, undefined, n]} frustumCulled={false}>
        <planeGeometry />
        <meshBasicMaterial ref={headMat} color={new THREE.Color('#FFF1C9').multiplyScalar(2.4)} transparent toneMapped={false} />
      </instancedMesh>
      <instancedMesh ref={tail} args={[undefined, undefined, n]} frustumCulled={false}>
        <planeGeometry />
        <meshBasicMaterial ref={tailMat} color={new THREE.Color('#FF5A44').multiplyScalar(1.8)} transparent toneMapped={false} />
      </instancedMesh>
    </group>
  )
}
