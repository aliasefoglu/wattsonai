import numpy as np
import pandas as pd

from energenius.forecast import MIN_HISTORY_DAYS, _predict, _workday_by_dow, _hourly, forecast, forecast_summary


def _series(days: int, noise: float = 0.0, seed: int = 0) -> pd.DataFrame:
    ts = pd.date_range("2025-01-06", periods=days * 24, freq="h")
    wd = ts.dayofweek < 5
    base = np.where(wd & (ts.hour >= 8) & (ts.hour < 18), 300.0, 60.0)
    rng = np.random.default_rng(seed)
    e = base * (1 + noise * rng.standard_normal(len(ts)))
    return pd.DataFrame({"ts": ts, "energy": e, "workday": wd.astype(float)})


def test_insufficient_history_produces_no_values():
    fc = forecast(_series(MIN_HISTORY_DAYS - 10))
    assert fc["status"] == "insufficient"
    assert "hourly" not in fc and "totals" not in fc
    assert fc["reason"]


def test_periodic_series_is_forecast_accurately():
    fc = forecast(_series(120, noise=0.02))
    assert fc["status"] == "ok"
    assert fc["uses_weather"] is False
    assert fc["horizon_days"] == 14
    assert len(fc["hourly"]["forecast"]) == 14 * 24
    assert fc["validation"]["wape"] < 0.05
    f, lo, hi = (np.array(fc["hourly"][k]) for k in ("forecast", "lower", "upper"))
    assert (lo <= f + 1e-9).all() and (f <= hi + 1e-9).all() and (lo >= 0).all()
    # forecast starts right after the last measured hour
    assert pd.Timestamp(fc["forecast_start"]) == pd.Timestamp(fc["history_end"]) + pd.Timedelta(hours=1)
    # weekend days are recognised from the dataset's own calendar
    assert {d["workday"] for d in fc["daily"]["forecast"] if d["weekday"] in ("Ş.", "B.")} == {False}


def test_prediction_uses_only_history_before_origin():
    df = _series(90)
    h = _hourly(df)
    origin = h.index[24 * 70]
    fut = pd.date_range(origin, periods=48, freq="h")
    hist = h[h.index < origin]
    p1 = _predict("daytype_profile", hist, fut, _workday_by_dow(hist))
    # corrupt everything from the origin on: the prediction must not change
    h2 = h.copy()
    h2.loc[h2.index >= origin, "energy"] = 1e6
    hist2 = h2[h2.index < origin]
    p2 = _predict("daytype_profile", hist2, fut, _workday_by_dow(hist2))
    assert np.allclose(p1, p2)


def test_summary_has_no_hourly_arrays():
    s = forecast_summary(forecast(_series(90)))
    assert "hourly" not in s and "daily" not in s
    assert set(s["validation"]) == {"origins", "wape", "mae_kwh", "naive_wape", "skill_vs_naive"}


def test_short_history_shortens_horizon():
    fc = forecast(_series(MIN_HISTORY_DAYS + 2))
    assert fc["status"] == "ok"
    assert 1 <= fc["horizon_days"] <= 14
