"""Non-working-day episode allocation and the simplified ventilation indicator of the engineering analysis."""
import numpy as np
import pandas as pd
import pytest

from energenius.engineering import model as M


def test_sigma_is_mad_of_day_to_day_differences():
    v = np.array([10, 12, 9, 11, 10, 13, 9, 12, 10, 11], float)
    diff = np.diff(v)
    expected = np.median(np.abs(diff - np.median(diff))) * 1.4826 / np.sqrt(2)
    sigma, how = M.diff_mad_sigma(v)
    assert how == "mad" and sigma == pytest.approx(expected)


def test_sigma_guards():
    assert M.diff_mad_sigma([1, 2, 3]) == (None, "too_few_days")
    assert M.diff_mad_sigma([5.0] * 12) == (None, "zero_variance")
    s, how = M.diff_mad_sigma([5, 5, 5, 5, 5, 9, 5, 5, 5, 5, 5, 5])        # MAD of the differences is 0
    assert how == "std_fallback" and s > 0
    s, how = M.diff_mad_sigma([np.nan, 1, 2, 1, 2, 1, 2, 1, 2, 1])         # NaN ignored
    assert how == "mad"


def test_episode_needs_3_sigma_start_2_sigma_extension_and_two_observations():
    add = np.array([0, 2.1, 3.2, 2.5, 1.9, 0, 3.5, 0, 2.0, 2.0, 0])
    assert M.nonwork_episodes(add, 1.0) == [(1, 3)]                     # 3.5 alone is a single observation
    assert M.nonwork_episodes(np.array([3.0, 2.0]), 1.0) == [(0, 1)]       # thresholds are inclusive
    assert M.nonwork_episodes(np.array([2.9, 2.9, 2.9]), 1.0) == []        # never reaches the start threshold


def _frame(daily_excess: dict[str, float], ordinary_days: int = 40):
    """Hourly frame: weekends 2025 with a flat excess, a few elevated weekends, workdays in between."""
    rows = []
    days = pd.date_range("2025-01-01", "2025-06-30")
    for dd in days:
        wk = dd.dayofweek < 5
        for h in range(24):
            rows.append({"date": dd, "h": h, "workday": wk, "T": 5.0, "kwh": 60.0, "teorik": 55.0})
    d = pd.DataFrame(rows)
    # the dataset convention: 23:00 belongs to the next day's status
    nxt = d.date + pd.Timedelta(days=1)
    d.loc[d.h == 23, "workday"] = nxt[d.h == 23].dt.dayofweek < 5
    rng = np.random.default_rng(1)
    nw = ~d.workday
    key = M.nonwork_day_key(d[nw])
    per_day = {k: 150.0 + rng.normal(0, 4) for k in key.unique()}
    for k, v in daily_excess.items():
        per_day[pd.Timestamp(k)] = v
    d.loc[nw, "artiq"] = key.map(per_day).values / 24.0
    d.loc[~nw, "artiq"] = 0.0
    return d


def test_ledger_groups_23h_into_next_day_and_balances():
    d = _frame({"2025-03-08": 400.0, "2025-03-09": 420.0, "2025-03-15": 380.0})
    L, info = M.nonwork_ledger(d)
    assert info["complete_days"] == info["days"] - info["incomplete_days"]
    assert (L[L.complete].hours == 24).all()
    assert info["incomplete_days"] <= 1                                 # only the first day of the series can lack its 23:00 hour
    ep = L[L.episode.notna()]
    assert set(ep.index) == {pd.Timestamp("2025-03-08"), pd.Timestamp("2025-03-09"), pd.Timestamp("2025-03-15")}
    # only the portion above the ordinary level belongs to the episode
    ordinary = info["ordinary_level_kwh"]
    assert ep.episode_kwh.sum() == pytest.approx((ep.excess - ordinary).sum())
    # ledger identity: year-round remainder + episodes == all non-working excess
    rest = (L.excess - L.episode_kwh).sum()
    assert rest + L.episode_kwh.sum() == pytest.approx(L.excess.sum())
    assert (L.episode_kwh >= 0).all()


def test_rejected_episode_returns_energy_to_year_round_finding():
    s = pd.Series([100.0, 100.0], index=pd.to_datetime(["2025-01-04", "2025-01-05"]))
    nwa = {"kind": "nonwork_all", "series": s, "waste": 200.0}
    ep = {"kind": "nonwork_ep", "series": pd.Series([30.0], index=pd.to_datetime(["2025-01-05"])), "waste": 30.0}
    M.return_episode_energy([nwa], [ep])
    assert nwa["waste"] == pytest.approx(230.0) and nwa["series"].loc["2025-01-05"] == pytest.approx(130.0)


def test_episode_cause_priority():
    idx = pd.to_datetime(["2025-03-20", "2025-03-21", "2025-03-22"])     # Thu, Fri holidays + Saturday
    r = {"kind": "nonwork_ep", "series": pd.Series([50.0, 50.0, 10.0], index=idx), "days": list(idx), "band": "qeyri-iş günü"}
    d = pd.DataFrame({"date": np.repeat(idx, 24), "h": list(range(24)) * 3, "workday": False, "T": 25.0, "kwh": 1.0, "teorik": 1.0})
    _, cause, typ, *_ = M.classify(d, r)
    assert cause == "Bayram günləri BMS təqviminə daxil edilməyib" and typ == "rule"  # holiday share wins over T > 18 °C
    r2 = {**r, "series": pd.Series([0.0, 0.0, 10.0], index=idx)}
    assert M.classify(d, r2)[1] == "Soyutma qeyri-iş günlərində də işləyir"
    d["T"] = 5.0
    assert M.classify(d, r2)[1] == "Qeyri-iş günlərində isitmə/qızdırıcılar qənaət rejiminə keçmir"
    d["T"] = 15.0
    assert "fərziyyəsi" in M.classify(d, r2)[1]
