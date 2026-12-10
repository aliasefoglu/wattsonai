"""Wattson Intelligence V2: recurring waste, cause filter, placebo noise, ledger, savings, determinism.

All data is synthetic (conftest.synthetic_hourly) — no confidential dataset. The synthetic building already has a
known recurring non-working-day excess (+7 kWh/h on non-working days over the empty working-day nights); the
`clean_df` fixture removes it to obtain a waste-free building.
"""
import numpy as np
import pandas as pd
import pytest

from conftest import synthetic_hourly
from energenius.baseline import contamination_mask, fit_all
from energenius.config import BuildingConfig, DetectionConfig
from energenius.detect import detect
from energenius.export import OFFICIAL_COLUMNS, official_table_v2, validate_official
from energenius.features import build_features
from energenius.ingest import ingest
from energenius.intelligence import IntelligenceConfig, run_intelligence
from energenius.intelligence.noise import NoiseModel
from energenius.intelligence.savings import reprice
from energenius.preprocess import clean

DAYS = 112


def _frame(df: pd.DataFrame, bcfg: BuildingConfig | None = None):
    bcfg = bcfg or BuildingConfig()
    ing = ingest(df.to_csv(index=False).encode(), "syn.csv")
    f = build_features(clean(ing, bcfg).frame, bcfg)
    return f, ing


def _run(df: pd.DataFrame, bcfg: BuildingConfig | None = None, icfg: IntelligenceConfig | None = None, tariff=0.125):
    bcfg = bcfg or BuildingConfig()
    dcfg = DetectionConfig()
    f, ing = _frame(df, bcfg)
    cm, _ = contamination_mask(f, dcfg)
    bases = fit_all(f, dcfg, cm)
    det = detect(f, bases, cm, dcfg, bcfg, ing.fingerprint)
    v1 = [e.public() for e in det["events"]]
    res, led = run_intelligence(f, cm, bases, det, bcfg, dcfg, ing.fingerprint, ing.metadata, tariff, icfg, v1_events=v1)
    return res, led, f


def _clean_df(seed=3):
    df = synthetic_hourly(days=DAYS, seed=seed)
    nonwork = df.day_type != "İş günü"
    df.loc[nonwork, "energy_kwh"] = (df.loc[nonwork, "energy_kwh"] - 7).round(2)   # remove the built-in recurring excess
    return df


@pytest.fixture(scope="module")
def recurring_run():
    """Waste-free building + two recurring faults every comparable day: early start and non-working-day schedule."""
    df = _clean_df()
    ts = pd.to_datetime(df.datetime)
    wd = df.day_type == "İş günü"
    early = wd & ts.dt.hour.isin([5, 6])
    df.loc[early, "energy_kwh"] += 16.0                 # HVAC starts ~2 h before the justified preconditioning hour
    nonwork = ~wd & ts.dt.hour.between(8, 17)
    df.loc[nonwork, "energy_kwh"] += 12.0               # working-day schedule left on during weekends
    return _run(df)


@pytest.fixture(scope="module")
def clean_run():
    return _run(_clean_df(seed=5))


def test_recurring_waste_found_although_baseline_learns_it(recurring_run):
    res, led, f = recurring_run
    assert res["status"] == "ok"
    cats = {x["category"] for x in res["official_findings"] if x["detector"] == "recurring"}
    assert {"early_start", "nonwork_schedule"} <= cats
    for x in res["official_findings"]:
        if x["category"] == "early_start":
            assert x["daypart"] == "səhər tezdən"
            assert x["evidence"]["recurrence"]["share"] >= 0.6
            assert x["snr"] >= res["config"]["snr_min"]
            # injected 2 h x 16 kWh on each working day; the estimate must be in the right range (not tuned to it)
            injected = 32.0 * x["evidence"]["recurrence"]["eligible_days"]
            assert 0.6 * injected <= x["excess_kwh"] <= 1.3 * injected
        if x["category"] == "nonwork_schedule":
            assert x["daypart"] == "qeyri-iş günü"


def test_waste_free_building_has_no_recurring_findings(clean_run):
    res, _, _ = clean_run
    assert res["status"] == "ok"
    assert not [x for x in res["official_findings"] if x["detector"] == "recurring"]
    for key in ("early_start", "late_stop", "nonwork_schedule"):
        assert res["recurring_assessments"][key]["status"] != "tapıntı"


def test_ledger_invariants_and_single_source_totals(recurring_run):
    res, led, _ = recurring_run
    chk = res["ledger_checks"]
    assert chk["per_interval_within_eligible"] and chk["official_matches_ledger"]
    assert np.all(led.recurring_alloc_kwh + led.temporary_alloc_kwh <= led.eligible_excess_kwh + 1e-6)
    # monthly aggregates come from the same ledger as the findings
    assert abs(sum(m["official_kwh"] for m in res["monthly"]) - res["totals"]["official_kwh"]) < 1e-3
    assert abs(sum(x["excess_kwh"] for x in res["official_findings"]) - res["totals"]["official_kwh"]) < 1e-3
    assert res["totals"]["all_candidates_kwh"] >= res["totals"]["official_kwh"] - 1e-6


def test_confidence_is_evidence_based_not_a_percentage(recurring_run):
    res, _, _ = recurring_run
    for x in res["official_findings"]:
        c = x["confidence"]
        assert c["level"] in ("Yüksək", "Orta", "Aşağı")
        assert c["is_probability"] is False and c["reasons"]
        assert "metod təsdiqləyir" not in x["evidence_short"]
        assert "%" not in c["level"]
        assert "telemetriya" in " ".join(c["reasons"])        # no equipment telemetry in a main-meter dataset


def test_official_v2_table_keeps_seven_columns(recurring_run):
    res, _, _ = recurring_run
    t = official_table_v2(res)
    assert list(t.columns) == OFFICIAL_COLUMNS and len(t) <= 25
    assert validate_official(t) == []


def test_savings_energy_and_money_are_separate(recurring_run):
    res, _, _ = recurring_run
    sv = res["savings"]
    sc = sv["scenarios"]
    assert sc["conservative"]["energy_saving_kwh"] <= sc["base"]["energy_saving_kwh"] <= sc["optimistic"]["energy_saving_kwh"]
    for s in sc.values():
        assert s["energy_saving_kwh"] <= s["preventable_kwh"] + 1e-6 <= s["eligible_waste_kwh"] + 2e-6
        assert abs(s["money_saving_azn"] - s["energy_saving_kwh"] * 0.125) < 1e-6
    kwh_before = {k: s["energy_saving_kwh"] for k, s in sc.items()}
    import copy
    r2 = reprice(copy.deepcopy(res), 0.2)
    for k, s in r2["savings"]["scenarios"].items():
        assert s["energy_saving_kwh"] == kwh_before[k]                     # tariff never changes kWh
        assert abs(s["money_saving_azn"] - kwh_before[k] * 0.2) < 1e-6


def test_rates_are_clamped():
    with pytest.raises(Exception):
        IntelligenceConfig(scenario_rates={"conservative": 1.5, "base": 0.75, "optimistic": 0.9})
    c = IntelligenceConfig(category_rate_factor={"schedule": 3.0, "temporary": -1})
    assert c.category_rate_factor == {"schedule": 1.0, "temporary": 0.0}


def test_temporary_savings_start_after_detection_and_repair():
    df = _clean_df(seed=8)
    ts = pd.to_datetime(df.datetime)
    work = (df.day_type == "İş günü") & ts.dt.hour.between(8, 17)
    ev = work & (ts >= "2025-03-10") & (ts < "2025-03-29")
    df.loc[ev, "energy_kwh"] = (df.loc[ev, "energy_kwh"] * 1.30).round(2)
    res, led, f = _run(df, icfg=IntelligenceConfig(repair_days=2))
    tmp = [x for x in res["official_findings"] if x["detector"] == "temporary" and x["daypart"] == "iş saatları"
           and x["start"] <= "2025-03-28" and x["end"] >= "2025-03-10"]
    assert tmp, [(x["start"], x["end"], x["daypart"]) for x in res["official_findings"]]
    sv = tmp[0]["evidence"]["savings"]
    assert sv["preventable_kwh"] < tmp[0]["excess_kwh"]
    assert sv["intervention_complete_after"] >= sv["first_detection"]
    assert abs(sv["preventable_kwh"] + sv["not_preventable_kwh"] - tmp[0]["excess_kwh"]) < 1e-3


def test_occupancy_explained_increase_is_not_waste():
    df = _clean_df(seed=11)
    ts = pd.to_datetime(df.datetime)
    days = ["2025-02-04", "2025-02-18", "2025-03-05", "2025-03-19"]
    m = (df.day_type == "İş günü") & ts.dt.strftime("%Y-%m-%d").isin(days) & ts.dt.hour.isin([18, 19, 20])
    df.loc[m, "occupancy"] = df.loc[m, "occupancy"] + 500          # late work: 500 extra people
    df.loc[m, "energy_kwh"] = df.loc[m, "energy_kwh"] + 500 * 0.26  # ...and the energy those people need
    res, _, _ = _run(df)
    for x in res["official_findings"]:
        for d in days:
            assert not (x["start"] <= d <= x["end"] and x["daypart"] == "axşam" and x["days"] <= 3), x
    listed = {i["date"] for i in res["explained_increases"]["items"]}
    assert len(listed & set(days)) >= 2


def test_unknown_occupancy_is_never_zero():
    df = _clean_df(seed=4).drop(columns=["occupancy"])
    res, _, _ = _run(df)
    assert res["status"] == "ok"
    assert set(res["occupancy_classes"]) == {"naməlum"}
    assert res["building_profile"]["parameters"]["peak_occupancy"]["source"] == "Naməlum"
    assert not [x for x in res["official_findings"] if x["category"] in ("early_start", "late_stop", "low_occupancy_full_load")]


def test_schedule_mismatch_warns_user():
    res, _, _ = _run(_clean_df(seed=6), bcfg=BuildingConfig(work_start_hour=9, work_end_hour=17))
    assert any("iş saatları" in w and "təsdiqləyin" in w for w in res["building_profile"]["warnings"])
    assert res["building_profile"]["parameters"]["work_start_hour"]["source"] in ("Dataset", "Hesablanmış qiymətləndirmə")


def test_noise_model_duration_matched_and_extrapolation_flagged():
    f, _ = _frame(_clean_df(seed=2))
    rng = np.random.default_rng(0)
    r = pd.Series(rng.normal(0, 2, len(f)), index=f.index)
    nm = NoiseModel(f, r, pd.Series(True, index=f.index), min_windows=10)
    w1, w5 = nm.window(range(8, 18), True, 1), nm.window(range(8, 18), True, 5)
    assert w1.reliable and w5.reliable and w5.noise_kwh > w1.noise_kwh   # cumulative noise grows with duration
    big = nm.window(range(8, 18), True, 400)
    assert not big.reliable and big.noise_kwh > w5.noise_kwh and "Ekstrapolyasiya" in big.method


def test_deterministic(recurring_run):
    df = _clean_df()
    ts = pd.to_datetime(df.datetime)
    wd = df.day_type == "İş günü"
    df.loc[wd & ts.dt.hour.isin([5, 6]), "energy_kwh"] += 16.0
    df.loc[~wd & ts.dt.hour.between(8, 17), "energy_kwh"] += 12.0
    res2, _, _ = _run(df)
    a = [(x["fid"], round(x["excess_kwh"], 6), x["confidence"]["level"]) for x in recurring_run[0]["official_findings"]]
    b = [(x["fid"], round(x["excess_kwh"], 6), x["confidence"]["level"]) for x in res2["official_findings"]]
    assert a == b
