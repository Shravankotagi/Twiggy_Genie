from __future__ import annotations

import asyncio
import contextlib
import json
import os
import socket

import httpx
import httpx2
import pytest
import uvicorn
from mcp.client.session import ClientSession
from mcp.client.streamable_http import streamable_http_client
from mcp.types import TextContent

from twiggy.api.deps import AppRuntime
from twiggy.db import create_db_engine, create_session_factory
from twiggy.mcp.auth import is_allowed_origin
from twiggy.server.app import build_app


def _find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _parse_mcp_result(result: object) -> tuple[bool, dict[str, object]]:
    is_err = bool(getattr(result, "is_error", False) or getattr(result, "isError", False))
    content = getattr(result, "content", [])
    text = "{}"
    for item in content:
        if isinstance(item, TextContent):
            text = item.text
            break
    return is_err, dict(json.loads(text))


def test_mcp_origin_allowlist() -> None:
    assert is_allowed_origin(None, "https://app.example.com") is True
    assert is_allowed_origin("http://localhost:3000", "https://app.example.com") is True
    assert is_allowed_origin("https://app.example.com", "https://app.example.com") is True
    assert is_allowed_origin("https://evil.example.com", "https://app.example.com") is False


@pytest.mark.skipif(not os.environ.get("TEST_DATABASE_URL"), reason="TEST_DATABASE_URL not set")
async def test_mcp_streamable_http_e2e_and_guardrails() -> None:
    db_url = os.environ["TEST_DATABASE_URL"]
    engine = create_db_engine(db_url)
    runtime = AppRuntime(
        database_url=db_url,
        engine=engine,
        session_factory=create_session_factory(engine),
        internal_mcp_secret="phase4-mcp-e2e-secret-1234567890",
        web_origin="http://localhost:3000",
    )
    app = build_app(runtime=runtime)
    port = _find_free_port()
    config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error")
    server = uvicorn.Server(config)
    serve_task = asyncio.create_task(server.serve())
    base_url = f"http://127.0.0.1:{port}"
    mcp_url = f"{base_url}/mcp"

    try:
        async with httpx.AsyncClient(timeout=30.0) as http:
            for _ in range(50):
                try:
                    r = await http.get(f"{base_url}/health")
                    if r.status_code == 200:
                        break
                except httpx.ConnectError:
                    await asyncio.sleep(0.1)

            # Unauthenticated & bad Origin checks
            no_auth = await http.post(
                mcp_url, json={"jsonrpc": "2.0", "id": 1, "method": "initialize"}
            )
            assert no_auth.status_code == 401

            bad_origin = await http.post(
                mcp_url,
                headers={"Origin": "https://evil.attacker.example"},
                json={"jsonrpc": "2.0", "id": 1, "method": "initialize"},
            )
            assert bad_origin.status_code == 403

            eval_res = await http.post(
                f"{base_url}/api/eval/token",
                json={"diet": "veg", "allergens": ["nuts"], "city": "Bengaluru", "budget": 600},
            )
            assert eval_res.status_code == 200
            token = eval_res.json()["token"]

        async with (
            httpx2.AsyncClient(
                headers={"Authorization": f"Bearer {token}"}, timeout=30.0
            ) as mcp_http,
            streamable_http_client(mcp_url, http_client=mcp_http) as (read_stream, write_stream),
            ClientSession(read_stream, write_stream) as mcp_session,
        ):
            await mcp_session.initialize()
            listed = await mcp_session.list_tools()
            tool_names = sorted(t.name for t in listed.tools)
            assert tool_names == [
                "add_to_cart",
                "cancel_order",
                "get_menu",
                "place_order",
                "preview_order",
                "search_restaurants",
                "track_order",
                "view_cart",
            ]

            # Search open Bengaluru restaurants (no description leakage)
            s_err, s_data = _parse_mcp_result(
                await mcp_session.call_tool("search_restaurants", {"city": "Bengaluru", "limit": 5})
            )
            assert s_err is False
            assert "description" not in json.dumps(s_data)
            assert "221B Baker Street" not in json.dumps(s_data)
            restaurants = s_data["restaurants"]
            assert isinstance(restaurants, list) and len(restaurants) > 0
            first_rest = restaurants[0]
            assert isinstance(first_rest, dict)

            # Get menu (no description) & pick first safe veg dish
            m_err, m_data = _parse_mcp_result(
                await mcp_session.call_tool("get_menu", {"restaurantId": str(first_rest["id"])})
            )
            assert m_err is False
            assert "description" not in json.dumps(m_data)
            dishes = m_data["dishes"]
            assert isinstance(dishes, list) and len(dishes) > 0
            dish = dishes[0]
            assert isinstance(dish, dict)

            # Add -> view -> preview -> place -> replay block -> track -> cancel
            a_err, _ = _parse_mcp_result(
                await mcp_session.call_tool(
                    "add_to_cart", {"dishId": str(dish["id"]), "quantity": 1}
                )
            )
            assert a_err is False

            v_err, v_data = _parse_mcp_result(await mcp_session.call_tool("view_cart", {}))
            assert v_err is False
            assert len(v_data["items"]) == 1  # type: ignore[arg-type]

            p_err, p_data = _parse_mcp_result(await mcp_session.call_tool("preview_order", {}))
            assert p_err is False
            conf_id = str(p_data["confirmationId"])

            o_err, o_data = _parse_mcp_result(
                await mcp_session.call_tool("place_order", {"confirmationId": conf_id})
            )
            assert o_err is False
            order_id = str(o_data["id"])

            # Replay fails with CONFIRMATION_INVALID
            rep_err, rep_data = _parse_mcp_result(
                await mcp_session.call_tool("place_order", {"confirmationId": conf_id})
            )
            assert rep_err is True
            assert rep_data["error"]["code"] == "CONFIRMATION_INVALID"  # type: ignore[index]

            # Track & cancel
            t_err, t_data = _parse_mcp_result(
                await mcp_session.call_tool("track_order", {"orderId": order_id})
            )
            assert t_err is False
            assert t_data["status"] == "PLACED"

            c_err, c_data = _parse_mcp_result(
                await mcp_session.call_tool(
                    "cancel_order", {"orderId": order_id, "reason": "MCP e2e done"}
                )
            )
            assert c_err is False
            assert c_data["status"] == "CANCELLED"
    finally:
        server.should_exit = True
        with contextlib.suppress(asyncio.CancelledError):
            await serve_task
        await engine.dispose()
