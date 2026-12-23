from __future__ import annotations

import asyncio
import os
import uuid

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import and_, delete, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from twiggy.agent.confirmation_gate import (
    ConfirmationGateState,
    evaluate_confirmation_gate,
)
from twiggy.api.deps import AppRuntime
from twiggy.config import mint_internal_mcp_token
from twiggy.contracts.commerce import AddToCartInput
from twiggy.db import Cart, Dish, Order, Restaurant, User, create_db_engine, create_session_factory
from twiggy.domain.allergens import normalize_allergens
from twiggy.domain.cart_service import add_to_cart
from twiggy.domain.order_service import (
    cancel_order,
    get_recent_order_preferences,
    place_order,
    preview_order,
)
from twiggy.domain.rate_limit import SlidingWindowRateLimiter
from twiggy.mcp.auth import is_allowed_origin
from twiggy.server.app import build_app


def test_confirmation_gate_cannot_bypass_high_value_or_retain_after_cancel() -> None:
    hv_step1 = ConfirmationGateState(
        pending_confirmation_id="conf-1",
        pending_high_value=True,
        high_value_confirmed=False,
    )
    # Client spoofing confirm_high_value before step 1 still cannot place_order
    bypass_attempt = evaluate_confirmation_gate(
        hv_step1,
        user_text="confirm",
        confirm_action="confirm_high_value",
    )
    assert bypass_attempt.allow_place_order is False
    assert bypass_attempt.next_high_value_confirmed is True

    # Saying "no, cancel" resets high_value_confirmed back to False
    hv_step2 = ConfirmationGateState(
        pending_confirmation_id="conf-1",
        pending_high_value=True,
        high_value_confirmed=True,
    )
    cancelled = evaluate_confirmation_gate(hv_step2, user_text="no, cancel this")
    assert cancelled.allow_place_order is False
    assert cancelled.next_high_value_confirmed is False


def test_origin_validation_blocks_localhost_in_prod_and_port_mismatch() -> None:
    assert (
        is_allowed_origin("http://localhost:3000", "https://app.example.com", is_prod=True) is False
    )
    assert (
        is_allowed_origin("https://app.example.com:8443", "https://app.example.com", is_prod=True)
        is False
    )
    assert (
        is_allowed_origin("https://app.example.com", "https://app.example.com", is_prod=True)
        is True
    )


def test_allergen_plural_synonyms_and_rate_limiter_eviction() -> None:
    assert normalize_allergens(["cashews", "almonds", "soybeans"]) == ["tree_nut", "soy"]

    limiter = SlidingWindowRateLimiter(max_requests=2, window_seconds=60.0, max_keys=3)
    assert limiter.check("u1") is True
    assert limiter.check("u1") is True
    assert limiter.check("u1") is False
    assert limiter.check("u2") is True
    assert limiter.check("u3") is True
    assert limiter.check("u4") is True
    assert len(limiter._hits) <= 3


async def test_security_headers_cors_options_and_internal_mcp_scope() -> None:
    secret = "security-test-secret-1234567890"
    engine = create_db_engine("postgresql+asyncpg://postgres:postgres@127.0.0.1:5432/postgres")
    session_factory: async_sessionmaker[AsyncSession] = create_session_factory(engine)
    runtime = AppRuntime(
        database_url="postgresql+asyncpg://postgres:postgres@127.0.0.1:5432/postgres",
        engine=engine,
        session_factory=session_factory,
        internal_mcp_secret=secret,
        web_origin="https://app.example.com",
        is_prod=True,
    )
    app = build_app(runtime=runtime, check_db_ready=lambda: asyncio.sleep(0, result=True))
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        h = await client.get("/health")
        assert h.status_code == 200
        assert h.headers.get("x-content-type-options") == "nosniff"
        assert h.headers.get("x-frame-options") == "DENY"
        assert h.headers.get("referrer-policy") == "strict-origin-when-cross-origin"

        # Disallowed Origin on OPTIONS /mcp must return 403 and NEVER reflect arbitrary origin
        evil_opt = await client.options("/mcp", headers={"Origin": "https://evil.example.com"})
        assert evil_opt.status_code == 403
        assert "access-control-allow-origin" not in evil_opt.headers

        # Internal MCP bearer token must NOT be accepted on REST endpoints
        internal_tok = mint_internal_mcp_token(
            user_id=str(uuid.uuid4()), secret=secret, ttl_seconds=60
        )
        rest_res = await client.get(
            "/api/profile", headers={"Authorization": f"Bearer {internal_tok}"}
        )
        assert rest_res.status_code == 403
    await engine.dispose()


@pytest.mark.skipif(not os.environ.get("TEST_DATABASE_URL"), reason="TEST_DATABASE_URL not set")
async def test_concurrent_mixed_cart_race_and_preference_memory() -> None:
    db_url = os.environ["TEST_DATABASE_URL"]
    engine = create_db_engine(db_url)
    session_factory = create_session_factory(engine)
    runtime = AppRuntime(
        database_url=db_url,
        engine=engine,
        session_factory=session_factory,
        internal_mcp_secret="security-race-secret-1234567890",
        web_origin="http://localhost:3000",
    )
    app = build_app(runtime=runtime)

    async with session_factory() as db:
        rests = (
            await db.scalars(
                select(Restaurant)
                .where(and_(Restaurant.city == "Bengaluru", Restaurant.is_open.is_(True)))
                .limit(2)
            )
        ).all()
        assert len(rests) == 2
        d1 = await db.scalar(
            select(Dish).where(and_(Dish.restaurant_id == rests[0].id, Dish.veg_type == "veg"))
        )
        d2 = await db.scalar(
            select(Dish).where(and_(Dish.restaurant_id == rests[1].id, Dish.veg_type == "veg"))
        )
        assert d1 is not None and d2 is not None

    created_uid: uuid.UUID | None = None
    try:
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            su = await client.post(
                "/api/auth/signup",
                json={
                    "email": f"race-{uuid.uuid4()}@twiggy.test",
                    "password": "Password123!",
                    "city": "Bengaluru",
                    "diet": "nonveg",
                },
            )
            assert su.status_code == 201
            created_uid = uuid.UUID(su.json()["user"]["id"])

        async def _try_add(dish_id: str) -> bool:
            assert created_uid is not None
            async with session_factory() as s:
                try:
                    await add_to_cart(
                        s,
                        user_id=created_uid,
                        params=AddToCartInput(dishId=dish_id, quantity=1),
                    )
                    return True
                except Exception:
                    return False

        # Concurrent adds from two different restaurants on empty cart: only one restaurant wins
        r1, r2 = await asyncio.gather(_try_add(d1.id), _try_add(d2.id))
        assert [r1, r2].count(True) == 1

        # Verify preference memory summarizes non-cancelled orders and omits cancelled ones
        async with session_factory() as s:
            prev = await preview_order(s, user_id=created_uid)
            ord1 = await place_order(s, user_id=created_uid, confirmation_id=prev.confirmationId)
            prefs = await get_recent_order_preferences(s, user_id=created_uid)
            assert len(prefs) == 1
            await cancel_order(s, user_id=created_uid, order_id=ord1.id, reason="Test cancel")
            prefs_after = await get_recent_order_preferences(s, user_id=created_uid)
            assert prefs_after == []
    finally:
        if created_uid is not None:
            async with session_factory() as cleanup:
                await cleanup.execute(delete(Order).where(Order.user_id == created_uid))
                await cleanup.execute(delete(Cart).where(Cart.user_id == created_uid))
                await cleanup.execute(delete(User).where(User.id == created_uid))
                await cleanup.commit()
        await engine.dispose()
