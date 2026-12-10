"""Building profile with per-parameter provenance, schedule inference and occupancy classes.

Every parameter carries a source: "Dataset", "İstifadəçi konfiqurasiyası", "Hesablanmış qiymətləndirmə", "Fərziyyə"
or "Naməlum". Unknown values are never replaced by zero and never silently by another building's values.
If the dataset and the saved configuration disagree, a warning asks the user to confirm.
"""
from __future__ import annotations

import re
import unicodedata

import numpy as np
import pandas as pd

from ..config import BuildingConfig
from .config import IntelligenceConfig

SRC_DATASET = "Dataset"
SRC_CONFIG = "İstifadəçi konfiqurasiyası"
SRC_ESTIMATED = "Hesablanmış qiymətləndirmə"
SRC_ASSUMPTION = "Fərziyyə"
SRC_UNKNOWN = "Naməlum"

OCC_UNKNOWN, OCC_EMPTY, OCC_LOW, OCC_NORMAL, OCC_HIGH = "naməlum", "təsdiqlənmiş boş", "aşağı", "normal", "yüksək"


def _norm(s: str) -> str:
    s = unicodedata.normalize("NFKD", str(s).lower().replace("ı", "i").replace("ə", "e"))
    return "".join(c for c in s if not unicodedata.combining(c))


def _param(value, source: str, note: str = "") -> dict:
    return {"value": value, "source": source, "note": note}


def _meta_lookup(meta: dict[str, str], *patterns: str) -> str | None:
    for k, v in (meta or {}).items():
        nk = _norm(k)
        if any(re.search(p, nk) for p in patterns):
            return str(v)
    return None


def _first_number(s: str | None) -> float | None:
    if not s:
        return None
    m = re.search(r"\d[\d\s.,]*", s)
    if not m:
        return None
    raw = m.group(0).replace(" ", "").replace(" ", "")
    if raw.count(",") == 1 and raw.count(".") == 0:
        raw = raw.replace(",", ".")
    raw = raw.replace(",", "")
    try:
        return float(raw)
    except ValueError:
        return None


def _hours_from_text(s: str | None) -> tuple[int, int] | None:
    if not s:
        return None
    m = re.findall(r"(\d{1,2})[:.](\d{2})", s)
    if len(m) >= 2:
        a, b = int(m[0][0]), int(m[1][0])
        if 0 <= a <= 23 and 1 <= b <= 24:
            return a, (24 if b == 0 and a > 0 else b)
    return None


def _schedule_from_labels(f: pd.DataFrame) -> tuple[int, int] | None:
    """Working hours from the dataset's own hour-type labels (share of 'work hour' labels on working days)."""
    from ..preprocess import _classify_hour
    if "hour_label" not in f or not f.hour_label.notna().any():
        return None
    cls = f.hour_label.map(_classify_hour)
    wd = f.is_workday.astype(bool) & cls.notna()
    if wd.sum() < 24 * 7:
        return None
    share = (cls[wd] == "work_hour").groupby(f.hour[wd]).mean()
    hrs = sorted(int(h) for h, s in share.items() if s >= 0.5)
    if not hrs:
        return None
    return hrs[0], hrs[-1] + 1


def _schedule_from_occupancy(f: pd.DataFrame, peak: float) -> tuple[int, int] | None:
    if not f.has_occupancy.any() or peak <= 0:
        return None
    wd = f.is_workday.astype(bool) & ~f.occ_imputed.astype(bool)
    med = f.occupancy[wd].groupby(f.hour[wd]).median()
    hrs = sorted(int(h) for h, v in med.items() if v >= 0.5 * peak)
    if not hrs:
        return None
    return hrs[0], hrs[-1] + 1


def build_profile(f: pd.DataFrame, bcfg: BuildingConfig, meta: dict[str, str] | None, cfg: IntelligenceConfig) -> dict:
    warnings: list[str] = []
    params: dict[str, dict] = {}
    meta = meta or {}

    # ---- occupancy reference values (measured rows only)
    measured = f.has_occupancy.astype(bool) & ~f.occ_imputed.astype(bool)
    occ_ok = bool(measured.sum() >= 24 * 7)
    peak = float(f.occupancy[measured].quantile(cfg.peak_quantile)) if occ_ok else None
    params["peak_occupancy"] = (_param(round(peak, 1), SRC_ESTIMATED, f"Ölçülmüş insan sayının {cfg.peak_quantile:.0%} kvantili")
                                if peak else _param(None, SRC_UNKNOWN, "Datasetdə etibarlı insan sayı yoxdur"))

    # ---- staff count / area: dataset metadata first, then configuration
    staff_ds = _first_number(_meta_lookup(meta, r"isci say", r"staff", r"employees"))
    area_ds = _first_number(_meta_lookup(meta, r"sahe", r"area"))
    for key, ds_val, cfg_val, label in (("staff_count", staff_ds, bcfg.staff_count, "İşçi sayı"),
                                        ("gross_area_m2", area_ds, bcfg.gross_area_m2, "Bina sahəsi")):
        if ds_val is not None:
            params[key] = _param(ds_val, SRC_DATASET)
            if cfg_val is not None and abs(float(cfg_val) - ds_val) > 0.01 * max(ds_val, 1):
                warnings.append(f"{label} datasetdə {ds_val:g}, Tənzimləmələrdə {float(cfg_val):g} göstərilib. "
                                f"Analiz üçün istifadə ediləcək dəyəri təsdiqləyin.")
        else:
            params[key] = _param(cfg_val, SRC_CONFIG, "Datasetdə göstərilməyib")
    params["floors"] = _param(bcfg.floors, SRC_CONFIG, "Datasetdə göstərilməyib")

    # ---- schedule: dataset text -> dataset labels -> occupancy -> configuration
    txt = _hours_from_text(_meta_lookup(meta, r"is saat", r"working hours", r"work hours"))
    lab = _schedule_from_labels(f)
    occ_sched = _schedule_from_occupancy(f, peak or 0)
    cfg_sched = (bcfg.work_start_hour, bcfg.work_end_hour)
    if txt:
        sched, src = txt, SRC_DATASET
    elif lab:
        sched, src = lab, SRC_DATASET
    elif occ_sched:
        sched, src = occ_sched, SRC_ESTIMATED
    else:
        sched, src = cfg_sched, SRC_CONFIG
    if sched != cfg_sched:
        warnings.append(f"Datasetdə göstərilən iş saatları ({sched[0]:02d}:00–{sched[1]:02d}:00) mövcud bina konfiqurasiyasından "
                        f"({cfg_sched[0]:02d}:00–{cfg_sched[1]:02d}:00) fərqlənir. Analiz üçün istifadə ediləcək iş qrafikini təsdiqləyin.")
    if lab and txt and lab != txt:
        warnings.append(f"Datasetin saat etiketləri ({lab[0]:02d}–{lab[1]:02d}) başlıqdakı iş saatlarından ({txt[0]:02d}–{txt[1]:02d}) fərqlənir.")
    params["work_start_hour"] = _param(sched[0], src)
    params["work_end_hour"] = _param(sched[1], src)
    if occ_sched:
        params["occupancy_schedule"] = _param(f"{occ_sched[0]:02d}:00–{occ_sched[1]:02d}:00", SRC_ESTIMATED,
                                              "İş günlərində insan sayı medianı pikin ≥50%-i olan saatlar")

    # ---- calendar
    cal_src = SRC_DATASET if (f.get("calendar_source") is not None and (f.calendar_source == "dataset").any()) else SRC_ASSUMPTION
    day = f.groupby(f.ts.dt.normalize()).agg(wd=("is_workday", "first"))
    day["dow"] = day.index.dayofweek
    holidays = [str(d.date()) for d, r in day.iterrows() if not bool(r.wd) and r.dow < 5]
    weekend_work = [str(d.date()) for d, r in day.iterrows() if bool(r.wd) and r.dow >= 5]
    params["calendar"] = _param("İş/qeyri-iş günü təqvimi", cal_src,
                                "Datasetin gün tipi sütunu" if cal_src == SRC_DATASET else "B.e.–Cümə fərz edilib; bayramlar məlum deyil")
    params["holidays"] = _param(holidays, cal_src if cal_src == SRC_DATASET else SRC_UNKNOWN,
                                "Həftə içi düşən qeyri-iş günləri (bayram / köçürülmüş istirahət)")
    params["working_weekend_days"] = _param(weekend_work, cal_src)
    params["shortened_days"] = _param(None, SRC_UNKNOWN, "Qısaldılmış iş günləri datasetdə göstərilməyib")
    shifts = None
    if occ_ok and peak:
        night = measured & f.part_is_workday.astype(bool) & ~f.hour.between(sched[0] - cfg.quiet_margin_hours,
                                                                            sched[1] + cfg.quiet_margin_hours - 1)
        if night.any():
            share = float((f.occupancy[night] >= cfg.low_occupancy_share * peak).mean())
            shifts = share >= 0.5
            params["night_shift"] = _param(bool(shifts), SRC_ESTIMATED,
                                           f"Gecə saatlarının {share:.0%}-də insan sayı pikin {cfg.low_occupancy_share:.0%}-dən çoxdur")
    if shifts is None:
        params["night_shift"] = _param(None, SRC_UNKNOWN)
    systems = _meta_lookup(meta, r"sistem", r"avadanliq", r"equipment")
    params["hvac_systems"] = _param(systems, SRC_DATASET) if systems else _param(None, SRC_UNKNOWN,
                                                                                 "İsitmə/soyutma sisteminin növü göstərilməyib")
    params["equipment_telemetry"] = _param(False, SRC_DATASET,
                                           "Yalnız ümumi bina sayğacı — avadanlıq səviyyəsində telemetriya yoxdur")
    return {"parameters": params, "warnings": warnings, "schedule": sched, "peak_occupancy": peak,
            "occupancy_measured": occ_ok, "holidays": holidays}


def occupancy_classes(f: pd.DataFrame, profile: dict, cfg: IntelligenceConfig) -> pd.Series:
    """Per-row occupancy class. Unknown (missing / imputed) occupancy is its own class, never zero."""
    out = pd.Series(OCC_UNKNOWN, index=f.index, dtype=object)
    peak = profile.get("peak_occupancy")
    if not profile.get("occupancy_measured") or not peak:
        return out
    measured = f.has_occupancy.astype(bool) & ~f.occ_imputed.astype(bool)
    occ = f.occupancy
    work = f.is_work_hour.astype(bool) & measured
    hi = float(occ[work].quantile(cfg.high_occupancy_quantile)) if work.any() else np.inf
    out[measured] = OCC_NORMAL
    out[measured & (occ >= hi)] = OCC_HIGH
    out[measured & (occ < cfg.low_occupancy_share * peak)] = OCC_LOW
    out[measured & (occ <= 0)] = OCC_EMPTY
    return out
