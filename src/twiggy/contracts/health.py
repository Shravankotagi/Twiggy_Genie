from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict


class CamelModel(BaseModel):
    """Base schema with strict validation."""

    model_config = ConfigDict(extra="forbid")


class HealthResponse(CamelModel):
    """Liveness response schema."""

    status: Literal["ok"]
    service: str
    timestamp: str


class ReadinessResponse(CamelModel):
    """Database readiness response schema."""

    status: Literal["ready", "not_ready"]
    db: Literal["up", "down"]
    timestamp: str


class MetricsResponse(CamelModel):
    """Basic server metrics response schema."""

    service: str
    uptimeSeconds: int
    requests: int
    status5xx: int
    timestamp: str
