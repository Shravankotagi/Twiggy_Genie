from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time
from dataclasses import dataclass
from typing import Final

INTERNAL_MCP_TOKEN_PREFIX: Final[str] = "twg_int_"


@dataclass(frozen=True, slots=True)
class VerifiedInternalMcpToken:
    """Decoded claims from a short-lived server-issued internal MCP token."""

    user_id: str
    exp: int


def _b64url_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64url_decode(encoded: str) -> bytes:
    pad_len = (-len(encoded)) % 4
    return base64.urlsafe_b64decode(encoded + ("=" * pad_len))


def mint_internal_mcp_token(*, user_id: str, secret: str, ttl_seconds: int = 300) -> str:
    """Mint an HMAC-SHA256 internal MCP token bound to one authenticated userId."""
    now = int(time.time())
    payload = {"sub": user_id, "aud": "mcp", "iat": now, "exp": now + ttl_seconds}
    encoded_payload = _b64url_encode(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    sig = _b64url_encode(
        hmac.new(secret.encode("utf-8"), encoded_payload.encode("utf-8"), hashlib.sha256).digest()
    )
    return f"{INTERNAL_MCP_TOKEN_PREFIX}{encoded_payload}.{sig}"


def verify_internal_mcp_token(*, token: str, secret: str) -> VerifiedInternalMcpToken | None:
    """Verify and decode a short-lived internal MCP token; returns None if invalid or expired."""
    if not token.startswith(INTERNAL_MCP_TOKEN_PREFIX):
        return None
    body = token[len(INTERNAL_MCP_TOKEN_PREFIX) :]
    parts = body.split(".")
    if len(parts) != 2:
        return None
    encoded_payload, encoded_sig = parts
    expected_sig = _b64url_encode(
        hmac.new(secret.encode("utf-8"), encoded_payload.encode("utf-8"), hashlib.sha256).digest()
    )
    if not hmac.compare_digest(encoded_sig, expected_sig):
        return None
    try:
        decoded = json.loads(_b64url_decode(encoded_payload).decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        return None
    if not isinstance(decoded, dict):
        return None
    sub = decoded.get("sub")
    aud = decoded.get("aud")
    exp = decoded.get("exp")
    if not isinstance(sub, str) or aud != "mcp" or not isinstance(exp, int):
        return None
    if exp <= int(time.time()):
        return None
    return VerifiedInternalMcpToken(user_id=sub, exp=exp)
