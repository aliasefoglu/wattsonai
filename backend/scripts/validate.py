"""Reproducible synthetic validation on held-out random seeds.

Usage (from backend/):  python scripts/validate.py --seed 2026 --n 12 [--dataset path.xlsx]
Builds a waste-free synthetic building from the dataset (block bootstrap of clean residual days), injects
random waste events of 9 types with known truth, runs the full detector and scores it with the official
matching rules (period intersects, <=2x truth length, correct daypart, kWh within +-30%).
Seed 7 was used during development; other seeds are held out. Writes ../outputs/validation/seed_<seed>.json."""
import argparse
import json
import sys
import time
import warnings
from pathlib import Path

warnings.filterwarnings("ignore")
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from energenius.config import BuildingConfig  # noqa: E402
from energenius.features import build_features  # noqa: E402
from energenius.ingest import ingest  # noqa: E402
from energenius.preprocess import clean  # noqa: E402
from energenius.validation import run_synthetic  # noqa: E402

ROOT = HERE.parents[1]
ap = argparse.ArgumentParser()
ap.add_argument("--seed", type=int, default=2026)
ap.add_argument("--n", type=int, default=12)
ap.add_argument("--dataset", default=str(ROOT / "data/samples/Dataset_2025_ENERGY_AI_HACKATHON_v2.xlsx"))
a = ap.parse_args()
t0 = time.time()
b = BuildingConfig()
p = Path(a.dataset)
f = build_features(clean(ingest(p.read_bytes(), p.name), b).frame, b)
v = run_synthetic(f, a.n, seed=a.seed)
v["runtime_s"] = round(time.time() - t0, 1)
out = ROOT / "outputs" / "validation"
out.mkdir(parents=True, exist_ok=True)
(out / f"seed_{a.seed}.json").write_text(json.dumps(v, ensure_ascii=False, default=str, indent=1), encoding="utf-8")
for s in v["scenarios"]:
    print(f"scenario {s['scenario']:2d}: P={s['precision']:.2f} R={s['recall']:.2f} F1={s['f1']:.2f} kWh±30%={s['energy_within_30']:.2f} "
          f"(pred {s['n_pred']} / true {s['n_true']})")
print("AGGREGATE", json.dumps(v["aggregate"]))
print("RECALL_BY_TYPE", json.dumps(v["recall_by_type"], ensure_ascii=False))
print("ABLATION", json.dumps(v.get("ablation"), ensure_ascii=False))
print("runtime_s", v["runtime_s"])
