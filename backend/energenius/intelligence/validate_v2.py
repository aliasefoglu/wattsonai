"""Synthetic V1-vs-V2 validation with known ground truth (SYNTHETIC — not accuracy against hidden answers).

A waste-free building is generated from the reference dataset context (V1 make_clean_base: baseline + bootstrapped
clean residual days, non-working days at the empty-building level). Then, per scenario:
  * temporary events (V1 injector: cooling/heating/degradation/night/early/evening/spike/all-day/weekend periods);
  * RECURRING waste that repeats on most comparable days (early start, late stop, non-working-day schedule) —
    the case a learned baseline absorbs as "normal";
  * OCCUPANCY-EXPLAINED increases (late work / events: extra people + the energy those people need) — must NOT
    be reported as waste.
Both engines run on exactly the same synthetic series. Scored with the official matching rule
(date overlap, same daypart, predicted length <= 2x true length) plus energy within +-30 %.
"""
from __future__ import annotations

import time

import numpy as np
import pandas as pd

from ..baseline import contamination_mask, fit_all
from ..config import BuildingConfig, DetectionConfig
from ..detect import detect
from ..validation import inject, make_clean_base, match
from .config import IntelligenceConfig
from .engine import run_intelligence


def inject_recurring(f: pd.DataFrame, y: pd.Series, rng: np.random.Generator, sched: tuple[int, int], occupied: np.ndarray) -> tuple[pd.Series, list[dict]]:
    y = y.copy()
    truths = []
    s, e = sched
    wd = f.part_is_workday.astype(bool)
    night_level = float(y[wd & f.hour.isin([0, 1, 2, 3])].median())
    kinds = list(rng.choice(["early", "late", "nonwork"], size=2, replace=False))
    days = sorted(f.part_date.unique())
    for j, k in enumerate(kinds):
        # the first fault runs all year (a learned baseline treats it as "normal"); the second only part of the year
        n_days = len(days) if j == 0 else int(rng.integers(60, 160))
        i0 = 0 if j == 0 else int(rng.integers(0, max(1, len(days) - n_days)))
        win = set(days[i0:i0 + n_days])
        if k == "early":
            hrs, part, rows = [s - 3, s - 2], "səhər tezdən", wd
        elif k == "late":
            hrs, part, rows = [e + 2, e + 3], "axşam", wd
        else:
            hrs, part, rows = list(range(s, e)), "qeyri-iş günü", ~wd
        m = rows & f.hour.isin(hrs) & f.part_date.isin(list(win))
        # repeats on ~85 % of the comparable days (a real schedule fault is not perfectly regular)
        dsel = pd.Series(rng.random(len(win)) < 0.85, index=sorted(win))
        m &= f.part_date.map(dsel).astype("boolean").fillna(False).astype(bool)
        m &= ~pd.Series(occupied, index=f.index)
        if m.sum() == 0:
            continue
        add = pd.Series(night_level * rng.uniform(0.35, 0.7), index=f.index)[m]
        y[m] += add
        occupied |= m.values
        dd = f.part_date[m]
        truths.append({"type": f"recurring_{k}", "start": dd.min(), "end": dd.max(), "daypart": part,
                       "excess": float(add.sum()), "hours": int(m.sum())})
    return y, truths


def inject_explained(f: pd.DataFrame, y: pd.Series, rng: np.random.Generator, sched: tuple[int, int], per_person: float,
                     occupied: np.ndarray, staff: int, n: int = 6) -> tuple[pd.Series, pd.DataFrame, list[dict]]:
    """Late work / events: extra people in the evening and the energy those people need (proportional)."""
    y = y.copy()
    f2 = f.copy()
    wd = f.part_is_workday.astype(bool)
    days = sorted(f.part_date[wd].unique())
    _, e = sched
    hrs = [e, e + 1, e + 2]
    peak = float(f.occupancy.quantile(0.99))
    out = []
    for d in rng.choice(days, size=min(n, len(days)), replace=False):
        m = (f.part_date == d) & f.hour.isin(hrs) & ~pd.Series(occupied, index=f.index)
        if m.sum() == 0:
            continue
        extra = peak * rng.uniform(0.3, 0.5)
        f2.loc[m, "occupancy"] = f2.loc[m, "occupancy"] + extra
        y[m] += extra * per_person
        out.append({"date": pd.Timestamp(d), "hours": hrs, "extra_people": extra, "kwh": float(extra * per_person * m.sum())})
    f2["occ"] = f2.occupancy
    f2["occ_ratio"] = f2.occupancy / max(staff, 1)
    return y, f2, out


def _explained_hits(pred: list[dict], explained: list[dict]) -> int:
    n = 0
    for x in explained:
        d = x["date"]
        if any(pd.Timestamp(p["start"]) <= d <= pd.Timestamp(p["end"]) and p["daypart"] in ("axşam", "iş saatları")
               and (pd.Timestamp(p["end"]) - pd.Timestamp(p["start"])).days <= 2 for p in pred):
            n += 1
    return n


def run_v1_v2(f_ref: pd.DataFrame, n_scenarios: int = 5, seed: int = 4242, bcfg: BuildingConfig | None = None,
              dcfg: DetectionConfig | None = None, icfg: IntelligenceConfig | None = None, progress=None) -> dict:
    bcfg = bcfg or BuildingConfig(); dcfg = dcfg or DetectionConfig(); icfg = icfg or IntelligenceConfig()
    clean, _ = contamination_mask(f_ref, dcfg)
    bases = fit_all(f_ref, dcfg, clean)
    det = detect(f_ref, bases, clean, dcfg, bcfg, "ref000")
    em, ref = det["expected_model"], det["unoccupied_ref"]
    ev_days = set()
    for ev in det["events"]:
        if ev.kind == "recurring":
            continue
        for d in pd.date_range(pd.Timestamp(ev.start) - pd.Timedelta(days=3), pd.Timestamp(ev.end) + pd.Timedelta(days=3)):
            ev_days.add(d)
    sched = (bcfg.work_start_hour, bcfg.work_end_hour)
    wh = f_ref.is_work_hour.astype(bool) & (f_ref.occupancy > 0)
    per_person = float(np.median(em[wh] / f_ref.occupancy[wh]))  # mean energy per person-hour of occupied hours
    rng = np.random.default_rng(seed)
    scen = []
    for s in range(n_scenarios):
        t0 = time.perf_counter()
        base = make_clean_base(f_ref, em, ref, clean, rng, ev_days)
        truths: list[dict] = []
        explained: list[dict] = []
        f = f_ref.copy()
        if s == 0:
            y = base
        else:
            y, truths = inject(f_ref, base, rng, int(rng.integers(3, 6)))
            occupied = (np.abs(y.values - base.values) > 1e-9)          # hours already carrying an injected event
            y, rt = inject_recurring(f_ref, y, rng, sched, occupied)
            truths += rt
            y, f, explained = inject_explained(f_ref, y, rng, sched, per_person, occupied, bcfg.staff_count)
        f["energy_kwh"] = y.values
        cm, _ = contamination_mask(f, dcfg)
        b = fit_all(f, dcfg, cm)
        d1 = detect(f, b, cm, dcfg, bcfg, f"syn{s:03d}")
        v1_pred = [e.public() for e in d1["selected"]]
        v2, _led = run_intelligence(f, cm, b, d1, bcfg, dcfg, f"syn{s:03d}", None, None, icfg)
        v2_pred = [{"start": x["start"], "end": x["end"], "daypart": x["daypart"], "excess_kwh": x["excess_kwh"]}
                   for x in v2["official_findings"]]
        m1, m2 = match(v1_pred, truths), match(v2_pred, truths)
        by_type = {}
        for t in truths:
            def hit(pred):
                return any(pd.Timestamp(p["start"]) <= t["end"] and pd.Timestamp(p["end"]) >= t["start"] and p["daypart"] == t["daypart"]
                           and ((pd.Timestamp(p["end"]) - pd.Timestamp(p["start"])).days + 1) <= 2 * ((t["end"] - t["start"]).days + 1)
                           for p in pred)
            by_type.setdefault(t["type"], {"v1": [], "v2": []})
            by_type[t["type"]]["v1"].append(int(hit(v1_pred)))
            by_type[t["type"]]["v2"].append(int(hit(v2_pred)))
        row = {"scenario": s, "injected": len(truths), "v1": m1, "v2": m2,
               "explained_events": len(explained),
               "v1_flagged_explained": _explained_hits(v1_pred, explained),
               "v2_flagged_explained": _explained_hits(v2_pred, explained),
               "v2_listed_explained": sum(1 for x in explained if any(
                   it["date"] == str(x["date"].date()) for it in v2["explained_increases"]["items"])),
               "by_type": by_type, "runtime_s": round(time.perf_counter() - t0, 1),
               "truths": [{**t, "start": str(t["start"].date()), "end": str(t["end"].date())} for t in truths],
               "v1_pred": [{k: p[k] for k in ("start", "end", "daypart", "excess_kwh")} for p in v1_pred],
               "v2_pred": v2_pred, "v2_ledger_ok": v2["ledger_checks"]["per_interval_within_eligible"]}
        scen.append(row)
        if progress:
            progress(s, row)
    agg = {}
    for eng in ("v1", "v2"):
        rows = [x[eng] for x in scen if x["injected"] > 0]
        agg[eng] = {k: float(np.mean([r[k] for r in rows])) for k in ("precision", "recall", "f1", "energy_within_30")} if rows else {}
        agg[eng]["false_positives_on_clean_building"] = scen[0][eng]["n_pred"] if scen and scen[0]["injected"] == 0 else None
        agg[eng]["flagged_explained_increases"] = int(sum(x[f"{eng}_flagged_explained"] for x in scen))
    types = {}
    for x in scen:
        for t, v in x["by_type"].items():
            types.setdefault(t, {"v1": [], "v2": []})
            types[t]["v1"] += v["v1"]; types[t]["v2"] += v["v2"]
    agg["recall_by_type"] = {t: {"v1": float(np.mean(v["v1"])), "v2": float(np.mean(v["v2"])), "n": len(v["v1"])} for t, v in types.items()}
    agg["explained_events_total"] = int(sum(x["explained_events"] for x in scen))
    agg["v2_listed_explained"] = int(sum(x["v2_listed_explained"] for x in scen))
    return {"label": "SİNTETİK V1–V2 müqayisəsi — real hakaton cavablarına qarşı dəqiqlik deyil", "seed": seed,
            "aggregate": agg, "scenarios": scen}
