"""Official annual energy-efficiency report (Cabinet of Ministers decision No. 258, 1 Aug 2023).

Fills the official form (converted once from the published .doc to .docx with Microsoft Word) from:
  * the active analysis result: actual hourly dataset (+ the dataset's own header metadata: object, purpose, area,
    staff), equipment inventory, model-estimated savings potential, findings;
  * facts entered and confirmed by the user (legal entity, meters, audit, energy manager, ...);
  * mode "demo" only: clearly marked sample assumptions ("NÜMUNƏ") for facts the user did not give.

No value is invented. A cell without a value gets an explicit status instead of staying blank:
  "Tətbiq edilmir" (not applicable), "Məlumat təqdim edilməyib" (not in the data), "Təsdiq tələb olunur" (needs the
  user's confirmation), "Ölçülməyib" (savings not measured after an intervention). Estimated savings go only to the
  "hədəf" (target) columns, never to "nəticə" (result). Signatures stay blank. No LLM is involved.
"""
from __future__ import annotations

import re
from datetime import datetime
from pathlib import Path

SRC_DATASET = "Faktiki dataset"
SRC_META = "Dataset başlığı (obyekt məlumatları)"
SRC_EQUIP = "Avadanlıq inventarı"
SRC_USER = "İstifadəçi tərəfindən təsdiqlənmiş məlumat"
SRC_DEMO = "NÜMUNƏ fərziyyə (nümayiş hesabatı)"
SRC_MODEL = "Model tərəfindən qiymətləndirilmiş qənaət potensialı (hədəf)"
SRC_REF = "Referans analizi üzrə qənaət potensialı (hədəf)"
SRC_CONFIG = "Bina konfiqurasiyası"

NA = "Tətbiq edilmir"
NODATA = "Məlumat təqdim edilməyib"
CONFIRM = "Təsdiq tələb olunur"
NOTMEASURED = "Ölçülməyib"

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

# demo report only: sample assumptions for a fictitious organisation, every one marked "nümunə"
DEMO_INPUTS = {
    "legal_name": "Nümunə Müəssisə MMC (NÜMUNƏ)", "voen": "0000000000 (nümunə)", "legal_address": "Bakı şəhəri, Nümunə küçəsi 1 (nümunə)",
    "head_name": "Nümunə Rəhbər (nümunə)", "responsible_name": "Nümunə Məsul Şəxs (nümunə)", "building_address": "Bakı şəhəri (nümunə ünvan)",
    "commissioning_date": "2010 (nümunə)", "building_class": "C (nümunə)", "heat_supply": "no", "gas_supply": "yes",
    "electricity_meter": "remote", "confirm_code_16": True, "ems_status": "no", "manager_status": "yes",
    "manager_date": "01.03.2025 (nümunə)", "manager_name": "Nümunə Enerji Meneceri (nümunə)", "audit_status": "no",
    "service_status": "no", "incentive_status": "no", "obligation_status": "yes",
    "obligations": "İllik elektrik istehlakının hədəf qənaət həcmi qədər azaldılması (nümunə)\nAylıq enerji monitorinqi hesabatı (nümunə)",
    "renewables_status": "no", "measures_start_date": "2026-ci il, I rüb (nümunə)", "emission_factor_kg_per_kwh": 0.45,
}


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
    return f"{x:,.{d}f}".replace(",", " ").replace(".", ",")


def _lines(s: str | None) -> list[str]:
    return [x.strip(" -•\t") for x in re.split(r"[\n;]+", s or "") if x.strip(" -•\t")]


def _low(s: str) -> str:
    return str(s).replace("İ", "i").replace("I", "ı").lower()


def _purpose(group: str) -> str:
    g = _low(group)
    for keys, label in ((("server",), "Server otağının soyudulması"), (("çiller", "vrf", "soyutma"), "Soyutma"),
                        (("ahu", "vav", "ventil"), "Ventilyasiya"), (("isitmə", "qazan", "qızdırıcı"), "İsitmə"),
                        (("işıq",), "İşıqlandırma, liftlər, İT"), (("lift",), "Liftlər"), (("it ",), "İT avadanlıqları")):
        if any(k in g for k in keys):
            return label
    return "Ümumi bina avadanlığı"


def dataset_facts(result: dict) -> dict:
    """Object facts written in the dataset's own header block (generic key matching, no dataset-specific values)."""
    meta = ((result.get("schema") or {}).get("metadata") or {})
    out: dict = {}
    for k, v in meta.items():
        kl, vs = _low(k), str(v)
        if "sahə" in kl and "area_m2" not in out:
            m = re.search(r"\d[\d\s.,]*", vs)
            if m:
                try:
                    out["area_m2"] = float(m.group(0).replace(" ", "").replace(",", "."))
                except ValueError:
                    pass
        elif ("işçi" in kl or "istifadəçi" in kl) and "staff" not in out:
            m = re.search(r"\d+", vs.replace(" ", ""))
            if m:
                out["staff"] = int(m.group(0))
                out["staff_text"] = vs
        elif "təyinat" in kl:
            out["purpose"] = vs
        elif "obyektin adı" in kl or kl.strip(": ") == "ad":
            out["name"] = vs
        elif "sistem" in kl or "avadanlıq" in kl:
            out["systems"] = vs
    return out


def build_model(result: dict, inputs: dict, mode: str = "actual") -> dict:
    """All cells of the form with value + source, the per-row status defaults, and the analytic appendix data."""
    user_in = clean_inputs(inputs or {})
    demo = mode == "demo"
    inp = {**(clean_inputs(DEMO_INPUTS) if demo else {}), **user_in}
    src_of = lambda f: SRC_USER if f in user_in else SRC_DEMO   # noqa: E731
    bc = result.get("building_configuration") or {}
    facts = dataset_facts(result)
    k = result.get("kpis") or {}
    per = result.get("dataset_period") or {}
    year = str(per.get("start") or result.get("created_at") or "")[:4]
    is_ref = bool(result.get("reference_demo"))
    total = float(k.get("total_kwh") or 0)
    if user_in.get("area_m2"):
        area, area_src = user_in["area_m2"], SRC_USER
    elif facts.get("area_m2"):
        area, area_src = facts["area_m2"], SRC_META
    else:
        area, area_src = bc.get("gross_area_m2"), SRC_CONFIG
    staff, staff_src = (facts["staff"], SRC_META) if facts.get("staff") else (bc.get("staff_count"), SRC_CONFIG)
    name = facts.get("name") or bc.get("name") or result.get("building_id") or "—"
    purpose = facts.get("purpose") or bc.get("building_type") or ""
    cells: list[dict] = []
    missing: list[dict] = []
    defaults: dict[str, str] = {}

    def put(code, col, value, source, section, label):
        cells.append({"code": str(code), "col": col, "value": value, "source": source, "section": section, "label": label})

    def need(section, label, field):
        missing.append({"section": section, "label": label, "field": field})

    def user(code, col, field, section, label, required=True, otherwise=CONFIRM):
        if inp.get(field) not in (None, ""):
            v = inp[field]
            put(code, col, az(v, 0) if isinstance(v, float) else v, src_of(field), section, label)
        else:
            defaults[str(code)] = otherwise
            if required:
                need(section, label, field)

    def block(code_yes, code_no, field, section, label, detail_codes):
        """Yes/no question + its detail rows: unanswered -> confirm; "no" -> not applicable."""
        v = inp.get(field)
        if v in YESNO:
            put(code_yes if v == "yes" else code_no, 2, "☒", src_of(field), section, label)
        else:
            need(section, label, field)
        for c in detail_codes:
            defaults[str(c)] = NA if v == "no" else (NODATA if v == "yes" else CONFIRM)
        return v

    # header
    if year:
        put("HEADER", 0, year, SRC_DATASET, "Başlıq", "Hesabat dövrü (il)")
    for f, lab in (("legal_name", "Nəzarət subyektinin adı"), ("voen", "VÖEN"), ("legal_address", "Hüquqi ünvan")):
        if inp.get(f):
            put("HEADER", 0, inp[f], src_of(f), "Başlıq", lab)
        else:
            need("Başlıq", lab, f)
    for f, lab in (("head_name", "Rəhbərin S.A.A."), ("responsible_name", "Məsul şəxs")):
        if not inp.get(f):
            need("Başlıq", lab, f)
    # 1. activity: a consumer building is not an energy company (rows 10-14 stay unticked); 15/16 need confirmation
    for c in inp.get("activity_codes", []):
        if c != "16":
            put(c, 2, "☒", src_of("activity_codes"), "1", ACTIVITY[c])
    if inp.get("confirm_code_16"):
        put("16", 2, "☒", src_of("confirm_code_16"), "1", ACTIVITY["16"])
    else:
        put("16", 2, "□ " + CONFIRM, "—", "1", ACTIVITY["16"])
        need("1", "16-cı sətrin (enerji idarəçisi təyin etmək öhdəliyi) uyğunluğunun təsdiqi", "confirm_code_16")
    # 2. production / storage / transmission / distribution indicators: not applicable to a consumer building
    defaults["@section2"] = NA
    # 3. annual consumption
    if total > 0:
        put("67", 6, az(total, 0), SRC_DATASET, "3", f"Elektrik enerjisi, kVt·saat — {year} faktiki (nəticə)")
    put("67", 5, NODATA, "—", "3", "Hesabat ili hədəfi")
    if inp.get("prev_year_kwh") is not None:
        put("67", 4, az(inp["prev_year_kwh"], 0), src_of("prev_year_kwh"), "3", "Əvvəlki il faktiki")
    else:
        need("3", "Əvvəlki ilin faktiki elektrik istehlakı (kVt·saat)", "prev_year_kwh")
    for c in ("68", "70", "71", "72", "73", "74", "75", "76", "77", "78", "79", "80", "81", "82", "83", "84", "85", "86"):
        defaults[c] = NODATA
    defaults["67"] = NODATA
    if inp.get("gas_m3") is not None:
        put("69", 6, az(inp["gas_m3"], 0), src_of("gas_m3"), "3", "Təbii qaz, kubmetr — hesabat ili")
    if inp.get("prev_gas_m3") is not None:
        put("69", 4, az(inp["prev_gas_m3"], 0), src_of("prev_gas_m3"), "3", "Təbii qaz, kubmetr — əvvəlki il")
    defaults["69"] = NODATA
    # 4. metering
    m = inp.get("electricity_meter")
    if m in METER_COLS:
        put("87", METER_COLS[m], "✓", src_of("electricity_meter"), "4", f"Elektrik sayğacı: {METER_LABEL[m]}")
        defaults["87"] = "—"
    else:
        defaults["87"] = CONFIRM
        need("4", "Elektrik enerjisi sayğacının növü", "electricity_meter")
    for c in range(88, 96):
        defaults[str(c)] = NODATA
    # 5. buildings (row 96 = the analysed building; spare rows 97-111 marked "—")
    if inp.get("building_address"):
        put("96", 0, inp["building_address"], src_of("building_address"), "5", "Binanın ünvanı")
    else:
        city = bc.get("city") or ""
        put("96", 0, f"{name}{', ' + city if city and city not in name else ''} — dəqiq ünvan: {CONFIRM.lower()}", SRC_META, "5", "Bina (ünvan təsdiq tələb olunur)")
        need("5", "Binanın dəqiq ünvanı", "building_address")
    user("96", 2, "commissioning_date", "5", "İstismara verilmə tarixi", required=False, otherwise=NODATA)
    if purpose:
        put("96", 3, purpose, SRC_META if facts.get("purpose") else SRC_CONFIG, "5", "Təyinatı")
    residential = "yaşayış" in _low(purpose) and "qeyri" not in _low(purpose)
    if area:
        put("96", 4 if residential else 5, az(float(area), 0), area_src, "5", f"Sahəsi, m² ({'yaşayış' if residential else 'qeyri-yaşayış'})")
        put("96", 5 if residential else 4, "—", "—", "5", "Digər sahə növü")
    if total > 0:
        put("96", 6, "✓", SRC_DATASET, "5", "Enerji təminatı: elektrik enerjisi")
    for f, col, lab in (("heat_supply", 7, "istilik enerjisi"), ("gas_supply", 8, "təbii qaz")):
        if inp.get(f) in YESNO:
            put("96", col, "✓" if inp[f] == "yes" else "—", src_of(f), "5", f"Enerji təminatı: {lab}")
        else:
            put("96", col, CONFIRM, "—", "5", f"Enerji təminatı: {lab}")
    if inp.get("building_class"):
        put("96", 9, inp["building_class"], src_of("building_class"), "5", "Enerji effektivliyi sinfi")
    else:
        put("96", 9, CONFIRM, "—", "5", "Enerji effektivliyi sinfi")
        need("5", "Binanın enerji effektivliyi sinfi (sertifikat/pasport əsasında)", "building_class")
    for c in range(97, 112):
        defaults[str(c)] = "—"
    # 6. equipment (rows 112..139)
    equip = result.get("equipment") or []
    for i, e in enumerate(equip[:28]):
        code = str(112 + i)
        put(code, 0, str(e["group"]), SRC_EQUIP, "6", "Avadanlığın adı")
        put(code, 3, _purpose(str(e["group"])), SRC_EQUIP, "6", "Təyinatı (qrup adından)")
        put(code, 4, "Elektrik enerjisi, kVt·saat", SRC_EQUIP, "6", "Enerji resursunun növü və ölçü vahidi")
        put(code, 5, az(float(e["kwh"]), 0), SRC_EQUIP, "6", "İllik istehlak")
        defaults[code] = NODATA                                  # production date / efficiency class: not in the inventory
    for c in range(112 + min(len(equip), 28), 140):
        defaults[str(c)] = "—"
    # 7. renewables
    rv = inp.get("renewables_status")
    for c in range(140, 145):
        defaults[str(c)] = NA if rv == "no" else (NODATA if rv == "yes" else CONFIRM)
    if rv not in YESNO:
        need("7", "Bərpa olunan enerji mənbələri varmı (təsdiq)", "renewables_status")
    # 8-13: user-confirmed facts only
    if block("145", "146", "ems_status", "8", "Enerji menecmenti sistemi", range(147, 159)) == "yes":
        user("147", 2, "ems_cert_year", "8", "Sertifikatlaşdırma ili", required=False, otherwise=NODATA)
        for j, t in enumerate(_lines(inp.get("ems_results"))[:5]):
            put(str(149 + j), 2, t, src_of("ems_results"), "8", f"Ölçülə bilən nəticə {j + 1}")
    if block("159", "160", "manager_status", "9", "Enerji idarəçisi", range(161, 163)) == "yes":
        user("161", 2, "manager_date", "9", "Təyin edildiyi tarix")
        user("162", 2, "manager_name", "9", "Enerji idarəçisinin adı və soyadı")
    if block("163", "164", "audit_status", "10", "Enerji auditi", range(165, 177)) == "yes":
        for code, f, lab in (("165", "audit_year", "Auditin ili"), ("166", "audit_contract", "Müqavilə nömrəsi və müddəti"),
                             ("167", "audit_org", "Audit təşkilatı"), ("168", "audit_savings", "Audit üzrə illik qənaət"),
                             ("169", "audit_actual_savings", "Faktiki illik qənaət"), ("170", "audit_actual_value", "Dəyər ifadəsində")):
            user(code, 2, f, "10", lab, required=f in ("audit_year", "audit_org"),
                 otherwise=NOTMEASURED if f in ("audit_actual_savings", "audit_actual_value") else NODATA)
        for j, t in enumerate(_lines(inp.get("audit_measures"))[:5]):
            put(str(172 + j), 2, t, src_of("audit_measures"), "10", f"Tədbir {j + 1}")
    if block("177", "178", "service_status", "11", "Enerji effektivliyi xidmətləri", range(179, 190)) == "yes":
        for code, f, lab in (("179", "service_contract", "Müqavilə"), ("180", "service_org", "Təşkilat"), ("181", "service_guaranteed", "Zəmanətli qənaət"),
                             ("182", "service_actual", "Faktiki qənaət"), ("183", "service_value", "Dəyər ifadəsində")):
            user(code, 2, f, "11", lab, required=False, otherwise=NOTMEASURED if f in ("service_actual", "service_value") else NODATA)
        for j, t in enumerate(_lines(inp.get("service_measures"))[:5]):
            put(str(185 + j), 2, t, src_of("service_measures"), "11", f"Tədbir {j + 1}")
    if block("190", "191", "incentive_status", "12", "Stimullaşdırıcı tədbirlər", range(192, 196)) == "yes":
        for code, f, lab in (("192", "incentive_type", "Növü"), ("193", "incentive_goal", "Məqsədi"), ("194", "incentive_result", "Nəticə"),
                             ("195", "incentive_work", "Görülmüş işlər")):
            user(code, 2, f, "12", lab, required=False, otherwise=NODATA)
    if block("196", "197", "obligation_status", "13", "Öhdəliklər", range(198, 204)) == "yes":
        for j, t in enumerate(_lines(inp.get("obligations"))[:5]):
            put(str(199 + j), 2, t, src_of("obligations"), "13", f"Öhdəlik {j + 1}")
    # 14. measures: estimated potential -> "hədəf" columns only; "nəticə" = not measured
    sv = result.get("savings") or {}
    items = ((sv.get("scenarios") or {}).get("base") or {}).get("items") or []
    src14 = SRC_REF if is_ref else SRC_MODEL
    ef = inp.get("emission_factor_kg_per_kwh")
    ef_src = src_of("emission_factor_kg_per_kwh")
    tot_kwh, tot_cost, tot_co2, tot_azn = 0.0, 0.0, 0.0, 0.0
    measures = []
    for i, it in enumerate([x for x in items if (x.get("annual_kwh") or 0) > 0][:15]):
        code = str(204 + i)
        kwh = float(it["annual_kwh"])
        tot_kwh += kwh
        tot_azn += float(it.get("annual_azn") or 0)
        put(code, 0, str(it["name"]), src14, "14", "Tədbirin adı")
        if inp.get("measures_start_date"):
            put(code, 2, inp["measures_start_date"], src_of("measures_start_date"), "14", "Başlama tarixi")
        else:
            put(code, 2, CONFIRM, "—", "14", "Başlama tarixi")
        if it.get("implementation_cost_azn") is not None:
            tot_cost += float(it["implementation_cost_azn"])
            put(code, 3, az(float(it["implementation_cost_azn"]) / 1000, 3), SRC_USER, "14", "Xərc, min manat")
        else:
            put(code, 3, NODATA, "—", "14", "Xərc, min manat")
        put(code, 4, az(kwh / 1000, 3), src14, "14", "İllik qənaət, min kVt·saat — hədəf")
        put(code, 5, NOTMEASURED, "—", "14", "İllik qənaət — nəticə")
        if ef is not None:
            tot_co2 += kwh * ef / 1000
            put(code, 6, az(kwh * ef / 1000, 2), f"{ef_src} (emissiya əmsalı {az(ef, 3)} kq/kVt·saat)", "14", "CO₂ azalması, ton — hədəf")
        else:
            put(code, 6, CONFIRM, "—", "14", "CO₂ azalması — hədəf (emissiya əmsalı yoxdur)")
        put(code, 7, NOTMEASURED, "—", "14", "CO₂ azalması — nəticə")
        measures.append({"code": code, "name": it["name"], "kwh": kwh, "azn": it.get("annual_azn"),
                         "eligible_kwh": it.get("eligible_kwh"), "recovery": it.get("recovery")})
    for c in range(204 + len(measures), 219):
        defaults[str(c)] = "—"
    if measures:
        put("219", 4, az(tot_kwh / 1000, 3), src14, "14", "Hesabat ili üzrə cəmi — hədəf")
        put("219", 5, NOTMEASURED, "—", "14", "Cəmi — nəticə")
        put("219", 7, NOTMEASURED, "—", "14", "CO₂ cəmi — nəticə")
        put("219", 2, "—", "—", "14", "Başlama tarixi (cəmi sətri)")
        if tot_cost:
            put("219", 3, az(tot_cost / 1000, 3), SRC_USER, "14", "Cəmi xərc")
        else:
            put("219", 3, NODATA, "—", "14", "Cəmi xərc")
        if ef is not None:
            put("219", 6, az(tot_co2, 2), ef_src, "14", "CO₂ cəmi — hədəf")
        # forecast for the next 3 years = the same annual target each year (full implementation from year 1 assumed)
        put("221", 4, az(3 * tot_kwh / 1000, 3), src14, "14", "Növbəti 3 il üçün proqnoz — hədəf")
        for j in range(3):
            put(str(222 + j), 4, az(tot_kwh / 1000, 3), src14, "14", f"Növbəti {j + 1}-ci il — hədəf")
        if ef is not None:
            put("221", 6, az(3 * tot_co2, 2), ef_src, "14", "CO₂ 3 il — hədəf")
            for j in range(3):
                put(str(222 + j), 6, az(tot_co2, 2), ef_src, "14", f"CO₂ {j + 1}-ci il — hədəf")
    defaults["219"] = NODATA if ef is not None else CONFIRM
    defaults["220"] = NODATA
    for c in ("221", "222", "223", "224"):
        defaults[c] = "—"
    if ef is None:
        need("14", "Təsdiqlənmiş CO₂ emissiya əmsalı, kq/kVt·saat", "emission_factor_kg_per_kwh")
    if not inp.get("measures_start_date"):
        need("14", "Tədbirlərin başlama tarixi", "measures_start_date")

    # analytic appendix data (not part of the official form)
    excess = float(k.get("excess_kwh") or 0)
    tariff = float((sv.get("settings") or {}).get("tariff_azn_per_kwh") or sv.get("tariff_azn_per_kwh") or 0) or None
    base_sc = ((sv.get("scenarios") or {}).get("base") or {})
    findings = [{"id": e.get("eid"), "start": e.get("start"), "end": e.get("end"), "daypart": e.get("daypart"),
                 "kwh": float(e.get("excess_kwh") or 0), "cause": ((e.get("hypothesis") or {}).get("cause") or ""),
                 "category": e.get("category_label") or ""}
                for e in (result.get("events") or []) if e.get("selected")]
    eq_total = sum(float(e["kwh"]) for e in equip) or 1.0
    appendix = {
        "total_kwh": total, "excess_kwh": excess, "waste_pct": excess / total * 100 if total else None,
        "savings_kwh": float(base_sc.get("total_annual_kwh") or tot_kwh), "savings_azn": float(base_sc.get("total_annual_azn") or tot_azn),
        "waste_azn": excess * tariff if tariff else None, "tariff": tariff,
        "eui": total / float(area) if area else None, "kwh_per_staff": total / staff if staff else None, "staff": staff, "staff_src": staff_src,
        "equipment": [{"group": e["group"], "kwh": float(e["kwh"]), "share": float(e["kwh"]) / eq_total * 100} for e in equip],
        "findings": findings, "measures": measures,
    }
    user_n = sum(1 for c in cells if c["source"].startswith(SRC_USER))
    demo_n = sum(1 for c in cells if c["source"].startswith(SRC_DEMO))
    status_n = sum(1 for c in cells if c["source"] in ("—", ""))
    return {
        "mode": "demo" if demo else "actual",
        "year": year, "building_name": name, "building_type": purpose, "staff": staff, "staff_source": staff_src,
        "total_kwh": total, "area_m2": float(area) if area else None, "area_source": area_src,
        "equipment_count": len(equip), "analysis_id": result.get("analysis_id"), "dataset_name": result.get("dataset_name"),
        "is_reference": is_ref, "savings_source": src14, "measures": measures, "measures_total_kwh": tot_kwh,
        "cells": cells, "defaults": defaults, "missing": missing,
        "auto_count": len(cells) - user_n - demo_n - status_n, "user_count": user_n, "demo_count": demo_n,
        "missing_count": len(missing), "inputs": user_in, "appendix": appendix,
        "filename": f"WattsonAI_Enerji_Effektivliyi_Hesabati_{year or 'il'}{'_NUMUNE' if demo else ''}.docx",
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
    """Write text into a form cell keeping the template's paragraph/run formatting."""
    p = cell.paragraphs[0]
    if p.runs:
        p.runs[0].text = text
        for r in p.runs[1:]:
            r.text = ""
    else:
        p.add_run(text)


def _table(d, header, rows, widths=None):
    from docx.shared import Pt
    t = d.add_table(rows=1, cols=len(header))
    t.style = "Table Grid"
    for j, h in enumerate(header):
        c = t.rows[0].cells[j]
        c.text = h
        for r in c.paragraphs[0].runs:
            r.bold = True
            r.font.size = Pt(9)
    for row in rows:
        cs = t.add_row().cells
        for j, v in enumerate(row):
            cs[j].text = str(v)
            for r in cs[j].paragraphs[0].runs:
                r.font.size = Pt(9)
    return t


def write_docx(template: Path, model: dict, out: Path) -> Path:
    import docx
    from docx.enum.text import WD_BREAK
    from docx.oxml.ns import qn
    from docx.shared import Pt, RGBColor

    d = docx.Document(str(template))
    body = d.element.body
    # drop the decree's own preamble (text before the form's approval stamp); the form itself is kept untouched
    first_tbl = body.find(qn("w:tbl"))
    for el in list(body.iterchildren()):
        if el is first_tbl:
            break
        if el.tag == qn("w:p") and el.find(".//" + qn("w:sectPr")) is None:
            body.remove(el)
    demo = model["mode"] == "demo"
    if demo:
        first = d.tables[0]._tbl
        p = d.add_paragraph()
        r = p.add_run("NÜMAYİŞ HESABATI — nümunə müəssisə üçün. «nümunə» ilə işarələnmiş dəyərlər fərziyyədir, faktiki məlumat deyil.")
        r.bold = True
        r.font.color.rgb = RGBColor(0x17, 0x6B, 0x49)
        first.addprevious(p._p)
    # index the form: code -> (unique cells, table index)
    rows: dict[str, tuple] = {}
    for ti, t in enumerate(d.tables):
        for r in t.rows:
            u = _unique_cells(r)
            if len(u) > 1:
                code = u[1].text.strip()
                if re.fullmatch(r"\d{2,3}(\.\d)?", code) and code not in rows:
                    rows[code] = (u, ti)
    written = 0
    inp = {**(clean_inputs(DEMO_INPUTS) if demo else {}), **model["inputs"]}
    head = {"adı": inp.get("legal_name"), "ünvanı": inp.get("legal_address"), "VÖEN": inp.get("voen"), "Hesabat dövrü": model.get("year")}
    for para in d.tables[1].rows[0].cells[0].paragraphs:
        txt = para.text
        for key, val in head.items():
            if key in txt and re.search(r"_{3,}", txt):
                para.runs[0].text = re.sub(r"_{3,}", f" {val or CONFIRM} ", txt, count=1)
                for r in para.runs[1:]:
                    r.text = ""
                written += 1
                break
    for c in model["cells"]:
        if c["code"] == "HEADER" or c["value"] is None:
            continue
        hit = rows.get(c["code"])
        if hit is None or c["col"] >= len(hit[0]):
            continue
        cell = hit[0][c["col"]]
        if c["value"] == "☒":
            cur = cell.text
            _set(cell, cur.replace("□", "☒") if "□" in cur else "☒")
        else:
            _set(cell, str(c["value"]))
        written += 1
    # every remaining empty value cell of a coded row gets an explicit status (never a silent blank)
    defaults = model["defaults"]
    filled_status = 0
    for code, (u, ti) in rows.items():
        dflt = defaults.get(code) or (defaults.get("@section2") if 3 <= ti <= 10 else None)
        if not dflt:
            continue
        for j, cell in enumerate(u):
            if j == 1 or cell.text.strip():
                continue
            if j == 0 and dflt != "—":
                continue
            _set(cell, dflt)
            filled_status += 1
    # analytic appendix (not part of the official form)
    a = model["appendix"]
    d.add_paragraph().add_run().add_break(WD_BREAK.PAGE)
    hr = d.add_paragraph().add_run("Analitik əlavə (rəsmi formanın hissəsi deyil) — Wattson AI")
    hr.bold = True
    hr.font.size = Pt(13)
    pct = lambda x: "—" if x is None else az(x, 2) + "%"   # noqa: E731
    _table(d, ["Göstərici", "Dəyər", "Mənbə"], [
        ["Hesabat ili", model["year"], SRC_DATASET],
        ["Bina", model["building_name"], SRC_META],
        ["Təyinatı", model["building_type"] or "—", SRC_META],
        ["Bina sahəsi", f"{az(model['area_m2'], 0)} m²" if model["area_m2"] else "—", model["area_source"]],
        ["İşçi sayı (ştat)", az(a["staff"], 0) if a["staff"] else "—", a["staff_src"]],
        ["Ümumi illik elektrik istehlakı", f"{az(a['total_kwh'], 0)} kVt·saat", SRC_DATASET],
        ["Artıq istehlak (israf)", f"{az(a['excess_kwh'], 0)} kVt·saat", SRC_REF if model["is_reference"] else "Wattson AI analizi"],
        ["İsraf faizi", pct(a["waste_pct"]), "Hesablanıb"],
        ["İsrafın dəyəri", f"{az(a['waste_azn'], 2)} AZN" if a["waste_azn"] is not None else "—", f"Tarif {az(a['tariff'], 3)} AZN/kVt·saat" if a["tariff"] else "—"],
        ["İllik qənaət potensialı (hədəf)", f"{az(a['savings_kwh'], 0)} kVt·saat", model["savings_source"]],
        ["Maliyyə qənaəti (hədəf)", f"{az(a['savings_azn'], 2)} AZN/il", model["savings_source"]],
        ["Enerji intensivliyi", f"{az(a['eui'], 2)} kVt·saat/m²·il" if a["eui"] else "—", "İstehlak / sahə"],
        ["İşçi başına istehlak", f"{az(a['kwh_per_staff'], 0)} kVt·saat/nəfər·il" if a["kwh_per_staff"] else "—", "İstehlak / işçi sayı"],
    ])
    d.add_paragraph().add_run("Avadanlıqlar üzrə istehlak bölgüsü").bold = True
    _table(d, ["Avadanlıq qrupu", "İllik istehlak, kVt·saat", "Payı, %"],
           [[e["group"], az(e["kwh"], 0), az(e["share"], 1)] for e in a["equipment"]])
    d.add_paragraph().add_run(f"Tapıntılar ({len(a['findings'])})").bold = True
    _table(d, ["№", "Dövr", "Günün hissəsi", "Artıq, kVt·saat", "Ehtimal olunan səbəb"],
           [[f["id"], f["start"] if f["start"] == f["end"] else f"{f['start']} — {f['end']}", f["daypart"], az(f["kwh"], 0), f["cause"]] for f in a["findings"]])
    d.add_paragraph().add_run("Tövsiyə olunan tədbirlər (qənaət hədəfi; faktiki nəticə ölçülməyib)").bold = True
    _table(d, ["Sətir", "Tədbir", "Əhatə olunan israf, kVt·saat", "Qarşısı alınan pay", "Qənaət hədəfi, kVt·saat/il", "AZN/il"],
           [[m["code"], m["name"], az(float(m["eligible_kwh"] or 0), 0), f"{az(float(m['recovery'] or 0) * 100, 0)}%", az(m["kwh"], 0),
             az(float(m["azn"] or 0), 2)] for m in a["measures"]])
    notes = [
        f"Hazırlanıb: {datetime.now():%d.%m.%Y %H:%M}. Dataset: {model['dataset_name']}. Hesabat avtomatik göndərilmir; imza hissələri boş saxlanılıb.",
        "Bölmə 14: qənaət yalnız «hədəf» sütunlarına yazılıb (qiymətləndirilmiş potensial). «Nəticə» sütunları «Ölçülməyib»: "
        "müdaxilədən sonrakı ölçülmüş məlumat yoxdur. Növbəti 3 il proqnozu tədbirlərin 1-ci ildən tam tətbiqi fərziyyəsinə əsaslanır.",
        "Bölmə 2 enerji istehsalı/saxlanması/ötürülməsi/paylanması subyektlərinə aiddir: istehlakçı bina üçün «Tətbiq edilmir».",
        "Wattson AI analizi rəsmi enerji auditi və ya sertifikatlaşdırılmış enerji menecmenti sistemi deyil.",
        "Statuslar: «Tətbiq edilmir» — müəssisəyə aid deyil; «Məlumat təqdim edilməyib» — datasetdə yoxdur; "
        "«Təsdiq tələb olunur» — müəssisənin təsdiqi lazımdır; «Ölçülməyib» — faktiki qənaət ölçülməyib.",
    ]
    if model["is_reference"]:
        notes.append("Aktiv nəticə statik «Referans analizi»dir: qənaət göstəriciləri faktiki əldə edilmiş qənaət deyil, hədəf potensialdır.")
    if demo:
        notes.append("NÜMAYİŞ HESABATI: müəssisə məlumatları, sayğac növü, enerji meneceri, öhdəliklər və CO₂ emissiya əmsalı "
                     "«nümunə» fərziyyələridir. Rəsmi təqdim üçün faktiki məlumatlarla hazırlanmış hesabatdan istifadə edin.")
    d.add_paragraph().add_run("Qeydlər").bold = True
    for n in notes:
        d.add_paragraph(n).runs[0].font.size = Pt(9.5)
    d.add_paragraph().add_run("Doldurulmuş xanaların mənbələri").bold = True
    _table(d, ["Sətir kodu", "Göstərici", "Dəyər", "Mənbə"],
           [["—" if c["code"] == "HEADER" else c["code"], c["label"], c["value"], c["source"] or "—"] for c in model["cells"] if c["label"]])
    if model["missing"]:
        d.add_paragraph().add_run("Təsdiq və ya əlavə məlumat tələb edən göstəricilər").bold = True
        for m in model["missing"]:
            d.add_paragraph(f"Bölmə {m['section']}: {m['label']}").runs[0].font.size = Pt(9.5)
    out.parent.mkdir(parents=True, exist_ok=True)
    d.save(str(out))
    model["written"] = written
    model["status_cells"] = filled_status
    return out
