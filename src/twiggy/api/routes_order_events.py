from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator

import psycopg
from fastapi import APIRouter, Depends, Request
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from twiggy.api.deps import AppRuntime, get_db_session, get_runtime, require_auth
from twiggy.db.session import to_psycopg_url
from twiggy.domain.auth import AuthContext
from twiggy.domain.order_service import track_order
from twiggy.worker.processor import ORDER_EVENT_CHANNEL

router = APIRouter(prefix="/api/orders", tags=["order-events"])


@router.get("/{order_id}/events")
async def stream_order_events(
    order_id: str,
    request: Request,
    auth: AuthContext = Depends(require_auth),
    runtime: AppRuntime = Depends(get_runtime),
    session: AsyncSession = Depends(get_db_session),
) -> StreamingResponse:
    """SSE stream emitting initial order snapshot + live Postgres LISTEN/NOTIFY transitions."""
    initial = await track_order(session, user_id=auth.user_id, order_id=order_id)
    pg_url = to_psycopg_url(runtime.database_url)

    async def event_stream() -> AsyncIterator[str]:
        yield f"data: {json.dumps({'type': 'snapshot', 'order': initial.model_dump()})}\n\n"
        if initial.status in ("DELIVERED", "CANCELLED"):
            return

        async with await psycopg.AsyncConnection.connect(pg_url, autocommit=True) as conn:
            await conn.execute(f"LISTEN {ORDER_EVENT_CHANNEL}")
            gen = conn.notifies(timeout=20.0)
            while not await request.is_disconnected():
                try:
                    async for notify in gen:
                        if await request.is_disconnected():
                            break
                        try:
                            data = json.loads(notify.payload)
                        except ValueError:
                            continue
                        if data.get("orderId") != order_id:
                            continue
                        yield f"data: {json.dumps({'type': 'update', 'event': data})}\n\n"
                        if data.get("status") in ("DELIVERED", "CANCELLED"):
                            return
                except TimeoutError:
                    yield ": keep-alive\n\n"
                await asyncio.sleep(0)

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
        },
    )
