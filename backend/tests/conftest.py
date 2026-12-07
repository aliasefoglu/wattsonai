import os
import sys
import tempfile
import warnings

# isolate tests from the real uploads/runs before any energenius module reads its config
os.environ["ENERGENIUS_DATA_DIR"] = tempfile.mkdtemp(prefix="eg-data-")
os.environ["ENERGENIUS_OUTPUT_DIR"] = tempfile.mkdtemp(prefix="eg-out-")
os.environ["OLLAMA_ENABLED"] = "false"
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

warnings.filterwarnings("ignore")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
ROOT = Path(__file__).resolve().parents[2]
SAMPLES = ROOT / "data" / "samples"


def synthetic_hourly(days=120, start="2025-01-06", seed=0, leap=False) -> pd.DataFrame:
    """Small synthetic office-like building (no confidential data): weekday occupancy, temperature-driven load."""
    rng = np.random.default_rng(seed)
    ts = pd.date_range(start, periods=days * 24, freq="h")
    hour = ts.hour.values
    wd = ts.dayofweek.values < 5
    temp = 15 + 10 * np.sin((ts.dayofyear.values - 110) / 365 * 2 * np.pi) + 4 * np.sin((hour - 9) / 24 * 2 * np.pi)
    work = wd & (hour >= 8) & (hour < 18)
    occ = np.where(work, 900 + rng.integers(-60, 60, len(ts)), rng.integers(2, 7, len(ts)))
    load = 38 + np.where(work, 220 + 6 * np.abs(temp - 18), 0) + np.where(~wd, 7, 0) + rng.normal(0, 3, len(ts))
    return pd.DataFrame({
        "datetime": ts.strftime("%Y-%m-%d %H:%M:%S"), "date": ts.strftime("%Y-%m-%d"), "hour": ts.strftime("%H:00"),
        "energy_kwh": load.round(2), "day_type": np.where(wd, "İş günü", "Qeyri-iş günü"),
        "hour_type": np.where(work, "İş saatı", np.where(wd, "Qeyri-iş saatı", "Qeyri-iş günü")),
        "temperature": temp.round(1), "occupancy": occ,
    })


@pytest.fixture
def syn_df():
    return synthetic_hourly()


def has_samples():
    return (SAMPLES / "Dataset_2025_ENERGY_AI_HACKATHON_v2.xlsx").exists()
