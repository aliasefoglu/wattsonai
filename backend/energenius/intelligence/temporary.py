"""Temporary Anomaly Detector (V2 evaluation layer on top of the V1 contamination-robust segmentation).

V1 already provides: iterative robust baseline fitting (bounded iterations, convergence check, coverage guard so
normal hot/cold/high-occupancy regimes are never all excluded), daily daypart residual series and change-point
segmentation. V2 keeps that machinery (V1 stays available unchanged) and re-evaluates every candidate:

  * edge trimming: leading/trailing days whose own excess is within normal noise are cut off;
  * placebo test: cumulative excess vs the duration-matched out-of-sample noise of normal periods (>= snr_min);
  * daypart split: energy per official daypart; "bütün gün" only when the excess really spans most dayparts;
  * natural experiment: matched comparable days outside every candidate;
  * occupancy / weather / data-quality / alternative-baseline evidence;
  * causal replay: the first day a no-look-ahead detector would have flagged it.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from ..features import ALLDAY, NONWORK
from ..replay import causal_detection
from .config import IntelligenceConfig
from .noise import NoiseModel
from .recurring import _match_days
from .types import Candidate

DAYPART_ORDER = ["gecə", "səhər tezdən", "iş saatları", "axşam", NONWORK]


def balance_points(f: pd.DataFrame, clean: pd.Series) -> dict:
    """Heating / cooling change points of working-hour daily load vs daily mean temperature (3-segment hinge fit)."""
    m = clean & f.valid_energy.astype(bool) & f.is_work_hour.astype(bool)
    d = pd.DataFrame({"y": f.energy_kwh[m], "t": f.temperature[m], "d": f.part_date[m]}).groupby("d").mean()
    if len(d) < 30:
        return {"available": False}
    t, y = d.t.values, d.y.values
    grid = np.arange(np.quantile(t, 0.1), np.quantile(t, 0.9) + 0.01, 0.5)
    best = None
    for th in grid:
        for tc in grid[grid >= th]:
            A = np.column_stack([np.ones_like(t), np.clip(th - t, 0, None), np.clip(t - tc, 0, None)])
            coef, *_ = np.linalg.lstsq(A, y, rcond=None)
            coef[1:] = np.clip(coef[1:], 0, None)
            sse = float(np.sum(np.abs(y - A @ coef)))
            if best is None or sse < best[0]:
                best = (sse, th, tc, coef)
    _, th, tc, coef = best
    return {"available": True, "heating_below_c": float(th), "cooling_above_c": float(tc),
            "heating_slope": float(coef[1]), "cooling_slope": float(coef[2]),
            "method": "İş saatlarının günlük orta yükü ~ temperatur: isitmə/soyutma menteşəli 3 seqmentli model (L1)"}


def cause_for(daypart: str, mean_temp: float, bp: dict, telemetry: bool, slope_rel: float = 0.0) -> dict:
    need = "Avadanlıq səviyyəsində yoxlama tələb olunur." if not telemetry else "Avadanlıq telemetriyası ilə yoxlayın."
    th = bp.get("heating_below_c") if bp.get("available") else 10.0
    tc = bp.get("cooling_above_c") if bp.get("available") else 22.0
    if daypart == "iş saatları":
        if mean_temp >= tc:
            text = ("İstehlakın temperaturla izah olunmayan davamlı artımı soyutma avadanlığının (çiller/VRF) səmərəliliyinin "
                    f"azalması və ya lazımsız intensiv rejim ehtimalını göstərir. {need}")
            check = "Çiller/VRF iş jurnallarını, COP göstəricilərini, soyuducu agent təzyiqlərini və kondensator təmizliyini yoxlayın."
            prev = "Temperatura düzəlişli baza xəttinə qarşı gündəlik xəbərdarlıq və COP monitorinqi."
        elif mean_temp <= th:
            text = ("Soyuq havada iş saatlarında izah olunmayan əlavə elektrik yükü fərdi qızdırıcıların istifadəsi və ya "
                    f"mərkəzi isitmənin kifayət etməməsi ehtimalını göstərir. {need}")
            check = "Mərtəbələr üzrə rozetka yükünü, qazanxana çıxış temperaturunu və otaq temperaturu şikayətlərini yoxlayın."
            prev = "Zonal isitmə balansı və fərdi qızdırıcılar üçün avtomatik söndürmə."
        else:
            text = ("Ehtimal olunan isitmə-soyutma konflikti: keçid temperaturlarında (təxminən "
                    f"{th:.0f}–{tc:.0f} °C) iş saatlarında izah olunmayan artım eyni zonada isitmə və soyutmanın eyni vaxtda "
                    "işləməsi və ya həddən artıq ventilyasiya ilə izah oluna bilər. Yalnız ümumi sayğac olduğu üçün bu, "
                    f"təsdiqlənmiş fakt deyil. {need}")
            check = "BMS-də isitmə/soyutma klapanlarının eyni vaxtda açıq olub-olmadığını və AHU hava sərfini yoxlayın."
            prev = "Deadband (≥3 °C), isitmə/soyutma keçid kilidi və CO₂ əsaslı ventilyasiya."
    elif daypart == "gecə":
        text = f"Gecə saatlarında izah olunmayan əlavə yük avadanlığın (HVAC, işıqlandırma) sönməməsi ehtimalını göstərir. {need}"
        check = "Gecə BMS cədvəllərini, işıqlandırma və AHU vəziyyət jurnallarını yoxlayın."
        prev = "Boş bina rejimi üçün avtomatik cədvəl və gecə baza yükü limiti."
    elif daypart == "səhər tezdən":
        text = f"İşdən əvvəlki saatlarda artım HVAC/AHU sistemlərinin lazım olduğundan tez işə salınması ehtimalını göstərir. {need}"
        check = "BMS başlanğıc cədvəllərini və optimal start parametrlərini yoxlayın."
        prev = "Xarici temperatura əsaslanan adaptiv ön-kondisionerləmə."
    elif daypart == "axşam":
        text = f"İş saatlarından sonra artım avadanlığın gec söndürülməsi ehtimalını göstərir. {need}"
        check = "Söndürmə cədvəllərini, işıqlandırma sensorlarını və AHU iş saatlarını yoxlayın."
        prev = "İnsan sayına əsaslanan avtomatik söndürmə."
    elif daypart == NONWORK:
        text = f"Qeyri-iş günlərində izah olunmayan əlavə yük sistemlərin iş rejimində qalması ehtimalını göstərir. {need}"
        check = "Həftəsonu/bayram BMS cədvəllərini və növbətçi zonaları yoxlayın."
        prev = "Təqvimə bağlı avtomatik boş bina rejimi."
    else:
        text = f"Bütün gün boyu sabit əlavə yük söndürülməyən avadanlıq və ya baza yükünün artması ehtimalını göstərir. {need}"
        check = "Daimi işləyən nasos/ventilyatorları və baza yükü alt-sayğaclarını yoxlayın."
        prev = "Baza yükü monitorinqi."
    if slope_rel > 0.01:
        text += " Artıq istehlakın dövr ərzində tədricən artması tədrici pisləşmə ehtimalına işarə edir."
    return {"text": text, "status": "Ehtimal — təsdiqlənməlidir", "confirmation": check, "prevention": prev}


def _ts_dict(f: pd.DataFrame) -> dict:
    return {"ts": f.ts.dt.strftime("%Y-%m-%dT%H:%M").tolist(),
            "actual": [None if pd.isna(v) else float(v) for v in f.energy_kwh.where(f.valid_energy.astype(bool))],
            "temperature": f.temperature.tolist(), "workday": f.part_is_workday.astype(int).tolist()}


def temporary_candidates(f: pd.DataFrame, det: dict, B: pd.Series, noise: NoiseModel, effect: pd.Series, clean: pd.Series,
                         bp: dict, profile: dict, cfg: IntelligenceConfig) -> list[Candidate]:
    y = f.energy_kwh
    resid = y - B
    ts = _ts_dict(f)
    telemetry = bool(profile["parameters"].get("equipment_telemetry", {}).get("value"))
    events = [e for e in det["events"] if e.kind != "recurring"]
    cand_days = set()
    for e in events:
        cand_days.update(f.part_date.iloc[e.row_index].unique())
    temp_range = {}
    for flag in (True, False):
        m = clean & (f.part_is_workday.astype(bool) == flag)
        if m.any():
            temp_range[flag] = (float(f.temperature[m].quantile(0.01)), float(f.temperature[m].quantile(0.99)))
    out: list[Candidate] = []
    for e in events:
        rows = np.array(sorted(e.row_index), dtype=int)
        if len(rows) == 0:
            continue
        sub = f.iloc[rows]
        hours = tuple(sorted(set(int(h) for h in sub.hour)))
        wd_share = float(sub.part_is_workday.astype(bool).mean())
        wd_flag = True if wd_share >= 0.99 else (False if wd_share <= 0.01 else None)
        day_exc = resid.iloc[rows].groupby(sub.part_date.values).sum()
        day_n = resid.iloc[rows].groupby(sub.part_date.values).count()
        one = noise.window(hours, wd_flag, 1).noise_kwh
        z = day_exc / (one * np.sqrt(day_n / max(len(hours), 1)))
        keep_days = list(z.index)
        while keep_days and z[keep_days[0]] < cfg.edge_trim_z:
            keep_days.pop(0)
        while keep_days and z[keep_days[-1]] < cfg.edge_trim_z:
            keep_days.pop()
        trimmed = len(z) - len(keep_days)
        if not keep_days:
            continue
        rows = rows[np.isin(sub.part_date.values, np.array(keep_days, dtype="datetime64[ns]"))]
        sub = f.iloc[rows]
        D = len(keep_days)
        exc = float(resid.iloc[rows].sum())
        w = noise.window(hours, wd_flag, D)
        snr, p = w.snr(exc), w.placebo_p(exc)
        # daypart breakdown of the positive excess
        pos = resid.iloc[rows].clip(lower=0)
        by_part = pos.groupby(sub.official_part.values).sum()
        tot_pos = float(by_part.sum()) or 1.0
        shares = {k: float(v / tot_pos) for k, v in by_part.items()}
        if e.kind == "allday" and sum(1 for s in shares.values() if s >= 0.15) >= 3:
            daypart = ALLDAY
        elif e.kind == "allday":
            daypart = max(shares, key=shares.get)
        else:
            daypart = e.daypart
        # natural experiment: same hours & day type, days outside every candidate, matched weather/occupancy/season
        mask_ctx = f.hour.isin(hours) & f.valid_energy.astype(bool)
        if wd_flag is not None:
            mask_ctx &= f.part_is_workday.astype(bool) == wd_flag
        dd = pd.DataFrame({"d": f.part_date[mask_ctx], "act": y[mask_ctx], "t24": f.temp_roll24[mask_ctx],
                           "occ": f.occupancy[mask_ctx], "ok": clean[mask_ctx], "adj": B[mask_ctx]})
        day = dd.groupby("d").agg(act=("act", "sum"), t24=("t24", "mean"), occ=("occ", "mean"), n=("act", "count"), ok=("ok", "mean"),
                                  adj=("adj", "sum"))
        pool = day.index[(~day.index.isin(list(cand_days))) & (day.ok >= 0.9)]
        flagged = day.index[day.index.isin(keep_days)]
        nat = _match_days(day, flagged, pool, cfg)
        # occupancy, weather, data quality, alternative baselines
        expl = float(effect.iloc[rows].clip(lower=0).sum())
        occ_share = expl / (max(exc, 0) + expl) if (max(exc, 0) + expl) > 0 else 0.0
        tr = temp_range.get(bool(wd_share >= 0.5))
        extrap = float(((sub.temperature < tr[0]) | (sub.temperature > tr[1])).mean()) if tr else 0.0
        complete = float(1 - (sub.temp_imputed.astype(bool) | (sub.occ_imputed.astype(bool) & sub.has_occupancy.astype(bool))).mean())
        alts = {k: float(v) for k, v in (e.methods.get("baselines") or {}).items()}
        if e.methods.get("knn_excess_kwh") is not None:
            alts["kNN müqayisə saatları"] = float(e.methods["knn_excess_kwh"])
        agree = sum(1 for v in alts.values() if v > 0.5 * exc) / len(alts) if alts else None
        dates = sorted(keep_days)
        start, end = str(pd.Timestamp(dates[0]).date()), str(pd.Timestamp(dates[-1]).date())
        causal = causal_detection(ts, {"start": start, "end": end, "context": {"hours_of_day": list(hours)}})
        causal.pop("trace", None)
        d_series = resid.iloc[rows].groupby(sub.part_date.values).mean()
        slope_rel = 0.0
        if len(d_series) >= 5 and float(B.iloc[rows].mean()) > 0:
            slope_rel = float(np.polyfit(np.arange(len(d_series)), d_series.values, 1)[0]) * len(d_series) / float(B.iloc[rows].mean())
        mean_t = float(sub.temperature.mean())
        kind_label = {"period": "Müvəqqəti anomaliya (dövr)", "spike": "Qısamüddətli sıçrayış", "allday": "Bütün gün sabit əlavə yük"}
        c = Candidate(
            detector="temporary", category=f"temporary_{e.kind}", category_label=kind_label.get(e.kind, "Müvəqqəti anomaliya"),
            rows=rows, start=start, end=end, daypart=daypart, actual_kwh=float(y.iloc[rows].sum()),
            comparison_kwh=float(B.iloc[rows].sum()),
            comparison_basis="Kontaminasiyaya davamlı ML baza xətti (hava, təqvim, insan sayı)",
            raw_excess_kwh=exc, days=D, hours=len(rows), snr=snr, noise=w.public(), placebo_p=p, rate_key="temporary",
            evidence={"edge_days_trimmed": trimmed, "daypart_shares": shares, "natural_experiment": nat,
                      "occupancy_explained_kwh": expl, "occupancy_explained_share": occ_share,
                      "weather_extrapolated_share": extrap, "data_completeness": complete,
                      "alternative_baselines_kwh": alts, "alternative_agreement": agree,
                      "causal_detection": causal, "hours_of_day": list(hours), "mean_temp_c": mean_t,
                      "mean_occupancy": float(sub.occupancy.mean()) if sub.has_occupancy.any() else None,
                      "mean_actual_kwh_h": float(y.iloc[rows].mean()), "mean_expected_kwh_h": float(B.iloc[rows].mean()),
                      "trend_rel": slope_rel, "v1_kind": e.kind},
            cause=cause_for(daypart, mean_t, bp, telemetry, slope_rel), v1_eid=e.eid)
        if e.kind == "spike" and len(rows) < 2:
            c.official_ok, c.rejection = False, "Bir saatlıq kiçik sıçrayış — rəsmi cədvəldə uzunmüddətli problemlərin yerini tutmamalıdır."
        out.append(c)
    return out
