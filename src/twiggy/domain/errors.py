from __future__ import annotations

from typing import Literal

DomainErrorCode = Literal[
    "ALLERGEN_CONFLICT",
    "DIET_CONFLICT",
    "RESTAURANT_CLOSED",
    "CONFIRMATION_INVALID",
    "HIGH_VALUE_UNCONFIRMED",
    "BUDGET_EXCEEDED",
    "MIXED_RESTAURANT_CART",
    "ORDER_CANNOT_CANCEL",
    "UNAUTHORIZED",
    "FORBIDDEN",
    "NOT_FOUND",
    "VALIDATION_ERROR",
    "RATE_LIMITED",
    "CONFLICT",
]


class DomainError(Exception):
    """Typed domain rule or security violation mapped cleanly to HTTP and MCP errors."""

    def __init__(
        self,
        code: DomainErrorCode,
        message: str,
        http_status: int = 400,
        details: dict[str, object] | None = None,
    ) -> None:
        super().__init__(message)
        self.code: DomainErrorCode = code
        self.message = message
        self.http_status = http_status
        self.details = details
