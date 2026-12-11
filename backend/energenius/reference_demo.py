"""Static "Referans demo analizi": the reference findings table shown with the real hourly data.

This is NOT a model result. It is built once (build()) from a completed analysis run of the same dataset and the
reference findings workbook; every page shows it labelled "Referans demo analizi". The live analysis engine is unchanged:
any upload + analysis by a visitor replaces it with the model's own result.
"""
from __future__ import annotations

import json
import shutil
from pathlib import Path

import numpy as np
import pandas as pd

REF_ID = "reference-demo-a"
LABEL = "Referans demo analizi"
NOTE = ("Referans demo analizi: tapıntılar və kVt·saat dəyərləri referans tapıntılar cədvəlindəndir (statik); saatlıq istehlak "
        "faktiki datasetdəndir. Bu, Wattson modelinin canlı hesablaması deyil — öz datasetinizi yükləyib analiz etdikdə model nəticəsi göstərilir.")


def _match(events: list[dict], s: str, e: str, dp: str) -> dict | None:
    m = [x for x in events if x["selected"] and x["daypart"] == dp and not (x["end"] < s or e < x["start"])]
    if s == e:
        m = [x for x in m if x["start"] == x["end"] == s] or m
    else:
        m = [x for x in m if x["start"] != x["end"]] or m
    return max(m, key=lambda x: x["excess_kwh"]) if m else None


def build(run_dir: Path, reference_xlsx: Path, out_dir: Path, tariff: float = 0.125) -> dict:
    from .audit import AuditConfig, scenario_savings
    from .export import write_exports

    r = json.loads((run_dir / "result.json").read_text(encoding="utf-8"))
    ts = json.loads((run_dir / "timeseries.json").read_text(encoding="utf-8"))
    rows_map = json.loads((run_dir / "event_rows.json").read_text(encoding="utf-8"))
    led = pd.read_csv(run_dir / "ledger.csv")
    ref = pd.read_excel(reference_xlsx, "Tapıntılar")
    actual = np.asarray(ts["actual"], float)
    alloc_total = np.zeros(len(actual))
    ev_flag = [""] * len(actual)
    events, event_rows = [], {}
    for i, row in ref.reset_index(drop=True).iterrows():
        s, e, dp = str(row["Başlanğıc tarixi"])[:10], str(row["Son tarix"])[:10], str(row["Günün hissəsi"])
        kwh = float(row["Artıq istehlak, kVt·saat"])
        tpl = _match(r["events"], s, e, dp)
        eid = f"REF-{i + 1:02d}"
        if tpl is not None:
            rr = [int(x) for x in rows_map.get(tpl["eid"], [])]
            col = f"{tpl['category']}_kwh"
            w = led[col].values[rr] if col in led and rr else np.ones(len(rr))
        else:                                   # no model template: spread over the period's rows evenly
            tsx = pd.to_datetime(pd.Series(ts["ts"]))
            rr = list(np.where((tsx >= s) & (tsx < pd.Timestamp(e) + pd.Timedelta(days=1)))[0])
            w = np.ones(len(rr))
        w = np.clip(np.asarray(w, float), 0, None)
        if w.sum() <= 0:
            w = np.ones(len(rr))
        a = w / w.sum() * kwh if rr else np.array([])
        for k, x in zip(rr, a):
            alloc_total[k] += x
            if x > 0:
                ev_flag[k] = eid
        act = float(actual[rr].sum()) if rr else kwh
        base = dict(tpl) if tpl else {"kind": "period", "series": "total", "hours": len(rr), "days": 1, "z": 0.0, "confidence": 0.7,
                                      "methods": {"agreeing_methods": 1, "total_methods": 1}, "context": {"mean_temp_c": 0.0, "mean_occupancy": None},
                                      "category": "hvac_period", "category_label": "", "category_group": "", "measure": "hvac_control",
                                      "confidence_level": "Orta", "confidence_reasons": []}
        base.update({
            "eid": eid, "rank": i + 1, "selected": True, "start": s, "end": e, "daypart": dp,
            "actual_kwh": act, "expected_kwh": act - kwh, "excess_kwh": kwh, "excess_low_kwh": kwh, "excess_high_kwh": kwh,
            "rel_excess": kwh / (act - kwh) if act > kwh else None,
            "hypothesis": {**(base.get("hypothesis") or {}), "cause": str(row["Ehtimal olunan səbəb"])},
            "evidence_short": str(row["Sübut (qısa)"]), "engine": "reference-demo",
            "confidence_reasons": [LABEL + ": dəyər referans cədvəlindəndir."],
        })
        events.append(base)
        event_rows[eid] = [int(x) for x in rr]
    expected = actual - alloc_total
    ts_out = {**ts, "expected": expected.tolist(), "expected_model": expected.tolist(), "event": ev_flag}
    total = float(actual.sum())
    excess = float(alloc_total.sum())
    sav = scenario_savings(events, AuditConfig(), tariff)
    tsx = pd.to_datetime(pd.Series(ts["ts"]))
    per = tsx.dt.to_period("M")
    months = pd.DataFrame({"p": per, "a": actual, "x": expected}).groupby("p").sum()
    from .features import MONTHS_AZ
    monthly = [{"actual": float(v.a), "expected": float(v.x), "label": f"{MONTHS_AZ[p.month - 1]} {p.year}", "period": str(p)}
               for p, v in months.iterrows()]
    res = {**r, "analysis_id": REF_ID, "model_version": "referans-demo (statik)", "engine": "reference",
           "dataset_name": f"{LABEL} — {r['dataset_name']}",
           "kpis": {"total_kwh": total, "expected_kwh": total - excess, "excess_kwh": excess, "waste_share": excess / total,
                    "events_selected": len(events), "events_candidates": len(events), "high_confidence": len(events),
                    "annual_savings_kwh_base": sav["scenarios"]["base"]["total_annual_kwh"],
                    "annual_savings_azn_base": sav["scenarios"]["base"]["total_annual_azn"],
                    "waste_cost_azn": excess * tariff},
           "monthly": monthly, "events": events, "savings": sav, "intelligence": None, "reference_benchmark": None, "v1": None,
           "reference_demo": {"label": LABEL, "note": NOTE, "source": f"Mənbə: {reference_xlsx.name} (vərəq 'Tapıntılar'); saatlıq data: {r['dataset_name']}", "total_kwh": total, "excess_kwh": excess, "findings": len(events),
                              "waste_share": excess / total, "waste_cost_azn": excess * tariff, "tariff": tariff},
           "limitations": [NOTE] + list(r.get("limitations") or [])}
    if out_dir.exists():
        shutil.rmtree(out_dir)
    shutil.copytree(run_dir, out_dir, ignore=shutil.ignore_patterns("export", "result_full.json", "tapintilar.*"))
    (out_dir / "result.json").write_text(json.dumps(res, ensure_ascii=False), encoding="utf-8")
    (out_dir / "timeseries.json").write_text(json.dumps(ts_out, ensure_ascii=False), encoding="utf-8")
    (out_dir / "event_rows.json").write_text(json.dumps(event_rows), encoding="utf-8")
    write_exports(res, out_dir)
    return res


ENG_LABEL = "Referans analizi"
_MEASURE = {"səhər tezdən": "Səhər", "axşam": "Axşam", "bütün gün": "24 saatlıq", "qeyri-iş günü": "Həftəsonu",
            "iş saatları": "İş saatları", "gecə": "Gecə"}


def _ref_rows(label) -> list[int]:
    s = str(label).replace("–", "-")
    if "-" in s:
        a, b = s.split("-", 1)
        return list(range(int(a), int(b) + 1))
    return [int(float(s))]


def build_engineering(eng_base: dict, ref_dir: Path, reference_xlsx: Path, area_m2: float = 27900.0) -> dict:
    """Engineering page view of the reference findings table (static; labelled "Referans analizi").

    Findings, kWh, savings factors, confidence and method notes come from the reference workbook; hourly data, the
    temperature model and the engineering references come from the dataset's own engineering run (eng_base)."""
    r = json.loads((ref_dir / "result.json").read_text(encoding="utf-8"))
    ts = json.loads((ref_dir / "timeseries.json").read_text(encoding="utf-8"))
    rows_map = json.loads((ref_dir / "event_rows.json").read_text(encoding="utf-8"))
    tariff = float(r["reference_demo"]["tariff"])
    actual = np.asarray(ts["actual"], float)
    alloc_all = np.clip(actual - np.asarray(ts["expected"], float), 0, None)
    temp = np.asarray(ts["temperature"], float)
    tsx = pd.to_datetime(pd.Series(ts["ts"]))
    qs = pd.read_excel(reference_xlsx, "Qənaət", header=None)
    factors = {}
    for _, q in qs.iterrows():
        name = str(q[0])
        for dp, pre in _MEASURE.items():
            if name.startswith(pre) and isinstance(q[3], (int, float)):
                factors[dp] = (float(q[3]), name)
    mt = pd.read_excel(reference_xlsx, "Metod və etibar", header=None)
    method = {}
    for _, m in mt.iterrows():
        try:
            nums = _ref_rows(m[0])
        except (ValueError, TypeError):
            continue
        for n in nums:
            method[n] = {"name": str(m[1]), "range": str(m[3]), "confidence": str(m[4]), "how": str(m[5])}
    row_waste = np.zeros(len(actual))
    row_sav = np.zeros(len(actual))
    findings = []
    for i, ev in enumerate(r["events"], 1):
        rr = np.asarray(rows_map.get(ev["eid"], []), int)
        kwh = float(ev["excess_kwh"])
        w = alloc_all[rr] if len(rr) else np.array([])
        w = w / w.sum() * kwh if len(rr) and w.sum() > 0 else (np.full(len(rr), kwh / len(rr)) if len(rr) else w)
        fac, measure = factors.get(ev["daypart"], (0.7, "—"))
        row_waste[rr] += w
        row_sav[rr] += w * fac
        act = actual[rr]
        hrs = tsx.iloc[rr[w > 0]].dt.hour if len(rr) else pd.Series([], dtype=int)
        hs = sorted(set(int(h) for h in hrs))
        if hs and hs[0] == 0 and hs[-1] == 23 and len(hs) < 24:      # band crosses midnight (e.g. 23:00–04:59)
            hours = f"{min(h for h in hs if h >= 12):02d}:00–{max(h for h in hs if h < 12):02d}:59"
        else:
            hours = f"{hs[0]:02d}:00–{hs[-1]:02d}:59" if hs else "—"
        days = pd.Series(w, index=tsx.iloc[rr].dt.strftime("%Y-%m-%d").values).groupby(level=0).sum() if len(rr) else pd.Series(dtype=float)
        days = days[days > 0]
        mm = method.get(i, {})
        n = max(len(rr), 1)
        findings.append({
            "id": ev["eid"], "start": ev["start"], "end": ev["end"], "band": ev["daypart"], "kind": ev.get("kind", "period"),
            "days": int(len(days)), "hours": hours, "waste_kwh": kwh, "waste_azn": kwh * tariff,
            "savings_kwh": kwh * fac, "savings_azn": kwh * fac * tariff,
            "cause": ev["hypothesis"]["cause"], "evidence": ev["evidence_short"],
            "equipment": ev.get("category_label") or mm.get("name", "—"),
            "type": f"Etibar: {mm.get('confidence', '—')} · diapazon {mm.get('range', '—')} kVt·saat",
            "mechanism": f"{measure} (qarşısı alınan pay {fac:.0%})",
            "mean_T": float(np.nanmean(temp[rr])) if len(rr) else 0.0,
            "actual_kwh_h": float(act.sum() / n), "theoretical_kwh_h": float((act.sum() - kwh) / n),
            "rel_excess": kwh / (act.sum() - kwh) if act.sum() > kwh else 0.0,
            "daily": [{"date": d, "waste_kwh": float(v)} for d, v in days.items()],
            "wattson_overlap": [ev["eid"]],
        })
    total = float(actual.sum())
    waste = float(sum(f["waste_kwh"] for f in findings))
    sav = float(sum(f["savings_kwh"] for f in findings))
    month = tsx.dt.month.values
    base_m = {m["month"]: m for m in eng_base["monthly"]}
    monthly = []
    for mo in sorted(set(month)):
        k = month == mo
        a, wv, sv = float(actual[k].sum()), float(row_waste[k].sum()), float(row_sav[k].sum())
        b = base_m.get(int(mo), {})
        monthly.append({**b, "month": int(mo), "actual_kwh": a, "theoretical_kwh": a - wv, "minimum_kwh": a - wv,
                        "waste_kwh": wv, "savings_kwh": sv, "savings_azn": sv * tariff, "waste_pct": round(wv / a * 100, 2) if a else None})
    ind = json.loads(json.dumps(eng_base["indicators"]))
    eui = ind["annual_kwh"] / area_m2
    ind.update(area_m2=area_m2, eui_kwh_m2=eui, eui_vs_benchmark_pct=eui / ind["benchmark_elec_kwh_m2"] * 100)
    v = ind.get("ventilation") or {}
    if v:
        v["area_m2"] = area_m2
        v["area_l_s"] = v["l_s_m2"] * area_m2
        v["required_l_s"] = (v.get("people_l_s") or 0) + v["area_l_s"]
    source = f"{ENG_LABEL}: {reference_xlsx.name}"
    out = {**eng_base, "analysis_id": REF_ID, "method_version": source, "reference_label": ENG_LABEL, "reference_source": source,
           "tariff_azn_per_kwh": tariff, "findings": findings, "monthly": monthly, "indicators": ind,
           "nonwork_accounting": None, "comparison": None,
           "totals": {**eng_base["totals"], "actual_kwh": total, "theoretical_kwh": total - waste, "minimum_kwh": total - waste,
                      "waste_kwh": waste, "waste_pct": waste / total * 100, "savings_kwh": sav, "savings_pct": sav / total * 100,
                      "waste_azn": round(waste * tariff, 2), "savings_azn": round(sav * tariff, 2),
                      "candidates": len(findings), "official": len(findings), "excluded_candidates_kwh": 0.0},
           "assumptions": [{"topic": f"{n}. {m['name']}", "text": f"{m['how']} Diapazon: {m['range']} kVt·saat. Etibar: {m['confidence']}."}
                           for n, m in sorted(method.items())]
                          + [{"topic": "Tarif", "text": f"{tariff:.3f} AZN/kVt·saat"}]}
    return out


def install(template_dir: Path, runs_dir: Path) -> bool:
    """Copy the prebuilt reference run into a workspace's runs folder (idempotent)."""
    if not (template_dir / "result.json").exists():
        return False
    dst = Path(runs_dir) / REF_ID
    if not (dst / "result.json").exists():
        shutil.copytree(template_dir, dst, dirs_exist_ok=True)
    return True
