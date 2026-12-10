"""Placebo noise model: blocked leave-one-week-out residuals and duration-matched cumulative noise.

Every week is predicted by models that never saw that week (exact leave-one-week-out on the fast robust
baselines). The out-of-sample residuals of NORMAL days (clean-training days) then tell how large a cumulative
deviation over D comparable days becomes by chance. An anomaly is compared with that noise in the same unit
(kWh summed over the same hours of day, the same day type and the same number of days), never with an hourly MAD.

This is retrospective validation; it is NOT a measurement of live (causal) detection performance.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np
import pandas as pd

from ..baseline import MAD_K, HuberModel, ProfileModel


def _wape(y: np.ndarray, p: np.ndarray) -> float:
    return float(np.sum(np.abs(y - p)) / max(np.sum(np.abs(y)), 1e-9))


def lowo_residuals(f: pd.DataFrame, clean: pd.Series) -> tuple[pd.Series, dict]:
    """Out-of-sample residuals: for each week, Huber + contextual profile fitted on all other weeks (clean rows)."""
    y = f.energy_kwh
    valid = f.valid_energy.astype(bool) & ~f.is_gap.astype(bool)
    train_ok = valid & clean
    week = ((f.part_date - f.part_date.min()).dt.days // 7).astype(int)
    preds = {"huber": pd.Series(np.nan, index=f.index), "profile": pd.Series(np.nan, index=f.index)}
    for w in sorted(week.unique()):
        test = week == w
        tr = train_ok & ~test
        if tr.sum() < 24 * 14:
            continue
        for name, fac in (("huber", HuberModel), ("profile", ProfileModel)):
            m = fac().fit(f[tr], y[tr])
            preds[name][test] = np.clip(m.predict(f[test]), 0, None)
    preds["mean"] = (preds["huber"] + preds["profile"]) / 2
    ev = train_ok & preds["mean"].notna()
    metrics = {k: {"mae": float(np.mean(np.abs(y[ev] - p[ev]))), "wape": _wape(y[ev].values, p[ev].values),
                   "bias": float(np.mean(y[ev] - p[ev])), "n": int(ev.sum())} for k, p in preds.items()}
    best = min(metrics, key=lambda k: metrics[k]["wape"])
    info = {"method": "Bloklu leave-one-week-out (hər həftə onu görməyən modellə proqnozlaşdırılır)",
            "weeks": int(week.nunique()), "models": metrics, "selected": best,
            "selection_rule": "Normal (təmiz) saatlarda ən aşağı out-of-sample WAPE"}
    return (y - preds[best]), info


@dataclass
class WindowNoise:
    noise_kwh: float
    q95_kwh: float | None
    n_windows: int
    reliable: bool
    method: str
    sums: np.ndarray | None = None

    def snr(self, excess: float) -> float:
        return float(excess / self.noise_kwh) if self.noise_kwh > 0 else float("inf")

    def placebo_p(self, excess: float) -> float | None:
        """Share of normal windows whose cumulative residual is at least as large (empirical exceedance)."""
        if self.sums is None or len(self.sums) == 0:
            return None
        return float((np.sum(self.sums >= excess) + 1) / (len(self.sums) + 1))

    def public(self) -> dict:
        return {"noise_kwh": self.noise_kwh, "q95_kwh": self.q95_kwh, "n_windows": self.n_windows,
                "reliable": self.reliable, "method": self.method}


class NoiseModel:
    """Duration-matched noise of a residual series on normal days.

    residual: per-row residual (out-of-sample for the anomaly detector, reference residual for recurring waste)
    normal:   per-row flag of rows that represent normal operation (clean training rows)
    """

    def __init__(self, f: pd.DataFrame, residual: pd.Series, normal: pd.Series, min_windows: int = 10):
        self.f = f
        self.r = residual
        self.normal = normal & residual.notna()
        self.min_windows = min_windows
        self._cache: dict = {}

    def _daily(self, hours: tuple[int, ...], workday: bool | None) -> tuple[np.ndarray, float]:
        key = (hours, workday)
        if key in self._cache:
            return self._cache[key]
        f = self.f
        rows = f.hour.isin(hours) & f.valid_energy.astype(bool)
        if workday is not None:
            rows &= f.part_is_workday.astype(bool) == workday
        g = pd.DataFrame({"d": f.part_date[rows], "r": self.r[rows], "ok": self.normal[rows], "a": f.energy_kwh[rows]})
        agg = g.groupby("d").agg(r=("r", "sum"), ok=("ok", "mean"), n=("r", "count"), a=("a", "sum"))
        full = agg[(agg.n == len(hours)) & (agg.ok >= 0.9)]
        out = (full.r.values.astype(float), float(full.a.mean()) if len(full) else float("nan"))
        self._cache[key] = out
        return out

    def window(self, hours, workday: bool | None, n_days: int) -> WindowNoise:
        hours = tuple(sorted(set(int(h) for h in hours)))
        daily, mean_day = self._daily(hours, workday)
        n_days = max(int(n_days), 1)
        sums = self._sums(daily, n_days)
        if sums is not None:
            s = _robust(sums)
            if s > 0:
                return WindowNoise(s, float(np.quantile(np.abs(sums - np.median(sums)), 0.95)), len(sums), True,
                                   f"Empirik: {len(sums)} normal {n_days} günlük pəncərənin kumulyativ qalığı (MAD)", sums)
        # too few normal windows of this length: extrapolate from shorter windows (aggregated-variance scaling)
        pts = []
        for d in (1, 2, 3, 5, 7, 10, 14, 21, 28):
            if d >= n_days:
                break
            sd = self._sums(daily, d)
            if sd is not None and _robust(sd) > 0:
                pts.append((d, _robust(sd)))
        if pts:
            if len(pts) >= 2:
                x = np.log([p[0] for p in pts]); yv = np.log([p[1] for p in pts])
                h = float(np.clip(np.polyfit(x, yv, 1)[0], 0.5, 1.0))
            else:
                h = 1.0   # no information on independence: assume fully persistent noise (conservative)
            d0, s0 = pts[-1]
            noise = s0 * (n_days / d0) ** h
            return WindowNoise(noise, None, 0, False,
                               f"Ekstrapolyasiya: {d0} günlük pəncərədən, miqyas eksponenti H={h:.2f} (az normal pəncərə)", None)
        # no normal days at all for this context: relative floor, explicitly unreliable
        floor = 0.01 * (mean_day if math.isfinite(mean_day) else 0.0) * n_days
        return WindowNoise(max(floor, 1e-6), None, 0, False, "Normal müqayisə günü yoxdur — nisbi minimum hədd (etibarsız)", None)

    def _sums(self, daily: np.ndarray, n: int) -> np.ndarray | None:
        if len(daily) < n:
            return None
        c = np.concatenate([[0.0], np.cumsum(daily)])
        sums = c[n:] - c[:-n]
        return sums if len(sums) >= self.min_windows else None


def _robust(x: np.ndarray) -> float:
    x = np.asarray(x, float)
    if len(x) == 0:
        return 0.0
    s = MAD_K * float(np.median(np.abs(x - np.median(x))))
    if s <= 0:
        s = float(np.std(x))
    return s
