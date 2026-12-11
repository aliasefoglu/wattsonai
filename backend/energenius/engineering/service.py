"""Independent engineering analysis (Mühəndislik analizi).

A SEPARATE methodology from the main Wattson model: its own baseline (change-point temperature model with an
occupancy-normalised per-person reference), its own detection, its own <=25 official findings and its own savings.
It reads the uploaded dataset only through the validated hourly series of the analysis (read-only) and writes only
to its own result folder. It never changes the Wattson analysis and is not forced to agree with it.

AUDIT of the supplied israf_qenaet.py (findings fixed here or in model.py):
 1. rows were interpolated BEFORE chronological sorting           -> series is sorted first (by timestamp)
 2. missing occupancy filled with 0 (= "empty building")          -> hours without occupancy are excluded, counted
 3. missing consumption interpolated and treated as measured      -> excluded, counted (never invented)
 4. year-round non-work finding + non-work episodes counted the same kWh twice -> episode days capped (model.py)
 5. the 25-row cap was applied after the monthly/daily aggregates were built -> cap first, then aggregate
 6. money rounded to whole AZN per finding before summing        -> unrounded until display (2 decimals)
 7. regression on empty / tiny subsets crashed                   -> guarded (clear error / flat fallback)
 8. centred rolling windows use future days                       -> kept (retrospective audit), documented; the
    causal replay detector of Wattson Live is the no-look-ahead counterpart
 9. fossil-fuel benchmark (120 kWh/m²) must not be compared with electricity -> electricity benchmark only
10. occupant heat is already inside the empirical reference      -> shown separately, never subtracted/added again
"""
from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path

import numpy as np
import pandas as pd

from ..tariff import round_money
from . import model as M
from .references import DEFAULT_ASSUMPTIONS, REFERENCES, STATUS_LABEL

METHOD_VERSION = "wattson-eng-1.1.0"
MAX_FINDINGS = 25
AUDIT = [
    ("Xronoloji sıralama", "İnterpolyasiyadan əvvəl sıralanmırdı", "Sıra əvvəlcə vaxta görə sıralanır"),
    ("Çatışmayan insan sayı", "0 ilə doldurulurdu (bina boş sayılırdı)", "Həmin saatlar hesabdan çıxarılır və sayılır"),
    ("Çatışmayan istehlak", "İnterpolyasiya edilib ölçülmüş kimi istifadə olunurdu", "Çıxarılır; uydurulmur"),
    ("İkiqat sayma", "İl boyu qeyri-iş günü tapıntısı və epizodlar eyni kVt·saatı iki dəfə sayırdı", "Gündəlik bölgü cədvəli: epizod yalnız adi səviyyədən yuxarı hissəni, il boyu tapıntı qalanını sayır"),
    ("Qeyri-iş günü sərhədi", "Qeyri-iş saatları təqvim tarixi ilə qruplaşdırılırdı: 23:00 saatı ayrıca 1 saatlıq 'gün' olur, σ şişir və epizodlar itirdi",
     "23:00 növbəti günə aiddir (əsas modelin təqvim qaydası); yalnız tam 24 saatlıq günlər epizod statistikasına daxildir"),
    ("Ventilyasiya göstəricisi", "Pik (99-cu persentil) insan sayı ilə hesablanırdı", "İş günləri 08:00–17:59 orta insan sayı; giriş dəyərləri göstərilir"),
    ("25 sətir limiti", "Limit aylıq cəmlərdən sonra tətbiq olunurdu", "Limit əvvəl, bütün cəmlər sonra"),
    ("Pul yuvarlaqlaşdırması", "Hər tapıntı tam manata yuvarlaqlaşdırılıb sonra toplanırdı", "Cəm yuvarlaqlaşdırılmamış dəyərlərdən, göstərişdə 2 onluq"),
    ("Reqressiya alt çoxluqları", "Boş/kiçik alt çoxluqda xəta", "Qorunur: aydın xəta və ya sabit model"),
    ("Gələcək məlumat", "Mərkəzləşdirilmiş sürüşkən pəncərələr", "Retrospektiv audit kimi saxlanılıb və qeyd olunub; real-vaxt iddiası yoxdur"),
    ("Benchmark", "Yanacaq benchmark-ı elektrik ölçməsi ilə qarışdırıla bilərdi", "Yalnız elektrik benchmark-ı (95 kVt·saat/m²·il)"),
    ("Bədən istiliyi", "Empirik referansın içindədir", "Ayrıca göstərilir, ikinci dəfə çıxılmır/əlavə olunmur"),
]


def frame_from_timeseries(ts: dict) -> tuple[pd.DataFrame, dict]:
    """Hourly frame in the reference model's column convention from the validated series of an analysis."""
    n = len(ts["ts"])
    occ = ts.get("occupancy") or [None] * n
    d = pd.DataFrame({"stamp": pd.to_datetime(pd.Series(ts["ts"])), "kwh": pd.to_numeric(pd.Series(ts["actual"]), errors="coerce"),
                      "T": pd.to_numeric(pd.Series(ts.get("temperature") or [None] * n), errors="coerce"),
                      "ppl": pd.to_numeric(pd.Series(occ), errors="coerce"), "wd": pd.Series(ts.get("workday") or [None] * n)})
    d = d.sort_values("stamp").drop_duplicates("stamp").reset_index(drop=True)        # audit 1: sort first
    gaps = {"hours_total": int(len(d)), "missing_kwh": int(d.kwh.isna().sum()), "missing_occupancy": int(d.ppl.isna().sum()),
            "missing_temperature": int(d["T"].isna().sum())}
    d["T"] = d["T"].interpolate(limit=3, limit_area="inside")                          # short gaps only
    keep = d.kwh.notna() & d.ppl.notna() & d["T"].notna() & d.wd.notna()               # audit 2, 3
    gaps["hours_used"] = int(keep.sum())
    d = d[keep].copy()
    if d.empty or d.stamp.dt.normalize().nunique() < 60:
        raise ValueError("Mühəndislik analizi üçün ən az 60 günlük tam (istehlak, temperatur, insan sayı) məlumat lazımdır.")
    d["date"] = d.stamp.dt.normalize()
    d["h"] = d.stamp.dt.hour
    d["workday"] = d.wd.astype(bool)
    d["month"] = d.date.dt.month
    d["season"] = d.month.map(M.SEASON)
    d["band"] = d.h.map(M.band_of)
    d["Tb"] = (np.floor(d["T"] / 2) * 2).astype(int)
    d = d[["date", "h", "kwh", "T", "ppl", "workday", "month", "season", "band", "Tb"]].reset_index(drop=True)
    return d, gaps


def _iso(x) -> str:
    return pd.Timestamp(x).strftime("%Y-%m-%d")


def analyse(ts: dict, building: dict, tariff: float, wattson_events: list[dict] | None = None) -> tuple[dict, dict]:
    """Returns (result json, excel payload)."""
    t0 = datetime.now()
    df, gaps = frame_from_timeseries(ts)
    P, d, clean = M.auto_fit(df)
    d["body"] = d.groupby("date")["T"].transform("mean").map(M.body_adj)
    rows = sorted(M.detect(d), key=lambda r: (r["start"], r["band"]))
    candidates = len(rows)
    dropped_kwh = 0.0
    if len(rows) > MAX_FINDINGS:                                                     # audit 5: cap FIRST
        # policy: keep the largest; a capped-out non-working-day episode returns its kWh to the year-round
        # finding (ENG-01), any other capped-out candidate is reported in totals.excluded_candidates_kwh
        nwa = next((r for r in rows if r["kind"] == "nonwork_all"), None)
        ranked = sorted(rows, key=lambda r: (r["kind"] != "nonwork_all", -r["waste"]))
        keep, drop = ranked[:MAX_FINDINGS], ranked[MAX_FINDINGS:]
        M.return_episode_energy(keep, [r for r in drop if r["kind"] == "nonwork_ep"])
        dropped_kwh = float(sum(r["waste"] for r in drop if not (r["kind"] == "nonwork_ep" and nwa is not None)))
        rows = sorted(keep, key=lambda r: (r["start"], r["band"]))
    F = []
    for r in rows:
        info, cause, typ, mech, eq = M.classify(d, r)
        sv = M.savings(d, r, typ)
        F.append(dict(start=r["start"], end=r["end"], band=r["band"], kind=r["kind"], waste=float(r["waste"]), cause=cause,
                      proof=M.evidence(d, r, info), eq=eq, typ="Qayda ilə bağlanır" if typ == "rule" else "Nasazlıq: aşkarlama + təmir",
                      mech=mech, save=float(sv.sum()), days=len(r["days"]), series=r["series"], sseries=sv,
                      mean_T=float(info.get("T", np.nan)), act=float(info.get("act", np.nan) or np.nan), th=float(info.get("th", np.nan) or np.nan),
                      rel=float(r.get("rel", 0.0))))
    for i, f in enumerate(F, 1):
        f["id"] = f"ENG-{i:02d}"
        f["azn"] = f["save"] * tariff                                                   # audit 6: unrounded
        f["waste_azn"] = f["waste"] * tariff
    W = pd.concat([f["series"] for f in F]).groupby(level=0).sum() if F else pd.Series(dtype=float)
    S = pd.concat([f["sseries"] for f in F]).groupby(level=0).sum() if F else pd.Series(dtype=float)
    total = float(d.kwh.sum())
    waste_tot = float(sum(f["waste"] for f in F))
    save_tot = float(sum(f["save"] for f in F))

    # --- non-working-day allocation ledger (one owner per kWh) and its accounting identity
    L, linfo = M.nonwork_ledger(d) if (~d.workday).any() else (None, None)
    nonwork_accounting = None
    if L is not None:
        eng01 = next((f for f in F if f["kind"] == "nonwork_all"), None)
        eps = [f for f in F if f["kind"] == "nonwork_ep"]
        ep_kwh = float(sum(f["waste"] for f in eps))
        total_nw = float(L.excess.sum())
        owned = (float(eng01["waste"]) if eng01 else 0.0) + ep_kwh
        nonwork_accounting = {
            **{k: v for k, v in linfo.items()}, "total_eligible_excess_kwh": total_nw,
            "year_round_kwh": float(eng01["waste"]) if eng01 else None, "year_round_id": None, "episodes_kwh": ep_kwh,
            "episode_ids": [], "balanced": bool(eng01 is not None and abs(owned - total_nw) <= 1e-6 * max(1.0, abs(total_nw))),
            "start_sigma": M.EP_START, "extend_sigma": M.EP_EXTEND, "min_observations": M.EP_MIN_OBS, "recoverable_share": M.RULE_SHARE,
            "rule": "Gündəlik artıq = Σ faktiki − Σ teorik (qeyri-iş saatları; 23:00 növbəti günə aiddir). Adi səviyyə = tam (24 saatlıq) "
                    "qeyri-iş günlərinin medianı; σ = 1,4826·MAD(gündən-günə fərq)/√2. Epizod: əlavə artıq ≥3σ ilə başlayır, ≥2σ olduqca "
                    "qeyri-iş günləri ardıcıllığında genişlənir, ən az 2 müşahidə. Epizoda yalnız adi səviyyədən yuxarı hissə yazılır; "
                    "qalan hissə il boyu tapıntıya (ENG-01) qalır.",
        }
        if eng01 is not None and not nonwork_accounting["balanced"]:
            nonwork_accounting["imbalance_kwh"] = owned - total_nw      # reported, never forced

    # --- monthly
    months = [m for m in range(1, 13) if (d.month == m).any()]
    monthly = []
    for m in months:
        x = d[d.month == m]
        wh = x[x.workday & (x.band == "iş saatları")]
        r_avg = float((wh.r_teorik * wh.ppl).sum() / wh.ppl.sum()) if wh.ppl.sum() else 0.0
        mw = float(W[W.index.month == m].sum()) if len(W) else 0.0
        ms = float(S[S.index.month == m].sum()) if len(S) else 0.0
        monthly.append({"month": m, "name": M.MONTHS_AZ[m - 1], "season": M.SEASON[m], "mean_T": round(float(x["T"].mean()), 1),
                        "per_person_kwh_h": round(r_avg, 4), "actual_kwh": float(x.kwh.sum()), "theoretical_kwh": float(x.teorik.sum()),
                        "minimum_kwh": float(x.minimum.sum()), "waste_kwh": mw, "savings_kwh": ms, "savings_azn": ms * tariff,
                        "waste_pct": round(100 * mw / float(x.kwh.sum()), 2) if x.kwh.sum() else None})

    # --- season x day type x band reference
    ref = []
    for s in M.SEASONS:
        for wdflag, wdname in [(True, "İş günü"), (False, "Qeyri-iş günü")]:
            for b in M.BANDS:
                x = d[(d.season == s) & (d.workday == wdflag) & (d.band == b)]
                if x.empty:
                    continue
                has = bool((x.r_teorik > 0).any()) and x.ppl.sum() > 0
                rt = float((x.r_teorik * x.ppl).sum() / x.ppl.sum()) if has else 0.0
                bd = float((x.body * x.ppl).sum() / x.ppl.sum()) if has else 0.0
                rm = float((x.r_min * x.ppl).sum() / x.ppl.sum()) if has else 0.0
                ref.append({"season": s, "daytype": wdname, "band": f"{b} ({M.BAND_HOURS[b]})", "base_kwh_h": round(float(x.B.mean()), 2),
                            "people": int(round(float(x.ppl.mean()))), "equipment_per_person": round(rt - bd, 4), "body_per_person": round(bd, 4),
                            "theoretical_per_person": round(rt, 4), "minimum_per_person": round(rm, 4),
                            "theoretical_kwh_h": round(float(x.teorik.mean()), 2), "actual_kwh_h": round(float(x.kwh.mean()), 2)})

    # --- temperature model
    tmodel = {"base_load": {"Th": P["cpB"]["Th"], "Tc": P["cpB"]["Tc"], "a": float(P["cpB"]["beta"][0]),
                            "b_heat": float(P["cpB"]["beta"][1]), "c_cool": float(P["cpB"]["beta"][2])},
              "per_person": {"Th": P["cp"]["Th"], "Tc": P["cp"]["Tc"], "a": float(P["cp"]["beta"][0] * P["k"]),
                             "b_heat": float(P["cp"]["beta"][1] * P["k"]), "c_cool": float(P["cp"]["beta"][2] * P["k"])},
              "k": float(P["k"]), "hour_factor": [round(float(P["fh"][h]), 3) for h in range(24)],
              "by_temperature": [{"range": f"{int(tb)}…{int(tb) + 2}", "base_kwh_h": round(float(P["B"][tb]), 2),
                                  "minimum_per_person": round(float(P["Pmin"]["rT_min"][tb]), 4),
                                  "theoretical_per_person": round(float(P["rT_min"][tb] * P["k"]), 4),
                                  "body_effect": round(M.body_adj(tb + 1), 4)} for tb in P["rT_min"].index]}

    # --- engineering indicators
    A = DEFAULT_ASSUMPTIONS
    area = float(building.get("gross_area_m2") or 0) or None
    span_days = (d.date.max() - d.date.min()).days + 1
    annual = total * 365.0 / span_days if span_days else total
    work = d[d.workday & (d.band == "iş saatları")]
    # working days, 08:00–17:59, valid occupancy only (hours without occupancy were excluded in frame_from_timeseries);
    # the frame is equally spaced hourly, so the arithmetic mean is the time-weighted mean
    mean_work_ppl = float(work.ppl.mean()) if len(work) else 0.0
    body_total_w = A["body_sensible_w"] + A["body_latent_w"]
    indicators = {
        "annual_kwh": annual, "annualised": span_days < 360, "days": int(span_days),
        "eui_kwh_m2": (annual / area) if area else None, "area_m2": area,
        "benchmark_elec_kwh_m2": A["benchmark_elec_kwh_m2"],
        "eui_vs_benchmark_pct": (100 * (annual / area) / A["benchmark_elec_kwh_m2"]) if area else None,
        "benchmark_note": "Yalnız CIBSE TM46 'General office' ELEKTRİK benchmark-ı ilə müqayisə; yanacaq (istilik) benchmark-ı (120 kVt·saat/m²·il) "
                          "elektrik ölçməsinə əlavə edilmir.",
        "occupant_heat": {"sensible_w": A["body_sensible_w"], "latent_w": A["body_latent_w"], "total_w": body_total_w,
                          "mean_work_people": mean_work_ppl, "thermal_kw_work_hours": mean_work_ppl * body_total_w / 1000,
                          "cooling_electric_kw_equiv": mean_work_ppl * body_total_w / 1000 / A["cop_cooling"],
                          "note": "İnsan istiliyi empirik referansın içindədir — burada yalnız göstərici kimi verilir, ikinci dəfə nəzərə alınmır."},
        "ventilation": {"l_s_person": A["vent_l_s_person"], "l_s_m2": A["vent_l_s_m2"], "design_people": mean_work_ppl,
                        "people_basis": "İş günləri, 08:00–17:59, etibarlı insan sayı müşahidələrinin orta qiyməti",
                        "people_hours": int(len(work)), "area_m2": area,
                        "people_l_s": A["vent_l_s_person"] * mean_work_ppl, "area_l_s": (A["vent_l_s_m2"] * area) if area else None,
                        "required_l_s": (A["vent_l_s_person"] * mean_work_ppl + A["vent_l_s_m2"] * area) if area else None,
                        "note": "Sadələşdirilmiş istinad xarici hava sərfi (ASHRAE 62.1 ofis dəyərləri, bütün bina üçün bir hesab): "
                                "ASHRAE 62.1-ə tam uyğunluğu sübut etmir; binanın faktiki ventilyasiya layihəsi ilə yoxlanılmalıdır."},
        "efficiency": {"cop_reference": A["cop_cooling"],
                       "heating_slope_kwh_per_c_person": tmodel["per_person"]["b_heat"],
                       "cooling_slope_kwh_per_c_person": tmodel["per_person"]["c_cool"],
                       "base_heating_slope_kwh_per_c": tmodel["base_load"]["b_heat"], "base_cooling_slope_kwh_per_c": tmodel["base_load"]["c_cool"],
                       "note": "Meyllər change-point modelindən: hər 1 °C üçün əlavə elektrik istehlakı. Avadanlığa xas COP verilməyib — referans COP göstəricidir."},
    }

    # --- example day
    if len(W):
        wd_days = set(d[d.workday].date)
        wd_w = W[[dd in wd_days for dd in W.index]]
        ex_day = wd_w.idxmax() if len(wd_w) else W.idxmax()
    else:
        ex_day = d.date.iloc[len(d) // 2]
    X = d[d.date == ex_day]
    example = [{"hour": f"{int(h):02d}:00", "T": round(float(t), 1), "people": int(p), "base": round(float(b), 2), "per_person": round(float(rt), 4),
                "body": round(float(bd), 4) if rt > 0 else 0.0, "theoretical": round(float(th), 2), "actual": round(float(k), 2),
                "excess": round(float(k - th), 2)} for h, t, p, b, rt, bd, th, k in zip(X.h, X["T"], X.ppl, X.B, X.r_teorik, X.body, X.teorik, X.kwh)]

    # --- comparison with the main Wattson model (optional, never merged)
    comparison = None
    if wattson_events is not None:
        sel = [e for e in wattson_events if e.get("selected")]
        wdays = set()
        for e in sel:
            wdays |= {x.strftime("%Y-%m-%d") for x in pd.date_range(e["start"][:10], e["end"][:10])}
        edays = set()
        for f in F:
            edays |= {x.strftime("%Y-%m-%d") for x in pd.date_range(f["start"], f["end"])}
        both = wdays & edays
        comparison = {"wattson_findings": len(sel), "engineering_findings": len(F),
                      "wattson_excess_kwh": float(sum(max(e["excess_kwh"], 0) for e in sel)), "engineering_waste_kwh": waste_tot,
                      "overlap_days": len(both), "wattson_days": len(wdays), "engineering_days": len(edays),
                      "jaccard": (len(both) / len(wdays | edays)) if (wdays | edays) else None,
                      "note": "İki müstəqil metodologiya: fərqli baza xətləri, aşkarlama qaydaları və qənaət fərziyyələri. Nəticələr bir-birinə "
                              "uyğunlaşdırılmır; üst-üstə düşən günlər tapıntının daha etibarlı olduğuna işarədir."}
        for f in F:
            fd = {x.strftime("%Y-%m-%d") for x in pd.date_range(f["start"], f["end"])}
            f["wattson_overlap"] = [e["eid"] for e in sel
                                    if fd & {x.strftime("%Y-%m-%d") for x in pd.date_range(e["start"][:10], e["end"][:10])}]

    if nonwork_accounting is not None:
        nonwork_accounting["year_round_id"] = next((f["id"] for f in F if f["kind"] == "nonwork_all"), None)
        nonwork_accounting["episode_ids"] = [f["id"] for f in F if f["kind"] == "nonwork_ep"]
    findings = [{"id": f["id"], "start": _iso(f["start"]), "end": _iso(f["end"]), "band": f["band"], "kind": f["kind"], "days": f["days"],
                 "hours": M.BAND_HOURS.get(f["band"], "—"), "waste_kwh": f["waste"], "waste_azn": f["waste_azn"], "savings_kwh": f["save"],
                 "savings_azn": f["azn"], "cause": f["cause"], "evidence": f["proof"], "equipment": f["eq"], "type": f["typ"],
                 "mechanism": f["mech"], "mean_T": f["mean_T"], "actual_kwh_h": f["act"], "theoretical_kwh_h": f["th"], "rel_excess": f["rel"],
                 "daily": [{"date": _iso(k), "waste_kwh": float(v)} for k, v in f["series"].sort_index().items()],
                 "wattson_overlap": f.get("wattson_overlap", [])} for f in F]
    res = {
        "method_version": METHOD_VERSION, "created_at": datetime.now().isoformat(timespec="seconds"),
        "tariff_azn_per_kwh": tariff,
        "period": {"start": _iso(d.date.min()), "end": _iso(d.date.max())},
        "data": gaps,
        "totals": {"actual_kwh": total, "theoretical_kwh": float(d.teorik.sum()), "minimum_kwh": float(d.minimum.sum()),
                   "waste_kwh": waste_tot, "waste_pct": 100 * waste_tot / total if total else None,
                   "savings_kwh": save_tot, "savings_pct": 100 * save_tot / total if total else None,
                   "waste_azn": round_money(waste_tot * tariff), "savings_azn": round_money(save_tot * tariff),
                   "clean_days": int(d[clean].date.nunique()), "candidates": candidates, "official": len(F),
                   "excluded_candidates_kwh": dropped_kwh},
        "findings": findings, "monthly": monthly, "nonwork_accounting": nonwork_accounting, "reference": ref, "temperature_model": tmodel, "indicators": indicators,
        "example_day": {"date": _iso(ex_day), "hours": example}, "comparison": comparison,
        "assumptions": [
            {"topic": "Sabit yük", "text": "Bina boş olan iş günü gecələrindən (00:00–04:59) temperaturdan asılı change-point əyrisi."},
            {"topic": "Adam başına referans", "text": "r(saat, T) = saat əmsalı × change-point r(T); əvvəl 25% kvantil ('bare minimum'), sonra israf günləri çıxarılıb median (6 iterasiya)."},
            {"topic": "Bədən istiliyi", "text": f"{A['body_sensible_w']} Vt həssas + {A['body_latent_w']} Vt gizli, COP {A['cop_cooling']}: referansın içindədir, ayrıca göstərilir."},
            {"topic": "Mövsüm", "text": f"Günün orta xarici temperaturu < {A['t_heat_c']} °C isitmə, > {A['t_cool_c']} °C soyutma, arası keçid (təmsili hədlər)."},
            {"topic": "Aşkarlama", "text": "3/5/7 günlük orta artıq səs-küyün 2,0/1,5/1,25 qatı; ən az 3 gün (qeyri-iş günü 2); nisbi artıq ≥5%; həcm ≥ illik istehlakın 0,02%-i. Retrospektivdir (mərkəzləşdirilmiş pəncərələr)."},
            {"topic": "Qeyri-iş günü epizodları", "text": "Adi səviyyə = tam qeyri-iş günlərinin gündəlik artığının medianı; σ = 1,4826·MAD(gündən-günə fərq)/√2; "
                                                         "başlanğıc ≥3σ, genişlənmə ≥2σ, ən az 2 ardıcıl qeyri-iş günü (aradakı iş günləri sayılmır). Epizoda yalnız adi "
                                                         "səviyyədən yuxarı hissə yazılır, qalanı il boyu tapıntıdadır: hər kVt·saatın bir sahibi var. Natamam günlər epizod "
                                                         "hesabına daxil edilmir, artığı il boyu tapıntıda qalır. Səbəb: bayram payı ≥40% → təqvim; orta T > 18 °C → soyutma; "
                                                         "< 12 °C → isitmə; əks halda neytral fərziyyə."},
            {"topic": "Ventilyasiya göstəricisi", "text": "2,5 L/s × iş saatlarında (iş günləri 08:00–17:59) orta insan sayı + 0,3 L/s·m² × ümumi sahə. "
                                                          "Sadələşdirilmiş istinad hesabıdır, ASHRAE 62.1-ə uyğunluq sübutu deyil."},
            {"topic": "Qənaət", "text": "Qayda ilə bağlanan israfın 90%-i; nasazlıqda ilk 5 günün israfı itir (3 gün aşkarlama + 2 gün təmir). Fərziyyədir, zəmanət deyil."},
            {"topic": "Tarif", "text": f"{tariff:.3f} AZN/kVt·saat — vahid tarif (Tənzimləmələr). Tarif dəyişəndə yalnız AZN dəyişir."},
            {"topic": "Məhdudiyyət", "text": "Sayğac bina səviyyəsindədir: səbəb və avadanlıq əsaslandırılmış fərziyyədir. Qaz/istilik datası yoxdur."},
        ],
        "audit": [{"topic": a, "before": b, "fix": c} for a, b, c in AUDIT],
        "references": [{**r, "status_label": STATUS_LABEL.get(r["status"], r["status"])} for r in REFERENCES],
        "timing_s": round((datetime.now() - t0).total_seconds(), 2),
    }
    return res, {"df": d, "F": F, "P": P, "clean": clean, "ex_day": ex_day}


def write_excel(path: Path, res: dict) -> Path:
    """Independent Excel export of the engineering analysis (values, no formulas)."""
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
    from openpyxl.utils import get_column_letter
    wb = Workbook()
    H = PatternFill("solid", fgColor="176B49"); HF = Font(bold=True, color="FFFFFF")
    thin = Side(style="thin", color="C8C8C8"); BR = Border(left=thin, right=thin, top=thin, bottom=thin)

    def sheet(ws, title, header, rows, widths, note=None):
        ws.cell(row=1, column=1, value=title).font = Font(bold=True, size=13, color="176B49")
        r0 = 2
        if note:
            ws.cell(row=2, column=1, value=note).font = Font(italic=True, color="555555"); r0 = 3
        for j, h in enumerate(header, 1):
            c = ws.cell(row=r0, column=j, value=h); c.fill = H; c.font = HF; c.alignment = Alignment(wrap_text=True, vertical="top"); c.border = BR
        for i, row in enumerate(rows, r0 + 1):
            for j, v in enumerate(row, 1):
                c = ws.cell(row=i, column=j, value=v); c.border = BR; c.alignment = Alignment(wrap_text=True, vertical="top")
                if isinstance(v, float):
                    c.number_format = "#,##0.00"
        for j, w in enumerate(widths, 1):
            ws.column_dimensions[get_column_letter(j)].width = w
        ws.freeze_panes = ws.cell(row=r0 + 1, column=1)
        return r0 + len(rows)

    t = res["tariff_azn_per_kwh"]
    ws = wb.active; ws.title = "Tapıntılar"
    rows = [[i, f["start"], f["end"], f["band"], round(f["waste_kwh"], 1), f["cause"], f["evidence"], f["equipment"], f["type"], f["mechanism"],
             round(f["savings_kwh"], 1), round_money(f["savings_azn"]), ", ".join(f.get("wattson_overlap") or []) or "—"]
            for i, f in enumerate(res["findings"], 1)]
    last = sheet(ws, f"Mühəndislik analizi — rəsmi tapıntılar (ən çox {MAX_FINDINGS})",
                 ["№", "Başlanğıc", "Son", "Günün hissəsi", "Artıq istehlak, kVt·saat", "Ehtimal olunan səbəb", "Sübut", "Avadanlıq qrupu", "Növ",
                  "Həll mexanizmi", "Qənaət, kVt·saat", f"Qənaət, AZN ({t:.3f} AZN/kVt·saat)", "Wattson modeli ilə üst-üstə düşən tapıntılar"],
                 rows, [5, 12, 12, 14, 14, 38, 70, 22, 20, 18, 14, 14, 22],
                 note=res.get("reference_source") or "Müstəqil metodologiya (change-point + adam başına referans). Wattson AI əsas modelinin nəticələrini əvəz etmir.")
    tt = res["totals"]
    ws.cell(row=last + 1, column=4, value="Cəmi").font = Font(bold=True)
    ws.cell(row=last + 1, column=5, value=round(tt["waste_kwh"], 1)).font = Font(bold=True)
    ws.cell(row=last + 1, column=11, value=round(tt["savings_kwh"], 1)).font = Font(bold=True)
    ws.cell(row=last + 1, column=12, value=tt["savings_azn"]).font = Font(bold=True)
    ws = wb.create_sheet("Xülasə")
    ind = res["indicators"]
    sheet(ws, "Xülasə", ["Göstərici", "Dəyər"], [
        ["Dövr", f"{res['period']['start']} — {res['period']['end']}"],
        ["Faktiki istehlak, kVt·saat", round(tt["actual_kwh"], 1)], ["Teorik (normal), kVt·saat", round(tt["theoretical_kwh"], 1)],
        ["İsraf, kVt·saat", round(tt["waste_kwh"], 1)], ["İsraf, %", round(tt["waste_pct"] or 0, 2)],
        ["Qənaət olunmalı, kVt·saat", round(tt["savings_kwh"], 1)], ["Qənaət, AZN", tt["savings_azn"]], ["Tarif, AZN/kVt·saat", t],
        ["Tapıntılar (rəsmi / namizəd)", f"{tt['official']} / {tt['candidates']}"], ["Normal kimi öyrənilən günlər", tt["clean_days"]],
        ["Enerji intensivliyi, kVt·saat/m²·il", round(ind["eui_kwh_m2"], 1) if ind["eui_kwh_m2"] else "—"],
        ["CIBSE TM46 elektrik benchmark-ı", ind["benchmark_elec_kwh_m2"]],
        ["İstifadə olunan saatlar / cəmi", f"{res['data']['hours_used']} / {res['data']['hours_total']}"],
        *_vent_rows(ind.get("ventilation") or {}), *_nonwork_rows(res.get("nonwork_accounting")),
        ["Metod versiyası", res["method_version"]]], [52, 30])
    ws = wb.create_sheet("Aylıq")
    sheet(ws, "Aylıq cədvəl", ["Ay", "Fəsil", "Orta temp., °C", "Faktiki", "Teorik", "Bare minimum", "İsraf", "Qənaət, kVt·saat", "Qənaət, AZN", "İsraf, %"],
          [[m["name"], m["season"], m["mean_T"], round(m["actual_kwh"], 1), round(m["theoretical_kwh"], 1), round(m["minimum_kwh"], 1),
            round(m["waste_kwh"], 1), round(m["savings_kwh"], 1), round_money(m["savings_azn"]), m["waste_pct"]] for m in res["monthly"]],
          [10, 8, 10, 13, 13, 13, 12, 13, 11, 9])
    ws = wb.create_sheet("Referans (fəsil)")
    sheet(ws, "Fəsil × gün tipi × saat zolağı", ["Fəsil", "Gün tipi", "Saat zolağı", "Sabit yük, kVt·saat/saat", "Orta adam", "Avadanlıq/adam",
                                                 "Bədən istiliyi/adam", "Teorik/adam", "Bare minimum/adam", "Teorik, kVt·saat/saat", "Faktiki, kVt·saat/saat"],
          [[r["season"], r["daytype"], r["band"], r["base_kwh_h"], r["people"], r["equipment_per_person"], r["body_per_person"],
            r["theoretical_per_person"], r["minimum_per_person"], r["theoretical_kwh_h"], r["actual_kwh_h"]] for r in res["reference"]],
          [9, 14, 24, 12, 10, 14, 14, 12, 12, 13, 13])
    ws = wb.create_sheet("Referans (temp.)")
    sheet(ws, "Temperatur modeli (hər 2 °C)", ["Temp., °C", "Sabit yük", "Bare minimum/adam", "Teorik/adam", "Bədən istiliyi təsiri"],
          [[x["range"], x["base_kwh_h"], x["minimum_per_person"], x["theoretical_per_person"], x["body_effect"]] for x in res["temperature_model"]["by_temperature"]],
          [12, 12, 16, 14, 16])
    ws = wb.create_sheet("Nümunə gün")
    sheet(ws, f"Nümunə gün: {res['example_day']['date']}", ["Saat", "Temp.", "Adam", "Sabit yük", "Teorik/adam", "Bədən/adam", "TEORİK", "FAKTİKİ", "ARTIQ"],
          [[h["hour"], h["T"], h["people"], h["base"], h["per_person"], h["body"], h["theoretical"], h["actual"], h["excess"]] for h in res["example_day"]["hours"]],
          [8, 8, 8, 10, 12, 12, 11, 11, 11])
    ws = wb.create_sheet("Mənbələr")
    sheet(ws, "Mühəndislik istinadları", ["Mənbə", "Nəşr", "Kateqoriya", "Parametr", "Dəyər", "İstifadə", "Status", "Keçid"],
          [[r["title"], r["edition"], r["category"], r["parameter"], r["value"], r["used_for"], r["status_label"], r["url"] or "—"] for r in res["references"]],
          [40, 12, 14, 34, 44, 40, 40, 36], note="Seçilmiş istinad dəyərlərinin istifadəsi binanın normativlərə tam uyğunluğu demək deyil.")
    ws = wb.create_sheet("Fərziyyələr")
    sheet(ws, "Fərziyyələr", ["Mövzu", "Fərziyyə"], [[a["topic"], a["text"]] for a in res["assumptions"]], [26, 110])
    ws = wb.create_sheet("Audit")
    sheet(ws, "Təqdim olunmuş israf_qenaet.py kodunun auditi", ["Mövzu", "Əvvəl", "Düzəliş"], [[a["topic"], a["before"], a["fix"]] for a in res["audit"]], [24, 60, 60])
    path.parent.mkdir(parents=True, exist_ok=True)
    wb.save(path)
    return path


def _vent_rows(v: dict) -> list[list]:
    if v.get("required_l_s") is None:
        return []
    return [["İstinad xarici hava sərfi (sadələşdirilmiş), L/s", round(v["required_l_s"], 1)],
            ["  Orta insan sayı (iş günləri 08:00–17:59)", round(v["design_people"], 2)],
            ["  2,5 L/s × insan + 0,3 L/s·m² × sahə", f"{round(v.get('people_l_s') or 0, 1)} + {round(v.get('area_l_s') or 0, 1)}"]]


def _nonwork_rows(a: dict | None) -> list[list]:
    if not a:
        return []
    return [["Qeyri-iş günlərinin ümumi artığı, kVt·saat", round(a["total_eligible_excess_kwh"], 1)],
            [f"  İl boyu tapıntı ({a.get('year_round_id') or '—'}), kVt·saat", round(a["year_round_kwh"], 1) if a.get("year_round_kwh") is not None else "—"],
            [f"  Epizodlar ({', '.join(a.get('episode_ids') or []) or '—'}), kVt·saat", round(a["episodes_kwh"], 1)],
            ["  Adi səviyyə (median) / σ, kVt·saat/gün",
             f"{round(a['ordinary_level_kwh'], 1) if a.get('ordinary_level_kwh') is not None else '—'} / {round(a['sigma_kwh'], 1) if a.get('sigma_kwh') is not None else '—'}"],
            ["  Balans", "uyğundur" if a.get("balanced") else "yoxlanmalıdır"]]


def reprice(res: dict, tariff: float) -> dict:
    """Same kWh, new tariff: only the money fields change."""
    out = json.loads(json.dumps(res))
    out["tariff_azn_per_kwh"] = tariff
    for f in out["findings"]:
        f["savings_azn"] = f["savings_kwh"] * tariff
        f["waste_azn"] = f["waste_kwh"] * tariff
    for m in out["monthly"]:
        m["savings_azn"] = m["savings_kwh"] * tariff
    out["totals"]["savings_azn"] = round_money(out["totals"]["savings_kwh"] * tariff)
    out["totals"]["waste_azn"] = round_money(out["totals"]["waste_kwh"] * tariff)
    for a in out["assumptions"]:
        if a["topic"] == "Tarif":
            a["text"] = f"{tariff:.3f} AZN/kVt·saat — vahid tarif (Tənzimləmələr). Tarif dəyişəndə yalnız AZN dəyişir."
    return out
