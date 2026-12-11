"""Grounded context building. The LLM never computes numbers: questions are routed to
allowlisted deterministic query functions over the active analysis, and only their
verified outputs (plus the current page state) are sent to the model."""
from __future__ import annotations

import re
from typing import Any

from ..ingest import norm

MONTH_STEMS = ["yanvar", "fevral", "mart", "aprel", "may", "iyun", "iyul", "avqust", "sentyabr", "oktyabr", "noyabr", "dekabr"]
MONTH_AZ = ["Yanvar", "Fevral", "Mart", "Aprel", "May", "İyun", "İyul", "Avqust", "Sentyabr", "Oktyabr", "Noyabr", "Dekabr"]

PAGES = {
    "/": "Ana səhifə", "/dashboard": "İdarəetmə paneli", "/data": "Məlumat mərkəzi", "/analytics": "Enerji analitikası",
    "/waste": "Enerji israfının aşkarlanması", "/twin": "Binanın rəqəmsal əkizi", "/control": "Ağıllı enerji idarəetməsi",
    "/savings": "Enerji və maliyyə qənaəti", "/forecast": "Enerji proqnozu", "/reports": "Hesabatlar", "/methodology": "Model və metodologiya",
    "/settings": "Tənzimləmələr",
}


def _r(x, n=1):
    return None if x is None else round(float(x), n)


def _event_brief(e: dict) -> dict:
    return {"id": e["eid"], "başlanğıc": e["start"], "son": e["end"], "günün_hissəsi": e["daypart"],
            "artıq_kVt_saat": _r(e["excess_kwh"]), "aralıq_kVt_saat": [_r(e["excess_low_kwh"]), _r(e["excess_high_kwh"])],
            "nisbi_artıq_faiz": _r(e["rel_excess"] * 100) if e["rel_excess"] is not None else None,
            "faktiki_kVt_saat": _r(e["actual_kwh"]), "gözlənilən_kVt_saat": _r(e["expected_kwh"]),
            "orta_temperatur_C": _r(e["context"]["mean_temp_c"]),
            "orta_insan_sayı": _r(e["context"].get("mean_occupancy"), 0),
            "etibar_evristik": e["confidence"], "seçilib": e["selected"],
            "fərziyyə_Təsdiqlənməlidir": e["hypothesis"]["cause"], "yoxlama": e["hypothesis"]["confirmation"],
            "profilaktika": e["hypothesis"]["prevention"], "sübut": e["evidence_short"]}


def _event_compact(e: dict) -> dict:
    """Short brief for lists (keeps the prompt small: CPU inference cost grows with context length)."""
    return {"id": e["eid"], "dövr": f"{e['start']}..{e['end']}", "hissə": e["daypart"],
            "artıq_kVt_saat": _r(e["excess_kwh"], 0), "nisbi_faiz": _r(e["rel_excess"] * 100) if e["rel_excess"] is not None else None,
            "orta_temp_C": _r(e["context"]["mean_temp_c"]), "etibar": e["confidence"],
            "fərziyyə": e["hypothesis"]["cause"][:110]}


def v2_facts(res: dict) -> dict:
    """Wattson Intelligence V2 facts, read only from the stored V2 result (the model never computes them)."""
    v = res.get("intelligence") or {}
    if v.get("status") != "ok":
        return {"vəziyyət": "V2 nəticəsi bu analizdə mövcud deyil", "səbəb": v.get("reason") or v.get("status")}
    tot = v["totals"]
    sv = v["savings"]["scenarios"]
    return {"versiya": v["engine_version"], "rəsmi_tapıntı_sayı": len(v["official_findings"]),
            "rəsmi_artıq_kVt_saat": _r(tot["official_kwh"], 0), "təkrarlanan_israf_kVt_saat": _r(tot["recurring_kwh"], 0),
            "müvəqqəti_anomaliya_kVt_saat": _r(tot["temporary_kwh"], 0),
            "tapıntılar": [{"id": e["fid"], "dövr": f"{e['start']}..{e['end']}", "hissə": e["daypart"], "kateqoriya": e["category_label"],
                            "artıq_kVt_saat": _r(e["excess_kwh"], 0), "etibar": e["confidence"]["level"],
                            "etibar_səbəbi": e["confidence"]["summary"][:160], "səbəb_ehtimalı": e["cause"]["text"][:160]}
                           for e in sorted(v["official_findings"], key=lambda e: e["rank"])[:10]],
            "səbəbi_olan_artımlar": {"say": v["explained_increases"]["count"],
                                     "izah_olunan_kVt_saat": _r(v["explained_increases"]["total_explained_kwh"], 0)},
            "qənaət_ssenariləri": {s["label"]: {"icra_faizi": s["implementation_rate"], "kVt_saat": _r(s["energy_saving_kwh"], 0),
                                                "AZN": _r(s["money_saving_azn"], 2) if s["money_saving_azn"] is not None else None}
                                   for s in sv.values()},
            **({"kateqoriyalar_kVt_saat": {k: _r(x, 0) for k, x in (tot.get("by_category") or {}).items()},
                "ümumi_istehlakdan_pay_faiz": _r(tot["official_kwh"] / tot["total_consumption_kwh"] * 100, 2) if tot.get("total_consumption_kwh") else None,
                "əlavə_araşdırılmalı": [{"həftə": x["period"], "kənarlaşma_faiz": _r(x["deviation"] * 100, 0), "qərar": x["decision"]}
                                        for x in v.get("additional_candidates") or []]} if v.get("authoritative") else {}),
            **({"referans_göstəricisi": {"kVt_saat": res["reference_benchmark"]["total_kwh"], "tapıntı": res["reference_benchmark"]["findings"],
                                        "modelin_referansa_nisbəti_faiz": _r(res["reference_benchmark"]["model_share_of_reference_pct"], 1),
                                        "qeyd": "Yalnız müqayisə üçündür; rəsmi nəticə modelin hesablamasıdır."}}
               if res.get("reference_benchmark") else {}),
            "qeyd": ("Bu, rəsmi analiz nəticəsidir (Wattson Audit); bütün səhifələr və Excel eyni rəqəmləri göstərir. Etibar ehtimal faizi deyil; "
                     "səbəblər ehtimaldır və sahədə yoxlanılmalıdır." if v.get("authoritative") else
                     "V2 V1 ilə yanaşı işləyir; etibar ehtimal faizi deyil; səbəblər ehtimaldır və yoxlanılmalıdır.")}


def overview(res: dict) -> dict:
    k = res["kpis"]
    sel = sorted([e for e in res["events"] if e["selected"]], key=lambda e: -e["excess_kwh"])
    return {"dataset": res["dataset_name"], "dövr": res["dataset_period"], "analiz_id": res["analysis_id"],
            "ümumi_istehlak_kVt_saat": _r(k["total_kwh"]), "gözlənilən_istehlak_kVt_saat": _r(k["expected_kwh"]),
            "aşkarlanan_artıq_kVt_saat": _r(k["excess_kwh"]), "israf_payı_faiz": _r((k["waste_share"] or 0) * 100, 2),
            "seçilmiş_tapıntı_sayı": k["events_selected"], "namizəd_sayı": k["events_candidates"],
            "ən_böyük_tapıntılar": [_event_compact(e) for e in sel[:3]], "mənbə": "Ölçülmüş məlumat + Model tərəfindən hesablanıb"}


def _attributed(series: dict, res: dict, keep) -> tuple[list[dict], float]:
    """Excess of each selected finding inside a period (hours where keep(ts) is true), from the finding's own
    hourly mask: Σ(actual − expected) over its hours in the period. Summed over a finding's whole mask this equals
    its excess_kwh exactly. The period total uses the union of hours, so overlapping findings are not double counted."""
    ts, act, exp, rows = series["ts"], series["actual"], series["expected"], series["rows"]
    out, union = [], set()
    for e in sorted((e for e in res["events"] if e["selected"]), key=lambda e: -e["excess_kwh"]):
        idx = [i for i in rows.get(e["eid"], []) if keep(ts[i]) and act[i] is not None]
        if not idx:
            continue
        union.update(idx)
        out.append({"id": e["eid"], "tapıntının_dövrü": f"{e['start']}..{e['end']}", "hissə": e["daypart"],
                    "bu_dövrdəki_artıq_kVt_saat": _r(sum(act[i] - exp[i] for i in idx)), "bu_dövrdəki_saat_sayı": len(idx),
                    "bütün_tapıntı_dövrünün_cəmi_kVt_saat_başqa_aylar_daxil": _r(e["excess_kwh"])})
    return out, sum(act[i] - exp[i] for i in union)


PERIOD_NOTE = ("A finding can span several months: for this period use only excess_in_period_kwh; "
               "finding_total_all_months_kwh is the whole finding and does not belong to this period.")


def month_facts(res: dict, months: list[int], series: dict | None = None) -> list[dict]:
    out = []
    for m in res["monthly"]:
        mm = int(m["period"][5:7])
        if mm not in months:
            continue
        row: dict[str, Any] = {"ay": m["label"], "faktiki_kVt_saat": _r(m["actual"]), "gözlənilən_kVt_saat": _r(m["expected"]),
                               "ayın_ümumi_fərqi_kVt_saat": _r(m["actual"] - m["expected"]), "mənbə": "Ölçülmüş məlumat (faktiki) / Model (gözlənilən)"}
        if series:
            evs, tot = _attributed(series, res, lambda t, p=m["period"]: t.startswith(p))
            row["bu_ayda_tapıntılara_aid_artıq_kVt_saat"] = _r(tot)
            row["əlaqəli_tapıntılar"] = evs
            row["qeyd"] = ("month_diff_kwh is actual−expected over all hours, not all of it waste; the waste found in this month "
                           "is findings_excess_in_month_kwh. " + PERIOD_NOTE)
        else:
            row["əlaqəli_tapıntılar"] = [e["eid"] for e in res["events"] if e["selected"] and e["start"][:7] <= m["period"] <= e["end"][:7]]
        out.append(row)
    return out


# exact dates in a (folded, lower-case) question: 2025-12-03, 03.12.2025, "3 dekabr", "3-də dekabr", "3-cu dekabr", "dekabrin 3-u"
_SFX = r"(?:-?(?:nci|ncu|inci|uncu|ci|cu|de|da|te|ta|i|u|e|a)\b)?"
_MON = "(" + "|".join(MONTH_STEMS) + r")[a-z]*"


def find_dates(q: str) -> tuple[list[tuple[int | None, int, int]], set[int]]:
    """Returns (year|None, month, day) tuples and the months that were only mentioned as part of a date."""
    found: list[tuple[int | None, int, int]] = []
    for y, mo, d in re.findall(r"(?<!\d)(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)", q):
        found.append((int(y), int(mo), int(d)))
    # dd.mm.yyyy / dd/mm/yyyy only with a year (a bare "5.5" is far more often a number than a date)
    for d, mo, y in re.findall(r"(?<![\d.,/-])(\d{1,2})[./](\d{1,2})[./](\d{4})(?!\d)", q):
        found.append((int(y), int(mo), int(d)))
    for d, st, y in re.findall(r"(?<![\d.-])(\d{1,2})" + _SFX + r"\s+" + _MON + r"(?:\s+(\d{4}))?", q):
        found.append((int(y) if y else None, MONTH_STEMS.index(st) + 1, int(d)))
    for st, d, y in re.findall(r"\b" + _MON + r"\s+(\d{1,2})" + _SFX + r"(?:,?\s+(\d{4}))?(?![\d.:])", q):
        found.append((int(y) if y else None, MONTH_STEMS.index(st) + 1, int(d)))
    ok = [(y, m, d) for y, m, d in dict.fromkeys(found) if 1 <= m <= 12 and 1 <= d <= 31]
    date_months = {m for _, m, _ in ok}
    return ok, date_months


def day_facts(res: dict, series: dict, y: int | None, m: int, d: int) -> dict:
    """Exact-day facts from the hourly series. Never estimates: missing days are reported as missing."""
    ts, act, exp = series["ts"], series["actual"], series["expected"]
    mmdd = f"-{m:02d}-{d:02d}"
    days = sorted({t[:10] for t in ts if t[4:10] == mmdd and (y is None or t[:4] == str(y))})
    label = f"{d} {MONTH_AZ[m - 1]}" + (f" {y}" if y else "")
    if not days:
        p = res["dataset_period"]
        return {"tarix": label, "qeyd": f"Bu tarix üçün ölçülmüş məlumat yoxdur (dataset dövrü: {p['start'][:10]} — {p['end'][:10]}). "
                                        "Günlük rəqəm vermə və aylıq cəmlə əvəz etmə."}
    out = []
    for day in days:
        idx = [i for i, t in enumerate(ts) if t.startswith(day)]
        meas = [i for i in idx if act[i] is not None]
        a = sum(act[i] for i in meas)
        e = sum(exp[i] for i in meas)
        temps = [series["temperature"][i] for i in idx if series["temperature"][i] is not None]
        occ = [series["occupancy"][i] for i in idx if series["occupancy"][i] is not None]
        parts: dict[str, dict] = {}
        for i in meas:
            p = parts.setdefault(series["daypart"][i], {"faktiki": 0.0, "gözlənilən": 0.0, "saat": 0})
            p["faktiki"] += act[i]
            p["gözlənilən"] += exp[i]
            p["saat"] += 1
        evs, tot = _attributed(series, res, lambda t, day=day: t.startswith(day))
        out.append({
            "tarix": day, "gün_tipi": "iş günü" if any(series["workday"][i] for i in idx) else "qeyri-iş günü",
            "ölçülmüş_saat_sayı": len(meas), "çatışmayan_saat_sayı": len(idx) - len(meas),
            "faktiki_kVt_saat": _r(a), "gözlənilən_kVt_saat": _r(e), "günün_ümumi_fərqi_kVt_saat": _r(a - e),
            "orta_xarici_temperatur_C": _r(sum(temps) / len(temps)) if temps else None,
            "orta_insan_sayı": _r(sum(occ) / len(occ), 0) if occ else None,
            "gün_hissələri": {k: {"faktiki_kVt_saat": _r(v["faktiki"]), "gözlənilən_kVt_saat": _r(v["gözlənilən"]),
                                  "fərq_kVt_saat": _r(v["faktiki"] - v["gözlənilən"]), "saat": v["saat"]} for k, v in parts.items()},
            "bu_gün_tapıntılara_aid_artıq_kVt_saat": _r(tot), "bu_günə_düşən_tapıntılar": evs,
            "mənbə": "Ölçülmüş saatlıq məlumat (faktiki) / Model (gözlənilən)",
            "qeyd": "Exact figures for THIS DAY, not monthly totals. day_diff_kwh is not waste by itself; the waste is "
                    "findings_excess_in_day_kwh. " + PERIOD_NOTE,
        })
    return {"tarix": label, "günlər": out}


def equipment_facts(res: dict) -> dict:
    if not res.get("equipment"):
        return {"qeyd": "Avadanlıq faylı yüklənməyib — avadanlıq payları məlum deyil."}
    return {"qruplar": [{"qrup": r["group"], "illik_kVt_saat": _r(r["kwh"]), "pay_faiz": _r(r["share_calc_pct"])} for r in res["equipment"]],
            "qeyd": "İllik alt-sayğac cəmləri; saatlıq avadanlıq ölçüsü deyil, konkret anomaliyanın səbəbini sübut etmir.",
            "yoxlama": res.get("equipment_check")}


def savings_facts(res: dict) -> dict:
    s = res["savings"]
    sc = s["scenarios"]
    base = sc.get("base") or next(iter(sc.values()))
    return {"aşkarlanan_artıq_kVt_saat": _r(s["detected_excess_kwh"]),
            "ssenarilər": {v["label"]: {"illik_qənaət_kVt_saat": _r(v["total_annual_kwh"]), "illik_qənaət_AZN": _r(v["total_annual_azn"], 2)}
                           for v in sc.values()},
            # measures in detail for the base ("Əsas") scenario only; the others differ only by recovery factors
            "əsas_ssenari_tədbirləri": [{"ad": i["name"], "illik_kVt_saat": _r(i["annual_kwh"]), "bərpa_əmsalı": i["recovery"]}
                                         for i in base["items"] if i["annual_kwh"]],
            "tarif": s["tariff_azn_per_kwh"], "tarif_statusu": s["tariff_status"],
            "qeyd": "Model estimates (recovery factors are assumptions), not guarantees. No tariff -> no money figures."}


def method_facts(res: dict, synthetic: dict | None) -> dict:
    cv = res.get("validation_metadata", {}).get("baseline_cv", {})
    models = {k: {"MAE": _r(v["mae"], 2), "WAPE_faiz": _r(v["wape"] * 100, 1), "95%_örtük": _r(v.get("coverage95", 0) * 100, 1)}
              for k, v in cv.get("models", {}).items()}
    out = {"metod": ["Kontaminasiyaya davamlı baza xətti: HGB (L1) + Huber + kontekstual median profil, medianı götürülür",
                     "Gündəlik gün-hissəsi qalıqlarında CUSUM/max-sum seqmentasiyası (başlanğıc/son)",
                     "Qeyri-iş günləri ↔ boş iş günü gecələri (temperatura düzəlişli) qaydası",
                     "Oxşar şəraitli saatlarla kNN müqayisəsi (müstəqil təsdiq)",
                     "Isolation Forest yalnız köməkçi siqnal (kVt·saat mənbəyi deyil)"],
           "baza_xətti_çarpaz_yoxlama": models, "qeyd": "Etibar göstəricisi evristikdir, ehtimal deyil."}
    if synthetic:
        out["sintetik_yoxlama"] = {"etiket": synthetic.get("label"), "cəm": synthetic.get("aggregate"),
                                   "növlər_üzrə_recall": synthetic.get("recall_by_type")}
    else:
        out["sintetik_yoxlama"] = "Bu dataset üçün sintetik yoxlama işə salınmayıb."
    return out


def forecast_facts(res: dict) -> dict:
    fc = res.get("forecast")
    if not fc:
        return {"qeyd": "Bu analiz üçün proqnoz hazırlanmayıb; Enerji proqnozu səhifəsini açmaq onu hesablayır."}
    if fc.get("status") != "ok":
        return {"status": fc.get("status"), "qeyd": fc.get("reason") or "Etibarlı proqnoz üçün məlumat kifayət deyil. Rəqəm vermə."}
    t, v = fc["totals"], fc.get("validation") or {}
    return {"model": fc["model"]["name"], "başlanğıc": fc["forecast_start"][:10], "son": fc["forecast_end"][:10],
            "üfüq_gün": fc["horizon_days"], "proqnoz_kVt_saat": _r(t["forecast_kwh"]),
            "interval_80_kVt_saat": [_r(t["lower_kwh"]), _r(t["upper_kwh"])], "orta_gündəlik_kVt_saat": _r(t["mean_daily_kwh"]),
            "əvvəlki_eyni_müddət_kVt_saat": _r(t.get("previous_period_kwh")),
            "geriyə_yoxlama_WAPE_faiz": _r((v.get("wape") or 0) * 100), "hava_istifadə_olunur": False,
            "fərziyyələr": fc.get("assumptions", [])[:2],
            "qeyd": "Model estimate from calendar profiles; no weather forecast is used. Not a live weather forecast."}


def quality_facts(res: dict) -> dict:
    return {"xülasə": res["preprocessing_summary"], "problemlər": [{"kod": i["code"], "ciddilik": i["severity"], "mesaj": i["message"],
                                                                    "say": i["count"]} for i in res["quality_issues"]],
            "çevirmələr": res["transformations"], "sütun_uyğunlaşdırması": res["schema"]["mapping"]}


# Data topics the assistant may request. This allowlist is the whole interface between the language model and the
# analytics: the model can only name topics and periods; every value is computed by the deterministic functions above.
TOPICS = ["ümumi_xülasə", "tapıntılar", "qənaət", "avadanlıq", "metodologiya", "məlumat_keyfiyyəti",
          "qeyri_iş_günləri", "rəqəmsal_əkiz", "daxili_temperatur", "səhifələr", "proqnoz", "v2_mühərrik"]

_TOPIC_SIGNALS = {
    "ümumi_xülasə": r"umumi istehlak|illik istehlak|umumi enerji|ne qeder enerji|xulase|statistika|umumi veziyyet|neticeler",
    "tapıntılar": r"anomal|tapınt|tapint|hadis|en boyuk|hansi tarix|(israf|artiq enerji|artiq istehlak).*(bina|bizde|bizim|harada|harda|var|olub|ne qeder|nece|hansi)|(bina|bizde|bizim).*(israf|artiq)",
    "qeyri_iş_günləri": r"qeyri.?is|hefte ?son|bayram|weekend|istirahet gun",
    "avadanlıq": r"avadanl|chiller|ciller|ventil|ahu|server|isiqlan|lift|qizdirici|payi",
    "qənaət": r"qenaet|savings|manat|azn|tarif|pul|maliyy|geri odem",
    "metodologiya": r"model|metod|etibar|deqiq|necə aşkar|nece askar|validasiya|isolation|baseline|baza xett",
    "məlumat_keyfiyyəti": r"keyfiyy|bos deyer|catismay|dublikat|melumat merkezi|sutun",
    "rəqəmsal_əkiz": r"rəqəmsal|reqemsal|ekiz|twin|mertebe|otaq",
    "proqnoz": r"proqnoz|forecast|gelecek (hefte|ay|gun)|novbeti (hefte|ay|gun|iki hefte)|sabah|yaxin gunler",
    "səhifələr": r"sehife|bolme|menyu|harda tap|harada tap|hara bax|hansi sehife|panel",
    "v2_mühərrik": r"\bv2\b|intelligence|tekrarlanan israf|sebebi olan|izah olunan artim|plasebo|placebo|tebii eksperiment|erken basla|gec dayan|ssenari",
}


def plan_retrieval(question: str, page: str | None = None, page_state: dict | None = None) -> dict:
    """What the current message clearly asks for: topics, months, exact days and finding IDs. Messages without such
    signals (greetings, small talk, general questions, follow-ups) get no data here: the language model reads the
    conversation and requests topics/periods itself (see merge_plan)."""
    q = norm(question)
    topics = {t for t, rx in _TOPIC_SIGNALS.items() if re.search(rx, q)}
    if re.search(r"temperatur|derece|°c|isti|soyuq", q) and re.search(r"mertebe|otaq|daxili|icer", q):
        topics.add("daxili_temperatur")
    dates, date_months = find_dates(q)
    months = {i + 1 for i, st in enumerate(MONTH_STEMS)
              if re.search(r"\b" + st, q) and (i + 1 not in date_months or re.search(r"\b" + st + r"[a-z]*\s+ay", q))}
    if (months or dates) and not re.search(r"tapint|anomal|hadis|siyahi", q):
        topics.discard("tapıntılar")  # the period facts already carry the findings attributed to that period
    ids = set(re.findall(r"ev-[0-9a-f]{6}-\d{2}", q))
    if page_state and page_state.get("selected_event") and re.search(r"\bbu\b|tapint|hadis|sec", q):
        ids.add(str(page_state["selected_event"]).lower())
    return {"topics": topics, "months": months, "dates": {(y, m, d) for y, m, d in dates}, "ids": ids,
            "list_all": bool(re.search(r"hamis|butun|siyahi", q))}


_PERIOD = re.compile(r"^(\d{4})-(\d{2})(?:-(\d{2}))?$")


def merge_plan(plan: dict, topics: list, periods: list) -> bool:
    """Adds what the model asked for (allowlisted topics, 'YYYY-MM' / 'YYYY-MM-DD' periods) to the plan.
    Returns True when something new was added, i.e. the context has to be rebuilt."""
    before = (set(plan["topics"]), set(plan["months"]), set(plan["dates"]))
    plan["topics"] |= {t for t in topics if t in TOPICS}
    for p in periods[:4]:
        m = _PERIOD.match(str(p).strip())
        if not m or not 1 <= int(m.group(2)) <= 12:
            continue
        if m.group(3):
            mo, d = int(m.group(2)), int(m.group(3))
            # the same day already parsed without a year is the same request, not a new period
            if 1 <= d <= 31 and not any(x[1:] == (mo, d) for x in plan["dates"]):
                plan["dates"].add((int(m.group(1)), mo, d))
        else:
            plan["months"].add(int(m.group(2)))
    return before != (plan["topics"], plan["months"], plan["dates"])


def available_card(res: dict | None) -> dict:
    """Always-sent, statistics-free description of what can be looked up (so the model knows what to request)."""
    if res is None:
        return {"aktiv_analiz": False, "qeyd": "Aktiv analiz yoxdur. Bina məlumatı üçün istifadəçi 'Məlumat mərkəzi' (/data) səhifəsində dataset yükləməlidir."}
    p = res["dataset_period"]
    return {"aktiv_analiz": True, "dataset": res["dataset_name"], "dövr": f"{p['start'][:10]} — {p['end'][:10]}"}


def assemble_context(plan: dict, res: dict | None, page: str | None, page_state: dict | None,
                     synthetic: dict | None = None, series: dict | None = None) -> dict:
    """Builds DATA from the plan using only the deterministic query functions."""
    ctx: dict[str, Any] = {"mövcud_məlumat": available_card(res), "cari_səhifə": PAGES.get(page or "", page)}
    if page_state and len(page_state) > 1:
        ctx["səhifə_vəziyyəti"] = page_state
    if res is None:
        if "səhifələr" in plan["topics"]:
            ctx["pages"] = PAGES
        return ctx
    t = plan["topics"]
    if "ümumi_xülasə" in t:
        ctx["ümumi"] = overview(res)
    if plan["dates"]:
        dates = sorted(plan["dates"], key=lambda x: (x[0] or 0, x[1], x[2]))[:3]
        if series:
            ctx["günlər"] = [day_facts(res, series, y, m, d) for y, m, d in dates]
        else:
            ctx["günlər"] = [{"tarix": f"{d} {MONTH_AZ[m - 1]}", "qeyd": "Günlük məlumat əlçatan deyil — günlük rəqəm vermə, aylıq cəmlə əvəz etmə."}
                             for _, m, d in dates]
    if plan["months"]:
        ctx["aylar"] = month_facts(res, sorted(plan["months"]), series)
    if plan["ids"]:
        ctx["seçilmiş_tapıntılar"] = [_event_brief(e) for e in res["events"] if e["eid"].lower() in plan["ids"]]
    if "tapıntılar" in t:
        ctx["bütün_seçilmiş_tapıntılar"] = [_event_compact(e) for e in sorted(res["events"], key=lambda e: -e["excess_kwh"]) if e["selected"]][:10]
        if "ümumi" in ctx:
            ctx["ümumi"].pop("ən_böyük_tapıntılar", None)
    if "qeyri_iş_günləri" in t:
        ctx["qeyri_iş_günləri"] = {"müqayisə": res["series_info"].get("nonwork_vs_unoccupied"),
                                   "tapıntılar": [_event_compact(e) for e in res["events"] if e["daypart"] == "qeyri-iş günü" and e["selected"]]}
    if "avadanlıq" in t:
        ctx["avadanlıq"] = equipment_facts(res)
    if "qənaət" in t:
        ctx["qənaət"] = savings_facts(res)
    if "metodologiya" in t:
        ctx["metodologiya"] = method_facts(res, synthetic)
    if "məlumat_keyfiyyəti" in t:
        ctx["məlumat_keyfiyyəti"] = quality_facts(res)
    if "daxili_temperatur" in t:
        ctx["daxili_temperatur"] = ("Ölçülmüş mərtəbə/otaq temperaturu datasetdə YOXDUR. Yalnız xarici temperatur ölçülüb. "
                                    "Rəqəmsal əkizdəki otaq temperaturları Simulyasiyadır (səhifə vəziyyətində verilibsə).")
    if "səhifələr" in t:
        ctx["pages"] = PAGES
    if "proqnoz" in t:
        ctx["proqnoz"] = forecast_facts(res)
    if "v2_mühərrik" in t:
        ctx["v2_mühərrik"] = v2_facts(res)
    if "rəqəmsal_əkiz" in t:
        ctx["rəqəmsal_əkiz"] = {"konfiqurasiya": res["building_configuration"],
                                "qeyd": "Otaq sahələri, otaq istehlakı, daxili temperatur və avadanlıq cədvəlləri SİMULYASİYADIR. "
                                        "Ölçmə yalnız bina səviyyəsindədir; anomaliyalar mərtəbələrə aid edilmir."}
    # a question about a specific month or day only gets the findings that actually have hours in it,
    # so findings from other months cannot be mixed into the answer
    if series and (ctx.get("aylar") or ctx.get("günlər")) and not plan.get("list_all"):
        in_period = {ev["id"] for m in ctx.get("aylar", []) for ev in m.get("əlaqəli_tapıntılar", []) if isinstance(ev, dict)}
        in_period |= {ev["id"] for g in ctx.get("günlər", []) for d in g.get("günlər", []) for ev in d["bu_günə_düşən_tapıntılar"]}
        if isinstance(ctx.get("bütün_seçilmiş_tapıntılar"), list):
            # the whole-finding totals are left out here: for this period only the attributed share is valid
            ctx["bütün_seçilmiş_tapıntılar"] = [{k: v for k, v in e.items() if k != "artıq_kVt_saat"}
                                                for e in ctx["bütün_seçilmiş_tapıntılar"] if e["id"] in in_period]
        if "ümumi" in ctx:
            ctx["ümumi"].pop("ən_böyük_tapıntılar", None)
    if has_analytics(ctx):
        ctx["məhdudiyyətlər"] = [str(x)[:160] for x in res["limitations"][:2]]
    return ctx


_ANALYTIC_KEYS = {"v2_mühərrik", "ümumi", "günlər", "aylar", "seçilmiş_tapıntılar", "bütün_seçilmiş_tapıntılar", "qeyri_iş_günləri",
                  "avadanlıq", "qənaət", "metodologiya", "məlumat_keyfiyyəti", "daxili_temperatur", "rəqəmsal_əkiz", "proqnoz"}


def has_analytics(ctx: dict) -> bool:
    return any(k in ctx for k in _ANALYTIC_KEYS)


def build_context(question: str, res: dict | None, page: str | None, page_state: dict | None,
                  synthetic: dict | None = None, series: dict | None = None) -> dict:
    """Context from the message's own signals only (used by the structured /api/ai/chat endpoint and tests).
    series: the analysis' hourly data {ts, actual, expected, temperature, occupancy, workday, daypart, rows}
    (rows = each finding's hour indices); enables exact-day facts and per-month attribution of findings."""
    plan = plan_retrieval(question, page, page_state)
    if page == "/data":
        plan["topics"].add("məlumat_keyfiyyəti")
    if page == "/twin":
        plan["topics"].add("rəqəmsal_əkiz")
    return assemble_context(plan, res, page, page_state, synthetic, series)


def fallback_answer(question: str, ctx: dict) -> dict:
    """Deterministic, clearly-labelled summary used when the local model is unavailable."""
    parts = []
    if "ümumi" in ctx:
        o = ctx["ümumi"]
        parts.append(f"Dövr: {o['dövr']['start'][:10]} — {o['dövr']['end'][:10]}. Ümumi istehlak {o['ümumi_istehlak_kVt_saat']:,} kVt·saat; "
                     f"aşkarlanan artıq istehlak {o['aşkarlanan_artıq_kVt_saat']:,} kVt·saat ({o['israf_payı_faiz']}%), "
                     f"{o['seçilmiş_tapıntı_sayı']} tapıntı.")
        top = o.get("ən_böyük_tapıntılar") or ctx.get("bütün_seçilmiş_tapıntılar") or []
        if top:
            e = top[0]
            parts.append(f"Ən böyük tapıntı {e['id']}: {e['dövr'].replace('..', ' — ')} ({e['hissə']}), {e['artıq_kVt_saat']:,} kVt·saat. "
                         f"Ehtimal olunan səbəb (təsdiqlənməlidir): {e['fərziyyə']}")
    for g in ctx.get("günlər", []):
        for d in g.get("günlər", []):
            parts.append(f"{d['tarix']}: faktiki {d['faktiki_kVt_saat']:,} kVt·saat, gözlənilən {d['gözlənilən_kVt_saat']:,} kVt·saat; "
                         f"tapıntılara aid artıq {d['bu_gün_tapıntılara_aid_artıq_kVt_saat']:,} kVt·saat.")
        if "qeyd" in g and "günlər" not in g:
            parts.append(f"{g['tarix']}: {g['qeyd']}")
    for m in ctx.get("aylar", []):
        parts.append(f"{m['ay']}: faktiki {m['faktiki_kVt_saat']:,} kVt·saat, gözlənilən {m['gözlənilən_kVt_saat']:,} kVt·saat.")
    if "daxili_temperatur" in ctx:
        parts.append(ctx["daxili_temperatur"])
    card = ctx.get("mövcud_məlumat", {})
    if card.get("aktiv_analiz") is False and parts:
        parts.append(card["qeyd"])
    if not parts:
        # nothing specific was asked of the data: say honestly that the assistant is unavailable instead of
        # substituting an unrelated statistics summary
        parts.append("Bağışlayın, hazırda cavab verə bilmirəm — dil modeli müvəqqəti əlçatan deyil. Bir az sonra yenidən yazın. "
                     "Analiz nəticələrinə bu arada /waste və /analytics səhifələrindən baxa bilərsiniz.")
    return {"answer_az": " ".join(parts),
            "summary": "Deterministik xülasə (lokal AI əlçatan deyil)", "evidence_ids": [], "possible_causes": [],
            "recommendations": [], "verification_actions": [], "limitations": ["Bu cavab dil modeli tərəfindən yaradılmayıb."],
            "data_provenance": ["Model tərəfindən hesablanıb"], "suggested_followups": []}


# Keys as the model sees them. Azerbaijani multi-word keys tokenise into many tokens each; prompt evaluation is the
# CPU bottleneck, so DATA is serialised with short English keys (values, e.g. daypart names and hypotheses, stay
# Azerbaijani). The context dict itself keeps its keys (fallback answer, tests and the number guard use them).
MODEL_KEYS = {
    "mövcud_məlumat": "building", "aktiv_analiz": "has_analysis", "dövr": "period", "qeyd": "note", "cari_səhifə": "current_page",
    "səhifə_vəziyyəti": "page_state", "ümumi": "overview", "ümumi_istehlak_kVt_saat": "total_kwh",
    "gözlənilən_istehlak_kVt_saat": "expected_kwh", "aşkarlanan_artıq_kVt_saat": "detected_excess_kwh",
    "israf_payı_faiz": "waste_share_pct", "seçilmiş_tapıntı_sayı": "findings", "namizəd_sayı": "candidates",
    "ən_böyük_tapıntılar": "top_findings", "mənbə": "source", "günlər": "days", "tarix": "date", "gün_tipi": "day_type",
    "ölçülmüş_saat_sayı": "measured_hours", "çatışmayan_saat_sayı": "missing_hours", "faktiki_kVt_saat": "actual_kwh",
    "gözlənilən_kVt_saat": "expected_kwh", "günün_ümumi_fərqi_kVt_saat": "day_diff_kwh",
    "orta_xarici_temperatur_C": "mean_outdoor_c", "orta_insan_sayı": "mean_occupancy", "gün_hissələri": "dayparts",
    "fərq_kVt_saat": "diff_kwh", "saat": "hours", "bu_gün_tapıntılara_aid_artıq_kVt_saat": "findings_excess_in_day_kwh",
    "bu_günə_düşən_tapıntılar": "findings_in_day", "aylar": "months", "ay": "month", "ayın_ümumi_fərqi_kVt_saat": "month_diff_kwh",
    "bu_ayda_tapıntılara_aid_artıq_kVt_saat": "findings_excess_in_month_kwh", "əlaqəli_tapıntılar": "findings_in_month",
    "tapıntının_dövrü": "finding_period", "hissə": "daypart", "bu_dövrdəki_artıq_kVt_saat": "excess_in_period_kwh",
    "bu_dövrdəki_saat_sayı": "hours_in_period", "bütün_tapıntı_dövrünün_cəmi_kVt_saat_başqa_aylar_daxil": "finding_total_all_months_kwh",
    "seçilmiş_tapıntılar": "selected_findings", "bütün_seçilmiş_tapıntılar": "findings_list", "artıq_kVt_saat": "excess_kwh",
    "nisbi_faiz": "rel_excess_pct", "orta_temp_C": "mean_temp_c", "etibar": "confidence", "fərziyyə": "hypothesis",
    "başlanğıc": "start", "son": "end", "günün_hissəsi": "daypart", "aralıq_kVt_saat": "range_kwh",
    "nisbi_artıq_faiz": "rel_excess_pct", "orta_temperatur_C": "mean_temp_c", "etibar_evristik": "confidence_heuristic",
    "seçilib": "selected", "fərziyyə_Təsdiqlənməlidir": "hypothesis_to_verify", "yoxlama": "verification",
    "profilaktika": "prevention", "sübut": "evidence", "qənaət": "savings", "ssenarilər": "scenarios",
    "illik_qənaət_kVt_saat": "annual_kwh", "illik_qənaət_AZN": "annual_azn", "əsas_ssenari_tədbirləri": "base_scenario_measures",
    "ad": "name", "illik_kVt_saat": "annual_kwh", "bərpa_əmsalı": "recovery", "tarif": "tariff", "tarif_statusu": "tariff_status",
    "məhdudiyyətlər": "limitations", "qeyri_iş_günləri": "non_working_days", "müqayisə": "comparison", "tapıntılar": "findings",
    "avadanlıq": "equipment", "qruplar": "groups", "qrup": "group", "pay_faiz": "share_pct", "metodologiya": "methodology",
    "məlumat_keyfiyyəti": "data_quality", "proqnoz": "forecast", "üfüq_gün": "horizon_days",
    "proqnoz_kVt_saat": "forecast_kwh", "interval_80_kVt_saat": "interval80_kwh", "orta_gündəlik_kVt_saat": "mean_daily_kwh",
    "əvvəlki_eyni_müddət_kVt_saat": "previous_period_kwh", "geriyə_yoxlama_WAPE_faiz": "backtest_wape_pct",
    "hava_istifadə_olunur": "uses_weather", "fərziyyələr": "assumptions", "ai_xülasə": "ai_summary", "daxili_temperatur": "indoor_temperature", "rəqəmsal_əkiz": "digital_twin",
}
_DROP_FOR_MODEL = {"analiz_id"}


def for_model(o: Any) -> Any:
    """The context as sent to the model: short keys, no internal IDs."""
    if isinstance(o, dict):
        return {MODEL_KEYS.get(k, k): for_model(v) for k, v in o.items() if k not in _DROP_FOR_MODEL}
    if isinstance(o, list):
        return [for_model(v) for v in o]
    return o
