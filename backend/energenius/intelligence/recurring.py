"""Recurring Waste Detector (independent of the ML baseline).

The ML baseline learns what the building USUALLY does, so waste that happens every day becomes "normal" to it.
This module compares consumption with an EMPTY-BUILDING REFERENCE instead:

  E(t)   = weather-dependent load of the building when (almost) nobody is there, learned only from quiet hours
           (hours far from the schedule with low measured occupancy) of the day type whose quiet hours are lower,
           as temperature-band medians of the 24-hour mean outdoor temperature. Quiet nights whose level is
           persistently elevated are removed iteratively (bounded number of refits) — a low-occupancy hour is
           NOT automatically assumed to be efficient.
  R(t)   = E(t) + (people present above the reference occupancy) x (median energy per additional person-hour)
           i.e. the needs of the people actually present are always allowed.

Categories (hours derived from the confirmed schedule, never hard-coded):
  early_start            working days, low occupancy, between the quiet hours and opening minus preconditioning
  late_stop              working days, low occupancy, after closing plus a wind-down grace until the quiet hours
  nonwork_schedule       non-working days (weekends; weekday holidays reported as their own sub-category)
  low_occupancy_full_load working days inside the schedule with low occupancy
  night_baseload         persistent level shifts of the quiet-hour load itself (drift detector)

A category becomes ONE finding per recurrence period when the excess repeats on most comparable days.
Unknown occupancy is never treated as zero: such hours are excluded from occupancy-based categories.
"""
from __future__ import annotations

import math

import numpy as np
import pandas as pd

from ..baseline import robust_scale
from ..features import NONWORK, daypart_of_hour
from ..segments import core_segments, max_sum_segments
from .config import IntelligenceConfig
from .noise import NoiseModel
from .profile import OCC_EMPTY, OCC_LOW
from .types import Candidate

CATEGORY_LABELS = {
    "early_start": "Erkən başlama",
    "late_stop": "Gec dayanma",
    "nonwork_schedule": "Qeyri-iş günündə iş günü cədvəli",
    "holiday_schedule": "Bayram cədvəli problemi",
    "low_occupancy_full_load": "Aşağı doluluqda tam yük",
    "night_baseload": "Davamlı gecə baza yükü",
}
RATE_KEY = {"early_start": "schedule", "late_stop": "schedule", "nonwork_schedule": "schedule",
            "holiday_schedule": "schedule", "low_occupancy_full_load": "low_occupancy_full_load",
            "night_baseload": "night_baseload"}


class BandReference:
    """Hierarchical temperature-band median (2 -> 4 -> 8 degC bands -> global median). Transparent and monotone-free."""

    def __init__(self, widths=(2.0, 4.0, 8.0), min_n: int = 30):
        self.widths, self.min_n = widths, min_n

    def fit(self, x: pd.Series, y: pd.Series):
        self.tables = []
        for w in self.widths:
            b = np.floor(x / w).astype(int)
            g = y.groupby(b).agg(["median", "count"])
            self.tables.append((w, g[g["count"] >= self.min_n]["median"].to_dict()))
        self.glob = float(y.median())
        self.x_range = (float(x.quantile(0.01)), float(x.quantile(0.99)))
        return self

    def predict(self, x: pd.Series) -> tuple[pd.Series, pd.Series]:
        out = pd.Series(np.nan, index=x.index)
        level = pd.Series(len(self.widths), index=x.index)
        for i, (w, tab) in enumerate(self.tables):
            b = np.floor(x / w).astype(int)
            v = b.map(tab)
            take = out.isna() & v.notna()
            out[take] = v[take]
            level[take] = i
        out = out.fillna(self.glob)
        extrap = (x < self.x_range[0]) | (x > self.x_range[1]) | (level >= len(self.widths))
        return out, extrap


def _quiet_hours(f: pd.DataFrame, occ_class: pd.Series, sched: tuple[int, int], cfg: IntelligenceConfig) -> list[int]:
    s, e = sched
    near = set()
    for h in range(s - cfg.quiet_margin_hours, e + cfg.quiet_margin_hours):
        near.add(h % 24)
    wd = f.part_is_workday.astype(bool)
    known = occ_class != "naməlum"
    hours = []
    for h in range(24):
        if h in near:
            continue
        rows = wd & (f.hour == h) & known
        if rows.sum() >= 10:
            low = occ_class[rows].isin([OCC_EMPTY, OCC_LOW]).mean()
            if low < 0.5:
                continue
        hours.append(h)
    return hours


def _window_hours(start: int, step: int, quiet: set[int], limit: int = 12) -> list[int]:
    hrs, h = [], start
    for _ in range(limit):
        h %= 24
        if h in quiet:
            break
        hrs.append(h)
        h += step
    return hrs


def empty_reference(f: pd.DataFrame, occ_class: pd.Series, profile: dict, cfg: IntelligenceConfig) -> dict:
    y = f.energy_kwh
    valid = f.valid_energy.astype(bool) & ~f.is_gap.astype(bool)
    sched = profile["schedule"]
    quiet = _quiet_hours(f, occ_class, sched, cfg)
    if len(quiet) < 3:
        return {"available": False, "reason": "Etibarlı sakit (boş bina) saatları müəyyən edilə bilmədi."}
    lowocc = occ_class.isin([OCC_EMPTY, OCC_LOW])
    quiet_rows = valid & f.hour.isin(quiet) & lowocc
    wd = f.part_is_workday.astype(bool)
    med = {}
    for flag in (True, False):
        r = quiet_rows & (wd == flag)
        if f.part_date[r].nunique() >= 20:
            med[flag] = float(y[r].median())
    if not med:
        return {"available": False, "reason": "Sakit saatlar üçün kifayət qədər gün yoxdur."}
    ref_wd = min(med, key=med.get)
    ref_rows = quiet_rows & (wd == ref_wd)
    x = f.temp_roll24
    excluded: set = set()
    log = []
    E = None
    extrap = None
    z = pd.Series(dtype=float)
    segs_days: list[list] = []
    for it in range(cfg.reference_iterations):
        fit_rows = ref_rows & ~f.part_date.isin(list(excluded))
        model = BandReference().fit(x[fit_rows], y[fit_rows])
        E, extrap = model.predict(x)
        r = y - E
        nightly = r[ref_rows].groupby(f.part_date[ref_rows]).mean()
        base = nightly[~nightly.index.isin(list(excluded))]
        sd = robust_scale(base.values, floor=1e-6)
        z = (nightly - base.median()) / sd
        segs = core_segments(z.values, k_core=cfg.snr_min, h_core=2 * cfg.snr_min, k_ext=cfg.edge_trim_z)
        segs_days = [list(z.index[sg.start:sg.end + 1]) for sg in segs if sg.end - sg.start + 1 >= cfg.min_recurring_days]
        new = set(d for days in segs_days for d in days)
        log.append({"iteration": it + 1, "excluded_quiet_days": len(new), "reference_rows": int(fit_rows.sum())})
        if new == excluded:
            break
        excluded = new
    E2, _ = BandReference().fit(f.temperature[ref_rows & ~f.part_date.isin(list(excluded))],
                                y[ref_rows & ~f.part_date.isin(list(excluded))]).predict(f.temperature)
    # people allowance: median energy per additional person-hour in occupied working hours
    occ = f.occupancy.where(occ_class != "naməlum")
    occ_ref = float(occ[ref_rows].median()) if occ[ref_rows].notna().any() else 0.0
    work = valid & f.is_work_hour.astype(bool) & occ.notna() & (occ > occ_ref + 1)
    per_person = None
    if work.sum() >= 50:
        per_person = float(np.median(((y - E)[work] / (occ[work] - occ_ref)).clip(lower=0)))
    allow = ((occ - occ_ref).clip(lower=0) * (per_person or 0.0))
    R = E + allow            # NaN where occupancy is unknown
    normal = ref_rows & ~f.part_date.isin(list(excluded))
    return {"available": True, "E": E, "E_alt": E2, "R": R, "allow": allow, "extrapolated": extrap,
            "quiet_hours": quiet, "reference_day_type": "iş günü" if ref_wd else "qeyri-iş günü",
            "ref_workday": ref_wd, "ref_rows": ref_rows, "normal_rows": normal, "occ_ref": occ_ref,
            "per_person_kwh": per_person, "iterations": log, "drift_segments": segs_days,
            "nightly_z": z, "median_quiet_load": med}


def _categories(f: pd.DataFrame, occ_class: pd.Series, ref: dict, profile: dict, cfg: IntelligenceConfig) -> dict:
    s, e = profile["schedule"]
    quiet = set(ref["quiet_hours"])
    wd = f.part_is_workday.astype(bool)
    lowocc = occ_class.isin([OCC_EMPTY, OCC_LOW])
    valid = f.valid_energy.astype(bool) & ~f.is_gap.astype(bool) & ref["R"].notna()
    early_h = _window_hours(s - 1 - cfg.precondition_hours, -1, quiet)
    late_h = _window_hours(e + cfg.shutdown_grace_hours, +1, quiet)
    work_h = [h % 24 for h in range(s, e)]
    weekday_nonwork = f.part_date.dt.dayofweek < 5
    cats = {
        "early_start": (valid & wd & f.hour.isin(early_h) & lowocc, early_h),
        "late_stop": (valid & wd & f.hour.isin(late_h) & lowocc, late_h),
        "nonwork_schedule": (valid & ~wd & lowocc, list(range(24))),
        "holiday_schedule": (valid & ~wd & weekday_nonwork & lowocc, list(range(24))),
        "low_occupancy_full_load": (valid & wd & f.hour.isin(work_h) & lowocc, work_h),
    }
    return cats


def _match_days(day: pd.DataFrame, flagged: pd.Index, pool: pd.Index, cfg: IntelligenceConfig) -> dict:
    """Natural experiment: each flagged day vs the most similar efficient day (weather, occupancy, season)."""
    """Matching caliper: 0.25 standard deviations of the daily 24 h temperature and of occupancy (a statistical
    caliper, not an absolute value). The difference is reported raw and adjusted for the remaining weather
    difference through the temperature-dependent comparison load (column `adj`)."""
    if len(pool) == 0 or len(flagged) == 0:
        return {"available": False, "n_matched": 0, "note": "Müqayisə üçün səmərəli (artıq yükü olmayan) gün tapılmadı."}
    t_sd = max(float(day.t24.std()), 1e-6)
    o_sd = max(float(day.occ.std()) if day.occ.notna().any() else 1.0, 1.0)
    cal_t, cal_o = 0.25 * t_sd, 0.25 * o_sd
    rows = []
    for d in flagged:
        a = day.loc[d]
        cand = day.loc[pool]
        doy = np.abs(cand.index.dayofyear - d.dayofyear)
        doy = np.minimum(doy, 365 - doy)
        cand = cand[(doy <= cfg.match_season_days) & (cand.n == a.n) & (np.abs(cand.t24 - a.t24) <= cal_t)
                    & ((np.abs(cand.occ - a.occ) <= cal_o) | cand.occ.isna() | pd.isna(a.occ))]
        if len(cand) == 0:
            continue
        dist = np.abs(cand.t24 - a.t24) / t_sd + (np.abs(cand.occ - a.occ).fillna(0) / o_sd)
        j = dist.idxmin()
        b = cand.loc[j]
        adj = float((a.act - a.adj) - (b.act - b.adj)) if "adj" in day else float(a.act - b.act)
        rows.append({"date": str(d.date()), "comparison_date": str(j.date()), "actual_kwh": float(a.act),
                     "comparison_kwh": float(b.act), "difference_kwh": float(a.act - b.act), "adjusted_difference_kwh": adj,
                     "temp_c": float(a.t24), "comparison_temp_c": float(b.t24),
                     "occupancy": None if pd.isna(a.occ) else float(a.occ),
                     "comparison_occupancy": None if pd.isna(b.occ) else float(b.occ)})
    if len(rows) < cfg.min_natural_matches:
        return {"available": False, "n_matched": len(rows),
                "note": "Oxşar hava və doluluq şəraitində kifayət qədər səmərəli müqayisə günü yoxdur — təbii eksperiment qurulmadı."}
    diffs = np.array([r["adjusted_difference_kwh"] for r in rows])
    ex = sorted(rows, key=lambda r: -r["adjusted_difference_kwh"])[:5]
    med = float(np.median(diffs))
    return {"available": True, "n_matched": len(rows), "median_difference_kwh": med,
            "median_raw_difference_kwh": float(np.median([r["difference_kwh"] for r in rows])),
            "share_positive": float(np.mean(diffs > 0)), "supports": bool(med > 0 and np.mean(diffs > 0) >= 0.7),
            "contradicts": bool(med <= 0), "examples": ex,
            "caliper": {"temp_c": cal_t, "occupancy": cal_o, "season_days": cfg.match_season_days},
            "note": "Müşahidəvi sübut: eyni gün tipi, oxşar temperatur, insan sayı və mövsüm. Səbəb-nəticəni tam sübut etmir."}


def detect_recurring(f: pd.DataFrame, occ_class: pd.Series, ref: dict, profile: dict, cfg: IntelligenceConfig) -> tuple[list[Candidate], dict]:
    y = f.energy_kwh
    R, E, E2 = ref["R"], ref["E"], ref["E_alt"]
    quiet = ref["quiet_hours"]
    ref_noise = NoiseModel(f, y - E, ref["normal_rows"], cfg.min_windows)
    one = ref_noise.window(quiet, ref["ref_workday"], 1)
    sigma_q, nq = one.noise_kwh, len(quiet)

    def g(D: int) -> float:   # empirical day-aggregation factor relative to independent days
        w = ref_noise.window(quiet, ref["ref_workday"], D)
        return max(w.noise_kwh / (sigma_q * math.sqrt(D)), 1.0) if sigma_q > 0 else 1.0

    cands: list[Candidate] = []
    assessments: dict[str, dict] = {}
    cats = _categories(f, occ_class, ref, profile, cfg)
    for key, (mask, hrs) in cats.items():
        label = CATEGORY_LABELS[key]
        if mask.sum() == 0:
            assessments[key] = {"label": label, "status": "yoxlanıldı — uyğun saat yoxdur", "hours": hrs, "eligible_days": 0}
            continue
        dd = pd.DataFrame({"d": f.part_date[mask], "exc": (y - R)[mask], "exc2": (y - E2 - ref["allow"])[mask], "R": R[mask],
                           "act": y[mask], "t24": f.temp_roll24[mask], "occ": f.occupancy.where(occ_class != "naməlum")[mask]})
        day = dd.groupby("d").agg(exc=("exc", "sum"), exc2=("exc2", "sum"), R=("R", "sum"), act=("act", "sum"),
                                  t24=("t24", "mean"), occ=("occ", "mean"), n=("exc", "count"))
        day["adj"] = day.R
        day["sigma"] = sigma_q * np.sqrt(day.n / nq)
        day["z"] = day.exc / day.sigma
        flagged_all = day.z >= cfg.snr_min
        share_all = float(flagged_all.mean())
        segs = max_sum_segments(day.z.values, k=1.0, h=3 * cfg.snr_min)
        found = []
        for sg in segs:
            sub = day.iloc[sg.start:sg.end + 1]
            D = len(sub)
            share = float((sub.z >= cfg.snr_min).mean())
            tot = float(sub.exc.sum())
            noise = float(sub.sigma.mean() * math.sqrt(D) * g(D))
            snr = tot / noise if noise > 0 else float("inf")
            rel = tot / float(sub.R.sum()) if sub.R.sum() > 0 else None
            ok = D >= cfg.min_recurring_days and share >= cfg.recurring_min_share and snr >= cfg.snr_min and (rel or 0) >= cfg.min_rel_excess
            found.append({"start": str(sub.index.min().date()), "end": str(sub.index.max().date()), "days": D, "share": share,
                          "excess_kwh": tot, "snr": snr, "rel": rel, "accepted": ok})
            if not ok:
                continue
            days = sub.index
            rows_mask = mask & f.part_date.isin(days)
            rows = np.flatnonzero(rows_mask.values)
            eff = day.index[(day.z < 1.0)]
            nat = _match_days(day, sub.index[sub.z >= cfg.snr_min], eff, cfg)
            alt_tot = float(sub.exc2.sum())
            parts = pd.Series((y - R)[rows_mask].clip(lower=0).values, index=f.hour[rows_mask].values).groupby(level=0).sum()
            dp = NONWORK if key in ("nonwork_schedule", "holiday_schedule") else _dominant_daypart(parts)
            cands.append(Candidate(
                detector="recurring", category=key, category_label=label, rows=rows,
                start=str(days.min().date()), end=str(days.max().date()), daypart=dp,
                actual_kwh=float(y[rows_mask].sum()), comparison_kwh=float(R[rows_mask].sum()),
                comparison_basis="Boş bina istinad yükü (sakit saatlar, eyni temperatur) + mövcud insanların ehtiyacı",
                raw_excess_kwh=tot, days=D, hours=int(rows_mask.sum()), snr=snr,
                noise={"noise_kwh": noise, "method": f"İstinad qalığının günlük səs-küyü × √{D} × empirik korrelyasiya əmsalı {g(D):.2f}",
                       "reliable": one.reliable, "n_windows": one.n_windows},
                placebo_p=None, rate_key=RATE_KEY[key],
                evidence={"recurrence": {"eligible_days": D, "elevated_days": int((sub.z >= cfg.snr_min).sum()), "share": share,
                                         "share_whole_dataset": share_all, "daily_flag_rule": f"gündəlik artıq ≥ {cfg.snr_min} × gündəlik səs-küy"},
                          "natural_experiment": nat,
                          "alternative_reference": {"instant_temperature_band_kwh": alt_tot,
                                                    "agrees": bool(alt_tot > 0.5 * tot)},
                          "hours_of_day": sorted(int(h) for h in hrs),
                          "mean_temp_c": float(f.temperature[rows_mask].mean()),
                          "mean_occupancy": float(day.occ.mean()) if day.occ.notna().any() else None,
                          "reference_occupancy": ref["occ_ref"],
                          "mean_actual_kwh_h": float(y[rows_mask].mean()), "mean_reference_kwh_h": float(R[rows_mask].mean()),
                          "extrapolated_share": float(ref["extrapolated"][rows_mask].mean())},
            ))
        assessments[key] = {"label": label, "hours": sorted(int(h) for h in hrs), "eligible_days": int(len(day)),
                            "elevated_share": share_all, "segments": found,
                            "status": "tapıntı" if any(s["accepted"] for s in found) else
                            ("yoxlanıldı — davamlı təkrarlanan artıq yük təsdiqlənmədi")}
    # ---- night base-load drift (quiet hours of the reference day type)
    drift = []
    for days in ref["drift_segments"]:
        m = ref["ref_rows"] & f.part_date.isin(days) & R.notna()
        if m.sum() == 0:
            continue
        D = f.part_date[m].nunique()
        tot = float((y - R)[m].sum())
        w = ref_noise.window(quiet, ref["ref_workday"], D)
        snr = w.snr(tot)
        rel = tot / float(R[m].sum()) if R[m].sum() > 0 else None
        ok = snr >= cfg.snr_min and (rel or 0) >= cfg.min_rel_excess
        drift.append({"start": str(min(days).date()), "end": str(max(days).date()), "days": D, "excess_kwh": tot,
                      "snr": snr, "accepted": ok})
        if not ok:
            continue
        rows = np.flatnonzero(m.values)
        cands.append(Candidate(
            detector="recurring", category="night_baseload", category_label=CATEGORY_LABELS["night_baseload"], rows=rows,
            start=str(min(days).date()), end=str(max(days).date()), daypart=_dominant_daypart(
                pd.Series((y - R)[m].clip(lower=0).values, index=f.hour[m].values).groupby(level=0).sum()),
            actual_kwh=float(y[m].sum()), comparison_kwh=float(R[m].sum()),
            comparison_basis="Sabit səviyyəli sakit gecələrin istinad yükü (eyni temperatur)",
            raw_excess_kwh=tot, days=D, hours=int(m.sum()), snr=snr, noise=w.public(), placebo_p=w.placebo_p(tot),
            rate_key="night_baseload",
            evidence={"recurrence": {"eligible_days": D, "elevated_days": D, "share": 1.0},
                      "natural_experiment": {"available": False, "n_matched": 0,
                                             "note": "Müqayisə: eyni temperaturda sabit səviyyəli gecələr (istinad özü)."},
                      "hours_of_day": sorted(int(h) for h in quiet), "mean_temp_c": float(f.temperature[m].mean()),
                      "mean_actual_kwh_h": float(y[m].mean()), "mean_reference_kwh_h": float(R[m].mean()),
                      "extrapolated_share": float(ref["extrapolated"][m].mean()),
                      "alternative_reference": {"instant_temperature_band_kwh": float((y - E2 - ref["allow"])[m].sum()),
                                                "agrees": bool(float((y - E2 - ref["allow"])[m].sum()) > 0.5 * tot)}},
        ))
    # weekday holidays are part of the non-working-day schedule finding when that finding covers them;
    # a separate holiday finding remains only where holidays are elevated on their own.
    nw = [c for c in cands if c.category == "nonwork_schedule"]
    keep = []
    for c in cands:
        if c.category == "holiday_schedule" and any(o.start <= c.end and c.start <= o.end for o in nw):
            for o in nw:
                if o.start <= c.end and c.start <= o.end:
                    o.evidence.setdefault("subcategories", {})["holiday_schedule"] = {
                        "label": c.category_label, "days": c.days, "excess_kwh": c.raw_excess_kwh,
                        "share": c.evidence["recurrence"]["share"], "snr": c.snr}
            continue
        keep.append(c)
    cands = keep
    assessments["night_baseload"] = {"label": CATEGORY_LABELS["night_baseload"], "hours": sorted(int(h) for h in quiet),
                                     "segments": drift,
                                     "status": "tapıntı" if any(d["accepted"] for d in drift) else "yoxlanıldı — davamlı səviyyə artımı təsdiqlənmədi"}
    return cands, assessments


def _dominant_daypart(by_hour: pd.Series) -> str:
    if by_hour.sum() <= 0:
        return daypart_of_hour(int(by_hour.index[0])) if len(by_hour) else "gecə"
    parts = by_hour.groupby([daypart_of_hour(int(h)) for h in by_hour.index]).sum()
    return str(parts.idxmax())
