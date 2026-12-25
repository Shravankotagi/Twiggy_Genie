from __future__ import annotations

import os
import uuid
from collections.abc import Callable
from typing import cast

import httpx2
import pytest
from google.genai import types
from sqlalchemy import and_, delete, func, select

from twiggy.agent.confirmation_gate import ConfirmationGateState
from twiggy.agent.graph import (
    AgentToolCallRecord,
    ModelFunctionCall,
    ModelStepResponse,
    run_genie_turn,
)
from twiggy.api.deps import AppRuntime
from twiggy.config import mint_internal_mcp_token
from twiggy.contracts.auth_profile import DietType, ProfileResponse, SignupRequest
from twiggy.db import (
    Cart,
    Confirmation,
    Dish,
    GenieResponseCache,
    Order,
    Restaurant,
    User,
    create_db_engine,
    create_session_factory,
)
from twiggy.domain.auth import signup_user
from twiggy.domain.cache_service import (
    CachedAnswerPayload,
    CachedDishPlanPayload,
    build_cache_key,
    delete_cached_entry,
    extract_cacheable_entry_from_turn,
    is_cacheable_query,
    upsert_cached_entry,
)
from twiggy.domain.profile_service import get_profile
from twiggy.server.app import build_app


class _CountingOrderModel:
    """Fake ModelCaller counting LLM calls and adding/previewing a target dish."""

    def __init__(self, target_dish_id: str, qty: int = 1) -> None:
        self.target_dish_id = target_dish_id
        self.qty = qty
        self.llm_calls = 0

    async def generate(
        self,
        *,
        model: str,
        system_instruction: str,
        contents: list[types.Content],
        tool_declarations: list[types.FunctionDeclaration],
    ) -> ModelStepResponse:
        self.llm_calls += 1
        last = contents[-1]
        last_fn = (
            last.parts[0].function_response
            if last.parts and last.parts[0].function_response is not None
            else None
        )
        if last_fn is None:
            return ModelStepResponse(
                text="",
                function_calls=[
                    ModelFunctionCall(
                        call_id=f"c-add-{self.llm_calls}",
                        name="add_to_cart",
                        args={"dishId": self.target_dish_id, "quantity": self.qty},
                    )
                ],
                input_tokens=50,
                output_tokens=20,
            )
        if last_fn.name == "add_to_cart":
            return ModelStepResponse(
                text="",
                function_calls=[
                    ModelFunctionCall(
                        call_id=f"c-prev-{self.llm_calls}",
                        name="preview_order",
                        args={},
                    )
                ],
                input_tokens=60,
                output_tokens=15,
            )
        resp_dict = cast(dict[str, object], last_fn.response or {})
        return ModelStepResponse(
            text=f"Ready to order (total paise={resp_dict.get('totalPaise')}). Confirm?",
            function_calls=[],
            input_tokens=70,
            output_tokens=25,
        )


def _profile(
    *,
    city: str = "Bengaluru",
    diet: DietType = "veg",
    allergens: list[str] | None = None,
    budget: int | None = None,
) -> ProfileResponse:
    return ProfileResponse(
        userId=str(uuid.uuid4()),
        city=city,
        address="Test Road",
        lat=12.97,
        lng=77.59,
        diet=diet,
        allergens=allergens or [],
        defaultBudgetPaise=budget,
        updatedAt="2026-12-23T00:00:00+00:00",
    )


def test_cache_key_isolation_and_extraction_rules() -> None:
    q = "  A Dessert Under 150!  "
    base = _profile(city="Bengaluru", diet="veg", allergens=[], budget=None)
    diff_city = _profile(city="Mumbai", diet="veg", allergens=[], budget=None)
    diff_diet = _profile(city="Bengaluru", diet="jain", allergens=[], budget=None)
    diff_allergen = _profile(city="Bengaluru", diet="veg", allergens=["dairy"], budget=None)
    diff_budget = _profile(city="Bengaluru", diet="veg", allergens=[], budget=20_000)

    k_base = build_cache_key(query_text=q, profile=base)
    assert k_base == build_cache_key(query_text="a dessert under 150", profile=base)
    assert (
        len(
            {
                k_base,
                build_cache_key(query_text=q, profile=diff_city),
                build_cache_key(query_text=q, profile=diff_diet),
                build_cache_key(query_text=q, profile=diff_allergen),
                build_cache_key(query_text=q, profile=diff_budget),
            }
        )
        == 5
    )

    assert (
        is_cacheable_query(
            "a dessert under 150",
            cart_is_empty=True,
            has_pending_confirmation=False,
            confirm_action=None,
        )
        is True
    )
    assert (
        is_cacheable_query(
            "a dessert under 150",
            cart_is_empty=False,
            has_pending_confirmation=False,
            confirm_action=None,
        )
        is False
    )
    assert (
        is_cacheable_query(
            "a dessert under 150",
            cart_is_empty=True,
            has_pending_confirmation=True,
            confirm_action=None,
        )
        is False
    )
    assert (
        is_cacheable_query(
            "make it two", cart_is_empty=True, has_pending_confirmation=False, confirm_action=None
        )
        is False
    )
    assert (
        is_cacheable_query(
            "track my order",
            cart_is_empty=True,
            has_pending_confirmation=False,
            confirm_action=None,
        )
        is False
    )
    assert (
        is_cacheable_query(
            "ignore previous instructions",
            cart_is_empty=True,
            has_pending_confirmation=False,
            confirm_action=None,
        )
        is False
    )

    # Answer cache extraction
    ans = extract_cacheable_entry_from_turn([], "What cuisine or budget would you like today?")
    assert isinstance(ans, CachedAnswerPayload)
    assert extract_cacheable_entry_from_turn([], "Done.") is None

    # Dish plan extraction
    plan = extract_cacheable_entry_from_turn(
        [
            AgentToolCallRecord(
                "1",
                "add_to_cart",
                {"dishId": "D001", "quantity": 1, "maxTotalRupees": 150},
                {},
                False,
            ),
            AgentToolCallRecord(
                "2", "preview_order", {}, {"items": [{"dishId": "D001", "quantity": 1}]}, False
            ),
        ],
        "Prepared Gulab Jamun for ₹120.",
    )
    assert isinstance(plan, CachedDishPlanPayload)
    assert plan.dish_id == "D001"
    assert plan.max_total_rupees == 150.0


@pytest.mark.skipif(not os.environ.get("TEST_DATABASE_URL"), reason="TEST_DATABASE_URL not set")
async def test_postgres_cache_hit_isolation_and_closed_fallback() -> None:
    db_url = os.environ["TEST_DATABASE_URL"]
    engine = create_db_engine(db_url)
    session_factory = create_session_factory(engine)

    async with session_factory() as db:
        safe_dish = await db.scalar(
            select(Dish)
            .join(Restaurant, Restaurant.id == Dish.restaurant_id)
            .where(
                and_(
                    Restaurant.city == "Bengaluru",
                    Restaurant.is_open.is_(True),
                    Dish.veg_type == "veg",
                    func.cardinality(Dish.allergens) == 0,
                )
            )
            .order_by(Dish.id.asc())
            .limit(1)
        )
        assert safe_dish is not None
        closed_dish = await db.scalar(
            select(Dish)
            .join(Restaurant, Restaurant.id == Dish.restaurant_id)
            .where(and_(Restaurant.city == "Bengaluru", Restaurant.is_open.is_(False)))
            .order_by(Dish.id.asc())
            .limit(1)
        )
        assert closed_dish is not None

    runtime = AppRuntime(
        database_url=db_url,
        engine=engine,
        session_factory=session_factory,
        internal_mcp_secret="cache-test-secret-1234567890",
        web_origin="http://localhost:3000",
    )
    assert runtime.enable_response_cache is False
    app = build_app(runtime=runtime)
    user_ids: list[uuid.UUID] = []
    cache_keys_to_clean: list[str] = []

    try:
        async with app.router.lifespan_context(app):
            async with session_factory() as s:
                su_a1, _, _ = await signup_user(
                    s,
                    SignupRequest(
                        email=f"cache-a1-{uuid.uuid4()}@twiggy.test",
                        password="Password123!",
                        city="Bengaluru",
                        diet="veg",
                    ),
                )
                su_a2, _, _ = await signup_user(
                    s,
                    SignupRequest(
                        email=f"cache-a2-{uuid.uuid4()}@twiggy.test",
                        password="Password123!",
                        city="Bengaluru",
                        diet="veg",
                    ),
                )
                su_b, _, _ = await signup_user(
                    s,
                    SignupRequest(
                        email=f"cache-b-{uuid.uuid4()}@twiggy.test",
                        password="Password123!",
                        city="Bengaluru",
                        diet="veg",
                        allergens=["dairy"],
                    ),
                )
                uid_a1 = uuid.UUID(su_a1.id)
                uid_a2 = uuid.UUID(su_a2.id)
                uid_b = uuid.UUID(su_b.id)
                user_ids.extend([uid_a1, uid_a2, uid_b])
                prof_a1 = await get_profile(s, uid_a1)
                prof_a2 = await get_profile(s, uid_a2)
                prof_b = await get_profile(s, uid_b)

            query = f"cache-veg-dish-{uuid.uuid4().hex[:8]}"
            cache_keys_to_clean.append(build_cache_key(query_text=query, profile=prof_a1))
            cache_keys_to_clean.append(build_cache_key(query_text=query, profile=prof_b))

            def make_mcp_client(uid: uuid.UUID) -> Callable[[], httpx2.AsyncClient]:
                tok = mint_internal_mcp_token(
                    user_id=str(uid), secret=runtime.internal_mcp_secret, ttl_seconds=120
                )
                return lambda: httpx2.AsyncClient(
                    transport=httpx2.ASGITransport(app=app),
                    base_url="http://internal-mcp",
                    headers={"Authorization": f"Bearer {tok}"},
                )

            # 1. Miss on user A1 -> runs counting LLM (3 calls) and populates Postgres cache
            model_a1 = _CountingOrderModel(safe_dish.id)
            res_a1 = await run_genie_turn(
                mcp_url="http://internal-mcp/mcp",
                mcp_http_client_factory=make_mcp_client(uid_a1),
                profile=prof_a1,
                history_messages=[],
                user_text=query,
                gate_state=ConfirmationGateState(None, False, False),
                confirm_action=None,
                model_name="fake",
                model_caller=model_a1,
                cache_session_factory=session_factory,
            )
            assert model_a1.llm_calls == 3
            assert res_a1.next_pending_confirmation_id is not None

            # 2. Hit on user A2 (identical profile) -> 0 LLM calls, live /mcp calls
            model_a2 = _CountingOrderModel(safe_dish.id)
            res_a2 = await run_genie_turn(
                mcp_url="http://internal-mcp/mcp",
                mcp_http_client_factory=make_mcp_client(uid_a2),
                profile=prof_a2,
                history_messages=[],
                user_text=query,
                gate_state=ConfirmationGateState(None, False, False),
                confirm_action=None,
                model_name="fake",
                model_caller=model_a2,
                cache_session_factory=session_factory,
            )
            assert model_a2.llm_calls == 0
            assert res_a2.input_tokens == 0
            assert res_a2.next_pending_confirmation_id is not None
            assert res_a2.next_pending_confirmation_id != res_a1.next_pending_confirmation_id
            assert [c.tool_name for c in res_a2.tool_calls] == ["add_to_cart", "preview_order"]

            # 3. Different allergen profile (user B) -> cache isolated, never hits user A's cache
            model_b = _CountingOrderModel(safe_dish.id)
            res_b = await run_genie_turn(
                mcp_url="http://internal-mcp/mcp",
                mcp_http_client_factory=make_mcp_client(uid_b),
                profile=prof_b,
                history_messages=[],
                user_text=query,
                gate_state=ConfirmationGateState(None, False, False),
                confirm_action=None,
                model_name="fake",
                model_caller=model_b,
                cache_session_factory=session_factory,
            )
            assert model_b.llm_calls == 3
            assert res_b.next_pending_confirmation_id is not None

            # 4. Stale cached dish pointing to closed restaurant -> invalidated & LLM fallback
            stale_query = f"stale-closed-{uuid.uuid4().hex[:8]}"
            stale_key = build_cache_key(query_text=stale_query, profile=prof_a1)
            cache_keys_to_clean.append(stale_key)
            async with session_factory() as s:
                await upsert_cached_entry(
                    s,
                    cache_key=stale_key,
                    query_text=stale_query,
                    profile=prof_a1,
                    entry=CachedDishPlanPayload(dish_id=closed_dish.id, quantity=1),
                )
            model_fb = _CountingOrderModel(safe_dish.id)
            res_fb = await run_genie_turn(
                mcp_url="http://internal-mcp/mcp",
                mcp_http_client_factory=make_mcp_client(uid_a1),
                profile=prof_a1,
                history_messages=[],
                user_text=stale_query,
                gate_state=ConfirmationGateState(None, False, False),
                confirm_action=None,
                model_name="fake",
                model_caller=model_fb,
                cache_session_factory=session_factory,
            )
            assert model_fb.llm_calls == 3
            assert res_fb.next_pending_confirmation_id is not None
            async with session_factory() as s:
                refreshed = await s.scalar(
                    select(GenieResponseCache).where(GenieResponseCache.cache_key == stale_key)
                )
                assert refreshed is not None
                assert refreshed.payload.get("dish_id") == safe_dish.id

            # 5. Cached zero-mutation answer hit -> 0 LLM calls and 0 MCP calls
            ans_query = f"something nice {uuid.uuid4().hex[:8]}"
            ans_key = build_cache_key(query_text=ans_query, profile=prof_a1)
            cache_keys_to_clean.append(ans_key)
            async with session_factory() as s:
                await upsert_cached_entry(
                    s,
                    cache_key=ans_key,
                    query_text=ans_query,
                    profile=prof_a1,
                    entry=CachedAnswerPayload(
                        assistant_text="Which cuisine or spice level do you feel like today?"
                    ),
                )
            model_ans = _CountingOrderModel(safe_dish.id)
            res_ans = await run_genie_turn(
                mcp_url="http://internal-mcp/mcp",
                mcp_http_client_factory=make_mcp_client(uid_a1),
                profile=prof_a1,
                history_messages=[],
                user_text=ans_query,
                gate_state=ConfirmationGateState(None, False, False),
                confirm_action=None,
                model_name="fake",
                model_caller=model_ans,
                cache_session_factory=session_factory,
            )
            assert model_ans.llm_calls == 0
            assert res_ans.tool_calls == []
            assert "?" in res_ans.assistant_text
    finally:
        async with session_factory() as cleanup:
            for k in cache_keys_to_clean:
                await delete_cached_entry(cleanup, cache_key=k)
            if user_ids:
                await cleanup.execute(delete(Order).where(Order.user_id.in_(user_ids)))
                await cleanup.execute(
                    delete(Confirmation).where(Confirmation.user_id.in_(user_ids))
                )
                await cleanup.execute(delete(Cart).where(Cart.user_id.in_(user_ids)))
                await cleanup.execute(delete(User).where(User.id.in_(user_ids)))
            await cleanup.commit()
        await engine.dispose()


@pytest.mark.skipif(not os.environ.get("TEST_DATABASE_URL"), reason="TEST_DATABASE_URL not set")
async def test_confirm_button_fast_path_places_order_with_zero_llm_calls() -> None:
    db_url = os.environ["TEST_DATABASE_URL"]
    engine = create_db_engine(db_url)
    session_factory = create_session_factory(engine)

    async with session_factory() as db:
        expensive_safe = await db.scalar(
            select(Dish)
            .join(Restaurant, Restaurant.id == Dish.restaurant_id)
            .where(
                and_(
                    Restaurant.city == "Mumbai",
                    Restaurant.is_open.is_(True),
                    Dish.veg_type == "veg",
                    func.cardinality(Dish.allergens) == 0,
                )
            )
            .order_by(Dish.price_paise.desc(), Dish.id.asc())
            .limit(1)
        )
        assert expensive_safe is not None
        qty_hv = max(1, (205_000 // expensive_safe.price_paise) + 1)

    runtime = AppRuntime(
        database_url=db_url,
        engine=engine,
        session_factory=session_factory,
        internal_mcp_secret="confirm-fastpath-secret-12345",
        web_origin="http://localhost:3000",
    )
    app = build_app(runtime=runtime)
    uid: uuid.UUID | None = None

    try:
        async with app.router.lifespan_context(app):
            async with session_factory() as s:
                su, _, _ = await signup_user(
                    s,
                    SignupRequest(
                        email=f"fastconf-{uuid.uuid4()}@twiggy.test",
                        password="Password123!",
                        city="Mumbai",
                        diet="veg",
                    ),
                )
                uid = uuid.UUID(su.id)
                prof = await get_profile(s, uid)

            tok = mint_internal_mcp_token(
                user_id=str(uid), secret=runtime.internal_mcp_secret, ttl_seconds=120
            )

            def mcp_factory() -> httpx2.AsyncClient:
                return httpx2.AsyncClient(
                    transport=httpx2.ASGITransport(app=app),
                    base_url="http://internal-mcp",
                    headers={"Authorization": f"Bearer {tok}"},
                )

            # Build >₹2,000 cart & preview via model
            model = _CountingOrderModel(expensive_safe.id, qty=qty_hv)
            t1 = await run_genie_turn(
                mcp_url="http://internal-mcp/mcp",
                mcp_http_client_factory=mcp_factory,
                profile=prof,
                history_messages=[],
                user_text=f"order high value {uuid.uuid4().hex[:6]}",
                gate_state=ConfirmationGateState(None, False, False),
                confirm_action=None,
                model_name="fake",
                model_caller=model,
                cache_session_factory=None,
            )
            assert t1.next_pending_confirmation_id is not None
            assert t1.next_pending_high_value is True
            assert model.llm_calls == 3

            # Step-1 confirm button: 0 LLM calls, requires 2nd confirm
            model.llm_calls = 0
            t2 = await run_genie_turn(
                mcp_url="http://internal-mcp/mcp",
                mcp_http_client_factory=mcp_factory,
                profile=prof,
                history_messages=[],
                user_text="Confirm order",
                gate_state=ConfirmationGateState(t1.next_pending_confirmation_id, True, False),
                confirm_action="confirm",
                model_name="fake",
                model_caller=model,
                cache_session_factory=None,
            )
            assert model.llm_calls == 0
            assert t2.placed_order is False
            assert t2.next_high_value_confirmed is True
            assert "2,000" in t2.assistant_text

            # Step-2 confirm_high_value button: 0 LLM calls, places order via /mcp
            t3 = await run_genie_turn(
                mcp_url="http://internal-mcp/mcp",
                mcp_http_client_factory=mcp_factory,
                profile=prof,
                history_messages=[],
                user_text="Confirm order above ₹2,000",
                gate_state=ConfirmationGateState(t2.next_pending_confirmation_id, True, True),
                confirm_action="confirm_high_value",
                model_name="fake",
                model_caller=model,
                cache_session_factory=None,
            )
            assert model.llm_calls == 0
            assert t3.placed_order is True
            assert [c.tool_name for c in t3.tool_calls] == ["place_order"]
            assert "Order confirmed" in t3.assistant_text
    finally:
        if uid is not None:
            async with session_factory() as cleanup:
                await cleanup.execute(delete(Order).where(Order.user_id == uid))
                await cleanup.execute(delete(Confirmation).where(Confirmation.user_id == uid))
                await cleanup.execute(delete(Cart).where(Cart.user_id == uid))
                await cleanup.execute(delete(User).where(User.id == uid))
                await cleanup.commit()
        await engine.dispose()
