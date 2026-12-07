"""Deterministic answers to numerical questions about the active analysis.

Questions such as "Ən çox enerji hansı ayda sərf olunub?" must never be answered by the language model guessing from a
truncated context: they are recognised here (Azerbaijani text normalisation + intent/metric rules), computed from the
FULL hourly series and the analysis result, and answered directly. The model is used only for questions that need
reasoning ("niyə", "necə azaldım", ...).

Metrics are kept strictly apart:
  * actual consumption (measured):   maximum hour (kW ≈ kWh in one hour), maximum day, maximum month, total
  * excess consumption (detected):   official findings' Σ(actual − expected) over their own hours
"""
from __future__ import annotations

import calendar
import re
from collections import defaultdict
from datetime import datetime
from typing import Any

from ..ingest import norm

MONTH_AZ = ["Yanvar", "Fevral", "Mart", "Aprel", "May", "İyun", "İyul", "Avqust", "Sentyabr", "Oktyabr", "Noyabr", "Dekabr"]
MONTH_GEN = ["yanvar", "fevral", "mart", "aprel", "may", "iyun", "iyul", "avqust", "sentyabr", "oktyabr", "noyabr", "dekabr"]
WEEKDAY_AZ = ["bazar ertəsi", "çərşənbə axşamı", "çərşənbə", "cümə axşamı", "cümə", "şənbə", "bazar"]
SOURCE = "Mənbə: aktiv datasetin analizi (bütün saatlıq ölçmələr)."

# ---------------------------------------------------------------- recognition (on the folded, lower-case text)
_MAX = re.compile(r"\b(en (cox|coxu|yuksek|boyuk|ucuz deyil|agir|cox enerji)|maksimum|maksimal|max|pik|zirve|rekord)\b")
_MIN = re.compile(r"\b(en (az|asagi|kicik|asagi)|minimum|minimal|min)\b")
_WORST = re.compile(r"\ben pis\b")
_ENERGY = re.compile(r"(enerji|istehlak|serf|sarf|kvt|kwh|elektrik|yuk\b|yuku|guc\b|gucu)")
_WASTE = re.compile(r"(israf|artiq|anomal|problem|tapinti|itki|qenaet imkan)")
_MONTH = re.compile(r"\b(ay|ayda|ayi|aylar|aylarda|ayin|ayliq|hansi ay)\b")
_DAY = re.compile(r"\b(gun|gunde|gunu|gunler|gunlerde|gunun|gunluk|tarix|tarixde|hansi gun)\b")
_HOUR = re.compile(r"\b(saat|saatda|saatlar|saatlarda|saatlarinda|saatinda|saatliq|hansi saat)")
_WEEKEND = re.compile(r"(hefte ?sonu|heftesonlari|senbe|bazar gun)")
_COUNT = re.compile(r"\b(nece|ne qeder|sayi|say)\b")
_TOTAL = re.compile(r"\b(umumi|cemi|toplam|butun|illik|tam)\b")
_WHEN = re.compile(r"\b(ne vaxt|hansi|harada|haçan|hacan)\b")
# reasoning / advice questions go to the model (it receives the computed facts as context there)
_REASON = re.compile(r"\b(niye|nece azal|sebeb|tovsiye|izah|ne etmeli|ne edek|meslehet|niy[eə]|hansi tedbir|nece qenaet)")


def _fmt(x: float, nd: int = 1) -> str:
    """Azerbaijani number format: space thousands separator, comma decimal mark."""
    s = f"{abs(x):,.{nd}f}".replace(",", " ").replace(".", ",")
    if nd and s.endswith("," + "0" * nd):
        s = s[: -(nd + 1)]
    return ("−" if x < 0 else "") + s


def _dt(s: str) -> datetime:
    return datetime.fromisoformat(s.replace(" ", "T")[:16])


def _day_label(d: str) -> str:
    dt = _dt(d + "T00:00")
    return f"{dt.day} {MONTH_GEN[dt.month - 1]} {dt.year} ({WEEKDAY_AZ[dt.weekday()]})"


def _hour_label(s: str) -> str:
    dt = _dt(s)
    return f"{dt.day} {MONTH_GEN[dt.month - 1]} {dt.year}, {dt.hour:02d}:00–{(dt.hour + 1) % 24:02d}:00"


# ---------------------------------------------------------------- aggregations of the full series
def aggregates(series: dict) -> dict:
    """Daily / monthly / hour-of-day totals and the peak hour over ALL hours with a measurement."""
    ts, act = series["ts"], series["actual"]
    day: dict[str, float] = defaultdict(float)
    month: dict[str, float] = defaultdict(float)
    hod_sum: dict[int, float] = defaultdict(float)
    hod_n: dict[int, int] = defaultdict(int)
    peak_i, peak = -1, float("-inf")
    total, n = 0.0, 0
    for i, (t, a) in enumerate(zip(ts, act)):
        if a is None:
            continue
        day[t[:10]] += a
        month[t[:7]] += a
        h = int(t[11:13])
        hod_sum[h] += a
        hod_n[h] += 1
        total += a
        n += 1
        if a > peak:
            peak, peak_i = a, i
    return {"day": dict(day), "month": dict(month), "hod": {h: hod_sum[h] / hod_n[h] for h in hod_sum}, "total": total, "hours": n,
            "peak_i": peak_i, "peak": peak, "complete_months": {m for m, v in month.items()}}


def _event_excess_by(series: dict, res: dict, key) -> dict[str, float]:
    """Excess of the official findings grouped by key(ts), over the UNION of their hours (no double counting)."""
    ts, act, exp, rows = series["ts"], series["actual"], series["expected"], series.get("rows", {})
    union: set[int] = set()
    for e in res.get("events", []):
        if e.get("selected"):
            union.update(rows.get(e["eid"], []))
    out: dict[str, float] = defaultdict(float)
    for i in union:
        if 0 <= i < len(ts) and act[i] is not None:
            out[key(ts[i])] += act[i] - exp[i]
    return dict(out)


def _official(res: dict) -> list[dict]:
    return sorted((e for e in res.get("events", []) if e.get("selected")), key=lambda e: -e["excess_kwh"])


def _fact(metric: str, value: float, unit: str, aid: str, period: str | None = None, timestamp: str | None = None,
          evidence: list[str] | None = None) -> dict:
    return {"metric": metric, "value": round(float(value), 3), "unit": unit, "period": period, "timestamp": timestamp,
            "analysisId": aid, "evidence": evidence or []}


# ---------------------------------------------------------------- individual answers
def _max_month(ag, aid, lowest=False):
    m = (min if lowest else max)(ag["month"], key=ag["month"].get)
    y, mm = int(m[:4]), int(m[5:7])
    word = "aşağı" if lowest else "yüksək"
    first, last = min(ag["day"]), max(ag["day"])
    partial = (first[:7] == m and first[8:] != "01") or (last[:7] == m and int(last[8:]) < calendar.monthrange(y, mm)[1])
    note = " (Qeyd: bu ay datasetdə tam deyil.)" if partial else ""
    text = f"Ən {word} aylıq istehlak: **{MONTH_AZ[mm - 1]} {y}** — {_fmt(ag['month'][m])} kVt·saat.{note}"
    return text, [_fact("max_monthly_energy" if not lowest else "min_monthly_energy", ag["month"][m], "kWh", aid, period=m)]


def _max_day(ag, aid, lowest=False):
    d = (min if lowest else max)(ag["day"], key=ag["day"].get)
    word = "aşağı" if lowest else "yüksək"
    return (f"Ən {word} günlük istehlak: **{_day_label(d)}** — {_fmt(ag['day'][d])} kVt·saat.",
            [_fact("max_daily_energy" if not lowest else "min_daily_energy", ag["day"][d], "kWh", aid, period=d)])


def _peak_hour(ag, series, aid):
    t = series["ts"][ag["peak_i"]]
    return (f"Ən yüksək saatlıq yük: **{_hour_label(t)}** — {_fmt(ag['peak'])} kVt·saat (həmin saatda orta güc ≈ {_fmt(ag['peak'])} kW).",
            [_fact("max_hourly_power", ag["peak"], "kW", aid, timestamp=t)])


def _hours_of_day(ag, aid):
    top = sorted(ag["hod"], key=lambda h: -ag["hod"][h])[:3]
    low = min(ag["hod"], key=ag["hod"].get)
    parts = ", ".join(f"{h:02d}:00–{(h + 1) % 24:02d}:00 (orta {_fmt(ag['hod'][h])} kVt·saat)" for h in top)
    text = (f"Günün ən çox enerji sərf olunan saatları (bütün günlər üzrə orta): {parts}. "
            f"Ən az: {low:02d}:00–{(low + 1) % 24:02d}:00 (orta {_fmt(ag['hod'][low])} kVt·saat).")
    return text, [_fact("mean_energy_by_hour_of_day", ag["hod"][h], "kWh", aid, period=f"{h:02d}:00") for h in top]


def _largest_waste(res, series, aid, by_month=False):
    off = _official(res)
    if not off:
        return "Bu analizdə rəsmi israf tapıntısı yoxdur — artıq istehlak aşkarlanmayıb.", [_fact("official_findings", 0, "count", aid)]
    if by_month and series:
        bym = _event_excess_by(series, res, lambda t: t[:7])
        if bym:
            m = max(bym, key=bym.get)
            return (f"Ən çox artıq istehlak (israf) olan ay: **{MONTH_AZ[int(m[5:7]) - 1]} {m[:4]}** — {_fmt(bym[m])} kVt·saat "
                    f"(rəsmi tapıntıların həmin aydakı saatları üzrə, üst-üstə düşmələr bir dəfə sayılıb).",
                    [_fact("max_monthly_excess", bym[m], "kWh", aid, period=m)])
    e = off[0]
    rel = f", gözləniləndən {_fmt(100 * e['rel_excess'], 0)}% çox" if e.get("rel_excess") else ""
    return (f"Ən böyük artıq istehlak (israf): **{e['eid']}** — {_day_label(e['start'][:10])} — {_day_label(e['end'][:10])}, "
            f"{e['daypart']}; {_fmt(e['excess_kwh'])} kVt·saat{rel}. Səbəb hələ təsdiqlənməyib (fərziyyə: {e['hypothesis']['cause']}).",
            [_fact("max_excess_finding", e["excess_kwh"], "kWh", aid, period=f"{e['start'][:10]}..{e['end'][:10]}", evidence=[e["eid"]])])


def _count(res, aid):
    off = _official(res)
    cand = len(res.get("events", []))
    hi = sum(1 for e in off if e["confidence"] >= 0.7)
    text = (f"Rəsmi siyahıda **{len(off)} tapıntı** var (ən çoxu 25). Onlardan {hi}-i yüksək etibarlıdır (≥ 0,7). "
            f"Ümumi aşkarlanan artıq istehlak {_fmt(res['kpis']['excess_kwh'])} kVt·saat.")
    if cand > len(off):
        text += f" Daxili yoxlama üçün {cand} namizəd saxlanılıb, amma rəsmi siyahıya yalnız seçilmişlər daxildir."
    return text, [_fact("official_findings", len(off), "count", aid), _fact("total_excess", res["kpis"]["excess_kwh"], "kWh", aid)]


def _weekend(res, series, aid):
    if not series:
        return None
    wk = _event_excess_by(series, res, lambda t: "weekend" if _dt(t).weekday() >= 5 else "weekday")
    v = wk.get("weekend", 0.0)
    act = sum(a for t, a in zip(series["ts"], series["actual"]) if a is not None and _dt(t).weekday() >= 5)
    text = (f"Həftəsonu (şənbə–bazar) rəsmi tapıntıların saatlarında aşkarlanan artıq istehlak: **{_fmt(v)} kVt·saat**. "
            f"Həftəsonlarının ümumi faktiki istehlakı {_fmt(act)} kVt·saat-dır.")
    if v <= 0:
        text = f"Həftəsonları üçün rəsmi tapıntılarda artıq istehlak aşkarlanmayıb. Həftəsonlarının ümumi faktiki istehlakı {_fmt(act)} kVt·saat-dır."
    return text, [_fact("weekend_excess", v, "kWh", aid), _fact("weekend_actual", act, "kWh", aid)]


def _total(res, ag, aid):
    k = res["kpis"]
    p = res["dataset_period"]
    return (f"Ümumi ölçülmüş istehlak ({_day_label(p['start'][:10])} — {_day_label(p['end'][:10])}): **{_fmt(ag['total'] if ag else k['total_kwh'])} kVt·saat**. "
            f"Model üzrə gözlənilən {_fmt(k['expected_kwh'])} kVt·saat; rəsmi tapıntılarda aşkarlanan artıq istehlak {_fmt(k['excess_kwh'])} kVt·saat.",
            [_fact("total_energy", ag["total"] if ag else k["total_kwh"], "kWh", aid, period=f"{p['start'][:10]}..{p['end'][:10]}"),
             _fact("total_excess", k["excess_kwh"], "kWh", aid)])


# ---------------------------------------------------------------- entry point
def classify(q: str) -> str | None:
    """The deterministic intent of a question, or None when it needs the language model."""
    s = norm(q)
    if _REASON.search(s) or len(s) > 220:
        return None
    waste = bool(_WASTE.search(s))
    energy = bool(_ENERGY.search(s))
    sup_max, sup_min = bool(_MAX.search(s)), bool(_MIN.search(s))
    if _COUNT.search(s) and re.search(r"(problem|tapinti|anomal|hadise)", s) and not _WEEKEND.search(s):
        return "count"
    if _WEEKEND.search(s) and waste:
        return "weekend_waste"
    if _WORST.search(s) and (energy or waste or _MONTH.search(s) or _DAY.search(s)):
        return "worst"
    if waste and (sup_max or _WHEN.search(s)) and not _COUNT.search(s):
        return "waste_month" if _MONTH.search(s) else "waste_max"
    if (energy or _HOUR.search(s)) and (sup_max or sup_min):
        low = sup_min and not sup_max
        if _HOUR.search(s) and re.search(r"\b(ilin|gunun|hansi saat|saatlarinda|saatlarda)\b", s):
            return "hours_low" if low else "hours"
        if _HOUR.search(s):
            return "peak_hour"
        if _MONTH.search(s):
            return "month_low" if low else "month"
        if _DAY.search(s):
            return "day_low" if low else "day"
        return "consumption_overview"
    if energy and _TOTAL.search(s) and not waste:
        return "total"
    return None


def answer(q: str, res: dict | None, series: dict | None) -> dict | None:
    """{"intent", "text", "facts"} for a recognised numerical question, else None."""
    intent = classify(q)
    if intent is None:
        return None
    if res is None:
        return {"intent": intent, "facts": [],
                "text": "Hələ aktiv analiz yoxdur, ona görə bu suala rəqəmlə cavab verə bilmərəm. "
                        "Dataset yükləyin (/data) — analiz bitən kimi dəqiq hesablanmış cavab verəcəyəm."}
    aid = res["analysis_id"]
    ag = aggregates(series) if series else None
    need_series = intent not in ("count", "waste_max", "total")
    if need_series and not ag:
        return {"intent": intent, "facts": [], "text": "Bu analizin saatlıq məlumatı əlçatan deyil, ona görə dəqiq hesablaya bilmirəm."}
    parts: list[str] = []
    facts: list[dict] = []

    def add(r):
        if r:
            parts.append(r[0])
            facts.extend(r[1])

    if intent == "month":
        add(_max_month(ag, aid))
    elif intent == "month_low":
        add(_max_month(ag, aid, lowest=True))
    elif intent == "day":
        add(_max_day(ag, aid))
    elif intent == "day_low":
        add(_max_day(ag, aid, lowest=True))
    elif intent == "peak_hour":
        add(_peak_hour(ag, series, aid))
    elif intent in ("hours", "hours_low"):
        add(_hours_of_day(ag, aid))
        add(_peak_hour(ag, series, aid))
    elif intent == "consumption_overview":
        add(_max_month(ag, aid))
        add(_max_day(ag, aid))
        add(_peak_hour(ag, series, aid))
    elif intent == "waste_max":
        add(_largest_waste(res, series, aid))
    elif intent == "waste_month":
        add(_largest_waste(res, series, aid, by_month=True))
    elif intent == "worst":
        parts.append("“Ən pis” iki mənada başa düşülə bilər, ona görə hər ikisini göstərirəm:")
        add(_max_month(ag, aid))
        add(_max_day(ag, aid))
        add(_largest_waste(res, series, aid))
    elif intent == "count":
        add(_count(res, aid))
    elif intent == "weekend_waste":
        add(_weekend(res, series, aid))
    elif intent == "total":
        add(_total(res, ag, aid))
    if not parts:
        return None
    parts.append(SOURCE)
    return {"intent": intent, "text": "\n\n".join(parts), "facts": facts}


def ai_answer_dict(text: str, facts: list[dict]) -> dict[str, Any]:
    """The chat's answer shape for a deterministic analytics answer."""
    return {"answer_az": text, "summary": "", "evidence_ids": sorted({x for f in facts for x in f.get("evidence", [])}),
            "possible_causes": [], "recommendations": [], "verification_actions": [], "limitations": [],
            "data_provenance": ["Ölçülmüş məlumat əsasında hesablanıb"], "suggested_followups": [], "analytics": facts}
