"""Short-term energy demand forecast, fitted on the active dataset only.

Design (deliberately simple and honest):
* Candidate models are calendar-profile forecasters (seasonal naive, recent same-weekday profile, recent day-type
  profile). They use only measured energy and the calendar, never temperature: future weather is not part of the
  dataset, so a weather-dependent forecast would silently rely on invented inputs.
* The model is chosen by rolling-origin backtesting: for every origin the model sees only hours strictly before it
  (no leakage), forecasts the next ``horizon`` hours and is scored on what was actually measured.
* The uncertainty band is the empirical 10th-90th percentile of backtest errors per lead day, so its width is what
  this building's own history supports, not an assumed distribution.
* Future working / non-working days are assumed from the weekday pattern of recent weeks (holidays are unknown).
* With too little history no forecast is produced (status ``insufficient``); nothing is extrapolated.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd

FORECAST_VERSION = "wattson-forecast-1.0.0"
MIN_HISTORY_DAYS = 56          # 8 weeks: 4 weeks to learn a profile + at least 4 backtest origins
MAX_HORIZON_DAYS = 14
BACKTEST_ORIGINS = 6
PROFILE_WEEKS = 4
WEEKDAYS_AZ = ["B.e.", "Ç.a.", "Ç.", "C.a.", "C.", "Ş.", "B."]


@dataclass
class _Model:
    key: str
    name: str
    description: str


MODELS = [
    _Model("seasonal_naive", "Mövsümi sadə model", "Hər saat üçün bir həftə əvvəlki eyni saatın ölçülmüş dəyəri."),
    _Model("weekday_profile", "Həftə günü profili", f"Son {PROFILE_WEEKS} həftədə eyni həftə günü və saatın median istehlakı."),
    _Model("daytype_profile", "Gün tipi profili",
           f"Son {PROFILE_WEEKS} həftədə iş və qeyri-iş günlərinin saatlıq median profili."),
]


def _hourly(df: pd.DataFrame) -> pd.DataFrame:
    """Regular hourly frame with energy NaN where not measured."""
    d = df[["ts", "energy", "workday"]].copy()
    d["ts"] = pd.to_datetime(d.ts)
    d = d.drop_duplicates("ts").set_index("ts").sort_index()
    full = pd.date_range(d.index.min().floor("h"), d.index.max().floor("h"), freq="h")
    d = d.reindex(full)
    d.index.name = "ts"
    return d


def _workday_by_dow(hist: pd.DataFrame) -> dict[int, bool]:
    """Working-day assumption per weekday, from the last 8 weeks of the dataset's own calendar."""
    recent = hist[hist.index >= hist.index.max() - pd.Timedelta(days=56)]
    daily = recent.workday.resample("D").first().dropna()
    out = {}
    for dow in range(7):
        v = daily[daily.index.dayofweek == dow]
        out[dow] = bool(v.mean() >= 0.5) if len(v) else dow < 5
    return out


def _predict(model: str, hist: pd.DataFrame, future: pd.DatetimeIndex, wd_map: dict[int, bool]) -> np.ndarray:
    """Forecast ``future`` hours from ``hist`` only (hist ends strictly before future[0])."""
    e = hist.energy
    if model == "seasonal_naive":
        out = np.empty(len(future))
        for i, t in enumerate(future):
            src = t - pd.Timedelta(days=7 * (1 + (t - future[0]).days // 7))
            v = e.get(src, np.nan)
            out[i] = v
        return _fill(out, hist, future)
    window = hist[hist.index >= hist.index.max() - pd.Timedelta(weeks=PROFILE_WEEKS)].dropna(subset=["energy"])
    if model == "weekday_profile":
        prof = window.groupby([window.index.dayofweek, window.index.hour]).energy.median()
        out = np.array([prof.get((t.dayofweek, t.hour), np.nan) for t in future], dtype=float)
        return _fill(out, hist, future)
    # day-type profile: working vs non-working day, by hour
    wtype = window.workday.fillna(pd.Series(window.index.dayofweek < 5, index=window.index)).astype(bool)
    prof = window.groupby([wtype.values, window.index.hour]).energy.median()
    out = np.array([prof.get((wd_map[t.dayofweek], t.hour), np.nan) for t in future], dtype=float)
    return _fill(out, hist, future)


def _fill(out: np.ndarray, hist: pd.DataFrame, future: pd.DatetimeIndex) -> np.ndarray:
    """Missing profile cells fall back to the recent hour-of-day median (never to zero)."""
    if np.isnan(out).any():
        recent = hist[hist.index >= hist.index.max() - pd.Timedelta(weeks=PROFILE_WEEKS)].energy.dropna()
        hod = recent.groupby(recent.index.hour).median()
        for i in np.where(np.isnan(out))[0]:
            out[i] = hod.get(future[i].hour, recent.median())
    return out


def _wape(a: np.ndarray, p: np.ndarray) -> float | None:
    m = ~np.isnan(a) & ~np.isnan(p)
    den = np.abs(a[m]).sum()
    return float(np.abs(a[m] - p[m]).sum() / den) if den > 0 else None


def forecast(df: pd.DataFrame, horizon_days: int = MAX_HORIZON_DAYS) -> dict:
    """``df`` needs columns ts, energy (NaN when not measured) and workday (bool/0-1, may be NaN)."""
    h = _hourly(df)
    measured = h.energy.notna()
    days = int(measured.sum() // 24)
    base = {"version": FORECAST_VERSION, "uses_weather": False, "min_history_days": MIN_HISTORY_DAYS,
            "history_days": days}
    if days < MIN_HISTORY_DAYS:
        return {**base, "status": "insufficient",
                "reason": f"Etibarlı proqnoz üçün ən azı {MIN_HISTORY_DAYS} günlük ölçülmüş saatlıq məlumat lazımdır; "
                          f"datasetdə {days} gün var."}
    # the last 28 days must be mostly measured, otherwise the recent profile is not representative
    tail = measured[measured.index >= measured.index.max() - pd.Timedelta(days=28)]
    if tail.mean() < 0.75:
        return {**base, "status": "insufficient",
                "reason": "Datasetin son 4 həftəsində ölçmələrin çoxu yoxdur; son profil etibarlı deyil."}

    horizon_days = int(max(1, min(horizon_days, MAX_HORIZON_DAYS, (days - 4 * 7) // 3)))
    H = horizon_days * 24
    wd_map_full = _workday_by_dow(h)

    # ---- rolling-origin backtest (each origin sees only earlier hours)
    end = h.index.max() + pd.Timedelta(hours=1)
    origins = [end - pd.Timedelta(hours=H) - pd.Timedelta(weeks=k) for k in range(BACKTEST_ORIGINS)]
    origins = [o for o in origins if (o - h.index.min()).days >= PROFILE_WEEKS * 7 + 7]
    scores: dict[str, list[float]] = {m.key: [] for m in MODELS}
    resid: dict[str, list[tuple[int, float]]] = {m.key: [] for m in MODELS}
    for o in origins:
        hist = h[h.index < o]
        fut = pd.date_range(o, periods=H, freq="h")
        actual = h.energy.reindex(fut).to_numpy(dtype=float)
        wd_map = _workday_by_dow(hist)
        for m in MODELS:
            p = _predict(m.key, hist, fut, wd_map)
            w = _wape(actual, p)
            if w is not None:
                scores[m.key].append(w)
            lead = np.arange(H) // 24
            for ld, a, pp in zip(lead, actual, p):
                if not np.isnan(a):
                    resid[m.key].append((int(ld), float(a - pp)))
    if not origins or not any(scores.values()):
        return {**base, "status": "insufficient", "reason": "Xronoloji yoxlama üçün kifayət qədər tarixçə yoxdur."}

    comp = [{"key": m.key, "name": m.name, "description": m.description,
             "wape": float(np.mean(scores[m.key])) if scores[m.key] else None,
             "mae": float(np.mean([abs(r) for _, r in resid[m.key]])) if resid[m.key] else None,
             "origins": len(scores[m.key])} for m in MODELS]
    best = min((c for c in comp if c["wape"] is not None), key=lambda c: c["wape"])
    naive = next(c for c in comp if c["key"] == "seasonal_naive")

    # ---- final forecast from the full history
    fut = pd.date_range(end, periods=H, freq="h")
    pred = _predict(best["key"], h, fut, wd_map_full)
    r = pd.DataFrame(resid[best["key"]], columns=["lead", "err"])
    q = r.groupby("lead").err.quantile([0.1, 0.9]).unstack()
    lo = np.array([q.loc[min(ld, q.index.max()), 0.1] for ld in np.arange(H) // 24])
    hi = np.array([q.loc[min(ld, q.index.max()), 0.9] for ld in np.arange(H) // 24])
    lower = np.clip(pred + lo, 0, None)
    upper = np.clip(pred + hi, 0, None)

    hist_days = 28
    hh = h[h.index >= end - pd.Timedelta(days=hist_days)]
    fdf = pd.DataFrame({"pred": pred, "lower": lower, "upper": upper}, index=fut)
    daily_f = fdf.resample("D").sum()
    daily_h = hh.energy.resample("D").sum(min_count=20)
    same_period_last = h.energy.reindex(fut - pd.Timedelta(weeks=horizon_days // 7 or 1)).sum()
    nonwork_future = [str(d.date()) for d in daily_f.index if not wd_map_full[d.dayofweek]]

    return {
        **base,
        "status": "ok",
        "model": {"key": best["key"], "name": best["name"], "description": best["description"]},
        "horizon_days": horizon_days,
        "horizon_hours": H,
        "history_end": (end - pd.Timedelta(hours=1)).isoformat(),
        "forecast_start": fut[0].isoformat(),
        "forecast_end": fut[-1].isoformat(),
        "interval": "Empirik 80% interval (geriyə yoxlama xətalarının 10–90-cı faizlikləri)",
        "validation": {
            "method": "Sürüşən başlanğıclı xronoloji geriyə yoxlama: hər başlanğıcda model yalnız ondan əvvəlki saatları görür.",
            "origins": best["origins"],
            "wape": best["wape"],
            "mae_kwh": best["mae"],
            "naive_wape": naive["wape"],
            "skill_vs_naive": (1 - best["wape"] / naive["wape"]) if naive["wape"] else None,
            "models": comp,
        },
        "totals": {
            "forecast_kwh": float(pred.sum()),
            "lower_kwh": float(lower.sum()),
            "upper_kwh": float(upper.sum()),
            "mean_daily_kwh": float(pred.sum() / horizon_days),
            "previous_period_kwh": float(same_period_last) if not np.isnan(same_period_last) else None,
            "peak_hour": fut[int(np.argmax(pred))].isoformat(),
            "peak_kwh": float(pred.max()),
        },
        "assumptions": [
            "Gələcək hava məlumatı datasetdə yoxdur: proqnoz temperatura əsaslanmır, son həftələrin istehlak profilini davam etdirir.",
            "İş və qeyri-iş günləri son 8 həftənin həftə günü qrafikindən götürülür; bayram günləri nəzərə alınmır.",
            "Proqnoz mövcud iş rejiminin davam etdiyini fərz edir — tövsiyələr tətbiq olunarsa faktiki istehlak fərqli olacaq.",
        ],
        "assumed_nonworking_days": nonwork_future,
        "hourly": {
            "history_ts": [t.strftime("%Y-%m-%dT%H:%M") for t in hh.index],
            "history": [None if np.isnan(v) else round(float(v), 3) for v in hh.energy.to_numpy(dtype=float)],
            "ts": [t.strftime("%Y-%m-%dT%H:%M") for t in fut],
            "forecast": np.round(pred, 3).tolist(),
            "lower": np.round(lower, 3).tolist(),
            "upper": np.round(upper, 3).tolist(),
        },
        "daily": {
            "history": [{"date": str(d.date()), "kwh": None if np.isnan(v) else round(float(v), 2)} for d, v in daily_h.items()],
            "forecast": [{"date": str(d.date()), "kwh": round(float(row.pred), 2), "lower": round(float(row.lower), 2),
                          "upper": round(float(row.upper), 2), "workday": wd_map_full[d.dayofweek],
                          "weekday": WEEKDAYS_AZ[d.dayofweek]} for d, row in daily_f.iterrows()],
        },
    }


def forecast_from_frame(f: pd.DataFrame) -> dict:
    """From the pipeline's feature frame."""
    df = pd.DataFrame({"ts": f.ts, "energy": f.energy_kwh.where(f.valid_energy.astype(bool)),
                       "workday": f.is_workday.astype(float)})
    return forecast(df)


def forecast_from_cleaned_csv(path) -> dict:
    """For analyses completed before the forecast stage existed: refit from the saved cleaned series of that run."""
    c = pd.read_csv(path, encoding="utf-8-sig")
    gap = c.is_gap.astype(str).str.lower().eq("true")
    df = pd.DataFrame({"ts": pd.to_datetime(c.ts), "energy": c.energy_kwh.where(~gap), "workday": c.is_workday.astype(float)})
    return forecast(df)


def forecast_summary(fc: dict) -> dict:
    """Compact form stored in result.json and given to the AI (no hourly arrays)."""
    keep = ("status", "reason", "version", "uses_weather", "history_days", "min_history_days", "model", "horizon_days",
            "forecast_start", "forecast_end", "totals", "assumptions")
    out = {k: fc[k] for k in keep if k in fc}
    if "validation" in fc:
        v = fc["validation"]
        out["validation"] = {k: v[k] for k in ("origins", "wape", "mae_kwh", "naive_wape", "skill_vs_naive")}
    return out
