from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from typing import Literal, cast

from sqlalchemy import and_, select
from sqlalchemy.ext.asyncio import AsyncSession

from twiggy.contracts.commerce import (
    AppendChatTurnRequest,
    ChatMessageDto,
    ChatThreadDto,
    ToolTraceEntryDto,
)
from twiggy.db.models import ChatMessage, ChatThread
from twiggy.domain.errors import DomainError


def _thread_to_dto(row: ChatThread) -> ChatThreadDto:
    return ChatThreadDto(
        id=str(row.id),
        userId=str(row.user_id),
        title=row.title,
        pendingConfirmationId=(
            str(row.pending_confirmation_id) if row.pending_confirmation_id else None
        ),
        pendingHighValue=row.pending_high_value,
        highValueConfirmed=row.high_value_confirmed,
        createdAt=row.created_at.isoformat(),
        updatedAt=row.updated_at.isoformat(),
    )


def _msg_to_dto(row: ChatMessage) -> ChatMessageDto:
    trace = (
        [ToolTraceEntryDto.model_validate(item) for item in row.tool_trace]
        if row.tool_trace is not None
        else None
    )
    return ChatMessageDto(
        id=str(row.id),
        threadId=str(row.thread_id),
        role=cast(Literal["user", "assistant"], row.role),
        content=row.content,
        toolTrace=trace,
        createdAt=row.created_at.isoformat(),
    )


async def list_chat_threads(session: AsyncSession, *, user_id: uuid.UUID) -> list[ChatThreadDto]:
    rows = (
        await session.scalars(
            select(ChatThread)
            .where(ChatThread.user_id == user_id)
            .order_by(ChatThread.updated_at.desc())
        )
    ).all()
    return [_thread_to_dto(r) for r in rows]


async def create_chat_thread(
    session: AsyncSession, *, user_id: uuid.UUID, title: str | None = None
) -> ChatThreadDto:
    now_utc = datetime.now(UTC)
    row = ChatThread(
        user_id=user_id,
        title=(title.strip() if title else "New order chat"),
        created_at=now_utc,
        updated_at=now_utc,
    )
    session.add(row)
    await session.commit()
    await session.refresh(row)
    return _thread_to_dto(row)


async def get_chat_thread(
    session: AsyncSession, *, user_id: uuid.UUID, thread_id: str
) -> tuple[ChatThreadDto, list[ChatMessageDto]]:
    try:
        tid = uuid.UUID(thread_id)
    except ValueError as err:
        raise DomainError("NOT_FOUND", "Chat thread not found", 404) from err

    thread = await session.scalar(
        select(ChatThread).where(and_(ChatThread.id == tid, ChatThread.user_id == user_id))
    )
    if thread is None:
        raise DomainError("NOT_FOUND", "Chat thread not found", 404)

    msgs = (
        await session.scalars(
            select(ChatMessage)
            .where(ChatMessage.thread_id == thread.id)
            .order_by(ChatMessage.created_at.asc())
        )
    ).all()
    return _thread_to_dto(thread), [_msg_to_dto(m) for m in msgs]


async def append_chat_turn(
    session: AsyncSession,
    *,
    user_id: uuid.UUID,
    thread_id: str,
    payload: AppendChatTurnRequest,
) -> ChatThreadDto:
    try:
        tid = uuid.UUID(thread_id)
    except ValueError as err:
        raise DomainError("NOT_FOUND", "Chat thread not found", 404) from err

    thread = await session.scalar(
        select(ChatThread).where(and_(ChatThread.id == tid, ChatThread.user_id == user_id))
    )
    if thread is None:
        raise DomainError("NOT_FOUND", "Chat thread not found", 404)

    now_utc = datetime.now(UTC)
    if payload.userMessage is not None and payload.userMessage.strip():
        session.add(
            ChatMessage(
                thread_id=thread.id,
                role="user",
                content=payload.userMessage,
                created_at=now_utc,
            )
        )
    if payload.assistantMessage is not None:
        trace_raw: list[dict[str, object]] | None = (
            [t.model_dump(exclude_none=True) for t in payload.toolTrace]
            if payload.toolTrace is not None
            else None
        )
        session.add(
            ChatMessage(
                thread_id=thread.id,
                role="assistant",
                content=payload.assistantMessage,
                tool_trace=trace_raw,
                created_at=now_utc + timedelta(microseconds=1),
            )
        )

    if "pendingConfirmationId" in payload.model_fields_set:
        thread.pending_confirmation_id = (
            uuid.UUID(payload.pendingConfirmationId)
            if payload.pendingConfirmationId is not None
            else None
        )
    if payload.pendingHighValue is not None:
        thread.pending_high_value = payload.pendingHighValue
    if payload.highValueConfirmed is not None:
        thread.high_value_confirmed = payload.highValueConfirmed
    if payload.title is not None:
        thread.title = payload.title
    thread.updated_at = now_utc

    await session.commit()
    await session.refresh(thread)
    return _thread_to_dto(thread)
