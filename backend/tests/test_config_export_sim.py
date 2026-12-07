import pandas as pd
import pytest
from pydantic import ValidationError

from energenius.config import BuildingConfig
from energenius.export import ALLOWED_DAYPARTS, OFFICIAL_COLUMNS, official_table, safe_text, validate_official
from energenius.simulation import ControlSettings, generate_rooms, snapshot


def ev(i, start, end, part="iş saatları", kwh=100.0, sel=True, cause="=HYPERLINK()"):
    return {"eid": f"EV-ABCDEF-{i:02d}", "start": start, "end": end, "daypart": part, "excess_kwh": kwh, "selected": sel, "rank": i,
            "hypothesis": {"cause": cause}, "evidence_short": f"sübut {i}"}


def test_official_table_format_and_limit():
    r = {"events": [ev(i, f"2025-01-{(i % 28) + 1:02d}", f"2025-01-{(i % 28) + 1:02d}") for i in range(1, 31)]}
    df = official_table(r)
    assert list(df.columns) == OFFICIAL_COLUMNS and len(OFFICIAL_COLUMNS) == 7
    assert len(df) == 25
    assert validate_official(df) == []
    assert df["Ehtimal olunan səbəb"].iloc[0].startswith("'=")  # formula injection neutralised
    assert set(df["Günün hissəsi"]) <= ALLOWED_DAYPARTS


def test_official_table_include_exclude():
    r = {"events": [ev(1, "2025-02-01", "2025-02-03"), ev(2, "2025-03-01", "2025-03-04"), ev(3, "2025-04-01", "2025-04-02", sel=False)]}
    assert len(official_table(r, exclude_ids=["EV-ABCDEF-01"])) == 1
    assert len(official_table(r, include_ids=["EV-ABCDEF-03"])) == 1


def test_validate_rejects_bad_daypart_and_dates():
    df = pd.DataFrame([[1, "2025-02-05", "2025-02-01", "səhər", 10, "x", "y"]], columns=OFFICIAL_COLUMNS)
    errs = validate_official(df)
    assert len(errs) >= 2


def test_safe_text():
    assert safe_text("+cmd") == "'+cmd" and safe_text("normal") == "normal"


@pytest.mark.parametrize("floors,rooms", [(12, 55), (8, 40), (16, 60)])
def test_building_configs_and_room_inventory(floors, rooms):
    cfg = BuildingConfig(floors=floors, rooms_per_floor=rooms)
    inv = generate_rooms(cfg)
    assert len(inv["rooms"]) == floors * rooms
    assert sum(r["area_m2"] for r in inv["rooms"]) <= cfg.gross_area_m2 + 1e-6
    assert generate_rooms(cfg)["rooms"][0] == inv["rooms"][0]  # deterministic


def test_invalid_building_config():
    with pytest.raises(ValidationError):
        BuildingConfig(work_start_hour=18, work_end_hour=8)
    with pytest.raises(ValidationError):
        BuildingConfig(floors=3, rooms_by_floor=[10, 10])


def test_simulation_allocation_and_optimized_scale():
    cfg = BuildingConfig()
    row = {"ts": "2025-01-20T07:00", "actual": 120.0, "expected": 110.0, "temperature": 3.0, "occupancy": 30, "workday": 1}
    base = snapshot(cfg, row, ControlSettings())
    opt = snapshot(cfg, row, ControlSettings(optimized=True), scale=base["scale"])
    assert abs(sum(r["sim_kwh"] for r in base["rooms"]) - 120.0) < 0.5   # baseline allocation reproduces the measured hour
    assert opt["sim_total_kwh"] < base["sim_total_kwh"]                    # occupancy control reduces the simulated load
    assert base["provenance"]["room_values"] == "Simulyasiya"
