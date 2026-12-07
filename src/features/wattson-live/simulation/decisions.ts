import type { Analysis, WasteEvent } from '../../../lib/types'
import { DEFAULT_COMFORT_POLICY as P, occupiedSetpoints } from './controlPolicy'
import type { Twin } from './engine'
import { HOUR, MIN } from './scenarios'
import type { ControlDecision, PolicyKey } from './types'

/**
 * Energy immune system: detects a problem in the simulated state (or takes a measured finding from the analysis),
 * turns it into an explainable candidate control policy, simulates it, and verifies the calculated impact against
 * the conventional control run with identical inputs. A decision is "verified" only by the comparison, never by a click.
 */

const fmt = (x: number, nd = 1) => x.toLocaleString('az-AZ', { maximumFractionDigits: nd, minimumFractionDigits: 0 })

interface Checkpoint {
  t: number
  baseE: number
  optE: number
  baseV: number
  optV: number
  until: number
}

export const POLICY_TEXT: Record<PolicyKey, { action: string; constraints: string[] }> = {
  standbyEmpty: {
    action: 'Boş otaqlar üçün gözləmə rejimi: 10 dəqiqə boş qalan otaqda işıq sönür, temperatur hədəfi gözləmə səviyyəsinə keçir, ventilyasiya minimuma enir.',
    constraints: ['İnsan olan otaqlarda komfort rejimi saxlanılır', 'Minimum ventilyasiya qorunur', 'Kritik otaqlar (təhlükəsizlik, server) dəyişmir'],
  },
  calendarStandby: {
    action: 'Təqvimə əsaslanan boş bina rejimi: insan olmayan otaqlarda isitmə/soyutma gözləmə hədəfinə keçir, işıq sönür, ventilyasiya minimuma enir.',
    constraints: ['Növbətçi heyətin otaqları komfort rejimində qalır', 'Şaxtadan qoruma (≥ 10 °C) və minimum ventilyasiya qorunur', 'Təcili işıqlandırma və kritik avadanlıq işləyir'],
  },
  deadband: {
    action: 'Zona hədəfləri mövsüm siyasətinə qaytarılır və isitmə ilə soyutma arasında ən azı 3 °C ölü zona təmin edilir.',
    constraints: ['Komfort diapazonu qorunur', 'Soyutma hədəfi komfortun yuxarı həddindən yuxarı qaldırılmır'],
  },
  precondition: {
    action: 'Rezervasiyaya əsasən otaq vaxtında hazırlanır (başlama vaxtı istilik modelindən hesablanır), iclasdan sonra 10 dəqiqə boş qalanda gözləmə rejiminə keçir.',
    constraints: ['Hazırlıq ən çox 120 dəqiqə əvvəl başlayır', 'Hazırlıq zamanı işıq yanmır'],
  },
  daylight: {
    action: 'Gün işığına uyğun işıqlandırma: fasad otaqlarında avtomatik işıqlar gün işığı və jalüz mövqeyinə görə 55 %-ə qədər zəiflədilir.',
    constraints: ['Əl ilə seçilmiş işıq rejiminə toxunulmur', 'İnsan olan otaqlarda işıq sönmür'],
  },
  solarBlinds: {
    action: 'Günəşə uyğun jalüzlər: güclü günəş radiasiyasında jalüzlər qismən bağlanır (boş otaqda daha çox), qışda isə günəş istiliyindən istifadə üçün açıq qalır.',
    constraints: ['Əl ilə təyin edilmiş jalüz mövqeyi qorunur', 'Sadələşdirilmiş günəş istiliyi modeli istifadə olunur'],
  },
  pcStandby: {
    action: 'İş saatından sonra boş otaqlarda kompüterlər və monitorlar yuxu rejiminə keçirilir.',
    constraints: ['Server və texniki otaqlar istisnadır', 'Əl ilə "aktiv" seçilmiş qruplar dəyişmir'],
  },
  demandVent: {
    action: 'Tələbata əsaslanan ventilyasiya: tam rejimdə hava sərfi otaq sahəsinə deyil, insan sayına görə verilir (adam başına norma qorunur).',
    constraints: ['Minimum ventilyasiya qorunur', 'CO₂ qiymətləri model əsasında hesablanır, sensor ölçüsü deyil'],
  },
  exteriorAuto: {
    action: 'Xarici işıqlandırma gün işığına görə idarə olunur: gündüz sönür, gecə 23:00-dan sonra yalnız təhlükəsizlik səviyyəsi saxlanılır.',
    constraints: ['Giriş və parkinqdə gecə təhlükəsizlik işıqlandırması saxlanılır'],
  },
  maintenance: {
    action: 'Texniki xidmət tövsiyəsi: kondensatoru, filtrləri və soyuducu agent təzyiqini yoxlayın. Simulyasiyada hipotetik təmir ssenarisi modelləşdirilir.',
    constraints: ['Faktiki avadanlıq təmir edilməyib — bu yalnız hipotetik ssenaridir', 'Soyutma yükü dəyişmir, yalnız səmərəlilik bərpa olunur'],
  },
}

export class DecisionSystem {
  decisions: ControlDecision[] = []
  auto = false
  private checkpoints = new Map<string, Checkpoint>()
  private lastEval = 0
  version = 0

  constructor(private twin: Twin) {}

  private push(d: Omit<ControlDecision, 'id' | 'status' | 'timestamp' | 'comfortConstraints'> & { comfortConstraints?: string[] }) {
    if (this.decisions.some((x) => x.key === d.key)) return
    const full: ControlDecision = {
      ...d, id: `D${this.decisions.length + 1}`, timestamp: this.twin.t, status: 'proposed',
      comfortConstraints: d.comfortConstraints ?? (d.actionType !== 'investigate' ? POLICY_TEXT[d.actionType].constraints : []),
    }
    this.decisions = [full, ...this.decisions]
    this.version++
    if (this.auto && full.actionType !== 'investigate') this.apply(full.id)
  }

  /** Rules over the state of the Wattson-controlled run (before any decision it equals the conventional run). */
  evaluate() {
    const tw = this.twin
    if (tw.t - this.lastEval < 5 * MIN) return
    this.lastEval = tw.t
    const e = tw.opt
    const m = tw.m
    const emptyWaste: number[] = []
    let wasteKw = 0
    const conflictRooms: number[] = []
    for (let i = 0; i < e.n; i++) {
      if (e.waste[i] > 0.05 && e.conflict[i] === 0) {
        emptyWaste.push(i)
        wasteKw += e.waste[i]
      }
      if (e.conflict[i]) conflictRooms.push(i)
    }
    const nonWork = tw.day.type === 'holiday' || tw.day.type === 'weekend'
    if (nonWork && !e.policies.has('calendarStandby') && emptyWaste.length >= 3 && wasteKw >= 2) {
      this.push({
        key: 'calendarStandby', title: tw.day.type === 'holiday' ? 'Bayram günü — boş bina rejimi' : 'İstirahət günü — boş bina rejimi',
        reason: `${emptyWaste.length} boş otaqda iş günü rejimi davam edir (${tw.day.label}).`,
        evidence: [`Binada ${Math.round(tw.occTotal)} nəfər var (model)`, `Boş otaqlarda yük: ${fmt(wasteKw)} kW`, 'BMS təqvimi bayram gününü nəzərə almır'],
        evidenceIds: [], affectedRoomIds: emptyWaste.map((i) => m.rooms[i].id), affectedEquipmentIds: [], actionType: 'calendarStandby', source: 'simulation',
      })
    }
    if (!nonWork && !e.policies.has('standbyEmpty') && emptyWaste.length >= 3 && wasteKw >= 1.5) {
      this.push({
        key: 'standbyEmpty', title: 'Boş otaqlarda artıq enerji yükü', reason: `${emptyWaste.length} otaq ən azı ${P.emptyRoomDelayMinutes} dəqiqədir boşdur, amma işıq və ya kondisioner işləyir.`,
        evidence: [`Boş otaqlarda yük: ${fmt(wasteKw)} kW`, `Ən çox: ${emptyWaste.slice(0, 3).map((i) => m.rooms[i].name).join(', ')}`],
        evidenceIds: [], affectedRoomIds: emptyWaste.map((i) => m.rooms[i].id), affectedEquipmentIds: [], actionType: 'standbyEmpty', source: 'simulation',
      })
    }
    if (!e.policies.has('deadband') && conflictRooms.length >= 1) {
      let w = 0
      for (const i of conflictRooms) w += e.waste[i]
      this.push({
        key: 'deadband', title: 'İsitmə və soyutma eyni vaxtda işləyir', reason: `${conflictRooms.length} otaqda isitmə hədəfi soyutma hədəfindən yüksəkdir — sistemlər bir-birinə qarşı işləyir.`,
        evidence: [`Hədəflər: isitmə ${fmt(e.heatSp[conflictRooms[0]])} °C, soyutma ${fmt(e.coolSp[conflictRooms[0]])} °C`, `Lazımsız yük: ${fmt(w)} kW`],
        evidenceIds: [], affectedRoomIds: conflictRooms.map((i) => m.rooms[i].id), affectedEquipmentIds: [], actionType: 'deadband', source: 'simulation',
      })
    }
    m.equipment.forEach((q, k) => {
      if (q.type !== 'chiller' || e.policies.has('maintenance')) return
      if (e.eqHealth[k] < 0.88 && e.eqPower[k] > 0.5) {
        this.push({
          key: 'maintenance', title: `${q.id}: səmərəlilik azalıb`, reason: 'Eyni soyutma yükü üçün çiller normaldan çox elektrik sərf edir.',
          evidence: [`Enerji yükü: ${fmt(e.eqPower[k])} kW (normal ${fmt(e.eqExpected[k])} kW)`, `COP: ${fmt(e.eqEff[k], 2)} (nominal ${fmt(q.nominalEfficiency, 1)})`],
          evidenceIds: [], affectedRoomIds: [], affectedEquipmentIds: [q.id], actionType: 'maintenance', source: 'simulation',
        })
      }
    })
    if (!e.policies.has('precondition')) {
      const sp = occupiedSetpoints(tw.season ?? 'transition')
      for (const r of tw.allReservations(Math.floor(tw.t / 86400000) * 86400000, tw.day.type)) {
        if (r.startTime < tw.t || r.startTime - tw.t > 90 * MIN) continue
        const ri = m.roomIndex.get(r.roomId)
        if (ri === undefined) continue
        const T = e.T[ri]
        if (T > sp.cool + 1 || T < sp.heat - 1) {
          const d = new Date(r.startTime)
          this.push({
            key: 'precondition', title: 'Rezervasiyadan əvvəl otağı hazırla',
            reason: `${m.rooms[ri].name}: iclas ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}-da başlayır, otaq ${fmt(T)} °C-dir.`,
            evidence: [`Hədəf: ${fmt(T > sp.cool ? sp.cool : sp.heat)} °C`, `Gözlənilən: ${r.expectedPeople} nəfər`],
            evidenceIds: [], affectedRoomIds: [r.roomId], affectedEquipmentIds: [], actionType: 'precondition', source: 'simulation',
          })
          break
        }
      }
    }
  }

  /** Candidate policies from the analysis' measured findings (building level: the room is not localised). */
  addAnalysisFindings(a: Analysis | null) {
    if (!a) return
    const top = a.events.filter((x) => x.selected).sort((x, y) => y.excess_kwh - x.excess_kwh).slice(0, 5)
    for (const ev of top) this.push(analysisDecision(ev))
  }

  apply(id: string) {
    const d = this.decisions.find((x) => x.id === id)
    if (!d || d.status !== 'proposed' || d.actionType === 'investigate') return
    const tw = this.twin
    tw.opt.policies.set(d.actionType, tw.t)
    d.status = 'simulated'
    d.appliedAt = tw.t
    let until = tw.t + 30 * MIN
    if (d.actionType === 'precondition') {
      const next = tw.allReservations(Math.floor(tw.t / 86400000) * 86400000, tw.day.type).filter((r) => r.endTime > tw.t).sort((a, b) => a.startTime - b.startTime)[0]
      if (next) until = Math.max(until, next.startTime + 30 * MIN)
    }
    this.checkpoints.set(id, { t: tw.t, baseE: tw.base.metrics.energyKwh, optE: tw.opt.metrics.energyKwh, baseV: tw.base.metrics.comfortViolationMin, optV: tw.opt.metrics.comfortViolationMin, until })
    this.decisions = [...this.decisions]
    this.version++
  }

  reject(id: string) {
    const d = this.decisions.find((x) => x.id === id)
    if (!d || d.status !== 'proposed') return
    d.status = 'rejected'
    d.verifyNote = 'İstifadəçi tərəfindən rədd edildi.'
    this.decisions = [...this.decisions]
    this.version++
  }

  /** Calculated impact of every applied decision since it was applied: Δenergy and Δcomfort versus conventional control. */
  update() {
    const tw = this.twin
    let changed = false
    for (const d of this.decisions) {
      const cp = this.checkpoints.get(d.id)
      if (!cp) continue
      const saved = tw.base.metrics.energyKwh - cp.baseE - (tw.opt.metrics.energyKwh - cp.optE)
      const extraViol = tw.opt.metrics.comfortViolationMin - cp.optV - (tw.base.metrics.comfortViolationMin - cp.baseV)
      d.estimatedSavingsKwh = saved
      if (d.status === 'simulated' && tw.t >= cp.until) {
        if (saved > 0 && extraViol <= 0) {
          d.status = 'verified'
          d.verifyNote = 'Enerji yükü azaldı, komfort məhdudiyyətləri qorundu (simulyasiya).'
        } else if (extraViol < 0) {
          d.status = 'verified'
          d.verifyNote = saved >= 0 ? 'Komfort yaxşılaşdı, enerji artmadı (simulyasiya).' : `Komfort yaxşılaşdı; bunun üçün ${fmt(-saved)} kVt·saat əlavə enerji lazım oldu (simulyasiya).`
        } else {
          d.status = 'rejected'
          d.verifyNote = saved <= 0 ? 'Simulyasiyada qənaət alınmadı.' : `Komfort pozuntusu ${fmt(extraViol, 0)} otaq-dəqiqə artdı.`
        }
      }
      changed = true
    }
    if (changed) {
      this.decisions = [...this.decisions]
      this.version++
    }
  }
}

function analysisDecision(ev: WasteEvent) {
  const nonWork = ev.daypart === 'qeyri-iş günü' || ev.context.workday_share < 0.3
  const early = ev.daypart === 'səhər tezdən'
  const night = ev.daypart === 'gecə' || ev.daypart === 'axşam'
  const hot = ev.context.mean_temp_c >= 22
  let actionType: PolicyKey | 'investigate' = 'investigate'
  let title = 'Artıq istehlak: səbəbi araşdırılmalıdır'
  if (nonWork) {
    actionType = 'calendarStandby'
    title = 'Qeyri-iş günlərində artıq istehlak → təqvim rejimi'
  } else if (night) {
    actionType = 'standbyEmpty'
    title = 'İş saatlarından sonra artıq istehlak → gecikmiş söndürmə'
  } else if (early) {
    actionType = 'precondition'
    title = 'Səhər tezdən artıq istehlak → adaptiv hazırlıq qrafiki'
  } else if (hot) {
    actionType = 'maintenance'
    title = 'İsti dövrdə artıq istehlak → soyutma səmərəliliyini yoxla'
  }
  return {
    key: `analysis-${ev.eid}`, title, reason: `${ev.start.slice(0, 10)} — ${ev.end.slice(0, 10)}, ${ev.daypart}: ölçülmüş artıq istehlak ${fmt(ev.excess_kwh, 0)} kVt·saat.`,
    evidence: [
      `Ölçülmüş: ${fmt(ev.actual_kwh, 0)} kVt·saat, gözlənilən: ${fmt(ev.expected_kwh, 0)} kVt·saat`,
      'Ümumi sayğac məlumatı otağı və ya avadanlığı sübut etmir — səbəb ehtimaldır',
      `Ehtimal olunan səbəb: ${ev.hypothesis.cause}`,
    ],
    evidenceIds: [ev.eid], affectedRoomIds: [], affectedEquipmentIds: [], actionType, confidence: ev.confidence, source: 'analysis' as const,
  }
}

export const STATUS_AZ: Record<ControlDecision['status'], string> = {
  proposed: 'Təklif', simulated: 'Simulyasiya edilir', verified: 'Təsdiqləndi (simulyasiya)', rejected: 'Təsdiqlənmədi',
}

export const HOUR_MS = HOUR
