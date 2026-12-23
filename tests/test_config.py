from __future__ import annotations

import pytest
from pydantic import ValidationError

from twiggy.config import (
    Settings,
    mint_internal_mcp_token,
    resolve_city_defaults,
    verify_internal_mcp_token,
)


def test_settings_requires_database_and_secrets(monkeypatch: pytest.MonkeyPatch) -> None:
    for key in ("DATABASE_URL", "SESSION_SECRET", "MCP_INTERNAL_TOKEN_SECRET", "CSRF_SECRET"):
        monkeypatch.delenv(key, raising=False)
    with pytest.raises(ValidationError):
        Settings(_env_file=None)


def test_city_resolution_and_bangalore_alias() -> None:
    bglr = resolve_city_defaults("bangalore")
    assert bglr is not None
    assert bglr.city == "Bengaluru"
    assert resolve_city_defaults("Atlantis") is None


def test_internal_mcp_token_roundtrip_and_expiry() -> None:
    secret = "test-secret-1234567890-abcdef"
    tok = mint_internal_mcp_token(user_id="user-1", secret=secret, ttl_seconds=60)
    verified = verify_internal_mcp_token(token=tok, secret=secret)
    assert verified is not None
    assert verified.user_id == "user-1"
    assert verify_internal_mcp_token(token=tok, secret="wrong-secret-00000000") is None
    expired = mint_internal_mcp_token(user_id="user-1", secret=secret, ttl_seconds=-5)
    assert verify_internal_mcp_token(token=expired, secret=secret) is None
