from __future__ import annotations

import json
import os
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import and_, func, select, update

from twiggy.api.deps import AppRuntime
from twiggy.db import Dish, GroupOrderSession, Restaurant, create_db_engine, create_session_factory
from twiggy.server.app import build_app


@pytest.mark.skipif(not os.environ.get("TEST_DATABASE_URL"), reason="TEST_DATABASE_URL not set")
async def test_group_ordering_links_safety_and_lifecycle() -> None:
    db_url = os.environ["TEST_DATABASE_URL"]
    engine = create_db_engine(db_url)
    session_factory = create_session_factory(engine)
    runtime = AppRuntime(
        database_url=db_url,
        engine=engine,
        session_factory=session_factory,
        internal_mcp_secret="group-order-test-secret-1234567890",
        web_origin="http://localhost:3000",
    )
    app = build_app(runtime=runtime)
    transport = ASGITransport(app=app)

    async with session_factory() as db:
        safe_veg = await db.scalar(
            select(Dish)
            .join(Restaurant, Restaurant.id == Dish.restaurant_id)
            .where(
                and_(
                    Restaurant.city == "Bengaluru",
                    Restaurant.is_open.is_(True),
                    Dish.veg_type == "veg",
                    Dish.price_paise >= 15_000,
                    func.cardinality(Dish.allergens) == 0,
                )
            )
            .order_by(Dish.price_paise.desc())
            .limit(1)
        )
        assert safe_veg is not None
        safe_veg_other = await db.scalar(
            select(Dish)
            .where(
                and_(
                    Dish.restaurant_id == safe_veg.restaurant_id,
                    Dish.id != safe_veg.id,
                    Dish.veg_type == "veg",
                    func.cardinality(Dish.allergens) == 0,
                )
            )
            .order_by(Dish.id.asc())
            .limit(1)
        )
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
        nonveg_dish = await db.scalar(
            select(Dish)
            .join(Restaurant, Restaurant.id == Dish.restaurant_id)
            .where(
                and_(
                    Restaurant.city == "Bengaluru",
                    Restaurant.is_open.is_(True),
                    Dish.veg_type == "nonveg",
                )
            )
            .limit(1)
        )
        closed_dish = await db.scalar(select(Dish).where(Dish.restaurant_id == "R013").limit(1))
        mumbai_dish = await db.scalar(
            select(Dish)
            .join(Restaurant, Restaurant.id == Dish.restaurant_id)
            .where(and_(Restaurant.city == "Mumbai", Restaurant.is_open.is_(True)))
            .limit(1)
        )
        assert safe_veg_other is not None
        assert nut_dish is not None
        assert nonveg_dish is not None
        assert closed_dish is not None
        assert mumbai_dish is not None

    async with AsyncClient(transport=transport, base_url="http://test") as client:
        host_tok = await client.post(
            "/api/eval/token",
            json={"diet": "veg", "allergens": ["tree_nut"], "city": "Bengaluru", "budget": 500},
        )
        assert host_tok.status_code == 200
        hdr_host = {"Authorization": f"Bearer {host_tok.json()['token']}"}

        other_tok = await client.post(
            "/api/eval/token",
            json={"diet": "nonveg", "allergens": [], "city": "Bengaluru"},
        )
        assert other_tok.status_code == 200
        hdr_other = {"Authorization": f"Bearer {other_tok.json()['token']}"}

        # Host creates shared group link
        create_res = await client.post(
            "/api/group-orders",
            json={"title": "Office Team Lunch"},
            headers=hdr_host,
        )
        assert create_res.status_code == 200
        created = create_res.json()
        session_id = created["sessionId"]
        share_token = created["shareToken"]
        assert isinstance(share_token, str) and len(share_token) >= 16

        # Active check must never expose raw share token from DB
        active_res = await client.get("/api/group-orders/active", headers=hdr_host)
        assert active_res.status_code == 200
        assert active_res.json()["session"]["sessionId"] == session_id
        assert active_res.json()["session"]["shareToken"] is None

        # Cross-user isolation: other user cannot mutate host's group session
        tamper = await client.patch(
            f"/api/group-orders/{session_id}",
            json={"status": "LOCKED"},
            headers=hdr_other,
        )
        assert tamper.status_code == 404

        # Invalid share token fails
        bad_share = await client.get("/api/group-orders/share/not-a-valid-group-token-123")
        assert bad_share.status_code == 404

        # Valid share view leaks zero host email/address and zero restaurant descriptions
        share_view = await client.get(f"/api/group-orders/share/{share_token}")
        assert share_view.status_code == 200
        raw_json = json.dumps(share_view.json())
        assert '"description"' not in raw_json
        assert "deliveryAddress" not in raw_json
        assert share_view.json()["city"] == "Bengaluru"
        assert share_view.json()["diet"] == "veg"

        # Negative guardrail checks on guest item additions
        assert (
            await client.post(
                f"/api/group-orders/share/{share_token}/items",
                json={"participantName": "   ", "dishId": safe_veg.id, "quantity": 1},
            )
        ).status_code == 400
        assert (
            await client.post(
                f"/api/group-orders/share/{share_token}/items",
                json={"participantName": "Aarav", "dishId": nut_dish.id, "quantity": 1},
            )
        ).status_code == 409
        assert (
            await client.post(
                f"/api/group-orders/share/{share_token}/items",
                json={"participantName": "Aarav", "dishId": nonveg_dish.id, "quantity": 1},
            )
        ).status_code == 409
        assert (
            await client.post(
                f"/api/group-orders/share/{share_token}/items",
                json={"participantName": "Aarav", "dishId": closed_dish.id, "quantity": 1},
            )
        ).status_code == 409
        assert (
            await client.post(
                f"/api/group-orders/share/{share_token}/items",
                json={"participantName": "Aarav", "dishId": mumbai_dish.id, "quantity": 1},
            )
        ).status_code == 409

        # Safe dish added by friend Aarav
        add_ok = await client.post(
            f"/api/group-orders/share/{share_token}/items",
            json={"participantName": "Aarav", "dishId": safe_veg.id, "quantity": 1},
        )
        assert add_ok.status_code == 200
        assert add_ok.json()["items"][0]["addedByName"] == "Aarav"

        steal_qty = await client.post(
            f"/api/group-orders/share/{share_token}/items",
            json={"participantName": "Diya", "dishId": safe_veg.id, "quantity": 2},
        )
        assert steal_qty.status_code == 403
        assert steal_qty.json()["error"]["code"] == "FORBIDDEN"
        steal_remove = await client.post(
            f"/api/group-orders/share/{share_token}/items",
            json={"participantName": "Diya", "dishId": safe_veg.id, "quantity": 0},
        )
        assert steal_remove.status_code == 403

        aarav_qty = await client.post(
            f"/api/group-orders/share/{share_token}/items",
            json={"participantName": "Aarav", "dishId": safe_veg.id, "quantity": 2},
        )
        assert aarav_qty.status_code == 200
        assert aarav_qty.json()["items"][0]["quantity"] == 2
        assert aarav_qty.json()["items"][0]["addedByName"] == "Aarav"

        # Host previews basket, then guest Diya adds her own dish -> stale confirmation must fail
        prev1 = await client.post("/api/orders/preview", headers=hdr_host)
        assert prev1.status_code == 200
        stale_conf_id = prev1.json()["confirmationId"]

        qty_high = max(2, (210_000 // safe_veg_other.price_paise) + 1)
        edit_after_preview = await client.post(
            f"/api/group-orders/share/{share_token}/items",
            json={"participantName": "Diya", "dishId": safe_veg_other.id, "quantity": qty_high},
        )
        assert edit_after_preview.status_code == 200
        diya_item = next(
            item
            for item in edit_after_preview.json()["items"]
            if item["dishId"] == safe_veg_other.id
        )
        assert diya_item["addedByName"] == "Diya"

        stale_place = await client.post(
            "/api/orders",
            json={"confirmationId": stale_conf_id, "confirmHighValue": True},
            headers=hdr_host,
        )
        assert stale_place.status_code == 409

        # Host locks group link -> guest edits blocked
        lock_res = await client.patch(
            f"/api/group-orders/{session_id}",
            json={"status": "LOCKED"},
            headers=hdr_host,
        )
        assert lock_res.status_code == 200
        locked_edit = await client.post(
            f"/api/group-orders/share/{share_token}/items",
            json={"participantName": "Aarav", "dishId": safe_veg.id, "quantity": 1},
        )
        assert locked_edit.status_code == 409

        # Fresh preview > ₹2,000 requires second confirmation before place_order succeeds
        prev2 = await client.post("/api/orders/preview", headers=hdr_host)
        assert prev2.status_code == 200
        assert prev2.json()["requiresHighValueConfirmation"] is True
        fresh_conf_id = prev2.json()["confirmationId"]

        no_second = await client.post(
            "/api/orders",
            json={"confirmationId": fresh_conf_id, "confirmHighValue": False},
            headers=hdr_host,
        )
        assert no_second.status_code == 409

        placed = await client.post(
            "/api/orders",
            json={"confirmationId": fresh_conf_id, "confirmHighValue": True},
            headers=hdr_host,
        )
        assert placed.status_code == 201

        # Placing order auto-closes the shared group link
        post_order_share = await client.get(f"/api/group-orders/share/{share_token}")
        assert post_order_share.status_code == 409

        # Expired group link fails cleanly
        create2 = await client.post(
            "/api/group-orders",
            json={"title": "Expired Dinner"},
            headers=hdr_host,
        )
        assert create2.status_code == 200
        s2_id = uuid.UUID(create2.json()["sessionId"])
        tok2 = create2.json()["shareToken"]
        async with session_factory() as db:
            await db.execute(
                update(GroupOrderSession)
                .where(GroupOrderSession.id == s2_id)
                .values(expires_at=datetime.now(UTC) - timedelta(minutes=5))
            )
            await db.commit()
        exp_res = await client.get(f"/api/group-orders/share/{tok2}")
        assert exp_res.status_code == 409

    await engine.dispose()
