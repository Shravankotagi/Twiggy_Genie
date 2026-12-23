from __future__ import annotations

import hashlib
import hmac
import secrets
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Final, Literal

from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError
from sqlalchemy import and_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from twiggy.config import CITY_DEFAULTS, resolve_city_defaults, verify_internal_mcp_token
from twiggy.contracts.auth_profile import (
    AuthUserResponse,
    CreateTokenResponse,
    EvalTokenRequest,
    LoginRequest,
    SignupRequest,
    TokenMetadata,
)
from twiggy.db.models import ApiToken, Profile, SessionRow, User
from twiggy.domain.allergens import normalize_allergens
from twiggy.domain.errors import DomainError

_PASSWORD_HASHER = PasswordHasher()
SESSION_TTL_DAYS: Final[int] = 7
API_TOKEN_PREFIX: Final[str] = "twg_live_"


@dataclass(frozen=True, slots=True)
class AuthenticatedSession:
    user_id: uuid.UUID
    email: str
    is_test: bool
    csrf_secret: str


@dataclass(frozen=True, slots=True)
class AuthContext:
    user_id: uuid.UUID
    auth_type: Literal["session", "api_token", "internal_mcp"]
    csrf_secret: str | None = None


def sha256_hex(raw: str) -> str:
    """Compute SHA-256 hex digest for storing opaque tokens and session hashes."""
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def hash_password(password: str) -> str:
    """Hash a user password using Argon2id."""
    return _PASSWORD_HASHER.hash(password)


def verify_password(password_hash: str, password: str) -> bool:
    """Verify a password against its stored Argon2id hash."""
    try:
        return _PASSWORD_HASHER.verify(password_hash, password)
    except VerifyMismatchError:
        return False


def _token_to_metadata(row: ApiToken) -> TokenMetadata:
    return TokenMetadata(
        id=str(row.id),
        name=row.name,
        expiresAt=row.expires_at.isoformat(),
        revokedAt=row.revoked_at.isoformat() if row.revoked_at else None,
        createdAt=row.created_at.isoformat(),
    )


async def _issue_session(session: AsyncSession, *, user_id: uuid.UUID) -> tuple[str, str]:
    raw_token = secrets.token_urlsafe(32)
    csrf_secret = secrets.token_urlsafe(24)
    expires_at = datetime.now(UTC) + timedelta(days=SESSION_TTL_DAYS)
    session.add(
        SessionRow(
            user_id=user_id,
            token_hash=sha256_hex(raw_token),
            csrf_secret=csrf_secret,
            expires_at=expires_at,
        )
    )
    return raw_token, csrf_secret


async def signup_user(
    session: AsyncSession, payload: SignupRequest
) -> tuple[AuthUserResponse, str, str]:
    """Create user, profile, and initial cookie session; fails on duplicate email."""
    normalized_email = payload.email.strip().lower()
    existing = await session.scalar(select(User.id).where(User.email == normalized_email))
    if existing is not None:
        raise DomainError("CONFLICT", "An account with this email already exists", 409)

    city_defaults = CITY_DEFAULTS[payload.city]
    normalized_allergens = list(normalize_allergens(payload.allergens))
    user = User(
        email=normalized_email,
        password_hash=hash_password(payload.password),
        is_test=False,
    )
    session.add(user)
    await session.flush()

    profile = Profile(
        user_id=user.id,
        city=city_defaults.city,
        address=(payload.address.strip() if payload.address else city_defaults.address),
        lat=payload.lat if payload.lat is not None else city_defaults.lat,
        lng=payload.lng if payload.lng is not None else city_defaults.lng,
        diet=payload.diet,
        allergens=normalized_allergens,
        default_budget_paise=(
            payload.defaultBudgetRupees * 100 if payload.defaultBudgetRupees is not None else None
        ),
    )
    session.add(profile)
    raw_session, csrf_token = await _issue_session(session, user_id=user.id)
    await session.commit()

    return (
        AuthUserResponse(id=str(user.id), email=user.email, isTest=user.is_test),
        raw_session,
        csrf_token,
    )


async def login_user(
    session: AsyncSession, payload: LoginRequest
) -> tuple[AuthUserResponse, str, str]:
    """Authenticate credentials and return user DTO plus fresh session & CSRF tokens."""
    normalized_email = payload.email.strip().lower()
    user = await session.scalar(select(User).where(User.email == normalized_email))
    if user is None or not verify_password(user.password_hash, payload.password):
        raise DomainError("UNAUTHORIZED", "Invalid email or password", 401)

    raw_session, csrf_token = await _issue_session(session, user_id=user.id)
    await session.commit()
    return (
        AuthUserResponse(id=str(user.id), email=user.email, isTest=user.is_test),
        raw_session,
        csrf_token,
    )


async def authenticate_session(
    session: AsyncSession, raw_session_token: str
) -> AuthenticatedSession | None:
    """Resolve an active cookie session token to an authenticated user."""
    if not raw_session_token:
        return None
    now = datetime.now(UTC)
    stmt = (
        select(SessionRow, User)
        .join(User, User.id == SessionRow.user_id)
        .where(
            and_(
                SessionRow.token_hash == sha256_hex(raw_session_token),
                SessionRow.expires_at > now,
            )
        )
        .limit(1)
    )
    row = (await session.execute(stmt)).first()
    if row is None:
        return None
    sess_row, user_row = row
    return AuthenticatedSession(
        user_id=user_row.id,
        email=user_row.email,
        is_test=user_row.is_test,
        csrf_secret=sess_row.csrf_secret,
    )


async def logout_session(session: AsyncSession, raw_session_token: str) -> None:
    """Expire an active session row immediately."""
    if not raw_session_token:
        return
    await session.execute(
        update(SessionRow)
        .where(SessionRow.token_hash == sha256_hex(raw_session_token))
        .values(expires_at=datetime.now(UTC))
    )
    await session.commit()


def verify_csrf_token(expected_csrf: str, supplied_csrf: str | None) -> bool:
    """Constant-time check matching the session CSRF secret."""
    if not supplied_csrf:
        return False
    return hmac.compare_digest(expected_csrf, supplied_csrf)


async def create_api_token(
    session: AsyncSession, *, user_id: uuid.UUID, name: str, expires_in_days: int
) -> CreateTokenResponse:
    """Mint a revocable opaque API bearer token, storing only its SHA-256 hash."""
    plaintext = f"{API_TOKEN_PREFIX}{secrets.token_urlsafe(32)}"
    expires_at = datetime.now(UTC) + timedelta(days=expires_in_days)
    row = ApiToken(
        user_id=user_id,
        name=name.strip(),
        token_hash=sha256_hex(plaintext),
        expires_at=expires_at,
    )
    session.add(row)
    await session.commit()
    await session.refresh(row)
    return CreateTokenResponse(token=plaintext, metadata=_token_to_metadata(row))


async def list_api_tokens(session: AsyncSession, *, user_id: uuid.UUID) -> list[TokenMetadata]:
    """List token metadata owned by user_id."""
    stmt = select(ApiToken).where(ApiToken.user_id == user_id).order_by(ApiToken.created_at.desc())
    rows = (await session.scalars(stmt)).all()
    return [_token_to_metadata(r) for r in rows]


async def revoke_api_token(session: AsyncSession, *, user_id: uuid.UUID, token_id: str) -> None:
    """Revoke an API token if owned by user_id; raises NOT_FOUND otherwise."""
    try:
        parsed_id = uuid.UUID(token_id)
    except ValueError as err:
        raise DomainError("NOT_FOUND", "API token not found", 404) from err

    row = await session.scalar(
        select(ApiToken).where(and_(ApiToken.id == parsed_id, ApiToken.user_id == user_id))
    )
    if row is None:
        raise DomainError("NOT_FOUND", "API token not found", 404)
    if row.revoked_at is None:
        row.revoked_at = datetime.now(UTC)
        await session.commit()


async def create_eval_token(session: AsyncSession, payload: EvalTokenRequest) -> str:
    """Create a fresh isolated test user + profile + opaque bearer token."""
    resolved = resolve_city_defaults(payload.city)
    if resolved is None:
        raise DomainError("VALIDATION_ERROR", f"Unsupported city: {payload.city}", 400)
    normalized_allergens = list(normalize_allergens(payload.allergens))

    email = f"eval-{uuid.uuid4()}@twiggy.test"
    user = User(
        email=email,
        password_hash=hash_password(secrets.token_urlsafe(24)),
        is_test=True,
    )
    session.add(user)
    await session.flush()

    profile = Profile(
        user_id=user.id,
        city=resolved.city,
        address=resolved.address,
        lat=resolved.lat,
        lng=resolved.lng,
        diet=payload.diet,
        allergens=normalized_allergens,
        default_budget_paise=(
            int(round(payload.budget * 100)) if payload.budget is not None else None
        ),
    )
    session.add(profile)

    plaintext = f"{API_TOKEN_PREFIX}{secrets.token_urlsafe(32)}"
    session.add(
        ApiToken(
            user_id=user.id,
            name="eval-token",
            token_hash=sha256_hex(plaintext),
            expires_at=datetime.now(UTC) + timedelta(days=7),
        )
    )
    await session.commit()
    return plaintext


async def authenticate_bearer_token(
    session: AsyncSession, *, raw_token: str, internal_secret: str
) -> AuthContext | None:
    """Authenticate either an internal signed MCP token or a SHA-256 stored api_token."""
    if not raw_token:
        return None
    internal = verify_internal_mcp_token(token=raw_token, secret=internal_secret)
    if internal is not None:
        try:
            uid = uuid.UUID(internal.user_id)
        except ValueError:
            return None
        return AuthContext(user_id=uid, auth_type="internal_mcp")

    now = datetime.now(UTC)
    stmt = (
        select(ApiToken.user_id)
        .where(
            and_(
                ApiToken.token_hash == sha256_hex(raw_token),
                ApiToken.revoked_at.is_(None),
                ApiToken.expires_at > now,
            )
        )
        .limit(1)
    )
    token_uid = await session.scalar(stmt)
    if token_uid is None:
        return None
    return AuthContext(user_id=token_uid, auth_type="api_token")
