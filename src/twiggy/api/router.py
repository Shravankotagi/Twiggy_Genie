from __future__ import annotations

from fastapi import FastAPI

from twiggy.api.routes_auth import router as auth_router
from twiggy.api.routes_cart import router as cart_router
from twiggy.api.routes_chat import router as genie_chat_router
from twiggy.api.routes_chat_threads import router as chat_threads_router
from twiggy.api.routes_eval import router as eval_router
from twiggy.api.routes_group_orders import router as group_orders_router
from twiggy.api.routes_order_events import router as order_events_router
from twiggy.api.routes_orders import router as orders_router
from twiggy.api.routes_profile import router as profile_router
from twiggy.api.routes_restaurants import router as restaurants_router
from twiggy.api.routes_tokens import router as tokens_router
from twiggy.api.routes_weather import router as weather_router


def register_api_routes(app: FastAPI) -> None:
    """Mount all Commerce REST API routers onto FastAPI."""
    app.include_router(auth_router)
    app.include_router(profile_router)
    app.include_router(tokens_router)
    app.include_router(eval_router)
    app.include_router(restaurants_router)
    app.include_router(cart_router)
    app.include_router(orders_router)
    app.include_router(order_events_router)
    app.include_router(chat_threads_router)
    app.include_router(group_orders_router)
    app.include_router(weather_router)
    app.include_router(genie_chat_router)

    @app.get("/api/ping")
    async def api_ping() -> dict[str, object]:
        return {"ok": True, "module": "api"}
