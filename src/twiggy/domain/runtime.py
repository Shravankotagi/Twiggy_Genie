from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime


@dataclass(frozen=True, slots=True)
class DomainRuntimeConfig:
    """Domain-level calculation flags passed cleanly from configuration."""

    enforce_open_hours: bool = False
    eta_road_factor: float = 1.3
    eta_speed_kmh: float = 20.0
    fixed_now_utc: datetime | None = None
