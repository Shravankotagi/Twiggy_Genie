from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Final, Literal
from zoneinfo import ZoneInfo

import httpx2

from twiggy.config import CITY_DEFAULTS, CityDefaultLocation, resolve_city_defaults
from twiggy.contracts.weather import (
    TimeSlot,
    WeatherSuggestionCard,
    WeatherSuggestionsResponse,
)

IST = ZoneInfo("Asia/Kolkata")
WEATHER_CACHE_TTL_SECONDS: Final[float] = 900.0


@dataclass(frozen=True, slots=True)
class _CachedCityWeather:
    temp_c: int
    condition_code: int
    source: Literal["open-meteo", "fallback"]
    fetched_monotonic: float


_CITY_WEATHER_CACHE: dict[str, _CachedCityWeather] = {}
_CITY_LOCKS: dict[str, asyncio.Lock] = {}

_FALLBACK_CITY_TEMPS: Final[dict[str, tuple[int, int]]] = {
    "Bengaluru": (24, 2),
    "Mumbai": (29, 2),
    "Delhi": (23, 0),
    "Hyderabad": (27, 1),
    "Chennai": (31, 1),
    "Pune": (25, 2),
}


def resolve_ist_time_slot(now_utc: datetime | None = None) -> tuple[TimeSlot, str]:
    """Return current Asia/Kolkata meal time slot and display label."""
    ref = now_utc or datetime.now(UTC)
    if ref.tzinfo is None:
        ref = ref.replace(tzinfo=UTC)
    ist_hour = ref.astimezone(IST).hour
    if 6 <= ist_hour < 12:
        return ("morning", "Morning")
    if 12 <= ist_hour < 17:
        return ("afternoon", "Afternoon")
    if 17 <= ist_hour < 21:
        return ("evening", "Evening")
    return ("late_night", "Late Night")


def describe_wmo_code(code: int, *, time_slot: TimeSlot) -> tuple[str, str]:
    """Map WMO weather code and time slot to human-readable label and icon."""
    if code >= 95:
        return ("Thunderstorm", "⛈️")
    if (51 <= code <= 67) or (80 <= code <= 82):
        return ("Rain showers", "🌧️")
    if code in (45, 48):
        return ("Misty & hazy", "🌫️")
    if code in (2, 3):
        return ("Partly cloudy", "⛅")
    if time_slot == "late_night":
        return ("Clear night", "🌙")
    return ("Clear sky", "☀️")


def _recommended_mood_id(*, temp_c: int, condition_code: int, time_slot: TimeSlot) -> str:
    if (51 <= condition_code <= 67) or (80 <= condition_code <= 82) or condition_code >= 95:
        return "rainy-monsoon"
    if time_slot == "late_night":
        return "late-night-comfort"
    if temp_c >= 30 and condition_code in (0, 1):
        return "sunny-coolers"
    if temp_c <= 22:
        return "cool-cozy"
    if time_slot == "evening":
        return "breezy-street"
    return "cool-cozy" if time_slot == "afternoon" else "breezy-street"


def build_five_weather_suggestions(
    *, city: str, temp_c: int, condition_code: int, time_slot: TimeSlot
) -> list[WeatherSuggestionCard]:
    """Return 5 distinct weather-mood quick suggestions tailored to city safety rules."""
    recommended_id = _recommended_mood_id(
        temp_c=temp_c, condition_code=condition_code, time_slot=time_slot
    )
    presets = [
        (
            "rainy-monsoon",
            "🌧️",
            "Rainy & Monsoon Cravings",
            "Hot spicy starters, soup & warm bites under ₹350",
            (
                f"It's rainy weather in {city} — suggest a hot, spicy safe meal "
                "under ₹350 and preview it"
            ),
        ),
        (
            "sunny-coolers",
            "☀️",
            "Sunny & Hot Coolers",
            "Refreshing cold drinks, lassi & light bowls",
            (
                f"It's warm and sunny in {city} — order a refreshing cold dessert, "
                "drink, or light veg meal safe for me"
            ),
        ),
        (
            "cool-cozy",
            "❄️",
            "Cool Breeze & Cozy Meal",
            "Warm curries, rotis & hearty dinner picks",
            (
                f"Cool-weather comfort cravings in {city} — pick a warm, hearty "
                "safe meal under ₹450 and preview it"
            ),
        ),
        (
            "breezy-street",
            "⛅",
            "Breezy Evening Street Bites",
            "Quick-ETA chaat, snacks & evening favorites",
            (
                f"Breezy evening weather in {city} — order a quick street food or "
                "snack arriving within 30 minutes"
            ),
        ),
        (
            "late-night-comfort",
            "🌙",
            "Stormy & Late-Night Comfort",
            "Open-now comfort dishes for late cravings",
            (
                f"Looking for stormy or late-night comfort food open now in {city} "
                "— pick a safe dish and preview it"
            ),
        ),
    ]
    return [
        WeatherSuggestionCard(
            id=item_id,
            icon=icon,
            title=title,
            subtitle=subtitle,
            prompt=prompt,
            isRecommendedNow=(item_id == recommended_id),
        )
        for item_id, icon, title, subtitle, prompt in presets
    ]


def _resolve_city_coords(city: str) -> CityDefaultLocation:
    return resolve_city_defaults(city) or CITY_DEFAULTS["Bengaluru"]


async def fetch_city_weather(
    city: str,
    *,
    now_utc: datetime | None = None,
    allow_network: bool = True,
) -> tuple[int, int, Literal["open-meteo", "fallback"]]:
    """Fetch live Open-Meteo temp & WMO code with 15-min cache and fallback."""
    resolved = _resolve_city_coords(city)
    if not allow_network:
        slot, _ = resolve_ist_time_slot(now_utc)
        base_temp, base_code = _FALLBACK_CITY_TEMPS.get(resolved.city, (26, 2))
        adj_temp = base_temp + (2 if slot == "afternoon" else -3 if slot == "late_night" else 0)
        return (adj_temp, base_code, "fallback")

    key = resolved.city.lower()
    now_mono = time.monotonic()
    cached = _CITY_WEATHER_CACHE.get(key)
    if cached is not None and (now_mono - cached.fetched_monotonic) < WEATHER_CACHE_TTL_SECONDS:
        return (cached.temp_c, cached.condition_code, cached.source)

    lock = _CITY_LOCKS.setdefault(key, asyncio.Lock())
    async with lock:
        now_mono = time.monotonic()
        cached = _CITY_WEATHER_CACHE.get(key)
        if cached is not None and (now_mono - cached.fetched_monotonic) < WEATHER_CACHE_TTL_SECONDS:
            return (cached.temp_c, cached.condition_code, cached.source)
        try:
            async with httpx2.AsyncClient(timeout=2.0) as client:
                resp = await client.get(
                    "https://api.open-meteo.com/v1/forecast",
                    params={
                        "latitude": f"{resolved.lat:.4f}",
                        "longitude": f"{resolved.lng:.4f}",
                        "current": "temperature_2m,weather_code",
                        "timezone": "Asia/Kolkata",
                    },
                )
            if resp.status_code == 200:
                payload = resp.json()
                current = payload.get("current") if isinstance(payload, dict) else None
                if isinstance(current, dict):
                    temp_raw = current.get("temperature_2m")
                    code_raw = current.get("weather_code")
                    if isinstance(temp_raw, (int, float)) and isinstance(code_raw, (int, float)):
                        temp_c = int(round(float(temp_raw)))
                        cond_code = int(code_raw)
                        _CITY_WEATHER_CACHE[key] = _CachedCityWeather(
                            temp_c=temp_c,
                            condition_code=cond_code,
                            source="open-meteo",
                            fetched_monotonic=time.monotonic(),
                        )
                        return (temp_c, cond_code, "open-meteo")
        except Exception:
            pass

    slot, _ = resolve_ist_time_slot(now_utc)
    base_temp, base_code = _FALLBACK_CITY_TEMPS.get(resolved.city, (26, 2))
    adj_temp = base_temp + (2 if slot == "afternoon" else -3 if slot == "late_night" else 0)
    return (adj_temp, base_code, "fallback")


async def get_weather_suggestions(
    city: str,
    *,
    now_utc: datetime | None = None,
    allow_network: bool = True,
) -> WeatherSuggestionsResponse:
    """Return live weather & Asia/Kolkata time summary plus 5 weather-based suggestions."""
    resolved = _resolve_city_coords(city)
    time_slot, time_label = resolve_ist_time_slot(now_utc)
    temp_c, cond_code, source = await fetch_city_weather(
        resolved.city, now_utc=now_utc, allow_network=allow_network
    )
    cond_label, icon = describe_wmo_code(cond_code, time_slot=time_slot)
    cards = build_five_weather_suggestions(
        city=resolved.city,
        temp_c=temp_c,
        condition_code=cond_code,
        time_slot=time_slot,
    )
    return WeatherSuggestionsResponse(
        city=resolved.city,
        timeSlot=time_slot,
        timeLabel=time_label,
        tempC=temp_c,
        conditionCode=cond_code,
        conditionLabel=cond_label,
        weatherIcon=icon,
        source=source,
        suggestions=cards,
    )


def format_weather_context_line(weather: WeatherSuggestionsResponse) -> str:
    """Format a compact 1-line weather and time context string for Genie's system prompt."""
    return (
        f"Time={weather.timeLabel} (Asia/Kolkata), "
        f"Weather={weather.tempC}°C {weather.conditionLabel} in {weather.city}"
    )
