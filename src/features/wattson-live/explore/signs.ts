import * as THREE from 'three'

/**
 * Wall signage drawn into canvas textures (no DOM overlays, no font downloads): crisp, depth-correct, and safe to
 * create / dispose when the visitor changes floor.
 */
export type SignStyle = 'room' | 'core' | 'display'

const STYLE: Record<SignStyle, { w: number; h: number; bg: string; fg: string; sub: string }> = {
  room: { w: 512, h: 192, bg: '#FFFFFF', fg: '#142E24', sub: '#65736B' },
  core: { w: 512, h: 128, bg: '#176B49', fg: '#FFFFFF', sub: '#D7EBDF' },
  display: { w: 256, h: 96, bg: '#142E24', fg: '#9FE0BE', sub: '#9FE0BE' },
}

const FONT = '"Hanken Grotesk Variable", "Segoe UI", system-ui, sans-serif'

export function drawSign(canvas: HTMLCanvasElement, style: SignStyle, title: string, sub = '') {
  const s = STYLE[style]
  canvas.width = s.w
  canvas.height = s.h
  const g = canvas.getContext('2d')!
  g.clearRect(0, 0, s.w, s.h)
  g.fillStyle = s.bg
  const r = style === 'display' ? 10 : 22
  g.beginPath()
  g.roundRect(0, 0, s.w, s.h, r)
  g.fill()
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  if (style === 'display') {
    g.fillStyle = s.fg
    g.font = `600 60px ui-monospace, Consolas, monospace`
    g.fillText(title, s.w / 2, s.h / 2 + 3)
    return
  }
  g.fillStyle = s.fg
  g.font = `650 ${style === 'room' ? 70 : 58}px ${FONT}`
  g.fillText(title, s.w / 2, sub ? s.h * 0.4 : s.h / 2)
  if (sub) {
    g.fillStyle = s.sub
    g.font = `500 ${style === 'room' ? 40 : 32}px ${FONT}`
    g.fillText(sub, s.w / 2, s.h * 0.76)
  }
}

export function signTexture(style: SignStyle, title: string, sub = ''): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  drawSign(c, style, title, sub)
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 4
  return t
}

export const SIGN_ASPECT: Record<SignStyle, number> = { room: 512 / 192, core: 512 / 128, display: 256 / 96 }
