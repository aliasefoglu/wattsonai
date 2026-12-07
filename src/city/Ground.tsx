import { useMemo } from 'react'
import * as THREE from 'three'
import { RoundedBox } from '@react-three/drei'
import {
  AVENUE_START, BUILDINGS, PERIM, PLAZA_R, PLINTH, POND, RING_R, ROAD_W, SCHOOL_WING, SIDEWALK, SPORTS_FIELD, SUBSTATION,
} from './cityLayout'
import { StaticInstances, type InstanceItem } from './StaticInstances'
import { ribbonGeometry } from '../lib/geometry'
import { circlePoints } from '../lib/path'

const C = {
  base: '#DAD3C3',
  lawn: '#C6DCA4',
  lawnDeep: '#B2D18A',
  walk: '#EEEAE1',
  plot: '#E9E4D8',
  road: '#9AA19B',
  curb: '#F4F1EA',
  marking: '#F7F5EE',
  water: '#8EC3DE',
  track: '#D98C6E',
  field: '#86BE5E',
  gravel: '#CFCBC0',
}

const SW = ROAD_W + SIDEWALK * 2 // sidewalk band width
const OUT = PERIM + ROAD_W / 2 + SIDEWALK // 24.6

function Box({ p, s, color, receive = true, cast = false }: { p: [number, number, number]; s: [number, number, number]; color: string; receive?: boolean; cast?: boolean }) {
  return (
    <mesh position={p} receiveShadow={receive} castShadow={cast}>
      <boxGeometry args={s} />
      <meshStandardMaterial color={color} roughness={0.95} />
    </mesh>
  )
}

export function Ground() {
  const avenueLen = PERIM - AVENUE_START + 0.4
  const avenueMid = (PERIM + AVENUE_START) / 2

  const markings = useMemo(() => {
    const items: InstanceItem[] = []
    // perimeter centre dashes
    for (let t = -PERIM + 2; t <= PERIM - 2; t += 1.6) {
      items.push({ p: [t, 0.105, PERIM], s: [0.7, 0.01, 0.08] })
      items.push({ p: [t, 0.105, -PERIM], s: [0.7, 0.01, 0.08] })
      items.push({ p: [PERIM, 0.105, t], s: [0.08, 0.01, 0.7] })
      items.push({ p: [-PERIM, 0.105, t], s: [0.08, 0.01, 0.7] })
    }
    // avenue dashes
    for (let t = AVENUE_START + 1.4; t < PERIM - 2; t += 1.6) {
      for (const sg of [1, -1]) {
        items.push({ p: [t * sg, 0.105, 0], s: [0.7, 0.01, 0.08] })
        items.push({ p: [0, 0.105, t * sg], s: [0.08, 0.01, 0.7] })
      }
    }
    // ring dashes
    for (let i = 0; i < 40; i++) {
      const a = (i / 40) * Math.PI * 2
      items.push({ p: [Math.cos(a) * RING_R, 0.105, Math.sin(a) * RING_R], s: [0.08, 0.01, 0.6], r: [0, -a, 0] })
    }
    // zebra crossings at avenue mouths and perimeter junctions
    const zebra = (cx: number, cz: number, alongX: boolean) => {
      for (let k = -4; k <= 4; k++) {
        const o = k * 0.28
        items.push(alongX ? { p: [cx, 0.106, cz + o], s: [0.9, 0.01, 0.14] } : { p: [cx + o, 0.106, cz], s: [0.14, 0.01, 0.9] })
      }
    }
    for (const sg of [1, -1]) {
      zebra(sg * (AVENUE_START + 0.9), 0, true)
      zebra(0, sg * (AVENUE_START + 0.9), false)
      zebra(sg * (PERIM - 2.2), 0, true)
      zebra(0, sg * (PERIM - 2.2), false)
    }
    return items
  }, [])

  const parkPaths = useMemo(() => {
    const loop = circlePoints(POND.r + 1.5, 64, POND.x, POND.z)
    const g1 = ribbonGeometry(loop, 0.7, true)
    const spokes: THREE.BufferGeometry[] = [
      ribbonGeometry([[POND.x + POND.r + 1.5, POND.z - 1.2], [-3.2, 4.2]], 0.6),
      ribbonGeometry([[POND.x + 1, POND.z + POND.r + 1.4], [-6, 20.2]], 0.6),
      ribbonGeometry([[POND.x - 2.2, POND.z - POND.r - 0.8], [-17.4, 9.0]], 0.6),
    ]
    // school & plaza connections
    const school = ribbonGeometry([[-9.2, -15], [-9.2, -10.2], [-8.4, -8.4]], 0.6)
    return [g1, ...spokes, school]
  }, [])

  const plazaRings = useMemo(() => {
    const arcs: { start: number; len: number }[] = []
    for (let q = 0; q < 4; q++) arcs.push({ start: q * (Math.PI / 2) + 0.28, len: Math.PI / 2 - 0.56 })
    return arcs
  }, [])

  const plots = BUILDINGS.map((b) => ({ p: [b.x, 0.03, b.z] as [number, number, number], s: [b.w + 1.6, 0.06, b.d + 1.6] as [number, number, number] }))

  const benches = useMemo<InstanceItem[]>(() => {
    const out: InstanceItem[] = []
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + Math.PI / 8
      out.push({ p: [Math.cos(a) * 6.7, 0.2, Math.sin(a) * 6.7], s: [0.7, 0.08, 0.22], r: [0, -a + Math.PI / 2, 0] })
    }
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + 0.3
      const r = POND.r + 2.15
      out.push({ p: [POND.x + Math.cos(a) * r, 0.18, POND.z + Math.sin(a) * r], s: [0.7, 0.08, 0.22], r: [0, -a + Math.PI / 2, 0] })
    }
    return out
  }, [])

  return (
    <group>
      {/* Model plinth */}
      <RoundedBox args={[PLINTH * 2 + 1.2, 1.6, PLINTH * 2 + 1.2]} radius={0.5} smoothness={3} position={[0, -0.86, 0]} receiveShadow>
        <meshStandardMaterial color={C.base} roughness={0.9} />
      </RoundedBox>
      <mesh rotation-x={-Math.PI / 2} position={[0, -0.05, 0]} receiveShadow>
        <planeGeometry args={[PLINTH * 2, PLINTH * 2]} />
        <meshStandardMaterial color={C.lawn} roughness={1} />
      </mesh>
      {/* table shadow catcher */}
      <mesh rotation-x={-Math.PI / 2} position={[0, -1.7, 0]} receiveShadow>
        <planeGeometry args={[400, 400]} />
        <shadowMaterial opacity={0.12} />
      </mesh>

      {/* park lawn */}
      <Box p={[-11.25, 0.0, 11.25]} s={[18.3, 0.04, 18.3]} color={C.lawnDeep} />

      {/* building plots */}
      {plots.map((pl, i) => (
        <Box key={i} p={pl.p} s={pl.s} color={C.plot} />
      ))}
      <Box p={[SCHOOL_WING.x, 0.03, SCHOOL_WING.z]} s={[SCHOOL_WING.w + 1.4, 0.06, SCHOOL_WING.d + 1.4]} color={C.plot} />

      {/* perimeter sidewalks + road */}
      {[1, -1].map((sg) => (
        <group key={sg}>
          <Box p={[0, 0.04, sg * PERIM]} s={[OUT * 2, 0.08, SW]} color={C.walk} />
          <Box p={[sg * PERIM, 0.04, 0]} s={[SW, 0.08, OUT * 2 - SW * 2]} color={C.walk} />
          <Box p={[0, 0.05, sg * PERIM]} s={[OUT * 2 - SIDEWALK * 2, 0.1, ROAD_W]} color={C.road} />
          <Box p={[sg * PERIM, 0.05, 0]} s={[ROAD_W, 0.1, OUT * 2 - SIDEWALK * 2]} color={C.road} />
          {/* avenues */}
          <Box p={[sg * avenueMid, 0.04, 0]} s={[avenueLen, 0.08, SW]} color={C.walk} />
          <Box p={[0, 0.04, sg * avenueMid]} s={[SW, 0.08, avenueLen]} color={C.walk} />
          <Box p={[sg * avenueMid, 0.05, 0]} s={[avenueLen, 0.1, ROAD_W]} color={C.road} />
          <Box p={[0, 0.05, sg * avenueMid]} s={[ROAD_W, 0.1, avenueLen]} color={C.road} />
        </group>
      ))}

      {/* ring sidewalk, road, plaza */}
      <mesh position={[0, 0.04, 0]} receiveShadow>
        <cylinderGeometry args={[AVENUE_START + SIDEWALK, AVENUE_START + SIDEWALK, 0.08, 96]} />
        <meshStandardMaterial color={C.walk} roughness={0.95} />
      </mesh>
      <mesh rotation-x={-Math.PI / 2} position={[0, 0.1, 0]} receiveShadow>
        <ringGeometry args={[RING_R - ROAD_W / 2, RING_R + ROAD_W / 2, 96]} />
        <meshStandardMaterial color={C.road} roughness={0.95} />
      </mesh>
      <mesh position={[0, 0.06, 0]} receiveShadow>
        <cylinderGeometry args={[PLAZA_R + 0.8, PLAZA_R + 0.8, 0.12, 96]} />
        <meshStandardMaterial color={C.walk} roughness={0.9} />
      </mesh>
      <mesh rotation-x={-Math.PI / 2} position={[0, 0.125, 0]} receiveShadow>
        <ringGeometry args={[PLAZA_R + 0.62, PLAZA_R + 0.8, 96]} />
        <meshStandardMaterial color={C.curb} />
      </mesh>
      {/* plaza paving rings */}
      {[4.5, 7.0].map((r) => (
        <mesh key={r} rotation-x={-Math.PI / 2} position={[0, 0.123, 0]} receiveShadow>
          <ringGeometry args={[r - 0.05, r + 0.05, 96]} />
          <meshStandardMaterial color="#DCD7CB" />
        </mesh>
      ))}
      {/* planted arcs */}
      {plazaRings.map((a, i) => (
        <mesh key={i} rotation-x={-Math.PI / 2} position={[0, 0.13, 0]} receiveShadow>
          <ringGeometry args={[5.0, 6.4, 32, 1, a.start, a.len]} />
          <meshStandardMaterial color={C.lawnDeep} roughness={1} />
        </mesh>
      ))}

      <StaticInstances items={markings} receiveShadow>
        <boxGeometry />
        <meshStandardMaterial color={C.marking} roughness={0.8} />
      </StaticInstances>

      {/* park paths */}
      {parkPaths.map((g, i) => (
        <mesh key={i} geometry={g} position={[0, 0.035, 0]} receiveShadow>
          <meshStandardMaterial color="#E9DFCB" roughness={1} />
        </mesh>
      ))}

      {/* pond */}
      <mesh position={[POND.x, 0.03, POND.z]} receiveShadow>
        <cylinderGeometry args={[POND.r + 0.25, POND.r + 0.3, 0.1, 64]} />
        <meshStandardMaterial color="#D9D2C2" />
      </mesh>
      <mesh position={[POND.x, 0.06, POND.z]} rotation-x={-Math.PI / 2}>
        <circleGeometry args={[POND.r, 64]} />
        <meshStandardMaterial color={C.water} roughness={0.15} metalness={0.1} />
      </mesh>
      {/* jetty */}
      <Box p={[POND.x + 1.2, 0.1, POND.z - 1.6]} s={[1.6, 0.06, 0.5]} color="#C69C72" cast />

      {/* sports field with running track */}
      <Box p={[SPORTS_FIELD.x, 0.04, SPORTS_FIELD.z]} s={[SPORTS_FIELD.w + 1.0, 0.08, SPORTS_FIELD.d + 1.0]} color={C.track} />
      <Box p={[SPORTS_FIELD.x, 0.06, SPORTS_FIELD.z]} s={[SPORTS_FIELD.w, 0.08, SPORTS_FIELD.d]} color={C.field} />
      <Box p={[SPORTS_FIELD.x, 0.105, SPORTS_FIELD.z]} s={[0.05, 0.01, SPORTS_FIELD.d - 0.2]} color={C.marking} />
      <mesh rotation-x={-Math.PI / 2} position={[SPORTS_FIELD.x, 0.105, SPORTS_FIELD.z]}>
        <ringGeometry args={[0.55, 0.6, 32]} />
        <meshBasicMaterial color={C.marking} />
      </mesh>

      {/* substation gravel pad */}
      <Box p={[SUBSTATION.x, 0.03, SUBSTATION.z]} s={[SUBSTATION.w, 0.06, SUBSTATION.d]} color={C.gravel} />

      <StaticInstances items={benches} castShadow>
        <boxGeometry />
        <meshStandardMaterial color="#B98A5E" roughness={0.8} />
      </StaticInstances>
    </group>
  )
}
