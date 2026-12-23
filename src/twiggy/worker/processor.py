from __future__ import annotations

import asyncio
import contextlib
import json
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Final, cast

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from twiggy.contracts.commerce import OrderStatus
from twiggy.db.models import OrderEvent
from twiggy.domain.order_service import DEFAULT_ORDER_TRANSITION_DELAY_MS

ORDER_EVENT_CHANNEL: Final[str] = "order_events"

_NEXT_STATUS: Final[dict[OrderStatus, tuple[OrderStatus, str]]] = {
    "PLACED": ("ACCEPTED", "Restaurant accepted your order"),
    "ACCEPTED": ("PREPARING", "Kitchen is preparing your order"),
    "PREPARING": ("OUT_FOR_DELIVERY", "Delivery partner is on the way"),
    "OUT_FOR_DELIVERY": ("DELIVERED", "Order delivered"),
}


@dataclass(frozen=True, slots=True)
class TransitionedOrder:
    order_id: str
    user_id: str
    status: OrderStatus
    note: str
    created_at: str


async def process_due_order_transitions(
    session: AsyncSession,
    *,
    transition_delay_ms: int = DEFAULT_ORDER_TRANSITION_DELAY_MS,
    now_utc: datetime | None = None,
) -> list[TransitionedOrder]:
    """Claim due orders with FOR UPDATE SKIP LOCKED, advance 1 step, and emit pg_notify."""
    ref = now_utc or datetime.now(UTC)
    if ref.tzinfo is None:
        ref = ref.replace(tzinfo=UTC)

    claimed = (
        await session.execute(
            text(
                """
                SELECT id, user_id, status
                FROM orders
                WHERE next_transition_at IS NOT NULL
                  AND next_transition_at <= :now_utc
                  AND status IN ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY')
                ORDER BY next_transition_at ASC
                LIMIT 25
                FOR UPDATE SKIP LOCKED
                """
            ),
            {"now_utc": ref},
        )
    ).fetchall()

    results: list[TransitionedOrder] = []
    for row in claimed:
        order_id_val: uuid.UUID = row[0]
        user_id_val: uuid.UUID = row[1]
        cur_status = cast(OrderStatus, str(row[2]))
        transition = _NEXT_STATUS.get(cur_status)
        if transition is None:
            continue
        next_status, note = transition
        next_transition_at: datetime | None = (
            None
            if next_status == "DELIVERED"
            else ref + timedelta(milliseconds=transition_delay_ms)
        )

        await session.execute(
            text(
                """
                UPDATE orders
                SET status = :next_status,
                    next_transition_at = :next_transition_at,
                    updated_at = :updated_at
                WHERE id = :order_id
                """
            ),
            {
                "next_status": next_status,
                "next_transition_at": next_transition_at,
                "updated_at": ref,
                "order_id": order_id_val,
            },
        )
        ev = OrderEvent(
            order_id=order_id_val,
            status=next_status,
            note=note,
            created_at=ref,
        )
        session.add(ev)
        await session.flush()

        payload = TransitionedOrder(
            order_id=str(order_id_val),
            user_id=str(user_id_val),
            status=next_status,
            note=note,
            created_at=ev.created_at.isoformat(),
        )
        notify_json = json.dumps(
            {
                "orderId": payload.order_id,
                "userId": payload.user_id,
                "status": payload.status,
                "note": payload.note,
                "createdAt": payload.created_at,
            }
        )
        await session.execute(
            text("SELECT pg_notify(:channel, :payload)"),
            {"channel": ORDER_EVENT_CHANNEL, "payload": notify_json},
        )
        results.append(payload)

    await session.commit()
    return results


@dataclass(slots=True)
class OrderWorkerHandle:
    task: asyncio.Task[None]
    stop_event: asyncio.Event

    async def stop(self) -> None:
        self.stop_event.set()
        self.task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await self.task


def start_order_worker(
    *,
    session_factory: async_sessionmaker[AsyncSession],
    poll_interval_seconds: float = 3.0,
    on_error: Callable[[Exception], None] | None = None,
) -> OrderWorkerHandle:
    """Start background asyncio worker loop advancing due orders in Postgres."""
    stop_event = asyncio.Event()

    async def _loop() -> None:
        while not stop_event.is_set():
            try:
                async with session_factory() as session:
                    await process_due_order_transitions(session)
            except asyncio.CancelledError:
                raise
            except Exception as err:
                if on_error is not None:
                    on_error(err)
            try:
                await asyncio.wait_for(stop_event.wait(), timeout=poll_interval_seconds)
            except TimeoutError:
                continue

    task = asyncio.create_task(_loop(), name="twiggy-order-worker")
    return OrderWorkerHandle(task=task, stop_event=stop_event)
