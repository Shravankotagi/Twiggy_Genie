from __future__ import annotations

import asyncio
import contextlib
import json
import uuid
from collections.abc import AsyncIterator

import httpx2
from fastapi import APIRouter, Depends, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from twiggy.agent.confirmation_gate import ConfirmAction, ConfirmationGateState
from twiggy.agent.graph import (
    GenieTurnResult,
    GoogleGenaiCaller,
    GroqCaller,
    ModelCaller,
    run_genie_turn,
)
from twiggy.api.deps import AppRuntime, get_db_session, get_runtime, require_auth
from twiggy.config import mint_internal_mcp_token
from twiggy.contracts.commerce import AppendChatTurnRequest, ToolTraceEntryDto
from twiggy.domain.auth import AuthContext
from twiggy.domain.cart_service import view_cart
from twiggy.domain.chat_service import append_chat_turn, create_chat_thread, get_chat_thread
from twiggy.domain.errors import DomainError
from twiggy.domain.order_service import get_recent_order_preferences
from twiggy.domain.profile_service import get_profile
from twiggy.domain.weather_service import format_weather_context_line, get_weather_suggestions

router = APIRouter(prefix="/api", tags=["genie-chat"])


class ChatRequestPayload(BaseModel):
    """Permissive chat request schema accepting @ai-sdk/react transport metadata (id, trigger)."""

    model_config = ConfigDict(extra="ignore")

    id: str | None = None
    trigger: str | None = None
    threadId: str | None = None
    messages: list[dict[str, object]] = Field(min_length=1, max_length=60)
    confirmAction: ConfirmAction | None = None


def _extract_history(raw_messages: list[dict[str, object]]) -> list[tuple[str, str]]:
    history: list[tuple[str, str]] = []
    for msg in raw_messages:
        role = str(msg.get("role", "user"))
        parts = msg.get("parts")
        if isinstance(parts, list):
            texts: list[str] = []
            for p in parts:
                if isinstance(p, dict) and p.get("type") == "text":
                    texts.append(str(p.get("text", "")))
            content = " ".join(texts).strip()
        else:
            content = str(msg.get("content", "")).strip()
        if content:
            history.append((role, content))
    return history


def _sse_line(payload: dict[str, object] | str) -> str:
    if isinstance(payload, str):
        return f"data: {payload}\n\n"
    return f"data: {json.dumps(payload)}\n\n"


def _flatten_exception_messages(err: BaseException) -> list[str]:
    if isinstance(err, BaseExceptionGroup):
        msgs: list[str] = []
        for sub in err.exceptions:
            msgs.extend(_flatten_exception_messages(sub))
        return msgs
    return [str(err)] if str(err) else []


def _format_chat_error(err: BaseException) -> str:
    """Unwrap TaskGroup / ExceptionGroup wrappers into clean user-facing chat error text."""
    leaves = _flatten_exception_messages(err)
    combined = " | ".join(leaves).strip() or "Chat turn failed"
    low = combined.lower()
    if any(tok in low for tok in ("429", "rate limit", "quota", "resource_exhausted")):
        return (
            "Genie's AI service hit a rate or quota limit. Please wait a few seconds and try again."
        )
    if any(tok in low for tok in ("503", "unavailable", "high demand", "timeout")):
        return "Genie's AI service is temporarily busy. Please try your message again."
    return combined[:240]


@router.post("/chat")
async def post_chat(
    payload: ChatRequestPayload,
    request: Request,
    auth: AuthContext = Depends(require_auth),
    runtime: AppRuntime = Depends(get_runtime),
    session: AsyncSession = Depends(get_db_session),
) -> StreamingResponse:
    """Execute one LangGraph Genie turn over /mcp and stream UIMessageChunks."""
    if not runtime.chat_rate_limiter.check(str(auth.user_id)):
        raise DomainError("RATE_LIMITED", "Too many chat requests. Please wait a moment.", 429)

    model_caller: ModelCaller | None = getattr(request.app.state, "model_caller_override", None)
    active_model = runtime.gemini_model
    if model_caller is None:
        provider, api_key, active_model = runtime.resolve_llm()
        model_caller = (
            GroqCaller(api_key=api_key)
            if provider == "groq"
            else GoogleGenaiCaller(api_key=api_key)
        )

    client_history = _extract_history(payload.messages)
    user_text = ""
    for r, text in reversed(client_history):
        if r == "user":
            user_text = text
            break

    profile = await get_profile(session, auth.user_id)
    if payload.threadId:
        thread, db_msgs = await get_chat_thread(
            session, user_id=auth.user_id, thread_id=payload.threadId
        )
        # Load authoritative persisted history rather than trusting client-supplied assistant turns
        history: list[tuple[str, str]] = [(str(m.role), m.content) for m in db_msgs]
    else:
        thread = await create_chat_thread(
            session,
            user_id=auth.user_id,
            title=(user_text[:60] if user_text else "New order chat"),
        )
        history = []

    current_cart = await view_cart(session, user_id=auth.user_id, config=runtime.domain_config)
    recent_orders = (
        []
        if current_cart.items
        else await get_recent_order_preferences(session, user_id=auth.user_id, limit=5)
    )
    has_model_override = getattr(request.app.state, "model_caller_override", None) is not None
    weather_context: str | None = None
    if payload.confirmAction is None:
        weather_info = await get_weather_suggestions(
            profile.city, allow_network=not has_model_override
        )
        weather_context = format_weather_context_line(weather_info)

    req_id = getattr(request.state, "request_id", str(uuid.uuid4()))
    internal_token = mint_internal_mcp_token(
        user_id=str(auth.user_id),
        secret=runtime.internal_mcp_secret,
        ttl_seconds=300,
    )
    asgi_app = request.app

    def mcp_client_factory() -> httpx2.AsyncClient:
        return httpx2.AsyncClient(
            transport=httpx2.ASGITransport(app=asgi_app),
            base_url="http://internal-mcp",
            headers={"Authorization": f"Bearer {internal_token}", "x-request-id": str(req_id)},
            timeout=30.0,
        )

    gate_state = ConfirmationGateState(
        pending_confirmation_id=thread.pendingConfirmationId,
        pending_high_value=thread.pendingHighValue,
        high_value_confirmed=thread.highValueConfirmed,
    )

    async def stream_ui_chunks() -> AsyncIterator[str]:
        msg_id = f"msg-{uuid.uuid4()}"
        txt_id = f"txt-{uuid.uuid4()}"
        queue: asyncio.Queue[dict[str, object] | None] = asyncio.Queue()

        async def _emit(ev: dict[str, object]) -> None:
            await queue.put(ev)

        async def _run_turn() -> GenieTurnResult:
            try:
                return await run_genie_turn(
                    mcp_url="http://internal-mcp/mcp",
                    mcp_http_client_factory=mcp_client_factory,
                    profile=profile,
                    history_messages=history,
                    user_text=user_text,
                    gate_state=gate_state,
                    confirm_action=payload.confirmAction,
                    model_name=active_model,
                    model_caller=model_caller,
                    recent_orders=recent_orders,
                    current_cart=current_cart,
                    weather_context=weather_context,
                    on_event=_emit,
                    cache_session_factory=(
                        runtime.session_factory
                        if (
                            runtime.enable_response_cache
                            and not runtime.is_prod
                            and not has_model_override
                        )
                        else None
                    ),
                )
            finally:
                await queue.put(None)

        yield _sse_line({"type": "start", "messageId": msg_id})
        turn_task = asyncio.create_task(_run_turn())
        started_tool_step = False
        try:
            while True:
                item = await queue.get()
                if item is None:
                    break
                if not started_tool_step:
                    yield _sse_line({"type": "start-step"})
                    started_tool_step = True
                yield _sse_line(item)

            if started_tool_step:
                yield _sse_line({"type": "finish-step"})

            turn_result = await turn_task
            trace_dtos = [
                ToolTraceEntryDto(
                    toolCallId=tc.tool_call_id,
                    toolName=tc.tool_name,
                    args=tc.args,
                    result=None if tc.is_error else tc.output,
                    error=json.dumps(tc.output, ensure_ascii=False) if tc.is_error else None,
                )
                for tc in turn_result.tool_calls
            ]

            async with runtime.session_factory() as write_sess:
                await append_chat_turn(
                    write_sess,
                    user_id=auth.user_id,
                    thread_id=thread.id,
                    payload=AppendChatTurnRequest(
                        userMessage=user_text,
                        assistantMessage=turn_result.assistant_text,
                        toolTrace=trace_dtos,
                        pendingConfirmationId=turn_result.next_pending_confirmation_id,
                        pendingHighValue=turn_result.next_pending_high_value,
                        highValueConfirmed=turn_result.next_high_value_confirmed,
                    ),
                )

            yield _sse_line({"type": "start-step"})
            yield _sse_line({"type": "text-start", "id": txt_id})
            yield _sse_line(
                {"type": "text-delta", "id": txt_id, "delta": turn_result.assistant_text}
            )
            yield _sse_line({"type": "text-end", "id": txt_id})
            yield _sse_line({"type": "finish-step"})
            yield _sse_line({"type": "finish"})
            yield _sse_line("[DONE]")
        except Exception as err:
            if not turn_task.done():
                turn_task.cancel()
                with contextlib.suppress(BaseException):
                    await turn_task
            yield _sse_line({"type": "error", "errorText": _format_chat_error(err)})
            yield _sse_line("[DONE]")

    return StreamingResponse(
        stream_ui_chunks(),
        media_type="text/event-stream",
        headers={
            "x-thread-id": thread.id,
            "x-vercel-ai-ui-message-stream": "v1",
            "Cache-Control": "no-cache, no-transform",
        },
    )
