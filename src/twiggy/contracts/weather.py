from __future__ import annotations

from typing import Literal

from twiggy.config import CityName
from twiggy.contracts.health import CamelModel

TimeSlot = Literal["morning", "afternoon", "evening", "late_night"]


class WeatherSuggestionCard(CamelModel):
    id: str
    icon: str
    title: str
    subtitle: str
    prompt: str
    isRecommendedNow: bool = False


class WeatherSuggestionsResponse(CamelModel):
    city: CityName
    timeSlot: TimeSlot
    timeLabel: str
    tempC: int
    conditionCode: int
    conditionLabel: str
    weatherIcon: str
    source: Literal["open-meteo", "fallback"]
    suggestions: list[WeatherSuggestionCard]
