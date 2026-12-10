"""Wattson Intelligence V2 parameters.

Statistical thresholds are expressed relative to measured noise / quantiles of the dataset itself.
Physical / operational allowances (preconditioning, shutdown grace) are kept separate: they are building-operation
assumptions, not statistics, and every result that depends on them says so.
Nothing here describes a particular dataset (no dates, counts, totals or building facts).
"""
from __future__ import annotations

from pydantic import BaseModel, Field, field_validator

ENGINE_VERSION = "wattson-intelligence-2.0.0"


class ScenarioRates(BaseModel):
    """Implementation rates of the three savings scenarios (editable demonstration assumptions, not guarantees)."""
    conservative: float = Field(0.50, ge=0, le=1)
    base: float = Field(0.75, ge=0, le=1)
    optimistic: float = Field(0.90, ge=0, le=1)


class IntelligenceConfig(BaseModel):
    # ---- occupancy classes (shares of the reliably observed peak)
    peak_quantile: float = Field(0.99, gt=0.5, le=1.0)          # "reliable peak" = this quantile of measured occupancy
    low_occupancy_share: float = Field(0.10, gt=0, lt=1)          # < share x peak -> low occupancy (NOT "empty")
    high_occupancy_quantile: float = Field(0.90, gt=0.5, lt=1)    # >= this quantile of working-hour occupancy -> high
    # ---- statistical evidence
    snr_min: float = Field(2.3, gt=0)        # anomaly excess must be >= snr_min x duration-matched normal-period noise
    recurring_min_share: float = Field(0.6, gt=0, le=1)   # share of comparable days that must be elevated
    min_recurring_days: int = Field(4, ge=2)
    min_rel_excess: float = Field(0.05, ge=0)              # relative to the comparison load (dimensionless)
    min_windows: int = Field(10, ge=3)                     # normal windows needed for an empirical noise estimate
    edge_trim_z: float = Field(1.0, ge=0)                  # event edge days below this day-z are trimmed as normal
    reference_iterations: int = Field(3, ge=1, le=10)      # robust empty-building reference refits (bounded)
    match_season_days: int = Field(45, ge=7, le=183)       # natural experiments: +- days of season for comparison days
    min_natural_matches: int = Field(3, ge=1)
    # ---- physical / operational allowances (assumptions, not statistics)
    precondition_hours: int = Field(1, ge=0, le=6)         # justified pre-opening HVAC start, not counted as waste
    shutdown_grace_hours: int = Field(1, ge=0, le=6)       # justified wind-down after closing
    quiet_margin_hours: int = Field(3, ge=0, le=8)         # hours around the schedule never used as "quiet" reference
    # ---- official table
    max_findings: int = Field(25, ge=1, le=25)
    # ---- savings
    scenario_rates: ScenarioRates = Field(default_factory=ScenarioRates)
    category_rate_factor: dict[str, float] = Field(default_factory=lambda: {
        # documented defaults: a schedule fix is a BMS setting; faults and base-load drifts need diagnosis first
        "schedule": 1.0, "night_baseload": 0.85, "low_occupancy_full_load": 0.8, "temporary": 1.0,
    })
    repair_days: int = Field(2, ge=0, le=60)                # assumed time from detection to completed repair
    assumed_detection_lag_days: int = Field(3, ge=0, le=60) # used only where causal replay could not measure it
    seed: int = 42

    @field_validator("category_rate_factor")
    @classmethod
    def _clamp(cls, v: dict[str, float]) -> dict[str, float]:
        return {k: min(max(float(x), 0.0), 1.0) for k, x in v.items()}
