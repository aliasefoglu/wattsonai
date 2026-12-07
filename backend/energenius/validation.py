"""Scientific validation.

1. baseline_cv  — time-blocked cross-validation of every baseline on rows judged clean
                  (no random row splitting: contiguous blocks keep seasonality honest).
2. synthetic    — a waste-free synthetic building is generated from the reference context
                  (calendar, weather, occupancy, baseline + bootstrapped clean residual days),
                  known events are injected with varying type/date/length/magnitude, and the
                  full detector is scored with the official matching rules. These are
                  SYNTHETIC results, not accuracy against the hidden hackathon answers.
"""
from __future__ import annotations

import json
import math
import time
from typing import Any

import numpy as np
import pandas as pd

from .baseline import HGBModel, HuberModel, ProfileModel, contamination_mask, fit_all, group_scales
from .config import BuildingConfig, DetectionConfig
from .detect import detect
from .features import DAYPART_HOURS, NONWORK, build_features, daypart_of_hour


def _metrics(y, p, lo=None, hi=None) -> dict:
    y = np.asarray(y, float); p = np.asarray(p, float)
    e = y - p
    out = {"mae": float(np.mean(np.abs(e))), "rmse": float(np.sqrt(np.mean(e ** 2))),
           "medae": float(np.median(np.abs(e))), "wape": float(np.sum(np.abs(e)) / max(np.sum(np.abs(y)), 1e-9)),
           "bias": float(np.mean(e)), "n": int(len(y))}
    if lo is not None:
        out["coverage95"] = float(np.mean((y >= lo) & (y <= hi)))
    return out


class _GlobalMean:
    def fit(self, X, y):
        self.m = float(np.mean(y)); return self

    def predict(self, X):
        return np.full(len(X), self.m)


class _HourMean:
    def fit(self, X, y):
        self.t = pd.Series(np.asarray(y)).groupby([X.is_workday.values, X.hour.values]).mean().to_dict()
        self.g = float(np.mean(y)); return self

    def predict(self, X):
        return np.array([self.t.get((a, b), self.g) for a, b in zip(X.is_workday.values, X.hour.values)])


def baseline_cv(f: pd.DataFrame, clean: pd.Series, cfg: DetectionConfig, folds: int | None = None) -> dict:
    folds = folds or cfg.cv_folds
    valid = clean & f.valid_energy.astype(bool)
    idx = np.arange(len(f))
    blocks = np.array_split(idx, folds)
    models = {
        "Qlobal orta (sadə hədd)": _GlobalMean,
        "Saat × iş günü ortası": _HourMean,
        "Kontekstual median profil": ProfileModel,
        "Huber robust reqressiya": HuberModel,
        "HistGradientBoosting (L1)": lambda: HGBModel(cfg.seed),
    }
    out = {}
    y = f.energy_kwh
    for name, fac in models.items():
        preds = pd.Series(np.nan, index=f.index)
        lo = pd.Series(np.nan, index=f.index); hi = pd.Series(np.nan, index=f.index)
        for b in blocks:
            test = pd.Series(False, index=f.index); test.iloc[b] = True
            tr = valid & ~test
            m = fac().fit(f[tr], y[tr])
            p_all = pd.Series(m.predict(f), index=f.index)
            sc = group_scales(f, y - p_all, tr)
            te = valid & test
            preds[te] = p_all[te]
            lo[te] = p_all[te] - 1.96 * sc[te]; hi[te] = p_all[te] + 1.96 * sc[te]
        te = valid & preds.notna()
        r = _metrics(y[te], preds[te], lo[te], hi[te])
        r["by_regime"] = {}
        for key, msk in (("iş saatları", te & f.is_work_hour.astype(bool)),
                         ("iş günü qeyri-iş saatı", te & f.is_workday.astype(bool) & ~f.is_work_hour.astype(bool)),
                         ("qeyri-iş günü", te & ~f.is_workday.astype(bool))):
            if msk.sum():
                r["by_regime"][key] = _metrics(y[msk], preds[msk])
        out[name] = r
    return {"folds": folds, "scheme": "Zaman bloklu (ardıcıl) çarpaz yoxlama, yalnız təmiz sətirlər", "models": out}


# --------------------------------------------------------------------------- synthetic
TYPES = ["cooling", "degradation", "night", "early", "evening", "weekend_period", "spike", "allday", "heating"]


def make_clean_base(f: pd.DataFrame, expected_model: pd.Series, unocc_ref: pd.Series | None, clean: pd.Series,
                    rng: np.random.Generator, event_days: set | None = None) -> pd.Series:
    """Waste-free energy: baseline + whole clean residual days (keeps within-day correlation)."""
    base = expected_model.copy()
    if unocc_ref is not None:
        nw = ~f.part_is_workday.astype(bool)
        base[nw] = np.minimum(expected_model[nw], unocc_ref[nw])
    resid = f.energy_kwh - expected_model
    day = f.ts.dt.normalize()
    clean_days = {}
    good = clean.groupby(day).mean() > 0.95
    if event_days:
        good[good.index.isin(list(event_days))] = False
    for wd in (True, False):
        days = [d for d in good[good].index if bool(f.is_workday[day == d].iloc[0]) == wd]
        clean_days[wd] = days
    noise = pd.Series(0.0, index=f.index)
    resid_by_day = {d: resid[idx].values for d, idx in f.groupby(day).groups.items()}
    for d, idx in f.groupby(day).groups.items():
        wd = bool(f.is_workday[idx[0]])
        # local block bootstrap: a clean day of the same type within +-30 days (noise is seasonal/heteroscedastic)
        pool = [x for x in clean_days[wd] if abs((x - d).days) <= 30] or clean_days[wd] or clean_days[not wd]
        src = pool[rng.integers(len(pool))]
        r = resid_by_day[src]
        noise.loc[idx] = r[:len(idx)] if len(r) >= len(idx) else np.resize(r, len(idx))
    return (base + noise).clip(lower=0.1)


def inject(f: pd.DataFrame, base: pd.Series, rng: np.random.Generator, n_events: int) -> tuple[pd.Series, list[dict]]:
    y = base.copy()
    truths = []
    occupied = np.zeros(len(f), bool)
    dates = f.ts.dt.normalize()
    workdays = sorted(dates[f.is_workday.astype(bool)].unique())
    nonwork = sorted(dates[~f.is_workday.astype(bool)].unique())
    temp_day = f.temperature.groupby(dates).mean()
    types = rng.choice(TYPES, size=n_events, replace=True)
    for t in types:
        for _attempt in range(20):
            if t in ("weekend_period",):
                k = int(rng.integers(4, 12))
                i0 = int(rng.integers(0, max(1, len(nonwork) - k)))
                days = nonwork[i0:i0 + k]
                mask = dates.isin(days) & ~f.part_is_workday.astype(bool)
                part = NONWORK
                add = base[mask] * rng.uniform(0.15, 0.35)
            else:
                if t == "spike":
                    ln = 1
                elif t == "allday":
                    ln = int(rng.integers(5, 15))
                else:
                    ln = int(rng.integers(8, 35))
                if t in ("cooling", "heating"):
                    ok = [i for i, d in enumerate(workdays[:-ln]) if
                          all((temp_day[x] > 22) if t == "cooling" else (temp_day[x] < 10) for x in workdays[i:i + ln])]
                    if not ok:
                        break
                    i0 = int(rng.choice(ok)); days = workdays[i0:i0 + ln]
                else:
                    i0 = int(rng.integers(0, len(workdays) - ln)); days = workdays[i0:i0 + ln]
                if t in ("cooling", "heating", "degradation"):
                    hrs, part = DAYPART_HOURS["iş saatları"], "iş saatları"
                elif t == "night":
                    hrs, part = DAYPART_HOURS["gecə"], "gecə"
                elif t == "early":
                    hrs, part = DAYPART_HOURS["səhər tezdən"], "səhər tezdən"
                elif t == "evening":
                    hrs, part = DAYPART_HOURS["axşam"], "axşam"
                elif t == "spike":
                    h0 = int(rng.integers(0, 21)); hrs = list(range(h0, h0 + int(rng.integers(2, 6))))
                    part = daypart_of_hour(hrs[len(hrs) // 2])
                else:
                    hrs, part = list(range(24)), "bütün gün"
                if t == "allday":
                    mask = dates.isin(days) & f.is_workday.astype(bool)
                    mask = mask | (dates.isin(days) & ~f.is_workday.astype(bool))
                else:
                    mask = f.part_date.isin(days) & f.hour.isin(hrs) & f.part_is_workday.astype(bool)
                if t == "spike":
                    add = base[mask] * rng.uniform(1.0, 2.0)
                elif t == "allday":
                    add = pd.Series(rng.uniform(0.15, 0.3) * float(base.median()), index=base[mask].index)
                elif t == "degradation":
                    order = (f.part_date[mask] - f.part_date[mask].min()).dt.days.values
                    add = base[mask] * (rng.uniform(0.25, 0.5) * order / max(order.max(), 1))
                elif t in ("night", "early", "evening"):
                    add = base[mask] * rng.uniform(0.25, 0.6)
                else:
                    add = base[mask] * rng.uniform(0.12, 0.35)
            m_arr = mask.values
            if (occupied & m_arr).any() or m_arr.sum() == 0:
                continue
            occupied |= m_arr
            y[mask] += add
            dd = f.part_date[mask]
            truths.append({"type": str(t), "start": dd.min(), "end": dd.max(), "daypart": part,
                           "excess": float(add.sum()), "hours": int(m_arr.sum())})
            break
    return y, truths


def naive_detect(f: pd.DataFrame, k: float = 2.0) -> list[dict]:
    """Ablation baseline: a fixed statistical threshold WITHOUT weather/occupancy context.
    Daily daypart mean vs that daypart's annual mean + k*sd; runs of flagged days become events;
    excess = sum(actual - annual mean). This is what a simple dashboard threshold would do."""
    from .segments import SERIES, series_mask
    out = []
    y = f.energy_kwh
    for sid, label in SERIES:
        m = series_mask(f, sid) & f.valid_energy.astype(bool)
        d = y[m].groupby(f.part_date[m]).mean()
        mu, sd = d.mean(), d.std() or 1.0
        flag = (d > mu + k * sd).values
        i = 0
        while i < len(flag):
            if flag[i]:
                j = i
                while j + 1 < len(flag) and flag[j + 1]:
                    j += 1
                days = d.index[i:j + 1]
                mm = m & f.part_date.isin(days)
                out.append({"start": str(days.min().date()), "end": str(days.max().date()), "daypart": label,
                            "excess_kwh": float((y[mm] - mu).sum())})
                i = j + 1
            else:
                i += 1
    return out


def match(pred: list[dict], truths: list[dict]) -> dict:
    matched_t = set()
    p_ok = 0
    energy_ok = 0
    for p in pred:
        ps, pe = pd.Timestamp(p["start"]), pd.Timestamp(p["end"])
        hit = None
        for j, t in enumerate(truths):
            ts_, te_ = t["start"], t["end"]
            inter = ps <= te_ and pe >= ts_
            plen = (pe - ps).days + 1
            tlen = (te_ - ts_).days + 1
            if inter and plen <= 2 * tlen and p["daypart"] == t["daypart"]:
                hit = j
                break
        if hit is not None:
            p_ok += 1
            if hit not in matched_t:
                matched_t.add(hit)
                if abs(p["excess_kwh"] - truths[hit]["excess"]) <= 0.3 * truths[hit]["excess"]:
                    energy_ok += 1
    prec = p_ok / len(pred) if pred else 1.0
    rec = len(matched_t) / len(truths) if truths else 1.0
    f1 = 2 * prec * rec / (prec + rec) if prec + rec else 0.0
    return {"precision": prec, "recall": rec, "f1": f1, "energy_within_30": energy_ok / max(len(matched_t), 1),
            "n_pred": len(pred), "n_true": len(truths), "matched": len(matched_t)}


def run_synthetic(f_ref: pd.DataFrame, n_scenarios: int = 8, seed: int = 7, bcfg: BuildingConfig | None = None,
                  dcfg: DetectionConfig | None = None, progress=None, only: list[int] | None = None) -> dict:
    bcfg = bcfg or BuildingConfig(); dcfg = dcfg or DetectionConfig()
    clean, _ = contamination_mask(f_ref, dcfg)
    bases = fit_all(f_ref, dcfg, clean)
    det = detect(f_ref, bases, clean, dcfg, bcfg, "ref000")
    em = det["expected_model"]
    ref = det["unoccupied_ref"]
    if isinstance(ref, dict):
        ref = ref[next(iter(ref))] if ref else None
    ev_days = set()
    for e in det["events"]:
        if e.kind == "recurring":
            continue
        for d in pd.date_range(pd.Timestamp(e.start) - pd.Timedelta(days=3), pd.Timestamp(e.end) + pd.Timedelta(days=3)):
            ev_days.add(d)
    rng = np.random.default_rng(seed)
    scen = []
    by_type: dict[str, list[int]] = {}
    for s in range(n_scenarios):
        t0 = time.perf_counter()
        base = make_clean_base(f_ref, em, ref, clean, rng, ev_days)
        n_ev = 0 if s == 0 else int(rng.integers(3, 8))
        y, truths = inject(f_ref, base, rng, n_ev)
        if only is not None and s not in only:
            continue
        f = f_ref.copy(); f["energy_kwh"] = y.values
        cm, _ = contamination_mask(f, dcfg)
        b = fit_all(f, dcfg, cm)
        d = detect(f, b, cm, dcfg, bcfg, f"syn{s:03d}")
        pred = [e.public() for e in d["selected"]]
        m = match(pred, truths)
        naive = match(naive_detect(f), truths)
        no_ctx = match([e.public() for e in d["events"]], truths)  # all candidates, no selection filter
        # per-type recall
        for t in truths:
            hit = any(pd.Timestamp(p["start"]) <= t["end"] and pd.Timestamp(p["end"]) >= t["start"] and p["daypart"] == t["daypart"]
                      and ((pd.Timestamp(p["end"]) - pd.Timestamp(p["start"])).days + 1) <= 2 * ((t["end"] - t["start"]).days + 1)
                      for p in pred)
            by_type.setdefault(t["type"], []).append(int(hit))
        scen.append({"scenario": s, "injected": len(truths), **m,
                     "ablation": {"naive_threshold": naive, "hybrid_all_candidates": no_ctx}, "runtime_s": round(time.perf_counter() - t0, 1),
                     "truths": [{**t, "start": str(t["start"].date()), "end": str(t["end"].date())} for t in truths],
                     "predicted": [{k: p[k] for k in ("start", "end", "daypart", "excess_kwh", "confidence")} for p in pred],
                     "candidates": [{"start": e.start, "end": e.end, "daypart": e.daypart, "excess_kwh": e.excess_kwh, "kind": e.kind,
                                     "confidence": e.confidence, "rel": e.rel_excess, "agree": e.methods["agreeing_methods"]}
                                    for e in d["events"] if not e.selected]})
        if progress:
            progress(s, m)
    agg = {k: float(np.mean([x[k] for x in scen if x["n_true"] > 0])) for k in ("precision", "recall", "f1", "energy_within_30")}
    agg["false_positives_on_clean_building"] = scen[0]["n_pred"] if scen and scen[0]["n_true"] == 0 else None
    abl = {}
    for name in ("naive_threshold", "hybrid_all_candidates"):
        rows = [x["ablation"][name] for x in scen if x["n_true"] > 0]
        abl[name] = {k: float(np.mean([r[k] for r in rows])) for k in ("precision", "recall", "f1", "energy_within_30")} if rows else {}
        abl[name]["false_positives_on_clean_building"] = scen[0]["ablation"][name]["n_pred"] if scen and scen[0]["n_true"] == 0 else None
    abl["hybrid_selected"] = {**{k: agg[k] for k in ("precision", "recall", "f1", "energy_within_30")},
                              "false_positives_on_clean_building": agg["false_positives_on_clean_building"]}
    return {"label": "SİNTETİK yoxlama — real hakaton cavablarına qarşı dəqiqlik deyil", "seed": seed,
            "aggregate": agg, "ablation": abl, "recall_by_type": {k: float(np.mean(v)) for k, v in by_type.items()},
            "n_by_type": {k: len(v) for k, v in by_type.items()}, "scenarios": scen}
