from __future__ import annotations

import contextlib
import json
from collections.abc import AsyncIterator

import psycopg
from fastapi import APIRouter, Depends, Request
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from twiggy.api.deps import AppRuntime, get_db_session, get_runtime, require_auth
from twiggy.db.session import to_psycopg_url
from twiggy.domain.auth import AuthContext
from twiggy.domain.order_service import ORDER_EVENT_CHANNEL, track_order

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
        if initial.status in ("DELIVERED", "CANCELLED"):
            yield f"event: snapshot\ndata: {json.dumps(initial.model_dump())}\n\n"
            return

        try:
            async with await psycopg.AsyncConnection.connect(pg_url, autocommit=True) as conn:
                # Subscribe before refreshing snapshot so no transition is missed
                await conn.execute(f"LISTEN {ORDER_EVENT_CHANNEL}")
                async with runtime.session_factory() as refresh_sess:
                    latest = await track_order(
                        refresh_sess, user_id=auth.user_id, order_id=order_id
                    )
                yield f"event: snapshot\ndata: {json.dumps(latest.model_dump())}\n\n"
                if latest.status in ("DELIVERED", "CANCELLED"):
                    return

                while not await request.is_disconnected():
                    received_terminal = False
                    async for notify in conn.notifies(timeout=15.0):
                        if await request.is_disconnected():
                            break
                        try:
                            data = json.loads(notify.payload)
                        except ValueError:
                            continue
                        if data.get("orderId") != order_id:
                            continue
                        yield f"event: order_status\ndata: {json.dumps(data)}\n\n"
                        if data.get("status") in ("DELIVERED", "CANCELLED"):
                            received_terminal = True
                            break
                    if received_terminal:
                        return
                    if not await request.is_disconnected():
                        yield ": keep-alive\n\n"
        except Exception:
            with contextlib.suppress(Exception):
                yield f"event: snapshot\ndata: {json.dumps(initial.model_dump())}\n\n"

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
        },
    )
