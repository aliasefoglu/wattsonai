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


def official_table_v2(intel: dict) -> pd.DataFrame:
    """V2 official findings in exactly the same 7 hackathon columns (<= 25 rows, chronological)."""
    chosen = sorted((intel or {}).get("official_findings") or [], key=lambda e: e["rank"])[:25]
    chosen = sorted(chosen, key=lambda e: (e["start"], e["end"]))
    rows = []
    for i, e in enumerate(chosen, 1):
        if e["daypart"] not in ALLOWED_DAYPARTS:
            raise ValueError(f"Qeyri-rəsmi gün hissəsi: {e['daypart']}")
        rows.append({"№": i, "Başlanğıc tarixi": e["start"], "Son tarix": e["end"], "Günün hissəsi": e["daypart"],
                     "Artıq istehlak, kVt·saat": round(float(e["excess_kwh"]), 1),
                     "Ehtimal olunan səbəb": safe_text(e["cause"]["text"]), "Sübut (qısa)": safe_text(e["evidence_short"])})
    return pd.DataFrame(rows, columns=OFFICIAL_COLUMNS)


def _v2_sheets(intel: dict) -> dict[str, pd.DataFrame]:
    if not intel or intel.get("status") != "ok":
        return {}
    det = []
    for e in sorted(intel["official_findings"], key=lambda e: e["rank"]):
        ev, cf = e["evidence"], e["confidence"]
        nat = ev.get("natural_experiment") or {}
        cd = ev.get("causal_detection") or {}
        sv = ev.get("savings") or {}
        det.append({
            "Tapıntı ID": e["fid"], "Sıra": e["rank"], "Detektor": "Təkrarlanan israf" if e["detector"] == "recurring" else "Müvəqqəti anomaliya",
            "Kateqoriya": e["category_label"], "Hadisə başlanğıcı": e["start"], "Hadisə sonu": e["end"],
            "Enerji ayrılan dövr": f"{e.get('allocation_range', {}).get('start', '')} — {e.get('allocation_range', {}).get('end', '')}",
            "Günün hissəsi": e["daypart"], "Gün sayı": e["days"], "Saat sayı": e["hours"],
            "Faktiki, kVt·saat": round(e["actual_kwh"], 1), "Müqayisə yükü, kVt·saat": round(e["comparison_kwh"], 1),
            "Müqayisə bazası": e["comparison_basis"], "Xam artıq, kVt·saat": round(e["raw_excess_kwh"], 1),
            "Rəsmi artıq (ledger), kVt·saat": round(e["excess_kwh"], 1),
            "Maliyyə təsiri, AZN": round(e["money_waste_azn"], 2) if e.get("money_waste_azn") is not None else "",
            "Səs-küyə nisbət": round(e["snr"], 2) if e.get("snr") is not None else "",
            "Plasebo p": round(e["placebo_p"], 4) if e.get("placebo_p") is not None else "tətbiq edilmir",
            "Etibar": cf["level"], "Etibarın səbəbi": safe_text(" ".join(cf["reasons"])),
            "Təbii eksperiment": (f"{nat['n_matched']} gün, median fərq {nat['median_difference_kwh']:.1f} kVt·saat/gün"
                                  if nat.get("available") else nat.get("note", "")),
            "Kauzal aşkarlama": (f"{cd['detected_on']} ({cd['lag_days']} gün sonra)" if cd.get("detected") else
                                 ("aşkarlanmadı" if cd else "tətbiq edilmir")),
            "Qarşısı alına bilən, kVt·saat": round(sv.get("preventable_kwh", 0.0), 1),
            "Ehtimal olunan səbəb": safe_text(e["cause"]["text"]), "Tələb olunan yoxlama": safe_text(e["cause"]["confirmation"]),
            "3D simulyasiya anı": (e.get("replay") or {}).get("at", ""),
        })
    expl = pd.DataFrame([{
        "Tarix": x["date"], "Gün hissəsi": x["daypart"], "Saat": x["hours"], "Faktiki, kVt·saat": round(x["actual_kwh"], 1),
        "Tipik doluluqla gözlənilən": round(x["expected_typical_occupancy_kwh"], 1),
        "Faktiki doluluqla gözlənilən": round(x["expected_with_occupancy_kwh"], 1),
        "Orta insan sayı": round(x["mean_occupancy"]), "İzah olunan artım, kVt·saat": round(x["explained_kwh"], 1),
        "İzah olunmayan qalıq, kVt·saat": round(x["unexplained_kwh"], 1), "Səbəb": x["reason"], "Etibar": x["confidence"],
    } for x in intel["explained_increases"]["items"]]) if intel["explained_increases"]["items"] else pd.DataFrame([{"Qeyd": "Səbəbi olan artım tapılmadı"}])
    sv = intel["savings"]
    sc_rows = []
    for k, sc in sv["scenarios"].items():
        sc_rows.append({"Ssenari": sc["label"], "İcra faizi": f"{sc['implementation_rate']:.0%}",
                        "Uyğun israf, kVt·saat": round(sc["eligible_waste_kwh"], 1),
                        "Qarşısı alına bilən, kVt·saat": round(sc["preventable_kwh"], 1),
                        "Enerji qənaəti, kVt·saat": round(sc["energy_saving_kwh"], 1),
                        "Maliyyə qənaəti, AZN": round(sc["money_saving_azn"], 2) if sc["money_saving_azn"] is not None else "Tarif yoxdur",
                        "Tarif, AZN/kVt·saat": sv["tariff_azn_per_kwh"] if sv["tariff_azn_per_kwh"] is not None else ""})
    monthly = pd.DataFrame([{"Ay": m["label"], "Faktiki, kVt·saat": round(m["actual_kwh"], 1), "Baza xətti, kVt·saat": round(m["baseline_kwh"], 1),
                             "Təkrarlanan israf": round(m["recurring_kwh"], 1), "Müvəqqəti anomaliya": round(m["temporary_kwh"], 1),
                             "Rəsmi cəm": round(m["official_kwh"], 1)} for m in intel["monthly"]])
    prof = pd.DataFrame([{"Parametr": k, "Dəyər": safe_text(str(v["value"]) if not isinstance(v["value"], list) else f"{len(v['value'])} gün"),
                          "Mənbə": v["source"], "Qeyd": v["note"]} for k, v in intel["building_profile"]["parameters"].items()])
    comp = intel.get("comparison_v1") or {}
    cmp_df = pd.DataFrame([{"V1 ID": r["v1_eid"], "Başlanğıc": r["start"], "Son": r["end"], "Gün hissəsi": r["daypart"],
                            "V1, kVt·saat": round(r["v1_excess_kwh"], 1), "V2 ID": ", ".join(r["v2_fid"]),
                            "V2, kVt·saat": round(r["v2_excess_kwh"], 1), "Status": r["status"]} for r in comp.get("rows", [])])
    if not intel.get("authoritative"):
        return {"V2 Tapıntılar": official_table_v2(intel), "V2 Ətraflı sübut": pd.DataFrame(det), "V2 Səbəbi olan artımlar": expl,
                "V2 Qənaət ssenariləri": pd.DataFrame(sc_rows), "V2 Aylıq (ledger)": monthly, "V2 Bina profili": prof,
                "V1–V2 müqayisə": cmp_df}
    # Wattson Audit (authoritative): the same objects under audit names, plus categories, extra checks and equipment
    total = (intel.get("totals") or {}).get("total_consumption_kwh") or 0
    cats = pd.DataFrame([{"Kateqoriya": k, "Artıq istehlak, kVt·saat": round(v, 1),
                          "Ümumi istehlakdan payı, %": round(v / total * 100, 3) if total else ""}
                         for k, v in (intel["totals"].get("by_category") or {}).items()]
                        + [{"Kateqoriya": "Cəmi", "Artıq istehlak, kVt·saat": round(intel["totals"]["official_kwh"], 1),
                            "Ümumi istehlakdan payı, %": round(intel["totals"]["official_kwh"] / total * 100, 3) if total else ""}])
    extra = pd.DataFrame([{"Həftə": x["period"], "Günün hissəsi": x["daypart"], "Kənarlaşma, %": round(x["deviation"] * 100, 1),
                           "z": round(x["z"], 2), "Temperatur, °C": round(x["temp_c"], 1), "Qərar": x["decision"], "İzah": safe_text(x["text"])}
                          for x in intel.get("additional_candidates") or []]) if intel.get("additional_candidates") else         pd.DataFrame([{"Qeyd": "Əlavə araşdırılmalı dövr yoxdur"}])
    sheets = {"Audit Tapıntılar": official_table_v2(intel), "Audit Kateqoriyalar": cats, "Audit Ətraflı sübut": pd.DataFrame(det),
              "Səbəbi olan artımlar": expl, "Əlavə araşdırılmalı": extra, "Audit Qənaət ssenariləri": pd.DataFrame(sc_rows),
              "Audit Aylıq (ledger)": monthly, "Bina profili": prof}
    eq = intel.get("equipment_crosscheck")
    if eq:
        sheets["Avadanlıq yoxlaması"] = pd.DataFrame([{
            "Qrup": g["group"], "İllik, kVt·saat": round(g["annual_kwh"], 1), "Pay, %": round(g["share_pct"], 2) if g["share_pct"] is not None else "",
            "kVt·saat/m²": round(g["kwh_per_m2"], 2) if g["kwh_per_m2"] is not None else "",
            "Aid edilən tapıntılar, kVt·saat": round(g["related_findings_kwh"], 1), "Qeyd": safe_text(g["note"])} for g in eq["groups"]])
    if not cmp_df.empty:
        sheets["V1–Audit müqayisə"] = cmp_df.rename(columns={"V2 ID": "Audit ID", "V2, kVt·saat": "Audit, kVt·saat"})
    return sheets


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
        *([("Rejim", result["reference_demo"]["note"]), ("Referans demo mənbəyi", result["reference_demo"].get("source", ""))]
          if result.get("reference_demo") else []),
        ("Analiz ID", result["analysis_id"]), ("Dataset", result["dataset_name"]),
        ("Dataset barmaq izi (SHA-256/16)", result["dataset_fingerprint"]), ("Analiz vaxtı", result["created_at"]),
        ("Model versiyası", result["model_version"]), ("Dövr", f"{result['dataset_period']['start']} — {result['dataset_period']['end']}"),
        ("Ümumi istehlak, kVt·saat", round(result["kpis"]["total_kwh"], 2)),
        ("Seçilmiş tapıntı", result["kpis"]["events_selected"]), ("Namizəd hadisə", result["kpis"]["events_candidates"]),
        *([("Referans göstəricisi (yalnız müqayisə)", f"{result['reference_benchmark']['total_kwh']:,} kVt·saat, "
            f"{result['reference_benchmark']['findings']} tapıntı; model: {result['reference_benchmark']['model_kwh']:,.0f} kVt·saat "
            f"({result['reference_benchmark']['model_share_of_reference_pct']:.1f}%)")] if result.get("reference_benchmark") else []),
        ("Analiz mühərriki", (result.get("intelligence") or {}).get("engine_version", "—") + " — "
         + ("rəsmi (bütün vərəqlər bu nəticədəndir; V1 ehtiyat/müqayisə)" if (result.get("intelligence") or {}).get("authoritative") else
            {"ok": "işləyib (V1 ilə yanaşı, ayrıca vərəqlər)", "error": "xəta", "disabled": "söndürülüb"}.get(
                (result.get("intelligence") or {}).get("status", ""), "mövcud deyil"))),
        ("Metodologiya", ("Wattson Audit: iş günü profilindən aktiv saatlar, eyni günün boş bina səviyyəsi, nəzarət günlərindən insan payı "
                          "(təbii eksperiment), eyni temperaturda təsdiqlənmiş baza yükü pilləsi, qeyri-iş günü/bayram nəzarət müqayisəsi, "
                          "eyni saat ±2 °C həftəlik müqayisə, vahid saatlıq enerji bölgüsü (ikiqat hesablama yoxdur). V1 (ML baza xətti) ehtiyatdır.")
         if (result.get("intelligence") or {}).get("authoritative") else
         "Kontaminasiyaya davamlı hibrid baza xətti (HGB + Huber + kontekstual median), gündəlik gün-hissəsi "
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
        for name, df in _v2_sheets(result.get("intelligence")).items():
            if name == "V2 Tapıntılar" and validate_official(df):
                raise ValueError("; ".join(validate_official(df)))
            df.to_excel(xw, sheet_name=name[:31], index=False)
            _style(xw.sheets[name[:31]], [16] * max(len(df.columns), 1))
        _style(xw.sheets["Tapıntılar"], [5, 14, 14, 16, 18, 60, 80])
        _style(xw.sheets["Ətraflı sübut"], [20] * len(detail.columns))
        _style(xw.sheets["Qənaət fərziyyələri"], [14, 50, 18, 12, 18, 18, 26])
        _style(xw.sheets["Metadata"], [32, 100])
    (out_dir / "findings_meta.json").write_text(json.dumps({"rows": len(off)}, ensure_ascii=False), encoding="utf-8")
    return {"xlsx": xlsx_p, "csv": csv_p}
