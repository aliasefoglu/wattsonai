"""Feature engineering. Baseline features never include same-hour (or lagged) energy,
nor calendar-position features (month/day-of-year) that would let the baseline
memorise persistent waste periods. Diagnostic energy features are computed separately."""
from __future__ import annotations

import numpy as np
import pandas as pd

from .config import BuildingConfig

DAYPARTS = ("gecə", "səhər tezdən", "iş saatları", "axşam")
NONWORK = "qeyri-iş günü"
ALLDAY = "bütün gün"
DAYPART_HOURS = {
    "gecə": [23, 0, 1, 2, 3, 4],
    "səhər tezdən": [5, 6, 7],
    "iş saatları": list(range(8, 18)),
    "axşam": [18, 19, 20, 21, 22],
}
MONTHS_AZ = ["Yanvar", "Fevral", "Mart", "Aprel", "May", "İyun", "İyul", "Avqust", "Sentyabr", "Oktyabr", "Noyabr", "Dekabr"]
BASE_FEATURES = ["hour", "is_workday", "is_work_hour", "temperature", "temp_roll24", "temp_roll72", "hdd", "cdd",
                 "occ", "occ_ratio", "hour_sin", "hour_cos", "pre_open", "post_close"]


def daypart_of_hour(h: int) -> str:
    if h >= 23 or h < 5:
        return "gecə"
    if h < 8:
        return "səhər tezdən"
    if h < 18:
        return "iş saatları"
    return "axşam"


def night_date(ts: pd.Series) -> pd.Series:
    """The 'night' daypart crosses midnight: 23:00 belongs to the following night's date
    (the night of D = 23:00 on D-1 through 04:59 on D). Other dayparts use the calendar date."""
    d = ts.dt.normalize()
    return d.where(ts.dt.hour != 23, d + pd.Timedelta(days=1))


def build_features(df: pd.DataFrame, cfg: BuildingConfig) -> pd.DataFrame:
    f = df.copy()
    f["hour"] = f.ts.dt.hour
    f["dow"] = f.ts.dt.dayofweek
    f["month"] = f.ts.dt.month
    f["doy"] = f.ts.dt.dayofyear
    f["weekend"] = f.dow >= 5
    f["holiday_like"] = (~f.is_workday) & (~f.weekend)  # dataset-defined non-working weekday
    f["daypart"] = f.hour.map(daypart_of_hour)
    # Each hour belongs to exactly one official daypart. The night (23:00-04:59) crosses
    # midnight: 23:00 on day D belongs to the night that ends on the morning of D+1, and that
    # morning's calendar status decides whether it is a working-day night or a non-working day.
    cal = f.ts.dt.normalize()
    last = cal.max()
    pdate = cal.where(f.hour != 23, cal + pd.Timedelta(days=1))
    pdate = pdate.where(pdate <= last, cal)
    f["part_date"] = pd.to_datetime(pdate)
    wd_by_date = f.groupby(cal).is_workday.first().astype(bool)
    f["part_is_workday"] = f.part_date.map(wd_by_date).fillna(False).astype(bool)
    f["official_part"] = np.where(f.part_is_workday, f.daypart, NONWORK)
    f["is_workday"] = f.is_workday.astype(int)
    f["is_work_hour"] = f.is_work_hour.astype(int)
    f["pre_open"] = (f.is_workday.astype(bool) & (f.hour >= cfg.work_start_hour - 3) & (f.hour < cfg.work_start_hour)).astype(int)
    f["post_close"] = (f.is_workday.astype(bool) & (f.hour >= cfg.work_end_hour) & (f.hour < cfg.work_end_hour + 3)).astype(int)
    f["hour_sin"] = np.sin(2 * np.pi * f.hour / 24)
    f["hour_cos"] = np.cos(2 * np.pi * f.hour / 24)
    f["season_sin"] = np.sin(2 * np.pi * f.doy / 365.25)
    f["season_cos"] = np.cos(2 * np.pi * f.doy / 365.25)
    t = f.temperature.fillna(f.temperature.mean() if f.temperature.notna().any() else 15.0)
    f["temperature"] = t
    f["temp2"] = t ** 2
    f["temp_roll24"] = t.rolling(24, min_periods=1).mean()
    f["temp_roll72"] = t.rolling(72, min_periods=1).mean()
    f["temp_lag3"] = t.shift(3).bfill()
    f["temp_change"] = t.diff().fillna(0)
    f["hdd"] = np.clip(15.5 - t, 0, None)
    f["cdd"] = np.clip(t - 18.0, 0, None)
    occ = f.occupancy if f.has_occupancy.any() else pd.Series(np.nan, index=f.index)
    occ = occ.fillna(0)
    f["occ"] = occ
    f["occ_ratio"] = occ / max(cfg.staff_count, 1)
    f["low_occ"] = (occ <= cfg.duty_staff_max * 4).astype(int)
    f["occ_change"] = occ.diff().fillna(0)
    # Diagnostic (not used as baseline inputs)
    e = f.energy_kwh
    f["e_roll24_med"] = e.rolling(24, min_periods=6).median()
    f["e_change"] = e.diff()
    f["e_per_person"] = np.where(occ > 0, e / occ.clip(lower=1), np.nan)
    return f
