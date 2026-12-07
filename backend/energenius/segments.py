"""Daily daypart residual series and change-point segmentation.

The hackathon evaluates *periods*: a waste event is a run of days on which a given
daypart (or the non-working days) carries excess load. We therefore aggregate
hourly residuals to one value per (series, day) and segment those series with a
one-sided CUSUM / maximum-sum-subarray search. This finds both the start and the end
of a shift (normalisation), tolerates single normal days inside an event, and does
not fragment long events.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd

from .baseline import robust_scale

# Series definitions: (series_id, official daypart label, row filter)
SERIES = [
    ("night", "gecə"),
    ("early", "səhər tezdən"),
    ("work", "iş saatları"),
    ("evening", "axşam"),
    ("nonwork", "qeyri-iş günü"),
]


def series_mask(f: pd.DataFrame, sid: str) -> pd.Series:
    wd = f.part_is_workday.astype(bool)
    if sid == "nonwork":
        return ~wd
    dp = {"night": "gecə", "early": "səhər tezdən", "work": "iş saatları", "evening": "axşam"}[sid]
    return (f.daypart == dp) & wd


def daily_series(f: pd.DataFrame, resid: pd.Series, expected: pd.Series, sid: str) -> pd.DataFrame:
    m = series_mask(f, sid) & f.valid_energy.astype(bool)
    g = pd.DataFrame({"d": f.part_date[m], "r": resid[m], "e": expected[m], "a": f.energy_kwh[m]})
    out = g.groupby("d").agg(r=("r", "mean"), e=("e", "mean"), a=("a", "mean"), n=("r", "count"),
                             r_sum=("r", "sum"), e_sum=("e", "sum"))
    return out


@dataclass
class Segment:
    start: int
    end: int  # inclusive index into the daily series
    score: float


def max_sum_segments(x: np.ndarray, k: float, h: float, max_segments: int = 20, min_len: int = 1) -> list[Segment]:
    """Repeatedly extract the maximum-sum subarray of (x - k) whose sum exceeds h.
    Equivalent to a one-sided CUSUM with reset, but returns exact start/end."""
    y = np.asarray(x, dtype=float) - k
    y = np.where(np.isnan(y), -k, y)
    taken = np.zeros(len(y), dtype=bool)
    segs: list[Segment] = []
    for _ in range(max_segments):
        best, best_s, best_e = 0.0, -1, -1
        cur, cur_s = 0.0, 0
        for i in range(len(y)):
            if taken[i]:
                cur, cur_s = 0.0, i + 1
                continue
            if cur <= 0:
                cur, cur_s = y[i], i
            else:
                cur += y[i]
            if cur > best:
                best, best_s, best_e = cur, cur_s, i
        if best_s < 0 or best < h:
            break
        if best_e - best_s + 1 >= min_len:
            segs.append(Segment(best_s, best_e, best))
        taken[best_s:best_e + 1] = True
    return sorted(segs, key=lambda s: s.start)


def detect_series_segments(ds: pd.DataFrame, k_sigma: float = 0.75, h_sigma: float = 5.0) -> tuple[list[Segment], float]:
    """Segments on the daily mean-residual series of one daypart. Scale = robust sd of daily means."""
    if len(ds) < 5:
        return [], 1.0
    sd = robust_scale(ds.r.values, floor=0.25)
    segs = max_sum_segments(ds.r.values / sd, k=k_sigma, h=h_sigma)
    return segs, sd


def core_segments(z: np.ndarray, k_core: float = 2.0, h_core: float = 6.0, k_ext: float = 1.0,
                  max_gap: int = 1, split_len: int = 3) -> list[Segment]:
    """Two-level segmentation: strong cores (max-sum with a high drift allowance, so separate
    events are not chained together across normal stretches) and then boundary extension
    with a lower allowance so gradual onsets/offsets are kept. Extension stops at the first
    run of more than `max_gap` days below k_ext, or at a neighbouring core."""
    z = np.where(np.isnan(z), 0.0, z)
    cores = []
    for c in max_sum_segments(z, k=k_core, h=h_core):
        cores.extend(_split_on_normal(z, c, k_ext, h_core, split_len))
    cores.sort(key=lambda c: c.start)
    out: list[Segment] = []
    n = len(z)
    for i, c in enumerate(cores):
        lo_lim = cores[i - 1].end + 1 if i > 0 else 0
        hi_lim = cores[i + 1].start - 1 if i + 1 < len(cores) else n - 1
        s, e = c.start, c.end
        while s - 1 >= lo_lim:
            win = z[max(lo_lim, s - 1 - max_gap):s]
            if z[s - 1] > k_ext:
                s -= 1
            elif len(win) > 1 and win[0] > k_ext and np.all(win[1:] > 0):
                s -= len(win)
            else:
                break
        while e + 1 <= hi_lim:
            win = z[e + 1:min(hi_lim, e + 1 + max_gap) + 1]
            if z[e + 1] > k_ext:
                e += 1
            elif len(win) > 1 and win[-1] > k_ext and np.all(win[:-1] > 0):
                e += len(win)
            else:
                break
        out.append(Segment(s, e, float(np.sum(z[s:e + 1] - k_ext))))
    return out


def _split_on_normal(z: np.ndarray, seg: Segment, k_ext: float, h: float, split_len: int) -> list[Segment]:
    """A max-sum segment can chain two strong events across a normal stretch. Split it where
    the 5-day centred mean drops below k_ext for at least `split_len` consecutive days, then
    trim weak edges and keep pieces that are still significant."""
    sub = z[seg.start:seg.end + 1]
    if len(sub) < 2 * split_len + 1:
        return [seg]
    roll = pd.Series(sub).rolling(5, center=True, min_periods=2).mean().values
    normal = roll < k_ext
    pieces, cur_start, run = [], 0, 0
    for i, nrm in enumerate(normal):
        run = run + 1 if nrm else 0
        if run == split_len:
            pieces.append((cur_start, i - split_len))
        if not nrm and run == 0 and (pieces and pieces[-1][1] >= cur_start - 1) and i > 0 and normal[i - 1]:
            pass
        if run >= split_len:
            cur_start = i + 1
    pieces.append((cur_start, len(sub) - 1))
    out = []
    for a, b in pieces:
        while a <= b and sub[a] <= k_ext:
            a += 1
        while b >= a and sub[b] <= k_ext:
            b -= 1
        if a > b:
            continue
        score = float(np.sum(sub[a:b + 1] - k_ext))
        if score >= h:
            out.append(Segment(seg.start + a, seg.start + b, score))
    return out or [seg]


def split_level_changes(z: np.ndarray, seg: Segment, min_side: int = 4, min_shift: float = 1.5,
                        rel_shift: float = 0.35, depth: int = 3) -> list[Segment]:
    """Binary segmentation of a detected segment on its mean level. The official scoring merges
    pieces of one real event (volumes are summed) but a single row spanning two real events can
    match neither (length > 2x). Splitting at a clear level change is therefore the safer error."""
    sub = z[seg.start:seg.end + 1]
    n = len(sub)
    if depth <= 0 or n < 2 * min_side:
        return [seg]
    best_k, best_gain = None, 0.0
    tot = np.sum((sub - sub.mean()) ** 2)
    for k in range(min_side, n - min_side + 1):
        a, b = sub[:k], sub[k:]
        gain = tot - np.sum((a - a.mean()) ** 2) - np.sum((b - b.mean()) ** 2)
        if gain > best_gain:
            best_k, best_gain = k, gain
    if best_k is None:
        return [seg]
    a, b = sub[:best_k], sub[best_k:]
    shift = abs(a.mean() - b.mean())
    hi = max(a.mean(), b.mean())
    if shift < min_shift or shift < rel_shift * hi:
        return [seg]
    # a steady ramp also has a large best split; require the step to be sharper than the local trend
    win = min(3, best_k, n - best_k)
    step = abs(sub[best_k:best_k + win].mean() - sub[best_k - win:best_k].mean())
    if step < 0.6 * shift:
        return [seg]
    left = Segment(seg.start, seg.start + best_k - 1, float(np.sum(a)))
    right = Segment(seg.start + best_k, seg.end, float(np.sum(b)))
    return (split_level_changes(z, left, min_side, min_shift, rel_shift, depth - 1)
            + split_level_changes(z, right, min_side, min_shift, rel_shift, depth - 1))
