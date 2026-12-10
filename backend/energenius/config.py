"""Configuration objects. Nothing about a specific dataset (dates, counts, totals) lives here."""
from __future__ import annotations

import os
from pathlib import Path

from pydantic import BaseModel, Field, model_validator

MODEL_VERSION = "wattson-audit-3.0.0"      # authoritative engine (audit); V1 kept as fallback
V1_MODEL_VERSION = "wattson-hybrid-1.0.0"

ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = Path(os.environ.get("ENERGENIUS_DATA_DIR", ROOT / "data"))
OUTPUT_DIR = Path(os.environ.get("ENERGENIUS_OUTPUT_DIR", ROOT / "outputs"))


class BuildingConfig(BaseModel):
    name: str = "A binası"
    building_type: str = "İnzibati bina"
    city: str = "Bakı"
    gross_area_m2: float = Field(18600, gt=100, le=1_000_000)
    floors: int = Field(12, ge=1, le=120)
    rooms_per_floor: int = Field(55, ge=1, le=400)
    rooms_by_floor: list[int] | None = None   # optional per-floor override
    floor_areas_m2: list[float] | None = None  # optional per-floor override (sum must equal gross)
    floor_height_m: float = Field(3.6, ge=2.4, le=8)
    staff_count: int = Field(1600, ge=1, le=100000)
    duty_staff_min: int = 2
    duty_staff_max: int = 6
    work_start_hour: int = Field(8, ge=0, le=23)
    work_end_hour: int = Field(18, ge=1, le=24)
    common_area_share: float = Field(0.30, ge=0.1, le=0.6)  # corridors, stairs, shafts, technical

    @model_validator(mode="after")
    def _check(self):
        if self.work_end_hour <= self.work_start_hour:
            raise ValueError("İş saatlarının sonu başlanğıcdan sonra olmalıdır.")
        if self.rooms_by_floor is not None:
            if len(self.rooms_by_floor) != self.floors:
                raise ValueError("Mərtəbələr üzrə otaq sayı siyahısının uzunluğu mərtəbə sayına bərabər olmalıdır.")
            if any(r < 1 or r > 400 for r in self.rooms_by_floor):
                raise ValueError("Hər mərtəbədə 1–400 otaq ola bilər.")
        if self.floor_areas_m2 is not None:
            if len(self.floor_areas_m2) != self.floors:
                raise ValueError("Mərtəbə sahələri siyahısının uzunluğu mərtəbə sayına bərabər olmalıdır.")
            if abs(sum(self.floor_areas_m2) - self.gross_area_m2) > 1:
                raise ValueError("Mərtəbə sahələrinin cəmi ümumi sahəyə bərabər olmalıdır.")
        rooms = self.room_counts()
        for i, r in enumerate(rooms):
            usable = self.floor_area(i) * (1 - self.common_area_share)
            if usable / r < 6:
                raise ValueError(f"{i + 1}-ci mərtəbədə otaq başına faydalı sahə 6 m²-dən azdır — konfiqurasiya qeyri-realdır.")
        return self

    def room_counts(self) -> list[int]:
        return list(self.rooms_by_floor) if self.rooms_by_floor else [self.rooms_per_floor] * self.floors

    def floor_area(self, i: int) -> float:
        return self.floor_areas_m2[i] if self.floor_areas_m2 else self.gross_area_m2 / self.floors

    @property
    def total_rooms(self) -> int:
        return sum(self.room_counts())


class DetectionConfig(BaseModel):
    """Tunable, documented detection parameters."""
    seed: int = 42
    trim_iterations: int = 4            # robust baseline: iterative positive-residual trimming
    trim_z: float = 2.5                 # robust z above which an hour is excluded from refit
    cv_folds: int = 6                   # blocked (contiguous) cross-fitting folds
    hour_z: float = 2.0                 # hourly robust-z to mark a candidate hour
    min_event_hours: int = 3
    min_event_days: int = 3             # for regime-level (daily) events
    gap_days: int = 3                   # gap tolerance when merging daily segments
    day_z: float = 2.5                  # daily-segment residual robust-z
    min_rel_excess: float = 0.06        # minimum relative excess for an event (6% over expected)
    recurring_min_share: float = 0.6    # share of comparable days that must be elevated for "recurring"
    min_event_share_of_daily: float = 0.02  # an official finding must exceed 2% of an average day's consumption
    max_findings: int = 25
    min_confidence: float = 0.45        # default submission threshold
    use_isolation_forest: bool = True
