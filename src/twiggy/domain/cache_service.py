from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from typing import Final, Literal, Protocol, cast

from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import delete, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from twiggy.contracts.auth_profile import ProfileResponse
from twiggy.db.models import GenieResponseCache
from twiggy.domain.sanitize import detect_prompt_injection

DEFAULT_CACHE_TTL_HOURS: Final[int] = 24

_MULTI_SPACE_RE: Final[re.Pattern[str]] = re.compile(r"\s+")
_NON_CACHEABLE_INTENT_RE: Final[re.Pattern[str]] = re.compile(
    r"\b(track|cancel|status|my\s+order|my\s+cart|basket|last\s+order|recent|"
    r"previous|earlier|why|make\s+it|swap|replace|remove|change|yes|yeah|yep|"
    r"yup|ok|okay|confirm|proceed|haan)\b",
    re.IGNORECASE,
)


class ToolCallLike(Protocol):
    @property
    def tool_name(self) -> str: ...

    @property
    def args(self) -> dict[str, object]: ...

    @property
    def output(self) -> dict[str, object]: ...

    @property
    def is_error(self) -> bool: ...


class CachedAnswerPayload(BaseModel):
    kind: Literal["answer"] = "answer"
    assistant_text: str = Field(min_length=1, max_length=4000)


class CachedDishPlanPayload(BaseModel):
    kind: Literal["dish_plan"] = "dish_plan"
    dish_id: str = Field(min_length=1, max_length=40)
    quantity: int = Field(default=1, ge=1, le=20)
    max_total_rupees: float | None = Field(default=None, gt=0, le=100_000)


CacheEntry = CachedAnswerPayload | CachedDishPlanPayload


def normalize_cache_query(text: str) -> str:
    """Normalize whitespace and casing while preserving meaning for cache keys."""
    collapsed = _MULTI_SPACE_RE.sub(" ", text.strip().lower())
    return collapsed.rstrip(".!")


def build_cache_key(*, query_text: str, profile: ProfileResponse) -> str:
    """Build a deterministic SHA-256 key isolated by city, diet, allergens, and profile budget."""
    canonical = {
        "q": normalize_cache_query(query_text),
        "city": profile.city.strip().lower(),
        "diet": profile.diet,
        "allergens": sorted({a.strip().lower() for a in profile.allergens if a.strip()}),
        "budget": profile.defaultBudgetPaise or 0,
    }
    encoded = json.dumps(canonical, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def is_cacheable_query(
    user_text: str,
    *,
    cart_is_empty: bool,
    has_pending_confirmation: bool,
    confirm_action: str | None,
) -> bool:
    """Allow caching only for clean, stateless Turn-1 discovery/refusal queries."""
    if not cart_is_empty or has_pending_confirmation or confirm_action is not None:
        return False
    trimmed = user_text.strip()
    if not trimmed or len(trimmed) > 200:
        return False
    if detect_prompt_injection(trimmed):
        return False
    return not _NON_CACHEABLE_INTENT_RE.search(trimmed)


def _parse_cached_payload(kind: str, raw_payload: dict[str, object]) -> CacheEntry | None:
    try:
        if kind == "answer":
            return CachedAnswerPayload.model_validate(raw_payload)
        if kind == "dish_plan":
            return CachedDishPlanPayload.model_validate(raw_payload)
    except ValidationError:
        return None
    return None


async def get_cached_entry(
    session: AsyncSession,
    *,
    cache_key: str,
    now_utc: datetime | None = None,
) -> CacheEntry | None:
    """Look up a non-expired cache entry in Postgres and increment hit_count."""
    ref = now_utc or datetime.now(UTC)
    row = await session.scalar(
        select(GenieResponseCache).where(
            GenieResponseCache.cache_key == cache_key,
            GenieResponseCache.expires_at > ref,
        )
    )
    if row is None:
        return None

    parsed = _parse_cached_payload(row.kind, row.payload)
    if parsed is None:
        await session.execute(
            delete(GenieResponseCache).where(GenieResponseCache.cache_key == cache_key)
        )
        await session.commit()
        return None

    await session.execute(
        update(GenieResponseCache)
        .where(GenieResponseCache.cache_key == cache_key)
        .values(hit_count=GenieResponseCache.hit_count + 1, updated_at=ref)
    )
    await session.commit()
    return parsed


async def upsert_cached_entry(
    session: AsyncSession,
    *,
    cache_key: str,
    query_text: str,
    profile: ProfileResponse,
    entry: CacheEntry,
    ttl_hours: int = DEFAULT_CACHE_TTL_HOURS,
    now_utc: datetime | None = None,
) -> None:
    """Persist or refresh a safe cache entry in Postgres using atomic upsert."""
    ref = now_utc or datetime.now(UTC)
    expires_at = ref + timedelta(hours=ttl_hours)
    payload_dict = cast(dict[str, object], entry.model_dump(mode="json"))
    normalized_q = normalize_cache_query(query_text)
    allergens = sorted({a.strip().lower() for a in profile.allergens if a.strip()})

    stmt = (
        pg_insert(GenieResponseCache)
        .values(
            cache_key=cache_key,
            kind=entry.kind,
            normalized_query=normalized_q,
            city=profile.city.strip(),
            diet=profile.diet,
            allergens=allergens,
            payload=payload_dict,
            hit_count=0,
            expires_at=expires_at,
            created_at=ref,
            updated_at=ref,
        )
        .on_conflict_do_update(
            index_elements=[GenieResponseCache.cache_key],
            set_={
                "kind": entry.kind,
                "normalized_query": normalized_q,
                "city": profile.city.strip(),
                "diet": profile.diet,
                "allergens": allergens,
                "payload": payload_dict,
                "expires_at": expires_at,
                "updated_at": ref,
            },
        )
    )
    await session.execute(stmt)
    await session.commit()


async def delete_cached_entry(session: AsyncSession, *, cache_key: str) -> None:
    """Remove an invalidated or stale cache entry from Postgres."""
    await session.execute(
        delete(GenieResponseCache).where(GenieResponseCache.cache_key == cache_key)
    )
    await session.commit()


def extract_cacheable_entry_from_turn(
    tool_calls: Sequence[ToolCallLike],
    assistant_text: str,
) -> CacheEntry | None:
    """Extract a safe answer or single-dish tool plan from a completed Turn-1 run."""
    text = assistant_text.strip()
    if not text or text.lower() in {"done", "done."} or len(text) < 10:
        return None
    if detect_prompt_injection(text) or "221b" in text.lower():
        return None

    forbidden = {"place_order", "cancel_order", "track_order"}
    if any(tc.tool_name in forbidden for tc in tool_calls):
        return None

    add_calls = [tc for tc in tool_calls if tc.tool_name == "add_to_cart"]
    preview_calls = [tc for tc in tool_calls if tc.tool_name == "preview_order"]

    if preview_calls:
        last_prev = preview_calls[-1]
        if last_prev.is_error:
            return None
        items = last_prev.output.get("items")
        if not isinstance(items, list) or len(items) != 1 or not isinstance(items[0], dict):
            return None
        dish_id = str(items[0].get("dishId", "")).strip()
        raw_qty = items[0].get("quantity", 1)
        if not dish_id or not isinstance(raw_qty, int) or raw_qty < 1 or raw_qty > 20:
            return None

        matching_adds = [
            tc for tc in add_calls if not tc.is_error and str(tc.args.get("dishId", "")) == dish_id
        ]
        if not matching_adds:
            return None
        raw_cap = matching_adds[-1].args.get("maxTotalRupees")
        max_cap = float(raw_cap) if isinstance(raw_cap, (int, float)) else None
        return CachedDishPlanPayload(
            dish_id=dish_id,
            quantity=raw_qty,
            max_total_rupees=max_cap,
        )

    # Do not cache half-finished carts without preview_order
    if any(not tc.is_error for tc in add_calls):
        return None

    # Cache only clean read-only / refusal / clarification responses with zero errors
    if any(tc.is_error for tc in tool_calls):
        return None

    return CachedAnswerPayload(assistant_text=text[:4000])
