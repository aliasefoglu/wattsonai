"""End-to-end analysis orchestration with real stage reporting."""
from __future__ import annotations

import json
import os
import platform
import time
import uuid
from dataclasses import asdict
from datetime import datetime
from pathlib import Path
from typing import Any, Callable

import numpy as np
import pandas as pd
import sklearn

from .baseline import contamination_mask, fit_all
from .audit.config import ENGINE_VERSION as AUDIT_VERSION
from .config import MODEL_VERSION, OUTPUT_DIR, V1_MODEL_VERSION, BuildingConfig, DetectionConfig
from .detect import detect
from .features import DAYPART_HOURS, MONTHS_AZ, build_features
from .forecast import forecast_from_frame, forecast_summary
from .ingest import IngestResult, ingest, read_equipment
from .preprocess import clean
from .savings import SavingsSettings, compute_savings

STAGES = [
    ("validate", "Faylın yoxlanılması"),
    ("schema", "Sxemin aşkarlanması"),
    ("clean", "Məlumatların təmizlənməsi"),
    ("features", "Əlamətlərin yaradılması"),
    ("baseline", "Baza xəttinin öyrədilməsi"),
    ("scoring", "Anomaliya qiymətləndirməsi"),
    ("events", "Hadisələrin birləşdirilməsi"),
    ("savings", "Qənaətin hesablanması"),
    ("intelligence", "Wattson Audit: cədvəl, baza yükü pilləsi, təbii eksperimentlər, enerji bölgüsü"),
    ("forecast", "Proqnoz modelinin qurulması"),
    ("evidence", "Sübutların hazırlanması"),
    ("report", "Hesabatın hazırlanması"),
]

Progress = Callable[[str, str, dict | None], None]

# The baseline learns hour-of-day x weekday/weekend behaviour and is cross-validated on contiguous time blocks:
# with fewer than four weeks of measured hours every weekday appears too rarely for a reliable "normal".
MIN_DAYS = int(os.environ.get("ENERGENIUS_MIN_DAYS", "28"))
MIN_VALID_HOURS = MIN_DAYS * 24 * 3 // 4   # at least 75 % of those hours actually measured


class InsufficientData(ValueError):
    """The dataset is valid but too short to fit a reliable baseline; no results are produced."""


def _noop(stage: str, status: str, info: dict | None = None) -> None:
    pass


def _jsonable(o: Any):
    if isinstance(o, dict):
        return {str(k): _jsonable(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_jsonable(v) for v in o]
    if isinstance(o, (np.integer,)):
        return int(o)
    if isinstance(o, (np.floating, float)):
        v = float(o)
        return None if (np.isnan(v) or np.isinf(v)) else v
    if isinstance(o, (np.bool_,)):
        return bool(o)
    if isinstance(o, (pd.Timestamp, datetime)):
        return o.isoformat()
    return o


def _benchmark(fingerprint: str, events: list[dict]) -> dict | None:
    from .benchmark import benchmark_for
    sel = [e for e in events if e["selected"]]
    return benchmark_for(fingerprint, float(sum(e["excess_kwh"] for e in sel)), len(sel))


def _run_audit(f, bcfg, ing, tariff, v1_events, v1_expected, equip) -> dict | None:
    """Wattson Audit Engine: the authoritative analysis. Returns None when disabled (WATTSON_ENGINE=v1) or when it fails,
    in which case the V1 result (ML baseline) is used unchanged as the fallback."""
    if os.environ.get("WATTSON_ENGINE", "audit").lower() == "v1":
        return None
    from .audit import run_audit
    try:
        out = run_audit(f, bcfg, ing.fingerprint, tariff, v1_events=v1_events, v1_expected=v1_expected, meta=ing.metadata)
    except Exception as e:  # noqa: BLE001 - never fail the analysis; fall back to V1 and say so
        return {"error": f"Audit mühərriki işləmədi: {type(e).__name__}: {e}"}
    if equip:
        from .audit.equipment import crosscheck
        out["intel"]["equipment_crosscheck"] = crosscheck(equip, out["intel"], bcfg, ing.metadata)
    return out


def _run_v2(f, clean_mask, bases, det, bcfg, dcfg, ing, tariff, v1_events) -> tuple[dict, pd.DataFrame | None]:
    """Wattson Intelligence V2 runs next to V1 on the same baseline. V1 results are never changed by it, and a
    V2 failure never fails the analysis (it is reported in the result instead). WATTSON_V2=0 disables it."""
    from .intelligence import ENGINE_VERSION, run_intelligence
    if os.environ.get("WATTSON_V2", "0") == "0":
        return {"status": "disabled", "engine_version": ENGINE_VERSION}, None
    try:
        return run_intelligence(f, clean_mask, bases, det, bcfg, dcfg, ing.fingerprint, ing.metadata, tariff, v1_events=v1_events)
    except Exception as e:  # noqa: BLE001
        return {"status": "error", "engine_version": ENGINE_VERSION, "reason": f"V2 mühərriki işləmədi: {type(e).__name__}: {e}"}, None


def run_analysis(data: bytes, filename: str, bcfg: BuildingConfig | None = None, dcfg: DetectionConfig | None = None,
                 equipment: tuple[bytes, str] | None = None, savings_settings: SavingsSettings | None = None,
                 manual_mapping: dict[str, str] | None = None, header_row: int | None = None,
                 progress: Progress = _noop, out_dir: Path | None = None, dataset_id: str | None = None,
                 building: str | None = None) -> dict:
    bcfg = bcfg or BuildingConfig()
    dcfg = dcfg or DetectionConfig()
    savings_settings = savings_settings or SavingsSettings()
    timings: dict[str, float] = {}
    t0 = time.perf_counter()

    def stage(name):
        progress(name, "running", None)
        return time.perf_counter()

    def done(name, ts, info=None):
        timings[name] = round(time.perf_counter() - ts, 3)
        progress(name, "done", info)

    s = stage("validate")
    if len(data) == 0:
        raise ValueError("Fayl boşdur.")
    done("validate", s, {"bytes": len(data)})

    s = stage("schema")
    ing: IngestResult = ingest(data, filename, manual_mapping=manual_mapping, header_row=header_row, building=building)
    done("schema", s, {"mapping": ing.mapping, "header_row": ing.header_row})

    s = stage("clean")
    cr = clean(ing, bcfg)
    days, valid_h = int(cr.summary.get("days") or 0), int(cr.summary.get("valid_energy_rows") or 0)
    if days < MIN_DAYS or valid_h < MIN_VALID_HOURS:
        raise InsufficientData(
            f"Etibarlı analiz üçün məlumat azdır: {days} gün, {valid_h} ölçülmüş saat. "
            f"Ən azı {MIN_DAYS} günlük saatlıq məlumat ({MIN_VALID_HOURS} ölçülmüş saat) lazımdır — nəticə uydurulmur.")
    done("clean", s, cr.summary)

    s = stage("features")
    f = build_features(cr.frame, bcfg)
    done("features", s, {"rows": len(f)})

    s = stage("baseline")
    clean_mask, contam_log = contamination_mask(f, dcfg)
    bases = fit_all(f, dcfg, clean_mask)
    done("baseline", s, {"excluded_rows": int((~clean_mask & f.valid_energy.astype(bool)).sum())})

    s = stage("scoring")
    det = detect(f, bases, clean_mask, dcfg, bcfg, ing.fingerprint)
    done("scoring", s, {"candidates": len(det["events"])})

    s = stage("events")
    events = [e.public() for e in det["events"]]
    event_rows = {e.eid: e.row_index for e in det["events"]}
    done("events", s, {"selected": sum(1 for e in events if e["selected"])})

    s = stage("savings")
    equip = None
    if equipment is not None:
        eq = read_equipment(*equipment)
        equip = eq.to_dict(orient="records")
        lighting = [r for r in equip if "işıq" in r["group"].lower() or "isiq" in r["group"].lower()]
        if lighting:
            savings_settings = savings_settings.model_copy(update={"occupancy_lighting_share": lighting[0]["kwh"] / eq.kwh.sum()})
    sav = compute_savings(events, f, det["expected"], savings_settings, event_rows, equip)
    done("savings", s, {"detected_excess_kwh": sav["detected_excess_kwh"]})

    s = stage("intelligence")
    expected = det["expected"]
    engine = "v1"
    v1_block = None
    audit = _run_audit(f, bcfg, ing, savings_settings.tariff_azn_per_kwh, events, det["expected"], equip)
    if audit and "error" not in audit:
        v1_sel = [e for e in events if e["selected"]]
        v1_block = {"model_version": V1_MODEL_VERSION, "events": events, "savings": sav,
                    "excess_kwh": float(sum(e["excess_kwh"] for e in v1_sel)), "selected": len(v1_sel),
                    "role": "Ehtiyat (fallback) və müqayisə: ML baza xətti modeli"}
        events, event_rows, expected, sav = audit["events"], audit["event_rows"], audit["expected"], audit["savings"]
        intel, ledger = audit["intel"], audit["ledger"]
        engine = "audit"
    else:
        intel, ledger = _run_v2(f, clean_mask, bases, det, bcfg, dcfg, ing, savings_settings.tariff_azn_per_kwh, events)
        if audit and "error" in audit:
            intel = {**intel, "audit_error": audit["error"]}
    done("intelligence", s, {"engine": engine, "official": sum(1 for e in events if e["selected"])})

    s = stage("forecast")
    try:
        fc = forecast_from_frame(f)
    except Exception as e:  # noqa: BLE001 - a forecast problem must never fail the anomaly analysis
        fc = {"status": "error", "reason": f"Proqnoz qurula bilmədi: {type(e).__name__}"}
    done("forecast", s, {"status": fc.get("status")})

    s = stage("evidence")
    resid = f.energy_kwh - expected
    ev_flag = np.full(len(f), "", dtype=object)
    for e in sorted(events, key=lambda e: -e["rank"]):
        ev_flag[event_rows.get(e["eid"], [])] = e["eid"]
    ts_out = {
        "ts": f.ts.dt.strftime("%Y-%m-%dT%H:%M").tolist(),
        "actual": f.energy_kwh.round(3).tolist(),
        "expected": expected.round(3).tolist(),
        "expected_model": det["expected_model"].round(3).tolist(),
        "lower": (expected - 1.96 * bases["hgb"].scale).clip(lower=0).round(3).tolist(),
        "upper": (expected + 1.96 * bases["hgb"].scale).round(3).tolist(),
        "temperature": f.temperature.round(2).tolist(),
        "occupancy": f.occupancy.round(0).tolist() if f.has_occupancy.any() else None,
        "workday": f.part_is_workday.astype(int).tolist(),
        "daypart": f.official_part.tolist(),
        "event": ev_flag.tolist(),
        "iso": det["iso"].round(3).tolist(),
        "train": clean_mask.astype(int).tolist(),
    }
    done("evidence", s)

    s = stage("report")
    valid = f[f.valid_energy.astype(bool)]
    monthly = valid.groupby(valid.ts.dt.to_period("M")).agg(actual=("energy_kwh", "sum")).reset_index()
    monthly_exp = expected[f.valid_energy.astype(bool)].groupby(valid.ts.dt.to_period("M")).sum()
    monthly["expected"] = monthly_exp.values
    monthly["label"] = [f"{MONTHS_AZ[p.month - 1]} {p.year}" for p in monthly.ts]
    monthly["period"] = monthly.ts.astype(str)
    monthly = monthly.drop(columns="ts")
    sel = [e for e in events if e["selected"]]
    total = float(valid.energy_kwh.sum())
    exp_total = float(expected[f.valid_energy.astype(bool)].sum())
    analysis_id = datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + uuid.uuid4().hex[:6]
    from .validation import baseline_cv
    cv = baseline_cv(f, clean_mask, dcfg)
    result = {
        "analysis_id": analysis_id,
        "dataset_id": dataset_id,
        "dataset_name": filename,
        "dataset_fingerprint": ing.fingerprint,
        "created_at": datetime.now().isoformat(timespec="seconds"),
        "model_version": AUDIT_VERSION if engine == "audit" else V1_MODEL_VERSION,
        "engine": engine,
        "software": {"python": platform.python_version(), "pandas": pd.__version__, "numpy": np.__version__,
                     "scikit_learn": sklearn.__version__},
        "model_parameters": dcfg.model_dump(),
        "building_configuration": bcfg.model_dump(),
        "dataset_period": {"start": cr.summary["start"], "end": cr.summary["end"]},
        "schema": {"mapping": ing.mapping, "confidence": ing.mapping_confidence, "header_row": ing.header_row,
                   "source_columns": ing.source_columns, "metadata": ing.metadata, "file_kind": ing.file_kind,
                   "sheet": ing.sheet, "warnings": ing.warnings},
        "building_id": ing.building,
        "dataset_buildings": ing.buildings,
        "preprocessing_summary": cr.summary,
        "quality_issues": [asdict(i) for i in cr.issues],
        "transformations": cr.transformations,
        "kpis": {
            "total_kwh": total, "expected_kwh": exp_total,
            "excess_kwh": sav["detected_excess_kwh"],
            "waste_share": sav["detected_excess_kwh"] / total if total else None,
            "events_selected": len(sel), "events_candidates": len(events),
            "high_confidence": sum(1 for e in sel if e["confidence"] >= 0.85),
            "annual_savings_kwh_base": sav["scenarios"]["base"]["total_annual_kwh"],
            "annual_savings_azn_base": sav["scenarios"]["base"]["total_annual_azn"],
        },
        "monthly": monthly.to_dict(orient="records"),
        "events": events,
        "savings": sav,
        "equipment": equip,
        "forecast": forecast_summary(fc),
        "equipment_check": ({"equipment_total_kwh": float(sum(r["kwh"] for r in equip)), "hourly_total_kwh": total,
                             "difference_pct": (float(sum(r["kwh"] for r in equip)) - total) / total * 100 if total else None}
                            if equip else None),
        "baselines": {k: {"name": b.name, "iterations": b.iterations, "train_rows": int(b.train_mask.sum())} for k, b in bases.items()},
        "contamination_log": contam_log,
        "series_info": det["series_info"],
        "validation_metadata": {"baseline_cv": cv},
        "intelligence": intel,
        "reference_benchmark": _benchmark(ing.fingerprint, events),
        "v1": v1_block,
        "timings_s": timings,
        "limitations": [
            "Ölçmələr bina səviyyəsində ümumi sayğacdandır; tapıntını konkret avadanlığa və ya mərtəbəyə aid etmək mümkün deyil.",
            "Səbəblər mühəndis fərziyyəsidir və sahədə yoxlanılmalıdır (Təsdiqlənməlidir).",
            "Daxili temperatur, avadanlıq cədvəlləri və otaq sahələri ölçülməyib — rəqəmsal əkizdə simulyasiya olunur.",
            "Etibar göstəricisi evristik birləşmədir, düzgünlük ehtimalı deyil.",
            ("İl boyu təkrarlanan israf ML baza xəttinin 'normal' kimi öyrənə biləcəyi davranışdır; Audit mühərriki onu boş bina səviyyəsi, "
             "insan payı və israfın olmadığı nəzarət günləri (təbii eksperiment) ilə ayrıca ölçür.") if engine == "audit" else
            "Baza xətti 'normal' istehlakı tarixi məlumatdan öyrənir; il boyu davam edən sistematik israf yalnız rejimlərarası müqayisə ilə aşkarlana bilər.",
        ],
    }
    result["timings_s"]["total"] = round(time.perf_counter() - t0, 3)
    result = _jsonable(result)
    out_dir = out_dir or (OUTPUT_DIR / "runs" / analysis_id)
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "result.json").write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
    (out_dir / "timeseries.json").write_text(json.dumps(_jsonable(ts_out)), encoding="utf-8")
    (out_dir / "forecast.json").write_text(json.dumps(_jsonable(fc), ensure_ascii=False), encoding="utf-8")
    (out_dir / "event_rows.json").write_text(json.dumps(_jsonable(event_rows)), encoding="utf-8")
    f_out = f[["ts", "energy_kwh", "temperature", "occupancy", "is_workday", "official_part", "is_gap", "temp_imputed", "occ_imputed"]].copy()
    f_out["expected_kwh"] = expected
    f_out["residual_kwh"] = resid
    f_out["event_id"] = ev_flag
    f_out.to_csv(out_dir / "cleaned_with_baseline.csv", index=False, encoding="utf-8-sig")
    if ledger is not None:
        ledger.to_csv(out_dir / ("ledger.csv" if engine == "audit" else "ledger_v2.csv"), index=False, encoding="utf-8-sig")
    from .export import write_exports
    write_exports(result, out_dir, f_out)
    done("report", s)
    result["timings_s"]["total"] = round(time.perf_counter() - t0, 3)
    (out_dir / "result.json").write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
    result["_dir"] = str(out_dir)
    return result
