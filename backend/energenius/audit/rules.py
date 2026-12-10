"""Wattson Audit Engine: rule families. Each rule is a generic engineering test; its windows, comparison days and
levels are derived from the uploaded data. Each accepted finding owns a per-hour allocation (kWh) so the ledger can
prove that no energy is counted twice.

Rules
 1. Schedule windows on working days (early start / late stop): load above the same day's empty-building level, minus
    the energy needed by the people present (share learned on the days when the systems ran on time).
 2. Persistent 24-hour base-load step: change points confirmed at the same outdoor temperature; size from a local
    temperature regression.
 3. Non-working-day daytime schedule: daytime rise on duty-staff-only days compared with equally empty control days.
 4. Holiday morning start: the working-day morning start firing on an empty non-working day.
 5. Occupied non-working days whose load does not follow the number of people.
 6. Working-night out-of-schedule load relative to the adjacent quiet hours.
 7. Working-hour HVAC anomalies: same hour, similar temperature, other working days (people-adjusted).
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any

import numpy as np
import pandas as pd
from sklearn.linear_model import HuberRegressor

from .config import AuditConfig

AZ_MON = ["yanvar", "fevral", "mart", "aprel", "may", "iyun", "iyul", "avqust", "sentyabr", "oktyabr", "noyabr", "dekabr"]


def dtxt(d) -> str:
    d = pd.Timestamp(d)
    return f"{d.day} {AZ_MON[d.month - 1]}"


def rng_txt(a, b) -> str:
    a, b = pd.Timestamp(a), pd.Timestamp(b)
    if a.normalize() == b.normalize():
        return dtxt(a)
    if a.month == b.month:
        return f"{a.day}–{b.day} {AZ_MON[a.month - 1]}"
    return f"{dtxt(a)}–{dtxt(b)}"


def n0(x: float) -> str:
    return f"{x:,.0f}".replace(",", " ")


def n1(x: float) -> str:
    return f"{x:.1f}".replace(".", ",")


@dataclass(eq=False)
class Finding:
    category: str
    label: str
    daypart: str
    measure: str
    alloc: np.ndarray                      # kWh per frame row (0 where not owned)
    days: list                             # affected calendar days
    excess_low: float
    excess_high: float
    snr: float | None
    evidence: dict[str, Any]
    evidence_short: str
    cause: str
    confirmation: str
    prevention: str
    comparison_basis: str
    alternatives: dict[str, float] = field(default_factory=dict)
    conf_inputs: dict[str, Any] = field(default_factory=dict)
    confidence: dict[str, Any] = field(default_factory=dict)
    ref_floor: np.ndarray | None = None    # the finding's own reference level per row (NaN where not defined)
    fid: str = ""
    rank: int = 0
    selected: bool = False

    @property
    def excess(self) -> float:
        return float(self.alloc.sum())

    @property
    def start(self) -> str:
        return str(pd.Timestamp(min(self.days)).date())

    @property
    def end(self) -> str:
        return str(pd.Timestamp(max(self.days)).date())


# --------------------------------------------------------------------------- day x hour grid
class Grid:
    def __init__(self, f: pd.DataFrame):
        cal = f.ts.dt.normalize()
        self.days = pd.DatetimeIndex(np.sort(cal.unique()))
        self.D = len(self.days)
        di = self.days.searchsorted(cal.values)
        h = f.hour.values.astype(int)
        valid = f.valid_energy.astype(bool).values
        self.n = len(f)
        self.Y = np.full((self.D, 24), np.nan)
        self.Y[di[valid], h[valid]] = f.energy_kwh.values[valid]
        self.T = np.full((self.D, 24), np.nan)
        self.T[di, h] = f.temperature.values
        self.has_occ = bool(f.has_occupancy.any()) if "has_occupancy" in f else f.occupancy.notna().any()
        self.O = np.full((self.D, 24), np.nan)
        if self.has_occ:
            occ = f.occupancy.astype(float).values.copy()
            if "occ_imputed" in f:
                occ[f.occ_imputed.astype(bool).values] = np.nan
            self.O[di, h] = occ
        self.R = np.full((self.D, 24), -1, dtype=int)
        self.R[di, h] = np.arange(self.n)
        wd = f.groupby(cal).is_workday.first().astype(bool)
        self.W = wd.reindex(self.days).fillna(False).values.astype(bool)
        self.dow = self.days.dayofweek.values

    def rows(self, d: int, hours) -> list[int]:
        return [int(self.R[d, h]) for h in hours if self.R[d, h] >= 0 and not np.isnan(self.Y[d, h])]


def nanmean(a, axis=None):
    with np.errstate(all="ignore"):
        import warnings
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", category=RuntimeWarning)
            return np.nanmean(a, axis=axis)


def nanmedian(a, axis=None):
    import warnings
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", category=RuntimeWarning)
        return np.nanmedian(a, axis=axis)


def mad_sd(x) -> float:
    x = np.asarray(x, float)
    x = x[~np.isnan(x)]
    if len(x) < 3:
        return float("nan")
    return float(1.4826 * np.median(np.abs(x - np.median(x))))


def ar_inflation(x) -> float:
    x = np.asarray(x, float)
    x = x[~np.isnan(x)]
    if len(x) < 10:
        return 1.0
    rho = float(np.corrcoef(x[:-1], x[1:])[0, 1])
    rho = min(max(rho, 0.0), 0.9)
    return math.sqrt((1 + rho) / (1 - rho))


def otsu_split(x: np.ndarray) -> tuple[float, float] | None:
    """Two-regime split of a 1-D sample (between-class variance). Returns (threshold, separation in pooled sd)."""
    v = np.sort(x[~np.isnan(x)])
    if len(v) < 8:
        return None
    best = (-1.0, None)
    for t in v[2:-2]:
        a, b = v[v <= t], v[v > t]
        s = len(a) * len(b) * (a.mean() - b.mean()) ** 2
        if s > best[0]:
            best = (s, t)
    t = best[1]
    a, b = v[v <= t], v[v > t]
    pooled = math.sqrt(((a.var() * len(a)) + (b.var() * len(b))) / len(v)) or 1e-9
    return float(t), float((b.mean() - a.mean()) / pooled)


# --------------------------------------------------------------------------- schedule profile
def schedule_profile(g: Grid, ws: int, we: int, cfg: AuditConfig) -> dict:
    """Active hours of a typical working day from the median profile; the empty-building quiet block precedes the
    first active hour. Nothing is assumed about the building beyond its stated working hours."""
    med = nanmedian(g.Y[g.W], axis=0)
    if np.isnan(med).all():
        return {"ok": False}
    order = np.argsort(np.where(np.isnan(med), np.inf, med))[:cfg.quiet_block_hours]
    low = float(med[order].mean())
    peak = float(np.nanmax(med))
    # hour-to-hour noise of the emptiest hours (within-day deviation): an hour is active when its typical load is clearly
    # above the empty level - a fixed share of the peak alone would hide a moderate early start inside the "quiet" block
    lowest = g.Y[:, order]
    sig_h = mad_sd((lowest - nanmean(lowest, axis=1)[:, None]).ravel())
    sig_h = sig_h if sig_h == sig_h and sig_h > 0 else 0.0
    thr = low + min(cfg.active_share * (peak - low), max(4 * sig_h, 0.05 * (peak - low)))
    active = med > thr
    s0 = ws
    while s0 > 0 and active[s0 - 1]:
        s0 -= 1
    s1 = we
    while s1 < 24 and active[s1]:
        s1 += 1
    quiet = [(s0 - k) % 24 for k in range(cfg.quiet_block_hours, 0, -1)]
    if any(active[h] for h in quiet):
        quiet = [h for h in range(24) if not active[h]][:cfg.quiet_block_hours]
    return {"ok": True, "median": med, "threshold": thr, "quiet_level": low, "peak": peak, "active": active,
            "system_start": s0, "system_stop": s1, "quiet_hours": quiet, "work_start": ws, "work_end": we}


def empty_level(g: Grid, quiet: list[int]) -> tuple[np.ndarray, np.ndarray, float]:
    """Same-day empty-building level E_d (mean of the quiet block) and the quiet-hour occupancy; hourly noise."""
    E = nanmean(g.Y[:, quiet], axis=1)
    E = pd.Series(E).interpolate(limit_direction="both").values
    Oq = nanmean(g.O[:, quiet], axis=1) if g.has_occ else np.full(g.D, np.nan)
    dev = (g.Y[:, quiet] - E[:, None]).ravel()
    sig = mad_sd(dev)
    return E, Oq, (sig if sig == sig and sig > 0 else 1.0)


# --------------------------------------------------------------------------- rule 1: schedule windows
def prior_people_share(g: Grid, E, Oq, duty: float) -> float | None:
    """Initial energy per extra person-hour: occupied non-working days (median ratio), else working hours."""
    ratios = []
    for d in np.where(~g.W)[0]:
        hrs = [h for h in range(24) if g.O[d, h] > duty and not np.isnan(g.Y[d, h])]
        if len(hrs) >= 3:
            n = float(np.nansum(np.clip(g.O[d, hrs] - Oq[d], 0, None)))
            if n > 0:
                ratios.append(float(np.nansum(g.Y[d, hrs] - E[d])) / n)
    if len(ratios) >= 3:
        return float(np.median(ratios))
    wd = np.where(g.W)[0]
    y = (g.Y[wd] - E[wd, None]).ravel()
    n = np.clip(g.O[wd] - Oq[wd, None], 0, None).ravel()
    ok = ~np.isnan(y) & ~np.isnan(n) & (n > 50)
    return float(np.median(y[ok] / n[ok])) if ok.sum() > 50 else None


def people_share(g: Grid, E, Oq, windows: dict[str, list[int]], cfg: AuditConfig, sig_q: float, duty: float) -> dict:
    """Energy per additional person-hour, learned on the natural-experiment control days: the working days on which,
    at the window hour with the fewest people, the load was back at the empty level plus the people present.
    Iterated (hard-assignment EM) from a prior learned on occupied non-working days."""
    beta = prior_people_share(g, E, Oq, duty)
    if beta is None:
        return {"beta": None, "controls": {}, "per_window": {}}
    wdays = np.where(g.W)[0]
    hstar = {}
    for name, hrs in windows.items():
        if hrs:
            occ_med = [nanmedian(g.O[wdays, h]) for h in hrs]
            hstar[name] = hrs[int(np.nanargmin(occ_med))] if not np.isnan(occ_med).all() else hrs[-1]
    controls: dict[str, list[int]] = {}
    prior = beta
    for _ in range(20):
        num = den = 0.0
        controls = {}
        for name, h in hstar.items():
            dO = np.clip(g.O[wdays, h] - Oq[wdays], 0, None)
            x = g.Y[wdays, h] - E[wdays] - beta * np.nan_to_num(dO)
            tol = np.maximum(3 * sig_q, 0.25 * beta * np.nan_to_num(dO))
            ctrl = wdays[(np.abs(x) <= tol)]
            if len(ctrl) < 3:
                continue
            controls[name] = [int(d) for d in ctrl]
            hrs = windows[name]
            y = g.Y[np.ix_(ctrl, hrs)] - E[ctrl, None]
            n = np.clip(g.O[np.ix_(ctrl, hrs)] - Oq[ctrl, None], 0, None)
            ok = ~np.isnan(y) & ~np.isnan(n)
            num += float((y[ok] * n[ok]).sum())
            den += float((n[ok] ** 2).sum())
        if den <= 0:
            break
        nb = max(num / den, 0.0)
        if abs(nb - beta) < 1e-4:
            beta = nb
            break
        beta = nb
    per_window = {name: {"split_hour": hstar[name], "control_days": len(controls.get(name, []))} for name in hstar}
    if not controls:
        return {"beta": prior, "beta_low": prior * 0.8, "beta_high": prior * 1.2, "controls": {}, "per_window": per_window,
                "prior": prior, "source": "qeyri-iş günü tədbirləri (nəzarət günləri tapılmadı)"}
    rng = np.random.default_rng(7)
    allc = [(name, d) for name, ds in controls.items() for d in ds]
    bs = []
    for _ in range(200):
        pick = [allc[i] for i in rng.integers(0, len(allc), len(allc))]
        nu = de = 0.0
        for name, d in pick:
            hrs = windows[name]
            y = g.Y[d, hrs] - E[d]
            n = np.clip(g.O[d, hrs] - Oq[d], 0, None)
            ok = ~np.isnan(y) & ~np.isnan(n)
            nu += float((y[ok] * n[ok]).sum())
            de += float((n[ok] ** 2).sum())
        if de > 0:
            bs.append(max(nu / de, 0.0))
    lo, hi = (float(np.percentile(bs, 10)), float(np.percentile(bs, 90))) if bs else (beta, beta)
    return {"beta": beta, "beta_low": lo, "beta_high": hi, "controls": controls, "per_window": per_window, "prior": prior,
            "source": "nəzarət günləri (təbii eksperiment)"}


def schedule_window_rule(g: Grid, f: pd.DataFrame, prof: dict, E, Oq, sig_q, ps: dict, name: str, hrs: list[int],
                         cfg: AuditConfig) -> tuple[Finding | None, dict]:
    label = {"morning": "Səhər sistemlərin erkən işə düşməsi", "evening": "Axşam sistemlərin gec söndürülməsi"}[name]
    status = {"label": label, "status": "yoxlanıldı, təsdiqlənmədi", "elevated_share": None}
    if not hrs:
        status["status"] = "pəncərə yoxdur (sistemlər iş saatına uyğun işləyir)"
        return None, status
    beta = ps.get("beta")
    if beta is None:
        status["status"] = "qiymətləndirilmədi: nəzarət günləri tapılmadı (insan payı öyrənilə bilmədi)"
        return None, status
    wdays = np.where(g.W)[0]
    ctrl = set(ps["controls"].get(name, []))

    def day_x(b):
        y = g.Y[np.ix_(wdays, hrs)] - E[wdays, None]
        n = np.clip(g.O[np.ix_(wdays, hrs)] - Oq[wdays, None], 0, None)
        return y - b * np.nan_to_num(n)

    r = day_x(beta)
    X = np.nansum(r, axis=1)
    day_noise = cfg.snr_min * sig_q * math.sqrt(len(hrs))
    waste = np.array([(d not in ctrl) and X[i] > day_noise for i, d in enumerate(wdays)])
    status["elevated_share"] = float(waste.mean()) if len(waste) else None
    if waste.sum() < cfg.recurring_min_days:
        return None, status
    idx = np.where(waste)[0]
    span = wdays[(wdays >= wdays[idx[0]]) & (wdays <= wdays[idx[-1]])]
    share_in_span = waste.sum() / max(len(span), 1)
    status["elevated_share"] = float(share_in_span)
    if share_in_span < cfg.recurring_min_share:
        status["status"] = f"təkrarlanma payı {share_in_span:.0%} (< {cfg.recurring_min_share:.0%})"
        return None, status
    alloc = np.zeros(g.n)
    for i in idx:
        d = wdays[i]
        pos = np.clip(np.nan_to_num(r[i]), 0, None)
        if pos.sum() <= 0:
            continue
        part = pos / pos.sum() * X[i]
        for j, h in enumerate(hrs):
            if g.R[d, h] >= 0 and not np.isnan(g.Y[d, h]):
                alloc[g.R[d, h]] += part[j]
    total = float(alloc.sum())
    noise = sig_q * math.sqrt(len(idx) * len(hrs)) * ar_inflation((g.Y[:, prof["quiet_hours"]] - E[:, None]).ravel())
    snr = total / max(noise, 1e-9)
    Eref = float(np.nanmean(E[wdays[idx]]))
    mean_load = float(np.nanmean(g.Y[np.ix_(wdays[idx], hrs)]))
    if snr < cfg.snr_min or (mean_load - Eref) / max(Eref, 1e-9) < cfg.min_rel_excess:
        status["status"] = f"SNR {snr:.1f} və ya nisbi artıq kiçikdir"
        return None, status
    # range: people share band
    lo = float(np.clip(np.nansum(day_x(ps["beta_high"]), axis=1)[idx], 0, None).sum())
    hi = float(np.clip(np.nansum(day_x(ps["beta_low"]), axis=1)[idx], 0, None).sum())
    no_people = float(np.clip(np.nansum(day_x(0.0), axis=1)[idx], 0, None).sum())
    # natural experiment: control days vs waste days at the same window
    cdays = np.array(sorted(ctrl), dtype=int)
    occ_w = float(nanmean(g.O[np.ix_(wdays[idx], hrs)])) if g.has_occ else None
    nat = None
    if len(cdays):
        c_load = float(nanmean(g.Y[np.ix_(cdays, hrs)]))
        c_occ = float(nanmean(g.O[np.ix_(cdays, hrs)])) if g.has_occ else None
        c_E = float(np.nanmean(E[cdays]))
        blocks = _blocks(g.days[cdays])
        # did the next hours (morning) / previous hours (evening) compensate on control days?
        nxt = [h for h in ([prof["work_start"], prof["work_start"] + 1] if name == "morning" else [prof["work_end"] - 1])]
        comp = float(nanmean(g.Y[np.ix_(cdays, nxt)])) - float(nanmean(g.Y[np.ix_(wdays[idx], nxt)]))
        nat = {"control_days": len(cdays), "control_periods": [rng_txt(a, b) for a, b in blocks[:4]],
               "control_load_kwh_h": c_load, "control_occupancy": c_occ, "control_empty_level_kwh_h": c_E,
               "waste_load_kwh_h": mean_load, "waste_occupancy": occ_w,
               "adjacent_hours_difference_kwh_h": comp, "adjacent_hours": nxt}
    hh = f"{hrs[0]:02d}:00–{hrs[-1]:02d}:59"
    per_day = total / len(idx)
    if name == "morning":
        cause = (f"Ehtimal: AHU/HVAC iş günləri {hrs[0]:02d}:00-da tam rejimə keçir, halbuki iş {prof['work_start']:02d}:00-da "
                 f"başlayır və bu saatlarda binada orta {n0(occ_w or 0)} nəfər olur (sabit taymer). Sahədə BMS cədvəli ilə təsdiqlənməlidir.")
        prevention = "Optimal start: başlanğıc saatı xarici temperatura görə hesablanır; BMS taymeri təqvimə bağlanır."
    else:
        cause = (f"Ehtimal: iş günü {prof['work_end']:02d}:00-da bitir, amma HVAC/işıqlandırma {hrs[-1] + 1:02d}:00-a qədər iş "
                 f"rejimində qalır (gec söndürmə). Sahədə BMS cədvəli ilə təsdiqlənməlidir.")
        prevention = "İnsan sayına görə mərhələli söndürmə; gec işləyənlər üçün zonal rejim."
    nat_txt = ""
    if nat:
        nat_txt = (f" Nəzarət günlərində ({', '.join(nat['control_periods'][:2])}) eyni saatlarda {n1(nat['control_load_kwh_h'])}"
                   f" idi (boş bina səviyyəsi {n1(nat['control_empty_level_kwh_h'])}).")
    ev_short = (f"{hh} yükü {len(idx)} iş günündə orta {n1(mean_load)} kVt·saat/saat, binada orta {n0(occ_w or 0)} nəfər; "
                f"həmin günün boş bina səviyyəsi {n1(Eref)}.{nat_txt} İnsan payı ({beta:.2f} kVt·saat/nəfər) çıxıldıqdan sonra "
                f"~{n0(per_day)} kVt·saat/gün × {len(idx)} gün.")
    fnd = Finding(
        category="early_start" if name == "morning" else "late_stop", label=label,
        daypart="səhər tezdən" if name == "morning" else "axşam",
        measure="morning_start" if name == "morning" else "evening_stop",
        alloc=alloc, days=list(g.days[wdays[idx]]), excess_low=min(lo, total), excess_high=max(hi, total), snr=snr,
        evidence={"window_hours": hrs, "people_share_kwh_per_person_h": beta,
                  "people_share_band": [ps["beta_low"], ps["beta_high"]], "empty_level_kwh_h": Eref,
                  "mean_window_load_kwh_h": mean_load, "mean_window_occupancy": occ_w, "per_day_kwh": per_day,
                  "recurrence": {"eligible_days": int(len(span)), "elevated_days": int(len(idx)), "share": float(share_in_span)},
                  "natural_experiment": nat, "without_people_allowance_kwh": no_people, "noise_kwh": noise},
        evidence_short=ev_short, cause=cause,
        confirmation="BMS/AHU başlanğıc-dayanma jurnallarını, taymer cədvəlini və zonal temperatur qeydlərini yoxlayın.",
        prevention=prevention,
        comparison_basis="Həmin günün boş bina səviyyəsi + insan payı (təbii eksperimentdən)",
        alternatives={"insan payı aşağı hədd": hi, "insan payı yuxarı hədd": lo, "insan payı çıxılmadan": no_people},
        conf_inputs={"snr": snr, "natural": nat is not None and nat["control_days"] >= cfg.min_control_days,
                     "share": share_in_span, "range_rel": (hi - lo) / max(total, 1e-9)})
    status["status"] = "tapıntı"
    return fnd, status


def _blocks(days: pd.DatetimeIndex, gap_days: int = 4) -> list[tuple]:
    if len(days) == 0:
        return []
    days = pd.DatetimeIndex(sorted(days))
    out, a, b = [], days[0], days[0]
    for d in days[1:]:
        if (d - b).days <= gap_days:
            b = d
        else:
            out.append((a, b))
            a = b = d
    out.append((a, b))
    return sorted(out, key=lambda x: -(x[1] - x[0]).days)


# --------------------------------------------------------------------------- rule 2: base-load step
def _jump(N, Tn, k, w, tol):
    n = len(N)
    b = range(max(0, k - w), k)
    a = range(k, min(n, k + w))
    diffs, ub, ua = [], set(), set()
    for i in b:
        for j in a:
            if not (np.isnan(N[i]) or np.isnan(N[j]) or np.isnan(Tn[i]) or np.isnan(Tn[j])) and abs(Tn[i] - Tn[j]) <= tol:
                diffs.append(N[j] - N[i])
                ub.add(i)
                ua.add(j)
    if len(ub) < 3 or len(ua) < 3:
        return None
    d = np.array(diffs)
    m = float(np.median(d))
    se = 1.4826 * float(np.median(np.abs(d - m))) / math.sqrt(min(len(ub), len(ua)))
    return m, m / max(se, 1e-6)


def step_rule(g: Grid, prof: dict, E, cfg: AuditConfig, taken: np.ndarray | None = None) -> tuple[list[Finding], dict]:
    """Persistent 24-hour level shift. Change points are accepted only when the level differs at the same outdoor
    temperature just before and after; a rise that only coincides with extreme weather is not a step."""
    quiet = prof["quiet_hours"]
    N = E.copy()
    Tn = nanmean(g.T[:, quiet], axis=1)
    Td = nanmean(g.T, axis=1)
    n = g.D
    status = {"label": "24 saatlıq artıq baza yükü (davamlı pillə)", "status": "yoxlanıldı, təsdiqlənmədi", "elevated_share": None}
    J = [_jump(N, Tn, k, cfg.step_jump_window, cfg.step_temp_tol) for k in range(n)]
    ups = sorted([(j[1], k, j[0]) for k, j in enumerate(J) if j and j[0] > 0 and j[1] >= 3.0], reverse=True)
    found: list[Finding] = []
    used = np.zeros(n, bool)
    max_len = int(cfg.step_max_share * n)
    for z_up, ku, jump_up in ups:
        if used[max(0, ku - cfg.step_jump_window):ku + cfg.step_jump_window].any() or len(found) >= 2:
            continue
        downs = [(J[k][0], k, J[k][1]) for k in range(ku + cfg.step_min_days, min(n, ku + max_len) + 1)
                 if k < n and J[k] and J[k][0] < 0 and J[k][1] <= -cfg.snr_min and not used[k]]
        if not downs:
            continue
        jump_dn, kd, z_dn = min(downs)
        if used[max(0, ku - cfg.step_jump_window):min(n, kd + cfg.step_jump_window)].any():
            continue
        seg = np.zeros(n, bool)
        seg[ku:kd] = True
        lo_i, hi_i = max(0, ku - cfg.step_season_pad), min(n, kd + cfg.step_season_pad)
        win = np.zeros(n, bool)
        win[lo_i:hi_i] = True
        fits = []
        for tv, tname in ((Tn, "gecə temperaturu"), (Td, "gündəlik orta temperatur")):
            for tc in (16, 18, 20, 22):
                for th in (8, 12, 16):
                    if th > tc:
                        continue
                    m = win & ~np.isnan(N) & ~np.isnan(tv)
                    X = np.c_[np.clip(tv[m] - tc, 0, None), np.clip(th - tv[m], 0, None), seg[m].astype(float)]
                    try:
                        hr = HuberRegressor(max_iter=1000).fit(X, N[m])
                    except Exception:  # noqa: BLE001
                        continue
                    res = N[m] - hr.predict(X)
                    fits.append((float(np.sqrt((res ** 2).mean())), float(hr.coef_[2]), tname, tc, th, res))
        if not fits:
            continue
        fits.sort(key=lambda x: x[0])
        rmse, step, tname, tc, th, res = fits[0]
        steps_all = [x[1] for x in fits]
        L = int(seg.sum())
        snr = step / (rmse * ar_inflation(res) / math.sqrt(L))
        med_level = float(nanmedian(N))
        jumps = (abs(jump_up) + abs(jump_dn)) / 2
        if (step <= 0 or snr < cfg.snr_min or step / max(med_level, 1e-9) < cfg.min_rel_excess
                or not (0.7 * jumps <= step <= 2.0 * jumps) or abs(jump_dn) < 0.5 * abs(jump_up)):
            continue
        # allocation: the step on every valid hour of the segment, never more than the load above the level without it
        alloc = np.zeros(g.n)
        for d in np.where(seg)[0]:
            floor = E[d] - step
            for h in range(24):
                r = g.R[d, h]
                if r >= 0 and not np.isnan(g.Y[d, h]):
                    alloc[r] = min(step, max(0.0, g.Y[d, h] - floor))
        if taken is not None:
            alloc = np.minimum(alloc, np.clip(taken, 0, None))
        used[ku:kd] = True
        a, b = g.days[ku], g.days[kd - 1]
        # same-temperature evidence at both ends + consistency on non-working days and evening quiet hours
        pre = (g.days >= a - pd.Timedelta(days=cfg.step_jump_window)) & (g.days < a)
        post_seg = (g.days >= a) & (g.days < a + pd.Timedelta(days=cfg.step_jump_window))
        end_in = (g.days > b - pd.Timedelta(days=cfg.step_jump_window)) & (g.days <= b)
        end_out = (g.days > b) & (g.days <= b + pd.Timedelta(days=cfg.step_jump_window))
        nw_in = seg & ~g.W
        nw_out = win & ~seg & ~g.W
        nonwork_diff = float(np.nanmean(N[nw_in]) - np.nanmean(N[nw_out])) if nw_in.any() and nw_out.any() else None
        ev_short = (f"Gecə yükü ({quiet[0]:02d}:00–{quiet[-1]:02d}:59) {dtxt(a)}-də eyni temperaturda "
                    f"{n1(np.nanmean(N[pre]))} → {n1(np.nanmean(N[post_seg]))} kVt·saat-a sıçrayıb (+{n1(jump_up)}, z={z_up:.1f}); "
                    f"{rng_txt(b - pd.Timedelta(days=cfg.step_jump_window - 1), b)} {n1(np.nanmean(N[end_in]))}, sonra "
                    f"{n1(np.nanmean(N[end_out]))} ({n1(jump_dn)}). Temperatura düzəlişli pillə {n1(step)} kVt·saat/saat × 24 × {L} gün.")
        fnd = Finding(
            category="baseload_step", label="24 saatlıq artıq baza yükü (davamlı pillə)", daypart="bütün gün",
            measure="baseload_step", alloc=alloc, days=list(g.days[seg]),
            excess_low=float(min(steps_all) * 24 * L), excess_high=float(max(steps_all) * 24 * L), snr=snr,
            evidence={"step_kwh_h": step, "segment_days": L, "jump_up": {"date": str(a.date()), "kwh_h": jump_up, "z": z_up},
                      "jump_down": {"date": str(g.days[kd].date()), "kwh_h": jump_dn, "z": z_dn},
                      "model": {"temperature": tname, "cooling_balance_c": tc, "heating_balance_c": th, "rmse": rmse,
                                "window_days": int(win.sum())},
                      "step_range_kwh_h": [min(steps_all), max(steps_all)], "nonworking_days_level_difference": nonwork_diff,
                      "natural_experiment": {"before": f"{n1(np.nanmean(N[pre]))} kVt·saat/saat", "after": f"{n1(np.nanmean(N[end_out]))} kVt·saat/saat"}},
            evidence_short=ev_short,
            cause=("Ehtimal: fasiləsiz işləyən yük (məs. server otağının dəqiq kondisionerləri və ya soyutma dövrəsi) artıq "
                   "rejimdə işləyib — nasazlıq və ya səhv təyin nöqtəsi. Səbəbin konkret avadanlıq olması fərziyyədir."),
            confirmation="Server otağı kondisionerlərinin, nasosların və gecə işləyən avadanlığın alt-sayğac/BMS qeydlərini yoxlayın.",
            prevention="Gecə yükü üçün temperatura düzəlişli hədd və avtomatik xəbərdarlıq.",
            comparison_basis="Eyni temperaturda dəyişmə nöqtəsindən əvvəlki/sonrakı səviyyə + yerli temperatur reqressiyası",
            alternatives={f"{x[2]}, {x[4]}/{x[3]} °C": x[1] * 24 * L for x in fits[:4]},
            conf_inputs={"snr": snr, "natural": True, "share": 1.0,
                         "range_rel": (max(steps_all) - min(steps_all)) / max(step, 1e-9)})
        found.append(fnd)
    if found:
        status["status"] = "tapıntı"
        status["elevated_share"] = 1.0
    return found, status


# --------------------------------------------------------------------------- rules 3-5: non-working days
def nonwork_rules(g: Grid, prof: dict, E, Oq, sig_q, ps: dict, cfg: AuditConfig) -> tuple[list[Finding], dict]:
    st: dict[str, dict] = {}
    out: list[Finding] = []
    if not g.has_occ:
        for k, lab in (("nonwork_schedule", "Həftəsonu cədvəli"), ("holiday_morning", "Bayram səhəri startı"),
                       ("event_day", "Tədbir günü artıq yükü")):
            st[k] = {"label": lab, "status": "qiymətləndirilmədi: insan sayı məlumatı yoxdur (naməlum ≠ 0)", "elevated_share": None}
        return out, st
    quiet = prof["quiet_hours"]
    duty = cfg.duty_multiplier * max(float(np.nanpercentile(g.O[:, quiet], 95)), 1.0)
    nw = np.where(~g.W)[0]
    occmax = np.nanmax(np.nan_to_num(g.O, nan=-1), axis=1)
    duty_days = np.array([d for d in nw if 0 <= occmax[d] <= duty], dtype=int)
    event_days = np.array([d for d in nw if occmax[d] > duty], dtype=int)
    # typical weekly rest days = weekdays that are non-working in most weeks
    rest_dows = {d for d in range(7) if (~g.W[g.dow == d]).mean() >= 0.7}
    ws, we, s0, s1 = prof["work_start"], prof["work_end"], prof["system_start"], prof["system_stop"]
    day_h = list(range(ws, we))
    other_h = [h for h in range(24) if h < s0 or h >= s1]
    rise = nanmean(g.Y[:, day_h], axis=1) - nanmean(g.Y[:, other_h], axis=1)
    wk = np.array([d for d in duty_days if g.dow[d] in rest_dows], dtype=int)
    ho = np.array([d for d in duty_days if g.dow[d] not in rest_dows], dtype=int)
    # --- rule 3: weekly rest-day daytime schedule vs equally empty holidays
    s3 = {"label": "Həftəsonu cədvəli (qeyri-iş günü gündüz yükü)", "status": "yoxlanıldı, təsdiqlənmədi", "elevated_share": None}
    if len(wk) >= cfg.recurring_min_days and len(ho) >= cfg.min_control_days:
        ctrl = float(np.nanmedian(rise[ho]))
        diff = rise[wk] - ctrl
        mean_diff = float(np.nanmean(diff))
        se = float(np.sqrt(np.nanvar(rise[wk], ddof=1) / len(wk) + np.nanvar(rise[ho], ddof=1) / len(ho)))
        snr = mean_diff / max(se, 1e-9)
        from scipy import stats
        p = float(stats.ttest_ind(rise[wk], rise[ho], equal_var=False, nan_policy="omit").pvalue)
        share = float(np.mean(diff > 0))
        s3["elevated_share"] = share
        base_lvl = float(np.nanmean(E[wk]))
        if snr >= cfg.snr_min and mean_diff > 0 and mean_diff / max(base_lvl, 1e-9) >= cfg.min_rel_excess and share >= cfg.recurring_min_share:
            alloc = np.zeros(g.n)
            total = mean_diff * len(day_h) * len(wk)
            weights = {}
            for d in wk:
                base = float(nanmean(g.Y[d, other_h]))
                for h in day_h:
                    r = g.R[d, h]
                    if r >= 0 and not np.isnan(g.Y[d, h]):
                        weights[r] = max(0.0, g.Y[d, h] - base - ctrl)
            wsum = sum(weights.values())
            rf = np.full(g.n, np.nan)
            for d in wk:
                base = float(nanmean(g.Y[d, other_h]))
                for h in day_h:
                    if g.R[d, h] >= 0:
                        rf[g.R[d, h]] = base + ctrl
            for r, w in weights.items():
                alloc[r] = w / wsum * total if wsum > 0 else 0.0
            lo = float(np.nanpercentile(diff, 25)) * len(day_h) * len(wk)
            hi = float(np.nanpercentile(diff, 75)) * len(day_h) * len(wk)
            ev = (f"Binada {int(np.nanmin(occmax[wk]))}–{int(np.nanmax(occmax[wk]))} nəfər olan {len(wk)} həftəsonu günündə "
                  f"{ws:02d}:00–{we - 1:02d}:59 yükü kənar saatlardan orta {n1(float(np.nanmean(rise[wk])))} kVt·saat/saat yuxarı qalxır, "
                  f"eyni dərəcədə boş {len(ho)} bayram günündə {n1(ctrl)}. Fərq {n1(mean_diff)} kVt·saat/saat × {len(day_h)} saat × "
                  f"{len(wk)} gün (p={p:.1g}).")
            out.append(Finding(
                category="nonwork_schedule", label="Həftəsonu cədvəli", daypart="qeyri-iş günü", measure="calendar_mode",
                alloc=alloc, days=list(g.days[wk]), excess_low=max(min(lo, total), 0), excess_high=max(hi, total), snr=snr,
                ref_floor=rf,
                evidence={"rest_day_rise_kwh_h": float(np.nanmean(rise[wk])), "holiday_rise_kwh_h": ctrl, "difference_kwh_h": mean_diff,
                          "p_value": p, "rest_days": len(wk), "control_holidays": len(ho), "duty_occupancy_limit": duty,
                          "recurrence": {"eligible_days": len(wk), "elevated_days": int((diff > 0).sum()), "share": share},
                          "natural_experiment": {"control": f"{len(ho)} boş bayram günü", "control_rise_kwh_h": ctrl}},
                evidence_short=ev,
                cause=(f"Ehtimal: həftəsonu {ws:02d}:00–{we:02d}:00 iş cədvəli boş binada da işə düşür (ventilyasiya/soyutma); "
                       "bayram günlərində isə düşmür — taymer həftənin gününə bağlıdır."),
                confirmation="BMS həftəlik cədvəlini və həftəsonu AHU iş rejimini yoxlayın.",
                prevention="Təqvimə bağlı 'boş bina' rejimi: növbətçi heyət üçün minimal zona.",
                comparison_basis="Eyni dərəcədə boş bayram günlərinin gündüz artımı",
                alternatives={"25-ci faiz": lo, "75-ci faiz": hi},
                conf_inputs={"snr": snr, "natural": True, "share": share, "range_rel": (hi - lo) / max(total, 1e-9)}))
            s3["status"] = "tapıntı"
    else:
        s3["status"] = "qiymətləndirilmədi: kifayət qədər boş həftəsonu və ya nəzarət (bayram) günü yoxdur"
    st["nonwork_schedule"] = s3
    # --- rule 4: holiday morning start (working-day timer firing on an empty non-working day)
    s4 = {"label": "Bayram səhəri: iş günü taymerinin işə düşməsi", "status": "yoxlanıldı, təsdiqlənmədi", "elevated_share": None}
    flagged = []
    if s0 < ws:
        for d in duty_days:
            pre = [h for h in range(s0 - 3, s0) if h >= 0]
            b0 = float(nanmean(g.Y[d, pre]))
            run = []
            for h in range(s0, we):
                if not np.isnan(g.Y[d, h]) and g.Y[d, h] - b0 > 3 * sig_q:
                    run.append(h)
                else:
                    break
            if len(run) < 2:
                continue
            post = [h for h in range(run[-1] + 1, min(24, run[-1] + 4))]
            base = float(nanmean(np.r_[g.Y[d, pre], g.Y[d, post]]))
            x = float(np.nansum(g.Y[d, run] - base))
            noise = sig_q * math.sqrt(len(run)) * 1.5
            if x / noise >= cfg.snr_min and x > 0:
                flagged.append((d, run, base, x, x / noise))
    for d, run, base, x, snr in flagged:
        alloc = np.zeros(g.n)
        pos = np.clip(g.Y[d, run] - base, 0, None)
        for j, h in enumerate(run):
            if g.R[d, h] >= 0:
                alloc[g.R[d, h]] = pos[j] / pos.sum() * x
        after = run[-1] + 1
        ev = (f"{run[0]:02d}:00–{run[-1]:02d}:59 yükü {n0(np.nanmin(g.Y[d, run]))}–{n0(np.nanmax(g.Y[d, run]))} kVt·saat, binada "
              f"{int(np.nanmin(g.O[d, run]))}–{int(np.nanmax(g.O[d, run]))} nəfər. Saat {after:02d}:00-da "
              f"{n0(g.Y[d, after]) if after < 24 and not np.isnan(g.Y[d, after]) else '–'}-ə düşür; əvvəlki saatlarda {n0(base)} ətrafında.")
        out.append(Finding(
            category="holiday_morning", label="Bayram səhəri startı", daypart="qeyri-iş günü", measure="calendar_mode",
            alloc=alloc, days=[g.days[d]], excess_low=x * 0.9, excess_high=x * 1.1, snr=snr,
            evidence={"hours": run, "base_kwh_h": base, "weekday": int(g.dow[d])},
            evidence_short=ev,
            cause="Ehtimal: taymer bayram təqvimini tanımır — iş günü səhər startı bayram günü işə düşüb.",
            confirmation="BMS təqvimində bayram günlərinin qeyd olunub-olunmadığını yoxlayın.",
            prevention="Rəsmi bayram təqvimini BMS-ə yükləyin.",
            comparison_basis="Həmin günün əvvəlki və sonrakı boş saatlarının ortası",
            conf_inputs={"snr": snr, "natural": False, "share": 1.0, "range_rel": 0.2}))
    if flagged:
        s4["status"] = "tapıntı"
    st["holiday_morning"] = s4
    # --- rule 5: occupied non-working days whose load does not follow people
    s5 = {"label": "Az adamlı qeyri-iş günündə bütün binanın işləməsi", "status": "yoxlanıldı, təsdiqlənmədi", "elevated_share": None}
    rows5 = []
    for d in event_days:
        hrs = [h for h in range(24) if g.O[d, h] > duty and not np.isnan(g.Y[d, h])]
        if len(hrs) < 3:
            continue
        x = float(np.nansum(g.Y[d, hrs] - E[d]))
        n = float(np.nansum(np.clip(g.O[d, hrs] - Oq[d], 0, None)))
        tmean = float(nanmean(g.T[d, hrs]))
        rows5.append((d, hrs, x, n, tmean))
    if len(rows5) >= cfg.min_control_days:
        X = np.array([[r[3], r[3] * max(r[4] - 22.0, 0.0)] for r in rows5])
        y = np.array([r[2] for r in rows5])
        flagged5 = []
        for i, r in enumerate(rows5):
            others = [j for j in range(len(rows5)) if j != i]
            # through-origin people line from the other occupied days (robust median ratio, heat-adjusted)
            ratios = y[others] / np.maximum(X[others, 0], 1)
            b = float(np.median(ratios))
            resid_o = y[others] - b * X[others, 0]
            sd = mad_sd(resid_o / np.sqrt([len(rows5[j][1]) for j in others])) * math.sqrt(len(r[1]))
            exc = r[2] - b * r[3]
            if sd > 0 and exc / sd >= cfg.snr_min and exc / max(r[2], 1e-9) >= 0.2 and r[4] < 25:
                flagged5.append((r, b, exc, exc / sd))
        flagged_days = {r[0][0] for r in flagged5}
        b_all = float(np.median(y / np.maximum(X[:, 0], 1)))
        for d, hrs, x, nn, tmean in rows5:
            if d in flagged_days:
                continue
            act = float(np.nansum(g.Y[d, hrs]))
            st.setdefault("_explained", []).append({
                "date": str(g.days[d].date()), "daypart": "qeyri-iş günü", "hours": f"{hrs[0]:02d}:00–{hrs[-1]:02d}:59",
                "actual_kwh": act, "expected_typical_occupancy_kwh": float(E[d] * len(hrs)),
                "expected_with_occupancy_kwh": float(E[d] * len(hrs) + b_all * nn), "mean_occupancy": float(nanmean(g.O[d, hrs])),
                "explained_kwh": float(min(b_all * nn, max(x, 0))), "unexplained_kwh": float(max(x - b_all * nn, 0)),
                "reason": "Qeyri-iş günü iş/tədbir: yük adam sayına mütənasibdir", "confidence": "Orta"})
        for (d, hrs, x, nn, tmean), b, exc, snr in flagged5:
            alloc = np.zeros(g.n)
            pos = np.clip(g.Y[d, hrs] - E[d] - b * np.clip(g.O[d, hrs] - Oq[d], 0, None), 0, None)
            for j, h in enumerate(hrs):
                if g.R[d, h] >= 0 and pos.sum() > 0:
                    alloc[g.R[d, h]] = pos[j] / pos.sum() * exc
            occ_mean = float(nanmean(g.O[d, hrs]))
            ld = float(nanmean(g.Y[d, hrs]))
            ev = (f"{int(round(occ_mean))} nəfərə orta {n0(ld)} kVt·saat/saat; digər {len(rows5) - 1} adamlı qeyri-iş günündə yük "
                  f"adam sayına mütənasibdir (~{b:.2f} kVt·saat/nəfər). Artıq hissə həmin xətdən yuxarı olandır (z={snr:.1f}).")
            out.append(Finding(
                category="event_day", label="Az adamlı qeyri-iş günü: bütün bina işləyib", daypart="qeyri-iş günü",
                measure="calendar_mode", alloc=alloc, days=[g.days[d]], excess_low=exc * 0.85, excess_high=exc * 1.15, snr=snr,
                evidence={"occupied_hours": hrs, "people_line_kwh_per_person_h": b, "mean_occupancy": occ_mean, "mean_load_kwh_h": ld},
                evidence_short=ev,
                cause="Ehtimal: şənbə/bayram günü az adam üçün bütün binanın ventilyasiyası/isitməsi işə salınıb (zonal rejim yoxdur).",
                confirmation="Həmin gün üçün BMS rejimini və hansı zonaların istifadə olunduğunu yoxlayın.",
                prevention="Qeyri-iş günü tədbirləri üçün yalnız istifadə olunan zonaları işə salan rejim.",
                comparison_basis="Digər adamlı qeyri-iş günlərinin adam sayına mütənasib xətti",
                conf_inputs={"snr": snr, "natural": True, "share": 1.0, "range_rel": 0.3}))
        if flagged5:
            s5["status"] = "tapıntı"
    st["event_day"] = s5
    return out, st


# --------------------------------------------------------------------------- rule 6: working nights
def night_rule(g: Grid, prof: dict, E, sig_q, cfg: AuditConfig) -> tuple[list[Finding], dict]:
    st = {"label": "Gecə qrafikindən kənar istehlak", "status": "yoxlanıldı, təsdiqlənmədi", "elevated_share": None}
    s0, s1 = prof["system_start"], prof["system_stop"]
    sh_eve, sh_mor = s1 + 1, s0 - 1
    if sh_eve > 22 or sh_mor < 1:
        st["status"] = "qiymətləndirilmədi: gecə pəncərəsi müəyyən edilmədi"
        return [], st
    night_prev = list(range(sh_eve + 2, 24))      # hours on the previous calendar day
    night_cur = list(range(0, sh_mor))            # hours on the morning day
    vals, rowsets, occs = [], [], []
    typ_occ = nanmedian(g.O[g.W], axis=0) if g.has_occ else np.zeros(24)
    duty_n = cfg.duty_multiplier * max(float(np.nanpercentile(g.O[:, prof["quiet_hours"]], 95)), 1.0) if g.has_occ else np.inf
    for d in range(1, g.D):
        if not g.W[d]:
            vals.append(np.nan); rowsets.append([]); occs.append(np.nan)
            continue
        ys = np.r_[g.Y[d - 1, night_prev], g.Y[d, night_cur]]
        sh = nanmean(np.r_[g.Y[d - 1, sh_eve], g.Y[d, sh_mor]])
        vals.append(float(nanmean(ys) - sh))
        rowsets.append([(d - 1, h) for h in night_prev] + [(d, h) for h in night_cur])
        typ_prev = typ_occ[night_prev + [sh_eve]]
        typ_cur = typ_occ[night_cur + [sh_mor]]
        ratio = np.r_[g.O[d - 1, night_prev + [sh_eve]] - np.maximum(duty_n, 3 * typ_prev),
                      g.O[d, night_cur + [sh_mor]] - np.maximum(duty_n, 3 * typ_cur)]
        occs.append(float(nanmax_safe(ratio)))
    v = np.array(vals)
    occ = np.array(occs)
    quiet = prof["quiet_hours"]
    duty = cfg.duty_multiplier * max(float(np.nanpercentile(g.O[:, quiet], 95)), 1.0) if g.has_occ else np.inf
    explained = [k for k in range(len(v)) if g.has_occ and occ[k] > 0 and not np.isnan(v[k])]
    v[explained] = np.nan          # people at night or in the shoulder hours (late work, night shift): not comparable
    ok = ~np.isnan(v)
    if ok.sum() < 20:
        return [], st
    base = float(np.nanmedian(v[ok]))
    sd = mad_sd(v[ok])
    idx = np.where(ok)[0]
    x = v[idx] - base
    # standardised scan statistic S/sqrt(L) over contiguous runs of working nights (calendar order), >= 5 nights
    best = (0.0, 0, 0)
    c = np.cumsum(np.r_[0, x])
    for i in range(len(x)):
        for j in range(i + 5, len(x) + 1):
            s = (c[j] - c[i]) / math.sqrt(j - i)
            if s > best[0]:
                best = (s, i, j)
    s, i, j = best
    if j - i < 5:
        return [], st
    seg = idx[i:j]
    L = len(seg)
    if L < 5:
        return [], st
    mean_ex = float(np.nanmean(v[seg]) - base)
    snr = mean_ex / (sd * ar_inflation(v[ok]) / math.sqrt(L))
    if snr < cfg.snr_min or mean_ex <= 2 * sig_q / math.sqrt(len(night_prev) + len(night_cur)):
        return [], st
    # episode boundaries: elevated nights (> base + 1 sd) recur intermittently; join those within one working week
    # (5 working nights) of the significant core, then re-test the whole span
    elev = x > sd
    gap = 5
    while True:
        prev = [a for a in range(i - 1, max(i - 1 - gap, -1), -1) if elev[a]]
        if not prev:
            break
        i = prev[0]
    while True:
        nxt = [b for b in range(j, min(j + gap, len(x))) if elev[b]]
        if not nxt:
            break
        j = nxt[0] + 1
    span = idx[i:j]
    span_ex = float(np.nanmean(v[span]) - base)
    span_snr = span_ex / (sd * ar_inflation(v[ok]) / math.sqrt(len(span)))
    if span_snr >= cfg.snr_min:          # otherwise keep the significant core only
        seg, mean_ex, snr = span, span_ex, span_snr
    L = len(seg)
    alloc = np.zeros(g.n)
    nh = len(night_prev) + len(night_cur)
    for k in seg:
        ex = max(v[k] - base, 0.0)
        for (dd, h) in rowsets[k]:
            r = g.R[dd, h]
            if r >= 0 and not np.isnan(g.Y[dd, h]):
                alloc[r] = ex
    total = float(alloc.sum())
    days = [g.days[k + 1] for k in seg]
    others = float(np.nanmean(np.delete(v[ok], np.searchsorted(idx, seg)))) if L < ok.sum() else base
    ev = (f"{L} iş gecəsində {night_prev[0]:02d}:00–{night_cur[-1]:02d}:59 yükü {sh_eve:02d}:00 və {sh_mor:02d}:00 saatlarından "
          f"orta {n1(mean_ex + base)} kVt·saat yuxarıdır; ilin qalan iş gecələrində {n1(others)}. "
          f"{'Gecə adam sayı dəyişməyib; ' if g.has_occ else ''}adamlı gecələr ({len(explained)}, gec iş/növbə) müqayisədən çıxarılıb.")
    st["status"] = "tapıntı"
    st["elevated_share"] = 1.0
    return [Finding(
        category="night_schedule", label="Gecə qrafikindən kənar istehlak", daypart="gecə", measure="night_schedule",
        alloc=alloc, days=days, excess_low=total * 0.75, excess_high=total * 1.25, snr=snr,
        evidence={"nights": L, "mean_excess_kwh_h": mean_ex, "shoulder_hours": [sh_eve, sh_mor], "other_nights_kwh_h": others},
        evidence_short=ev,
        cause="Ehtimal: iş günlərinin gecəsi qrafikdənkənar avadanlıq (ventilyasiya/işıqlandırma) qoşulur.",
        confirmation="Gecə BMS jurnalını və mühafizə/təmizlik qrafikini yoxlayın.",
        prevention="Gecə cədvəli üçün avtomatik söndürmə və xəbərdarlıq.",
        comparison_basis="Eyni gecənin qonşu sakit saatları",
        conf_inputs={"snr": snr, "natural": False, "share": 1.0, "range_rel": 0.5})], st


def nanmax_safe(a):
    a = np.asarray(a, float)
    return float(np.nanmax(a)) if (~np.isnan(a)).any() else np.nan


# --------------------------------------------------------------------------- rule 7: working-hour HVAC weeks
def hvac_rule(g: Grid, prof: dict, step_by_day: np.ndarray, beta: float | None, taken: np.ndarray,
              cfg: AuditConfig) -> tuple[list[Finding], dict, list[dict]]:
    """Working-hour load per day against other weeks' working days at a similar outdoor temperature (+/- tol),
    adjusted for the difference in people; on extreme-weather days (too few matches) against a temperature + people
    line fitted on the same weather tail. Weeks far outside the ordinary weekly spread become findings."""
    st = {"label": "İş saatlarında isitmə və soyutma problemləri", "status": "yoxlanıldı, təsdiqlənmədi", "elevated_share": None}
    ws, we = prof["work_start"], prof["work_end"]
    hrs = list(range(ws, we))
    wdays = np.where(g.W)[0]
    Yadj = g.Y - step_by_day[:, None]
    iso = g.days.isocalendar()
    wk_all = iso.year.values * 100 + iso.week.values
    wk = wk_all[wdays]
    Tm = nanmean(g.T[np.ix_(wdays, hrs)], axis=1)
    Om = nanmean(g.O[np.ix_(wdays, hrs)], axis=1) if g.has_occ else np.zeros(len(wdays))
    # hourly reference: same hour, +/- tol deg C, median of working days of OTHER weeks (literal comparison);
    # extreme-weather hours (too few matches): local temperature + people line from other weeks
    REF = np.full((g.D, 24), np.nan)
    LINE = np.zeros((g.D, 24), bool)
    for h in hrs:
        tcol, ycol = g.T[wdays, h], Yadj[wdays, h]
        ocol = np.nan_to_num(g.O[wdays, h]) if g.has_occ else np.zeros(len(wdays))
        okc = ~np.isnan(tcol) & ~np.isnan(ycol)
        for i, d in enumerate(wdays):
            if not okc[i]:
                continue
            other = okc & (wk != wk[i])
            m = other & (np.abs(tcol - tcol[i]) <= cfg.match_temp_tol)
            if m.sum() >= cfg.match_min:
                REF[d, h] = float(np.median(ycol[m]))
                continue
            loc = other & (np.abs(tcol - tcol[i]) <= 3 * cfg.match_temp_tol)
            if loc.sum() >= 2 * cfg.match_min:
                try:
                    hr = HuberRegressor(max_iter=1000).fit(np.c_[tcol[loc], ocol[loc]], ycol[loc])
                    REF[d, h] = float(hr.predict([[tcol[i], ocol[i]]])[0])
                    LINE[d, h] = True
                except Exception:  # noqa: BLE001
                    pass
    rows = []
    for key in sorted(set(wk)):
        ii = np.where(wk == key)[0]
        ds = wdays[ii]
        y, r = Yadj[np.ix_(ds, hrs)], REF[np.ix_(ds, hrs)]
        ok = ~np.isnan(y) & ~np.isnan(r)
        if ok.sum() < len(hrs):
            continue
        dev_day = [float(np.nanmean(np.where(ok[j], y[j] / np.maximum(r[j], 1e-9) - 1, np.nan))) for j in range(len(ds))]
        rows.append({"week": int(key), "ii": ii, "dev": float(np.mean(y[ok] / np.maximum(r[ok], 1e-9) - 1)),
                     "excess": float((y[ok] - r[ok]).sum()), "pos": int(np.sum(np.array(dev_day) > 0)), "n": len(ds),
                     "temp": float(np.nanmean(Tm[ii])), "line": bool(LINE[np.ix_(ds, hrs)].mean() > 0.25)})
    if len(rows) < 8:
        return [], st, []
    devs = np.array([r["dev"] for r in rows])
    # spread of ORDINARY weeks: a first robust pass, then the same estimate without the weeks already outside it
    sd0, med0 = mad_sd(devs), float(np.median(devs))
    ordinary = np.abs(devs - med0) < cfg.snr_min * sd0
    sd = mad_sd(devs[ordinary]) if ordinary.sum() >= 8 else sd0
    med = float(np.median(devs[ordinary])) if ordinary.sum() >= 8 else med0
    flagged = [r for r in rows if r["dev"] - med >= cfg.snr_min * sd and r["pos"] >= min(cfg.week_min_positive_days, r["n"])
               and r["dev"] >= cfg.min_rel_excess]
    groups: list[list[dict]] = []
    for r in flagged:
        if groups and wdays[r["ii"][0]] - wdays[groups[-1][-1]["ii"][-1]] <= 3:
            groups[-1].append(r)
        else:
            groups.append([r])
    info = [{"week_start": str(g.days[wdays[r["ii"][0]]].date()), "deviation": r["dev"], "positive_days": r["pos"],
             "temp_c": r["temp"], "basis": "line" if r["line"] else "match"} for r in rows]
    found = []
    for grp in groups:
        ii = np.concatenate([r["ii"] for r in grp])
        ds = wdays[ii]
        alloc = np.zeros(g.n)
        net = sum(r["excess"] for r in grp)
        pos_tot = 0.0
        cells = []
        for d in ds:
            for h in hrs:
                if g.R[d, h] >= 0 and not np.isnan(REF[d, h]) and not np.isnan(Yadj[d, h]):
                    v = max(0.0, Yadj[d, h] - REF[d, h])
                    cells.append((g.R[d, h], v))
                    pos_tot += v
        for rr, v in cells:
            alloc[rr] = v / pos_tot * net if pos_tot > 0 and net > 0 else 0.0
        alloc = np.minimum(alloc, np.clip(taken, 0, None))
        total = float(alloc.sum())
        if total <= 0:
            continue
        dev = float(np.mean([r["dev"] for r in grp]))
        snr = (dev - med) / max(sd / math.sqrt(len(grp)), 1e-9)
        load = float(nanmean(g.Y[np.ix_(ds, hrs)]))
        tmean = float(np.nanmean(Tm[ii]))
        extreme = any(r["line"] for r in grp)
        cand = [r for r in rows if r not in grp and abs(r["temp"] - tmean) <= cfg.match_temp_tol and abs(r["dev"] - med) <= sd]
        cmp_txt = ""
        if cand:
            cb = min(cand, key=lambda r: abs(r["temp"] - tmean))
            cl = float(nanmean(g.Y[np.ix_(wdays[cb["ii"]], hrs)]))
            cmp_txt = f" Oxşar havada {rng_txt(g.days[wdays[cb['ii'][0]]], g.days[wdays[cb['ii'][-1]]])} ({n1(cb['temp'])} °C) {n0(cl)} idi."
        if tmean >= 22:
            cause = "Ehtimal: çiller/VRF həddindən artıq soyudur və ya səmərəliliyi düşüb (COP azalması)."
        elif tmean <= 10:
            cause = "Ehtimal: isitmə sisteminin balanssızlığı və ya fərdi elektrik qızdırıcılarının əlavə işləməsi."
        else:
            cause = "Ehtimal: keçid mövsümündə eyni vaxtda isitmə və soyutma (deadband yoxdur; ehtimal olunan isitmə-soyutma konflikti)."
        method = (f"oxşar isti/soyuq günlərin temperatur + adam sayı xəttindən" if extreme
                  else f"eyni saat və ±{cfg.match_temp_tol:g} °C müqayisəsində (digər həftələrin iş günləri)")
        ev = (f"Orta {n0(load)} kVt·saat/saat, {n1(tmean)} °C.{cmp_txt} {method[0].upper() + method[1:]} {dev:+.0%} "
              f"(adi həftələrin yayılması ±{sd:.0%}); {sum(r['pos'] for r in grp)}/{sum(r['n'] for r in grp)} gün yuxarıdır.")
        found.append(Finding(
            category="hvac_period", label="İş saatlarında isitmə/soyutma problemi", daypart="iş saatları", measure="hvac_control",
            alloc=alloc, days=list(g.days[ds]), excess_low=total * 0.85, excess_high=total * 1.25, snr=snr,
            evidence={"weekly_deviation": dev, "typical_spread": sd, "median_weekly_deviation": med, "mean_temp_c": tmean,
                      "mean_load_kwh_h": load, "reference_kwh_h": float(nanmean(REF[np.ix_(ds, hrs)])), "extreme_weather": extreme,
                      "weeks": len(grp)},
            evidence_short=ev, cause=cause,
            confirmation="Həmin həftənin BMS təyin nöqtələrini, çiller/qazan iş rejimini və zona temperaturlarını yoxlayın.",
            prevention="İsitmə-soyutma kilidi, deadband və temperatura düzəlişli gündəlik xəbərdarlıq.",
            comparison_basis="Digər həftələrin oxşar temperaturlu iş günləri (insan sayına düzəlişli)",
            conf_inputs={"snr": snr, "natural": bool(cand), "share": sum(r["pos"] for r in grp) / sum(r["n"] for r in grp),
                         "range_rel": 0.4, "extreme": extreme}))
    if found:
        st["status"] = "tapıntı"
    st["elevated_share"] = float(len(flagged) / len(rows))
    return found, st, info
