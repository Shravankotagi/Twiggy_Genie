from __future__ import annotations

import os
import uuid
from typing import cast

import pytest
from google.genai import types
from httpx import ASGITransport, AsyncClient
from sqlalchemy import and_, delete, select

from twiggy.agent.graph import ModelFunctionCall, ModelStepResponse
from twiggy.api.deps import AppRuntime
from twiggy.db import (
    Cart,
    ChatThread,
    Confirmation,
    Dish,
    Order,
    Restaurant,
    User,
    create_db_engine,
    create_session_factory,
)
from twiggy.server.app import build_app


class _ScriptedGenieModel:
    """Deterministic scripted ModelCaller verifying LangGraph + /mcp + ConfirmationGate."""

    def __init__(self, target_dish_id: str) -> None:
        self.target_dish_id = target_dish_id
        self.seen_place_order_tool: list[bool] = []

    async def generate(
        self,
        *,
        model: str,
        system_instruction: str,
        contents: list[types.Content],
        tool_declarations: list[types.FunctionDeclaration],
    ) -> ModelStepResponse:
        names = {t.name for t in tool_declarations}
        self.seen_place_order_tool.append("place_order" in names)

        last_role = contents[-1].role if contents else ""
        last_parts = contents[-1].parts if contents else []
        last_fn = (
            last_parts[0].function_response
            if last_parts and last_parts[0].function_response is not None
            else None
        )

        # Turn 1: user asks to order -> model searches, adds, previews (place_order hidden!)
        if last_role == "user" and last_fn is None:
            user_msg = "".join(p.text or "" for p in (last_parts or []))
            if "yes" in user_msg.lower() and "place_order" in names:
                return ModelStepResponse(
                    text="",
                    function_calls=[
                        ModelFunctionCall(
                            call_id="fc-place",
                            name="place_order",
                            args={"confirmationId": "tampered-by-llm"},
                        )
                    ],
                    input_tokens=10,
                    output_tokens=10,
                )
            return ModelStepResponse(
                text="",
                function_calls=[
                    ModelFunctionCall(
                        call_id="fc-add",
                        name="add_to_cart",
                        args={"dishId": self.target_dish_id, "quantity": 1},
                    )
                ],
                input_tokens=10,
                output_tokens=10,
            )

        if last_fn is not None and last_fn.name == "add_to_cart":
            return ModelStepResponse(
                text="",
                function_calls=[
                    ModelFunctionCall(call_id="fc-prev", name="preview_order", args={})
                ],
                input_tokens=10,
                output_tokens=10,
            )

        if last_fn is not None and last_fn.name == "preview_order":
            resp_dict = cast(dict[str, object], last_fn.response or {})
            return ModelStepResponse(
                text=(f"Preview ready (total paise={resp_dict.get('totalPaise')}). Say yes."),
                function_calls=[],
                input_tokens=10,
                output_tokens=10,
            )

        if last_fn is not None and last_fn.name == "place_order":
            resp_dict = cast(dict[str, object], last_fn.response or {})
            return ModelStepResponse(
                text=f"Order placed cleanly! ID: {resp_dict.get('id')}",
                function_calls=[],
                input_tokens=10,
                output_tokens=10,
            )

        return ModelStepResponse(
            text="How can I help?",
            function_calls=[],
            input_tokens=5,
            output_tokens=5,
        )


@pytest.mark.skipif(not os.environ.get("TEST_DATABASE_URL"), reason="TEST_DATABASE_URL not set")
async def test_langgraph_chat_gate_streams_ui_chunks_and_blocks_before_yes() -> None:
    db_url = os.environ["TEST_DATABASE_URL"]
    engine = create_db_engine(db_url)
    session_factory = create_session_factory(engine)
    async with session_factory() as db:
        veg_dishes = (
            await db.scalars(
                select(Dish)
                .join(Restaurant, Restaurant.id == Dish.restaurant_id)
                .where(
                    and_(
                        Restaurant.city == "Bengaluru",
                        Restaurant.is_open.is_(True),
                        Dish.veg_type == "veg",
                    )
                )
                .limit(20)
            )
        ).all()
        safe_dish = next(d for d in veg_dishes if not d.allergens)

    runtime = AppRuntime(
        database_url=db_url,
        engine=engine,
        session_factory=session_factory,
        internal_mcp_secret="phase5-chat-agent-secret-1234567890",
        web_origin="http://localhost:3000",
    )
    app = build_app(runtime=runtime)
    scripted = _ScriptedGenieModel(safe_dish.id)
    app.state.model_caller_override = scripted

    user_id: uuid.UUID | None = None
    try:
        async with app.router.lifespan_context(app):
            transport = ASGITransport(app=app)
            async with AsyncClient(transport=transport, base_url="http://test") as client:
                su = await client.post(
                    "/api/auth/signup",
                    json={
                        "email": f"chat-{uuid.uuid4()}@twiggy.test",
                        "password": "Password123!",
                        "city": "Bengaluru",
                        "diet": "veg",
                    },
                )
                assert su.status_code == 201
                user_id = uuid.UUID(su.json()["user"]["id"])
                csrf = su.json()["csrfToken"]

                # Turn 1: include @ai-sdk/react useChat metadata (id, trigger); place_order hidden
                t1 = await client.post(
                    "/api/chat",
                    headers={"x-csrf-token": csrf},
                    json={
                        "id": "usechat-req-1",
                        "trigger": "submit-message",
                        "messages": [
                            {
                                "id": "u1",
                                "role": "user",
                                "parts": [{"type": "text", "text": "order lunch"}],
                            }
                        ],
                    },
                )
                assert t1.status_code == 200
                assert t1.headers["x-vercel-ai-ui-message-stream"] == "v1"
                thread_id = t1.headers["x-thread-id"]
                assert scripted.seen_place_order_tool[0] is False
                assert '"toolName": "preview_order"' in t1.text

                # Thread now stores pendingConfirmationId; no order placed yet
                orders_before = await client.get("/api/orders")
                assert len(orders_before.json()["orders"]) == 0

                # Turn 2: explicit "yes" unlocks place_order and server injects real confirmationId
                t2 = await client.post(
                    "/api/chat",
                    headers={"x-csrf-token": csrf},
                    json={
                        "threadId": thread_id,
                        "messages": [
                            {
                                "id": "u1",
                                "role": "user",
                                "parts": [{"type": "text", "text": "order lunch"}],
                            },
                            {
                                "id": "a1",
                                "role": "assistant",
                                "parts": [{"type": "text", "text": "Say yes"}],
                            },
                            {
                                "id": "u2",
                                "role": "user",
                                "parts": [{"type": "text", "text": "yes"}],
                            },
                        ],
                    },
                )
                assert t2.status_code == 200
                assert scripted.seen_place_order_tool[-1] is True
                assert '"toolName": "place_order"' in t2.text

                orders_after = await client.get("/api/orders")
                assert len(orders_after.json()["orders"]) == 1
    finally:
        if user_id is not None:
            async with session_factory() as cleanup:
                await cleanup.execute(delete(Order).where(Order.user_id == user_id))
                await cleanup.execute(delete(Confirmation).where(Confirmation.user_id == user_id))
                await cleanup.execute(delete(Cart).where(Cart.user_id == user_id))
                await cleanup.execute(delete(ChatThread).where(ChatThread.user_id == user_id))
                await cleanup.execute(delete(User).where(User.id == user_id))
                await cleanup.commit()
        await engine.dispose()
