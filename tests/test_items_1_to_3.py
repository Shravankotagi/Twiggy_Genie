from __future__ import annotations

import asyncio
import contextlib
import os
import socket
import uuid

import httpx
import httpx2
import pytest
from httpx import ASGITransport, AsyncClient
from mcp.client.session import ClientSession
from mcp.client.streamable_http import streamable_http_client
from sqlalchemy import and_, delete, select

from twiggy.api.deps import AppRuntime
from twiggy.contracts.commerce import AddToCartInput
from twiggy.db import Cart, CartItem, Confirmation, Dish, Restaurant, User
from twiggy.db.session import create_db_engine, create_session_factory
from twiggy.domain.allergens import normalize_allergens
from twiggy.domain.cart_service import add_to_cart
from twiggy.domain.errors import DomainError
from twiggy.domain.order_service import place_order, preview_order
from twiggy.server.app import build_app


def _find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


@pytest.mark.skipif(not os.environ.get("TEST_DATABASE_URL"), reason="TEST_DATABASE_URL not set")
async def test_item1_blocks_cross_city_add_preview_and_place() -> None:
    db_url = os.environ["TEST_DATABASE_URL"]
    engine = create_db_engine(db_url)
    session_factory = create_session_factory(engine)
    runtime = AppRuntime(
        database_url=db_url,
        engine=engine,
        session_factory=session_factory,
        internal_mcp_secret="item1-cross-city-secret-1234567890",
        web_origin="http://localhost:3000",
    )
    app = build_app(runtime=runtime)
    user_id: uuid.UUID | None = None

    try:
        async with session_factory() as db:
            bglr_dish = await db.scalar(
                select(Dish)
                .join(Restaurant, Restaurant.id == Dish.restaurant_id)
                .where(
                    and_(
                        Restaurant.city == "Bengaluru",
                        Restaurant.is_open.is_(True),
                        Dish.veg_type == "veg",
                    )
                )
                .limit(1)
            )
            mumbai_dish = await db.scalar(
                select(Dish)
                .join(Restaurant, Restaurant.id == Dish.restaurant_id)
                .where(
                    and_(
                        Restaurant.city == "Mumbai",
                        Restaurant.is_open.is_(True),
                        Dish.veg_type == "veg",
                    )
                )
                .limit(1)
            )
            assert bglr_dish is not None and mumbai_dish is not None

        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            su = await client.post(
                "/api/auth/signup",
                json={
                    "email": f"crosscity-{uuid.uuid4()}@twiggy.test",
                    "password": "Password123!",
                    "city": "Bengaluru",
                    "diet": "nonveg",
                },
            )
            assert su.status_code == 201
            user_id = uuid.UUID(su.json()["user"]["id"])
            csrf = su.json()["csrfToken"]

            # 1a. Cross-city add_to_cart (Bengaluru user -> Mumbai dish) must be blocked
            cross_add = await client.post(
                "/api/cart/items",
                headers={"x-csrf-token": csrf},
                json={"dishId": mumbai_dish.id, "quantity": 1},
            )
            assert cross_add.status_code == 409

            # 1b. Add valid Bengaluru dish, preview, then switch city -> preview & place blocked
            ok_add = await client.post(
                "/api/cart/items",
                headers={"x-csrf-token": csrf},
                json={"dishId": bglr_dish.id, "quantity": 1},
            )
            assert ok_add.status_code == 200
            prev = await client.post("/api/orders/preview", headers={"x-csrf-token": csrf})
            assert prev.status_code == 200
            conf_id = prev.json()["confirmationId"]

            patch_res = await client.patch(
                "/api/profile",
                headers={"x-csrf-token": csrf},
                json={"city": "Delhi"},
            )
            assert patch_res.status_code == 200

            async with session_factory() as s:
                with pytest.raises(DomainError) as prev_err:
                    await preview_order(s, user_id=user_id)
                assert prev_err.value.http_status == 409

                with pytest.raises(DomainError) as place_err:
                    await place_order(s, user_id=user_id, confirmation_id=conf_id)
                assert place_err.value.http_status == 409
    finally:
        if user_id is not None:
            async with session_factory() as cleanup:
                await cleanup.execute(delete(Confirmation).where(Confirmation.user_id == user_id))
                cart_ids = (
                    await cleanup.scalars(select(Cart.id).where(Cart.user_id == user_id))
                ).all()
                if cart_ids:
                    await cleanup.execute(
                        delete(CartItem).where(CartItem.cart_id.in_(list(cart_ids)))
                    )
                await cleanup.execute(delete(Cart).where(Cart.user_id == user_id))
                await cleanup.execute(delete(User).where(User.id == user_id))
                await cleanup.commit()
        await engine.dispose()


@pytest.mark.skipif(not os.environ.get("TEST_DATABASE_URL"), reason="TEST_DATABASE_URL not set")
async def test_item2_all_8_mcp_tools_expose_typed_output_schemas() -> None:
    import uvicorn

    db_url = os.environ["TEST_DATABASE_URL"]
    engine = create_db_engine(db_url)
    runtime = AppRuntime(
        database_url=db_url,
        engine=engine,
        session_factory=create_session_factory(engine),
        internal_mcp_secret="item2-mcp-schema-secret-1234567890",
        web_origin="http://localhost:3000",
    )
    app = build_app(runtime=runtime)
    port = _find_free_port()
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error"))
    serve_task = asyncio.create_task(server.serve())
    base_url = f"http://127.0.0.1:{port}"
    mcp_url = f"{base_url}/mcp"

    try:
        async with httpx.AsyncClient(timeout=30.0) as http:
            for _ in range(50):
                try:
                    if (await http.get(f"{base_url}/health")).status_code == 200:
                        break
                except httpx.ConnectError:
                    await asyncio.sleep(0.1)

            tok = (
                await http.post(
                    f"{base_url}/api/eval/token",
                    json={"diet": "veg", "allergens": [], "city": "Bengaluru", "budget": 500},
                )
            ).json()["token"]

        async with (
            httpx2.AsyncClient(
                headers={"Authorization": f"Bearer {tok}"}, timeout=30.0
            ) as mcp_http,
            streamable_http_client(mcp_url, http_client=mcp_http) as (r, w),
            ClientSession(r, w) as mcp_session,
        ):
            await mcp_session.initialize()
            listed = await mcp_session.list_tools()
            by_name = {t.name: t for t in listed.tools}
            assert len(by_name) == 8
            expected_props = {
                "search_restaurants": {"restaurants", "total"},
                "get_menu": {"restaurant", "dishes", "hiddenUnsafeCount"},
                "add_to_cart": {"cartId", "items", "totalPaise"},
                "view_cart": {"cartId", "items", "totalPaise"},
                "preview_order": {"confirmationId", "totalPaise", "requiresHighValueConfirmation"},
                "place_order": {"id", "status", "totalPaise", "events"},
                "track_order": {"id", "status", "events"},
                "cancel_order": {"id", "status", "events"},
            }
            for tool_name, required_keys in expected_props.items():
                tool = by_name[tool_name]
                schema = tool.output_schema
                assert isinstance(schema, dict), f"{tool_name} missing output_schema"
                assert schema.get("type") == "object"
                props = schema.get("properties")
                assert isinstance(props, dict)
                assert required_keys.issubset(props.keys()), (
                    f"{tool_name} missing keys in output_schema: {required_keys - props.keys()}"
                )
    finally:
        server.should_exit = True
        with contextlib.suppress(asyncio.CancelledError):
            await serve_task
        await engine.dispose()


async def test_item3_allergen_synonyms_and_strict_unknown_rejection() -> None:
    assert normalize_allergens(
        ["kaju", "dry fruits", "peanut allergy", "peanut butter", "soy sauce", "prawn curry"]
    ) == ["tree_nut", "peanut", "soy", "shellfish"]

    with pytest.raises(DomainError) as err:
        normalize_allergens(["unicorn_dust"])
    assert err.value.code == "VALIDATION_ERROR"
    assert err.value.http_status == 400

    if not os.environ.get("TEST_DATABASE_URL"):
        return

    db_url = os.environ["TEST_DATABASE_URL"]
    engine = create_db_engine(db_url)
    session_factory = create_session_factory(engine)
    runtime = AppRuntime(
        database_url=db_url,
        engine=engine,
        session_factory=session_factory,
        internal_mcp_secret="item3-allergen-secret-1234567890",
        web_origin="http://localhost:3000",
    )
    app = build_app(runtime=runtime)
    try:
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            eval_bad = await client.post(
                "/api/eval/token",
                json={"diet": "veg", "allergens": ["sesame_mystery"], "city": "Bengaluru"},
            )
            assert eval_bad.status_code == 400

            su_bad = await client.post(
                "/api/auth/signup",
                json={
                    "email": f"bad-alg-{uuid.uuid4()}@twiggy.test",
                    "password": "Password123!",
                    "city": "Bengaluru",
                    "allergens": ["sesame_mystery"],
                },
            )
            assert su_bad.status_code == 400

            # Also verify AddToCartInput / add_to_cart rejects unknown overrideAllergens
            su_ok = await client.post(
                "/api/auth/signup",
                json={
                    "email": f"ok-alg-{uuid.uuid4()}@twiggy.test",
                    "password": "Password123!",
                    "city": "Bengaluru",
                },
            )
            assert su_ok.status_code == 201
            csrf = su_ok.json()["csrfToken"]
            uid = uuid.UUID(su_ok.json()["user"]["id"])

            patch_bad = await client.patch(
                "/api/profile",
                headers={"x-csrf-token": csrf},
                json={"allergens": ["unknown_food"]},
            )
            assert patch_bad.status_code == 400

            async with session_factory() as s:
                dish = await s.scalar(
                    select(Dish)
                    .join(Restaurant, Restaurant.id == Dish.restaurant_id)
                    .where(and_(Restaurant.city == "Bengaluru", Restaurant.is_open.is_(True)))
                    .limit(1)
                )
                assert dish is not None
                with pytest.raises(DomainError) as cart_err:
                    await add_to_cart(
                        s,
                        user_id=uid,
                        params=AddToCartInput(
                            dishId=dish.id, quantity=1, overrideAllergens=["unknown_food"]
                        ),
                    )
                assert cart_err.value.code == "VALIDATION_ERROR"

            async with session_factory() as cleanup:
                await cleanup.execute(delete(User).where(User.id == uid))
                await cleanup.commit()
    finally:
        await engine.dispose()
