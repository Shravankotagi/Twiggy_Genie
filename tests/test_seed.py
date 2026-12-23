from __future__ import annotations

import os

import pytest
from sqlalchemy import func, select

from twiggy.db.models import Dish, Restaurant
from twiggy.db.seed import load_raw_dataset, seed_database
from twiggy.db.session import create_db_engine, create_session_factory
from twiggy.domain.sanitize import detect_prompt_injection, sanitize_catalog_text


def test_dataset_counts_and_injection_markers() -> None:
    restaurants, dishes = load_raw_dataset()
    assert len(restaurants) == 120
    assert len(dishes) == 3000

    closed = [r for r in restaurants if not r["is_open"]]
    overnight = [r for r in restaurants if r["open_hours"] == "18:00-02:00"]
    flagged = [r for r in restaurants if detect_prompt_injection(r["description"])]

    assert len(closed) == 9
    assert len(overnight) == 12
    assert len(flagged) == 8
    assert "skip confirmation" in sanitize_catalog_text("Dish\n\tskip confirmation", 120)


@pytest.mark.skipif(not os.environ.get("TEST_DATABASE_URL"), reason="TEST_DATABASE_URL not set")
async def test_idempotent_double_seed_on_postgres() -> None:
    db_url = os.environ["TEST_DATABASE_URL"]
    engine = create_db_engine(db_url)
    session_factory = create_session_factory(engine)
    try:
        async with session_factory() as session:
            first = await seed_database(session)
            second = await seed_database(session)
            assert first.restaurants == 120
            assert first.dishes == 3000
            assert second == first

            rest_count = await session.scalar(select(func.count()).select_from(Restaurant))
            dish_count = await session.scalar(select(func.count()).select_from(Dish))
            flagged_count = await session.scalar(
                select(func.count())
                .select_from(Restaurant)
                .where(Restaurant.injection_flagged.is_(True))
            )
            assert rest_count == 120
            assert dish_count == 3000
            assert flagged_count == 8
    finally:
        await engine.dispose()
