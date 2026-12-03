"""Application and database configuration loaded from environment variables."""

import os
from functools import lru_cache
from urllib.parse import quote_plus
from dotenv import load_dotenv

load_dotenv()


class Settings:
    """Centralized configuration for MySQL 8.0+ and spatial defaults."""

    APP_NAME: str = os.getenv("APP_NAME", "AI Geospatial Digitizer")
    APP_ENV: str = os.getenv("APP_ENV", "development")
    DEBUG: bool = os.getenv("DEBUG", "true").lower() in ("true", "1", "yes")

    DB_HOST: str = os.getenv("DB_HOST", "localhost")
    DB_PORT: int = int(os.getenv("DB_PORT", "3306"))
    DB_NAME: str = os.getenv("DB_NAME", "ai_geospatial_digitizer")
    DB_USER: str = os.getenv("DB_USER", "root")
    DB_PASSWORD: str = os.getenv("DB_PASSWORD", "")

    DEFAULT_STORAGE_SRID: int = int(os.getenv("DEFAULT_STORAGE_SRID", "4326"))
    DEFAULT_PROJECTED_CRS: str = os.getenv("DEFAULT_PROJECTED_CRS", "EPSG:32748")

    @property
    def database_url(self) -> str:
        """Return SQLAlchemy MySQL+PyMySQL connection URL."""
        explicit_url = os.getenv("DATABASE_URL")
        if explicit_url:
            return explicit_url
        password_encoded = quote_plus(self.DB_PASSWORD) if self.DB_PASSWORD else ""
        auth = f"{self.DB_USER}:{password_encoded}" if password_encoded else self.DB_USER
        return (
            f"mysql+pymysql://{auth}@{self.DB_HOST}:{self.DB_PORT}/"
            f"{self.DB_NAME}?charset=utf8mb4"
        )


@lru_cache()
def get_settings() -> Settings:
    """Return cached Settings instance."""
    return Settings()
