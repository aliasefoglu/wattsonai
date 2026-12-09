"""One electricity tariff for every money figure of the app (dashboard, savings, findings, alerts, chat, exports).

Money = energy (kWh) x tariff (AZN/kWh). Changing the tariff never touches measurements, detection or kWh savings:
it only re-prices them. Values are kept unrounded; rounding to 2 decimals happens only for display / totals
(round_money), never per finding before summing.

The default is the demonstration tariff the user supplied (12.5 qepik/kWh, category 3.2.2 "Diger ...",
Azerbaijan Tariff Council decision of 29.12.2024). Its legal applicability and effective period for a particular
customer must be checked: the app labels it as a demonstration default, not as the confirmed tariff of the building.
"""
from __future__ import annotations

import json
import os
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path

from pydantic import BaseModel, Field

DEFAULT_AZN_PER_KWH = float(os.environ.get("WATTSON_TARIFF_AZN_PER_KWH", "0.125"))
DEFAULT_META = {
    "category": "3.2.2. Digər, o cümlədən avtomobillərə elektrik enerjisinin satışını həyata keçirən elektrik doldurma məntəqələri",
    "source": "Azərbaycan Respublikası Tarif (qiymət) Şurasının 29.12.2024-cü il tarixli qərarı",
    "status": "Nümayiş üçün standart tarif — binaya tətbiq olunan rəsmi tarif və qüvvədə olma müddəti ayrıca yoxlanılmalıdır",
}


class TariffIn(BaseModel):
    azn_per_kwh: float = Field(..., gt=0, le=10)
    label: str | None = Field(None, max_length=200)


def _file(base: Path) -> Path:
    return Path(base) / "tariff.json"


def get(base) -> dict:
    """The selected tariff of a workspace (falls back to the default)."""
    try:
        raw = json.loads(_file(Path(base)).read_text(encoding="utf-8"))
        v = float(raw.get("azn_per_kwh"))
        if 0 < v <= 10:
            return {"azn_per_kwh": v, "qepik_per_kwh": round(v * 100, 4), "is_default": False,
                    "label": raw.get("label") or "İstifadəçi tərəfindən seçilib", **{k: DEFAULT_META[k] for k in ("source",)},
                    "category": raw.get("label") or "İstifadəçi tərəfindən daxil edilib", "status": "İstifadəçi tərəfindən seçilmiş tarif"}
    except Exception:  # noqa: BLE001 — missing or invalid file -> default
        pass
    return {"azn_per_kwh": DEFAULT_AZN_PER_KWH, "qepik_per_kwh": round(DEFAULT_AZN_PER_KWH * 100, 4), "is_default": True,
            "label": "Standart nümayiş tarifi", **DEFAULT_META}


def put(base, t: TariffIn) -> dict:
    p = _file(Path(base))
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps({"azn_per_kwh": t.azn_per_kwh, "label": t.label}, ensure_ascii=False), encoding="utf-8")
    return get(base)


def reset(base) -> dict:
    try:
        _file(Path(base)).unlink()
    except FileNotFoundError:
        pass
    return get(base)


def round_money(x: float | None) -> float | None:
    """Commercial rounding to 2 decimals (half-up, no binary float surprises such as 2.675 -> 2.67)."""
    if x is None:
        return None
    return float(Decimal(repr(float(x))).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def money(kwh: float | None, azn_per_kwh: float) -> float | None:
    """Unrounded AZN for an energy amount; round only the final displayed figure."""
    if kwh is None:
        return None
    return float(kwh) * float(azn_per_kwh)
