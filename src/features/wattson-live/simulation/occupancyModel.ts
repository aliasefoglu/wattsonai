import type { BuildingModel } from './building'
import type { DayType } from './controlPolicy'
import { rand01, randn } from './rng'
import type { Reservation } from './types'

/**
 * Occupancy model (MODELLED, never sensor data). Each seated staff member gets a reproducible arrival / departure /
 * lunch time per day, so people arrive and leave gradually. Meeting rooms are occupied only by reservations (user
 * reservations plus a modelled meeting calendar); attendees arrive and leave over several minutes.
 * When a dataset is replayed, office occupancy is scaled so the building total equals the measured occupancy of that
 * hour (the room-level distribution stays modelled).
 */

interface DayPlan {
  arr: Int16Array // minute of day, -1 = absent
  dep: Int16Array
  lunch: Uint8Array
  meetings: Reservation[]
  duty: number
}

const MIN = 60000
export const dayStart = (ms: number) => Math.floor(ms / 86400000) * 86400000

export class OccupancyModel {
  private plans = new Map<string, DayPlan>()
  /** seat index → room index (offices only) */
  private seatRoom: Int32Array
  constructor(private model: BuildingModel, private seed: number) {
    const seats: number[] = []
    model.rooms.forEach((r, i) => {
      for (let k = 0; k < r.staff; k++) seats.push(i)
    })
    this.seatRoom = Int32Array.from(seats)
  }

  plan(dayMs: number, dayType: DayType): DayPlan {
    const key = `${dayMs}|${dayType}`
    let p = this.plans.get(key)
    if (p) return p
    const cfg = this.model.cfg
    const n = this.seatRoom.length
    const arr = new Int16Array(n).fill(-1)
    const dep = new Int16Array(n)
    const lunch = new Uint8Array(n)
    const attend = dayType === 'workday' || dayType === 'short' ? 0.88 : dayType === 'weekend' ? 0.015 : 0
    const endShift = dayType === 'short' ? -60 : 0
    for (let i = 0; i < n; i++) {
      if (rand01(this.seed, dayMs, 'att', i) >= attend) continue
      const a = cfg.work_start_hour * 60 - 12 + randn(this.seed, dayMs, 'arr', i) * 22
      const late = rand01(this.seed, dayMs, 'late', i) < 0.1 ? 60 + 90 * rand01(this.seed, dayMs, 'lt', i) : 0
      const d = cfg.work_end_hour * 60 + endShift - 5 + randn(this.seed, dayMs, 'dep', i) * 28 + late
      arr[i] = Math.max(0, Math.round(dayType === 'weekend' ? a + 90 : a))
      dep[i] = Math.min(1439, Math.round(dayType === 'weekend' ? arr[i] + 240 : d))
      lunch[i] = rand01(this.seed, dayMs, 'lunch', i) < 0.35 ? 1 : 0
    }
    const meetings: Reservation[] = []
    if (dayType === 'workday' || dayType === 'short') {
      this.model.rooms.forEach((r) => {
        if (r.type !== 'meeting' || r.capacity <= 0) return
        const k = Math.floor(rand01(this.seed, dayMs, 'mk', r.id) * 3)
        const used: number[] = []
        for (let j = 0; j < k; j++) {
          const slot = 9 * 2 + Math.floor(rand01(this.seed, dayMs, 'ms', r.id, j) * 16) // 09:00..16:30
          const dur = rand01(this.seed, dayMs, 'md', r.id, j) < 0.5 ? 2 : 3 // 60 / 90 min
          if (used.some((u) => Math.abs(u - slot) < 4)) continue
          used.push(slot)
          const s = dayMs + slot * 30 * MIN
          meetings.push({
            id: `cal-${r.id}-${dayMs}-${j}`, roomId: r.id, startTime: s, endTime: s + dur * 30 * MIN,
            expectedPeople: Math.max(2, Math.round(r.capacity * (0.35 + 0.5 * rand01(this.seed, dayMs, 'mp', r.id, j)))),
            title: 'Təqvim üzrə iclas (model)',
          })
        }
      })
    }
    const duty = cfg.duty_staff_min + Math.floor(rand01(this.seed, dayMs, 'duty') * (cfg.duty_staff_max - cfg.duty_staff_min + 1))
    p = { arr, dep, lunch, meetings, duty }
    if (this.plans.size > 8) this.plans.clear()
    this.plans.set(key, p)
    return p
  }

  /**
   * Room occupancy at `ms` into `out` (people per room). Returns the building total.
   * measuredTotal: the dataset's building occupancy of this hour (replay) — offices are scaled to match it.
   */
  compute(ms: number, dayType: DayType, reservations: Reservation[], out: Float32Array, measuredTotal: number | null = null): number {
    out.fill(0)
    const day = dayStart(ms)
    const m = (ms - day) / MIN
    const p = this.plan(day, dayType)
    for (let i = 0; i < this.seatRoom.length; i++) {
      if (p.arr[i] < 0 || m < p.arr[i] || m >= p.dep[i]) continue
      if (p.lunch[i] && m >= 760 && m < 810) continue
      out[this.seatRoom[i]] += 1
    }
    // duty staff: security / reception rooms all day, every day
    const dutyRoom = this.model.rooms.findIndex((r) => r.archetype === 'security')
    const recep = this.model.rooms.findIndex((r) => r.archetype === 'reception')
    if (dutyRoom >= 0) out[dutyRoom] += Math.max(1, Math.ceil(p.duty / 2))
    // BMS control room: operators on duty around the clock (more during working hours)
    const ctl = this.model.controlRoomId ? (this.model.roomIndex.get(this.model.controlRoomId) ?? -1) : -1
    if (ctl >= 0) out[ctl] += (dayType === 'workday' || dayType === 'short') && m >= 480 && m < 1140 ? 3 : 1
    if (recep >= 0) out[recep] += dayType === 'workday' || dayType === 'short' ? (m >= 480 && m < 1140 ? 3 : 1) : Math.floor(p.duty / 2)
    let officeTotal = 0
    for (let i = 0; i < out.length; i++) officeTotal += out[i]
    if (measuredTotal !== null && officeTotal > 0) {
      const f = Math.max(0, Math.min(4, measuredTotal / officeTotal))
      for (let i = 0; i < out.length; i++) out[i] = Math.min(Math.max(this.model.rooms[i].capacity, out[i]), Math.round(out[i] * f))
    }
    // meetings (modelled calendar + user reservations): staggered arrival and departure
    for (const r of this.merged(p.meetings, reservations)) {
      if (ms < r.startTime - 8 * MIN || ms > r.endTime + 8 * MIN) continue
      const ri = this.model.roomIndex.get(r.roomId)
      if (ri === undefined) continue
      let n = 0
      for (let k = 0; k < r.expectedPeople; k++) {
        const a = r.startTime + (-6 + 10 * rand01(r.id, 'a', k)) * MIN
        const d = r.endTime + (-3 + 9 * rand01(r.id, 'd', k)) * MIN
        if (ms >= a && ms < d) n++
      }
      out[ri] = Math.max(out[ri], Math.min(n, Math.max(this.model.rooms[ri].capacity, 1)))
    }
    let total = 0
    for (let i = 0; i < out.length; i++) total += out[i]
    return total
  }

  /** Modelled calendar meetings that overlap a user reservation in the same room give way to the user's booking. */
  merged(cal: Reservation[], user: Reservation[]): Reservation[] {
    const free = cal.filter((c) => !user.some((u) => u.roomId === c.roomId && u.startTime < c.endTime + 15 * MIN && c.startTime < u.endTime + 15 * MIN))
    return [...free, ...user]
  }

  meetingsOn(dayMs: number, dayType: DayType, user: Reservation[] = []): Reservation[] {
    const cal = this.plan(dayStart(dayMs), dayType).meetings
    return this.merged(cal, user).filter((r) => r.id.startsWith('cal-'))
  }
}
