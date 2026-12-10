"""V2 savings: energy and money kept separate, three editable scenarios, detection-aware temporary savings.

  energy saving (kWh) = preventable eligible waste (kWh) x implementation rate x category factor   (both in [0, 1])
  money (AZN)         = energy saving (kWh) x tariff (AZN/kWh)

Changing the tariff changes only money. Rates are demonstration assumptions, not guarantees.
Temporary anomalies: only the energy AFTER (first causal detection + repair time) is preventable; energy before a
fix could have been completed is never shown as savings. Where causal replay could not measure the detection day,
an assumed lag is used and labelled as an assumption.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from .config import IntelligenceConfig
from .types import Candidate

COMFORT = {
    "schedule": "Komforta təsiri yoxdur: yalnız boş və ya aşağı doluluqlu saatlar; növbətçi və kritik zonalar aktiv qalır.",
    "night_baseload": "Server, təhlükəsizlik, zəruri ventilyasiya və donmadan qorunma yükləri saxlanılmalıdır.",
    "low_occupancy_full_load": "Mövcud insanların zonaları üçün komfort qorunur (zonal idarəetmə).",
    "temporary": "Komfort hədəfləri (soyutma 24–25 °C, isitmə 20–21 °C) saxlanılmaqla nasazlığın aradan qaldırılması.",
}


def preventable(c: Candidate, led: pd.DataFrame, f: pd.DataFrame, cfg: IntelligenceConfig) -> dict:
    col = "recurring_alloc_kwh" if c.detector == "recurring" else "temporary_alloc_kwh"
    alloc = led[col].values[c.rows]
    if c.detector == "recurring":
        return {"preventable_kwh": float(alloc.sum()), "basis": "Cədvəl/rejim problemi: bütün ayrılmış enerji gələcəkdə qarşısı alına bilər.",
                "assumption": False}
    cd = c.evidence.get("causal_detection") or {}
    start = pd.Timestamp(c.start)
    if cd.get("detected") and cd.get("detected_on"):
        det_day = pd.Timestamp(cd["detected_on"])
        assumed = False
    else:
        det_day = start + pd.Timedelta(days=cfg.assumed_detection_lag_days)
        assumed = True
    fix_after = det_day + pd.Timedelta(days=cfg.repair_days)
    dates = f.part_date.values[c.rows]
    m = dates > np.datetime64(fix_after)
    return {"preventable_kwh": float(alloc[m].sum()), "event_start": c.start, "event_end": c.end,
            "first_detection": str(det_day.date()), "detection_measured": not assumed,
            "repair_days": cfg.repair_days, "intervention_complete_after": str(fix_after.date()),
            "not_preventable_kwh": float(alloc[~m].sum()),
            "basis": ("Aşkarlama günü kauzal təkrar oynatma ilə ölçülüb" if not assumed else
                      f"Aşkarlama günü ölçülə bilmədi — fərziyyə: başlanğıcdan {cfg.assumed_detection_lag_days} gün sonra"),
            "assumption": assumed}


def scenarios(official: list[Candidate], tariff: float | None, cfg: IntelligenceConfig) -> dict:
    rates = cfg.scenario_rates.model_dump()
    labels = {"conservative": "Konservativ", "base": "Baza", "optimistic": "Optimist"}
    out = {}
    elig_total = float(sum(c.excess_kwh for c in official))
    prev_total = float(sum(c.evidence.get("savings", {}).get("preventable_kwh", 0.0) for c in official))
    for k, rate in rates.items():
        items, kwh = [], 0.0
        for c in official:
            prev = float(c.evidence.get("savings", {}).get("preventable_kwh", 0.0))
            fac = cfg.category_rate_factor.get(c.rate_key, 1.0)
            eff = min(max(rate * fac, 0.0), 1.0)
            s = min(prev * eff, prev)
            kwh += s
            items.append({"fid": c.fid, "category": c.category_label, "eligible_kwh": c.excess_kwh, "preventable_kwh": prev,
                          "rate": eff, "saved_kwh": s, "saved_azn": s * tariff if tariff is not None else None})
        out[k] = {"label": labels[k], "implementation_rate": rate, "eligible_waste_kwh": elig_total,
                  "preventable_kwh": prev_total, "energy_saving_kwh": kwh,
                  "money_saving_azn": kwh * tariff if tariff is not None else None, "items": items}
    return {"scenarios": out, "tariff_azn_per_kwh": tariff, "rates_editable": True,
            "category_rate_factor": cfg.category_rate_factor, "comfort": COMFORT,
            "assumptions": [
                "İcra faizləri nümayiş fərziyyəsidir, zəmanətli qənaət deyil; hər biri 0–100% aralığında redaktə edilə bilər.",
                "Kateqoriya əmsalları: cədvəl problemləri BMS ayarı ilə həll olunur (1.0); gecə baza yükü (0.85) və aşağı doluluqda "
                "tam yük (0.8) əvvəlcə diaqnostika/zonal idarəetmə tələb edir.",
                f"Müvəqqəti nasazlıqlar: yalnız ilk aşkarlama + {cfg.repair_days} günlük təmir müddətindən sonrakı enerji qənaət sayılır.",
                "Maliyyə qənaəti = enerji qənaəti × tarif; tarif dəyişəndə kVt·saat göstəriciləri dəyişmir.",
            ]}


def reprice(intel: dict, tariff: float) -> dict:
    """Money fields re-priced with a new tariff; every kWh value is untouched."""
    sv = intel.get("savings") or {}
    sv["tariff_azn_per_kwh"] = tariff
    for sc in (sv.get("scenarios") or {}).values():
        sc["money_saving_azn"] = sc["energy_saving_kwh"] * tariff
        for it in sc["items"]:
            it["saved_azn"] = it["saved_kwh"] * tariff
    for fnd in intel.get("official_findings", []):
        fnd["money_waste_azn"] = fnd["excess_kwh"] * tariff
    return intel
