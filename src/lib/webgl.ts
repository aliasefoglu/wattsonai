/** True when the browser can create a WebGL context (checked once; the probe context is released immediately). */
let cached: boolean | null = null

export function webglAvailable(): boolean {
  if (cached !== null) return cached
  try {
    if (typeof window === 'undefined' || typeof document === 'undefined') return (cached = false)
    const c = document.createElement('canvas')
    const gl = (c.getContext('webgl2') || c.getContext('webgl') || c.getContext('experimental-webgl')) as WebGLRenderingContext | null
    cached = !!gl
    ;(gl as WebGLRenderingContext | null)?.getExtension('WEBGL_lose_context')?.loseContext()
  } catch {
    cached = false
  }
  return cached
}
