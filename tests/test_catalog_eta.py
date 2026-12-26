from __future__ import annotations

import os
import uuid

import pytest
from sqlalchemy import delete

from twiggy.config.cities import CITY_DEFAULTS
from twiggy.contracts.commerce import GetMenuInput, SearchRestaurantsInput
from twiggy.db.models import Dish, Profile, Restaurant, User
from twiggy.db.session import create_db_engine, create_session_factory
from twiggy.domain.catalog_service import get_menu, search_restaurants
from twiggy.domain.eta import calculate_eta_minutes

_RESTAURANT_ID = "TETA01"
_FAST_DISH_ID = "TETA01D1"
_SLOW_DISH_ID = "TETA01D2"
_CUISINE = "EtaMaxPrepFixture"
_FAST_PREP = 10
_SLOW_PREP = 40


@pytest.mark.skipif(not os.environ.get("TEST_DATABASE_URL"), reason="TEST_DATABASE_URL not set")
async def test_search_and_menu_eta_use_max_matching_prep() -> None:
    """Search/menu ETA is max matching prep + travel; a tight maxEtaMinutes cap excludes it."""
    db_url = os.environ["TEST_DATABASE_URL"]
    engine = create_db_engine(db_url)
    session_factory = create_session_factory(engine)
    city = CITY_DEFAULTS["Bengaluru"]
    user_id = uuid.uuid4()

    try:
        async with session_factory() as session:
            session.add(
                User(
                    id=user_id,
                    email=f"eta-max-prep-{user_id}@twiggy.test",
                    password_hash="unused-test-hash",
                    is_test=True,
                )
            )
            await session.flush()
            session.add(
                Profile(
                    user_id=user_id,
                    city=city.city,
                    address=city.address,
                    lat=city.lat,
                    lng=city.lng,
                    diet="veg",
                    allergens=[],
                )
            )
            session.add(
                Restaurant(
                    id=_RESTAURANT_ID,
                    name="Eta Max Prep Kitchen",
                    city=city.city,
                    cuisine=_CUISINE,
                    description="Fixture restaurant for max-prep ETA tests.",
                    lat=city.lat,
                    lng=city.lng,
                    rating=4.5,
                    open_hours="00:00-23:59",
                    is_open=True,
                    price_band=2,
                )
            )
            await session.flush()
            session.add(
                Dish(
                    id=_FAST_DISH_ID,
                    restaurant_id=_RESTAURANT_ID,
                    name="Quick Veg Bowl",
                    veg_type="veg",
                    jain_friendly=True,
                    spice_level=2,
                    allergens=[],
                    price_paise=15_000,
                    prep_minutes=_FAST_PREP,
                    rating=4.2,
                )
            )
            session.add(
                Dish(
                    id=_SLOW_DISH_ID,
                    restaurant_id=_RESTAURANT_ID,
                    name="Slow Veg Thali",
                    veg_type="veg",
                    jain_friendly=True,
                    spice_level=2,
                    allergens=[],
                    price_paise=18_000,
                    prep_minutes=_SLOW_PREP,
                    rating=4.4,
                )
            )
            await session.commit()

        expected_eta = calculate_eta_minutes(
            prep_minutes=_SLOW_PREP,
            user_lat=city.lat,
            user_lng=city.lng,
            restaurant_lat=city.lat,
            restaurant_lng=city.lng,
        )
        min_prep_eta = calculate_eta_minutes(
            prep_minutes=_FAST_PREP,
            user_lat=city.lat,
            user_lng=city.lng,
            restaurant_lat=city.lat,
            restaurant_lng=city.lng,
        )
        assert expected_eta == _SLOW_PREP
        assert min_prep_eta == _FAST_PREP
        tight_cap = min_prep_eta + 5
        assert min_prep_eta <= tight_cap < expected_eta

        async with session_factory() as session:
            search = await search_restaurants(
                session,
                user_id=user_id,
                params=SearchRestaurantsInput(cuisine=_CUISINE, limit=5),
            )
            assert search.total == 1
            assert search.restaurants[0].id == _RESTAURANT_ID
            assert search.restaurants[0].etaMinutes == expected_eta

            filtered = await search_restaurants(
                session,
                user_id=user_id,
                params=SearchRestaurantsInput(
                    cuisine=_CUISINE,
                    maxEtaMinutes=tight_cap,
                    limit=5,
                ),
            )
            assert filtered.total == 0
            assert filtered.restaurants == []

            menu = await get_menu(
                session,
                user_id=user_id,
                params=GetMenuInput(restaurantId=_RESTAURANT_ID),
            )
            assert {d.id for d in menu.dishes} == {_FAST_DISH_ID, _SLOW_DISH_ID}
            assert menu.restaurant.etaMinutes == expected_eta
    finally:
        async with session_factory() as session:
            await session.execute(delete(Restaurant).where(Restaurant.id == _RESTAURANT_ID))
            await session.execute(delete(User).where(User.id == user_id))
            await session.commit()
        await engine.dispose()
