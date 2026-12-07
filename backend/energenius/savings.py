"""Energy and financial savings engine.

Layers (kept separate, never summed blindly):
 1. detected historical excess (sum of selected findings)
 2. technically recoverable excess = each finding assigned to exactly ONE intervention,
    multiplied by that intervention's recovery factor (scenario-dependent)
 3. additional simulation-based savings on hours NOT covered by any finding
    (occupancy-aware control) — labelled as assumption/simulation
Overlap control: hourly eligibility masks. Each hour can contribute to at most one
intervention, so the total can never exceed the eligible energy budget.
No tariff, price or emission factor is invented: missing values are reported as missing.
"""
from __future__ import annotations

from typing import Any

import numpy as np
import pandas as pd
from pydantic import BaseModel, Field

SCENARIOS = {
    "conservative": {"label": "Ehtiyatlı", "factor": 0.75},
    "base": {"label": "Əsas", "factor": 1.0},
    "optimistic": {"label": "Optimist", "factor": 1.15},
}

INTERVENTIONS = {
    "schedule": {
        "name": "Təqvimə bağlı 'boş bina' rejimi və cədvəl nəzarəti",
        "applies": "Qeyri-iş günləri, gecə, səhər tezdən və axşam tapıntıları",
        "recovery": 0.80, "difficulty": "Aşağı", "comfort": "Təsirsiz (yalnız boş saatlar)",
    },
    "cooling": {
        "name": "Soyutma sisteminin (çiller/VRF) diaqnostikası və COP monitorinqi",
        "applies": "İsti havada iş saatları tapıntıları",
        "recovery": 0.70, "difficulty": "Orta", "comfort": "Komfort qorunur (24–25 °C hədəf)",
    },
    "heating": {
        "name": "Fərdi qızdırıcılara nəzarət və zonal isitmə balansı",
        "applies": "Soyuq havada iş saatları tapıntıları",
        "recovery": 0.60, "difficulty": "Orta", "comfort": "Komfort qorunur (20–21 °C hədəf)",
    },
    "deadband": {
        "name": "İsitmə/soyutma deadband və keçid kilidi (interlock)",
        "applies": "Keçid mövsümündə iş saatları tapıntıları",
        "recovery": 0.70, "difficulty": "Aşağı–orta", "comfort": "Komfort qorunur (deadband daxilində)",
    },
    "baseload": {
        "name": "Bütün gün sabit yükün araşdırılması (söndürülməyən avadanlıq)",
        "applies": "'Bütün gün' və digər tapıntılar",
        "recovery": 0.60, "difficulty": "Orta", "comfort": "Təsirsiz",
    },
}


class SavingsSettings(BaseModel):
    tariff_azn_per_kwh: float | None = Field(None, ge=0, le=10)
    emission_factor_kg_per_kwh: float | None = Field(None, ge=0, le=3)
    recovery_overrides: dict[str, float] = Field(default_factory=dict)
    implementation_cost_azn: dict[str, float] = Field(default_factory=dict)
    occupancy_control_enabled: bool = True
    occupancy_lighting_share: float = Field(0.103, ge=0, le=1)   # from equipment file if present
    occupancy_control_reduction: float = Field(0.25, ge=0, le=0.9)  # assumption: share of lighting/plug load avoidable in low-occupancy hours
    low_occupancy_ratio: float = Field(0.6, ge=0, le=1)  # working hour counted as low-occupancy below this share of typical


def assign_intervention(ev: dict) -> str:
    dp = ev["daypart"]
    t = ev["context"]["mean_temp_c"]
    if dp in ("qeyri-iş günü", "gecə", "səhər tezdən", "axşam"):
        return "schedule"
    if dp == "iş saatları":
        if t >= 22:
            return "cooling"
        if t <= 10:
            return "heating"
        return "deadband"
    return "baseload"


def compute_savings(events: list[dict], f: pd.DataFrame, expected: pd.Series, settings: SavingsSettings,
                    event_rows: dict[str, list[int]], equipment: list[dict] | None) -> dict[str, Any]:
    sel = [e for e in events if e["selected"]]
    total_kwh = float(f.energy_kwh.sum())
    days = max(f.ts.dt.normalize().nunique(), 1)
    annualise = 365.0 / days
    covered = np.zeros(len(f), dtype=bool)
    per_int: dict[str, dict] = {}
    for e in sel:
        key = assign_intervention(e)
        rows = np.array(event_rows.get(e["eid"], []), dtype=int)
        rows = rows[~covered[rows]] if len(rows) else rows
        share_new = len(rows) / max(len(event_rows.get(e["eid"], [])), 1)
        covered[rows] = True
        eligible = max(e["excess_kwh"], 0) * share_new
        d = per_int.setdefault(key, {"key": key, **INTERVENTIONS[key], "eligible_kwh": 0.0, "events": [],
                                     "eligible_low_kwh": 0.0, "eligible_high_kwh": 0.0})
        d["eligible_kwh"] += eligible
        d["eligible_low_kwh"] += max(e["excess_low_kwh"], 0) * share_new
        d["eligible_high_kwh"] += max(e["excess_high_kwh"], 0) * share_new
        d["events"].append(e["eid"])
    detected = float(sum(max(e["excess_kwh"], 0) for e in sel))

    # Simulation-based: occupancy-aware control in low-occupancy working hours not covered by findings.
    sim = None
    if settings.occupancy_control_enabled and f.has_occupancy.any():
        wh = f.is_work_hour.astype(bool) & f.valid_energy.astype(bool) & ~covered
        all_wh = f.is_work_hour.astype(bool)
        typical = f.hour.map(f.occupancy[all_wh].groupby(f.hour[all_wh]).median()).fillna(1).clip(lower=1)
        low = wh & (f.occupancy < settings.low_occupancy_ratio * typical)
        base_kwh = float(np.minimum(f.energy_kwh[low], expected[low]).sum())
        empty_share = (1 - (f.occupancy[low] / typical[low]).clip(0, 1)).mean() if low.any() else 0
        eligible = base_kwh * settings.occupancy_lighting_share * float(empty_share)
        sim = {"key": "occupancy", "name": "İnsan sayına əsaslanan işıqlandırma/rozetka idarəsi (simulyasiya)",
               "applies": f"Aşağı doluluqlu iş saatları ({int(low.sum())} saat, tapıntılardan kənar)",
               "recovery": settings.occupancy_control_reduction, "difficulty": "Orta",
               "comfort": "Gecikmə taymeri və əl ilə idarə ilə komfort qorunur",
               "eligible_kwh": eligible, "eligible_low_kwh": eligible * 0.5, "eligible_high_kwh": eligible * 1.5,
               "events": [], "provenance": "Simulyasiya / Fərziyyə",
               "assumption": f"Avadanlıq payı {settings.occupancy_lighting_share:.1%} × boş yer payı × azalma {settings.occupancy_control_reduction:.0%}"}
    rows = list(per_int.values()) + ([sim] if sim else [])
    scen_out = {}
    for sk, sv in SCENARIOS.items():
        items = []
        for r in rows:
            rec = settings.recovery_overrides.get(r["key"], r["recovery"])
            rec_s = min(rec * sv["factor"], 0.95)
            base_e = r["eligible_low_kwh"] if sk == "conservative" else (r["eligible_high_kwh"] if sk == "optimistic" else r["eligible_kwh"])
            base_e = min(base_e, r["eligible_high_kwh"]) if sk != "optimistic" else base_e
            saved = base_e * rec_s
            annual = saved * annualise
            cost = settings.implementation_cost_azn.get(r["key"])
            money = annual * settings.tariff_azn_per_kwh if settings.tariff_azn_per_kwh is not None else None
            items.append({"key": r["key"], "name": r["name"], "eligible_kwh": base_e, "recovery": rec_s,
                          "saved_kwh": saved, "annual_kwh": annual, "annual_azn": money,
                          "implementation_cost_azn": cost,
                          "payback_years": (cost / money) if (cost is not None and money) else None,
                          "co2_kg": annual * settings.emission_factor_kg_per_kwh if settings.emission_factor_kg_per_kwh is not None else None,
                          "provenance": r.get("provenance", "Model tərəfindən hesablanıb")})
        tot = sum(i["annual_kwh"] for i in items)
        scen_out[sk] = {"label": sv["label"], "items": items, "total_annual_kwh": tot,
                        "total_annual_azn": (tot * settings.tariff_azn_per_kwh) if settings.tariff_azn_per_kwh is not None else None,
                        "share_of_consumption": tot / (total_kwh * annualise) if total_kwh else None}
    return {
        "detected_excess_kwh": detected,
        "recoverable_base_kwh": sum(i["saved_kwh"] for i in scen_out["base"]["items"] if i["key"] != "occupancy"),
        "interventions": rows, "scenarios": scen_out, "annualisation_factor": annualise,
        "tariff_azn_per_kwh": settings.tariff_azn_per_kwh,
        "tariff_status": "İstifadəçi tərəfindən daxil edilib" if settings.tariff_azn_per_kwh is not None else "Məlumat daxil edilməyib",
        "emission_status": "İstifadəçi tərəfindən daxil edilib" if settings.emission_factor_kg_per_kwh is not None else "Məlumat daxil edilməyib",
        "overlap_method": "Saatlıq uyğunluq maskaları: hər saat ən çox bir tədbirə aid edilir; simulyasiya qənaəti yalnız tapıntılardan kənar saatlara tətbiq olunur.",
        "settings": settings.model_dump(),
    }
