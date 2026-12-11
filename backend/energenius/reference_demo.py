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


def install(template_dir: Path, runs_dir: Path) -> bool:
    """Copy the prebuilt reference run into a workspace's runs folder (idempotent)."""
    if not (template_dir / "result.json").exists():
        return False
    dst = Path(runs_dir) / REF_ID
    if not (dst / "result.json").exists():
        shutil.copytree(template_dir, dst, dirs_exist_ok=True)
    return True
