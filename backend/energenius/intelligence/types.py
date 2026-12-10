"""Common internal candidate structure shared by both V2 detectors."""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

import numpy as np


@dataclass(eq=False)
class Candidate:
    detector: str                 # "recurring" | "temporary"
    category: str                 # machine key (e.g. nonwork_schedule, early_start, temporary_period)
    category_label: str           # Azerbaijani label
    rows: np.ndarray              # row indices of the finding's intervals
    start: str                    # event date range (YYYY-MM-DD)
    end: str
    daypart: str                  # official daypart label
    actual_kwh: float
    comparison_kwh: float         # efficient reference (recurring) or learned normal (temporary)
    comparison_basis: str
    raw_excess_kwh: float         # signed sum actual - comparison over the rows (before ledger allocation)
    days: int
    hours: int
    snr: float
    noise: dict
    placebo_p: float | None
    rate_key: str                 # savings implementation-rate category
    evidence: dict[str, Any] = field(default_factory=dict)
    cause: dict[str, Any] = field(default_factory=dict)
    v1_eid: str | None = None
    # filled later
    confidence: dict[str, Any] = field(default_factory=dict)
    excess_kwh: float = 0.0       # ledger-allocated energy (official number)
    priority: float = 0.0
    selected: bool = False
    rank: int = 0
    fid: str = ""
    official_ok: bool = True
    rejection: str | None = None

    @property
    def rel_excess(self) -> float | None:
        return self.raw_excess_kwh / self.comparison_kwh if self.comparison_kwh > 1e-9 else None
