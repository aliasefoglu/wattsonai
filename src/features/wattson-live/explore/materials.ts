import * as THREE from 'three'

/**
 * Shared PBR materials of the walk-through. Textures: ambientCG (CC0), downsized and stored in public/live/tex
 * (see public/live/ASSETS.md). Architectural surfaces use WORLD-space UVs (box projection in the shader), so the
 * same material tiles correctly over instanced walls and floors of any size — no stretching.
 */

const BASE = `${import.meta.env.BASE_URL}live/tex/`
const loader = new THREE.TextureLoader()
const cache = new Map<string, THREE.Texture>()

function tex(name: string, kind: 'c' | 'n' | 'r') {
  const key = `${name}_${kind}`
  let t = cache.get(key)
  if (!t) {
    t = loader.load(`${BASE}${key}.jpg`)
    t.wrapS = t.wrapT = THREE.RepeatWrapping
    t.anisotropy = 8
    if (kind === 'c') t.colorSpace = THREE.SRGBColorSpace
    cache.set(key, t)
  }
  return t
}

/** Replace the mesh UVs by world-space box-projected UVs (metres × scale). Works with instancing. */
export function worldUV<M extends THREE.MeshStandardMaterial>(mat: M, scale: number): M {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uWorldUV = { value: scale }
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uWorldUV;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        mat4 wuvM = modelMatrix;
        #ifdef USE_INSTANCING
          wuvM = modelMatrix * instanceMatrix;
        #endif
        vec3 wuvP = (wuvM * vec4(transformed, 1.0)).xyz;
        vec3 wuvN = abs(normalize(mat3(wuvM) * objectNormal));
        vec2 wuv = wuvN.y > 0.5 ? wuvP.xz : (wuvN.x > 0.5 ? wuvP.zy : wuvP.xy);
        wuv *= uWorldUV;
        #ifdef USE_MAP
          vMapUv = wuv;
        #endif
        #ifdef USE_NORMALMAP
          vNormalMapUv = wuv;
        #endif
        #ifdef USE_ROUGHNESSMAP
          vRoughnessMapUv = wuv;
        #endif`,
      )
  }
  mat.customProgramCacheKey = () => `wuv${scale}`
  return mat
}

interface Spec {
  tex?: string
  color?: string
  roughness?: number
  metalness?: number
  normal?: number
  /** world UV scale (1 / metres per texture tile); omit for mesh UVs */
  world?: number
  envMapIntensity?: number
}

function make(s: Spec) {
  const m = new THREE.MeshStandardMaterial({
    color: s.color ?? '#ffffff',
    roughness: s.roughness ?? 0.8,
    metalness: s.metalness ?? 0,
    envMapIntensity: s.envMapIntensity ?? 1,
  })
  if (s.tex) {
    m.map = tex(s.tex, 'c')
    m.normalMap = tex(s.tex, 'n')
    m.normalScale.setScalar(s.normal ?? 0.6)
    m.roughnessMap = tex(s.tex, 'r')
  }
  return s.world ? worldUV(m, s.world) : m
}

/** Procedural lawn texture (canvas noise; no downloaded asset). */
function grassMaterial() {
  const c = document.createElement('canvas')
  c.width = c.height = 256
  const g = c.getContext('2d')!
  g.fillStyle = '#6F8F55'
  g.fillRect(0, 0, 256, 256)
  let seed = 7
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
  for (let k = 0; k < 9000; k++) {
    const v = rnd()
    g.fillStyle = v < 0.33 ? '#5E7E47' : v < 0.66 ? '#7FA063' : '#8AAE6B'
    g.fillRect(rnd() * 256, rnd() * 256, 1 + rnd() * 2, 2 + rnd() * 3)
  }
  const t = new THREE.CanvasTexture(c)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 8
  const m = new THREE.MeshStandardMaterial({ map: t, roughness: 1 })
  return worldUV(m, 1 / 2.5)
}

let mats: ReturnType<typeof build> | null = null
function build() {
  return {
    // floors
    lobbyFloor: make({ tex: 'Marble012', color: '#F2EEE6', roughness: 0.32, world: 1 / 2.2, normal: 0.25, envMapIntensity: 1.2 }),
    corridorFloor: make({ tex: 'Marble012', color: '#E2DDD3', roughness: 0.42, world: 1 / 1.4, normal: 0.25 }),
    carpet: make({ tex: 'Carpet016', color: '#9EA3A6', roughness: 1, world: 1 / 1.2, normal: 0.8 }),
    woodFloor: make({ tex: 'WoodFloor051', color: '#E8DDD0', roughness: 0.6, world: 1 / 2.0, normal: 0.5 }),
    concrete: make({ tex: 'Concrete034', color: '#C9C9C4', roughness: 0.85, world: 1 / 2.5, normal: 0.6 }),
    tiles: make({ tex: 'Tiles074', color: '#FFFFFF', roughness: 0.45, world: 1 / 2.0, normal: 0.3 }),
    // walls & ceilings
    plaster: make({ tex: 'PaintedPlaster017', color: '#F5F2EC', roughness: 0.92, world: 1 / 2.5, normal: 0.35 }),
    coreWall: make({ tex: 'PaintedPlaster017', color: '#E3DDD2', roughness: 0.9, world: 1 / 2.5, normal: 0.35 }),
    ceiling: Object.assign(make({ tex: 'OfficeCeiling005', color: '#F7F6F2', roughness: 0.95, world: 1 / 1.2, normal: 0.5 }), { map: null }),
    woodPanel: make({ tex: 'Wood049', color: '#8A6448', roughness: 0.55, world: 1 / 1.8, normal: 0.4 }),
    darkWood: make({ tex: 'Wood049', color: '#5A3E2C', roughness: 0.5, world: 1 / 1.8, normal: 0.4 }),
    doorWood: make({ tex: 'Wood049', color: '#B8977A', roughness: 0.72, world: 1 / 0.9, normal: 0.2 }),
    stone: make({ tex: 'Marble012', color: '#D9D3C8', roughness: 0.4, world: 1 / 1.6, normal: 0.2 }),
    // metals, glass, upholstery
    brushed: make({ tex: 'Metal009', color: '#D5DADC', roughness: 0.38, metalness: 0.75, world: 1 / 0.8, normal: 0.2 }),
    darkMetal: make({ color: '#2C3236', roughness: 0.4, metalness: 0.8 }),
    aluminium: make({ color: '#3B4246', roughness: 0.35, metalness: 0.9 }),
    chrome: make({ color: '#D7DBDD', roughness: 0.12, metalness: 1 }),
    leather: make({ tex: 'Leather037', color: '#4A3A32', roughness: 0.55, world: 1 / 0.6, normal: 0.5 }),
    fabric: make({ tex: 'Fabric026', color: '#5E6B73', roughness: 1, world: 1 / 0.5, normal: 0.6 }),
    fabricWarm: make({ tex: 'Fabric026', color: '#B9AC98', roughness: 1, world: 1 / 0.5, normal: 0.6 }),
    deskTop: make({ tex: 'Wood049', color: '#E2CDB2', roughness: 0.5, world: 1 / 1.6, normal: 0.25 }),
    whiteLaminate: make({ color: '#F3F2EE', roughness: 0.55 }),
    plastic: make({ color: '#25292B', roughness: 0.5 }),
    pot: make({ color: '#D8D2C6', roughness: 0.7 }),
    soil: make({ color: '#3B2F26', roughness: 1 }),
    leaf: new THREE.MeshStandardMaterial({ color: '#3E6E45', roughness: 0.45, side: THREE.DoubleSide }),
    glass: new THREE.MeshPhysicalMaterial({ color: '#CFE2E3', roughness: 0.05, metalness: 0, transmission: 0, transparent: true, opacity: 0.3, envMapIntensity: 1.6, depthWrite: false }),
    frosted: new THREE.MeshStandardMaterial({ color: '#F4F6F5', roughness: 0.6, transparent: true, opacity: 0.75, depthWrite: false }),
    facadeGlass: new THREE.MeshPhysicalMaterial({ color: '#C9DCE0', roughness: 0.02, metalness: 0.05, transparent: true, opacity: 0.14, envMapIntensity: 1.6, depthWrite: false }),
    industrial: make({ color: '#A9B0AD', roughness: 0.6, metalness: 0.5 }),
    duct: make({ tex: 'Metal009', color: '#B4BABC', roughness: 0.45, metalness: 0.9, world: 1 / 1.2, normal: 0.15 }),
    pipeBlue: make({ color: '#3F6E9B', roughness: 0.45, metalness: 0.3 }),
    pipeRed: make({ color: '#A04A3A', roughness: 0.45, metalness: 0.3 }),
    cabinetGray: make({ color: '#C3C8C6', roughness: 0.5, metalness: 0.4 }),
    // site
    paving: make({ tex: 'Concrete034', color: '#E2DED5', roughness: 0.75, world: 1 / 3, normal: 0.5 }),
    granite: make({ tex: 'Marble012', color: '#8E918F', roughness: 0.45, world: 1 / 2, normal: 0.3 }),
    asphalt: make({ tex: 'Concrete034', color: '#4B5053', roughness: 0.92, world: 1 / 4, normal: 0.8 }),
    gravel: make({ tex: 'Concrete034', color: '#C7C0B2', roughness: 1, world: 1 / 0.8, normal: 1.2 }),
    grass: grassMaterial(),
    graphite: make({ color: '#2B3033', roughness: 0.35, metalness: 0.8 }),
    water: new THREE.MeshPhysicalMaterial({ color: '#3E6F7E', roughness: 0.04, metalness: 0.1, clearcoat: 1, envMapIntensity: 1.6, transparent: true, opacity: 0.9 }),
  }
}

export type Mats = ReturnType<typeof build>
export function getMats(): Mats {
  if (!mats) mats = build()
  return mats
}
