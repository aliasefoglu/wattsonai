"""Causal (no look-ahead) replay detector.

The main Wattson model is retrospective: its baseline is fitted on the whole year and its segments use the full
period. That is correct for a historical audit, but it cannot say WHEN the anomaly could have been noticed.
This module answers that question independently, using for every day only that day and earlier days:

  reference(d) = robust median / MAD of the same metric on comparable PREVIOUS days
                 (same work/non-work type, similar daily mean outdoor temperature, last 56 days, not already flagged)
  z(d)         = (value(d) - median) / (1.4826 * MAD)
  detection    = first day of the finding with z >= 3, or the second of two consecutive days with z >= 2

No centred windows, no interpolation from the future, no baseline trained on later data. The detection moment is
the end of the last affected hour of the detection day (the day's evidence is complete then).
"""
from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timedelta

import numpy as np

LOOKBACK_DAYS = 56
MIN_REF = 5


def _daily(ts: dict, hours: set[int] | None) -> dict[str, dict]:
    """Per-date value (sum of actual kWh over the given hours of day), mean temperature and work/non-work flag."""
    out: dict[str, dict] = defaultdict(lambda: {"v": 0.0, "n": 0, "t": [], "w": []})
    for i, stamp in enumerate(ts["ts"]):
        d, h = stamp[:10], int(stamp[11:13])
        a = ts["actual"][i]
        if a is None:
            continue
        row = out[d]
        tmp = ts.get("temperature", [None] * len(ts["ts"]))[i]
        if tmp is not None:
            row["t"].append(tmp)
        wd = ts.get("workday", [None] * len(ts["ts"]))[i]
        if wd is not None:
            row["w"].append(bool(wd))
        if hours is None or h in hours:
            row["v"] += float(a)
            row["n"] += 1
    res = {}
    for d, r in out.items():
        if r["n"] == 0:
            continue
        res[d] = {"v": r["v"], "n": r["n"], "t": float(np.mean(r["t"])) if r["t"] else None,
                  "w": (sum(r["w"]) >= len(r["w"]) / 2) if r["w"] else None}
    return dict(sorted(res.items()))


def _z(day: str, rows: dict[str, dict], flagged: set[str]) -> float | None:
    cur = rows[day]
    d0 = datetime.fromisoformat(day)
    for tol in (4.0, 8.0, None):
        ref = []
        for k in range(1, LOOKBACK_DAYS + 1):
            p = (d0 - timedelta(days=k)).date().isoformat()
            r = rows.get(p)
            if r is None or p in flagged or r["w"] != cur["w"] or r["n"] != cur["n"]:
                continue
            if tol is not None and (r["t"] is None or cur["t"] is None or abs(r["t"] - cur["t"]) > tol):
                continue
            ref.append(r["v"])
        if len(ref) >= MIN_REF:
            med = float(np.median(ref))
            mad = float(np.median(np.abs(np.asarray(ref) - med))) * 1.4826
            scale = max(mad, 0.03 * abs(med), 1e-6)   # noise floor: 3 % of the reference level
            return (cur["v"] - med) / scale
    return None


def causal_detection(ts: dict, event: dict) -> dict:
    """First day on which a causal detector would have flagged this finding, using only past data."""
    hours = set(event.get("context", {}).get("hours_of_day") or []) or None
    rows = _daily(ts, hours)
    start, end = event["start"][:10], event["end"][:10]
    # only days before the finding may serve as reference: days inside it are "flagged" as they are seen
    flagged: set[str] = set()
    prev_hi = False
    days = [d for d in rows if start <= d <= end]
    trace = []
    for d in days:
        z = _z(d, rows, flagged)
        trace.append({"date": d, "z": None if z is None else round(z, 2)})
        if z is None:
            prev_hi = False
            continue
        fire = z >= 3 or (z >= 2 and prev_hi)
        prev_hi = z >= 2
        if z >= 2:
            flagged.add(d)
        if fire:
            last_h = max(hours) if hours else 23
            at = f"{d}T{min(last_h + 1, 23):02d}:00:00" if last_h < 23 else f"{d}T23:59:00"
            lag = (datetime.fromisoformat(d) - datetime.fromisoformat(start)).days
            return {"method": "causal", "detected": True, "detected_on": d, "detected_at": at, "lag_days": lag,
                    "z": round(z, 2), "trace": trace,
                    "note": "Yalnız həmin günə qədərki məlumatla aşkarlanıb (gələcək məlumat istifadə olunmayıb)."}
    return {"method": "causal", "detected": False, "detected_on": None, "detected_at": None, "lag_days": None, "trace": trace,
            "note": "Kauzal detektor bu tapıntını onun dövrü ərzində kifayət qədər sübutla aşkarlaya bilmədi; "
                    "tapıntı retrospektiv (bütün il üzrə) analizlə müəyyən edilib."}
