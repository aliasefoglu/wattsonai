"""Wattson Audit Engine: runs the rule families, resolves overlaps in one hourly ledger, assigns evidence-based
confidence, selects at most 25 official findings and produces ONE authoritative result used by every page, the Excel
export, the chat, the e-mail alerts and Wattson Live.

Outputs
  events      findings in the site-wide event schema (selected = official)
  event_rows  finding id -> frame rows it owns
  expected    hourly expected consumption = actual - official waste (so every monthly and annual figure is the ledger)
  savings     energy = official waste x implementation rate; money = energy x tariff
  intel       detailed object (7-column table, evidence, confidence reasons, scenarios, ledger checks, comparison)
  ledger      one row per hour (actual, expected, eligible, allocation per category, owning finding)
"""
from __future__ import annotations

import math
import time
from typing import Any

import numpy as np
import pandas as pd

from .config import ENGINE_VERSION, MEASURES, SCENARIO_LABELS, AuditConfig
from .rules import (Finding, Grid, empty_level, hvac_rule, mad_sd, n0, n1, nanmedian as nanmedian_safe, night_rule, nonwork_rules,
                    people_share, schedule_profile, schedule_window_rule, step_rule)

CAT_GROUP = {"early_start": "Səhər sistemlərin erkən işə düşməsi", "late_stop": "Axşam sistemlərin gec söndürülməsi",
             "baseload_step": "24 saatlıq artıq baza yükü", "nonwork_schedule": "Həftəsonu və bayram israfı",
             "holiday_morning": "Həftəsonu və bayram israfı", "event_day": "Həftəsonu və bayram israfı",
             "hvac_period": "İş saatlarında isitmə və soyutma problemləri", "night_schedule": "Gecə qrafikindən kənar istehlak"}
LEDGER_ORDER = ["baseload_step", "early_start", "late_stop", "nonwork_schedule", "holiday_morning", "event_day",
                "night_schedule", "hvac_period"]


def _confidence(fd: Finding, cfg: AuditConfig) -> dict:
    ci = fd.conf_inputs
    snr = ci.get("snr") or 0.0
    comp = {
        "statistik_güc": min(snr / (2 * cfg.snr_min), 1.0),
        "təbii_eksperiment": 1.0 if ci.get("natural") else 0.0,
        "təkrarlanma": min((ci.get("share") or 0) / 0.9, 1.0),
        "diapazon_dar": 1.0 - min(ci.get("range_rel") or 0, 1.0),
    }
    score = 0.35 * comp["statistik_güc"] + 0.25 * comp["təbii_eksperiment"] + 0.2 * comp["təkrarlanma"] + 0.2 * comp["diapazon_dar"]
    reasons = [f"Siqnal/səs-küy nisbəti {snr:.1f} (hədd {cfg.snr_min:g}; ehtimal deyil)."]
    reasons.append("Təbii eksperiment: israfın olmadığı müqayisə günləri tapılıb." if ci.get("natural")
                   else "Ayrıca nəzarət günləri yoxdur; müqayisə həmin günün qonşu saatları ilədir.")
    if ci.get("share") is not None and fd.category in ("early_start", "late_stop", "nonwork_schedule"):
        reasons.append(f"Müqayisə edilə bilən günlərin {ci['share']:.0%}-də təkrarlanır.")
    reasons.append(f"Həcm diapazonu {n0(fd.excess_low)}–{n0(fd.excess_high)} kVt·saat (metodun əsas fərziyyəsi dəyişəndə).")
    if ci.get("extreme"):
        score -= 0.15
        reasons.append("Ekstremal hava: müqayisə üçün oxşar günlər azdır, həcm təqribidir.")
    reasons.append("Avadanlıq səviyyəsində telemetriya yoxdur: səbəb ehtimaldır, sahədə təsdiqlənməlidir.")
    score = float(min(max(score, 0.0), 1.0))
    level = "Yüksək" if score >= 0.75 else ("Orta" if score >= 0.5 else "Aşağı")
    return {"score": score, "level": level, "summary": f"{level} etibar", "reasons": reasons, "components": comp,
            "is_probability": False}


def _context(fd: Finding, f: pd.DataFrame) -> dict:
    rows = np.where(fd.alloc > 0)[0]
    sub = f.iloc[rows] if len(rows) else f.iloc[:0]
    act = float(sub.energy_kwh.sum()) if len(sub) else 0.0
    return {"rows": rows, "actual": act,
            "context": {"mean_temp_c": float(sub.temperature.mean()) if len(sub) else 0.0,
                        "min_temp_c": float(sub.temperature.min()) if len(sub) else 0.0,
                        "max_temp_c": float(sub.temperature.max()) if len(sub) else 0.0,
                        "mean_occupancy": float(sub.occupancy.mean()) if len(sub) and bool(f.has_occupancy.any()) else None,
                        "workday_share": float(sub.is_workday.astype(bool).mean()) if len(sub) else 0.0,
                        "mean_actual_kwh_h": act / max(len(sub), 1),
                        "mean_expected_kwh_h": (act - fd.excess) / max(len(sub), 1),
                        "hours_of_day": sorted({int(h) for h in sub.hour}) if len(sub) else [],
                        "affected_dates": len(fd.days)}}


def scenario_savings(findings: list[dict], cfg: AuditConfig, tariff: float | None, overrides: dict[str, float] | None = None) -> dict:
    """Energy saving = official waste x implementation rate (per measure, per scenario); money = energy x tariff."""
    overrides = overrides or {}
    per: dict[str, dict] = {}
    for e in findings:
        if not e.get("selected"):
            continue
        k = e.get("measure") or "hvac_control"
        d = per.setdefault(k, {"key": k, **MEASURES[k], "eligible_kwh": 0.0, "eligible_low_kwh": 0.0, "eligible_high_kwh": 0.0,
                               "events": [], "applies": ""})
        d["eligible_kwh"] += max(e["excess_kwh"], 0)
        d["eligible_low_kwh"] += max(e["excess_low_kwh"], 0)
        d["eligible_high_kwh"] += max(e["excess_high_kwh"], 0)
        d["events"].append(e["eid"])
    for k, d in per.items():
        d["applies"] = f"{len(d['events'])} tapıntı"
        rates = dict(cfg.measure_rates.get(k, {"conservative": 0.5, "base": 0.7, "optimistic": 0.85}))
        if k in overrides:
            b = min(max(float(overrides[k]), 0.0), 1.0)
            f0 = b / max(rates["base"], 1e-9)
            rates = {s: min(v * f0, 1.0) for s, v in rates.items()}
            rates["base"] = b
        d["recovery"] = rates["base"]
        d["rates"] = rates
    rows = list(per.values())
    total = sum(d["eligible_kwh"] for d in rows)
    scen = {}
    for sk, lab in SCENARIO_LABELS.items():
        items = []
        for d in rows:
            rec = d["rates"][sk]
            saved = d["eligible_kwh"] * rec
            items.append({"key": d["key"], "name": d["name"], "eligible_kwh": d["eligible_kwh"], "recovery": rec,
                          "saved_kwh": saved, "annual_kwh": saved, "annual_azn": saved * tariff if tariff is not None else None,
                          "implementation_cost_azn": None, "payback_years": None, "co2_kg": None,
                          "provenance": "Model tərəfindən hesablanıb"})
        tot = sum(i["annual_kwh"] for i in items)
        scen[sk] = {"label": lab, "items": items, "total_annual_kwh": tot,
                    "total_annual_azn": tot * tariff if tariff is not None else None,
                    "share_of_consumption": None}
    return {"detected_excess_kwh": total, "recoverable_base_kwh": scen["base"]["total_annual_kwh"], "interventions": rows,
            "scenarios": scen, "annualisation_factor": 1.0, "tariff_azn_per_kwh": tariff,
            "tariff_status": "Vahid tarif" if tariff is not None else "Məlumat daxil edilməyib",
            "emission_status": "Məlumat daxil edilməyib",
            "overlap_method": "Vahid saatlıq enerji bölgüsü (ledger): hər kVt·saat ən çox bir tapıntıya aiddir; qənaət = rəsmi israf × icra faizi.",
            "method": "Enerji qənaəti = rəsmi israf × tədbirin icra faizi (ehtiyatlı/əsas/optimist, dəyişdirilə bilər); "
                      "maliyyə qənaəti = enerji qənaəti × tarif. Qənaət zəmanət deyil.",
            "settings": {"tariff_azn_per_kwh": tariff, "recovery_overrides": overrides}}


def run_audit(f: pd.DataFrame, bcfg, fingerprint: str, tariff: float | None, v1_events: list[dict] | None = None,
              v1_expected: pd.Series | None = None, cfg: AuditConfig | None = None, meta: dict | None = None) -> dict[str, Any]:
    cfg = cfg or AuditConfig()
    t0 = time.perf_counter()
    g = Grid(f)
    from ..intelligence.config import IntelligenceConfig
    from ..intelligence.profile import build_profile
    bprof = build_profile(f, bcfg, meta, IntelligenceConfig())
    ws = int(bprof["parameters"]["work_start_hour"]["value"])
    we = int(bprof["parameters"]["work_end_hour"]["value"])
    prof = schedule_profile(g, ws, we, cfg)
    if not prof.get("ok"):
        return {"status": "error", "reason": "İş günü profili qurula bilmədi."}
    E, Oq, sig_q = empty_level(g, prof["quiet_hours"])
    windows = {"morning": list(range(prof["system_start"], ws)), "evening": list(range(we, prof["system_stop"]))}
    duty = cfg.duty_multiplier * max(float(np.nanpercentile(g.O[:, prof["quiet_hours"]], 95)), 1.0) if g.has_occ else None
    ps = people_share(g, E, Oq, windows, cfg, sig_q, duty) if g.has_occ else {"beta": None, "controls": {}, "per_window": {}}
    findings: list[Finding] = []
    assess: dict[str, dict] = {}
    for name in ("morning", "evening"):
        if not g.has_occ:
            assess["early_start" if name == "morning" else "late_stop"] = {
                "label": "Səhər erkən start" if name == "morning" else "Axşam gec dayanma",
                "status": "qiymətləndirilmədi: insan sayı məlumatı yoxdur (naməlum ≠ 0)", "elevated_share": None}
            continue
        fd, st = schedule_window_rule(g, f, prof, E, Oq, sig_q, ps, name, windows[name], cfg)
        assess["early_start" if name == "morning" else "late_stop"] = st
        if fd:
            findings.append(fd)
    steps, st = step_rule(g, prof, E, cfg)
    assess["baseload_step"] = st
    findings += steps
    step_by_day = np.zeros(g.D)
    for s in steps:
        for d in s.days:
            step_by_day[g.days.get_loc(d)] = s.evidence["step_kwh_h"]
    nwf, nst = nonwork_rules(g, prof, E, Oq, sig_q, ps, cfg)
    explained_items = list(nst.pop("_explained", []))
    assess.update(nst)
    findings += nwf
    if g.has_occ and ps.get("beta"):
        typ = nanmedian_safe(g.O[g.W], axis=0)
        late_h = [h for h in range(prof["system_stop"], 24)]
        for d in np.where(g.W)[0]:
            hrs = [h for h in late_h if not np.isnan(g.O[d, h]) and g.O[d, h] > max(duty, 3 * typ[h])]
            if not hrs:
                continue
            dO = np.clip(g.O[d, hrs] - Oq[d], 0, None)
            act = float(np.nansum(g.Y[d, hrs]))
            x = float(np.nansum(g.Y[d, hrs] - E[d]))
            expl = float(min(ps["beta"] * dO.sum(), max(x, 0)))
            explained_items.append({
                "date": str(g.days[d].date()), "daypart": "axşam", "hours": f"{hrs[0]:02d}:00–{hrs[-1]:02d}:59", "actual_kwh": act,
                "expected_typical_occupancy_kwh": float(E[d] * len(hrs)), "expected_with_occupancy_kwh": float(E[d] * len(hrs) + ps["beta"] * dO.sum()),
                "mean_occupancy": float(np.nanmean(g.O[d, hrs])), "explained_kwh": expl, "unexplained_kwh": float(max(x - expl, 0)),
                "reason": "Gec iş: iş saatından sonra binada adi gündən çox adam var", "confidence": "Yüksək"})
    nf, st = night_rule(g, prof, E, sig_q, cfg)
    assess["night_schedule"] = st
    findings += nf
    hf, st, week_info = hvac_rule(g, prof, step_by_day, ps.get("beta"), np.full(g.n, np.inf), cfg)
    assess["hvac_period"] = st
    findings += hf

    # ---------------------------------------------------------------- ledger: one owner per kWh, capped per hour
    Y = np.nan_to_num(f.energy_kwh.values.astype(float))
    # empty-building floor: the lower of the day's quiet level and the local (+/-7 days) 20th percentile, net of a step;
    # a finding may define a lower own reference (e.g. empty daytime on control holidays)
    E_loc = pd.Series(E).rolling(15, center=True, min_periods=5).quantile(0.2).values
    E_floor = np.minimum(E, np.where(np.isnan(E_loc), E, E_loc))
    floor = np.zeros(g.n)
    for d in range(g.D):
        for h in range(24):
            r = g.R[d, h]
            if r >= 0:
                floor[r] = max(E_floor[d] - step_by_day[d], 0.0)
    for fd in findings:
        if fd.ref_floor is not None:
            floor = np.where(np.isnan(fd.ref_floor), floor, np.minimum(floor, np.clip(fd.ref_floor, 0, None)))
    cap = np.clip(Y - floor, 0, None)
    raw_total = {id(fd): fd.excess for fd in findings}
    for cat in LEDGER_ORDER:
        for fd in [x for x in findings if x.category == cat]:
            fd.alloc = np.minimum(fd.alloc, cap)
            cap = cap - fd.alloc
    findings = [fd for fd in findings if fd.excess > 0]
    for fd in findings:
        fd.confidence = _confidence(fd, cfg)
    # ---------------------------------------------------------------- selection (<= 25), priority = energy x confidence
    order = sorted(findings, key=lambda x: -(x.excess * x.confidence["score"]))
    fp6 = (fingerprint or "000000")[:6].upper()
    for i, fd in enumerate(order, 1):
        fd.rank = i
        fd.selected = i <= cfg.max_findings
        fd.fid = f"WA-{fp6}-{i:02d}"
    official = [x for x in order if x.selected]
    off_alloc = np.zeros(g.n)
    owner = np.full(g.n, "", dtype=object)
    cat_alloc = {c: np.zeros(g.n) for c in LEDGER_ORDER}
    for fd in official:
        off_alloc += fd.alloc
        cat_alloc[fd.category] += fd.alloc
        nz = fd.alloc > 0
        owner[nz] = np.where(owner[nz] == "", fd.fid, owner[nz] + "+" + fd.fid)
    eligible = np.clip(Y - floor, 0, None)
    checks = {"per_interval_within_eligible": bool(np.all(off_alloc <= eligible + 1e-6)),
              "official_findings_sum_kwh": float(sum(x.excess for x in official)),
              "ledger_official_sum_kwh": float(off_alloc.sum()),
              "trimmed_by_ledger_kwh": float(sum(raw_total.get(id(x), x.excess) - x.excess for x in findings))}
    checks["official_matches_ledger"] = abs(checks["official_findings_sum_kwh"] - checks["ledger_official_sum_kwh"]) < 1e-6
    valid = f.valid_energy.astype(bool).values
    expected = pd.Series(np.where(valid, Y - off_alloc, np.nan), index=f.index)
    if v1_expected is not None:
        expected = expected.fillna(v1_expected)

    # ---------------------------------------------------------------- "Əlavə araşdırılmalı" (not in any total)
    additional = []
    if week_info:
        devs = np.array([w["deviation"] for w in week_info])
        med, sd = float(np.median(devs)), mad_sd(devs)
        hv_starts = {fd.start for fd in official if fd.category == "hvac_period"}
        for w in week_info:
            z = (w["deviation"] - med) / sd if sd > 0 else 0.0
            if w["week_start"] in hv_starts:
                continue
            if 1.5 <= z < cfg.snr_min and w["positive_days"] >= cfg.week_min_positive_days:
                additional.append({"period": w["week_start"], "daypart": "iş saatları", "deviation": w["deviation"], "z": z,
                                   "temp_c": w["temp_c"], "decision": "Əlavə araşdırılmalı",
                                   "text": f"İş saatlarında oxşar havaya nisbətən {w['deviation']:+.0%} (adi yayılma ±{sd:.0%}); "
                                           f"{z:.2f}σ — rəsmi hədd {cfg.snr_min:g}σ-dan aşağıdır, sübut zəifdir."})
            elif z <= -cfg.snr_min:
                additional.append({"period": w["week_start"], "daypart": "iş saatları", "deviation": w["deviation"], "z": z,
                                   "temp_c": w["temp_c"], "decision": "İsraf deyil (az sərf)",
                                   "text": f"İş saatlarında oxşar havaya nisbətən {w['deviation']:+.0%} az sərf olunub: əgər bu həftənin rejimi "
                                           "digər həftələrə tətbiq olunsa, əlavə qənaət potensialı ola bilər (rəsmi cəmə daxil deyil)."})

    # ---------------------------------------------------------------- outputs
    events, event_rows = [], {}
    for fd in order:
        cx = _context(fd, f)
        exp_kwh = cx["actual"] - fd.excess
        events.append({
            "eid": fd.fid, "kind": "recurring" if fd.category in ("early_start", "late_stop", "nonwork_schedule", "baseload_step")
            else ("spike" if len(fd.days) == 1 else "period"),
            "series": fd.category, "daypart": fd.daypart, "start": fd.start, "end": fd.end, "hours": int(len(cx["rows"])),
            "days": len(fd.days), "actual_kwh": cx["actual"], "expected_kwh": exp_kwh, "excess_kwh": fd.excess,
            "excess_low_kwh": min(fd.excess_low, fd.excess), "excess_high_kwh": max(fd.excess_high, fd.excess),
            "rel_excess": fd.excess / exp_kwh if exp_kwh > 0 else None, "z": float(fd.snr or 0.0),
            "confidence": fd.confidence["score"],
            "methods": {"baselines": {k: float(v) for k, v in fd.alternatives.items()}, "knn_excess_kwh": None,
                        "knn_comparables_per_hour": None, "agreeing_methods": None, "total_methods": None,
                        "isolation_forest_share": None, "cusum_score": float(fd.snr or 0.0), "trend_slope_kwh_per_day": None,
                        "comparison_basis": fd.comparison_basis},
            "context": cx["context"],
            "hypothesis": {"cause": fd.cause, "confirmation": fd.confirmation, "prevention": fd.prevention,
                           "inference": [fd.comparison_basis], "status": "Təsdiqlənməlidir"},
            "evidence_short": f"{fd.evidence_short} [{fd.fid}]", "selected": fd.selected, "rank": fd.rank,
            "category": fd.category, "category_label": fd.label, "category_group": CAT_GROUP[fd.category],
            "measure": fd.measure, "confidence_level": fd.confidence["level"], "confidence_reasons": fd.confidence["reasons"],
            "engine": ENGINE_VERSION,
        })
        event_rows[fd.fid] = [int(r) for r in cx["rows"]]
    sav = scenario_savings(events, cfg, tariff)
    total_kwh = float(Y[valid].sum())
    official_kwh = float(off_alloc.sum())
    for sc in sav["scenarios"].values():
        sc["share_of_consumption"] = sc["total_annual_kwh"] / total_kwh if total_kwh else None
    by_cat: dict[str, float] = {}
    for fd in official:
        by_cat[CAT_GROUP[fd.category]] = by_cat.get(CAT_GROUP[fd.category], 0.0) + fd.excess
    months = pd.Series(off_alloc, index=f.ts).groupby(f.ts.dt.to_period("M").values).sum()
    act_m = pd.Series(np.where(valid, Y, 0.0), index=f.ts).groupby(f.ts.dt.to_period("M").values).sum()
    monthly = [{"period": str(p), "label": str(p), "actual_kwh": float(act_m[p]), "official_kwh": float(months[p]),
                "recurring_kwh": float(pd.Series(sum(cat_alloc[c] for c in ("early_start", "late_stop", "baseload_step", "nonwork_schedule")),
                                                 index=f.ts)[f.ts.dt.to_period("M").values == p].sum()),
                "temporary_kwh": 0.0} for p in months.index]
    for m in monthly:
        m["temporary_kwh"] = m["official_kwh"] - m["recurring_kwh"]
        m["baseline_kwh"] = m["actual_kwh"] - m["official_kwh"]     # expected = actual - official waste
    ledger = pd.DataFrame({"ts": f.ts.values, "actual_kwh": Y, "expected_kwh": expected.values, "empty_level_kwh": floor,
                           "eligible_excess_kwh": eligible, "official_waste_kwh": off_alloc, "finding_ids": owner,
                           **{f"{c}_kwh": cat_alloc[c] for c in LEDGER_ORDER}})
    comparison = None
    if v1_events is not None:
        v1sel = [e for e in v1_events if e.get("selected")]
        comparison = {"v1_selected": len(v1sel), "v2_official": len(official),
                      "v1_total_kwh": float(sum(e["excess_kwh"] for e in v1sel)), "v2_total_kwh": official_kwh,
                      "rows": [], "only_v2": [], "note": "V1 (ML baza xətti) ehtiyat mühərrik kimi saxlanılır; rəsmi nəticə Audit mühərrikinindir."}
    intel_findings = []
    for ev, fd in zip(events, order):
        rr = event_rows[fd.fid]
        first = int(rr[0]) if rr else 0
        rep_ts = f.ts.iloc[first] if rr else pd.Timestamp(fd.start)
        intel_findings.append({
            "fid": fd.fid, "detector": "recurring" if ev["kind"] == "recurring" else "temporary", "category": fd.category,
            "category_label": fd.label, "start": fd.start, "end": fd.end, "daypart": fd.daypart, "days": len(fd.days),
            "hours": ev["hours"], "actual_kwh": ev["actual_kwh"], "comparison_kwh": ev["expected_kwh"],
            "comparison_basis": fd.comparison_basis, "raw_excess_kwh": raw_total.get(id(fd), fd.excess), "excess_kwh": fd.excess,
            "rel_excess": ev["rel_excess"], "money_waste_azn": fd.excess * tariff if tariff is not None else None,
            "snr": fd.snr, "noise": {"noise_kwh": float(fd.evidence.get("noise_kwh") or 0.0), "method": fd.comparison_basis,
                                     "reliable": True, "n_windows": 0},
            "placebo_p": None, "confidence": fd.confidence, "selected": fd.selected, "rank": fd.rank,
            "official_eligible": True, "rejection": None if fd.selected else f"25 rəsmi tapıntı limitindən kənar (sıra {fd.rank})",
            "cause": {"text": fd.cause, "status": "Təsdiqlənməlidir", "confirmation": fd.confirmation, "prevention": fd.prevention},
            "evidence": {**{k: v for k, v in fd.evidence.items() if k != "natural_experiment"},
                         "range_kwh": [fd.excess_low, fd.excess_high], "alternative_baselines_kwh": fd.alternatives,
                         "mean_temp_c": ev["context"]["mean_temp_c"], "mean_occupancy": ev["context"]["mean_occupancy"]},
            "evidence_short": ev["evidence_short"], "v1_eid": fd.fid, "rate_key": fd.measure,
            "allocation_range": {"start": fd.start, "end": fd.end, "intervals": ev["hours"]},
            "replay": {"date": str(rep_ts.date()), "hour": int(rep_ts.hour), "at": rep_ts.strftime("%Y-%m-%dT%H:00"),
                       "link": f"/live?at={rep_ts.strftime('%Y-%m-%dT%H:00')}&scenario=replay&finding={fd.fid}",
                       "spatial_note": "Ölçmə bina səviyyəsindədir; 3D görüntüdə yer simulyasiyadır.",
                       "temperature_c": float(f.temperature.iloc[first]) if rr else None,
                       "occupancy": float(f.occupancy.iloc[first]) if rr and bool(f.has_occupancy.any()) else None,
                       "workday": bool(f.is_workday.iloc[first]) if rr else None,
                       "actual_kwh": float(f.energy_kwh.iloc[first]) if rr else None},
        })
    v2sc = {}
    for sk, sc in sav["scenarios"].items():
        v2sc[sk] = {"label": sc["label"], "implementation_rate": float(np.mean([i["recovery"] for i in sc["items"]])) if sc["items"] else 0.0,
                    "eligible_waste_kwh": official_kwh, "preventable_kwh": official_kwh,
                    "energy_saving_kwh": sc["total_annual_kwh"],
                    "money_saving_azn": sc["total_annual_azn"],
                    "items": [{"fid": e["eid"], "category": e["category"], "eligible_kwh": e["excess_kwh"], "preventable_kwh": e["excess_kwh"],
                               "rate": next(i["recovery"] for i in sc["items"] if i["key"] == e["measure"]),
                               "saved_kwh": e["excess_kwh"] * next(i["recovery"] for i in sc["items"] if i["key"] == e["measure"]),
                               "saved_azn": (e["excess_kwh"] * next(i["recovery"] for i in sc["items"] if i["key"] == e["measure"]) * tariff)
                               if tariff is not None else None} for e in events if e["selected"]]}
    intel = {
        "status": "ok", "engine_version": ENGINE_VERSION, "authoritative": True,
        "official_findings": intel_findings[:len(official)], "all_candidates": intel_findings,
        "totals": {"official_kwh": official_kwh, "all_candidates_kwh": float(sum(x.excess for x in order)),
                   "difference_kwh": float(sum(x.excess for x in order)) - official_kwh,
                   "recurring_kwh": float(sum(x.excess for x in official if x.category in ("early_start", "late_stop", "baseload_step", "nonwork_schedule"))),
                   "temporary_kwh": float(sum(x.excess for x in official if x.category not in ("early_start", "late_stop", "baseload_step", "nonwork_schedule"))),
                   "official_money_azn": official_kwh * tariff if tariff is not None else None, "by_category": by_cat,
                   "total_consumption_kwh": total_kwh, "waste_share": official_kwh / total_kwh if total_kwh else None,
                   "note": "Rəsmi cəm yalnız rəsmi (≤25) tapıntılardır və saatlıq enerji bölgüsündən hesablanır."},
        "monthly": monthly, "ledger_checks": checks, "recurring_assessments": assess,
        "savings": {"scenarios": v2sc, "tariff_azn_per_kwh": tariff,
                    "category_rate_factor": {k: v["base"] for k, v in cfg.measure_rates.items()},
                    "assumptions": ["İcra faizləri tədbirin effektivliyi haqqında dəyişdirilə bilən fərziyyələrdir.",
                                    "Qənaət keçmiş israfın icra faizinə vurulmasıdır; gələcək nəticə zəmanət deyil."],
                    "comfort": {k: m["comfort"] for k, m in MEASURES.items()}},
        "schedule_profile": {"work_hours": [ws, we], "system_start": prof["system_start"], "system_stop": prof["system_stop"],
                             "quiet_hours": prof["quiet_hours"], "quiet_level_kwh_h": prof["quiet_level"],
                             "active_threshold_kwh_h": prof["threshold"], "hourly_noise_kwh": sig_q},
        "people_share": {"kwh_per_person_h": ps.get("beta"), "band": [ps.get("beta_low"), ps.get("beta_high")],
                         "learned_from": ps.get("per_window"),
                         "note": "Sistemlərin vaxtında söndüyü/başladığı nəzarət günlərindən öyrənilib (təbii eksperiment)."},
        "hvac_weeks": week_info, "comparison_v1": comparison,
        "building_profile": bprof,
        "explained_increases": {"items": sorted(explained_items, key=lambda x: x["date"]), "count": len(explained_items),
                                "total_explained_kwh": float(sum(x["explained_kwh"] for x in explained_items)),
                                "note": "İnsan sayı ilə izah olunan artımlar israf sayılmır və rəsmi cəmə daxil edilmir."},
        "additional_candidates": additional,
        "assumptions": [
            f"Boş bina səviyyəsi: hər günün {prof['quiet_hours'][0]:02d}:00–{prof['quiet_hours'][-1]:02d}:59 saatlarının ortası (məlumatdan).",
            f"Sistemlərin iş günü başlama/dayanma saatı median profildən: {prof['system_start']:02d}:00 / {prof['system_stop']:02d}:00.",
            "İnsan sayı ilə izah olunan enerji (adam payı) israf sayılmır; naməlum insan sayı sıfır qəbul edilmir.",
            "Fasiləsiz pillə yalnız eyni temperaturda təsdiqlənmiş dəyişmə nöqtələri ilə qəbul olunur."],
        "limitations": [
            "Ölçmə bina səviyyəsindədir: səbəb avadanlıq səviyyəsində təsdiqlənmiş fakt deyil, ehtimaldır.",
            "Etibar səviyyəsi sübutların sənədləşdirilmiş çəkili balıdır, kalibrlənmiş ehtimal deyil.",
            "Avadanlıq qruplarının illik istehlakı saatlıq telemetriya deyil; tapıntılara yalnız ehtimal olunan səbəb kimi bağlanır."],
        "timings_s": round(time.perf_counter() - t0, 2),
    }
    return {"events": events, "event_rows": event_rows, "expected": expected, "savings": sav, "intel": intel, "ledger": ledger,
            "official": official}
