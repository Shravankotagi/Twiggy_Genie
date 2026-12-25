from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path

from twiggy.agent.prompt import build_genie_system_prompt
from twiggy.contracts.auth_profile import ProfileResponse
from twiggy.domain.weather_service import (
    build_five_weather_suggestions,
    format_weather_context_line,
    get_weather_suggestions,
    resolve_ist_time_slot,
)


def test_ist_time_slots_across_day() -> None:
    # IST = UTC + 05:30
    assert (
        resolve_ist_time_slot(datetime(2026, 12, 25, 2, 0, tzinfo=UTC))[0] == "morning"
    )  # 07:30 IST
    assert (
        resolve_ist_time_slot(datetime(2026, 12, 25, 8, 30, tzinfo=UTC))[0] == "afternoon"
    )  # 14:00 IST
    assert (
        resolve_ist_time_slot(datetime(2026, 12, 25, 13, 30, tzinfo=UTC))[0] == "evening"
    )  # 19:00 IST
    assert (
        resolve_ist_time_slot(datetime(2026, 12, 25, 18, 0, tzinfo=UTC))[0] == "late_night"
    )  # 23:30 IST


def test_five_weather_suggestions_and_recommendations() -> None:
    rainy = build_five_weather_suggestions(
        city="Mumbai", temp_c=27, condition_code=63, time_slot="evening"
    )
    assert len(rainy) == 5
    assert [c.id for c in rainy if c.isRecommendedNow] == ["rainy-monsoon"]

    sunny = build_five_weather_suggestions(
        city="Chennai", temp_c=34, condition_code=0, time_slot="afternoon"
    )
    assert [c.id for c in sunny if c.isRecommendedNow] == ["sunny-coolers"]

    cozy = build_five_weather_suggestions(
        city="Delhi", temp_c=16, condition_code=1, time_slot="evening"
    )
    assert [c.id for c in cozy if c.isRecommendedNow] == ["cool-cozy"]

    late = build_five_weather_suggestions(
        city="Bengaluru", temp_c=22, condition_code=2, time_slot="late_night"
    )
    assert [c.id for c in late if c.isRecommendedNow] == ["late-night-comfort"]


async def test_weather_fallback_and_prompt_injection() -> None:
    res = await get_weather_suggestions("Bengaluru", allow_network=False)
    assert res.city == "Bengaluru"
    assert res.source == "fallback"
    assert len(res.suggestions) == 5
    assert sum(1 for s in res.suggestions if s.isRecommendedNow) == 1

    ctx_line = format_weather_context_line(res)
    profile = ProfileResponse(
        userId="u-1",
        city="Bengaluru",
        address="Indiranagar, Bengaluru",
        lat=12.9716,
        lng=77.5946,
        diet="veg",
        allergens=["peanut"],
        defaultBudgetPaise=50000,
        updatedAt="2026-12-25T10:00:00+00:00",
    )
    prompt = build_genie_system_prompt(profile=profile, weather_context=ctx_line)
    assert "LOCAL CONTEXT:" in prompt
    assert "Bengaluru" in prompt


def test_next_config_allows_self_microphone() -> None:
    cfg = Path("apps/web/next.config.ts").read_text(encoding="utf-8")
    assert "microphone=(self)" in cfg
    assert "microphone=()" not in cfg
