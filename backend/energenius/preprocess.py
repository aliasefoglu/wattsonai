"""Validation and cleaning. The raw frame is never modified; a new clean frame is built.

Principles
* Extreme but valid energy values are kept (they may be the waste we must find).
* Missing energy is never replaced with zero; it stays NaN and is excluded from
  baselines and excess sums. Zero readings are flagged for investigation, not deleted.
* Auxiliary variables (temperature, occupancy) may be imputed for modelling; every
  imputed record is flagged.
"""
from __future__ import annotations

import datetime as dt
import re
from dataclasses import dataclass, field
from typing import Any

import numpy as np
import pandas as pd

from .config import BuildingConfig
from .ingest import IngestResult, _to_float, norm


@dataclass
class QualityIssue:
    code: str
    severity: str  # info | warning | error
    message: str
    count: int = 0
    examples: list[str] = field(default_factory=list)


@dataclass
class CleanResult:
    frame: pd.DataFrame
    issues: list[QualityIssue]
    transformations: list[str]
    summary: dict[str, Any]


def _parse_date(v: Any) -> pd.Timestamp | None:
    if v is None or (isinstance(v, float) and np.isnan(v)):
        return None
    if isinstance(v, (pd.Timestamp, dt.datetime)):
        return pd.Timestamp(v)
    if isinstance(v, dt.date):
        return pd.Timestamp(v)
    if isinstance(v, (int, float, np.number)):
        f = float(v)
        if 20000 < f < 80000:  # Excel serial date
            return pd.Timestamp("1899-12-30") + pd.to_timedelta(f, unit="D")
        return None
    s = str(v).strip()
    if not s:
        return None
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d", "%d.%m.%Y %H:%M", "%d.%m.%Y", "%d/%m/%Y %H:%M",
                "%d/%m/%Y", "%Y/%m/%d", "%Y.%m.%d", "%m/%d/%Y"):
        try:
            return pd.Timestamp(dt.datetime.strptime(s, fmt))
        except ValueError:
            continue
    try:
        return pd.Timestamp(s)
    except (ValueError, TypeError):
        return None


def _parse_hour(v: Any) -> float | None:
    """Return the hour offset (can be fractional for sub-hourly data)."""
    if v is None or (isinstance(v, float) and np.isnan(v)):
        return None
    if isinstance(v, dt.time):
        return v.hour + v.minute / 60
    if isinstance(v, (pd.Timestamp, dt.datetime)):
        return v.hour + v.minute / 60
    if isinstance(v, dt.timedelta):
        return v.total_seconds() / 3600
    if isinstance(v, (int, float, np.number)):
        f = float(v)
        if 0 <= f < 1 and not float(f).is_integer():  # Excel time fraction
            return round(f * 24 * 60) / 60
        if 0 <= f <= 24:
            return f
        return None
    s = str(v).strip()
    m = re.match(r"^(\d{1,2})(?::(\d{2}))?(?::\d{2})?(?:\s*[-–].*)?$", s)
    if m:
        return int(m.group(1)) + (int(m.group(2)) / 60 if m.group(2) else 0)
    return None


def _classify_day(v: Any) -> bool | None:
    if v is None or (isinstance(v, float) and np.isnan(v)):
        return None
    n = norm(v)
    if re.search(r"qeyri|non|holiday|weekend|bayram|istirahet|off", n):
        return False
    if re.search(r"^is|work|ish|1$|true|yes", n):
        return True
    return None


def _classify_hour(v: Any) -> str | None:
    if v is None or (isinstance(v, float) and np.isnan(v)):
        return None
    n = norm(v)
    if re.search(r"qeyri.?is gun|non.?work.?day|holiday|weekend", n):
        return "nonwork_day"
    if re.search(r"qeyri|non|off|after", n):
        return "off_hour"
    if re.search(r"^is|work", n):
        return "work_hour"
    return None


def clean(ing: IngestResult, cfg: BuildingConfig) -> CleanResult:
    raw = ing.raw
    m = ing.mapping
    issues: list[QualityIssue] = []
    trans: list[str] = []
    n_raw = len(raw)

    # ---- timestamps
    if "datetime" in m:
        ts = raw[m["datetime"]].map(_parse_date)
        if "hour" in m:  # datetime column might be date-only
            hrs = raw[m["hour"]].map(_parse_hour)
            only_date = ts.map(lambda t: t is not None and t.hour == 0 and t.minute == 0)
            ts = pd.Series([t + pd.to_timedelta(h, unit="h") if (t is not None and od and h is not None) else t
                            for t, od, h in zip(ts, only_date, hrs)])
    else:
        dates = raw[m["date"]].map(_parse_date)
        if "hour" in m:
            hrs = raw[m["hour"]].map(_parse_hour)
        else:
            hrs = pd.Series([None] * n_raw)
        ts = pd.Series([None if d is None else (d if h is None else d.normalize() + pd.to_timedelta(h, unit="h"))
                        for d, h in zip(dates, hrs)])
    bad_ts = ts.isna()
    if bad_ts.any():
        issues.append(QualityIssue("invalid_timestamp", "warning", "Tarix/saat oxuna bilməyən sətirlər çıxarıldı.",
                                   int(bad_ts.sum()), [str(i + 1) for i in np.flatnonzero(bad_ts)[:5]]))
        trans.append(f"{int(bad_ts.sum())} sətir yanlış tarix/saat səbəbindən analizdən çıxarıldı (xam fayl dəyişməyib).")

    energy = raw[m["energy_kwh"]].map(_to_float).astype(float)
    df = pd.DataFrame({"ts": pd.to_datetime(ts), "energy_kwh": energy, "src_row": np.arange(n_raw)})
    df["temperature"] = raw[m["temperature"]].map(_to_float).astype(float) if "temperature" in m else np.nan
    df["occupancy"] = raw[m["occupancy"]].map(_to_float).astype(float) if "occupancy" in m else np.nan
    df["day_label"] = raw[m["day_type"]].astype(str).str.strip() if "day_type" in m else None
    df["hour_label"] = raw[m["hour_type"]].astype(str).str.strip() if "hour_type" in m else None
    df = df[~bad_ts.values].copy()

    # ---- frequency
    df = df.sort_values("ts", kind="stable")
    diffs = df.ts.diff().dropna()
    step = diffs.mode().iloc[0] if len(diffs) else pd.Timedelta(hours=1)
    if step < pd.Timedelta(hours=1):
        issues.append(QualityIssue("subhourly", "warning", f"Ölçmə intervalı {step} — saatlıq intervala toplandı.", len(df)))
        df["ts"] = df.ts.dt.floor("h")
        agg = df.groupby("ts").agg(energy_kwh=("energy_kwh", lambda s: s.sum(min_count=1)), temperature=("temperature", "mean"),
                                   occupancy=("occupancy", "mean"), day_label=("day_label", "first"),
                                   hour_label=("hour_label", "first"), src_row=("src_row", "first")).reset_index()
        df = agg
        trans.append("Saatdan qısa intervallar saatlıq cəmə (enerji) və ortalamaya (temperatur, insan sayı) çevrildi.")
    elif step > pd.Timedelta(hours=1):
        issues.append(QualityIssue("coarse_frequency", "error",
                                   f"Ölçmə intervalı {step}. Model saatlıq məlumat üçün qurulub; nəticələr məhdud etibarlıdır.", len(df)))

    # ---- duplicates
    dup = df.ts.duplicated(keep="first")
    if dup.any():
        same = df[df.ts.duplicated(keep=False)].groupby("ts").energy_kwh.nunique()
        issues.append(QualityIssue("duplicate_timestamp", "warning",
                                   f"Təkrarlanan vaxt nişanları: ilk qeyd saxlanıldı ({int((same > 1).sum())} vaxtda dəyərlər fərqlidir).",
                                   int(dup.sum()), [str(t) for t in df.ts[dup].head(5)]))
        trans.append(f"{int(dup.sum())} təkrar vaxt nişanı çıxarıldı (ilk qeyd saxlanıldı).")
        df = df[~dup]

    # ---- gaps -> reindex hourly; missing energy stays NaN
    full = pd.date_range(df.ts.min().floor("h"), df.ts.max().floor("h"), freq="h")
    df = df.set_index("ts").reindex(full)
    df.index.name = "ts"
    df = df.reset_index()
    gap = df.src_row.isna()
    df["is_gap"] = gap
    if gap.any():
        issues.append(QualityIssue("missing_hours", "warning",
                                   "Çatışmayan saatlar aşkarlandı. Enerji dəyəri sıfır yazılmadı, boş saxlanıldı.",
                                   int(gap.sum()), [str(t) for t in df.ts[gap].head(5)]))

    # ---- energy validity
    e = df.energy_kwh
    miss_e = e.isna() & ~gap
    if miss_e.any():
        issues.append(QualityIssue("missing_energy", "warning", "Enerji dəyəri boş olan sətirlər (sıfırla əvəz edilmədi).",
                                   int(miss_e.sum()), [str(t) for t in df.ts[miss_e].head(5)]))
    neg = e < 0
    if neg.any():
        issues.append(QualityIssue("negative_energy", "error", "Mənfi enerji dəyərləri etibarsız sayıldı və analizdən çıxarıldı.",
                                   int(neg.sum()), [str(t) for t in df.ts[neg].head(5)]))
        df.loc[neg, "energy_kwh"] = np.nan
        trans.append(f"{int(neg.sum())} mənfi enerji dəyəri etibarsız sayıldı (NaN).")
    zero = df.energy_kwh == 0
    if zero.any():
        issues.append(QualityIssue("zero_energy", "warning", "Sıfır istehlak saatları — silinmədi, yoxlanılmalıdır (sayğac nasazlığı?).",
                                   int(zero.sum()), [str(t) for t in df.ts[zero].head(5)]))
    v = df.energy_kwh.dropna()
    if len(v) > 10:
        med = v.median()
        mad = (v - med).abs().median() * 1.4826 or 1
        ext = (df.energy_kwh - med).abs() / mad > 12
        if ext.any():
            issues.append(QualityIssue("extreme_energy", "info",
                                       "Statistik cəhətdən qeyri-adi, lakin etibarlı enerji dəyərləri saxlanıldı (anomaliya ola bilər).",
                                       int(ext.sum())))
        if med > 50000:
            issues.append(QualityIssue("unit_suspect", "warning", "Dəyərlər çox böyükdür — vahid Vt·saat ola bilər, kVt·saat yoxlayın.", 0))

    # ---- temperature
    t = df.temperature
    bad_t = (t < -45) | (t > 60)
    if bad_t.any():
        issues.append(QualityIssue("implausible_temperature", "warning", "Qeyri-real temperatur dəyərləri boş sayıldı.", int(bad_t.sum())))
        df.loc[bad_t, "temperature"] = np.nan
    df["temp_imputed"] = df.temperature.isna()
    if df.temperature.notna().sum() == 0:
        df["temperature"] = np.nan
        issues.append(QualityIssue("no_temperature", "warning", "Temperatur yoxdur: hava şəraitinə düzəliş tətbiq olunmayacaq.", 0))
    elif df.temp_imputed.any():
        df["temperature"] = df.temperature.interpolate(limit_direction="both")
        trans.append(f"{int(df.temp_imputed.sum())} temperatur dəyəri xətti interpolyasiya ilə dolduruldu (model köməkçi dəyişəni, işarələnib).")

    # ---- calendar
    df["hour"] = df.ts.dt.hour
    if df.day_label.notna().any() and "day_type" in m:
        day_cls = df.day_label.map(_classify_day)
        unknown = day_cls.isna() & df.day_label.notna() & ~gap
        if unknown.any():
            labels = sorted(set(df.day_label[unknown].astype(str)))[:5]
            issues.append(QualityIssue("unknown_day_type", "warning", f"Naməlum gün tipi etiketləri: {labels}", int(unknown.sum())))
        df["date"] = df.ts.dt.normalize()
        # A date's calendar status is the majority label of that date (fills gaps consistently)
        by_date = day_cls.groupby(df.date).agg(lambda s: s.dropna().mode().iloc[0] if s.notna().any() else None)
        inconsistent = day_cls.groupby(df.date).nunique() > 1
        if inconsistent.any():
            issues.append(QualityIssue("inconsistent_calendar", "warning", "Eyni gündə fərqli iş/qeyri-iş etiketləri — günün əksəriyyət etiketi istifadə olundu.",
                                       int(inconsistent.sum()), [str(d.date()) for d in inconsistent[inconsistent].index[:5]]))
        wk = df.date.map(by_date)
        fallback = wk.isna()
        wk[fallback] = df.ts[fallback].dt.dayofweek < 5
        df["is_workday"] = wk.astype(bool)
        df["calendar_source"] = np.where(fallback, "inferred_weekday", "dataset")
    else:
        df["date"] = df.ts.dt.normalize()
        df["is_workday"] = df.ts.dt.dayofweek < 5
        df["calendar_source"] = "inferred_weekday"
        issues.append(QualityIssue("no_calendar", "warning", "İş təqvimi sütunu yoxdur — B.e.–Cümə iş günü kimi qəbul edildi (bayramlar nəzərə alınmır).", 0))
    df["is_work_hour"] = df.is_workday & (df.hour >= cfg.work_start_hour) & (df.hour < cfg.work_end_hour)
    if df.hour_label.notna().any() and "hour_type" in m:
        hc = df.hour_label.map(_classify_hour)
        exp = np.where(~df.is_workday, "nonwork_day", np.where(df.is_work_hour, "work_hour", "off_hour"))
        mism = hc.notna() & (hc != exp) & ~gap
        if mism.any():
            issues.append(QualityIssue("hour_type_mismatch", "info",
                                       f"{int(mism.sum())} sətirdə iş saatı etiketi təqvim+iş saatları ({cfg.work_start_hour:02d}:00–{cfg.work_end_hour:02d}:00) ilə uyğun gəlmir; təqvim əsas götürüldü.",
                                       int(mism.sum())))

    # ---- occupancy
    o = df.occupancy
    if o.notna().any():
        neg_o = o < 0
        if neg_o.any():
            issues.append(QualityIssue("negative_occupancy", "error", "Mənfi insan sayı etibarsız sayıldı.", int(neg_o.sum())))
            df.loc[neg_o, "occupancy"] = np.nan
        hi = df.occupancy > cfg.staff_count * 1.5
        if hi.any():
            issues.append(QualityIssue("suspicious_occupancy", "warning", f"İnsan sayı ştat sayının 1.5 qatından çoxdur ({cfg.staff_count}).", int(hi.sum())))
        df["occ_imputed"] = df.occupancy.isna()
        if df.occ_imputed.any():
            fill = df.groupby([df.is_workday, df.hour]).occupancy.transform("median")
            df["occupancy"] = df.occupancy.fillna(fill)
            trans.append(f"{int(df.occ_imputed.sum())} insan sayı dəyəri eyni rejim/saat medianı ilə dolduruldu (işarələnib).")
        df["has_occupancy"] = True
    else:
        df["occ_imputed"] = True
        df["has_occupancy"] = False
        df["occupancy"] = np.nan
        issues.append(QualityIssue("no_occupancy", "warning", "İnsan sayı sütunu yoxdur — model yalnız təqvim və temperaturdan istifadə edəcək.", 0))

    df["valid_energy"] = df.energy_kwh.notna()
    start, end = df.ts.min(), df.ts.max()
    valid = df[df.valid_energy]
    summary = {
        "rows_raw": int(n_raw), "rows_clean": int(len(df)), "valid_energy_rows": int(df.valid_energy.sum()),
        "start": str(start), "end": str(end), "days": int(df.date.nunique()),
        "workdays": int(df[df.is_workday].date.nunique()), "nonworkdays": int(df[~df.is_workday].date.nunique()),
        "work_hour_obs": int(df.is_work_hour.sum()), "off_hour_obs": int((df.is_workday & ~df.is_work_hour).sum()),
        "nonwork_day_obs": int((~df.is_workday).sum()),
        "total_kwh": float(valid.energy_kwh.sum()), "mean_kwh": float(valid.energy_kwh.mean()),
        "median_kwh": float(valid.energy_kwh.median()), "min_kwh": float(valid.energy_kwh.min()),
        "max_kwh": float(valid.energy_kwh.max()),
        "temp_min": float(df.temperature.min()) if df.temperature.notna().any() else None,
        "temp_max": float(df.temperature.max()) if df.temperature.notna().any() else None,
        "occ_mean": float(df.occupancy.mean()) if df.has_occupancy.any() else None,
        "occ_max": float(df.occupancy.max()) if df.has_occupancy.any() else None,
        "occ_min": float(df.occupancy.min()) if df.has_occupancy.any() else None,
        "hourly_step": str(step),
        "status": "error" if any(i.severity == "error" for i in issues) else ("warning" if any(i.severity == "warning" for i in issues) else "ok"),
    }
    return CleanResult(frame=df, issues=issues, transformations=trans, summary=summary)
