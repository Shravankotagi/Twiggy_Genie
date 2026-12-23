from __future__ import annotations

import math


def haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Compute great-circle distance between two lat/lng points in kilometers."""
    earth_radius_km = 6371.0
    d_lat = math.radians(lat2 - lat1)
    d_lng = math.radians(lng2 - lng1)
    a = math.sin(d_lat / 2) ** 2 + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * (
        math.sin(d_lng / 2) ** 2
    )
    c = 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))
    return earth_radius_km * c


def calculate_eta_minutes(
    *,
    prep_minutes: int,
    user_lat: float,
    user_lng: float,
    restaurant_lat: float,
    restaurant_lng: float,
    road_factor: float = 1.3,
    speed_kmh: float = 20.0,
) -> int:
    """Compute delivery ETA = max(prep_minutes) + ceil(travel_minutes)."""
    distance_km = haversine_km(user_lat, user_lng, restaurant_lat, restaurant_lng)
    travel_minutes = math.ceil(((distance_km * road_factor) / speed_kmh) * 60.0)
    return max(1, prep_minutes + travel_minutes)
