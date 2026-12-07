import { useLayoutEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { useFrame } from '@react-three/fiber'
import { mulberry32 } from '../lib/random'
import { setInstance } from '../lib/geometry'
import { fx } from './fx'

const CORE_TOP = new THREE.Vector3(0, 5.0, 0)
const CORE_MID = new THREE.Vector3(0, 2.2, 0)

/** The uploaded file dissolves into data particles that spiral into the energy core. */
export function UploadParticles({ count = 140 }: { count?: number }) {
  const mesh = useRef<THREE.InstancedMesh>(null!)
  const seeds = useMemo(() => {
    const r = mulberry32(99)
    return Array.from({ length: count }, () => ({
      delay: r() * 0.45,
      ox: (r() - 0.5) * 2.4,
      oy: (r() - 0.5) * 1.6,
      oz: (r() - 0.5) * 2.4,
      spin: 2 + r() * 3,
      rad: 1.2 + r() * 2.2,
      size: 0.06 + r() * 0.07,
      color: r(),
    }))
  }, [count])
  useLayoutEffect(() => {
    const c = new THREE.Color()
    seeds.forEach((s, i) => {
      c.set(s.color < 0.45 ? '#9BD86B' : s.color < 0.8 ? '#F2CE5C' : '#A8D4EE').multiplyScalar(2)
      mesh.current.setColorAt(i, c)
    })
    if (mesh.current.instanceColor) mesh.current.instanceColor.needsUpdate = true
  }, [seeds])
  const p = useMemo(() => new THREE.Vector3(), [])
  const start = useMemo(() => new THREE.Vector3(), [])

  useFrame(() => {
    const t = fx.ingest
    mesh.current.visible = t >= 0
    if (t < 0) return
    seeds.forEach((s, i) => {
      const lt = THREE.MathUtils.clamp((t - s.delay) / 0.55, 0, 1)
      start.copy(fx.ingestOrigin).add(p.set(s.ox, s.oy, s.oz))
      const e = lt * lt * (3 - 2 * lt)
      // two-stage: travel to the oculus, then drop into the core
      if (e < 0.8) {
        const k = e / 0.8
        p.copy(start).lerp(CORE_TOP, k)
        const a = k * s.spin * Math.PI + i
        const r = s.rad * (1 - k) * Math.sin(k * Math.PI) + 0.25 * (1 - k)
        p.x += Math.cos(a) * r
        p.z += Math.sin(a) * r
        p.y += Math.sin(k * Math.PI) * 1.2
      } else {
        const k = (e - 0.8) / 0.2
        p.copy(CORE_TOP).lerp(CORE_MID, k)
      }
      const sc = lt <= 0 ? 0.001 : s.size * (lt > 0.96 ? (1 - lt) * 25 : 1)
      setInstance(mesh.current, i, p.x, p.y, p.z, sc, sc, sc, lt * 6, lt * 4, 0)
    })
    mesh.current.instanceMatrix.needsUpdate = true
  })

  return (
    <instancedMesh ref={mesh} args={[undefined, undefined, count]} frustumCulled={false} visible={false}>
      <boxGeometry />
      <meshBasicMaterial toneMapped={false} />
    </instancedMesh>
  )
}

const scanVert = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`
const scanFrag = /* glsl */ `
  uniform vec3 uColor; uniform float uOpacity; varying vec2 vUv;
  void main() {
    float a = pow(1.0 - vUv.y, 2.2) * uOpacity;
    float band = smoothstep(0.0, 0.04, vUv.y) ;
    gl_FragColor = vec4(uColor, a * band);
  }
`

/** Soft cylindrical inspection wave sweeping out from the core. */
export function ScanWave() {
  const wall = useRef<THREE.Mesh>(null!)
  const ring = useRef<THREE.Mesh>(null!)
  const ringMat = useRef<THREE.MeshBasicMaterial>(null!)
  const mat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        uniforms: { uColor: { value: new THREE.Color('#9FD3F0') }, uOpacity: { value: 0 } },
        vertexShader: scanVert,
        fragmentShader: scanFrag,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
      }),
    [],
  )
  useFrame(() => {
    const s = fx.scan
    const vis = s >= 0
    wall.current.visible = vis
    ring.current.visible = vis
    if (!vis) return
    const r = 1 + s * 34
    wall.current.scale.set(r, 1, r)
    ring.current.scale.set(r, r, 1)
    const fade = Math.sin(Math.min(s, 1) * Math.PI)
    mat.uniforms.uOpacity.value = 0.55 * fade
    ringMat.current.opacity = 0.65 * fade
  })
  return (
    <group>
      <mesh ref={wall} position={[0, 3, 0]} material={mat} visible={false} renderOrder={5}>
        <cylinderGeometry args={[1, 1, 6, 96, 1, true]} />
      </mesh>
      <mesh ref={ring} rotation-x={-Math.PI / 2} position={[0, 0.16, 0]} visible={false} renderOrder={5}>
        <ringGeometry args={[0.97, 1, 128]} />
        <meshBasicMaterial ref={ringMat} color="#BFE6FA" transparent opacity={0} depthWrite={false} toneMapped={false} blending={THREE.AdditiveBlending} />
      </mesh>
    </group>
  )
}
