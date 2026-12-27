from __future__ import annotations

import json
from typing import cast

import httpx
import pytest
import respx
from google.genai import types
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from twiggy.agent.graph import GroqCaller
from twiggy.api.deps import AppRuntime
from twiggy.api.routes_chat import _format_chat_error
from twiggy.db import create_db_engine, create_session_factory
from twiggy.domain.errors import DomainError


async def test_groq_caller_serializes_tools_retries_429_and_parses_calls() -> None:
    seen_payloads: list[dict[str, object]] = []

    with respx.mock(assert_all_called=True) as mock:
        route = mock.post("https://api.groq.com/openai/v1/chat/completions")

        def _responder(request: httpx.Request) -> httpx.Response:
            seen_payloads.append(cast(dict[str, object], json.loads(request.content.decode())))
            if len(seen_payloads) == 1:
                return httpx.Response(
                    429,
                    headers={"retry-after": "0.01"},
                    json={"error": {"message": "Rate limit reached"}},
                )
            return httpx.Response(
                200,
                json={
                    "choices": [
                        {
                            "message": {
                                "role": "assistant",
                                "content": None,
                                "tool_calls": [
                                    {
                                        "id": "call_123",
                                        "type": "function",
                                        "function": {
                                            "name": "search_restaurants",
                                            "arguments": '{"city":"Bengaluru","veg":true}',
                                        },
                                    }
                                ],
                            }
                        }
                    ],
                    "usage": {"prompt_tokens": 110, "completion_tokens": 24},
                },
            )

        route.side_effect = _responder

        async with httpx.AsyncClient() as client:
            caller = GroqCaller("gsk_test_dummy", http_client=client)
            contents = [
                types.Content(role="user", parts=[types.Part.from_text(text="Find veg food")]),
                types.Content(
                    role="model",
                    parts=[
                        types.Part(
                            function_call=types.FunctionCall(
                                id="prev_1",
                                name="view_cart",
                                args={},
                            )
                        )
                    ],
                ),
                types.Content(
                    role="user",
                    parts=[
                        types.Part.from_function_response(
                            name="view_cart", response={"items": []}, id="prev_1"
                        )
                    ],
                ),
            ]
            decls = [
                types.FunctionDeclaration(
                    name="search_restaurants",
                    description="Search restaurants",
                    parameters_json_schema={
                        "type": "object",
                        "properties": {"city": {"type": "string"}},
                    },
                )
            ]
            res = await caller.generate(
                model="openai/gpt-oss-120b",
                system_instruction="You are Twiggy Genie.",
                contents=contents,
                tool_declarations=decls,
            )

        assert len(seen_payloads) == 2
        sent_msgs = cast(list[dict[str, object]], seen_payloads[1]["messages"])
        assert sent_msgs[0] == {"role": "system", "content": "You are Twiggy Genie."}
        assert sent_msgs[2]["role"] == "assistant"
        assert sent_msgs[3] == {
            "role": "tool",
            "tool_call_id": "prev_1",
            "content": '{"items": []}',
        }
        assert len(res.function_calls) == 1
        assert res.function_calls[0].call_id == "call_123"
        assert res.function_calls[0].name == "search_restaurants"
        assert res.function_calls[0].args == {"city": "Bengaluru", "veg": True}
        assert res.input_tokens == 110
        assert res.output_tokens == 24


async def test_resolve_llm_and_taskgroup_error_unwrapping() -> None:
    engine = create_db_engine("postgresql+asyncpg://postgres:postgres@127.0.0.1:5432/postgres")
    session_factory: async_sessionmaker[AsyncSession] = create_session_factory(engine)
    try:
        rt_both = AppRuntime(
            database_url="postgresql+asyncpg://postgres:postgres@127.0.0.1:5432/postgres",
            engine=engine,
            session_factory=session_factory,
            internal_mcp_secret="secret-1234567890-abcdef",
            web_origin="http://localhost:3000",
            llm_provider="auto",
            google_api_key="gem_key",
            groq_api_key="groq_key",
        )
        assert rt_both.resolve_llm() == ("groq", "groq_key", "openai/gpt-oss-120b")

        rt_gem = AppRuntime(
            database_url="postgresql+asyncpg://postgres:postgres@127.0.0.1:5432/postgres",
            engine=engine,
            session_factory=session_factory,
            internal_mcp_secret="secret-1234567890-abcdef",
            web_origin="http://localhost:3000",
            llm_provider="gemini",
            google_api_key="gem_key",
            groq_api_key="groq_key",
        )
        assert rt_gem.resolve_llm() == ("gemini", "gem_key", "gemini-3.5-flash-lite")

        rt_none = AppRuntime(
            database_url="postgresql+asyncpg://postgres:postgres@127.0.0.1:5432/postgres",
            engine=engine,
            session_factory=session_factory,
            internal_mcp_secret="secret-1234567890-abcdef",
            web_origin="http://localhost:3000",
        )
        with pytest.raises(DomainError):
            rt_none.resolve_llm()
    finally:
        await engine.dispose()

    wrapped_429 = ExceptionGroup(
        "unhandled errors in a TaskGroup",
        [RuntimeError("HTTP/1.1 429 Too Many Requests: RESOURCE_EXHAUSTED")],
    )
    msg = _format_chat_error(wrapped_429)
    assert "TaskGroup" not in msg
    assert "rate or quota limit" in msg.lower()


async def test_groq_caller_falls_back_when_daily_requests_exhausted() -> None:
    seen_models: list[str] = []
    with respx.mock(assert_all_called=True) as mock:
        route = mock.post("https://api.groq.com/openai/v1/chat/completions")

        def _responder(request: httpx.Request) -> httpx.Response:
            body = cast(dict[str, object], json.loads(request.content.decode()))
            seen_models.append(str(body.get("model")))
            if len(seen_models) == 1:
                return httpx.Response(
                    429,
                    headers={"x-ratelimit-remaining-requests": "0", "retry-after": "3600"},
                    json={"error": {"message": "RPD exhausted"}},
                )
            return httpx.Response(
                200,
                json={
                    "choices": [{"message": {"role": "assistant", "content": "Switched cleanly!"}}],
                    "usage": {"prompt_tokens": 10, "completion_tokens": 4},
                },
            )

        route.side_effect = _responder
        async with httpx.AsyncClient() as client:
            caller = GroqCaller("gsk_test_dummy", http_client=client)
            res = await caller.generate(
                model="openai/gpt-oss-120b",
                system_instruction="sys",
                contents=[types.Content(role="user", parts=[types.Part.from_text(text="hi")])],
                tool_declarations=[],
            )
    assert seen_models == ["openai/gpt-oss-120b", "qwen/qwen3.8-27b"]
    assert res.text == "Switched cleanly!"


async def test_groq_caller_rotates_keys_and_recovers_tool_choice_none() -> None:
    seen_auths: list[str] = []
    seen_models: list[str] = []
    with respx.mock(assert_all_called=True) as mock:
        route = mock.post("https://api.groq.com/openai/v1/chat/completions")

        def _responder(request: httpx.Request) -> httpx.Response:
            body = cast(dict[str, object], json.loads(request.content.decode()))
            seen_auths.append(str(request.headers.get("authorization")))
            seen_models.append(str(body.get("model")))
            if len(seen_auths) == 1:
                return httpx.Response(429, json={"error": {"message": "TPD exhausted"}})
            if len(seen_auths) == 2:
                return httpx.Response(
                    400,
                    json={"error": {"message": "Tool choice is none, but model called a tool"}},
                )
            return httpx.Response(
                200,
                json={
                    "choices": [{"message": {"role": "assistant", "content": "No soy-free dish."}}],
                    "usage": {"prompt_tokens": 20, "completion_tokens": 6},
                },
            )

        route.side_effect = _responder
        async with httpx.AsyncClient() as client:
            caller = GroqCaller(
                "gsk_key_one",
                extra_api_keys=["gsk_key_two"],
                http_client=client,
            )
            res = await caller.generate(
                model="openai/gpt-oss-120b",
                system_instruction="sys",
                contents=[types.Content(role="user", parts=[types.Part.from_text(text="hi")])],
                tool_declarations=[],
            )
    assert seen_auths == ["Bearer gsk_key_one", "Bearer gsk_key_two", "Bearer gsk_key_two"]
    assert seen_models == ["openai/gpt-oss-120b", "openai/gpt-oss-120b", "openai/gpt-oss-120b"]
    assert res.text == "No soy-free dish."
