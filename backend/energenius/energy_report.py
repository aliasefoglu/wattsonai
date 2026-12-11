"""Official annual energy-efficiency report (Cabinet of Ministers decision No. 258, 1 Aug 2023).

Fills the official form (converted once from the published .doc to .docx with Microsoft Word) from:
  * the active analysis result (actual hourly dataset, equipment inventory, model-estimated savings potential), and
  * facts entered and confirmed by the user (legal entity, meters, audit, energy manager, ...).

Nothing is invented: a value without a source stays blank and is listed as "needs input". Estimated savings are written
only to the "target" (hədəf) columns; "result" (nəticə) columns stay blank (no post-intervention measurement).
No CO2 figure without a user-confirmed emission factor. Signatures stay blank. No LLM is involved.
"""
from __future__ import annotations

import re
from datetime import datetime
from pathlib import Path

SRC_DATASET = "Faktiki dataset"
SRC_EQUIP = "Avadanlıq inventarı"
SRC_USER = "İstifadəçi tərəfindən təsdiqlənmiş məlumat"
SRC_MODEL = "Model tərəfindən qiymətləndirilmiş qənaət potensialı"
SRC_REF = "Referans analizi üzrə qənaət potensialı (hədəf)"
SRC_CONFIG = "Bina konfiqurasiyası"

YESNO = ("yes", "no")
METER_COLS = {"remote": 2, "transmit": 3, "memory": 4, "mechanical": 5, "none": 6}
METER_LABEL = {"remote": "ağıllı sayğac — məsafədən oxunan", "transmit": "ağıllı sayğac — məlumatları ötürən",
               "memory": "ağıllı sayğac — yaddaşlı", "mechanical": "mexaniki sayğac", "none": "sayğacsız"}
ACTIVITY = {"10": "Enerjinin istehsalı", "11": "Enerjinin saxlanması", "12": "Enerjinin ötürülməsi", "13": "Enerjinin nəqli",
            "14": "Enerjinin paylanması və satışı", "15": "Enerji menecmenti sistemi tətbiq edən məcburi enerji auditi subyekti",
            "16": "Enerji idarəçisi (meneceri) təyin etmək öhdəliyi olan subyekt"}
TEXT_FIELDS = {
    "legal_name": 200, "legal_address": 300, "voen": 20, "head_name": 120, "responsible_name": 120, "responsible_contact": 160,
    "building_address": 300, "commissioning_date": 40, "building_class": 20, "heat_supply": 5, "gas_supply": 5,
    "electricity_meter": 12, "ems_status": 3, "ems_cert_year": 10, "ems_results": 600, "manager_status": 3, "manager_date": 40,
    "manager_name": 120, "audit_status": 3, "audit_year": 10, "audit_contract": 200, "audit_org": 200, "audit_savings": 120,
    "audit_actual_savings": 120, "audit_actual_value": 120, "audit_measures": 1000, "service_status": 3, "service_contract": 200,
    "service_org": 200, "service_guaranteed": 120, "service_actual": 120, "service_value": 120, "service_measures": 1000,
    "incentive_status": 3, "incentive_type": 300, "incentive_goal": 300, "incentive_result": 300, "incentive_work": 600,
    "obligation_status": 3, "obligations": 1000, "renewables_status": 3, "measures_start_date": 40,
}
NUM_FIELDS = {"prev_year_kwh": (0, 1e10), "area_m2": (1, 1e7), "emission_factor_kg_per_kwh": (0, 3),
              "gas_m3": (0, 1e10), "prev_gas_m3": (0, 1e10)}
BOOL_FIELDS = {"confirm_code_16"}


def clean_inputs(raw: dict) -> dict:
    out: dict = {}
    for k, n in TEXT_FIELDS.items():
        v = raw.get(k)
        if isinstance(v, str) and v.strip():
            out[k] = v.strip()[:n]
    for k, (lo, hi) in NUM_FIELDS.items():
        v = raw.get(k)
        try:
            if v not in (None, ""):
                x = float(str(v).replace(" ", "").replace(",", "."))
                if lo <= x <= hi:
                    out[k] = x
        except ValueError:
            pass
    for k in BOOL_FIELDS:
        if raw.get(k) is True:
            out[k] = True
    acts = raw.get("activity_codes")
    if isinstance(acts, list):
        out["activity_codes"] = sorted({str(a) for a in acts if str(a) in ACTIVITY})
    return out


def az(x: float, d: int = 0) -> str:
    s = f"{x:,.{d}f}".replace(",", " ").replace(".", ",")
    return s


def _lines(s: str | None) -> list[str]:
    return [x.strip(" -•\t") for x in re.split(r"[\n;]+", s or "") if x.strip(" -•\t")]


def _purpose(group: str) -> str:
    g = group.replace("İ", "i").replace("I", "ı").lower()
    for keys, label in ((("server",), "Server otağının soyudulması"), (("çiller", "vrf", "soyutma"), "Soyutma"),
                        (("ahu", "vav", "ventil"), "Ventilyasiya"), (("isitmə", "qazan", "qızdırıcı"), "İsitmə"),
                        (("işıq",), "İşıqlandırma, liftlər, İT"), (("lift",), "Liftlər"), (("it ",), "İT avadanlıqları")):
        if any(k in g for k in keys):
            return label
    return ""


def build_model(result: dict, inputs: dict) -> dict:
    """All cells of the form with value + source (+ what is missing). Numbers come only from the result or the user."""
    inp = clean_inputs(inputs or {})
    bc = result.get("building_configuration") or {}
    k = result.get("kpis") or {}
    per = result.get("dataset_period") or {}
    year = str(per.get("start") or result.get("created_at") or "")[:4]
    is_ref = bool(result.get("reference_demo"))
    total = float(k.get("total_kwh") or 0)
    area = inp.get("area_m2") or bc.get("gross_area_m2")
    area_src = SRC_USER if inp.get("area_m2") else SRC_CONFIG
    cells: list[dict] = []
    missing: list[dict] = []

    def put(code, col, value, source, section, label):
        cells.append({"code": str(code), "col": col, "value": value, "source": source, "section": section, "label": label})

    def need(section, label, field):
        missing.append({"section": section, "label": label, "field": field})

    def user(code, col, field, section, label, required=True):
        if inp.get(field) not in (None, ""):
            v = inp[field]
            put(code, col, az(v, 0) if isinstance(v, float) else v, SRC_USER, section, label)
        elif required:
            need(section, label, field)

    def tick(code_yes, code_no, field, section, label):
        v = inp.get(field)
        if v in YESNO:
            put(code_yes if v == "yes" else code_no, 2, "☒", SRC_USER, section, label)
            return v
        need(section, label, field)
        return None

    # header
    if year:
        put("HEADER", 0, year, SRC_DATASET, "Başlıq", "Hesabat dövrü (il)")
    if inp.get("legal_name"):
        put("HEADER", 0, inp["legal_name"], SRC_USER, "Başlıq", "Nəzarət subyektinin adı")
    else:
        need("Başlıq", "Nəzarət subyektinin hüquqi adı", "legal_name")
    for f, lab in (("voen", "VÖEN"), ("legal_address", "Hüquqi ünvan"), ("head_name", "Rəhbərin S.A.A."), ("responsible_name", "Məsul şəxs")):
        if not inp.get(f):
            need("Başlıq", lab, f)
        elif f in ("voen", "legal_address"):
            put("HEADER", 0, inp[f], SRC_USER, "Başlıq", lab)
    # 1. activity
    for c in inp.get("activity_codes", []):
        if c == "16" and not inp.get("confirm_code_16"):
            continue
        put(c, 2, "☒", SRC_USER, "1", ACTIVITY[c])
    if not inp.get("confirm_code_16"):
        need("1", "16-cı sətrin (enerji idarəçisi təyin etmək öhdəliyi) uyğunluğunun təsdiqi", "confirm_code_16")
    elif "16" not in inp.get("activity_codes", []):
        put("16", 2, "☒", SRC_USER, "1", ACTIVITY["16"])
    # 2. production/transmission indicators: only for energy companies -> never filled for a consumer building
    # 3. annual consumption
    if total > 0:
        put("67", 6, az(total, 0), SRC_DATASET, "3", f"Elektrik enerjisi, kVt·saat — {year} faktiki")
    if inp.get("prev_year_kwh") is not None:
        put("67", 4, az(inp["prev_year_kwh"], 0), SRC_USER, "3", "Elektrik enerjisi, əvvəlki il faktiki")
    else:
        need("3", "Əvvəlki ilin faktiki elektrik istehlakı (kVt·saat)", "prev_year_kwh")
    if inp.get("gas_m3") is not None:
        put("69", 6, az(inp["gas_m3"], 0), SRC_USER, "3", "Təbii qaz, kubmetr — hesabat ili")
    if inp.get("prev_gas_m3") is not None:
        put("69", 4, az(inp["prev_gas_m3"], 0), SRC_USER, "3", "Təbii qaz, kubmetr — əvvəlki il")
    # 4. metering
    m = inp.get("electricity_meter")
    if m in METER_COLS:
        put("87", METER_COLS[m], "✓", SRC_USER, "4", f"Elektrik sayğacı: {METER_LABEL[m]}")
    else:
        need("4", "Elektrik enerjisi sayğacının növü", "electricity_meter")
    # 5. buildings (row 96 = the analysed building)
    user("96", 0, "building_address", "5", "Binanın ünvanı")
    user("96", 2, "commissioning_date", "5", "İstismara verilmə tarixi")
    if bc.get("building_type"):
        put("96", 3, bc["building_type"], SRC_CONFIG, "5", "Təyinatı")
    if area:
        residential = "yaşayış" in str(bc.get("building_type", "")).lower() and "qeyri" not in str(bc.get("building_type", "")).lower()
        put("96", 4 if residential else 5, az(float(area), 0), area_src, "5", f"Sahəsi, m² ({'yaşayış' if residential else 'qeyri-yaşayış'})")
    else:
        need("5", "Bina sahəsi, m²", "area_m2")
    if total > 0:
        put("96", 6, "✓", SRC_DATASET, "5", "Enerji təminatı: elektrik enerjisi")
    for f, col, lab in (("heat_supply", 7, "istilik enerjisi"), ("gas_supply", 8, "təbii qaz")):
        if inp.get(f) == "yes":
            put("96", col, "✓", SRC_USER, "5", f"Enerji təminatı: {lab}")
    if inp.get("building_class"):
        put("96", 9, inp["building_class"], SRC_USER, "5", "Enerji effektivliyi sinfi")
    else:
        need("5", "Binanın enerji effektivliyi sinfi (sertifikat/pasport əsasında)", "building_class")
    # 6. equipment (rows 112..139)
    equip = result.get("equipment") or []
    for i, e in enumerate(equip[:28]):
        code = str(112 + i)
        put(code, 0, str(e["group"]), SRC_EQUIP, "6", "Avadanlığın adı")
        if _purpose(str(e["group"])):
            put(code, 3, _purpose(str(e["group"])), SRC_EQUIP, "6", "Təyinatı (qrup adından)")
        put(code, 4, "Elektrik enerjisi, kVt·saat", SRC_EQUIP, "6", "Enerji resursunun növü və ölçü vahidi")
        put(code, 5, az(float(e["kwh"]), 0), SRC_EQUIP, "6", "İllik istehlak")
    # 7. renewables: only confirmed data; "no" leaves the rows blank
    if inp.get("renewables_status") not in YESNO:
        need("7", "Bərpa olunan enerji mənbələri varmı (təsdiq)", "renewables_status")
    # 8-13: user-confirmed facts only
    if tick("145", "146", "ems_status", "8", "Enerji menecmenti sistemi") == "yes":
        user("147", 2, "ems_cert_year", "8", "Sertifikatlaşdırma ili", required=False)
        for j, t in enumerate(_lines(inp.get("ems_results"))[:5]):
            put(str(149 + j), 2, t, SRC_USER, "8", f"Ölçülə bilən nəticə {j + 1}")
    if tick("159", "160", "manager_status", "9", "Enerji idarəçisi") == "yes":
        user("161", 2, "manager_date", "9", "Təyin edildiyi tarix")
        user("162", 2, "manager_name", "9", "Enerji idarəçisinin adı və soyadı")
    if tick("163", "164", "audit_status", "10", "Enerji auditi") == "yes":
        for code, f, lab in (("165", "audit_year", "Auditin ili"), ("166", "audit_contract", "Müqavilə nömrəsi və müddəti"),
                             ("167", "audit_org", "Audit təşkilatı"), ("168", "audit_savings", "Audit üzrə illik qənaət"),
                             ("169", "audit_actual_savings", "Faktiki illik qənaət"), ("170", "audit_actual_value", "Dəyər ifadəsində")):
            user(code, 2, f, "10", lab, required=f in ("audit_year", "audit_org"))
        for j, t in enumerate(_lines(inp.get("audit_measures"))[:5]):
            put(str(172 + j), 2, t, SRC_USER, "10", f"Tədbir {j + 1}")
    if tick("177", "178", "service_status", "11", "Enerji effektivliyi xidmətləri") == "yes":
        for code, f, lab in (("179", "service_contract", "Müqavilə"), ("180", "service_org", "Təşkilat"), ("181", "service_guaranteed", "Zəmanətli qənaət"),
                             ("182", "service_actual", "Faktiki qənaət"), ("183", "service_value", "Dəyər ifadəsində")):
            user(code, 2, f, "11", lab, required=False)
        for j, t in enumerate(_lines(inp.get("service_measures"))[:5]):
            put(str(185 + j), 2, t, SRC_USER, "11", f"Tədbir {j + 1}")
    if tick("190", "191", "incentive_status", "12", "Stimullaşdırıcı tədbirlər") == "yes":
        for code, f, lab in (("192", "incentive_type", "Növü"), ("193", "incentive_goal", "Məqsədi"), ("194", "incentive_result", "Nəticə"),
                             ("195", "incentive_work", "Görülmüş işlər")):
            user(code, 2, f, "12", lab, required=False)
    if tick("196", "197", "obligation_status", "13", "Öhdəliklər") == "yes":
        for j, t in enumerate(_lines(inp.get("obligations"))[:5]):
            put(str(199 + j), 2, t, SRC_USER, "13", f"Öhdəlik {j + 1}")
    # 14. measures: estimated potential -> target columns only
    sv = result.get("savings") or {}
    items = ((sv.get("scenarios") or {}).get("base") or {}).get("items") or []
    src14 = SRC_REF if is_ref else SRC_MODEL
    ef = inp.get("emission_factor_kg_per_kwh")
    tot_kwh, tot_cost, tot_co2 = 0.0, 0.0, 0.0
    measures = []
    for i, it in enumerate([x for x in items if (x.get("annual_kwh") or 0) > 0][:15]):
        code = str(204 + i)
        kwh = float(it["annual_kwh"])
        tot_kwh += kwh
        put(code, 0, str(it["name"]), src14, "14", "Tədbirin adı")
        if inp.get("measures_start_date"):
            put(code, 2, inp["measures_start_date"], SRC_USER, "14", "Başlama tarixi")
        if it.get("implementation_cost_azn") is not None:
            tot_cost += float(it["implementation_cost_azn"])
            put(code, 3, az(float(it["implementation_cost_azn"]) / 1000, 3), SRC_USER, "14", "Xərc, min manat")
        put(code, 4, az(kwh / 1000, 3), src14, "14", "İllik qənaət, min kVt·saat — hədəf")
        if ef is not None:
            tot_co2 += kwh * ef / 1000
            put(code, 6, az(kwh * ef / 1000, 2), SRC_USER + " (emissiya əmsalı)", "14", "CO₂ azalması, ton — hədəf")
        measures.append({"code": code, "name": it["name"], "kwh": kwh, "azn": it.get("annual_azn")})
    if measures:
        put("219", 4, az(tot_kwh / 1000, 3), src14, "14", "Hesabat ili üzrə cəmi — hədəf")
        if tot_cost:
            put("219", 3, az(tot_cost / 1000, 3), SRC_USER, "14", "Cəmi xərc")
        if ef is not None:
            put("219", 6, az(tot_co2, 2), SRC_USER + " (emissiya əmsalı)", "14", "CO₂ cəmi — hədəf")
    if ef is None:
        need("14", "Təsdiqlənmiş CO₂ emissiya əmsalı, kq/kVt·saat (yoxdursa CO₂ sütunları boş qalır)", "emission_factor_kg_per_kwh")
    if not inp.get("measures_start_date"):
        need("14", "Tədbirlərin başlama tarixi", "measures_start_date")

    return {
        "year": year, "building_name": bc.get("name") or result.get("building_id") or "—", "building_type": bc.get("building_type"),
        "total_kwh": total, "area_m2": float(area) if area else None, "area_source": area_src,
        "equipment_count": len(equip), "analysis_id": result.get("analysis_id"), "dataset_name": result.get("dataset_name"),
        "is_reference": is_ref, "savings_source": src14, "measures": measures, "measures_total_kwh": tot_kwh,
        "cells": cells, "missing": missing, "auto_count": sum(1 for c in cells if c["source"] != SRC_USER and not c["source"].startswith(SRC_USER)),
        "user_count": sum(1 for c in cells if c["source"].startswith(SRC_USER)), "missing_count": len(missing), "inputs": inp,
        "filename": f"WattsonAI_Enerji_Effektivliyi_Hesabati_{year or 'il'}.docx",
    }


# ------------------------------------------------------------------ Word
def _unique_cells(row):
    out, prev = [], None
    for c in row.cells:
        if c._tc is not prev:
            out.append(c)
        prev = c._tc
    return out


def _set(cell, text: str) -> None:
    """Write text into a form cell keeping its paragraph formatting (font/size/alignment of the template)."""
    p = cell.paragraphs[0]
    runs = p.runs
    if runs:
        runs[0].text = text
        for r in runs[1:]:
            r.text = ""
    else:
        p.add_run(text)


def write_docx(template: Path, model: dict, out: Path) -> Path:
    import docx
    from docx.enum.text import WD_BREAK
    from docx.oxml.ns import qn
    from docx.shared import Pt

    d = docx.Document(str(template))
    body = d.element.body
    # drop the decree's own preamble (text before the form's approval stamp); the form itself is kept untouched
    first_tbl = body.find(qn("w:tbl"))
    for el in list(body.iterchildren()):
        if el is first_tbl:
            break
        if el.tag == qn("w:p") and el.find(".//" + qn("w:sectPr")) is None:
            body.remove(el)
    rows: dict[str, object] = {}
    for t in d.tables:
        for r in t.rows:
            u = _unique_cells(r)
            if len(u) > 1:
                code = u[1].text.strip()
                if re.fullmatch(r"\d{2,3}(\.\d)?", code) and code not in rows:
                    rows[code] = u
    written = 0
    # header block: one paragraph per field ("...adı____", "Hüquqi ünvanı ____", "VÖEN____", "Hesabat dövrü ____ il")
    inp = model["inputs"]
    head = {"adı": inp.get("legal_name"), "ünvanı": inp.get("legal_address"), "VÖEN": inp.get("voen"), "Hesabat dövrü": model.get("year")}
    for para in d.tables[1].rows[0].cells[0].paragraphs:
        txt = para.text
        for key, val in head.items():
            if val and key in txt and re.search(r"_{3,}", txt):
                para.runs[0].text = re.sub(r"_{3,}", f" {val} ", txt, count=1)
                for r in para.runs[1:]:
                    r.text = ""
                written += 1
                break
    for c in model["cells"]:
        if c["code"] == "HEADER":
            continue
        u = rows.get(c["code"])
        if u is None or c["col"] >= len(u):
            continue
        cell = u[c["col"]]
        if c["value"] == "☒":
            cur = cell.text
            _set(cell, cur.replace("□", "☒") if "□" in cur else "☒")
        else:
            _set(cell, str(c["value"]))
        written += 1
    # analytic appendix (not part of the official form): every auto-filled value with its source
    p = d.add_paragraph()
    p.add_run().add_break(WD_BREAK.PAGE)
    h = d.add_paragraph()
    hr = h.add_run("Analitik əlavə (rəsmi formanın hissəsi deyil) — Wattson AI")
    hr.bold = True
    hr.font.size = Pt(12)
    notes = [
        f"Hesabat ili: {model['year']}. Bina: {model['building_name']}. Dataset: {model['dataset_name']}.",
        f"Hazırlanıb: {datetime.now():%d.%m.%Y %H:%M}. Hesabat avtomatik göndərilmir; imza hissələri boş saxlanılıb.",
        "Bölmə 14-də qənaət yalnız «hədəf» sütununa yazılıb (qiymətləndirilmiş potensial). «Nəticə» sütunları boşdur: "
        "müdaxilədən sonrakı ölçülmüş məlumat yoxdur.",
        "Bölmə 2 enerji istehsalı/ötürülməsi/paylanması subyektlərinə aiddir; istehlakçı bina üçün doldurulmayıb.",
        "Wattson AI analizi rəsmi enerji auditi və ya sertifikatlaşdırılmış enerji menecmenti sistemi deyil.",
    ]
    if model["is_reference"]:
        notes.append("Aktiv nəticə statik «Referans analizi»dir: qənaət göstəriciləri faktiki əldə edilmiş qənaət deyil, hədəf potensialdır.")
    if "emission_factor_kg_per_kwh" not in model["inputs"]:
        notes.append("CO₂ sütunları boşdur: təsdiqlənmiş emissiya əmsalı daxil edilməyib.")
    for n in notes:
        d.add_paragraph(n).runs[0].font.size = Pt(10)
    t = d.add_table(rows=1, cols=4)
    t.style = "Table Grid"
    for j, hd in enumerate(("Sətir kodu", "Göstərici", "Dəyər", "Mənbə")):
        t.rows[0].cells[j].text = hd
    for c in model["cells"]:
        r = t.add_row().cells
        r[0].text, r[1].text, r[2].text, r[3].text = ("—" if c["code"] == "HEADER" else c["code"]), c["label"], str(c["value"]), c["source"]
    if model["missing"]:
        d.add_paragraph().add_run("Əlavə məlumat tələb edən xanalar (boş saxlanılıb):").bold = True
        for m in model["missing"]:
            d.add_paragraph(f"Bölmə {m['section']}: {m['label']}").runs[0].font.size = Pt(10)
    out.parent.mkdir(parents=True, exist_ok=True)
    d.save(str(out))
    model["written"] = written
    return out
