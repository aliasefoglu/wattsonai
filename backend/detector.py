"""Wattson AI — standalone detector (no frontend, no LLM required).

Usage:
  python detector.py DATASET.xlsx [--equipment EQUIP.xlsx] [--out DIR] [--floors 12 --rooms 55]
  python detector.py DATASET.xlsx --validate 8      # also run synthetic validation (slow)

Writes tapintilar.xlsx / tapintilar.csv (official 7-column table, <=25 rows), result.json,
cleaned_with_baseline.csv into the output directory and prints the findings.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass

from energenius.config import BuildingConfig, DetectionConfig  # noqa: E402
from energenius.pipeline import STAGES, run_analysis  # noqa: E402
from energenius.savings import SavingsSettings  # noqa: E402


def main() -> int:
    ap = argparse.ArgumentParser(description="Wattson AI energy waste detector")
    ap.add_argument("dataset")
    ap.add_argument("--equipment")
    ap.add_argument("--out")
    ap.add_argument("--floors", type=int, default=12)
    ap.add_argument("--rooms", type=int, default=55)
    ap.add_argument("--area", type=float, default=18600)
    ap.add_argument("--staff", type=int, default=1600)
    ap.add_argument("--work-start", type=int, default=8)
    ap.add_argument("--work-end", type=int, default=18)
    ap.add_argument("--tariff", type=float, default=None, help="AZN/kWh (optional, user-supplied)")
    ap.add_argument("--min-confidence", type=float, default=None)
    ap.add_argument("--validate", type=int, default=0, help="number of synthetic scenarios")
    a = ap.parse_args()
    data = Path(a.dataset).read_bytes()
    eq = (Path(a.equipment).read_bytes(), Path(a.equipment).name) if a.equipment else None
    bcfg = BuildingConfig(floors=a.floors, rooms_per_floor=a.rooms, gross_area_m2=a.area, staff_count=a.staff,
                          work_start_hour=a.work_start, work_end_hour=a.work_end)
    dcfg = DetectionConfig()
    if a.min_confidence is not None:
        dcfg.min_confidence = a.min_confidence
    labels = dict(STAGES)

    def prog(stage, status, info=None):
        if status == "done":
            print(f"  ✓ {labels.get(stage, stage)}")

    print(f"Analiz: {a.dataset}")
    res = run_analysis(data, Path(a.dataset).name, bcfg, dcfg, eq, SavingsSettings(tariff_azn_per_kwh=a.tariff),
                       progress=prog, out_dir=Path(a.out) if a.out else None)
    k = res["kpis"]
    print(f"\nDövr: {res['dataset_period']['start']} — {res['dataset_period']['end']}")
    print(f"Ümumi istehlak: {k['total_kwh']:,.1f} kVt·saat | Aşkarlanan artıq: {k['excess_kwh']:,.1f} kVt·saat "
          f"({(k['waste_share'] or 0) * 100:.1f}%) | Tapıntı: {k['events_selected']} (namizəd: {k['events_candidates']})")
    print("\n№  Başlanğıc   Son         Günün hissəsi   Artıq kVt·saat  Etibar  Sübut ID")
    sel = sorted([e for e in res["events"] if e["selected"]], key=lambda e: e["start"])
    for i, e in enumerate(sel, 1):
        print(f"{i:<3}{e['start']}  {e['end']}  {e['daypart']:<15} {e['excess_kwh']:>14,.1f}  {e['confidence']:.2f}    {e['eid']}")
    print(f"\nNəticələr: {res['_dir']}")
    print(f"Müddət: {res['timings_s']['total']} s  ({json.dumps(res['timings_s'])})")
    if a.validate:
        from energenius.features import build_features
        from energenius.ingest import ingest
        from energenius.preprocess import clean
        from energenius.validation import run_synthetic
        f = build_features(clean(ingest(data, Path(a.dataset).name), bcfg).frame, bcfg)
        print(f"\nSintetik yoxlama ({a.validate} ssenari)...")
        v = run_synthetic(f, a.validate, bcfg=bcfg, dcfg=dcfg,
                          progress=lambda s, m: print(f"  ssenari {s}: P={m['precision']:.2f} R={m['recall']:.2f} "
                                                      f"F1={m['f1']:.2f} ±30%={m['energy_within_30']:.2f} ({m['n_pred']}/{m['n_true']})"))
        out = Path(res["_dir"]) / "synthetic_validation.json"
        out.write_text(json.dumps(v, ensure_ascii=False, default=str, indent=1), encoding="utf-8")
        print("Cəm:", json.dumps(v["aggregate"]), "\nNövlər üzrə recall:", json.dumps(v["recall_by_type"], ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
