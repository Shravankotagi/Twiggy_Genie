from __future__ import annotations

import json
import uuid
from collections.abc import AsyncIterator

import httpx2
from fastapi import APIRouter, Depends, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from twiggy.agent.confirmation_gate import ConfirmAction, ConfirmationGateState
from twiggy.agent.graph import GoogleGenaiCaller, ModelCaller, run_genie_turn
from twiggy.api.deps import AppRuntime, get_db_session, get_runtime, require_auth
from twiggy.config import mint_internal_mcp_token
from twiggy.contracts.commerce import AppendChatTurnRequest, ToolTraceEntryDto
from twiggy.domain.auth import AuthContext
from twiggy.domain.chat_service import append_chat_turn, create_chat_thread, get_chat_thread
from twiggy.domain.errors import DomainError
from twiggy.domain.profile_service import get_profile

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


@router.post("/chat")
async def post_chat(
    payload: ChatRequestPayload,
    request: Request,
    auth: AuthContext = Depends(require_auth),
    runtime: AppRuntime = Depends(get_runtime),
    session: AsyncSession = Depends(get_db_session),
) -> StreamingResponse:
    """Execute one LangGraph + google-genai Genie turn over /mcp and stream UIMessageChunks."""
    model_caller: ModelCaller | None = getattr(request.app.state, "model_caller_override", None)
    if model_caller is None:
        if not runtime.google_api_key:
            raise DomainError("CONFLICT", "GOOGLE_GENERATIVE_AI_API_KEY not configured", 503)
        model_caller = GoogleGenaiCaller(api_key=runtime.google_api_key)

    history = _extract_history(payload.messages)
    user_text = ""
    for r, text in reversed(history):
        if r == "user":
            user_text = text
            break

    profile = await get_profile(session, auth.user_id)
    if payload.threadId:
        thread, _ = await get_chat_thread(session, user_id=auth.user_id, thread_id=payload.threadId)
    else:
        thread = await create_chat_thread(
            session,
            user_id=auth.user_id,
            title=(user_text[:60] if user_text else "New order chat"),
        )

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

    turn_result = await run_genie_turn(
        mcp_url="http://internal-mcp/mcp",
        mcp_http_client_factory=mcp_client_factory,
        profile=profile,
        history_messages=history,
        user_text=user_text,
        gate_state=ConfirmationGateState(
            pending_confirmation_id=thread.pendingConfirmationId,
            pending_high_value=thread.pendingHighValue,
            high_value_confirmed=thread.highValueConfirmed,
        ),
        confirm_action=payload.confirmAction,
        model_name=runtime.gemini_model,
        model_caller=model_caller,
    )

    trace_dtos = [
        ToolTraceEntryDto(
            toolCallId=tc.tool_call_id,
            toolName=tc.tool_name,
            args=tc.args,
            result=None if tc.is_error else tc.output,
            error=json.dumps(tc.output) if tc.is_error else None,
        )
        for tc in turn_result.tool_calls
    ]

    await append_chat_turn(
        session,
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

    async def stream_ui_chunks() -> AsyncIterator[str]:
        msg_id = f"msg-{uuid.uuid4()}"
        txt_id = f"txt-{uuid.uuid4()}"
        yield _sse_line({"type": "start", "messageId": msg_id})
        if turn_result.tool_calls:
            yield _sse_line({"type": "start-step"})
            for tc in turn_result.tool_calls:
                yield _sse_line(
                    {
                        "type": "tool-input-available",
                        "toolCallId": tc.tool_call_id,
                        "toolName": tc.tool_name,
                        "input": tc.args,
                    }
                )
                if tc.is_error:
                    yield _sse_line(
                        {
                            "type": "tool-output-error",
                            "toolCallId": tc.tool_call_id,
                            "errorText": json.dumps(tc.output),
                        }
                    )
                else:
                    yield _sse_line(
                        {
                            "type": "tool-output-available",
                            "toolCallId": tc.tool_call_id,
                            "output": tc.output,
                        }
                    )
            yield _sse_line({"type": "finish-step"})

        yield _sse_line({"type": "start-step"})
        yield _sse_line({"type": "text-start", "id": txt_id})
        yield _sse_line({"type": "text-delta", "id": txt_id, "delta": turn_result.assistant_text})
        yield _sse_line({"type": "text-end", "id": txt_id})
        yield _sse_line({"type": "finish-step"})
        yield _sse_line({"type": "finish"})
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
