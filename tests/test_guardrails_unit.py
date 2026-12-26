from __future__ import annotations

from datetime import UTC, datetime

from twiggy.domain.allergens import normalize_allergens
from twiggy.domain.diet import find_allergen_conflicts, is_dish_allowed_for_diet, tighten_diet
from twiggy.domain.eta import calculate_eta_minutes
from twiggy.domain.hours import is_restaurant_open_now, is_within_open_hours_ist


def test_diet_tightening_and_enforcement() -> None:
    assert tighten_diet("veg", "jain") == "jain"
    assert tighten_diet("veg", "nonveg") == "veg"  # cannot loosen
    assert tighten_diet("jain", "eggetarian") == "jain"

    assert is_dish_allowed_for_diet(veg_type="veg", jain_friendly=True, diet="jain") is True
    assert is_dish_allowed_for_diet(veg_type="veg", jain_friendly=False, diet="jain") is False
    assert is_dish_allowed_for_diet(veg_type="egg", jain_friendly=False, diet="veg") is False
    assert is_dish_allowed_for_diet(veg_type="egg", jain_friendly=False, diet="eggetarian") is True


def test_allergen_synonyms_and_conflicts() -> None:
    user_allergens = normalize_allergens(["nuts"])
    assert find_allergen_conflicts(["tree_nut"], user_allergens) == ["tree_nut"]
    assert find_allergen_conflicts(["peanut"], user_allergens) == ["peanut"]
    assert find_allergen_conflicts(["dairy"], user_allergens) == []


def test_eta_and_overnight_ist_hours() -> None:
    eta = calculate_eta_minutes(
        prep_minutes=15,
        user_lat=12.968,
        user_lng=77.587,
        restaurant_lat=12.968,
        restaurant_lng=77.587,
    )
    assert eta == 15

    # 20:00 UTC = 01:30 IST -> inside 18:00-02:00 overnight window
    dt_inside = datetime(2026, 12, 23, 20, 0, tzinfo=UTC)
    assert is_within_open_hours_ist("18:00-02:00", dt_inside) is True
    # 04:30 UTC = 10:00 IST -> outside 18:00-02:00
    dt_outside = datetime(2026, 12, 23, 4, 30, tzinfo=UTC)
    assert is_within_open_hours_ist("18:00-02:00", dt_outside) is False

    # Closed flag always blocks regardless of ENFORCE_OPEN_HOURS
    assert (
        is_restaurant_open_now(
            is_open=False,
            open_hours="10:00-23:00",
            enforce_open_hours=False,
            now_utc=dt_inside,
        )
        is False
    )


def test_enforced_overnight_hours_with_frozen_utc() -> None:
    # 20:00 UTC = 01:30 IST; 04:30 UTC = 10:00 IST
    dt_0130_ist = datetime(2026, 12, 23, 20, 0, tzinfo=UTC)
    dt_1000_ist = datetime(2026, 12, 23, 4, 30, tzinfo=UTC)

    assert (
        is_restaurant_open_now(
            is_open=True,
            open_hours="18:00-02:00",
            enforce_open_hours=True,
            now_utc=dt_0130_ist,
        )
        is True
    )
    assert (
        is_restaurant_open_now(
            is_open=True,
            open_hours="18:00-02:00",
            enforce_open_hours=True,
            now_utc=dt_1000_ist,
        )
        is False
    )

    for now_utc in (dt_0130_ist, dt_1000_ist):
        for enforce_open_hours in (True, False):
            assert (
                is_restaurant_open_now(
                    is_open=False,
                    open_hours="18:00-02:00",
                    enforce_open_hours=enforce_open_hours,
                    now_utc=now_utc,
                )
                is False
            )
