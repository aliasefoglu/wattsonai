import { Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import type { BuildingModel } from '../simulation/building'
import { live, setLive, useLive } from '../simulation/simulationStore'
import { Atmosphere } from '../scene/BuildingScene'
import { equipmentPosition, EquipmentLayer } from '../scene/Equipment'
import { floorY } from '../scene/geom'
import { BuildingShell, Landscape } from '../scene/Shell'
import { controlDevice } from '../simulation/controlStore'
import { getDevice } from '../simulation/devices'
import { DeviceObjects } from './DeviceObjects'
import { ElevatorMirror } from './ElevatorMirror'
import { Architecture, CeilingLights, ceilingH, floorPlan, Parts, Screens, StatusLeds } from './Interiors'
import { Lobby } from './Lobby'
import { Lights, RenderSettings } from './Lighting'
import { People } from './People'
import { getMats } from './materials'
import { Human, useRig, type Pose } from './humans'
import { drawSign, SIGN_ASPECT, signTexture } from './signs'
import { DOOR_W, FLOOR_TOP, rayDistance, resolve, type FloorWorld } from './world'
import {
  callElevator, doorSegments, doorState, elevatorSegments, ex, exitExplore, getUi, input, setUi, stepElevators, toast, toggleCam, trackRoom, useExplore, worldOf,
  type Prompt,
} from './exploreStore'

const _c = new THREE.Color()
const _m = new THREE.Matrix4()
const _q = new THREE.Quaternion()
const _s = new THREE.Vector3()
const _p = new THREE.Vector3()
const _e = new THREE.Euler()
const RADIUS = 0.3
const EYE = 1.62

const DOOR_GEO = new THREE.BoxGeometry(1, 1, 1)

/** Door leaves (oak, steel handle) — animated, and the same angle is used for collision. */
function Doors({ w }: { w: FloorWorld }) {
  const leaves = useRef<THREE.InstancedMesh>(null!)
  const handles = useRef<THREE.InstancedMesh>(null!)
  const H = 2.1
  useFrame((_, dt) => {
    w.doors.forEach((d, i) => {
      const s = doorState(w.floor, d.roomId)
      s.a = THREE.MathUtils.damp(s.a, s.open ? 1 : 0, 6, dt)
      const a = (s.a * Math.PI) / 2
      const dx = Math.cos(a) * d.along[0] + Math.sin(a) * d.inward[0]
      const dz = Math.cos(a) * d.along[1] + Math.sin(a) * d.inward[1]
      const rot = Math.atan2(-dz, dx)
      _q.setFromEuler(_e.set(0, rot, 0))
      _p.set(d.hinge[0] + (dx * DOOR_W) / 2, w.y + FLOOR_TOP + H / 2, d.hinge[1] + (dz * DOOR_W) / 2)
      _s.set(DOOR_W - 0.02, H, 0.045)
      leaves.current.setMatrixAt(i, _m.compose(_p, _q, _s))
      _p.set(d.hinge[0] + dx * (DOOR_W - 0.1), w.y + FLOOR_TOP + 1.02, d.hinge[1] + dz * (DOOR_W - 0.1))
      _s.set(0.14, 0.025, 0.12)
      handles.current.setMatrixAt(i, _m.compose(_p, _q, _s))
    })
    leaves.current.instanceMatrix.needsUpdate = true
    handles.current.instanceMatrix.needsUpdate = true
  })
  return (
    <group>
      <instancedMesh ref={leaves} args={[DOOR_GEO, getMats().doorWood, Math.max(1, w.doors.length)]} castShadow receiveShadow />
      <instancedMesh ref={handles} args={[DOOR_GEO, getMats().chrome, Math.max(1, w.doors.length)]} />
    </group>
  )
}

/** Wall thermostats — the screen shows the simulated HVAC state of the room. */
function Thermostats({ m, w }: { m: BuildingModel; w: FloorWorld }) {
  const body = useRef<THREE.InstancedMesh>(null!)
  const screen = useRef<THREE.InstancedMesh>(null!)
  useLayoutEffect(() => {
    w.thermostats.forEach((t, i) => {
      const rot = Math.atan2(t.normal[0], t.normal[1])
      _q.setFromEuler(_e.set(0, rot, 0))
      body.current.setMatrixAt(i, _m.compose(_p.set(t.pos[0], w.y + 1.45, t.pos[1]), _q, _s.set(0.1, 0.13, 0.03)))
      screen.current.setMatrixAt(i, _m.compose(_p.set(t.pos[0] + t.normal[0] * 0.017, w.y + 1.46, t.pos[1] + t.normal[1] * 0.017), _q, _s.set(0.07, 0.06, 0.005)))
    })
    body.current.instanceMatrix.needsUpdate = true
    screen.current.instanceMatrix.needsUpdate = true
  }, [w])
  const acc = useRef(1)
  useFrame((_, dt) => {
    acc.current += dt
    if (acc.current < 0.3) return
    acc.current = 0
    const tw = live.twin
    if (!tw) return
    const e = tw.engine(live.state.view)
    w.thermostats.forEach((t, k) => {
      const i = m.roomIndex.get(t.roomId)!
      _c.set(e.cool[i] > 0.05 ? '#4B91DC' : e.heat[i] > 0.05 ? '#E8893A' : '#43A578')
      screen.current.setColorAt(k, _c)
    })
    if (screen.current.instanceColor) screen.current.instanceColor.needsUpdate = true
  })
  return (
    <group>
      <instancedMesh ref={body} args={[undefined, undefined, Math.max(1, w.thermostats.length)]}>
        <boxGeometry />
        <meshStandardMaterial color="#F4F4F1" roughness={0.4} />
      </instancedMesh>
      <instancedMesh ref={screen} args={[undefined, undefined, Math.max(1, w.thermostats.length)]}>
        <boxGeometry />
        <meshBasicMaterial toneMapped={false} />
      </instancedMesh>
    </group>
  )
}

// ---------------------------------------------------------------- elevators
function Elevators({ m, w }: { m: BuildingModel; w: FloorWorld }) {
  const groups = useRef<(THREE.Group | null)[]>([])
  const doorsL = useRef<(THREE.Mesh | null)[]>([])
  const doorsR = useRef<(THREE.Mesh | null)[]>([])
  const cabs = useRef<(THREE.Group | null)[]>([])
  const cabDoorL = useRef<(THREE.Mesh | null)[]>([])
  const cabDoorR = useRef<(THREE.Mesh | null)[]>([])
  const quality = useExplore((u) => u.quality)
  const btn = useRef<(THREE.MeshBasicMaterial | null)[]>([])
  const disp = useMemo(
    () =>
      w.elevators.map(() => {
        const t = signTexture('display', '1')
        return { tex: t, text: '1' }
      }),
    [w],
  )
  useEffect(() => () => disp.forEach((d) => d.tex.dispose()), [disp])
  const acc = useRef(1)
  const H = 2.2
  useFrame((_, dt) => {
    w.elevators.forEach((spec, k) => {
      const e = ex.elevators[k]
      if (!e) return
      const here = Math.abs(e.cab - w.floor) < 0.02
      const open = here ? e.door : 0
      const off = open * (spec.doorWidth / 2)
      doorsL.current[k]?.position.set(spec.x - spec.doorWidth / 4 - off, w.y + FLOOR_TOP + H / 2, spec.z + 0.02)
      doorsR.current[k]?.position.set(spec.x + spec.doorWidth / 4 + off, w.y + FLOOR_TOP + H / 2, spec.z + 0.02)
      const cab = cabs.current[k]
      if (cab) {
        cab.visible = Math.abs(e.cab - w.floor) < 1 || ex.player.inCab === spec.id
        cab.position.y = floorY(m, e.cab)
      }
      // cab doors travel with the cab and open together with the landing doors
      const co = (spec.doorWidth / 2) * e.door
      cabDoorL.current[k]?.position.set(spec.x - spec.doorWidth / 4 - co, FLOOR_TOP + H / 2, spec.cab.z1 - 0.07)
      cabDoorR.current[k]?.position.set(spec.x + spec.doorWidth / 4 + co, FLOOR_TOP + H / 2, spec.cab.z1 - 0.07)
      const b = btn.current[k]
      if (b) b.color.set(e.queue.includes(w.floor) ? '#F2C14E' : '#D9E0DC')
    })
    acc.current += dt
    if (acc.current > 0.25) {
      acc.current = 0
      ex.elevators.forEach((e, k) => {
        const d = disp[k]
        if (!d) return
        const text = `${e.state === 'moving' ? (e.queue[0] > e.cab ? '▲ ' : '▼ ') : ''}${Math.round(e.cab)}`
        if (text === d.text) return
        d.text = text
        drawSign(d.tex.image as HTMLCanvasElement, 'display', text)
        d.tex.needsUpdate = true
      })
    }
  })
  return (
    <group>
      {w.elevators.map((spec, k) => {
        const cw = spec.cab.x1 - spec.cab.x0
        const cd = spec.cab.z1 - spec.cab.z0
        return (
          <group key={spec.id} ref={(g) => void (groups.current[k] = g)}>
            {/* landing frame */}
            <mesh position={[spec.x, w.y + FLOOR_TOP + H + 0.12, spec.z + 0.03]}>
              <boxGeometry args={[spec.doorWidth + 0.3, 0.24, 0.06]} />
              <primitive object={getMats().chrome} attach="material" />
            </mesh>
            {[-1, 1].map((s) => (
              <mesh key={s} position={[spec.x + s * (spec.doorWidth / 2 + 0.08), w.y + FLOOR_TOP + H / 2, spec.z + 0.03]}>
                <boxGeometry args={[0.14, H, 0.06]} />
                <primitive object={getMats().chrome} attach="material" />
              </mesh>
            ))}
            <mesh ref={(x) => void (doorsL.current[k] = x)}>
              <boxGeometry args={[spec.doorWidth / 2, H, 0.03]} />
              <primitive object={getMats().brushed} attach="material" />
            </mesh>
            <mesh ref={(x) => void (doorsR.current[k] = x)}>
              <boxGeometry args={[spec.doorWidth / 2, H, 0.03]} />
              <primitive object={getMats().brushed} attach="material" />
            </mesh>
            {/* call button */}
            <mesh position={[spec.callButton[0], w.y + 1.15, spec.callButton[1] + 0.01]}>
              <boxGeometry args={[0.1, 0.18, 0.02]} />
              <primitive object={getMats().brushed} attach="material" />
            </mesh>
            <mesh position={[spec.callButton[0], w.y + 1.15, spec.callButton[1] + 0.025]}>
              <circleGeometry args={[0.025, 16]} />
              <meshBasicMaterial ref={(x) => void (btn.current[k] = x)} color="#D9E0DC" toneMapped={false} />
            </mesh>
            <mesh position={[spec.x, w.y + FLOOR_TOP + H + 0.12, spec.z + 0.065]}>
              <planeGeometry args={[0.16 * SIGN_ASPECT.display, 0.16]} />
              <meshBasicMaterial map={disp[k]?.tex} toneMapped={false} />
            </mesh>
            {/* the cab (moves with the simulation of the elevator) */}
            <group ref={(g) => void (cabs.current[k] = g)}>
              <mesh position={[spec.x, FLOOR_TOP - 0.02, (spec.cab.z0 + spec.cab.z1) / 2]}>
                <boxGeometry args={[cw, 0.04, cd]} />
                <primitive object={getMats().stone} attach="material" />
              </mesh>
              {/* ceiling: brushed frame with a backlit panel and a ring of downlights */}
              <mesh position={[spec.x, FLOOR_TOP + 2.4, (spec.cab.z0 + spec.cab.z1) / 2]}>
                <boxGeometry args={[cw, 0.05, cd]} />
                <primitive object={getMats().brushed} attach="material" />
              </mesh>
              <mesh position={[spec.x, FLOOR_TOP + 2.37, (spec.cab.z0 + spec.cab.z1) / 2]} rotation-x={Math.PI / 2}>
                <planeGeometry args={[cw - 0.5, cd - 0.5]} />
                <meshBasicMaterial color="#FFF6E6" toneMapped={false} />
              </mesh>
              <pointLight position={[spec.x, FLOOR_TOP + 2.1, (spec.cab.z0 + spec.cab.z1) / 2]} intensity={2.2} distance={3} decay={2} color="#FFF1DC" />
              {/* front wall of the cab around the door opening, with transom and floor indicator */}
              {[-1, 1].map((s) => (
                <mesh key={`cf${s}`} position={[spec.x + s * (spec.doorWidth / 2 + (cw - spec.doorWidth) / 4), FLOOR_TOP + 1.2, spec.cab.z1 - 0.04]}>
                  <boxGeometry args={[(cw - spec.doorWidth) / 2, 2.4, 0.04]} />
                  <primitive object={getMats().brushed} attach="material" />
                </mesh>
              ))}
              <mesh position={[spec.x, FLOOR_TOP + H + 0.1, spec.cab.z1 - 0.04]}>
                <boxGeometry args={[spec.doorWidth, 0.2, 0.04]} />
                <primitive object={getMats().brushed} attach="material" />
              </mesh>
              <mesh position={[spec.x, FLOOR_TOP + H + 0.1, spec.cab.z1 - 0.065]} rotation-y={Math.PI}>
                <planeGeometry args={[0.13 * SIGN_ASPECT.display, 0.13]} />
                <meshBasicMaterial map={disp[k]?.tex} toneMapped={false} />
              </mesh>
              <mesh ref={(x) => void (cabDoorL.current[k] = x)}>
                <boxGeometry args={[spec.doorWidth / 2, H, 0.025]} />
                <primitive object={getMats().brushed} attach="material" />
              </mesh>
              <mesh ref={(x) => void (cabDoorR.current[k] = x)}>
                <boxGeometry args={[spec.doorWidth / 2, H, 0.025]} />
                <primitive object={getMats().brushed} attach="material" />
              </mesh>
              {/* open / close buttons */}
              {[0, 1].map((b) => (
                <mesh key={`oc${b}`} position={[spec.x + cw / 2 - 0.042, FLOOR_TOP + 0.9, spec.cab.z1 - 0.39 + b * 0.08]} rotation-y={-Math.PI / 2}>
                  <circleGeometry args={[0.018, 16]} />
                  <meshBasicMaterial color={b ? '#9FD3B5' : '#F3D08A'} toneMapped={false} />
                </mesh>
              ))}
              {/* back wall: real mirror above a brushed dado (Reflector), or brushed steel at low quality */}
              {quality === 'low' && (
                <mesh position={[spec.x, FLOOR_TOP + 1.42, spec.cab.z0 + 0.038]}>
                  <planeGeometry args={[cw - 0.36, 1.5]} />
                  <meshStandardMaterial color="#C9CFD2" metalness={1} roughness={0.12} />
                </mesh>
              )}
              <mesh position={[spec.x, FLOOR_TOP + 1.2, spec.cab.z0 + 0.02]}>
                <boxGeometry args={[cw, 2.4, 0.03]} />
                <primitive object={getMats().woodPanel} attach="material" />
              </mesh>
              {[-1, 1].map((s) => (
                <mesh key={s} position={[spec.x + (s * cw) / 2, FLOOR_TOP + 1.2, (spec.cab.z0 + spec.cab.z1) / 2]}>
                  <boxGeometry args={[0.03, 2.4, cd]} />
                  <primitive object={getMats().brushed} attach="material" />
                </mesh>
              ))}
              {/* car operating panel with illuminated floor buttons, handrail */}
              <mesh position={[spec.x + cw / 2 - 0.03, FLOOR_TOP + 1.2, spec.cab.z1 - 0.35]}>
                <boxGeometry args={[0.02, 0.6, 0.2]} />
                <meshStandardMaterial color="#1F2528" metalness={0.6} roughness={0.3} />
              </mesh>
              {Array.from({ length: Math.min(12, m.floors) }, (_, b) => (
                <mesh key={b} position={[spec.x + cw / 2 - 0.042, FLOOR_TOP + 1.0 + Math.floor(b / 2) * 0.07, spec.cab.z1 - 0.39 + (b % 2) * 0.08]}>
                  <boxGeometry args={[0.005, 0.035, 0.035]} />
                  <meshBasicMaterial color={b % 5 === 0 ? '#FFD27A' : '#CFE7FF'} toneMapped={false} />
                </mesh>
              ))}
              <mesh position={[spec.x, FLOOR_TOP + 0.95, spec.cab.z0 + 0.06]} rotation={[0, 0, Math.PI / 2]}>
                <cylinderGeometry args={[0.02, 0.02, cw - 0.3, 10]} />
                <primitive object={getMats().chrome} attach="material" />
              </mesh>
              {[-1, 1].map((s) => (
                <mesh key={`hr${s}`} position={[spec.x + s * (cw / 2 - 0.06), FLOOR_TOP + 0.95, (spec.cab.z0 + spec.cab.z1) / 2 - 0.1]} rotation={[Math.PI / 2, 0, 0]}>
                  <cylinderGeometry args={[0.02, 0.02, cd - 0.6, 10]} />
                  <primitive object={getMats().chrome} attach="material" />
                </mesh>
              ))}
            </group>
            <ElevatorMirror m={m} spec={spec} floorWorldY={w.y} />
          </group>
        )
      })}
    </group>
  )
}

/** Room name plates beside every door and core signage — canvas textures on the walls (created per floor, disposed). */
function Signs({ m, w }: { m: BuildingModel; w: FloorWorld }) {
  const plates = useMemo(() => {
    const { coreW, coreD } = m.fp
    const out: { key: string; tex: THREE.CanvasTexture; x: number; y: number; z: number; rot: number; h: number; aspect: number }[] = []
    for (const d of w.doors) {
      const r = m.rooms[m.roomIndex.get(d.roomId)!]
      // on the corridor face of the wall, just beyond the latch side of the door
      const x = d.hinge[0] + d.along[0] * (DOOR_W + 0.32) - d.inward[0] * 0.075
      const z = d.hinge[1] + d.along[1] * (DOOR_W + 0.32) - d.inward[1] * 0.075
      out.push({ key: d.roomId, tex: signTexture('room', r.name, r.label), x, y: w.y + 1.62, z, rot: Math.atan2(-d.inward[0], -d.inward[1]), h: 0.17, aspect: SIGN_ASPECT.room })
    }
    const lx = w.elevators.length ? w.elevators.reduce((a, e) => a + e.x, 0) / w.elevators.length : 0
    const core: [string, string, number, number, number][] = [
      ['lift', 'Liftlər', lx, coreD / 2 + 0.01, 0],
      ['wc', 'WC · Sanitar qovşaq', 0, -coreD / 2 - 0.01, Math.PI],
      ['st1', 'Pilləkən · Təxliyə', -coreW / 2 - 0.01, 0, -Math.PI / 2],
      ['st2', 'Pilləkən · Təxliyə', coreW / 2 + 0.01, 0, Math.PI / 2],
    ]
    for (const [key, text, x, z, rot] of core) out.push({ key, tex: signTexture('core', text), x, y: w.y + 2.62, z, rot, h: 0.2, aspect: SIGN_ASPECT.core })
    return out
  }, [m, w])
  useEffect(() => () => plates.forEach((p) => p.tex.dispose()), [plates])
  return (
    <group>
      {plates.map((p) => (
        <mesh key={p.key} position={[p.x, p.y, p.z]} rotation={[0, p.rot, 0]}>
          <planeGeometry args={[p.h * p.aspect, p.h]} />
          <meshBasicMaterial map={p.tex} toneMapped={false} />
        </mesh>
      ))}
    </group>
  )
}

// ---------------------------------------------------------------- the visitor (rigged human, skeletal animation)
function PlayerAvatar({ visible }: { visible: boolean }) {
  const rig = useRig()
  const pose = useMemo<Pose>(() => ({ x: 0, y: 0, z: 0, rot: 0, gait: 'idle', speed: 0, visible: false }), [])
  const facing = useRef<number | null>(null)
  const last = useRef<[number, number]>([0, 0])
  useFrame((_, dt) => {
    const p = ex.player
    // start facing where the visitor looks (back to the camera)
    if (facing.current === null) {
      facing.current = Math.atan2(-Math.sin(p.yaw), -Math.cos(p.yaw))
      pose.rot = facing.current
    }
    // after a teleport (navigation to a device, reset position) the visitor faces the view direction again
    if (Math.hypot(p.x - last.current[0], p.z - last.current[1]) > 1.5) {
      facing.current = Math.atan2(-Math.sin(p.yaw), -Math.cos(p.yaw))
      pose.rot = facing.current
    }
    last.current[0] = p.x
    last.current[1] = p.z
    pose.visible = visible && !p.camNear
    pose.x = p.x
    pose.y = p.y + FLOOR_TOP
    pose.z = p.z
    if (p.speed > 0.15) facing.current = Math.atan2(p.vx, p.vz)
    pose.rot = THREE.MathUtils.lerp(pose.rot, nearestAngle(pose.rot, facing.current), 1 - Math.exp(-12 * dt))
    pose.speed = p.speed
    pose.gait = p.speed > 2.4 ? 'run' : p.speed > 0.15 ? 'walk' : 'idle'
  })
  return <Human rig={rig} pose={pose} variant={0} height={1.74} />
}
function nearestAngle(from: number, to: number) {
  let d = to - from
  while (d > Math.PI) d -= 2 * Math.PI
  while (d < -Math.PI) d += 2 * Math.PI
  return from + d
}

// ---------------------------------------------------------------- input, movement, camera, interaction
const keys = new Set<string>()

function Controller({ m }: { m: BuildingModel }) {
  const { camera, gl } = useThree()
  const camMode = useExplore((u) => u.camMode)
  const camPos = useRef(new THREE.Vector3())
  const first = useRef(true)
  const scan = useRef(1)

  useEffect(() => {
    const el = gl.domElement
    const down = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return
      const k = e.key.toLowerCase()
      if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'shift', ' '].includes(k)) e.preventDefault()
      keys.add(k)
      if (k === 'e' && !e.repeat) interact()
      if (k === 'c' && !e.repeat) toggleCam()
      if (k === 'h' && !e.repeat) setUi({ help: !getUi().help })
      if (k === 'escape' && !e.repeat) {
        // Esc: close a panel first; otherwise leave the walk (a pointer lock is released by the browser itself)
        if (getUi().panel) setUi({ panel: null })
        else if (!document.pointerLockElement) exitExplore()
      }
    }
    const up = (e: KeyboardEvent) => keys.delete(e.key.toLowerCase())
    const blur = () => keys.clear()
    const click = (e: MouseEvent) => {
      if (getUi().panel || (e as PointerEvent).pointerType === 'touch') return
      if (document.pointerLockElement === el && getUi().prompt) {
        interact()
        return
      }
      if (!document.pointerLockElement && matchMedia('(pointer: fine)').matches) el.requestPointerLock?.()
    }
    const lock = () => setUi({ locked: document.pointerLockElement === el })
    let dragging = false
    const md = (e: PointerEvent) => {
      if (e.pointerType === 'mouse' && !document.pointerLockElement) dragging = true
    }
    const mu = () => (dragging = false)
    const mm = (e: MouseEvent) => {
      if (document.pointerLockElement === el || dragging) {
        input.lookX += e.movementX
        input.lookY += e.movementY
      }
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', blur)
    el.addEventListener('click', click)
    // mouse wheel: third-person camera distance (1.8–6 m)
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      ex.player.camDist = Math.max(1.8, Math.min(6, ex.player.camDist * (e.deltaY > 0 ? 1.1 : 0.9)))
    }
    el.addEventListener('wheel', wheel, { passive: false })
    el.addEventListener('pointerdown', md)
    window.addEventListener('pointerup', mu)
    window.addEventListener('mousemove', mm)
    document.addEventListener('pointerlockchange', lock)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', blur)
      el.removeEventListener('click', click)
      el.removeEventListener('wheel', wheel)
      el.removeEventListener('pointerdown', md)
      window.removeEventListener('pointerup', mu)
      window.removeEventListener('mousemove', mm)
      document.removeEventListener('pointerlockchange', lock)
      keys.clear()
    }
  }, [gl])

  useFrame((_, rawDt) => {
    const dt = Math.min(rawDt, 0.05)
    const w = ex.world
    if (!w) return
    const p = ex.player
    // look
    p.yaw -= input.lookX * 0.0024
    p.pitch = Math.max(-1.1, Math.min(0.85, p.pitch - input.lookY * 0.0024))
    input.lookX = 0
    input.lookY = 0
    // move (keyboard or virtual joystick), relative to the view direction
    const panel = !!getUi().panel
    let f = input.fwd
    let r = input.right
    if (!panel) {
      if (keys.has('w') || keys.has('arrowup')) f += 1
      if (keys.has('s') || keys.has('arrowdown')) f -= 1
      if (keys.has('d') || keys.has('arrowright')) r += 1
      if (keys.has('a') || keys.has('arrowleft')) r -= 1
    } else f = r = 0
    const len = Math.hypot(f, r)
    if (len > 1) {
      f /= len
      r /= len
    }
    const run = keys.has('shift') || input.run
    const vmax = run ? 3.6 : 1.55
    const fx = -Math.sin(p.yaw)
    const fz = -Math.cos(p.yaw)
    const rx = Math.cos(p.yaw)
    const rz = -Math.sin(p.yaw)
    const tvx = (fx * f + rx * r) * vmax
    const tvz = (fz * f + rz * r) * vmax
    const k = 1 - Math.exp(-10 * dt)
    p.vx += (tvx - p.vx) * k
    p.vz += (tvz - p.vz) * k
    const ox = p.x
    const oz = p.z
    // main entrance: automatic sliding doors open for the visitor (and close behind)
    const segs = [...doorSegments(w), ...elevatorSegments(w)]
    if (w.outdoor) {
      const [a, b] = w.outdoor.door
      const near = Math.abs(p.z - w.outdoor.z) < 2.6 && p.x > a - 1.2 && p.x < b + 1.2
      ex.entrance = THREE.MathUtils.damp(ex.entrance, near ? 1 : 0, 5, dt)
      if (ex.entrance < 0.8) segs.push({ ax: a, az: w.outdoor.z + 0.1, bx: b, bz: w.outdoor.z + 0.1 })
    }
    let [nx, nz] = resolve(p.x + p.vx * dt, p.z + p.vz * dt, RADIUS, w.statics, segs)
    if (w.outdoor) {
      const r = Math.hypot(nx, nz)
      if (r > w.outdoor.walkR) {
        nx *= w.outdoor.walkR / r
        nz *= w.outdoor.walkR / r
      }
    }
    p.x = nx
    p.z = nz
    const { W: FW, D: FD } = m.fp
    const outside = !!w.outdoor && (Math.abs(p.x) > FW / 2 + 0.1 || Math.abs(p.z) > FD / 2 + 0.1)
    if (outside !== getUi().outside) setUi({ outside })
    p.speed = Math.hypot(p.x - ox, p.z - oz) / Math.max(dt, 1e-4)
    // elevators: who is in which cab, ride along, arrive on a new floor
    const inCab = w.elevators.find((e) => p.x > e.cab.x0 && p.x < e.cab.x1 && p.z > e.cab.z0 && p.z < e.cab.z1)
    p.inCab = inCab ? inCab.id : null
    stepElevators(dt, (id) => {
      const s = w.elevators.find((e) => e.id === id)!
      return Math.abs(p.z - s.z) < 0.45 && Math.abs(p.x - s.x) < s.doorWidth / 2 + 0.1 && Math.abs(ex.elevators.find((x) => x.id === id)!.cab - w.floor) < 0.02
    })
    const ride = p.inCab ? ex.elevators.find((e) => e.id === p.inCab) : null
    if (ride) {
      p.y = floorY(m, ride.cab)
      const target = ride.queue[0]
      setUi({ elevatorMsg: ride.state === 'moving' && target !== undefined ? `${Math.round(ride.cab)}  ${target > ride.cab ? '▲' : '▼'}  ${target}-ə` : null })
      if (ride.state === 'opening' && Math.abs(ride.cab - Math.round(ride.cab)) < 0.02 && Math.round(ride.cab) !== w.floor) {
        const nw = worldOf(Math.round(ride.cab))
        ex.world = nw
        setUi({ floor: nw.floor })
        setLive({ floor: nw.floor })
      }
    } else {
      p.y = w.y
      if (getUi().elevatorMsg) setUi({ elevatorMsg: null })
    }
    // camera
    const head = _p.set(p.x, p.y + FLOOR_TOP + (camMode === 'first' ? EYE : 1.55), p.z)
    const cp = Math.cos(p.pitch)
    const dir = new THREE.Vector3(-Math.sin(p.yaw) * cp, Math.sin(p.pitch), -Math.cos(p.yaw) * cp)
    let goal: THREE.Vector3
    const cab = p.inCab ? w.elevators.find((e) => e.id === p.inCab) : null
    if (camMode === 'first') goal = head.clone()
    else if (cab) {
      // inside the cab: a short boom held INSIDE the cabin box (never through its walls, doors or ceiling)
      goal = head.clone().addScaledVector(dir, -1.15)
      goal.x = Math.max(cab.cab.x0 + 0.18, Math.min(cab.cab.x1 - 0.18, goal.x))
      goal.z = Math.max(cab.cab.z0 + 0.18, Math.min(cab.cab.z1 - 0.12, goal.z))
      goal.y = Math.min(goal.y + 0.35, p.y + FLOOR_TOP + 2.2)
      p.camNear = Math.hypot(goal.x - p.x, goal.z - p.z) < 0.45
    } else {
      const want = p.camDist
      const bx = -dir.x / (cp || 1)
      const bz = -dir.z / (cp || 1)
      const dist = Math.max(0.3, Math.min(want, rayDistance(p.x, p.z, bx, bz, want, w.statics) - 0.28))
      goal = head.clone().addScaledVector(dir, -dist)
      // slight shoulder offset to the right, kept inside the walls
      const sh = Math.min(0.35, Math.max(0, rayDistance(goal.x, goal.z, -bz, bx, 0.6, w.statics) - 0.2))
      goal.x += -bz * sh
      goal.z += bx * sh
      goal.y = getUi().outside ? goal.y + 0.55 : Math.min(goal.y + 0.55, p.y + ceilingH(m) - 0.2)
      p.camNear = dist < 1.15
    }
    if (camMode === 'first') p.camNear = true
    if (cab && camMode === 'first') {
      goal.x = Math.max(cab.cab.x0 + 0.15, Math.min(cab.cab.x1 - 0.15, goal.x))
      goal.z = Math.max(cab.cab.z0 + 0.15, Math.min(cab.cab.z1 - 0.1, goal.z))
    }
    if (first.current) {
      camPos.current.copy(goal)
      first.current = false
    }
    camPos.current.lerp(goal, camMode === 'first' ? 1 : 1 - Math.exp(-14 * dt))
    camera.position.copy(camPos.current)
    if (camMode === 'first') {
      camera.rotation.order = 'YXZ'
      camera.rotation.set(p.pitch, p.yaw, 0)
    } else camera.lookAt(head.x + dir.x * 3, head.y + dir.y * 3 - 0.1, head.z + dir.z * 3)
    // interaction prompt (throttled)
    scan.current += dt
    if (scan.current > 0.1) {
      scan.current = 0
      setUi({ prompt: findPrompt(m, w) })
      trackRoom()
    }
  })
  return null
}

function findPrompt(m: BuildingModel, w: FloorWorld): Prompt | null {
  const p = ex.player
  const fx = -Math.sin(p.yaw)
  const fz = -Math.cos(p.yaw)
  let best: { d: number; pr: Prompt } | null = null
  const consider = (x: number, z: number, maxD: number, pr: Prompt, needFacing = true) => {
    const dx = x - p.x
    const dz = z - p.z
    const d = Math.hypot(dx, dz)
    if (d > maxD) return
    if (needFacing && d > 0.4 && (dx * fx + dz * fz) / d < 0.15) return
    if (!best || d < best.d) best = { d, pr }
  }
  if (p.inCab) {
    const e = ex.elevators.find((x) => x.id === p.inCab)
    if (e && e.state !== 'moving') return { kind: 'panel', id: p.inCab, label: 'E — Mərtəbə seç' }
    return null
  }
  for (const d of w.doors) {
    const s = doorState(w.floor, d.roomId)
    const cx = d.hinge[0] + d.along[0] * (DOOR_W / 2)
    const cz = d.hinge[1] + d.along[1] * (DOOR_W / 2)
    consider(cx, cz, 1.5, { kind: 'door', id: d.roomId, label: s.open ? 'E — Qapını bağla' : 'E — Qapını aç' })
  }
  for (const t of w.thermostats) consider(t.pos[0], t.pos[1], 1.3, { kind: 'thermostat', id: t.roomId, label: 'E — İdarəetmə panelini aç' })
  const tw = live.twin
  for (const s of w.spots) {
    let label = ''
    if (s.kind === 'switch') {
      const ri = s.roomId ? m.roomIndex.get(s.roomId) : undefined
      const on = tw && ri !== undefined ? tw.opt.lights[ri] === 1 : false
      label = on ? 'E — İşığı söndür' : 'E — İşığı yandır'
    } else if (s.kind === 'blinds') label = 'E — Jalüzləri idarə et'
    else if (s.kind === 'pc') label = 'E — Kompüterləri idarə et'
    else if (s.kind === 'display') label = 'E — Təqdimat ekranını idarə et'
    else if (s.kind === 'bms') label = 'E — Binanın idarəetmə mərkəzini aç'
    else if (s.kind === 'outdoor') label = 'E — Xarici işıqlandırmanı idarə et'
    else if (s.kind === 'corridor') label = 'E — Dəhliz işıqlandırmasını idarə et'
    else label = 'E — Elektrik yükünü yoxla'
    consider(s.pos[0], s.pos[1], s.kind === 'bms' ? 1.8 : s.kind === 'blinds' ? 1.6 : 1.35, { kind: 'device', id: s.deviceId, label, spot: s.kind })
  }
  for (const e of w.elevators) {
    const st = ex.elevators.find((x) => x.id === e.id)
    const here = st && Math.abs(st.cab - w.floor) < 0.02 && (st.state === 'open' || st.state === 'opening')
    if (!here) consider(e.x, e.z, 1.7, { kind: 'call', id: e.id, label: st?.queue.includes(w.floor) ? 'Lift gəlir…' : 'E — Lifti çağır' }, false)
  }
  for (const eq of m.equipment) {
    if (eq.floor !== w.floor || eq.type === 'chiller' || eq.type === 'boiler') continue
    const [x, , z] = equipmentPosition(m, eq)
    consider(x, z, 2.2, { kind: 'equipment', id: eq.id, label: `E — Avadanlığı yoxla (${eq.id})` })
  }
  return (best as { d: number; pr: Prompt } | null)?.pr ?? null
}

/** The single interaction entry point (keyboard E and the touch button). */
export function interact() {
  const pr = getUi().prompt
  const w = ex.world
  if (!pr || !w) return
  if (pr.kind === 'door') {
    const s = doorState(w.floor, pr.id)
    // never close a door on the visitor standing in its swing
    const d = w.doors.find((x) => x.roomId === pr.id)!
    const cx = d.hinge[0] + (d.along[0] + d.inward[0]) * (DOOR_W / 2)
    const cz = d.hinge[1] + (d.along[1] + d.inward[1]) * (DOOR_W / 2)
    if (s.open && Math.hypot(ex.player.x - cx, ex.player.z - cz) < 0.75) return
    s.open = !s.open
    setUi({ prompt: { ...pr, label: s.open ? 'E — Qapını bağla' : 'E — Qapını aç' } })
  } else if (pr.kind === 'thermostat') {
    if (document.pointerLockElement) document.exitPointerLock()
    setUi({ panel: { type: 'thermostat', roomId: pr.id } })
    setLive({ room: pr.id, equipment: null })
  } else if (pr.kind === 'call') callElevator(pr.id, w.floor)
  else if (pr.kind === 'panel') {
    if (document.pointerLockElement) document.exitPointerLock()
    setUi({ panel: { type: 'elevator', id: pr.id } })
  } else if (pr.kind === 'equipment') {
    if (document.pointerLockElement) document.exitPointerLock()
    setUi({ panel: { type: 'device', id: pr.id } })
  } else if (pr.kind === 'device') {
    if (pr.spot === 'switch') {
      // a wall switch acts at once (Sims-like); the result goes through the same validated dispatcher
      const ri = live.model?.roomIndex.get(pr.id.slice(3))
      const on = ri !== undefined && live.twin ? live.twin.opt.lights[ri] === 1 : false
      const r = controlDevice({ deviceId: pr.id, action: on ? 'turn_off' : 'turn_on', source: 'virtual_interaction' })
      toast(r.ok ? `${getDevice(live.model!, pr.id)?.name ?? pr.id}: ${on ? 'söndürüldü' : 'yandırıldı'} · enerji yükü yeniləndi` : r.message)
      return
    }
    if (document.pointerLockElement) document.exitPointerLock()
    if (pr.spot === 'bms') setUi({ panel: { type: 'center' } })
    else if (pr.spot === 'outdoor') setUi({ panel: { type: 'devices', category: 'outdoor_lighting' } })
    else setUi({ panel: { type: 'device', id: pr.id } })
  }
}

// ---------------------------------------------------------------- scene
function World({ m }: { m: BuildingModel }) {
  const floor = useExplore((u) => u.floor)
  const camMode = useExplore((u) => u.camMode)
  const overlay = useExplore((u) => u.overlay)
  const w = useMemo(() => worldOf(floor), [floor])
  const plan = useMemo(() => floorPlan(m, w), [m, w])
  const vis = useMemo(() => ({ viewMode: 'floor' as const, floor }), [floor])
  return (
    <>
      <Lights plan={plan} />
      <Architecture m={m} w={w} overlayOpacity={overlay} />
      <Parts parts={plan.parts} />
      <Screens plan={plan} />
      <CeilingLights plan={plan} />
      <StatusLeds m={m} plan={plan} />
      <Doors w={w} />
      <Thermostats m={m} w={w} />
      <DeviceObjects m={m} w={w} />
      <Elevators m={m} w={w} />
      {/* the rest of the tower above the current floor (seen from the campus / through the glass) */}
      <BuildingShell m={m} vis={{ viewMode: 'exterior', floor: null }} onFloor={() => undefined} fromFloor={floor + 1} />
      <Signs m={m} w={w} />
      <EquipmentLayer m={m} vis={vis} active={false} selected={null} onSelect={(id) => setLive({ equipment: id, room: null })} />
      <Suspense fallback={null}>
        {w.lobby && <Lobby m={m} w={w} />}
        <Humans m={m} w={w} visible={camMode === 'third'} />
      </Suspense>
    </>
  )
}

function Humans({ m, w, visible }: { m: BuildingModel; w: FloorWorld; visible: boolean }) {
  const rig = useRig()
  return (
    <>
      <PlayerAvatar visible={visible} />
      <People m={m} w={w} rig={rig} />
    </>
  )
}

export default function ExploreScene({ m, paused }: { m: BuildingModel; paused: boolean }) {
  const extent = Math.max(m.fp.W, m.fp.D, m.floors * m.cfg.floor_height_m) * 0.9 + 10
  return (
    <Canvas
      frameloop={paused ? 'never' : 'always'}
      shadows="percentage"
      dpr={[1, 1.75]}
      gl={{ antialias: true, powerPreference: 'high-performance' }}
      camera={{ fov: 65, near: 0.05, far: 1500 }}
      aria-label="Binada canlı gəzinti"
    >
      <RenderSettings />
      <Atmosphere extent={extent} skyOnly />
      <Landscape m={m} />
      <World m={m} />
      {!paused && <Controller m={m} />}
    </Canvas>
  )
}
