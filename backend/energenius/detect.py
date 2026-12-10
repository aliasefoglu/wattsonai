"""Hybrid waste-event detection.

Pipeline (all deterministic):
  A/B. expected = median of three contamination-robust baselines (HGB, Huber, profile)
  D.   hourly residual -> daily daypart series -> max-sum (CUSUM) segmentation
  E.   cross-regime baseload rule: non-working days vs unoccupied working-day nights
  D'.  short spikes from hourly robust z
  C.   comparable-hour matching (kNN) as independent corroboration + jury evidence
  aux. Isolation Forest share (supporting signal only, never a kWh source)
Excess for an event = sum over its recurrence mask of (actual - expected). Signed residuals
are summed (not clipped) so that random noise does not inflate the estimate.
"""
from __future__ import annotations

import math
from dataclasses import asdict, dataclass, field
from typing import Any

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingRegressor

from .baseline import BaselineResult, ensemble, isolation_scores, knn_expected, robust_scale
from .config import BuildingConfig, DetectionConfig
from .features import ALLDAY, DAYPART_HOURS, NONWORK
from .segments import SERIES, core_segments, daily_series, max_sum_segments, series_mask, split_level_changes

SERIES_LABEL = dict(SERIES)


@dataclass
class Event:
    eid: str
    kind: str                    # period | recurring | spike | allday
    series: str
    daypart: str
    start: str
    end: str
    hours: int
    days: int
    actual_kwh: float
    expected_kwh: float
    excess_kwh: float
    excess_low_kwh: float
    excess_high_kwh: float
    rel_excess: float | None
    z: float
    confidence: float
    methods: dict[str, Any]
    context: dict[str, Any]
    hypothesis: dict[str, Any]
    evidence_short: str
    selected: bool = False
    rank: int = 0
    row_index: list[int] = field(default_factory=list, repr=False)

    def public(self) -> dict:
        d = asdict(self)
        d.pop("row_index")
        return d


# --------------------------------------------------------------------------- helpers
def _inflation(n: int, rho: float = 0.5) -> float:
    """Variance inflation for positively autocorrelated hourly residuals (AR(1)-like)."""
    if n <= 1:
        return 1.0
    return math.sqrt((1 + rho) / (1 - rho))


def _unoccupied_reference(f: pd.DataFrame, clean: pd.Series, cfg: DetectionConfig) -> dict[str, pd.Series] | None:
    """Expected load of the *unoccupied* building as a function of weather, learned from
    working-day hours when only duty staff is present (night; early morning as an
    independent second reference; a temperature-bin median as a third). Used to audit
    non-working days, which should not need more than an empty working-day night."""
    wd = f.part_is_workday.astype(bool) & f.valid_energy.astype(bool) & clean
    feats = ["temperature", "temp_roll24", "temp_roll72", "hdd", "cdd"]
    refs: dict[str, pd.Series] = {}
    for name, rows in (("iş günü gecələri", wd & (f.daypart == "gecə")),
                       ("iş günü səhər tezdən", wd & (f.daypart == "səhər tezdən"))):
        if rows.sum() < 150:
            continue
        m = HistGradientBoostingRegressor(max_iter=200, learning_rate=0.05, min_samples_leaf=40, loss="absolute_error",
                                          random_state=cfg.seed)
        m.fit(f.loc[rows, feats], f.energy_kwh[rows])
        refs[name] = pd.Series(m.predict(f[feats]), index=f.index)
    rows = wd & f.daypart.isin(["gecə", "səhər tezdən"])
    if rows.sum() >= 150:
        tb = np.floor(f.temperature / 2).astype(int)
        med = f.energy_kwh[rows].groupby(tb[rows]).median()
        glob = float(f.energy_kwh[rows].median())
        refs["temperatur zolağı medianı"] = tb.map(med).fillna(glob).astype(float)
    return refs or None


def _trend(daily_r: np.ndarray) -> float:
    if len(daily_r) < 5:
        return 0.0
    x = np.arange(len(daily_r))
    slope = np.polyfit(x, daily_r, 1)[0]
    return float(slope)


# --------------------------------------------------------------------------- hypotheses
def hypothesis_for(ev_kind: str, daypart: str, mean_temp: float, occ_mean: float | None, slope_rel: float,
                   rel: float | None) -> dict:
    measured = []
    inference = []
    if daypart == "iş saatları":
        if mean_temp >= 22:
            cause = "Soyutma sisteminin (mərkəzi çiller/VRF) səmərəliliyinin azalması və ya lazımsız intensiv rejimdə işləməsi"
            confirm = "Çiller/VRF iş jurnallarını, COP göstəricilərini, soyuducu agent təzyiqlərini, kondensator təmizliyini və alt-sayğac datasını yoxlayın."
            prevent = "Temperatura düzəlişli baza xəttinə qarşı gündəlik avtomatik xəbərdarlıq; çillerin COP monitorinqi və profilaktik texniki xidmət."
        elif mean_temp <= 10:
            cause = "Fərdi elektrik qızdırıcılarının istifadəsi və ya mərkəzi isitmənin kifayət etməməsi səbəbindən əlavə elektrik yükü"
            confirm = "Mərtəbələr üzrə rozetka yükünü, qazanxana çıxış temperaturunu, otaq temperaturu şikayətlərini və qızdırıcı inventarını yoxlayın."
            prevent = "Zonal isitmə balansının düzəldilməsi, fərdi qızdırıcılar üçün ağıllı rozetka limitləri və iş saatı sonrası avtomatik söndürmə."
        else:
            cause = "Keçid mövsümündə eyni zonada eyni vaxtda isitmə və soyutma (deadband problemi) və ya həddən artıq ventilyasiya (AHU/VAV)"
            confirm = "BMS-də isitmə/soyutma klapanlarının eyni vaxtda açıq olub-olmadığını, AHU hava sərfini və təyin nöqtələrini yoxlayın."
            prevent = "Ən azı 3 °C deadband, isitmə/soyutma keçid kilidi (interlock) və CO₂ əsaslı ventilyasiya nəzarəti."
    elif daypart == "gecə":
        cause = "Gecə saatlarında avadanlığın (HVAC, işıqlandırma, qızdırıcılar) sönməməsi — iş qrafikindən kənar yük"
        confirm = "Gecə növbətçi turları, BMS cədvəlləri, işıqlandırma və AHU vəziyyət jurnallarını yoxlayın."
        prevent = "Boş bina rejimi üçün avtomatik cədvəl, gecə baza yükü limitinə qarşı xəbərdarlıq."
    elif daypart == "səhər tezdən":
        cause = "HVAC/AHU sistemlərinin lazım olduğundan tez işə salınması (erkən start)"
        confirm = "BMS başlanğıc cədvəllərini və optimal start parametrlərini yoxlayın."
        prevent = "Xarici temperatura əsaslanan adaptiv (proqnozlu) ön-kondisionerləmə."
    elif daypart == "axşam":
        cause = "İş saatlarından sonra avadanlığın gec söndürülməsi (HVAC, işıqlandırma, ofis texnikası)"
        confirm = "Söndürmə cədvəllərini, işıqlandırma sensorlarını və AHU iş saatlarını yoxlayın."
        prevent = "İnsan sayına əsaslanan avtomatik söndürmə və gecikmə taymerləri."
    elif daypart == NONWORK:
        cause = "Qeyri-iş günlərində HVAC/işıqlandırma/ventilyasiyanın iş rejimində qalması (boş bina üçün artıq yük)"
        confirm = "Həftəsonu və bayram BMS cədvəllərini, növbətçi heyətin istifadə etdiyi zonaları və server otağı yükünü yoxlayın."
        prevent = "Təqvimə bağlı avtomatik 'boş bina' rejimi; yalnız növbətçi və kritik zonalar aktiv qalır."
    else:
        cause = "Bütün gün boyu sabit əlavə yük — söndürülməyən avadanlıq və ya baza yükünün artması"
        confirm = "Baza yükü alt-sayğaclarını, daimi işləyən nasos/ventilyatorları və qızdırıcıları yoxlayın."
        prevent = "Baza yükü monitorinqi və avadanlıq inventarına əsaslanan sönmə yoxlaması."
    if slope_rel > 0.01:
        cause += "; artıq istehlakın dövr ərzində tədricən artması avadanlığın tədricən pisləşməsinə işarə edir"
        inference.append("Dövr ərzində qalıq (faktiki − gözlənilən) sistematik artır (tədrici pisləşmə əlaməti).")
    return {"cause": cause, "confirmation": confirm, "prevention": prevent, "inference": inference,
            "status": "Təsdiqlənməlidir"}


# --------------------------------------------------------------------------- main
def detect(f: pd.DataFrame, bases: dict[str, BaselineResult], clean: pd.Series, cfg: DetectionConfig,
           bcfg: BuildingConfig, fingerprint: str) -> dict:
    y = f.energy_kwh
    valid = f.valid_energy.astype(bool)
    expected_model = ensemble(bases)
    expected = expected_model.copy()
    resid = y - expected
    scale = bases["hgb"].scale
    iso = isolation_scores(f, resid, cfg.seed) if cfg.use_isolation_forest else pd.Series(0.0, index=f.index)
    iso_thr = float(iso.quantile(0.95))

    events: list[Event] = []
    series_info: dict[str, Any] = {}

    # ---- Method E: recurring non-working-day baseload vs unoccupied working-day nights
    refs = _unoccupied_reference(f, clean, cfg)
    ref = refs[next(iter(refs))] if refs else None
    recurring_nonwork = None
    nonwork = ~f.part_is_workday.astype(bool) & valid
    if ref is not None and nonwork.sum() >= 24 * 4:
        day_diff = (y - ref)[nonwork].groupby(f.part_date[nonwork]).mean()
        ref_day = ref[nonwork].groupby(f.part_date[nonwork]).mean()
        ref_rows = clean & f.part_is_workday.astype(bool) & (f.daypart == "gecə") & valid
        ref_sd = robust_scale((y - ref)[ref_rows].groupby(f.part_date[ref_rows]).mean().values, floor=0.25)
        thr = np.maximum(2 * ref_sd, cfg.min_rel_excess * ref_day)
        share = float((day_diff > thr).mean())
        med_rel = float((day_diff / ref_day).median())
        series_info["nonwork_vs_unoccupied"] = {"share_days_elevated": share, "median_rel": med_rel,
                                               "ref_daily_sd": ref_sd, "n_days": int(len(day_diff))}
        if share >= cfg.recurring_min_share and med_rel >= cfg.min_rel_excess:
            affected = day_diff.index
            mask = nonwork & f.part_date.isin(affected)
            # systematic part only (period-specific extras are measured against the model separately)
            sys_by_ref = {k: float((expected_model - r)[mask].sum()) for k, r in refs.items()}
            recurring_nonwork = {"mask": mask, "excess": sys_by_ref[next(iter(refs))], "share": share,
                                 "med_rel": med_rel, "alts": sys_by_ref}
            expected = expected.where(~nonwork, np.minimum(expected_model, ref))

    # ---- Method D: daily daypart series segmentation (relative to model expectation)
    raw_segments = []
    for sid, label in SERIES:
        ds = daily_series(f, resid, expected_model, sid)
        if len(ds) < 5:
            continue
        clean_days = f.part_date[clean & series_mask(f, sid)].unique()
        ref_vals = ds.r[ds.index.isin(clean_days)]
        sd = robust_scale(ref_vals.values if len(ref_vals) >= 10 else ds.r.values, floor=0.25)
        sd = max(sd, 0.01 * float(ds.e.mean()))
        zz = ds.r.values / sd
        segs = [p for sg in core_segments(zz, k_core=cfg.day_z, h_core=6.0, k_ext=1.0) for p in split_level_changes(zz, sg)]
        series_info[sid] = {"daily_sd": sd, "n_days": int(len(ds)), "segments": len(segs)}
        for sg in segs:
            days = ds.index[sg.start:sg.end + 1]
            raw_segments.append((sid, label, days, sg.score, sd, ds.iloc[sg.start:sg.end + 1]))

    occupied_mask = pd.Series(False, index=f.index)

    def make_event(kind, sid, label, mask, z, seg_days, extra_methods=None, excess_override=None) -> Event | None:
        mask = mask & valid
        if mask.sum() == 0:
            return None
        rows = np.flatnonzero(mask.values)
        act = float(y[mask].sum())
        exp_ = float(expected[mask].sum()) if excess_override is None else act - excess_override
        exc = float((y[mask] - expected_model[mask]).sum()) if excess_override is None else excess_override
        if excess_override is None:
            exp_ = act - exc
        # alternative baselines -> sensitivity range
        alt = {k: float((y[mask] - b.expected[mask]).sum()) for k, b in bases.items()}
        knn = knn_expected(f, rows[:600], exclude=(~clean).values, k=25)
        kn_ok = ~np.isnan(knn["expected"])
        knn_exc = float((y.values[rows[:600]][kn_ok] - knn["expected"][kn_ok]).sum() * (len(rows) / max(min(len(rows), 600), 1)))
        if excess_override is not None:
            alt = {k: v for k, v in alt.items()}
        n = int(mask.sum())
        sc = float(scale[mask].mean())
        stat_unc = 1.96 * sc * math.sqrt(n) * _inflation(n)
        cands = [exc] + ([knn_exc] if kn_ok.any() else []) + (list(alt.values()) if excess_override is None else [])
        lo = max(0.0, min(min(cands), exc - stat_unc))
        hi = max(max(cands), exc + stat_unc)
        rel = exc / exp_ if exp_ > 1e-9 else None
        agree = sum(1 for v in list(alt.values()) + ([knn_exc] if kn_ok.any() else []) if v > 0.5 * exc and v > 0)
        n_methods = len(alt) + (1 if kn_ok.any() else 0)
        iso_share = float((iso[mask] >= iso_thr).mean())
        dates = f.part_date[mask]
        temps = f.temperature[mask]
        occ = f.occupancy[mask] if f.has_occupancy.any() else None
        d_series = (y - expected_model)[mask].groupby(dates).mean().values
        slope = _trend(d_series)
        mean_exp_h = exp_ / n if n else 0
        slope_rel = slope * len(d_series) / mean_exp_h if mean_exp_h > 0 and len(d_series) else 0
        # Heuristic confidence (documented; not a probability of correctness)
        c_stat = 1 - math.exp(-max(z, 0) / 6)
        c_agree = agree / max(n_methods, 1)
        c_mag = min(1.0, (rel or 0) / 0.15) if rel is not None else 0.5
        c_len = min(1.0, len(seg_days) / 3)
        conf = round(0.40 * c_stat + 0.30 * c_agree + 0.20 * c_mag + 0.10 * c_len, 3)
        hyp = hypothesis_for(kind, label, float(temps.mean()), float(occ.mean()) if occ is not None else None, slope_rel, rel)
        methods = {"baselines": alt, "knn_excess_kwh": knn_exc if kn_ok.any() else None,
                   "knn_comparables_per_hour": int(np.nanmedian(knn["count"])) if kn_ok.any() else 0,
                   "agreeing_methods": agree, "total_methods": n_methods, "isolation_forest_share": iso_share,
                   "cusum_score": z, "trend_slope_kwh_per_day": slope}
        if extra_methods:
            methods.update(extra_methods)
        ctx = {"mean_temp_c": float(temps.mean()), "min_temp_c": float(temps.min()), "max_temp_c": float(temps.max()),
               "mean_occupancy": float(occ.mean()) if occ is not None else None,
               "workday_share": float(f.is_workday[mask].mean()), "mean_actual_kwh_h": act / n, "mean_expected_kwh_h": exp_ / n,
               "hours_of_day": sorted(set(int(h) for h in f.hour[mask])), "affected_dates": len(set(dates))}
        start = dates.min().strftime("%Y-%m-%d")
        end = dates.max().strftime("%Y-%m-%d")
        return Event(eid="", kind=kind, series=sid, daypart=label, start=start, end=end, hours=n, days=len(set(dates)),
                     actual_kwh=act, expected_kwh=exp_, excess_kwh=exc, excess_low_kwh=lo, excess_high_kwh=hi,
                     rel_excess=rel, z=float(z), confidence=conf, methods=methods, context=ctx, hypothesis=hyp,
                     evidence_short="", row_index=rows.tolist())

    for sid, label, days, score, sd, sub in raw_segments:
        mask = series_mask(f, sid) & f.part_date.isin(days)
        n_days = len(days)
        z = float(sub.r.mean() / sd * math.sqrt(n_days))
        ev = make_event("period" if n_days > 1 else "spike", sid, label, mask, z, days)
        if ev is not None:
            events.append(ev)
            occupied_mask |= mask

    if recurring_nonwork is not None:
        rn = recurring_nonwork
        mask = rn["mask"]
        nd = f.part_date[mask].nunique()
        z = rn["med_rel"] / max(series_info["nonwork_vs_unoccupied"]["ref_daily_sd"] / float(ref[mask].mean()), 1e-6) * math.sqrt(nd) / 4
        ev = make_event("recurring", "nonwork_recurring", NONWORK, mask, z, f.part_date[mask].unique(),
                        extra_methods={"rule": "Qeyri-iş günləri ↔ boş iş günü gecələri (temperatura düzəlişli)",
                                       "share_days_elevated": rn["share"], "median_rel_excess": rn["med_rel"]},
                        excess_override=rn["excess"])
        if ev is not None:
            alts = rn["alts"]
            ev.methods["baselines"] = {f"istinad: {k}": v for k, v in alts.items()}
            ev.methods["knn_excess_kwh"] = None
            ev.methods["agreeing_methods"] = sum(1 for v in alts.values() if v > 0.5 * rn["excess"])
            ev.methods["total_methods"] = len(alts)
            ev.excess_low_kwh = max(0.0, min(alts.values()))
            ev.excess_high_kwh = max(alts.values())
            c_agree = ev.methods["agreeing_methods"] / max(len(alts), 1)
            ev.confidence = round(0.40 * (1 - math.exp(-max(z, 0) / 6)) + 0.30 * c_agree
                                  + 0.20 * min(1.0, rn["med_rel"] / 0.15) + 0.10 * min(1.0, rn["share"] / 0.8), 3)
            ev.expected_kwh = float(ev.actual_kwh - rn["excess"])
            ev.rel_excess = rn["excess"] / float(ref[mask].sum())
            ev.context["mean_expected_kwh_h"] = float(ref[mask].mean())
            ev.context["reference"] = "boş iş günü gecələri"
            events.append(ev)

    # ---- spikes: strong hourly residuals outside already-explained masks
    z_h = resid / scale
    spike = valid & (z_h > 6) & (resid > 0.3 * expected_model.clip(lower=1)) & ~occupied_mask
    if spike.any():
        idx = np.flatnonzero(spike.values)
        groups, cur = [], [idx[0]]
        for i in idx[1:]:
            if i - cur[-1] <= 2:
                cur.append(i)
            else:
                groups.append(cur); cur = [i]
        groups.append(cur)
        for g in groups:
            m = pd.Series(False, index=f.index)
            m.iloc[list(range(g[0], g[-1] + 1))] = True
            m &= valid
            hours = f.hour[m]
            if not bool(f.part_is_workday[m].iloc[0]):
                label, sid = NONWORK, "nonwork"
            else:
                parts = f.daypart[m].value_counts()
                label = parts.index[0]
                sid = {v: k for k, v in SERIES_LABEL.items()}.get(label, "work")
            z = float(z_h[m].mean() * math.sqrt(m.sum()))
            ev = make_event("spike", sid, label, m, z, f.part_date[m].unique())
            if ev is not None and ev.excess_kwh > 0:
                events.append(ev)

    # ---- merge comparable off-hour segments into an all-day event
    events = _merge_allday(events, f, y, expected_model, valid)

    # ---- filter / rank / select
    kept = []
    for ev in events:
        if ev.excess_kwh <= 0:
            continue
        if ev.rel_excess is not None and ev.rel_excess < cfg.min_rel_excess * 0.5:
            continue
        kept.append(ev)
    kept.sort(key=lambda e: (e.confidence * math.log1p(max(e.excess_kwh, 0))), reverse=True)
    mean_daily = float(y[valid].sum()) / max(f.ts.dt.normalize().nunique(), 1)
    min_kwh = cfg.min_event_share_of_daily * mean_daily
    for i, ev in enumerate(kept):
        ev.rank = i + 1
        ev.eid = f"EV-{fingerprint[:6].upper()}-{i + 1:02d}"
        ev.selected = (ev.confidence >= cfg.min_confidence and (ev.rel_excess or 0) >= cfg.min_rel_excess
                       and ev.methods["agreeing_methods"] >= 2 and ev.excess_kwh >= min_kwh
                       and not (ev.kind == "spike" and ev.hours < 2))
        ev.evidence_short = evidence_text(ev)
    sel = [e for e in kept if e.selected][: cfg.max_findings]
    for e in kept:
        e.selected = e in sel
    return {"events": kept, "selected": sel, "expected": expected, "expected_model": expected_model,
            "residual": y - expected, "iso": iso, "series_info": series_info, "unoccupied_ref": ref}


def _merge_allday(events: list[Event], f, y, expected_model, valid) -> list[Event]:
    """A constant added load (kW) shows up in several unoccupied dayparts with similar hourly
    excess while it is hidden in the noisy working hours. If >=2 of night/early/evening (or one
    of them plus a non-working-day segment) overlap in time with comparable hourly excess, they
    are one 'butun gun' event. Its excess = measured off-hour excess + the same constant over
    the working hours of the window (which cannot be measured directly against their noise)."""
    off = [e for e in events if e.kind == "period" and e.series in ("night", "early", "evening", "nonwork")]
    used: set[int] = set()
    out: list[Event] = []

    def overlap(a, b):
        s = max(pd.Timestamp(a.start), pd.Timestamp(b.start)); e = min(pd.Timestamp(a.end), pd.Timestamp(b.end))
        if e < s:
            return 0.0
        shorter = min(pd.Timestamp(a.end) - pd.Timestamp(a.start), pd.Timestamp(b.end) - pd.Timestamp(b.start)) + pd.Timedelta(days=1)
        return (e - s + pd.Timedelta(days=1)) / shorter

    for i, a in enumerate(off):
        if id(a) in used:
            continue
        group = [a]
        for b in off[i + 1:]:
            if id(b) in used or b.series in {g.series for g in group}:
                continue
            if all(overlap(g, b) >= 0.5 for g in group):
                group.append(b)
        parts = {g.series for g in group}
        offp = parts - {"nonwork"}
        # constant 24/7 load: all three unoccupied working-day dayparts, or >=2 of them plus non-working days
        if len(offp) >= 3 or (len(offp) >= 2 and "nonwork" in parts):
            per_h = [g.excess_kwh / max(g.hours, 1) for g in group]
            if min(per_h) > 0 and max(per_h) / min(per_h) <= 2.0:
                start = min(g.start for g in group); end = max(g.end for g in group)
                c = float(np.median(per_h))
                rows = sorted(set(r for g in group for r in g.row_index))
                win = (f.part_date >= pd.Timestamp(start)) & (f.part_date <= pd.Timestamp(end)) & valid
                work_rows = win & f.part_is_workday.astype(bool) & (f.daypart == "iş saatları")
                m = pd.Series(False, index=f.index); m.iloc[rows] = True
                m |= work_rows
                exc = float(sum(g.excess_kwh for g in group)) + c * int(work_rows.sum())
                act = float(y[m].sum())
                base = max(group, key=lambda g: g.confidence)
                merged = Event(**dict(base.__dict__))
                merged.kind, merged.series, merged.daypart = "allday", "allday", ALLDAY
                merged.start, merged.end = start, end
                merged.hours = int(m.sum()); merged.actual_kwh = act; merged.excess_kwh = exc
                merged.expected_kwh = act - exc
                off_exc = float(sum(g.excess_kwh for g in group)); off_exp = float(sum(g.expected_kwh for g in group))
                merged.rel_excess = off_exc / off_exp if off_exp > 0 else None  # measurable (unoccupied) part
                merged.excess_low_kwh = float(sum(g.excess_low_kwh for g in group))
                merged.excess_high_kwh = float(sum(g.excess_high_kwh for g in group)) + 1.5 * c * int(work_rows.sum())
                merged.row_index = sorted(np.flatnonzero(m.values).tolist())
                merged.days = int(f.part_date[m].nunique())
                merged.context = {**base.context, "constant_kw": c, "merged_parts": sorted(parts)}
                merged.methods = {**base.methods, "merged_from": sorted(parts),
                                  "allday_rule": f"Sabit əlavə yük ≈ {c:.1f} kVt bütün saatlarda; iş saatlarına eyni sabit tətbiq olunub"}
                merged.confidence = round(min(1.0, max(g.confidence for g in group) * (0.9 + 0.05 * len(group))), 3)
                merged.hypothesis = hypothesis_for("allday", ALLDAY, base.context["mean_temp_c"], None, 0, merged.rel_excess)
                for g in group:
                    used.add(id(g))
                out.append(merged)
                continue
        used.add(id(a))
        out.append(a)
    return out + [e for e in events if e not in off]


def evidence_text(ev: Event) -> str:
    c = ev.context
    rel = f"+{ev.rel_excess * 100:.0f}%" if ev.rel_excess is not None else "n/a"
    if ev.kind == "recurring":
        return (f"{ev.days} qeyri-iş günündə orta yük {c['mean_actual_kwh_h']:.1f} kVt·saat/saat; boş iş günü gecələrində "
                f"(eyni temperaturda) {c['mean_expected_kwh_h']:.1f} — {rel}; günlərin {ev.methods.get('share_days_elevated', 0) * 100:.0f}%-də təkrarlanır. "
                f"[{ev.eid}]")
    k = ev.methods.get("knn_comparables_per_hour", 0)
    # the actual result of every alternative method (not a uniform "N/N agree" badge)
    short = {"hgb": "HGB", "huber": "Huber", "profile": "profil"}
    alts = [f"{short[n]} {v:+.0f}" for n, v in (ev.methods.get("baselines") or {}).items() if n in short]
    if ev.methods.get("knn_excess_kwh") is not None:
        alts.append(f"kNN {ev.methods['knn_excess_kwh']:+.0f}")
    return (f"Faktiki orta {c['mean_actual_kwh_h']:.1f} vs gözlənilən {c['mean_expected_kwh_h']:.1f} kVt·saat/saat ({rel}); "
            f"orta temp. {c['mean_temp_c']:.1f} °C"
            + (f", orta insan sayı {c['mean_occupancy']:.0f}" if c.get('mean_occupancy') is not None else "")
            + (f"; alternativ modellər üzrə artıq: {', '.join(alts)} kVt·saat" if alts else "")
            + f"; oxşar şəraitli {k} müqayisə saatı; z={ev.z:.1f}. [{ev.eid}]")
