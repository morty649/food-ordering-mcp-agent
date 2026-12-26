"""Application configuration loaded from environment / .env via Pydantic v2."""

from __future__ import annotations

from functools import lru_cache

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    database_url: str = Field(
        default="postgresql://postgres:postgres@127.0.0.1:5432/twiggy_genie",
        description="Postgres connection URI (use Supabase pooler port 6543 in prod).",
    )
    jwt_secret: str = Field(
        default="dev-only-insecure-secret-change-me-in-production-32bytes",
        description="HS256 signing secret for JWT tokens.",
    )
    jwt_algorithm: str = "HS256"
    jwt_expire_hours: int = 960

    port: int = 7860
    mcp_url: str = "http://127.0.0.1:7860/mcp"
    allowed_host: str = ""
    cors_origins: str = "*"

    llm_base_url: str = "https://openrouter.ai/api/v1"
    llm_api_key: str = ""
    llm_model: str = "openrouter/free"
    llm_fallback_models: str = ""
    llm_judge_model: str = ""

    gnani_api_key: str = ""
    log_level: str = "INFO"

    def cors_origin_list(self) -> list[str]:
        raw = self.cors_origins.strip()
        if not raw or raw == "*":
            return ["*"]
        return [o.strip() for o in raw.split(",") if o.strip()]


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()
