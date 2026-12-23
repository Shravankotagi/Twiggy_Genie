from __future__ import annotations

from dataclasses import dataclass
from typing import Final, Literal

CityName = Literal["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"]

SUPPORTED_CITIES: Final[tuple[CityName, ...]] = (
    "Bengaluru",
    "Mumbai",
    "Delhi",
    "Hyderabad",
    "Chennai",
    "Pune",
)


@dataclass(frozen=True, slots=True)
class CityDefaultLocation:
    """Default delivery address and restaurant-centroid coordinates per supported city."""

    city: CityName
    address: str
    lat: float
    lng: float


CITY_DEFAULTS: Final[dict[CityName, CityDefaultLocation]] = {
    "Bengaluru": CityDefaultLocation(
        city="Bengaluru",
        address="MG Road, Central Bengaluru, Bengaluru 560001",
        lat=12.96801,
        lng=77.5871,
    ),
    "Mumbai": CityDefaultLocation(
        city="Mumbai",
        address="Bandra Kurla Complex, Mumbai 400051",
        lat=19.05897,
        lng=72.87822,
    ),
    "Delhi": CityDefaultLocation(
        city="Delhi",
        address="Connaught Place, New Delhi 110001",
        lat=28.62248,
        lng=77.21457,
    ),
    "Hyderabad": CityDefaultLocation(
        city="Hyderabad",
        address="Banjara Hills Road No. 1, Hyderabad 500034",
        lat=17.38923,
        lng=78.48036,
    ),
    "Chennai": CityDefaultLocation(
        city="Chennai",
        address="Nungambakkam High Road, Chennai 600034",
        lat=13.06893,
        lng=80.27467,
    ),
    "Pune": CityDefaultLocation(
        city="Pune",
        address="Koregaon Park Lane 5, Pune 411001",
        lat=18.51159,
        lng=73.87447,
    ),
}

_CITY_LOOKUP: dict[str, CityName] = {c.lower(): c for c in SUPPORTED_CITIES}
_CITY_LOOKUP["bangalore"] = "Bengaluru"


def resolve_city_defaults(raw_city: str) -> CityDefaultLocation | None:
    """Resolve a city string (case-insensitive) to canonical city defaults, or None."""
    canonical = _CITY_LOOKUP.get(raw_city.strip().lower())
    if canonical is None:
        return None
    return CITY_DEFAULTS[canonical]
