from __future__ import annotations

from typing import Annotated, Literal

from pydantic import Field

from twiggy.config import CityName
from twiggy.contracts.health import CamelModel
from twiggy.domain.allergens import CanonicalAllergen

DietType = Literal["jain", "veg", "eggetarian", "nonveg"]
EmailField = Annotated[
    str, Field(min_length=3, max_length=255, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
]


class SignupRequest(CamelModel):
    email: EmailField
    password: str = Field(min_length=8, max_length=128)
    city: CityName = "Bengaluru"
    address: str | None = Field(default=None, min_length=3, max_length=300)
    lat: float | None = Field(default=None, ge=-90, le=90)
    lng: float | None = Field(default=None, ge=-180, le=180)
    diet: DietType = "veg"
    allergens: list[str] = Field(default_factory=list, max_length=20)
    defaultBudgetRupees: int | None = Field(default=None, gt=0, le=100_000)


class LoginRequest(CamelModel):
    email: EmailField
    password: str = Field(min_length=1, max_length=128)


class AuthUserResponse(CamelModel):
    id: str
    email: EmailField
    isTest: bool


class ProfileResponse(CamelModel):
    userId: str
    city: CityName
    address: str
    lat: float
    lng: float
    diet: DietType
    allergens: list[CanonicalAllergen]
    defaultBudgetPaise: int | None
    updatedAt: str


class UpdateProfileRequest(CamelModel):
    city: CityName | None = None
    address: str | None = Field(default=None, min_length=3, max_length=300)
    lat: float | None = Field(default=None, ge=-90, le=90)
    lng: float | None = Field(default=None, ge=-180, le=180)
    diet: DietType | None = None
    allergens: list[str] | None = Field(default=None, max_length=20)
    defaultBudgetRupees: int | None = Field(default=None, gt=0, le=100_000)


class CreateTokenRequest(CamelModel):
    name: str = Field(min_length=1, max_length=80)
    expiresInDays: int = Field(default=30, ge=1, le=90)


class TokenMetadata(CamelModel):
    id: str
    name: str
    expiresAt: str
    revokedAt: str | None
    createdAt: str


class CreateTokenResponse(CamelModel):
    token: str
    metadata: TokenMetadata


class EvalTokenRequest(CamelModel):
    diet: DietType
    allergens: list[str] = Field(default_factory=list, max_length=20)
    city: str = Field(min_length=1, max_length=80)
    budget: float | None = Field(default=None, gt=0, le=100_000)


class EvalTokenResponse(CamelModel):
    token: str
