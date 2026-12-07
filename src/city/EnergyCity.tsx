import { Suspense, useCallback, useEffect, useRef, type DragEvent } from 'react'
import * as THREE from 'three'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { OrbitControls, AdaptiveDpr } from '@react-three/drei'
import { EffectComposer, Bloom, Vignette } from '@react-three/postprocessing'
import type { BloomEffect } from 'postprocessing'
import { BUILDINGS } from './cityLayout'
import { Ground } from './Ground'
import { Building } from './Building'
import { Windows } from './Windows'
import { IntelligenceCenter } from './IntelligenceCenter'
import { Trees } from './Trees'
import { Pedestrians, Cyclists } from './People'
import { Vehicles } from './Vehicles'
import { StreetLights } from './StreetLights'
import { PowerGrid } from './PowerGrid'
import { EnergyFlow } from './EnergyFlow'
import { ScanWave, UploadParticles } from './SequenceEffects'
import { Atmosphere, CameraRig, DragBridge, SceneDriver, ScreenAnchors } from './SceneDriver'
import { cityApi, fx } from './fx'
import { getState, setState, useApp } from './cityState'

function PostFX() {
  const bloom = useRef<BloomEffect>(null)
  useFrame(() => {
    if (bloom.current) bloom.current.intensity = 0.35 + fx.night * 0.9 + fx.core * 0.25
  })
  return (
    <EffectComposer multisampling={4}>
      <Bloom ref={bloom} mipmapBlur intensity={0.4} luminanceThreshold={1} luminanceSmoothing={0.25} radius={0.7} />
      <Vignette eskil={false} offset={0.25} darkness={0.35} />
    </EffectComposer>
  )
}

/** While the backend analysis runs, the scene is capped at ~24 fps so the browser does not compete with the
 *  CPU-bound analysis (important on machines without a discrete GPU). */
function FrameLimiter({ fps }: { fps: number }) {
  const invalidate = useThree((s) => s.invalidate)
  useEffect(() => {
    const t = window.setInterval(() => invalidate(), 1000 / fps)
    return () => window.clearInterval(t)
  }, [fps, invalidate])
  return null
}

export interface EnergyCityProps {
  children?: React.ReactNode
  onActivateCenter: () => void
  onFileDropped: (file: File) => void
  onDropMiss: () => void
}

export function EnergyCity({ onActivateCenter, onFileDropped, onDropMiss, children }: EnergyCityProps) {
  const proxy = useRef<THREE.Mesh>(null)
  const seq = useApp((s) => s.sequence)
  const lowPower = seq === 'ingest' || seq === 'core'

  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files')

  const onDragOver = useCallback((e: DragEvent<HTMLDivElement>) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    const onTarget = cityApi.hitCenter(e.clientX, e.clientY)
    e.dataTransfer.dropEffect = onTarget ? 'copy' : 'none'
    const next = onTarget ? 'target' : 'canvas'
    if (getState().dragState !== next) setState({ dragState: next })
  }, [])

  const onDragLeave = useCallback((e: DragEvent<HTMLDivElement>) => {
    const rel = e.relatedTarget as Node | null
    if (rel && (e.currentTarget as HTMLElement).contains(rel)) return
    setState({ dragState: 'none' })
  }, [])

  const onDrop = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      const onTarget = cityApi.hitCenter(e.clientX, e.clientY)
      setState({ dragState: 'none' })
      const file = e.dataTransfer.files?.[0]
      if (!file) return
      if (!onTarget) {
        onDropMiss()
        return
      }
      const pt = cityApi.groundPoint(e.clientX, e.clientY)
      fx.ingestOrigin.set(pt ? pt.x * 0.5 : 6, 9, pt ? pt.z * 0.5 : 6)
      onFileDropped(file)
    },
    [onFileDropped, onDropMiss],
  )

  return (
    <div className="absolute inset-0" onDragOver={onDragOver} onDragEnter={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
      <Canvas
        shadows="soft"
        dpr={lowPower ? 1 : [1, 1.75]}
        frameloop={lowPower ? 'demand' : 'always'}
        camera={{ fov: 30, near: 0.5, far: 400, position: [70, 64, 54] }}
        gl={{ antialias: false, powerPreference: 'high-performance', toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 1.05 }}
        onPointerMissed={() => setState({ selectedBuilding: null })}
        aria-label="İnteraktiv 3D enerji şəhəri"
      >
        <Suspense fallback={null}>
          <SceneDriver />
          <Atmosphere />
          <Ground />
          {BUILDINGS.map((b) => (
            <Building key={b.id} def={b} />
          ))}
          <Windows />
          <IntelligenceCenter proxyRef={proxy} onActivate={onActivateCenter} />
          <Trees />
          <StreetLights />
          <PowerGrid />
          <Vehicles />
          <Pedestrians />
          <Cyclists />
          <EnergyFlow />
          <UploadParticles />
          <ScanWave />
          <DragBridge proxy={proxy} />
          <CameraRig />
          <ScreenAnchors />
          <OrbitControls
            makeDefault
            enableDamping
            dampingFactor={0.08}
            minDistance={18}
            maxDistance={150}
            minPolarAngle={0.25}
            maxPolarAngle={1.25}
            autoRotateSpeed={0.35}
            target={[0, 1.5, 0]}
            enablePan
            screenSpacePanning={false}
          />
          {!lowPower && <PostFX />}
          {lowPower && <FrameLimiter fps={24} />}
          <AdaptiveDpr pixelated={false} />
        </Suspense>
      </Canvas>
      {/* DOM overlays pinned to 3D points */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">{children}</div>
    </div>
  )
}
