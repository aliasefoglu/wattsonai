"""Expected-consumption baselines.

All baselines answer: given hour, calendar, outdoor temperature and occupancy, how much
should the building consume? None of them sees the measured energy of the hour being
predicted, nor calendar-position features, so persistent waste cannot be memorised by
date. Contamination is handled by iterative trimming: hours (and whole daypart-days)
whose residual is robustly high are removed from the training set and the model is refit.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingRegressor, IsolationForest

from .config import DetectionConfig
from .features import BASE_FEATURES

MAD_K = 1.4826


def robust_scale(x: pd.Series | np.ndarray, floor: float = 1e-6) -> float:
    x = np.asarray(x, dtype=float)
    x = x[~np.isnan(x)]
    if len(x) == 0:
        return floor
    med = np.median(x)
    s = MAD_K * np.median(np.abs(x - med))
    if s < floor:
        s = np.std(x) or floor
    return float(max(s, floor))


def group_scales(f: pd.DataFrame, resid: pd.Series, mask: pd.Series) -> pd.Series:
    """Robust residual scale per (workday, daypart) group, evaluated on training rows."""
    key = f.is_workday.astype(str) + "|" + f.daypart
    scales = {}
    for k, idx in key[mask].groupby(key[mask]).groups.items():
        scales[k] = robust_scale(resid.loc[idx])
    glob = robust_scale(resid[mask])
    return key.map(scales).fillna(glob).clip(lower=0.5)


@dataclass
class BaselineResult:
    name: str
    expected: pd.Series
    train_mask: pd.Series
    scale: pd.Series
    iterations: list[dict] = field(default_factory=list)
    model: object | None = None


def _trim_mask(f: pd.DataFrame, resid: pd.Series, valid: pd.Series, cfg: DetectionConfig) -> tuple[pd.Series, pd.Series]:
    sc = group_scales(f, resid, valid)
    z = resid / sc
    keep = valid & (z <= cfg.trim_z)
    # Persistent contamination: exclude whole daypart-days whose mean residual is robustly high.
    key = [f.part_date, f.is_workday, f.daypart]
    day_mean = z.groupby(key).transform("mean")
    day_n = z.groupby(key).transform("count").clip(lower=1)
    day_z = day_mean * np.sqrt(day_n) / np.sqrt(1 + 0.5 * (day_n - 1))  # mild autocorrelation inflation
    keep &= ~(day_z > cfg.trim_z * 1.2)
    return keep, sc


class _Model:
    def fit(self, X: pd.DataFrame, y: pd.Series): ...
    def predict(self, X: pd.DataFrame) -> np.ndarray: ...


class HGBModel(_Model):
    def __init__(self, seed: int):
        self.m = HistGradientBoostingRegressor(max_iter=300, learning_rate=0.06, max_leaf_nodes=31, min_samples_leaf=25,
                                               l2_regularization=1.0, loss="absolute_error", random_state=seed)

    def fit(self, X, y):
        self.m.fit(X[BASE_FEATURES], y)
        return self

    def predict(self, X):
        return self.m.predict(X[BASE_FEATURES])


def _linear_design(X: pd.DataFrame) -> np.ndarray:
    cols = []
    wd = X.is_workday.values.astype(float)
    for h in range(24):
        oh = (X.hour.values == h).astype(float)
        cols += [oh * wd, oh * (1 - wd)]
    t = X.temperature.values
    for knot in (6, 12, 18, 24):
        hinge_lo = np.clip(knot - t, 0, None)
        hinge_hi = np.clip(t - knot, 0, None)
        cols += [hinge_lo * X.is_work_hour.values, hinge_hi * X.is_work_hour.values,
                 hinge_lo * (1 - X.is_work_hour.values), hinge_hi * (1 - X.is_work_hour.values)]
    cols += [X.occ_ratio.values, X.occ_ratio.values * X.cdd.values / 10, X.occ_ratio.values * X.hdd.values / 10]
    return np.column_stack(cols)


class HuberModel(_Model):
    """Huber M-estimator solved by IRLS (fast, deterministic) on a degree-day hinge design."""
    def __init__(self, epsilon: float = 1.35, ridge: float = 1e-3, iters: int = 30):
        self.eps, self.ridge, self.iters = epsilon, ridge, iters

    def fit(self, X, y):
        A = _linear_design(X)
        yv = np.asarray(y, dtype=float)
        w = np.ones(len(yv))
        reg = self.ridge * np.eye(A.shape[1])
        beta = np.zeros(A.shape[1])
        for _ in range(self.iters):
            Aw = A * w[:, None]
            beta = np.linalg.solve(A.T @ Aw + reg, Aw.T @ yv)
            r = yv - A @ beta
            s = robust_scale(r, floor=1e-3)
            u = np.abs(r) / (self.eps * s)
            w_new = np.where(u <= 1, 1.0, 1.0 / np.maximum(u, 1e-9))
            if np.max(np.abs(w_new - w)) < 1e-4:
                break
            w = w_new
        self.beta = beta
        return self

    def predict(self, X):
        return _linear_design(X) @ self.beta


class ProfileModel(_Model):
    """Method A: contextual median profile (workday, hour, temperature bin) with hierarchical fallback."""
    def __init__(self, bin_c: float = 3.0, min_n: int = 8):
        self.bin_c, self.min_n = bin_c, min_n

    def _keys(self, X):
        tb = np.floor(X.temperature.values / self.bin_c).astype(int)
        return X.is_workday.values, X.hour.values, tb

    def fit(self, X, y):
        wd, h, tb = self._keys(X)
        d = pd.DataFrame({"wd": wd, "h": h, "tb": tb, "y": y.values})
        g3 = d.groupby(["wd", "h", "tb"]).y.agg(["median", "count"])
        self.l3 = g3[g3["count"] >= self.min_n]["median"].to_dict()
        g3b = d.assign(tb2=d.tb // 2).groupby(["wd", "h", "tb2"]).y.agg(["median", "count"])
        self.l3b = g3b[g3b["count"] >= self.min_n]["median"].to_dict()
        self.l2 = d.groupby(["wd", "h"]).y.median().to_dict()
        self.l1 = d.groupby(["wd"]).y.median().to_dict()
        self.l0 = float(d.y.median())
        return self

    def predict(self, X):
        wd, h, tb = self._keys(X)
        out = np.empty(len(X))
        for i, (a, b, c) in enumerate(zip(wd, h, tb)):
            v = self.l3.get((a, b, c))
            if v is None:
                v = self.l3b.get((a, b, c // 2))
            if v is None:
                v = self.l2.get((a, b), self.l1.get(a, self.l0))
            out[i] = v
        return out


def _coverage_guard(f: pd.DataFrame, resid: pd.Series, valid: pd.Series, excl: pd.Series, min_keep: float) -> pd.Series:
    """Never let exclusion empty a context cell (workday x daypart x 2 C temperature band):
    otherwise the model would have to extrapolate (e.g. all hot days removed -> summer looks
    like waste). Within an over-excluded cell, whole daypart-days with the lowest mean
    residual are re-admitted (waste only adds load, so the lower days are the best estimate of
    normal; selecting whole days rather than single hours keeps the selection bias small)."""
    excl = excl.copy()
    cell = f.is_workday.astype(str) + "|" + f.daypart + "|" + np.floor(f.temperature / 2).astype(int).astype(str)
    dkey = f.part_date.astype(str) + "|" + f.daypart
    day_mean = resid.groupby(dkey).transform("mean")
    for _, idx in cell[valid].groupby(cell[valid]).groups.items():
        n = len(idx)
        kept = int((~excl.loc[idx]).sum())
        need = int(np.ceil(min_keep * n)) - kept
        if need <= 0:
            continue
        cand = day_mean.loc[idx][excl.loc[idx]]
        order = cand.groupby(dkey.loc[cand.index]).first().sort_values()
        for dk in order.index:
            rows = cand.index[dkey.loc[cand.index] == dk]
            excl.loc[rows] = False
            need -= len(rows)
            if need <= 0:
                break
    return excl


def contamination_mask(f: pd.DataFrame, cfg: DetectionConfig) -> tuple[pd.Series, list[dict]]:
    """Rows judged safe for baseline training.

    Waste is one-sided (only positive). Stage 0 fits a lower-quantile model so that a
    persistent elevated period occupying up to ~half of a temperature band cannot drag the
    baseline up. Daily daypart residual series are then segmented (CUSUM / max-sum) and the
    segment days are excluded; a median model is refit on the remaining rows and the
    procedure repeats. Exclusions are recomputed from scratch each pass, so wrongly excluded
    periods can return.
    """
    from .segments import SERIES, core_segments, daily_series, series_mask
    valid = f.valid_energy.astype(bool) & ~f.is_gap.astype(bool)
    y = f.energy_kwh
    log = []
    train = valid.copy()
    q_model = HistGradientBoostingRegressor(max_iter=250, learning_rate=0.06, max_leaf_nodes=31, min_samples_leaf=30,
                                            loss="quantile", quantile=0.3, random_state=cfg.seed)
    q_model.fit(f.loc[valid, BASE_FEATURES], y[valid])
    pred = pd.Series(q_model.predict(f[BASE_FEATURES]), index=f.index)
    for it in range(cfg.trim_iterations):
        resid = y - pred
        excl = pd.Series(False, index=f.index)
        for sid, _ in SERIES:
            ds = daily_series(f, resid, pred, sid)
            if len(ds) < 5:
                continue
            base = ds.r.median() if it == 0 else ds.r[ds.index.isin(f.part_date[train])].median()
            sd = robust_scale(ds.r.values, floor=0.25)
            segs = core_segments((ds.r.values - base) / sd, k_core=1.5, h_core=3.0, k_ext=0.75)
            days = set()
            for sg in segs:
                days.update(ds.index[sg.start:sg.end + 1])
            m = series_mask(f, sid) & f.part_date.isin(days)
            excl |= m
        sc = group_scales(f, resid, valid & ~excl)
        hourly_hi = (resid - resid[valid & ~excl].groupby(f.daypart).transform("median").reindex(f.index).fillna(0)) / sc > cfg.trim_z
        excl |= hourly_hi
        excl = _coverage_guard(f, resid, valid, excl, min_keep=0.45)
        new_train = valid & ~excl
        log.append({"iteration": it, "excluded_rows": int((valid & ~new_train).sum())})
        if (new_train == train).all() and it > 0:
            break
        train = new_train
        model = HGBModel(cfg.seed).fit(f[train], y[train])
        pred = pd.Series(model.predict(f), index=f.index)
    return train, log


def fit_trimmed(name: str, factory, f: pd.DataFrame, cfg: DetectionConfig, clean_mask: pd.Series) -> BaselineResult:
    valid = f.valid_energy.astype(bool) & ~f.is_gap.astype(bool)
    train = clean_mask & valid
    y = f.energy_kwh
    its = []
    model = None
    pred = None
    for it in range(2):
        model = factory().fit(f[train], y[train])
        pred = pd.Series(model.predict(f), index=f.index).clip(lower=0)
        resid = y - pred
        its.append({"iteration": it, "train_rows": int(train.sum()), "excluded": int((valid & ~train).sum()),
                    "mae_train": float(np.nanmean(np.abs(resid[train])))})
        sc = group_scales(f, resid, train)
        new_train = train & (resid / sc <= cfg.trim_z + 1)
        if (new_train == train).all():
            break
        train = new_train
    resid = y - pred
    scale = group_scales(f, resid, train)
    return BaselineResult(name=name, expected=pred, train_mask=train, scale=scale, iterations=its, model=model)


def fit_all(f: pd.DataFrame, cfg: DetectionConfig, clean_mask: pd.Series | None = None) -> dict[str, BaselineResult]:
    if clean_mask is None:
        clean_mask, _ = contamination_mask(f, cfg)
    return {
        "hgb": fit_trimmed("HistGradientBoosting (L1, kontaminasiyaya davamlı)", lambda: HGBModel(cfg.seed), f, cfg, clean_mask),
        "huber": fit_trimmed("Huber robust reqressiya (dərəcə-gün menteşələri)", HuberModel, f, cfg, clean_mask),
        "profile": fit_trimmed("Kontekstual median profil", ProfileModel, f, cfg, clean_mask),
    }


def ensemble(results: dict[str, BaselineResult], weights: dict[str, float] | None = None) -> pd.Series:
    """Primary expected value: median of the three baselines (robust to one model failing)."""
    m = np.column_stack([r.expected.values for r in results.values()])
    return pd.Series(np.median(m, axis=1), index=next(iter(results.values())).expected.index)


def knn_expected(f: pd.DataFrame, rows: np.ndarray, exclude: np.ndarray, k: int = 25,
                 exclude_window_days: int = 0) -> dict:
    """Method C: comparable-hour matching for a set of rows. Comparable = same workday flag and hour,
    nearest in (temperature, 24h temperature, occupancy ratio). Excludes `exclude` rows (candidate
    anomalies) and optionally the event window itself."""
    pool = f[(~exclude) & f.valid_energy.astype(bool)]
    if exclude_window_days and len(rows):
        t0, t1 = f.ts.iloc[rows].min(), f.ts.iloc[rows].max()
        w = pd.Timedelta(days=exclude_window_days)
        pool = pool[(pool.ts < t0 - w) | (pool.ts > t1 + w)]
    t_sd = max(float(f.temperature.std()), 1e-6)
    o_sd = max(float(f.occ_ratio.std()), 1e-6)
    exp_vals, counts, spreads = [], [], []
    grouped = {key: g for key, g in pool.groupby(["is_workday", "hour"])}
    for r in rows:
        row = f.iloc[r]
        g = grouped.get((row.is_workday, row.hour))
        if g is None or len(g) < 5:
            exp_vals.append(np.nan); counts.append(0); spreads.append(np.nan)
            continue
        dist = np.sqrt(((g.temperature.values - row.temperature) / t_sd) ** 2
                       + 0.5 * ((g.temp_roll24.values - row.temp_roll24) / t_sd) ** 2
                       + ((g.occ_ratio.values - row.occ_ratio) / o_sd) ** 2)
        idx = np.argsort(dist)[:k]
        vals = g.energy_kwh.values[idx]
        exp_vals.append(float(np.median(vals)))
        counts.append(len(idx))
        spreads.append(float(np.percentile(vals, 75) - np.percentile(vals, 25)))
    return {"expected": np.array(exp_vals), "count": np.array(counts), "iqr": np.array(spreads)}


def isolation_scores(f: pd.DataFrame, resid: pd.Series, seed: int) -> pd.Series:
    """Auxiliary signal only (no kWh). Contextual isolation on residual + context features."""
    X = np.column_stack([resid.fillna(0).values, f.hour_sin, f.hour_cos, f.is_workday, f.temperature, f.occ_ratio])
    iso = IsolationForest(n_estimators=200, contamination="auto", random_state=seed).fit(X)
    s = -iso.score_samples(X)
    s = (s - s.min()) / (s.max() - s.min() + 1e-12)
    return pd.Series(s, index=f.index)
