from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from twiggy.api.deps import get_db_session, require_auth
from twiggy.contracts.commerce import (
    AppendChatTurnRequest,
    ChatThreadDto,
    CreateChatThreadRequest,
)
from twiggy.domain.auth import AuthContext
from twiggy.domain.chat_service import (
    append_chat_turn,
    create_chat_thread,
    get_chat_thread,
    list_chat_threads,
)

router = APIRouter(prefix="/api/chat/threads", tags=["chat"])


@router.get("")
async def get_threads(
    auth: AuthContext = Depends(require_auth),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, object]:
    threads = await list_chat_threads(session, user_id=auth.user_id)
    return {"threads": [t.model_dump() for t in threads]}


@router.post("", status_code=201)
async def post_thread(
    payload: CreateChatThreadRequest | None = None,
    auth: AuthContext = Depends(require_auth),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, object]:
    thread = await create_chat_thread(
        session,
        user_id=auth.user_id,
        title=payload.title if payload is not None else None,
    )
    return {"thread": thread.model_dump()}


@router.get("/{thread_id}")
async def get_thread_detail(
    thread_id: str,
    auth: AuthContext = Depends(require_auth),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, object]:
    thread, messages = await get_chat_thread(session, user_id=auth.user_id, thread_id=thread_id)
    return {
        "thread": thread.model_dump(),
        "messages": [m.model_dump() for m in messages],
    }


@router.post("/{thread_id}/messages")
async def post_thread_turn(
    thread_id: str,
    payload: AppendChatTurnRequest,
    auth: AuthContext = Depends(require_auth),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, object]:
    updated: ChatThreadDto = await append_chat_turn(
        session, user_id=auth.user_id, thread_id=thread_id, payload=payload
    )
    return {"thread": updated.model_dump()}
