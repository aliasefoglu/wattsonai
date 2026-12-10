"""Cause filter: increases explained by people (late work, weekend work, night shifts, probable events).

Counterfactual: the contamination-robust ML baseline is evaluated twice — with the occupancy actually measured and
with the TYPICAL occupancy of that day type and hour. The difference is the part of the load the people present
explain. An increase that is visible against the typical-occupancy expectation but explained by occupancy is listed
here, not as waste; only an unexplained remainder above the noise can still be potential waste.
Events identified from the occupancy profile alone are labelled probable, never confirmed.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from ..config import BuildingConfig
from .config import IntelligenceConfig
from .noise import NoiseModel
from .profile import OCC_UNKNOWN


def occupancy_counterfactual(f: pd.DataFrame, bases: dict, bcfg: BuildingConfig, occ_class: pd.Series) -> tuple[pd.Series, pd.Series, pd.Series]:
    model = bases["hgb"].model
    known = occ_class != OCC_UNKNOWN
    typical = f.occ.where(known).groupby([f.is_workday, f.hour]).transform("median")
    typical = typical.fillna(f.occ)
    f2 = f.copy()
    f2["occ"] = typical
    f2["occ_ratio"] = typical / max(bcfg.staff_count, 1)
    b_act = pd.Series(np.clip(model.predict(f), 0, None), index=f.index)
    b_typ = pd.Series(np.clip(model.predict(f2), 0, None), index=f.index)
    effect = (b_act - b_typ).where(known, 0.0)
    return effect, typical, b_typ


def explained_increases(f: pd.DataFrame, B: pd.Series, effect: pd.Series, typical: pd.Series, occ_class: pd.Series,
                        noise: NoiseModel, profile: dict, cfg: IntelligenceConfig, limit: int = 150) -> dict:
    y = f.energy_kwh
    valid = f.valid_energy.astype(bool) & (occ_class != OCC_UNKNOWN)
    peak = profile.get("peak_occupancy") or 0
    low_thr = cfg.low_occupancy_share * peak
    wd = f.part_is_workday.astype(bool)
    day_peak = f.occupancy.groupby(f.part_date).transform("max")
    wd_peaks = f.occupancy[wd & valid].groupby(f.part_date[wd & valid]).max()
    event_thr = float(wd_peaks.quantile(0.95)) if len(wd_peaks) >= 20 else np.inf
    g = pd.DataFrame({"d": f.part_date, "part": f.official_part, "y": y, "B": B, "eff": effect, "occ": f.occupancy,
                      "typ": typical, "h": f.hour, "wd": wd, "peak": day_peak})[valid]
    out = []
    for (d, part), grp in g.groupby(["d", "part"]):
        inc = float((grp.y - (grp.B - grp.eff)).sum())
        expl = float(grp.eff.sum())
        if inc <= 0 or expl <= 0:
            continue
        hrs = tuple(sorted(set(int(h) for h in grp.h)))
        sig = noise.window(hrs, bool(grp.wd.iloc[0]), 1).noise_kwh
        if inc < cfg.snr_min * sig or expl < 0.5 * inc:
            continue
        rem = float((grp.y - grp.B).sum())
        extra_occ = (grp.occ - grp.typ).clip(lower=0)
        if not grp.wd.iloc[0] and (grp.occ >= low_thr).sum() >= 2:
            reason = "Qeyri-iş günü iş (həftəsonu / bayram işi)"
        elif float(grp.peak.iloc[0]) >= event_thr:
            reason = "Ehtimal olunan tədbir / qeyri-adi yüksək doluluq (doluluq profilinə əsasən; təsdiqlənməyib)"
        elif part == "axşam":
            reason = "Gec iş / əlavə iş saatları"
        elif part in ("gecə", "səhər tezdən"):
            reason = "Gecə növbəsi və ya iş saatlarından kənar fəaliyyət"
        else:
            reason = "Yüksək doluluq"
        conf = "Yüksək" if (inc >= 2 * cfg.snr_min * sig and rem < sig) else "Orta"
        out.append({"date": str(pd.Timestamp(d).date()), "daypart": part, "hours": f"{hrs[0]:02d}:00–{(hrs[-1] + 1) % 24:02d}:00",
                    "actual_kwh": float(grp.y.sum()), "expected_typical_occupancy_kwh": float((grp.B - grp.eff).sum()),
                    "expected_with_occupancy_kwh": float(grp.B.sum()), "mean_occupancy": float(grp.occ.mean()),
                    "max_occupancy": float(grp.occ.max()), "typical_occupancy": float(grp.typ.mean()),
                    "explained_kwh": expl, "unexplained_kwh": rem if rem > cfg.snr_min * sig else 0.0,
                    "unexplained_flag": bool(rem > cfg.snr_min * sig), "reason": reason, "confidence": conf,
                    "noise_kwh": sig, "extra_person_hours": float(extra_occ.sum())})
    ev = [o for o in out if o["reason"].startswith("Ehtimal olunan tədbir")]
    for o in ev:
        o["kwh_per_extra_person_hour"] = (o["actual_kwh"] - o["expected_typical_occupancy_kwh"]) / o["extra_person_hours"] if o["extra_person_hours"] > 0 else None
    vals = [o["kwh_per_extra_person_hour"] for o in ev if o.get("kwh_per_extra_person_hour") is not None]
    for o in ev:
        if len(vals) >= 3 and o.get("kwh_per_extra_person_hour") is not None:
            med = float(np.median(vals))
            o["event_comparison"] = {"median_kwh_per_person_hour": med, "ratio_to_median": o["kwh_per_extra_person_hour"] / med if med > 0 else None,
                                     "n_events": len(vals)}
        else:
            o["event_comparison"] = {"note": "Müqayisə üçün kifayət qədər oxşar tədbir günü yoxdur — qeyri-müəyyənlik yüksəkdir."}
    out.sort(key=lambda o: -o["explained_kwh"])
    return {"items": out[:limit], "count": len(out), "total_explained_kwh": float(sum(o["explained_kwh"] for o in out)),
            "probable_events": len(ev), "event_occupancy_threshold": None if not np.isfinite(event_thr) else event_thr,
            "method": "HGB baza xətti faktiki və tipik insan sayı ilə iki dəfə qiymətləndirilir; fərq insanlarla izah olunan yükdür.",
            "note": "Doluluq profilinə əsasən müəyyən edilmiş tədbirlər təsdiqlənmiş fakt deyil."}
