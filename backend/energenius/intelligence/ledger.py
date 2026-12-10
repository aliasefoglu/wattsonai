"""Unified interval-level energy allocation ledger (no double counting).

Per interval t:  y = actual, B = learned normal (ML baseline), R = efficient reference (empty building + people
present; = B where no reference exists).

  eligible(t)   = max(0, y - min(B, R))
  recurring(t)  = rows of a recurring finding NOT covered by a temporary finding:   max(0, y - R)
                  rows covered by a temporary finding:                              max(0, min(y, B) - R)
  temporary(t)  = max(0, y - max(B, R))
  => recurring(t) + temporary(t) <= eligible(t) for every interval (checked).

Each finding's per-interval positive parts are multiplied by one noise-debias factor
s = clip(signed sum / positive sum, 0, 1) so that random positive noise is not counted as waste (the factor can
only lower an allocation, never raise it). Findings are allocated in priority order; an interval's layer capacity
is used once. The official total is the sum of the official findings' allocations, read from this ledger, and the
monthly / annual numbers are aggregated from the same ledger.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from .types import Candidate


def build_ledger(f: pd.DataFrame, B: pd.Series, R: pd.Series | None, official: list[Candidate], others: list[Candidate]) -> tuple[pd.DataFrame, dict]:
    y = f.energy_kwh.where(f.valid_energy.astype(bool), 0.0).values.astype(float)
    b = B.values.astype(float)
    r = R.values.astype(float) if R is not None else np.full(len(f), np.nan)
    r = np.where(np.isnan(r), b, r)
    eligible = np.clip(y - np.minimum(b, r), 0, None)
    temp_cov = np.zeros(len(f), bool)
    for c in official:
        if c.detector == "temporary":
            temp_cov[c.rows] = True
    rec_cap = np.where(temp_cov, np.clip(np.minimum(y, b) - r, 0, None), np.clip(y - r, 0, None))
    tmp_cap = np.clip(y - np.maximum(b, r), 0, None)
    rec_alloc = np.zeros(len(f)); tmp_alloc = np.zeros(len(f))
    rec_id = np.full(len(f), "", dtype=object); tmp_id = np.full(len(f), "", dtype=object)
    reason = np.full(len(f), "", dtype=object)

    def allocate(c: Candidate, record: bool) -> float:
        rows = c.rows
        if c.detector == "recurring":
            cap, signed = rec_cap, (np.where(temp_cov[rows], np.minimum(y[rows], b[rows]), y[rows]) - r[rows])
            used = rec_alloc
        else:
            cap, signed = tmp_cap, (y[rows] - np.maximum(b[rows], r[rows]))
            used = tmp_alloc
        avail = np.clip(cap[rows] - used[rows], 0, None)
        pos = float(avail.sum())
        if pos <= 0:
            return 0.0
        s = min(max(float(signed.sum()) / float(np.clip(signed, 0, None).sum() or 1.0), 0.0), 1.0)
        part = avail * s
        if record:
            used[rows] += part
            ids = rec_id if c.detector == "recurring" else tmp_id
            for i, v in zip(rows, part):
                if v > 0:
                    ids[i] = c.fid if not ids[i] else ids[i] + "," + c.fid
                    reason[i] = c.category_label
        return float(part.sum())

    for c in sorted(official, key=lambda c: -c.priority):
        c.excess_kwh = allocate(c, True)
    official_rec, official_tmp = rec_alloc.copy(), tmp_alloc.copy()
    # remaining candidates take leftover capacity (reported separately, never added to the official total)
    for c in sorted(others, key=lambda c: -c.priority):
        c.excess_kwh = allocate(c, True)
    led = pd.DataFrame({
        "timestamp": f.ts.dt.strftime("%Y-%m-%d %H:%M"), "actual_kwh": y, "baseline_kwh": b, "reference_kwh": r,
        "eligible_excess_kwh": eligible, "recurring_alloc_kwh": official_rec, "temporary_alloc_kwh": official_tmp,
        "official_alloc_kwh": official_rec + official_tmp, "all_candidates_alloc_kwh": rec_alloc + tmp_alloc,
        "recurring_finding_id": rec_id, "temporary_finding_id": tmp_id, "allocation_reason": reason})
    tol = 1e-6
    checks = {
        "per_interval_within_eligible": bool(np.all(rec_alloc + tmp_alloc <= eligible + tol)),
        "official_findings_sum_kwh": float(sum(c.excess_kwh for c in official)),
        "ledger_official_sum_kwh": float((official_rec + official_tmp).sum()),
    }
    checks["official_matches_ledger"] = abs(checks["official_findings_sum_kwh"] - checks["ledger_official_sum_kwh"]) < 1e-3
    checks["all_candidates_sum_kwh"] = float((rec_alloc + tmp_alloc).sum())
    return led, checks


def monthly_from_ledger(led: pd.DataFrame, months_az: list[str]) -> list[dict]:
    ts = pd.to_datetime(led.timestamp)
    g = led.groupby(ts.dt.to_period("M"))
    out = []
    for p, grp in g:
        out.append({"period": str(p), "label": f"{months_az[p.month - 1]} {p.year}",
                    "actual_kwh": float(grp.actual_kwh.sum()), "baseline_kwh": float(grp.baseline_kwh.sum()),
                    "recurring_kwh": float(grp.recurring_alloc_kwh.sum()), "temporary_kwh": float(grp.temporary_alloc_kwh.sum()),
                    "official_kwh": float(grp.official_alloc_kwh.sum()), "all_candidates_kwh": float(grp.all_candidates_alloc_kwh.sum())})
    return out
