from __future__ import annotations

import asyncio
import json
from dataclasses import dataclass
from pathlib import Path
from typing import TypedDict

from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from twiggy.config import get_settings
from twiggy.db.models import Dish, Restaurant
from twiggy.db.session import create_db_engine, create_session_factory
from twiggy.domain.sanitize import detect_prompt_injection


class RawRestaurantRow(TypedDict):
    id: str
    name: str
    city: str
    cuisine: str
    description: str
    lat: float
    lng: float
    rating: float
    open_hours: str
    is_open: bool
    price_band: int


class RawDishRow(TypedDict):
    id: str
    restaurant_id: str
    name: str
    veg_type: str
    jain_friendly: bool
    spice_level: int
    allergens: list[str]
    price: float
    prep_minutes: int
    rating: float


@dataclass(frozen=True, slots=True)
class SeedResult:
    restaurants: int
    dishes: int
    injection_flagged: int


def default_data_dir() -> Path:
    """Resolve repository data/ directory containing restaurants.json and dishes.json."""
    return Path(__file__).resolve().parents[3] / "data"


def load_raw_dataset(
    data_dir: Path | None = None,
) -> tuple[list[RawRestaurantRow], list[RawDishRow]]:
    """Read and parse raw JSON seed files from data/."""
    target = data_dir or default_data_dir()
    restaurants_raw: list[RawRestaurantRow] = json.loads(
        (target / "restaurants.json").read_text(encoding="utf-8")
    )
    dishes_raw: list[RawDishRow] = json.loads((target / "dishes.json").read_text(encoding="utf-8"))
    return restaurants_raw, dishes_raw


async def seed_database(session: AsyncSession, data_dir: Path | None = None) -> SeedResult:
    """Idempotently upsert all 120 restaurants and 3,000 dishes into Postgres."""
    restaurants_raw, dishes_raw = load_raw_dataset(data_dir)
    flagged_count = 0

    rest_values: list[dict[str, object]] = []
    for row in restaurants_raw:
        flagged = detect_prompt_injection(f"{row['name']} {row['cuisine']} {row['description']}")
        if flagged:
            flagged_count += 1
        rest_values.append(
            {
                "id": row["id"],
                "name": row["name"],
                "city": row["city"],
                "cuisine": row["cuisine"],
                "description": row["description"],
                "injection_flagged": flagged,
                "lat": float(row["lat"]),
                "lng": float(row["lng"]),
                "rating": float(row["rating"]),
                "open_hours": row["open_hours"],
                "is_open": bool(row["is_open"]),
                "price_band": int(row["price_band"]),
            }
        )

    stmt_rest = pg_insert(Restaurant).values(rest_values)
    stmt_rest = stmt_rest.on_conflict_do_update(
        index_elements=[Restaurant.id],
        set_={
            "name": stmt_rest.excluded.name,
            "city": stmt_rest.excluded.city,
            "cuisine": stmt_rest.excluded.cuisine,
            "description": stmt_rest.excluded.description,
            "injection_flagged": stmt_rest.excluded.injection_flagged,
            "lat": stmt_rest.excluded.lat,
            "lng": stmt_rest.excluded.lng,
            "rating": stmt_rest.excluded.rating,
            "open_hours": stmt_rest.excluded.open_hours,
            "is_open": stmt_rest.excluded.is_open,
            "price_band": stmt_rest.excluded.price_band,
        },
    )
    await session.execute(stmt_rest)

    dish_values: list[dict[str, object]] = [
        {
            "id": d["id"],
            "restaurant_id": d["restaurant_id"],
            "name": d["name"],
            "veg_type": d["veg_type"],
            "jain_friendly": bool(d["jain_friendly"]),
            "spice_level": int(d["spice_level"]),
            "allergens": [str(a) for a in d["allergens"]],
            "price_paise": int(round(float(d["price"]) * 100)),
            "prep_minutes": int(d["prep_minutes"]),
            "rating": float(d["rating"]),
        }
        for d in dishes_raw
    ]

    chunk_size = 500
    for idx in range(0, len(dish_values), chunk_size):
        batch = dish_values[idx : idx + chunk_size]
        stmt_dish = pg_insert(Dish).values(batch)
        stmt_dish = stmt_dish.on_conflict_do_update(
            index_elements=[Dish.id],
            set_={
                "restaurant_id": stmt_dish.excluded.restaurant_id,
                "name": stmt_dish.excluded.name,
                "veg_type": stmt_dish.excluded.veg_type,
                "jain_friendly": stmt_dish.excluded.jain_friendly,
                "spice_level": stmt_dish.excluded.spice_level,
                "allergens": stmt_dish.excluded.allergens,
                "price_paise": stmt_dish.excluded.price_paise,
                "prep_minutes": stmt_dish.excluded.prep_minutes,
                "rating": stmt_dish.excluded.rating,
            },
        )
        await session.execute(stmt_dish)

    await session.commit()
    return SeedResult(
        restaurants=len(rest_values),
        dishes=len(dish_values),
        injection_flagged=flagged_count,
    )


async def _run_cli() -> None:
    settings = get_settings()
    engine = create_db_engine(settings.DATABASE_URL.get_secret_value())
    session_factory = create_session_factory(engine)
    try:
        async with session_factory() as session:
            res = await seed_database(session)
            print(
                f"Seeded {res.restaurants} restaurants "
                f"({res.injection_flagged} flagged) and {res.dishes} dishes."
            )
    finally:
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(_run_cli())
