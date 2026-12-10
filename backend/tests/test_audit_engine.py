"""Wattson Audit Engine: schedule waste with natural experiments, 24 h base-load step, ledger, savings, invariance.

All data is synthetic (no confidential dataset, no reference numbers). Faults are injected with known size; the tests
check that the engine finds them, sizes them within a tolerance, does not find faults in a clean building, never
double counts, and is invariant to row order and file name.
"""
import numpy as np
import pandas as pd
import pytest

from conftest import synthetic_hourly
from energenius.audit import AuditConfig, run_audit, scenario_savings
from energenius.config import BuildingConfig
from energenius.features import build_features
from energenius.ingest import ingest
from energenius.preprocess import clean

DAYS = 210
EARLY = 18.0      # kWh/h injected at 06-07 on working days (except a two-week control period)
STEP = 9.0        # kWh/h injected 24 h a day for 56 days


def _base(seed=5):
    df = synthetic_hourly(days=DAYS, seed=seed)
    nonwork = df.day_type != "İş günü"
    df.loc[nonwork, "energy_kwh"] = (df.loc[nonwork, "energy_kwh"] - 7).round(2)   # remove the built-in weekend excess
    return df


def _faulty(seed=5):
    df = _base(seed)
    ts = pd.to_datetime(df.datetime)
    wd = df.day_type == "İş günü"
    control = (ts >= "2025-03-03") & (ts < "2025-03-17")
    early = wd & ts.dt.hour.isin([6, 7]) & ~control
    df.loc[early, "energy_kwh"] += EARLY
    step = (ts >= "2025-05-05") & (ts < "2025-06-30")
    df.loc[step, "energy_kwh"] += STEP
    df["energy_kwh"] = df.energy_kwh.round(2)
    truth = {"early_start": EARLY * int(early.sum()), "baseload_step": STEP * int(step.sum())}
    return df, truth


def _audit(df, name="syn.csv", cfg=None):
    bcfg = BuildingConfig()
    ing = ingest(df.to_csv(index=False).encode(), name)
    f = build_features(clean(ing, bcfg).frame, bcfg)
    return run_audit(f, bcfg, ing.fingerprint, 0.125, cfg=cfg, meta=ing.metadata)


@pytest.fixture(scope="module")
def faulty():
    df, truth = _faulty()
    return df, truth, _audit(df)


def _by_cat(out):
    res = {}
    for x in out["intel"]["official_findings"]:
        res[x["category"]] = res.get(x["category"], 0.0) + x["excess_kwh"]
    return res


def test_injected_faults_found_and_sized(faulty):
    _, truth, out = faulty
    cats = _by_cat(out)
    for k, v in truth.items():
        assert k in cats, f"{k} not found: {cats}"
        assert abs(cats[k] - v) / v < 0.25, (k, cats[k], v)


def test_clean_building_has_no_schedule_or_step_waste():
    out = _audit(_base(seed=11))
    cats = _by_cat(out)
    total = out["intel"]["totals"]["total_consumption_kwh"]
    assert "baseload_step" not in cats
    assert sum(cats.values()) < 0.01 * total, cats


def test_ledger_no_double_counting(faulty):
    _, _, out = faulty
    chk = out["intel"]["ledger_checks"]
    assert chk["per_interval_within_eligible"] and chk["official_matches_ledger"]
    led = out["ledger"]
    official = sum(x["excess_kwh"] for x in out["intel"]["official_findings"])
    assert abs(official - out["intel"]["totals"]["official_kwh"]) < 1e-6
    assert len(out["intel"]["official_findings"]) <= AuditConfig().max_findings
    assert led is not None


def test_events_and_expected_are_consistent(faulty):
    df, _, out = faulty
    sel = [e for e in out["events"] if e["selected"]]
    assert abs(sum(e["excess_kwh"] for e in sel) - out["intel"]["totals"]["official_kwh"]) < 1e-3
    exp = np.asarray(out["expected"], dtype=float)
    assert np.all(np.isfinite(exp))
    actual = df.energy_kwh.sum()
    assert abs((actual - exp.sum()) - out["intel"]["totals"]["official_kwh"]) < 1.0


def test_row_order_and_file_name_invariance(faulty):
    df, _, out = faulty
    shuffled = df.sample(frac=1.0, random_state=1).reset_index(drop=True)
    out2 = _audit(shuffled, name="renamed_building.csv")
    a = sorted((x["start"], x["end"], x["category"], round(x["excess_kwh"], 3)) for x in out["intel"]["official_findings"])
    b = sorted((x["start"], x["end"], x["category"], round(x["excess_kwh"], 3)) for x in out2["intel"]["official_findings"])
    assert a == b


def test_scenario_savings_rates_editable(faulty):
    _, _, out = faulty
    base = scenario_savings(out["events"], AuditConfig(), 0.125, None)
    hi = scenario_savings(out["events"], AuditConfig(), 0.125, {"morning_start": 1.0})
    assert hi["scenarios"]["base"]["total_annual_kwh"] >= base["scenarios"]["base"]["total_annual_kwh"]
    b = base["scenarios"]
    assert b["conservative"]["total_annual_kwh"] <= b["base"]["total_annual_kwh"] <= b["optimistic"]["total_annual_kwh"]
    assert abs(b["base"]["total_annual_azn"] - b["base"]["total_annual_kwh"] * 0.125) < 1e-6


def test_confidence_is_level_not_probability(faulty):
    _, _, out = faulty
    for x in out["intel"]["official_findings"]:
        assert x["confidence"]["level"] in ("Yüksək", "Orta", "Aşağı")
