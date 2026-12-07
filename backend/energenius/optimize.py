"""Smart Building optimization layer: turns a completed analysis into recommendations and an hourly savings simulation.

Deterministic, computed from the active analysis only (hourly series, findings, the hours each finding covers).
Five mechanisms, in two groups that are never mixed up:

  Data-supported waste prevention (each detected finding is avoided by exactly one mechanism)
    calendar     building calendar -> BMS: non-working-day / holiday "empty building" mode   (rule, blocked from day 1)
    rules        preventive HVAC rules: interlock, deadband, setpoint limits, schedules        (rule, blocked from day 1)
    maintenance  AI anomaly detection -> work order: the fault is caught after a few days and   (alarm + repair delay)
                 repaired; the waste before the repair is NOT counted as avoided
  Additional optimization potential (scenario, based on stated assumptions)
    occupancy    occupancy-based zone control on the occupancy-independent load
    climate      seasonal setpoint band (+1 °C summer, -1 °C winter), from the measured temperature sensitivity

Overlap: findings remove only the excess part of an hour (actual - expected), one finding at a time within the hour's
remaining excess; occupancy and climate act on the expected (normal) part. An hour's optimized value never drops
below zero, so totals reconcile exactly: optimized = actual - avoided, per hour, month and in total.
Savings are estimates for the analysed period, never presented as achieved, never annualised from a partial period.
"""
from __future__ import annotations

from typing import Any

import numpy as np
import pandas as pd
from pydantic import BaseModel, Field

MONTHS_AZ = ["Yanvar", "Fevral", "Mart", "Aprel", "May", "İyun", "İyul", "Avqust", "Sentyabr", "Oktyabr", "Noyabr", "Dekabr"]

MECHANISMS = {
    "calendar": {"name": "Bina təqvimi əsaslı iş rejimi", "group": "data",
                 "does": "Qeyri-iş və bayram günlərində bina avtomatik boş bina rejiminə keçir."},
    "rules": {"name": "Qoruyucu iqlim qaydaları", "group": "data",
              "does": "İsitmə/soyutma kilidi, ölü zona, setpoint hədləri və söndürmə cədvəlləri israfın qarşısını əvvəlcədən alır."},
    "maintenance": {"name": "Anomaliya aşkarlama və texniki xidmət", "group": "data",
                    "does": "Sistem sapmanı bir neçə gündə tutur, iş sifarişi açır; təmirə qədərki itki qənaətə daxil edilmir."},
    "occupancy": {"name": "Doluluğa əsaslanan zona idarəsi", "group": "extra",
                  "does": "Boş zonada qeyri-vacib işıq söndürülür, ventilyasiya minimuma, iqlim boş rejimə keçir."},
    "climate": {"name": "Mövsümi temperatur zolağı", "group": "extra",
                "does": "Yayda setpoint 1 °C yuxarı, qışda 1 °C aşağı — komfort zolağının daxilində."},
}

TEAM = {"calendar": "Bina idarəsi + BMS operatoru", "rules": "BMS operatoru", "maintenance": "Texniki xidmət"}

# Diagnostic categories: (title, recommended action, mechanism, success metric). Hypotheses, not confirmed faults.
CATEGORIES: dict[str, tuple[str, str, str, str]] = {
    "weekend_base": ("Qeyri-iş günlərində artıq yük",
                     "BMS-də qeyri-iş günü cədvəli: AHU söndürülür, ümumi zonada işıq 30%, rozetka qrupları ayrılır; bina təqvimi BMS-ə avtomatik ötürülür.",
                     "calendar", "Qeyri-iş günü yükü ≤ iş günü gecəsi + 2 kVt"),
    "holiday": ("Bayram günlərində iş rejimi",
                "Bayram günlərini BMS təqviminə əlavə edin; bayramda bina boş bina rejimində işləsin.",
                "rules", "Qeyri-iş günü yükü ≤ iş günü gecəsi + 2 kVt"),
    "weekend_cooling": ("Qeyri-iş günlərində soyutma",
                        "Soyutmanı qeyri-iş günü cədvəlinə bağlayın (boş binada 28 °C).",
                        "rules", "Qeyri-iş günü yükü ≤ iş günü gecəsi + 2 kVt"),
    "weekend_extra": ("Qeyri-iş günlərində əlavə yük",
                      "Qeyri-iş günü cədvəlini yoxlayın; boş binada qeyri-vacib yükləri avtomatik söndürün.",
                      "rules", "Qeyri-iş günü yükü ≤ iş günü gecəsi + 2 kVt"),
    "overnight": ("Gecə və iş saatlarından kənar artıq yük",
                  "Söndürmə cədvəlini yoxlayın; qeyri-vacib yükləri iş saatından sonra avtomatik söndürün.",
                  "rules", "Gecə yükü ≤ adi gecə səviyyəsi + 2 kVt"),
    "chiller": ("Soyutma səmərəliliyinin tədricən düşməsi",
                "Çilleri yoxlayın: kondensatoru təmizləyin, freon təzyiqini ölçün, COP-u bərpa edin.",
                "maintenance", "Xəbərdarlıqdan düzəlişə ≤ {repair} iş günü"),
    "central_cooling": ("Həddən artıq soyutma",
                        "Mərkəzi soyutma setpoint-ini 24–25 °C-yə qaytarın, VAV damperlərini yoxlayın.",
                        "rules", "Eyni temperaturda iş saatı yükü normaldan ≤ +10%"),
    "user_cooling": ("Otaq kondisionerlərində çox aşağı temperatur",
                     "VRF pultlarında minimum 24 °C kilidi qoyun.",
                     "rules", "Eyni temperaturda iş saatı yükü normaldan ≤ +10%"),
    "simultaneous": ("Eyni vaxtda isitmə və soyutma",
                     "Qazanxananı xarici 24 saatlıq orta 15 °C-dən yuxarı olanda söndürün, çilleri 18 °C-dən aşağı kilidləyin, ən az 3 °C ölü zona saxlayın.",
                     "rules", "Eyni temperaturda iş saatı yükü normaldan ≤ +10%"),
    "delayed_heating": ("Mərkəzi isitmənin gecikməsi",
                        "Qazanxananın və radiatorların işini yoxlayın; soyuq otaqları düzəldin.",
                        "maintenance", "Xəbərdarlıqdan düzəlişə ≤ {repair} iş günü"),
    "heaters": ("Ehtimal olunan fərdi elektrik qızdırıcıları",
                "Mərkəzi isitmənin işini yoxlayın; qızdırıcı rozetkalarına smart-rozetka limiti tətbiq edin.",
                "maintenance", "Xəbərdarlıqdan düzəlişə ≤ {repair} iş günü"),
    "continuous": ("Gecə-gündüz davam edən əlavə yük",
                   "Qızdırıcı və rozetka qruplarını iş saatından sonra (19:00) avtomatik söndürün.",
                   "maintenance", "Xəbərdarlıqdan düzəlişə ≤ {repair} iş günü"),
}


class OptimizeParams(BaseModel):
    enabled: dict[str, bool] = Field(default_factory=lambda: {k: True for k in MECHANISMS})
    excluded_findings: list[str] = Field(default_factory=list, max_length=200)
    rule_effectiveness: float = Field(0.9, ge=0, le=1)        # share of rule-preventable waste a BMS rule blocks
    repair_days: int = Field(2, ge=0, le=30)                  # working days from alarm to repair
    alarm_k: float = Field(1.5, ge=0.5, le=5)                 # alarm: 3-day median residual > k x sigma
    vacancy_extra: float = Field(0.10, ge=0, le=0.6)          # zones empty even in staffed hours
    controllable_share: float = Field(0.5, ge=0, le=1)        # share of the empty zone's load that is controlled
    setpoint_share: float = Field(0.5, ge=0, le=1)            # share of the temperature sensitivity credited
    setpoint_shift_c: float = Field(1.0, ge=0, le=3)          # +x °C in summer, -x °C in winter
    winter_below_c: float = Field(12.0, ge=-10, le=20)        # 24 h mean outdoor temperature thresholds
    summer_above_c: float = Field(18.0, ge=5, le=35)
    deadband_c: float = Field(3.0, ge=3, le=8)                # heating/cooling deadband (never below 3 °C)
    tariff_azn_per_kwh: float = Field(0.125, ge=0, le=10)     # assumption, editable
    staff: int | None = Field(None, ge=1, le=100000)


def _rolling_median3(x: np.ndarray) -> np.ndarray:
    return pd.Series(x).rolling(3, min_periods=3).median().to_numpy()


def _classify(e: dict, resid: np.ndarray, hours: np.ndarray, days: np.ndarray, rows: np.ndarray, work_start: int) -> str:
    dp = e["daypart"]
    t = e["context"].get("mean_temp_c")
    t = 15.0 if t is None else float(t)
    span = (pd.Timestamp(e["end"]) - pd.Timestamp(e["start"])).days + 1
    if dp == "qeyri-iş günü":
        if span > 60:
            return "weekend_base"
        if t >= 22:
            return "weekend_cooling"
        if (pd.DatetimeIndex(np.unique(days[rows])).dayofweek < 5).any():
            return "holiday"                                  # a non-working weekday: the holiday calendar was not applied
        return "continuous" if t <= 12 else "weekend_extra"   # cold weekends: heaters left on
    if dp in ("gecə", "səhər tezdən", "axşam"):
        return "overnight"
    if dp != "iş saatları":
        return "continuous"
    r = resid[rows]
    h = hours[rows]
    first = r[h == work_start].mean() if (h == work_start).any() else 0.0
    mid = r[h > work_start].mean() if (h > work_start).any() else 0.0
    central = mid > 0 and first > 0.4 * mid                 # load already elevated before people arrive
    if t >= 20:
        d = pd.Series(r).groupby(days[rows]).mean().to_numpy()
        n = len(d)
        if n >= 6 and d[-(n // 3):].mean() > 1.4 * max(d[: n // 3].mean(), 1e-9) and d[-(n // 3):].mean() > 0:
            return "chiller"                                  # excess grows over the period: degradation, then repair
        return "central_cooling" if central else "user_cooling"
    if t <= 12:
        return "delayed_heating" if central else "heaters"
    return "simultaneous"


def optimize(r: dict, ts: dict, event_rows: dict[str, list[int]], p: OptimizeParams, staff_cfg: int | None = None) -> dict[str, Any]:
    f = pd.DataFrame({"ts": pd.to_datetime(ts["ts"]), "actual": ts["actual"], "expected": ts["expected"],
                      "temperature": ts["temperature"], "workday": ts["workday"], "train": ts.get("train") or [1] * len(ts["ts"])})
    occ = ts.get("occupancy")
    f["occupancy"] = occ if occ is not None else np.nan
    valid = f.actual.notna().to_numpy()
    act = f.actual.fillna(0).to_numpy(float)
    exp = f.expected.fillna(0).to_numpy(float)
    resid = np.where(valid, act - exp, 0.0)
    hours = f.ts.dt.hour.to_numpy()
    days = f.ts.dt.normalize().to_numpy()
    cfg = r.get("building_configuration") or {}
    ws, we = int(cfg.get("work_start_hour", 8)), int(cfg.get("work_end_hour", 18))
    work = (f.workday.to_numpy() == 1) & (hours >= ws) & (hours < we) & valid
    n = len(f)
    in_event = np.zeros(n, bool)
    for rows in event_rows.values():
        in_event[np.asarray(rows, int)] = True

    # ---------------- data-supported: one mechanism per finding, within each hour's remaining excess
    remaining = np.clip(resid, 0, None)
    avoided = {k: np.zeros(n) for k in MECHANISMS}
    clean_work = work & ~in_event & (f.train.to_numpy() == 1)
    recs = []
    sel = sorted((e for e in r["events"] if e["selected"]), key=lambda e: -e["excess_kwh"])
    for e in sel:
        rows = np.asarray(event_rows.get(e["eid"], []), int)
        if not len(rows):
            continue
        cat = _classify(e, resid, hours, days, rows, ws)
        title, action, mech, kpi = CATEGORIES[cat]
        kpi = kpi.format(repair=p.repair_days)
        included = e["eid"] not in p.excluded_findings and p.enabled.get(mech, True)
        pos = np.clip(resid[rows], 0, None)
        scale = max(e["excess_kwh"], 0) / pos.sum() if pos.sum() > 0 else 0.0
        prevention: dict[str, Any]
        if mech == "maintenance":
            # alarm: 3-day rolling median of the finding's mean hourly residual exceeds k x sigma of comparable clean hours
            same = clean_work if e["daypart"] == "iş saatları" else (~in_event & valid)
            sig = float(np.median(np.abs(resid[same] - np.median(resid[same]))) * 1.4826) if same.any() else 0.0
            ev_days = pd.Series(resid[rows]).groupby(days[rows]).mean()
            med3 = _rolling_median3(ev_days.to_numpy())
            hit = np.where(med3 > p.alarm_k * sig)[0]
            if len(hit):
                a_idx = int(hit[0])
                fix_idx = a_idx + p.repair_days
                day_list = list(ev_days.index)
                after = set(day_list[fix_idx + 1:]) if fix_idx + 1 < len(day_list) else set()
                mask = np.array([d in after for d in days[rows]])
                prevention = {"mode": "alarm", "alarm_day": a_idx + 1, "alarm_date": str(pd.Timestamp(day_list[a_idx]).date()),
                              "fix_date": str(pd.Timestamp(day_list[min(fix_idx, len(day_list) - 1)]).date()), "event_days": len(day_list)}
            else:
                mask = np.zeros(len(rows), bool)
                prevention = {"mode": "alarm", "alarm_day": None, "event_days": int(ev_days.size)}
            want = pos * scale * mask
        else:
            want = pos * scale * p.rule_effectiveness
            prevention = {"mode": "rule"}
        got = np.minimum(want, remaining[rows]) if included else np.zeros(len(rows))
        if included:
            remaining[rows] -= got
            avoided[mech][rows] += got
        recs.append({"eid": e["eid"], "category": cat, "title": title, "action": action, "mechanism": mech,
                     "mechanism_name": MECHANISMS[mech]["name"], "team": TEAM[mech], "kpi": kpi,
                     "start": e["start"], "end": e["end"], "daypart": e["daypart"], "excess_kwh": e["excess_kwh"],
                     "actual_kwh": e["actual_kwh"], "expected_kwh": e["expected_kwh"], "confidence": e["confidence"],
                     "evidence": e.get("evidence_short"), "mean_temp_c": e["context"].get("mean_temp_c"),
                     "prevention": prevention, "avoidable_kwh": float(want.sum()), "avoided_kwh": float(got.sum()),
                     "included": included})

    # ---------------- additional potential: occupancy-based zone control (working hours, expected part)
    occ_info: dict[str, Any] = {"available": False}
    has_occ = occ is not None and f.occupancy[work].notna().sum() > 48
    if has_occ:
        ow = f.occupancy.to_numpy(float)
        sub = clean_work & ~np.isnan(ow)
        if sub.sum() > 48:
            slope, intercept = np.polyfit(ow[sub], act[sub], 1)
            base_load = max(float(intercept), 0.0)
            staff, src = (p.staff, "İstifadəçi") if p.staff else ((staff_cfg, "Bina konfiqurasiyası") if staff_cfg else
                                                                 (int(np.nanpercentile(ow, 99)), "Datadan (müşahidə olunan maksimum)"))
            absent = np.clip(1 - ow / staff, 0, 1)
            typical_absent = float(np.nanmedian(absent[work]))
            empty = np.clip(p.vacancy_extra + np.clip(absent - typical_absent, 0, None), 0, 1)
            pot = np.where(work & ~np.isnan(ow), np.minimum(base_load, exp) * p.controllable_share * empty, 0.0)
            if p.enabled.get("occupancy", True):
                avoided["occupancy"] = pot
            occ_info = {"available": True, "base_load_kw": base_load, "kwh_per_person": float(slope), "staff": staff,
                        "staff_source": src, "typical_occupancy": float(np.nanmedian(ow[work])),
                        "mean_empty_share": float(empty[work].mean()), "work_hours": int(work.sum()), "potential_kwh": float(pot.sum())}

    # ---------------- additional potential: seasonal setpoint band, from the measured temperature sensitivity
    t24 = f.temperature.rolling(24, min_periods=12).mean().to_numpy()
    tmp = f.temperature.to_numpy(float)
    grp = pd.Series(exp).groupby([hours, f.workday.to_numpy()]).transform("mean").to_numpy()
    cool = (t24 > p.summer_above_c) & valid
    heat = (t24 < p.winter_below_c) & valid
    sens = {}
    for key, m in (("cooling", cool), ("heating", heat)):
        sens[key] = float(np.polyfit(tmp[m], (exp - grp)[m], 1)[0]) if m.sum() > 48 else 0.0
    cool_rate = max(sens["cooling"], 0.0)          # kWh per hour per °C (load rises with outdoor heat)
    heat_rate = max(-sens["heating"], 0.0)         # load rises as it gets colder
    clim = np.zeros(n)
    clim[cool] = cool_rate * p.setpoint_shift_c * p.setpoint_share
    clim[heat] = heat_rate * p.setpoint_shift_c * p.setpoint_share
    clim = np.minimum(clim, exp * 0.25)            # a 1-3 °C band shift never removes more than a quarter of normal load
    if p.enabled.get("climate", True):
        avoided["climate"] = clim

    # ---------------- reconcile per hour
    extra = avoided["occupancy"] + avoided["climate"]
    extra = np.minimum(extra, np.clip(exp, 0, None) * 0.5)
    scale_x = np.divide(extra, avoided["occupancy"] + avoided["climate"], out=np.zeros(n), where=(avoided["occupancy"] + avoided["climate"]) > 0)
    avoided["occupancy"] *= scale_x
    avoided["climate"] *= scale_x
    total_av = sum(avoided.values())
    total_av = np.where(valid, np.minimum(total_av, act), 0.0)
    optimized = np.where(valid, act - total_av, np.nan)

    mon = f.ts.dt.to_period("M")
    monthly = []
    for per, idx in pd.Series(np.arange(n)).groupby(mon.to_numpy()):
        i = idx.to_numpy()
        a_, o_ = float(act[i][valid[i]].sum()), float(np.nansum(optimized[i]))
        monthly.append({"period": str(per), "label": f"{MONTHS_AZ[per.month - 1][:3]}", "label_full": f"{MONTHS_AZ[per.month - 1]} {per.year}",
                        "actual": a_, "optimized": o_, "saved": a_ - o_, "by_mechanism": {k: float(v[i].sum()) for k, v in avoided.items()}})
    actual_total = float(act[valid].sum())
    saved_total = float(total_av.sum())
    mech = []
    for k, m in MECHANISMS.items():
        avail = not ((k == "occupancy" and not occ_info["available"]) or (k == "climate" and cool.sum() + heat.sum() <= 48))
        mech.append({"key": k, **m, "enabled": p.enabled.get(k, True), "available": avail, "kwh": float(avoided[k].sum()),
                     "findings": sum(1 for x in recs if x["mechanism"] == k)})
    data_kwh = sum(x["kwh"] for x in mech if x["group"] == "data")
    extra_kwh = sum(x["kwh"] for x in mech if x["group"] == "extra")

    # ---------------- climate modes and schedule profiles (for the modules)
    mode = np.where(t24 < p.winter_below_c, "winter", np.where(t24 > p.summer_above_c, "summer", "transition"))
    day_mode = pd.Series(mode).groupby(days).agg(lambda s: s.value_counts().index[0])
    period = r["dataset_period"]
    last_mode = str(mode[np.where(valid)[0][-1]]) if valid.any() else "transition"
    wd = f.workday.to_numpy() == 1
    prof = {}
    for key, m in (("work", wd), ("nonwork", ~wd)):
        mm = m & valid
        prof[key] = {"actual": pd.Series(act[mm]).groupby(hours[mm]).mean().reindex(range(24)).fillna(0).tolist(),
                     "optimized": pd.Series(optimized[mm]).groupby(hours[mm]).mean().reindex(range(24)).fillna(0).tolist(),
                     "days": int(pd.Series(days[mm]).nunique())}
    nonwork_weekdays = sorted({str(pd.Timestamp(d).date()) for d, w, dow in zip(days, wd, f.ts.dt.dayofweek) if not w and dow < 5})
    duty_max = int(cfg.get("duty_staff_max", 6))
    presence = (~wd) & valid & (f.occupancy.fillna(0).to_numpy() > duty_max) if has_occ else np.zeros(n, bool)

    return {
        "analysis_id": r["analysis_id"], "dataset_fingerprint": r["dataset_fingerprint"],
        "period": {"start": period["start"], "end": period["end"], "days": int(pd.Series(days[valid]).nunique()), "hours": int(valid.sum())},
        "params": p.model_dump(),
        "totals": {"actual_kwh": actual_total, "avoided_kwh": saved_total, "optimized_kwh": actual_total - saved_total,
                   "share": saved_total / actual_total if actual_total else None,
                   "azn": saved_total * p.tariff_azn_per_kwh, "data_supported_kwh": data_kwh, "additional_kwh": extra_kwh,
                   "detected_excess_kwh": float(sum(max(e["excess_kwh"], 0) for e in sel))},
        "mechanisms": mech, "monthly": monthly, "recommendations": recs,
        "climate": {"modes": [
            {"key": "winter", "label": "Qış", "trigger": f"24 saatlıq orta < {p.winter_below_c:g} °C", "occupied": "20–21 °C",
             "unoccupied": "≈16 °C", "days": int((day_mode == "winter").sum())},
            {"key": "transition", "label": "Keçid", "trigger": f"{p.winter_below_c:g}–{p.summer_above_c:g} °C", "occupied": "21–24 °C",
             "unoccupied": "16–28 °C", "days": int((day_mode == "transition").sum())},
            {"key": "summer", "label": "Yay", "trigger": f"24 saatlıq orta > {p.summer_above_c:g} °C", "occupied": "24–25 °C",
             "unoccupied": "≈28 °C", "days": int((day_mode == "summer").sum())}],
            "last_mode": last_mode, "cooling_kwh_per_c_hour": cool_rate, "heating_kwh_per_c_hour": heat_rate,
            "cooling_hours": int(cool.sum()), "heating_hours": int(heat.sum()), "kwh": float(avoided["climate"].sum()),
            "indoor_measured": False},
        "occupancy": occ_info,
        "schedule": {"work_start": ws, "work_end": we, "profiles": prof, "nonworking_weekdays": nonwork_weekdays,
                     "nonwork_presence_hours": int(presence.sum()), "duty_staff_max": duty_max},
    }
