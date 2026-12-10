"""Display-only validation benchmarks: a reference result is shown NEXT TO the model result, never fed into it."""
from __future__ import annotations

import json
from pathlib import Path

_FILE = Path(__file__).with_name("reference_benchmarks.json")


def benchmark_for(fingerprint: str, official_kwh: float, official_n: int) -> dict | None:
    try:
        ref = json.loads(_FILE.read_text(encoding="utf-8")).get(fingerprint)
    except (OSError, ValueError):
        return None
    if not ref:
        return None
    return {**ref, "model_kwh": official_kwh, "model_findings": official_n,
            "model_share_of_reference_pct": official_kwh / ref["total_kwh"] * 100 if ref.get("total_kwh") else None,
            "difference_kwh": official_kwh - ref["total_kwh"],
            "note": "Referans göstəricisi müqayisə üçündür; saytdakı bütün rəqəmlər modelin faktiki hesablamasıdır."}
