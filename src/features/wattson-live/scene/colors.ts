import * as THREE from 'three'
import type { Engine, Twin } from '../simulation/engine'
import type { LayerId } from '../simulation/scenarios'

export const STATUS_COLORS = {
  normal: '#43A578',
  waste: '#DC4545',
  warning: '#D89A38',
  reserved: '#4388CE',
  standby: '#A1ABA5',
  maintenance: '#C47B37',
}

const C = {
  normal: new THREE.Color(STATUS_COLORS.normal),
  waste: new THREE.Color(STATUS_COLORS.waste),
  warning: new THREE.Color(STATUS_COLORS.warning),
  reserved: new THREE.Color(STATUS_COLORS.reserved),
  standby: new THREE.Color(STATUS_COLORS.standby),
  maint: new THREE.Color(STATUS_COLORS.maintenance),
  neutral: new THREE.Color('#E9EDE9'),
  neutralDark: new THREE.Color('#93A6A6'),
  warm: new THREE.Color('#F6E6BE'),
  cold: new THREE.Color('#4388CE'),
  hot: new THREE.Color('#DC4545'),
  ok: new THREE.Color('#CFE7D8'),
  tech: new THREE.Color('#D5DAD6'),
  lit: new THREE.Color('#FBF6EA'),
}

export interface RoomColorCtx {
  layer: LayerId
  exterior: boolean
  affected: Set<number>
  proposed: Set<number>
  reservedSoon: Set<number>
  pulse: number
}

/**
 * The colour of a room is derived ONLY from the simulated state (never from a click): e.g. in the AI-decision layer a
 * room is green only when it currently has no waste and its occupants are within the comfort band.
 */
export function roomColor(out: THREE.Color, tw: Twin, e: Engine, i: number, x: RoomColorCtx): THREE.Color {
  const r = tw.m.rooms[i]
  const occ = tw.occ[i]
  const tech = r.type === 'technical'
  switch (x.layer) {
    case 'temperature': {
      if (tech) return out.copy(C.tech)
      const T = e.T[i]
      const lo = e.heatSp[i]
      const hi = e.coolSp[i]
      if (T > hi) return out.copy(C.ok).lerp(C.hot, Math.min(1, (T - hi) / 3))
      if (T < lo) return out.copy(C.ok).lerp(C.cold, Math.min(1, (lo - T) / 3))
      return out.copy(C.ok)
    }
    case 'energy': {
      if (e.waste[i] > 0.05) return out.copy(C.warning).lerp(C.waste, Math.min(1, e.waste[i] / Math.max(0.4, r.areaM2 * 0.02)))
      const load = e.lightKw[i] + e.hvacKw[i] + e.fanKw[i]
      if (load < 0.05) return out.copy(x.exterior ? C.neutralDark : C.neutral)
      return out.copy(C.neutral).lerp(C.normal, Math.min(0.85, 0.25 + load / Math.max(0.5, r.areaM2 * 0.03)))
    }
    case 'occupancy': {
      if (occ > 0) return out.copy(C.ok).lerp(C.normal, Math.min(1, 0.35 + occ / Math.max(1, r.capacity)))
      if (x.reservedSoon.has(i)) return out.copy(C.reserved)
      return out.copy(x.exterior ? C.neutralDark : C.neutral)
    }
    case 'decisions': {
      if (x.affected.has(i)) {
        const bad = e.waste[i] > 0.05 || e.comfort[i] === 0
        return out.copy(bad ? C.waste : C.normal).lerp(C.neutral, 0.15 * (1 - x.pulse))
      }
      if (x.proposed.has(i)) return out.copy(C.warning)
      return out.copy(x.exterior ? C.neutralDark : C.neutral)
    }
    case 'equipment':
      return out.copy(x.exterior ? C.neutralDark : C.neutral)
    default: {
      // "Normal": what you would see — lit rooms glow warm, unlit rooms are dark glass
      if (x.exterior) return out.copy(e.lights[i] ? C.warm : C.neutralDark)
      if (tech) return out.copy(C.tech)
      return out.copy(e.lights[i] ? C.lit : C.neutral)
    }
  }
}

export const LEGENDS: Record<LayerId, { color: string; label: string }[]> = {
  normal: [
    { color: '#F6E6BE', label: 'İşıq yanır' },
    { color: '#93A6A6', label: 'İşıq sönülüdür' },
  ],
  temperature: [
    { color: '#4388CE', label: 'Hədəfdən soyuq' },
    { color: '#CFE7D8', label: 'Hədəf aralığında' },
    { color: '#DC4545', label: 'Hədəfdən isti' },
  ],
  energy: [
    { color: STATUS_COLORS.normal, label: 'Normal yük' },
    { color: STATUS_COLORS.waste, label: 'Artıq yük (boş otaq)' },
    { color: '#93A6A6', label: 'Yük yoxdur' },
  ],
  occupancy: [
    { color: STATUS_COLORS.normal, label: 'İnsan var' },
    { color: STATUS_COLORS.reserved, label: 'Tezliklə rezerv' },
    { color: '#E9EDE9', label: 'Boş' },
  ],
  equipment: [
    { color: STATUS_COLORS.normal, label: 'Normal' },
    { color: STATUS_COLORS.warning, label: 'Diqqət tələb edir' },
    { color: STATUS_COLORS.waste, label: 'Nasaz' },
    { color: STATUS_COLORS.standby, label: 'Söndürülüb' },
  ],
  decisions: [
    { color: STATUS_COLORS.warning, label: 'Təklif olunan qərar' },
    { color: STATUS_COLORS.normal, label: 'Qərardan sonra normal' },
    { color: STATUS_COLORS.waste, label: 'Problem davam edir' },
  ],
}

export const EQUIPMENT_STATUS_COLOR = ['#43A578', '#D89A38', '#DC4545', '#A1ABA5']
