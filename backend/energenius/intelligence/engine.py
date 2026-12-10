"""Wattson Intelligence Engine V2 — orchestration and the authoritative V2 result object.

Stages (each documented in its module):
  profile -> occupancy classes -> placebo noise (leave-one-week-out) -> occupancy counterfactual
  -> Recurring Waste Detector (empty-building reference, independent of the ML baseline)
  -> Temporary Anomaly Detector (V1 segmentation, re-evaluated)
  -> confidence -> official selection (<= 25, priority = energy x confidence)
  -> interval allocation ledger (no double counting) -> detection-aware savings -> result object.
Deterministic for the same dataset and configuration (fixed seeds, no random sampling).
"""
from __future__ import annotations

import math
import time

import numpy as np
import pandas as pd

from ..config import BuildingConfig, DetectionConfig
from ..features import MONTHS_AZ
from .confidence import assess
from .config import ENGINE_VERSION, IntelligenceConfig
from .explained import explained_increases, occupancy_counterfactual
from .ledger import build_ledger, monthly_from_ledger
from .noise import NoiseModel, lowo_residuals
from .profile import build_profile, occupancy_classes
from .recurring import CATEGORY_LABELS, detect_recurring, empty_reference
from .savings import preventable, scenarios
from .temporary import balance_points, temporary_candidates
from .types import Candidate

LEVEL_ORDER = {"Yüksək": 2, "Orta": 1, "Aşağı": 0}


def _fmt(x: float, d: int = 1) -> str:
    return f"{x:,.{d}f}".replace(",", " ")


def evidence_text(c: Candidate) -> str:
    ev = c.evidence
    rel = c.rel_excess
    rel_s = f"+{rel * 100:.0f}%" if rel is not None else "n/a"
    lvl = c.confidence.get("level", "")
    if c.detector == "recurring":
        r = ev.get("recurrence", {})
        txt = (f"Faktiki orta {ev['mean_actual_kwh_h']:.1f} vs boş bina istinadı {ev['mean_reference_kwh_h']:.1f} kVt·saat/saat ({rel_s}); "
               f"{r.get('elevated_days', 0)}/{r.get('eligible_days', 0)} uyğun gündə təkrarlanır; səs-küyə nisbət {c.snr:.1f}; "
               f"orta temp. {ev['mean_temp_c']:.1f} °C")
        if ev.get("mean_occupancy") is not None:
            txt += f", orta insan sayı {ev['mean_occupancy']:.0f}"
    else:
        txt = (f"Faktiki orta {ev['mean_actual_kwh_h']:.1f} vs gözlənilən {ev['mean_expected_kwh_h']:.1f} kVt·saat/saat ({rel_s}); "
               f"{c.days} gün; səs-küyə nisbət {c.snr:.1f}")
        if c.placebo_p is not None:
            txt += f" (plasebo p={c.placebo_p:.3f})"
        txt += f"; orta temp. {ev['mean_temp_c']:.1f} °C"
        if ev.get("mean_occupancy") is not None:
            txt += f", orta insan sayı {ev['mean_occupancy']:.0f}"
        cd = ev.get("causal_detection") or {}
        if cd.get("detected"):
            txt += f"; kauzal aşkarlama {cd['lag_days']} gün sonra"
    nat = ev.get("natural_experiment") or {}
    if nat.get("available") and not nat.get("contradicts"):
        txt += f"; təbii eksperiment: {nat['n_matched']} oxşar gün, median fərq {nat['median_difference_kwh']:.0f} kVt·saat/gün"
    return txt + f"; etibar: {lvl}. [{c.fid}]"


def _replay(c: Candidate, f: pd.DataFrame, led: pd.DataFrame) -> dict:
    col = "recurring_alloc_kwh" if c.detector == "recurring" else "temporary_alloc_kwh"
    alloc = led[col].values[c.rows]
    i = int(c.rows[int(np.argmax(alloc))]) if len(alloc) and alloc.max() > 0 else int(c.rows[len(c.rows) // 2])
    ts = f.ts.iloc[i]
    return {"date": ts.strftime("%Y-%m-%d"), "hour": int(ts.hour), "at": ts.strftime("%Y-%m-%dT%H:00"),
            "temperature_c": float(f.temperature.iloc[i]),
            "occupancy": float(f.occupancy.iloc[i]) if f.has_occupancy.any() else None,
            "workday": bool(f.part_is_workday.iloc[i]), "actual_kwh": float(f.energy_kwh.iloc[i]),
            "link": f"/live?at={ts.strftime('%Y-%m-%dT%H:00')}&scenario=replay" + (f"&finding={c.v1_eid}" if c.v1_eid else ""),
            "spatial_note": "Ehtimal olunan səbəb əsasında nümayiş simulyasiyası — dataset otaq/avadanlıq səviyyəsində məkan məlumatı vermir."}


def _public(c: Candidate, f: pd.DataFrame, led: pd.DataFrame | None, tariff: float | None) -> dict:
    ev = dict(c.evidence)
    d = {"fid": c.fid, "detector": c.detector, "category": c.category, "category_label": c.category_label,
         "start": c.start, "end": c.end, "daypart": c.daypart, "days": c.days, "hours": c.hours,
         "actual_kwh": c.actual_kwh, "comparison_kwh": c.comparison_kwh, "comparison_basis": c.comparison_basis,
         "raw_excess_kwh": c.raw_excess_kwh, "excess_kwh": c.excess_kwh, "rel_excess": c.rel_excess,
         "money_waste_azn": c.excess_kwh * tariff if tariff is not None else None,
         "snr": c.snr if math.isfinite(c.snr) else None, "noise": c.noise, "placebo_p": c.placebo_p,
         "confidence": c.confidence, "priority": c.priority, "selected": c.selected, "rank": c.rank,
         "official_eligible": c.official_ok, "rejection": c.rejection, "cause": c.cause, "evidence": ev,
         "evidence_short": evidence_text(c), "v1_eid": c.v1_eid, "rate_key": c.rate_key}
    if c.rows is not None and len(c.rows):
        alloc_dates = f.part_date.values[c.rows]
        d["event_range"] = {"start": c.start, "end": c.end}
        if led is not None:
            col = "recurring_alloc_kwh" if c.detector == "recurring" else "temporary_alloc_kwh"
            nz = led[col].values[c.rows] > 0
            if nz.any():
                ad = pd.to_datetime(alloc_dates[nz])
                d["allocation_range"] = {"start": str(ad.min().date()), "end": str(ad.max().date()), "intervals": int(nz.sum())}
            d["replay"] = _replay(c, f, led)
    return d


def _cause_recurring(c: Candidate, telemetry: bool) -> dict:
    need = "Avadanlıq səviyyəsində yoxlama tələb olunur." if not telemetry else "Avadanlıq telemetriyası ilə yoxlayın."
    texts = {
        "early_start": ("İş başlamazdan əvvəl, insan sayı az olduğu saatlarda yükün boş bina səviyyəsindən davamlı yüksək olması "
                        "HVAC/AHU və ya işıqlandırmanın zəruri ön-kondisionerləmədən tez işə salınması ehtimalını göstərir.",
                        "BMS başlanğıc cədvəllərini və optimal start parametrlərini yoxlayın.",
                        "Xarici temperatura əsaslanan adaptiv start; ön-kondisionerləmə müddətinin məhdudlaşdırılması."),
        "late_stop": ("İş bitdikdən sonra insan sayı az olduğu halda yükün yüksək qalması sistemlərin gec söndürülməsi ehtimalını göstərir.",
                      "Söndürmə cədvəllərini, işıqlandırma sensorlarını və AHU iş saatlarını yoxlayın.",
                      "İnsan sayına əsaslanan avtomatik söndürmə və gecikmə taymerləri."),
        "nonwork_schedule": ("Qeyri-iş günlərində boş binanın yükü iş günü gecələrinin eyni temperaturdakı səviyyəsindən davamlı yüksəkdir — "
                             "BMS-in həftəsonu/bayram üçün iş günü cədvəli ilə işləməsi ehtimalını göstərir.",
                             "Həftəsonu və bayram BMS cədvəllərini, növbətçi zonaları və server otağı yükünü yoxlayın.",
                             "Təqvimə bağlı avtomatik boş bina rejimi; yalnız növbətçi və kritik zonalar aktiv qalır."),
        "holiday_schedule": ("Bayram günlərində yükün boş bina səviyyəsindən davamlı yüksək olması bayram təqviminin BMS-ə daxil "
                             "edilməməsi ehtimalını göstərir.",
                             "BMS təqvimində bayram günlərini yoxlayın.",
                             "Rəsmi bayram təqviminin BMS-ə illik yüklənməsi."),
        "low_occupancy_full_load": ("İnsan sayı az olan iş saatlarında yükün mövcud insanların ehtiyacı ilə izah olunmayan yüksək səviyyədə "
                                    "olması binanın tam güclə işləməsi ehtimalını göstərir.",
                                    "Zonal HVAC/işıqlandırma idarəsini və boş mərtəbələrin rejimini yoxlayın.",
                                    "Doluluğa əsaslanan zonal idarəetmə."),
        "night_baseload": ("Sakit gecə saatlarında baza yükünün davamlı səviyyə artımı avadanlığın standby rejiminə keçməməsi, yeni "
                           "lazımsız yük və ya texniki sistemin səmərəliliyinin azalması ehtimalını göstərir.",
                           "Gecə baza yükünü alt-sayğaclarla, server/təhlükəsizlik yüklərini və gecə işıqlandırmasını yoxlayın.",
                           "Gecə baza yükü limitinə qarşı xəbərdarlıq."),
    }
    t, chk, prev = texts[c.category]
    return {"text": f"{t} {need}", "status": "Ehtimal — təsdiqlənməlidir", "confirmation": chk, "prevention": prev}


def run_intelligence(f: pd.DataFrame, clean: pd.Series, bases: dict, det: dict, bcfg: BuildingConfig, dcfg: DetectionConfig,
                     fingerprint: str, meta: dict | None, tariff: float | None, cfg: IntelligenceConfig | None = None,
                     v1_events: list[dict] | None = None) -> tuple[dict, pd.DataFrame]:
    cfg = cfg or IntelligenceConfig()
    t0 = time.perf_counter()
    timings = {}

    def tick(name):
        timings[name] = round(time.perf_counter() - t0 - sum(timings.values()), 3)

    profile = build_profile(f, bcfg, meta, cfg)
    occ_class = occupancy_classes(f, profile, cfg)
    telemetry = bool(profile["parameters"]["equipment_telemetry"]["value"])
    tick("profile")
    oos, lowo = lowo_residuals(f, clean)
    normal = clean & f.valid_energy.astype(bool) & ~f.is_gap.astype(bool)
    noise = NoiseModel(f, oos, normal, cfg.min_windows)
    tick("placebo_noise")
    ref = empty_reference(f, occ_class, profile, cfg)
    effect, typical, b_typ = occupancy_counterfactual(f, bases, bcfg, occ_class)
    # Tree baselines cannot extrapolate beyond the occupancy seen in a context (day type x hour). Above that range
    # the people present are allowed linearly with the measured energy per additional person-hour, so a late-work
    # evening with many more people than ever seen is not mistaken for waste.
    known = occ_class != "naməlum"
    occ_k = f.occupancy.where(known)
    q95 = occ_k.groupby([f.part_is_workday, f.hour]).transform(lambda s: s.quantile(0.95))
    m_p = (ref.get("per_person_kwh") or 0.0) if ref.get("available") else 0.0
    people_gap = ((occ_k - q95).clip(lower=0) * m_p).fillna(0.0)
    effect = effect + people_gap
    B = (det["expected_model"].clip(lower=0) + people_gap)
    tick("occupancy_counterfactual")
    rec, assessments = (detect_recurring(f, occ_class, ref, profile, cfg) if ref.get("available") else
                        ([], {"reference": {"status": ref.get("reason")}}))
    for c in rec:
        c.cause = _cause_recurring(c, telemetry)
    tick("recurring")
    bp = balance_points(f, clean)
    tmp = temporary_candidates(f, det, B, noise, effect, clean, bp, profile, cfg)
    tick("temporary")
    expl = explained_increases(f, B, effect, typical, occ_class, noise, profile, cfg)
    tick("explained")

    cands = rec + tmp
    valid = f.valid_energy.astype(bool)
    mean_daily = float(f.energy_kwh[valid].sum()) / max(f.part_date.nunique(), 1)
    min_kwh = dcfg.min_event_share_of_daily * mean_daily
    for c in cands:
        c.confidence = assess(c, cfg, telemetry)
        c.priority = max(c.raw_excess_kwh, 0.0) * c.confidence["score"]
        if c.official_ok:
            why = []
            occ_sh = float(c.evidence.get("occupancy_explained_share") or 0.0)
            if c.detector == "temporary" and occ_sh >= 0.5 and c.snr < cfg.snr_min:
                why.append("artım əsasən insan sayı ilə izah olunur (səbəbi olan artım)")
            if c.raw_excess_kwh <= 0:
                why.append("artıq enerji yoxdur")
            if c.snr < cfg.snr_min:
                why.append(f"səs-küyə nisbət {c.snr:.2f} < {cfg.snr_min:g}")
            if (c.rel_excess or 0) < cfg.min_rel_excess:
                why.append("nisbi artıq hədddən aşağıdır")
            if c.confidence["level"] == "Aşağı":
                why.append("etibar aşağıdır")
            if c.raw_excess_kwh < min_kwh:
                why.append(f"orta günlük istehlakın {dcfg.min_event_share_of_daily:.0%}-dən azdır")
            if why:
                c.official_ok, c.rejection = False, "; ".join(why)
    eligible = [c for c in cands if c.official_ok]
    rec_el = sorted([c for c in eligible if c.detector == "recurring"], key=lambda c: -c.priority)
    tmp_el = sorted([c for c in eligible if c.detector == "temporary"], key=lambda c: -c.priority)
    official = rec_el[:cfg.max_findings]
    official += tmp_el[:max(cfg.max_findings - len(official), 0)]
    others = [c for c in cands if c not in official]
    prefix = f"W2-{fingerprint[:6].upper()}"
    for i, c in enumerate(sorted(cands, key=lambda c: (-c.priority, c.start, c.category)), 1):
        c.fid = f"{prefix}-{i:02d}"
    for c in cands:
        c.selected = c in official
    # the efficient reference applies only to the intervals of recurring candidates (low-occupancy category hours);
    # everywhere else the comparison is the learned normal B
    R_led = None
    if ref.get("available"):
        R_led = B.copy()
        for c in rec:
            R_led.iloc[c.rows] = ref["R"].iloc[c.rows].values
    led, checks = build_ledger(f, B, R_led, official, others)
    for c in list(official):
        if c.excess_kwh <= 0:
            c.selected, c.official_ok, c.rejection = False, False, "Bütün artıq enerjisi daha yüksək prioritetli tapıntıya ayrılıb (təkrar sayılmır)."
            official.remove(c)
            others.append(c)
    tick("ledger")
    for c in official:
        c.evidence["savings"] = preventable(c, led, f, cfg)
    for c in official:
        c.priority = c.excess_kwh * c.confidence["score"]
    official.sort(key=lambda c: -c.priority)
    for i, c in enumerate(official, 1):
        c.rank = i
    sav = scenarios(official, tariff, cfg)
    tick("savings")

    # V1 vs V2 comparison (same dataset, same run)
    comp = None
    if v1_events is not None:
        v1_sel = [e for e in v1_events if e.get("selected")]
        rows = []
        for e in sorted(v1_sel, key=lambda e: e["start"]):
            hit = [c for c in official if c.v1_eid == e["eid"]] or [c for c in official if c.start <= e["end"] and e["start"] <= c.end and c.daypart == e["daypart"]]
            rows.append({"v1_eid": e["eid"], "start": e["start"], "end": e["end"], "daypart": e["daypart"], "v1_excess_kwh": e["excess_kwh"],
                         "v2_fid": [c.fid for c in hit], "v2_excess_kwh": float(sum(c.excess_kwh for c in hit)),
                         "status": "V2-də təsdiqləndi" if hit else "V2-də rəsmi deyil"})
        v1_ids = {e["eid"] for e in v1_sel}
        only_v2 = [c.fid for c in official if not (c.v1_eid and c.v1_eid in v1_ids) and not any(
            r["v2_fid"] and c.fid in r["v2_fid"] for r in rows)]
        comp = {"v1_selected": len(v1_sel), "v2_official": len(official),
                "v1_total_kwh": float(sum(e["excess_kwh"] for e in v1_sel)), "v2_total_kwh": float(sum(c.excess_kwh for c in official)),
                "rows": rows, "only_v2": only_v2,
                "note": "Hər iki mühərrik eyni dataset və eyni baza xətti ilə işləyib; V1 dəyişdirilməyib."}

    off_pub = [_public(c, f, led, tariff) for c in official]
    cand_pub = [_public(c, f, led, tariff) for c in sorted(cands, key=lambda c: -c.priority)]
    total_official = float(sum(c.excess_kwh for c in official))
    total_all = float(checks["all_candidates_sum_kwh"])
    tick("result")
    result = {
        "status": "ok", "engine_version": ENGINE_VERSION, "config": cfg.model_dump(),
        "building_profile": profile, "occupancy_classes": {k: int(v) for k, v in occ_class.value_counts().items()},
        "people_allowance": {"kwh_per_person_hour": m_p, "applied_kwh": float(people_gap.sum()),
                             "rule": "Kontekstdə (gün tipi × saat) müşahidə olunan 95%-lik insan sayından artıq hər insan-saat üçün"},
        "noise_model": {**lowo, "snr_min": cfg.snr_min,
                        "note": "Retrospektiv validasiya; canlı aşkarlama performansı deyil (bunun üçün kauzal təkrar oynatma)."},
        "empty_reference": ({k: ref[k] for k in ("quiet_hours", "reference_day_type", "occ_ref", "per_person_kwh", "iterations",
                                                 "median_quiet_load")} | {"available": True}) if ref.get("available") else ref,
        "recurring_assessments": assessments, "balance_points": bp,
        "official_findings": off_pub, "all_candidates": cand_pub,
        "explained_increases": expl,
        "ledger_checks": checks,
        "totals": {"official_kwh": total_official, "all_candidates_kwh": total_all,
                   "difference_kwh": total_all - total_official,
                   "recurring_kwh": float(sum(c.excess_kwh for c in official if c.detector == "recurring")),
                   "temporary_kwh": float(sum(c.excess_kwh for c in official if c.detector == "temporary")),
                   "official_money_azn": total_official * tariff if tariff is not None else None,
                   "note": "Rəsmi cəm yalnız rəsmi (≤25) tapıntılardır; cədvəldən kənar namizədlərin enerjisi rəsmi cəmə əlavə edilmir."},
        "monthly": monthly_from_ledger(led, MONTHS_AZ),
        "savings": sav,
        "causal_replay_summary": _causal_summary(official),
        "comparison_v1": comp,
        "assumptions": [
            f"Aşağı doluluq: ölçülmüş insan sayı etibarlı pikin {cfg.low_occupancy_share:.0%}-dən azdır (boş bina demək deyil).",
            f"Zəruri ön-kondisionerləmə: açılışdan əvvəl {cfg.precondition_hours} saat; söndürmə üçün {cfg.shutdown_grace_hours} saat — "
            "fiziki/əməliyyat fərziyyəsi, statistik hədd deyil.",
            "Boş bina istinadı yalnız sakit saatlardan öyrənilir və orada da səviyyə artımları iterativ şəkildə çıxarılır.",
            "Mövcud insanların ehtiyacı: istinad doluluğundan artıq hər insan-saat üçün iş saatlarının median enerji sərfi əlavə olunur.",
            f"Statistik meyar: artıq enerji uyğun müddətli normal dövr səs-küyünün ən azı {cfg.snr_min:g} mislidir — bu universal "
            "statistik əhəmiyyət və ya 95% etibar deyil.",
        ],
        "limitations": [
            "Ölçmələr bina səviyyəsində ümumi sayğacdandır; səbəblər ehtimaldır və sahədə yoxlanılmalıdır.",
            "Boş bina istinadı gecə saatlarından öyrənilir; gündüz günəş istilik yükü boş binada da kiçik əlavə yük yarada bilər.",
            "Temperatur ilə korrelyasiya edən mövsümi səviyyə dəyişikliyi istinad modelinə qismən hopa bilər.",
            "Etibar göstəricisi sübutların sənədləşdirilmiş birləşməsidir, kalibrlənmiş ehtimal deyil.",
            "Plasebo səs-küyü sürətli robust modellərin (Huber + profil) out-of-sample qalıqlarından hesablanır — ehtiyatlı qiymətləndirmədir.",
        ],
        "timings_s": timings,
    }
    return result, led


def _causal_summary(official: list[Candidate]) -> dict:
    tmp = [c for c in official if c.detector == "temporary"]
    det = [c.evidence.get("causal_detection") or {} for c in tmp]
    lags = [d["lag_days"] for d in det if d.get("detected")]
    return {"temporary_official": len(tmp), "detected_causally": len(lags),
            "median_lag_days": float(np.median(lags)) if lags else None, "max_lag_days": int(max(lags)) if lags else None,
            "method": "Kauzal təkrar oynatma: hər gün yalnız həmin günə qədərki məlumatla (gələcək istifadə olunmur).",
            "note": "Retrospektiv tapıntıların canlı aşkarlana bilmə sürəti; leave-one-week-out nəticələri canlı performans kimi təqdim edilmir."}
