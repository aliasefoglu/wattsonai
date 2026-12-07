import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { useFrame, useLoader } from '@react-three/fiber'
import { useGLTF } from '@react-three/drei'
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js'

/**
 * Rigged human figures for the walk-through.
 * Assets (stored locally, see public/live/ASSETS.md): the Mixamo "Michelle" character re-textured in office clothing
 * and the Mixamo "X Bot" idle / walk / run motions, retargeted here onto the character's skeleton (world-space
 * rotation transfer between the two T-poses). A seated pose is derived from the same idle motion.
 */

const BASE = `${import.meta.env.BASE_URL}live/models/`
export const HUMAN_URLS = { body: `${BASE}employee.glb`, motion: `${BASE}motion.glb` }
const VARIANTS = [`${BASE}employee_b.jpg`, `${BASE}employee_c.jpg`, `${BASE}employee_d.jpg`, `${BASE}employee_tech.jpg`, `${BASE}employee_security.jpg`]

export type Gait = 'idle' | 'walk' | 'run' | 'sit'
export interface Rig {
  scene: THREE.Group
  clips: Record<Gait, THREE.AnimationClip>
  /** model height (m) before scaling */
  height: number
  materials: THREE.Material[]
}

const _q = new THREE.Quaternion()
const _q2 = new THREE.Quaternion()
const _v = new THREE.Vector3()

function bonesOf(root: THREE.Object3D) {
  const list: THREE.Bone[] = []
  root.traverse((o) => {
    if ((o as THREE.Bone).isBone) list.push(o as THREE.Bone)
  })
  return list // traverse order: parents before children
}

/** Rotate a bone about a WORLD axis (keeps its children attached). */
function rotateWorld(b: THREE.Object3D, axis: THREE.Vector3, angle: number) {
  b.parent!.getWorldQuaternion(_q2)
  _q.setFromAxisAngle(axis, angle)
  // local' = parentW^-1 * R * parentW * local
  const inv = _q2.clone().invert()
  b.quaternion.premultiply(inv.multiply(_q).multiply(_q2))
  b.updateMatrixWorld(true)
}
const X = new THREE.Vector3(1, 0, 0)
const Z = new THREE.Vector3(0, 0, 1)

function sitModifier(src: Map<string, THREE.Bone>) {
  const g = (n: string) => src.get(`mixamorig${n}`)
  for (const side of ['Left', 'Right']) {
    const s = side === 'Left' ? 1 : -1
    const up = g(`${side}UpLeg`)
    const leg = g(`${side}Leg`)
    const arm = g(`${side}Arm`)
    const fore = g(`${side}ForeArm`)
    if (up) rotateWorld(up, X, -Math.PI / 2)
    if (leg) rotateWorld(leg, X, Math.PI / 2)
    if (arm) rotateWorld(arm, X, -0.35)
    if (fore) rotateWorld(fore, X, -1.0)
    if (fore) rotateWorld(fore, Z, s * 0.15)
  }
  const sp = g('Spine')
  if (sp) rotateWorld(sp, X, 0.06)
}

function retarget(
  target: THREE.Object3D,
  tBones: THREE.Bone[],
  tRest: Map<string, THREE.Quaternion>,
  source: THREE.Object3D,
  sBones: Map<string, THREE.Bone>,
  sRest: Map<string, THREE.Quaternion>,
  sHipsRestY: number,
  ratio: number,
  clip: THREE.AnimationClip,
  name: string,
  mod?: (b: Map<string, THREE.Bone>) => void,
  hipDrop = 0,
) {
  const mixer = new THREE.AnimationMixer(source)
  mixer.clipAction(clip).play()
  const fps = 30
  const n = Math.max(2, Math.round(clip.duration * fps) + 1)
  const times = new Float32Array(n)
  const quats = tBones.map(() => new Float32Array(n * 4))
  const hips = tBones.find((b) => b.name === 'mixamorigHips')!
  const hipsRestW = hips.getWorldPosition(new THREE.Vector3())
  const hipsPos = new Float32Array(n * 3)
  const parentW = new Map<string, THREE.Quaternion>()
  const sHips = sBones.get('mixamorigHips')!
  for (let f = 0; f < n; f++) {
    const t = (f / (n - 1)) * clip.duration
    times[f] = t
    mixer.setTime(t)
    source.updateMatrixWorld(true)
    if (mod) mod(sBones)
    parentW.clear()
    tBones.forEach((b, k) => {
      const sb = sBones.get(b.name)
      const pW = parentW.get(b.parent!.name) ?? b.parent!.getWorldQuaternion(new THREE.Quaternion())
      let W: THREE.Quaternion
      if (sb && sRest.has(b.name)) {
        W = sb.getWorldQuaternion(new THREE.Quaternion()).multiply(sRest.get(b.name)!.clone().invert()).multiply(tRest.get(b.name)!)
      } else W = pW.clone().multiply(b.quaternion)
      parentW.set(b.name, W)
      const local = pW.clone().invert().multiply(W)
      local.toArray(quats[k], f * 4)
    })
    const dy = (sHips.getWorldPosition(_v).y - sHipsRestY) * ratio + hipDrop
    const p = hipsRestW.clone()
    p.y += dy
    hips.parent!.worldToLocal(p)
    p.toArray(hipsPos, f * 3)
  }
  mixer.stopAllAction()
  void target
  const tracks: THREE.KeyframeTrack[] = tBones.map((b, k) => new THREE.QuaternionKeyframeTrack(`${b.name}.quaternion`, times, quats[k]))
  tracks.push(new THREE.VectorKeyframeTrack(`${hips.name}.position`, times, hipsPos))
  return new THREE.AnimationClip(name, clip.duration, tracks)
}

let cached: Rig | null = null

/** Loads both assets (suspends) and builds the retargeted clips once per session. */
export function useRig(): Rig {
  const body = useGLTF(HUMAN_URLS.body)
  const motion = useGLTF(HUMAN_URLS.motion)
  return useMemo(() => {
    if (cached) return cached
    const T = body.scene
    const S = motion.scene
    // target in its T-pose
    const tpose = body.animations.find((a) => a.name === 'TPose')
    if (tpose) {
      const mx = new THREE.AnimationMixer(T)
      mx.clipAction(tpose).play()
      mx.setTime(0) // (the mixer is dropped, not stopped: stopping would restore the original bind pose)
    }
    T.updateMatrixWorld(true)
    S.updateMatrixWorld(true)
    const tBones = bonesOf(T)
    const sList = bonesOf(S)
    const sBones = new Map(sList.map((b) => [b.name, b]))
    // freeze the T-pose rest of the target before any clip runs
    const tRestLocal = tBones.map((b) => b.quaternion.clone())
    const tRest = new Map(tBones.map((b) => [b.name, b.getWorldQuaternion(new THREE.Quaternion())]))
    const sRest = new Map(sList.map((b) => [b.name, b.getWorldQuaternion(new THREE.Quaternion())]))
    const top = (root: THREE.Object3D) => (root.getObjectByName('mixamorigHeadTop_End') ?? root).getWorldPosition(new THREE.Vector3()).y
    const foot = (root: THREE.Object3D) => (root.getObjectByName('mixamorigLeftToeBase') ?? root).getWorldPosition(new THREE.Vector3()).y
    const hT = top(T) - foot(T)
    const hS = top(S) - foot(S)
    const ratio = hT / hS
    const sHipsRestY = sBones.get('mixamorigHips')!.getWorldPosition(new THREE.Vector3()).y
    const byName = (n: string) => motion.animations.find((a) => a.name === n)!
    const mk = (src: string, name: Gait, mod?: (b: Map<string, THREE.Bone>) => void, drop = 0) =>
      retarget(T, tBones, tRest, S, sBones, sRest, sHipsRestY, ratio, byName(src), name, mod, drop)
    const clips = {
      idle: mk('idle', 'idle'),
      walk: mk('walk', 'walk'),
      run: mk('run', 'run'),
      sit: mk('idle', 'sit', sitModifier, -0.47 * hT),
    }
    tBones.forEach((b, k) => b.quaternion.copy(tRestLocal[k]))
    const materials: THREE.Material[] = []
    T.traverse((o) => {
      const mesh = o as THREE.SkinnedMesh
      if (mesh.isSkinnedMesh) {
        mesh.frustumCulled = false
        mesh.castShadow = true
        materials.push(mesh.material as THREE.Material)
      }
    })
    cached = { scene: T, clips, height: hT, materials }
    return cached
  }, [body, motion])
}

/** One animated person. `pose` is read every frame (no React re-render while moving). */
export interface Pose {
  x: number
  y: number
  z: number
  rot: number
  gait: Gait
  speed: number
  visible: boolean
  /** clothing by role (1–3 business variants, 4 technician workwear, 5 security); 0 = keep the component's variant */
  skin?: number
}

export function Human({ rig, pose, variant = 0, height = 1.74, phase = 0, shadow = true }: { rig: Rig; pose: Pose; variant?: number; height?: number; phase?: number; shadow?: boolean }) {
  const skins = useLoader(THREE.TextureLoader, VARIANTS)
  const obj = useMemo(() => {
    const o = cloneSkinned(rig.scene)
    const s = height / rig.height
    o.scale.multiplyScalar(s)
    o.traverse((c) => {
      const mesh = c as THREE.SkinnedMesh
      if (mesh.isSkinnedMesh) {
        mesh.frustumCulled = false
        mesh.castShadow = shadow
        mesh.receiveShadow = false
        if (variant > 0) {
          const tex = skins[(variant - 1) % skins.length]
          tex.flipY = false
          tex.colorSpace = THREE.SRGBColorSpace
          const mat = (mesh.material as THREE.MeshStandardMaterial).clone()
          mat.map = tex
          mesh.material = mat
        }
      }
    })
    return o
  }, [rig, variant, height, skins, shadow])
  // role clothing can change when a pooled figure is re-assigned (e.g. to a plant room → technician)
  const skinNow = useRef(variant)
  const mats = useMemo(() => {
    const out: THREE.MeshStandardMaterial[] = []
    obj.traverse((c) => {
      const mesh = c as THREE.SkinnedMesh
      if (mesh.isSkinnedMesh && variant > 0) out.push(mesh.material as THREE.MeshStandardMaterial)
    })
    return out
  }, [obj, variant])
  const wrap = useRef<THREE.Group>(null!)
  const mixer = useMemo(() => new THREE.AnimationMixer(obj), [obj])
  const actions = useMemo(() => {
    const a = {} as Record<Gait, THREE.AnimationAction>
    ;(Object.keys(rig.clips) as Gait[]).forEach((g) => {
      const act = mixer.clipAction(rig.clips[g])
      act.setEffectiveWeight(g === 'idle' ? 1 : 0)
      act.time = (phase * 0.37 * (g === 'idle' ? 3 : 1)) % rig.clips[g].duration
      a[g] = act
    })
    return a
  }, [mixer, rig, phase])
  const w = useRef<Record<Gait, number>>({ idle: 1, walk: 0, run: 0, sit: 0 })
  useEffect(() => {
    // start in the effect (not in render), so a StrictMode re-mount restarts the actions it stopped
    Object.values(actions).forEach((a) => a.play())
    return () => void mixer.stopAllAction()
  }, [mixer, actions])
  useFrame((_, dt) => {
    const g = wrap.current
    if (!g) return
    g.visible = pose.visible
    if (!pose.visible) return
    const want = pose.skin || variant
    if (want !== skinNow.current && mats.length) {
      skinNow.current = want
      const tex = skins[(want - 1) % skins.length]
      tex.flipY = false
      tex.colorSpace = THREE.SRGBColorSpace
      for (const mt of mats) {
        mt.map = tex
        mt.needsUpdate = true
      }
    }
    g.position.set(pose.x, pose.y, pose.z)
    g.rotation.y = pose.rot
    const k = 1 - Math.exp(-9 * dt)
    for (const key of Object.keys(w.current) as Gait[]) {
      w.current[key] += ((key === pose.gait ? 1 : 0) - w.current[key]) * (pose.gait === 'sit' || key === 'sit' ? 1 : k)
      actions[key].setEffectiveWeight(w.current[key])
    }
    actions.walk.timeScale = Math.max(0.6, Math.min(1.6, pose.speed / 1.35))
    actions.run.timeScale = Math.max(0.8, Math.min(1.3, pose.speed / 3.4))
    mixer.update(Math.min(dt, 0.05))
  })
  return (
    <group ref={wrap}>
      <primitive object={obj} />
    </group>
  )
}

useGLTF.preload(HUMAN_URLS.body)
useGLTF.preload(HUMAN_URLS.motion)
