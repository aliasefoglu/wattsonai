"""Equipment-group cross-check. The annual sub-meter totals are NOT hourly telemetry: they are used only to check
whether each finding's size is physically plausible for the group that probably causes it, and to report intensity
indicators. A group's consumption is never counted as waste by itself."""
from __future__ import annotations

import re
import unicodedata

# each finding is attributed to ONE probable primary group (no double attribution); hypotheses, not measurements
PRIMARY = {"early_start": r"ahu|ventil|vav", "late_stop": r"ahu|ventil|vav", "nonwork_schedule": r"ahu|ventil|vav",
           "holiday_morning": r"ahu|ventil|vav", "event_day": r"ahu|ventil|vav", "night_schedule": r"ahu|ventil|vav",
           "baseload_step": r"server", "hvac_cooling": r"ciller|chiller|vrf|soyut", "hvac_heating": r"isitme|qazan|nasos"}


def _norm(s: str) -> str:
    s = unicodedata.normalize("NFKD", s.lower().replace("ı", "i").replace("ə", "e"))
    return "".join(c for c in s if not unicodedata.combining(c))


def _num(s: str | None) -> float | None:
    if not s:
        return None
    m = re.search(r"\d[\d\s.,]*", s)
    if not m:
        return None
    try:
        return float(m.group(0).replace(" ", "").replace(",", "."))
    except ValueError:
        return None


def crosscheck(equip: list[dict], intel: dict, bcfg, meta: dict | None) -> dict:
    meta = meta or {}
    area = next((_num(v) for k, v in meta.items() if "sah" in _norm(k)), None) or float(bcfg.gross_area_m2)
    staff = next((_num(v) for k, v in meta.items() if "isci" in _norm(k)), None) or float(bcfg.staff_count)
    total = sum(float(r["kwh"]) for r in equip)
    hourly_total = (intel.get("totals") or {}).get("total_consumption_kwh")
    by_cat: dict[str, float] = {}
    for x in intel.get("official_findings") or []:
        c = x["category"]
        if c == "hvac_period":
            c = "hvac_cooling" if (x["evidence"].get("mean_temp_c") or 20) >= 15 else "hvac_heating"
        by_cat[c] = by_cat.get(c, 0.0) + x["excess_kwh"]
    rows = []
    for r in equip:
        g = _norm(str(r["group"]))
        cats = [c for c, p in PRIMARY.items() if re.search(p, g)]
        related = sum(by_cat.get(c, 0.0) for c in cats)
        kwh = float(r["kwh"])
        rows.append({
            "group": r["group"], "annual_kwh": kwh, "share_pct": kwh / total * 100 if total else None,
            "kwh_per_m2": kwh / area if area else None, "kwh_per_staff": kwh / staff if staff else None,
            "related_finding_categories": list(cats), "related_findings_kwh": related,
            "related_share_of_group_pct": related / kwh * 100 if kwh else None,
            "plausible": related <= kwh,
            "note": ("Tapıntıların ehtimal olunan səbəbi bu qrupdadırsa, onların həcmi qrupun illik istehlakının "
                     f"{related / kwh:.0%}-i edir." if related and kwh else "Bu qrupa aid edilən rəsmi tapıntı yoxdur."),
        })
    return {
        "area_m2": area, "staff": staff, "equipment_total_kwh": total, "hourly_total_kwh": hourly_total,
        "matches_hourly_total": (abs(total - hourly_total) / hourly_total < 0.005) if hourly_total else None,
        "intensity_kwh_per_m2": (hourly_total or total) / area if area else None,
        "groups": rows,
        "note": ("Avadanlıq qruplarının illik istehlakı saatlıq telemetriya deyil: yalnız tapıntıların fiziki cəhətdən mümkün olub-olmadığını "
                 "yoxlamaq üçün istifadə olunur. Qrupun istehlakı avtomatik israf sayılmır."),
    }
