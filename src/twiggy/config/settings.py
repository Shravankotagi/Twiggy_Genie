from __future__ import annotations

from functools import lru_cache
from typing import Literal

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Validated runtime configuration loaded from environment variables."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=True,
    )

    NODE_ENV: Literal["development", "test", "production"] = "development"
    PORT: int = Field(default=10000, ge=1, le=65535)
    LOG_LEVEL: Literal["fatal", "error", "warn", "info", "debug", "trace"] = "info"

    DATABASE_URL: SecretStr = Field(min_length=1)
    TEST_DATABASE_URL: SecretStr | None = None

    SESSION_SECRET: SecretStr = Field(min_length=16)
    MCP_INTERNAL_TOKEN_SECRET: SecretStr = Field(min_length=16)
    CSRF_SECRET: SecretStr = Field(min_length=16)

    WEB_ORIGIN: str = Field(default="http://localhost:3000", min_length=1)

    ENFORCE_OPEN_HOURS: bool = False
    ENABLE_RESPONSE_CACHE: bool = False
    ETA_ROAD_FACTOR: float = Field(default=1.3, gt=0)
    ETA_SPEED_KMH: float = Field(default=20.0, gt=0)

    GOOGLE_GENERATIVE_AI_API_KEY: SecretStr | None = None
    GEMINI_MODEL: str = Field(default="gemini-3.5-flash-lite", min_length=1)

    LLM_PROVIDER: Literal["auto", "groq", "gemini"] = "auto"
    GROQ_API_KEY: SecretStr | None = None
    GROQ_MODEL: str = Field(default="openai/gpt-oss-120b", min_length=1)


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return cached runtime settings validated from environment variables."""
    return Settings()
