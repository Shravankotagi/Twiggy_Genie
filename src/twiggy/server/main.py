from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI

from twiggy.api.deps import AppRuntime
from twiggy.config import get_settings
from twiggy.db import create_db_engine, create_session_factory
from twiggy.domain.runtime import DomainRuntimeConfig
from twiggy.server.app import build_app
from twiggy.worker.processor import start_order_worker

logger = logging.getLogger("twiggy.main")


def create_production_app() -> FastAPI:
    """Create the FastAPI ASGI app configured from runtime environment and worker."""
    settings = get_settings()
    db_url = settings.DATABASE_URL.get_secret_value()
    engine = create_db_engine(db_url)
    session_factory = create_session_factory(engine)
    runtime = AppRuntime(
        database_url=db_url,
        engine=engine,
        session_factory=session_factory,
        internal_mcp_secret=settings.MCP_INTERNAL_TOKEN_SECRET.get_secret_value(),
        web_origin=settings.WEB_ORIGIN,
        is_prod=settings.NODE_ENV == "production",
        enable_response_cache=(
            False if settings.NODE_ENV == "production" else settings.ENABLE_RESPONSE_CACHE
        ),
        llm_provider=settings.LLM_PROVIDER,
        google_api_key=(
            settings.GOOGLE_GENERATIVE_AI_API_KEY.get_secret_value()
            if settings.GOOGLE_GENERATIVE_AI_API_KEY is not None
            else None
        ),
        gemini_model=settings.GEMINI_MODEL,
        groq_api_key=(
            settings.GROQ_API_KEY.get_secret_value() if settings.GROQ_API_KEY is not None else None
        ),
        groq_model=settings.GROQ_MODEL,
        domain_config=DomainRuntimeConfig(
            enforce_open_hours=settings.ENFORCE_OPEN_HOURS,
            eta_road_factor=settings.ETA_ROAD_FACTOR,
            eta_speed_kmh=settings.ETA_SPEED_KMH,
        ),
    )

    @asynccontextmanager
    async def worker_lifespan(_app: FastAPI) -> AsyncIterator[None]:
        worker = start_order_worker(
            session_factory=session_factory,
            on_error=lambda err: logger.exception("Order worker tick failed: %s", err),
        )
        try:
            yield
        finally:
            await worker.stop()

    return build_app(runtime=runtime, extra_lifespan=worker_lifespan)


app = create_production_app()
