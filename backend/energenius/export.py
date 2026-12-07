"""Official findings table (exact 7 columns, <=25 rows) + supplementary sheets."""
from __future__ import annotations

import json
from pathlib import Path

import pandas as pd
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

OFFICIAL_COLUMNS = ["№", "Başlanğıc tarixi", "Son tarix", "Günün hissəsi", "Artıq istehlak, kVt·saat",
                    "Ehtimal olunan səbəb", "Sübut (qısa)"]
ALLOWED_DAYPARTS = {"gecə", "səhər tezdən", "iş saatları", "axşam", "bütün gün", "qeyri-iş günü"}


def safe_text(v):
    """Neutralise spreadsheet formula injection in exported text."""
    if isinstance(v, str) and v[:1] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + v
    return v


def official_table(result: dict, include_ids: list[str] | None = None, exclude_ids: list[str] | None = None) -> pd.DataFrame:
    evs = result["events"]
    if include_ids is not None:
        chosen = [e for e in evs if e["eid"] in set(include_ids)]
    else:
        chosen = [e for e in evs if e["selected"]]
    if exclude_ids:
        chosen = [e for e in chosen if e["eid"] not in set(exclude_ids)]
    chosen = sorted(chosen, key=lambda e: e["rank"])[:25]
    chosen = sorted(chosen, key=lambda e: (e["start"], e["end"]))
    rows = []
    for i, e in enumerate(chosen, 1):
        if e["daypart"] not in ALLOWED_DAYPARTS:
            raise ValueError(f"Qeyri-rəsmi gün hissəsi: {e['daypart']}")
        rows.append({
            "№": i,
            "Başlanğıc tarixi": e["start"],
            "Son tarix": e["end"],
            "Günün hissəsi": e["daypart"],
            "Artıq istehlak, kVt·saat": round(float(e["excess_kwh"]), 1),
            "Ehtimal olunan səbəb": safe_text(e["hypothesis"]["cause"]),
            "Sübut (qısa)": safe_text(e["evidence_short"]),
        })
    return pd.DataFrame(rows, columns=OFFICIAL_COLUMNS)


def validate_official(df: pd.DataFrame) -> list[str]:
    errs = []
    if list(df.columns) != OFFICIAL_COLUMNS:
        errs.append("Sütunlar rəsmi formata uyğun deyil.")
    if len(df) > 25:
        errs.append("25 sətirdən çox ola bilməz.")
    for _, r in df.iterrows():
        if r["Günün hissəsi"] not in ALLOWED_DAYPARTS:
            errs.append(f"Sətir {r['№']}: yanlış gün hissəsi.")
        try:
            a, b = pd.Timestamp(r["Başlanğıc tarixi"]), pd.Timestamp(r["Son tarix"])
            if b < a:
                errs.append(f"Sətir {r['№']}: son tarix başlanğıcdan əvvəldir.")
        except Exception:
            errs.append(f"Sətir {r['№']}: tarix formatı YYYY-MM-DD deyil.")
        if not str(r["Sübut (qısa)"]).strip():
            errs.append(f"Sətir {r['№']}: sübut boşdur.")
    return errs


def _style(ws, widths):
    head = PatternFill("solid", fgColor="102D42")
    for c in ws[1]:
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = head
        c.alignment = Alignment(wrap_text=True, vertical="center")
    for i, w in enumerate(widths, 1):
        ws.column_dimensions[get_column_letter(i)].width = w
    for row in ws.iter_rows(min_row=2):
        for c in row:
            c.alignment = Alignment(wrap_text=True, vertical="top")


def write_exports(result: dict, out_dir: Path, hourly: pd.DataFrame | None = None,
                  include_ids: list[str] | None = None, exclude_ids: list[str] | None = None) -> dict[str, Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    off = official_table(result, include_ids, exclude_ids)
    errs = validate_official(off)
    if errs:
        raise ValueError("; ".join(errs))
    csv_p = out_dir / "tapintilar.csv"
    off.to_csv(csv_p, index=False, encoding="utf-8-sig")
    xlsx_p = out_dir / "tapintilar.xlsx"
    evs = result["events"]
    detail = pd.DataFrame([{
        "Sübut ID": e["eid"], "Sıra": e["rank"], "Seçilib": "bəli" if e["selected"] else "xeyr", "Növ": e["kind"],
        "Başlanğıc": e["start"], "Son": e["end"], "Günün hissəsi": e["daypart"], "Saat sayı": e["hours"], "Gün sayı": e["days"],
        "Faktiki, kVt·saat": round(e["actual_kwh"], 1), "Gözlənilən, kVt·saat": round(e["expected_kwh"], 1),
        "Artıq, kVt·saat": round(e["excess_kwh"], 1), "Aşağı hədd": round(e["excess_low_kwh"], 1),
        "Yuxarı hədd": round(e["excess_high_kwh"], 1),
        "Nisbi artıq, %": round(e["rel_excess"] * 100, 1) if e["rel_excess"] is not None else "mövcud deyil",
        "z": round(e["z"], 2), "Etibar (evristik)": e["confidence"],
        "Razılaşan metodlar": f"{e['methods']['agreeing_methods']}/{e['methods']['total_methods']}",
        "Orta temp., °C": round(e["context"]["mean_temp_c"], 1),
        "Orta insan sayı": round(e["context"]["mean_occupancy"], 0) if e["context"].get("mean_occupancy") is not None else "",
        "Fərziyyə (Təsdiqlənməlidir)": safe_text(e["hypothesis"]["cause"]),
        "Tələb olunan yoxlama": safe_text(e["hypothesis"]["confirmation"]),
        "Profilaktika": safe_text(e["hypothesis"]["prevention"]),
        "Sübut": safe_text(e["evidence_short"]),
    } for e in evs])
    dq = pd.DataFrame(result["quality_issues"]) if result["quality_issues"] else pd.DataFrame([{"code": "ok", "message": "Problem aşkarlanmadı"}])
    sav_rows = []
    for sk, sc in result["savings"]["scenarios"].items():
        for it in sc["items"]:
            sav_rows.append({"Ssenari": sc["label"], "Tədbir": it["name"], "Uyğun enerji, kVt·saat": round(it["eligible_kwh"], 1),
                             "Bərpa əmsalı": round(it["recovery"], 2), "İllik qənaət, kVt·saat": round(it["annual_kwh"], 1),
                             "İllik qənaət, AZN": round(it["annual_azn"], 2) if it["annual_azn"] is not None else "Məlumat daxil edilməyib",
                             "Mənbə": it["provenance"]})
    sav = pd.DataFrame(sav_rows)
    meta = pd.DataFrame([
        ("Analiz ID", result["analysis_id"]), ("Dataset", result["dataset_name"]),
        ("Dataset barmaq izi (SHA-256/16)", result["dataset_fingerprint"]), ("Analiz vaxtı", result["created_at"]),
        ("Model versiyası", result["model_version"]), ("Dövr", f"{result['dataset_period']['start']} — {result['dataset_period']['end']}"),
        ("Ümumi istehlak, kVt·saat", round(result["kpis"]["total_kwh"], 2)),
        ("Seçilmiş tapıntı", result["kpis"]["events_selected"]), ("Namizəd hadisə", result["kpis"]["events_candidates"]),
        ("Metodologiya", "Kontaminasiyaya davamlı hibrid baza xətti (HGB + Huber + kontekstual median), gündəlik gün-hissəsi "
                         "qalıqlarının CUSUM/max-sum seqmentasiyası, rejimlərarası baza yükü qaydası, kNN müqayisə, Isolation Forest (köməkçi)."),
    ], columns=["Sahə", "Dəyər"])
    with pd.ExcelWriter(xlsx_p, engine="openpyxl") as xw:
        off.to_excel(xw, sheet_name="Tapıntılar", index=False)
        detail.to_excel(xw, sheet_name="Ətraflı sübut", index=False)
        sav.to_excel(xw, sheet_name="Qənaət fərziyyələri", index=False)
        dq.to_excel(xw, sheet_name="Məlumat keyfiyyəti", index=False)
        if result.get("equipment"):
            pd.DataFrame(result["equipment"]).to_excel(xw, sheet_name="Avadanlıq", index=False)
        meta.to_excel(xw, sheet_name="Metadata", index=False)
        _style(xw.sheets["Tapıntılar"], [5, 14, 14, 16, 18, 60, 80])
        _style(xw.sheets["Ətraflı sübut"], [20] * len(detail.columns))
        _style(xw.sheets["Qənaət fərziyyələri"], [14, 50, 18, 12, 18, 18, 26])
        _style(xw.sheets["Metadata"], [32, 100])
    (out_dir / "findings_meta.json").write_text(json.dumps({"rows": len(off)}, ensure_ascii=False), encoding="utf-8")
    return {"xlsx": xlsx_p, "csv": csv_p}
