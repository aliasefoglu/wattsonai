"""Wattson Audit Engine: parameters. Every value is a method parameter (a statistical or engineering rule), never a
dataset-specific date, count or total. Schedule windows, quiet hours, duty-staff level, people share, change points and
comparison days are all derived from the uploaded data at run time."""
from __future__ import annotations

from pydantic import BaseModel, Field, field_validator

ENGINE_VERSION = "wattson-audit-3.0.0"


class AuditConfig(BaseModel):
    # --- schedule profile (derived from the working-day median profile)
    active_share: float = Field(0.15, gt=0, lt=1)       # an hour is "active" above quiet + share x (peak - quiet)
    quiet_block_hours: int = Field(4, ge=2, le=8)       # empty-building level = mean of this many hours before system start
    # --- statistics
    snr_min: float = Field(2.3, gt=0)                   # cumulative excess must exceed 2.3 x its noise (not "95 %")
    min_rel_excess: float = Field(0.05, ge=0)           # practical significance vs the comparison level
    recurring_min_share: float = Field(0.6, gt=0, le=1)
    recurring_min_days: int = Field(10, ge=3)
    duty_multiplier: float = Field(2.0, ge=1)           # duty-only day: occupancy <= multiplier x P95 of quiet-hour occupancy
    min_control_days: int = Field(5, ge=3)
    # --- persistent base-load step (change point at constant temperature)
    step_min_days: int = Field(28, ge=7)                # a persistent shift lasts at least four weeks
    step_jump_window: int = Field(10, ge=4)             # days compared before / after a change point
    step_temp_tol: float = Field(1.5, gt=0)             # deg C tolerance for "same temperature" pairs
    step_season_pad: int = Field(45, ge=14)             # local regression window around the step (days)
    step_max_share: float = Field(0.6, gt=0, le=1)      # a "step" longer than this share of the record is a new normal
    # --- working-hour HVAC comparison (same hour, similar temperature, other working days)
    match_temp_tol: float = Field(2.0, gt=0)
    match_min: int = Field(5, ge=3)
    week_min_positive_days: int = Field(4, ge=1)
    # --- selection
    max_findings: int = Field(25, ge=1, le=25)
    # --- savings: implementation rates per measure (editable assumptions, conservative / base / optimistic)
    measure_rates: dict[str, dict[str, float]] = Field(default_factory=lambda: {
        "morning_start": {"conservative": 0.5, "base": 0.75, "optimistic": 0.9},
        "evening_stop": {"conservative": 0.5, "base": 0.75, "optimistic": 0.9},
        "baseload_step": {"conservative": 0.5, "base": 0.8, "optimistic": 0.9},
        "calendar_mode": {"conservative": 0.5, "base": 0.7, "optimistic": 0.85},
        "hvac_control": {"conservative": 0.5, "base": 0.7, "optimistic": 0.85},
        "night_schedule": {"conservative": 0.5, "base": 0.8, "optimistic": 0.9},
    })

    @field_validator("measure_rates")
    @classmethod
    def _clamp(cls, v):
        return {k: {s: min(max(float(x), 0.0), 1.0) for s, x in r.items()} for k, r in v.items()}


MEASURES = {
    "morning_start": {"name": "Səhər startı: havaya görə dəyişən başlanğıc saatı (optimal start)",
                      "difficulty": "Aşağı", "comfort": "Komfort qorunur: sistem binanın ehtiyacına görə daha gec başlayır"},
    "evening_stop": {"name": "Axşam: insan sayına görə mərhələli söndürmə",
                     "difficulty": "Aşağı", "comfort": "Gec qalan işçilər üçün zonal rejim saxlanılır"},
    "baseload_step": {"name": "24 saatlıq pillə: gecə yükü həddi və xəbərdarlıq, fasiləsiz yüklərin yoxlanışı",
                      "difficulty": "Orta", "comfort": "Təsirsiz (kritik yüklər qorunur)"},
    "calendar_mode": {"name": "Həftəsonu və bayram: təqvimə bağlı 'boş bina' rejimi",
                      "difficulty": "Aşağı", "comfort": "Növbətçi heyət üçün minimal rejim saxlanılır"},
    "hvac_control": {"name": "İş saatları: deadband, isitmə-soyutma kilidi və çiller nəzarəti",
                     "difficulty": "Orta", "comfort": "Komfort qorunur (deadband daxilində)"},
    "night_schedule": {"name": "Gecə cədvəli nəzarəti (qrafikdənkənar avadanlıq)",
                       "difficulty": "Aşağı", "comfort": "Təsirsiz"},
}

SCENARIO_LABELS = {"conservative": "Ehtiyatlı", "base": "Əsas", "optimistic": "Optimist"}
