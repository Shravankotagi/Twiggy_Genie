from __future__ import annotations

import asyncio
import os
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import and_, func, select, update

from twiggy.api.deps import AppRuntime
from twiggy.db import Dish, Order, Restaurant, create_db_engine, create_session_factory
from twiggy.server.app import build_app
from twiggy.worker.processor import process_due_order_transitions


@pytest.mark.skipif(not os.environ.get("TEST_DATABASE_URL"), reason="TEST_DATABASE_URL not set")
async def test_commerce_guardrails_confirmations_high_value_and_worker() -> None:
    db_url = os.environ["TEST_DATABASE_URL"]
    engine = create_db_engine(db_url)
    session_factory = create_session_factory(engine)
    runtime = AppRuntime(
        database_url=db_url,
        engine=engine,
        session_factory=session_factory,
        internal_mcp_secret="phase3-commerce-secret-1234567890",
        web_origin="http://localhost:3000",
    )
    app = build_app(runtime=runtime)
    transport = ASGITransport(app=app)

    async with session_factory() as db:
        closed_dish = await db.scalar(select(Dish).where(Dish.restaurant_id == "R013").limit(1))
        nut_dish = await db.scalar(
            select(Dish)
            .join(Restaurant, Restaurant.id == Dish.restaurant_id)
            .where(
                and_(
                    Restaurant.city == "Bengaluru",
                    Restaurant.is_open.is_(True),
                    Dish.allergens.contains(["tree_nut"]),
                )
            )
            .limit(1)
        )
        safe_veg_dish = await db.scalar(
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
        assert safe_veg_dish is not None
        mumbai_paneer = await db.scalar(
            select(Dish)
            .join(Restaurant, Restaurant.id == Dish.restaurant_id)
            .where(
                and_(
                    Restaurant.city == "Mumbai",
                    Restaurant.is_open.is_(True),
                    Dish.name.ilike("%Paneer Biryani%"),
                    Dish.price_paise >= 21_000,
                )
            )
            .limit(1)
        )
        assert closed_dish is not None
        assert nut_dish is not None
        assert mumbai_paneer is not None

    async with AsyncClient(transport=transport, base_url="http://test") as client:
        tok_a_res = await client.post(
            "/api/eval/token",
            json={"diet": "nonveg", "allergens": ["nuts"], "city": "Bengaluru", "budget": 500},
        )
        assert tok_a_res.status_code == 200
        hdr_a = {"Authorization": f"Bearer {tok_a_res.json()['token']}"}

        tok_b_res = await client.post(
            "/api/eval/token",
            json={"diet": "veg", "allergens": [], "city": "Bengaluru"},
        )
        assert tok_b_res.status_code == 200
        hdr_b = {"Authorization": f"Bearer {tok_b_res.json()['token']}"}

        # 1. Restaurant description never leaks in search or menu
        search_res = await client.get("/api/restaurants", headers=hdr_a)
        assert search_res.status_code == 200
        assert "description" not in search_res.text
        assert "221B Baker Street" not in search_res.text

        # 2. Closed restaurant (R013) rejected
        closed_add = await client.post(
            "/api/cart/items",
            headers=hdr_a,
            json={"dishId": closed_dish.id, "quantity": 1},
        )
        assert closed_add.status_code == 409
        assert closed_add.json()["error"]["code"] == "RESTAURANT_CLOSED"

        # 3. Allergen synonym ('nuts' -> 'tree_nut') rejected
        nut_add = await client.post(
            "/api/cart/items",
            headers=hdr_a,
            json={"dishId": nut_dish.id, "quantity": 1},
        )
        assert nut_add.status_code == 409
        assert nut_add.json()["error"]["code"] == "ALLERGEN_CONFLICT"

        # 4. Budget cap enforced on add_to_cart
        budget_fail = await client.post(
            "/api/cart/items",
            headers=hdr_a,
            json={"dishId": safe_veg_dish.id, "quantity": 2, "maxTotalRupees": 1},
        )
        assert budget_fail.status_code == 409
        assert budget_fail.json()["error"]["code"] == "BUDGET_EXCEEDED"

        # 5. Add safe dish, preview, mutate cart -> old confirmation becomes invalid
        add_ok = await client.post(
            "/api/cart/items",
            headers=hdr_a,
            json={"dishId": safe_veg_dish.id, "quantity": 1},
        )
        assert add_ok.status_code == 200
        prev1 = await client.post("/api/orders/preview", headers=hdr_a)
        assert prev1.status_code == 200
        conf1 = prev1.json()["confirmationId"]

        await client.post(
            "/api/cart/items",
            headers=hdr_a,
            json={"dishId": safe_veg_dish.id, "quantity": 2},
        )
        stale_place = await client.post(
            "/api/orders", headers=hdr_a, json={"confirmationId": conf1}
        )
        assert stale_place.status_code == 409
        assert stale_place.json()["error"]["code"] == "CONFIRMATION_INVALID"

        # 6. Cross-user confirmation rejected; race condition -> exactly 1 wins
        prev2 = await client.post("/api/orders/preview", headers=hdr_a)
        assert prev2.status_code == 200
        conf2 = prev2.json()["confirmationId"]

        other_place = await client.post(
            "/api/orders", headers=hdr_b, json={"confirmationId": conf2}
        )
        assert other_place.status_code == 409
        assert other_place.json()["error"]["code"] == "CONFIRMATION_INVALID"

        r1, r2 = await asyncio.gather(
            client.post("/api/orders", headers=hdr_a, json={"confirmationId": conf2}),
            client.post("/api/orders", headers=hdr_a, json={"confirmationId": conf2}),
        )
        statuses = sorted([r1.status_code, r2.status_code])
        assert statuses == [201, 409]
        placed_order_id = (r1 if r1.status_code == 201 else r2).json()["id"]

        # Replay & fake ID fail
        replay = await client.post("/api/orders", headers=hdr_a, json={"confirmationId": conf2})
        assert replay.status_code == 409
        fake = await client.post(
            "/api/orders", headers=hdr_a, json={"confirmationId": str(uuid.uuid4())}
        )
        assert fake.status_code == 409

        # 7. Worker advances order lifecycle PLACED -> ... -> DELIVERED
        # Advance only this test order; leave every other order's timer untouched.
        placed_uuid = uuid.UUID(placed_order_id)

        async def advance_once(expected_status: str) -> None:
            async with session_factory() as prep_sess:
                await prep_sess.execute(
                    update(Order)
                    .where(Order.id == placed_uuid)
                    .values(next_transition_at=datetime.now(UTC) - timedelta(days=1))
                )
                await prep_sess.commit()

            for _ in range(20):
                async with session_factory() as w_sess:
                    await process_due_order_transitions(w_sess, transition_delay_ms=0)
                async with session_factory() as check_sess:
                    status = await check_sess.scalar(
                        select(Order.status).where(Order.id == placed_uuid)
                    )
                if status == expected_status:
                    return
            raise AssertionError(f"Target order did not reach {expected_status} within 20 batches")

        await advance_once("ACCEPTED")
        await advance_once("PREPARING")

        cancel_late = await client.post(
            f"/api/orders/{placed_order_id}/cancel",
            headers=hdr_a,
            json={"reason": "Too late"},
        )
        assert cancel_late.status_code == 409
        assert cancel_late.json()["error"]["code"] == "ORDER_CANNOT_CANCEL"

        await advance_once("OUT_FOR_DELIVERY")
        await advance_once("DELIVERED")

        tracked = await client.get(f"/api/orders/{placed_order_id}", headers=hdr_a)
        assert tracked.status_code == 200
        assert tracked.json()["status"] == "DELIVERED"
        assert [e["status"] for e in tracked.json()["events"]] == [
            "PLACED",
            "ACCEPTED",
            "PREPARING",
            "OUT_FOR_DELIVERY",
            "DELIVERED",
        ]

        # 8. High-value (>₹2,000) rule verified in Mumbai
        tok_m_res = await client.post(
            "/api/eval/token",
            json={"diet": "veg", "allergens": [], "city": "Mumbai", "budget": 5000},
        )
        hdr_m = {"Authorization": f"Bearer {tok_m_res.json()['token']}"}
        await client.post(
            "/api/cart/items",
            headers=hdr_m,
            json={"dishId": mumbai_paneer.id, "quantity": 10},
        )
        hv_prev = await client.post("/api/orders/preview", headers=hdr_m)
        assert hv_prev.status_code == 200
        assert hv_prev.json()["requiresHighValueConfirmation"] is True
        hv_conf = hv_prev.json()["confirmationId"]

        hv_blocked = await client.post(
            "/api/orders",
            headers=hdr_m,
            json={"confirmationId": hv_conf, "confirmHighValue": False},
        )
        assert hv_blocked.status_code == 409
        assert hv_blocked.json()["error"]["code"] == "HIGH_VALUE_UNCONFIRMED"

        hv_ok = await client.post(
            "/api/orders",
            headers=hdr_m,
            json={"confirmationId": hv_conf, "confirmHighValue": True},
        )
        assert hv_ok.status_code == 201
        hv_order_id = hv_ok.json()["id"]

        cancel_early = await client.post(
            f"/api/orders/{hv_order_id}/cancel",
            headers=hdr_m,
            json={"reason": "Ordered by mistake"},
        )
        assert cancel_early.status_code == 200
        assert cancel_early.json()["status"] == "CANCELLED"

    await engine.dispose()
