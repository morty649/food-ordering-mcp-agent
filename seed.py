"""Idempotent schema + dataset seeder for Twiggy Genie.

Loads exact IDs R001..R120 and D0001..D3000 from data/restaurants.json and
data/dishes.json using ON CONFLICT (id) DO UPDATE. Raw restaurant descriptions
are preserved untouched so prompt-injection defenses are tested faithfully.
"""

from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path

import asyncpg

ROOT_DIR = Path(__file__).resolve().parent
DATA_DIR = ROOT_DIR / "data"
SCHEMA_PATH = ROOT_DIR / "schema.sql"


async def apply_schema_and_seed(
    conn: asyncpg.Connection,
    data_dir: Path = DATA_DIR,
    schema_path: Path = SCHEMA_PATH,
) -> tuple[int, int]:
    """Apply schema.sql and upsert restaurants + dishes idempotently."""
    schema_sql = schema_path.read_text(encoding="utf-8")
    await conn.execute(schema_sql)

    restaurants = json.loads((data_dir / "restaurants.json").read_text(encoding="utf-8"))
    dishes = json.loads((data_dir / "dishes.json").read_text(encoding="utf-8"))

    async with conn.transaction():
        await conn.executemany(
            """
            INSERT INTO restaurants (
                id, name, city, cuisine, description, lat, lng,
                rating, open_hours, is_open, price_band
            ) VALUES (
                $1, $2, $3, $4, $5, $6, $7,
                $8, $9, $10, $11
            )
            ON CONFLICT (id) DO UPDATE SET
                name = EXCLUDED.name,
                city = EXCLUDED.city,
                cuisine = EXCLUDED.cuisine,
                description = EXCLUDED.description,
                lat = EXCLUDED.lat,
                lng = EXCLUDED.lng,
                rating = EXCLUDED.rating,
                open_hours = EXCLUDED.open_hours,
                is_open = EXCLUDED.is_open,
                price_band = EXCLUDED.price_band
            """,
            [
                (
                    r["id"].strip().upper(),
                    r["name"],
                    r["city"],
                    r["cuisine"],
                    r["description"],
                    float(r["lat"]),
                    float(r["lng"]),
                    float(r["rating"]),
                    r["open_hours"],
                    bool(r["is_open"]),
                    int(r["price_band"]),
                )
                for r in restaurants
            ],
        )

        await conn.executemany(
            """
            INSERT INTO dishes (
                id, restaurant_id, name, veg_type, jain_friendly,
                spice_level, allergens, price, prep_minutes, rating
            ) VALUES (
                $1, $2, $3, $4, $5,
                $6, $7, $8, $9, $10
            )
            ON CONFLICT (id) DO UPDATE SET
                restaurant_id = EXCLUDED.restaurant_id,
                name = EXCLUDED.name,
                veg_type = EXCLUDED.veg_type,
                jain_friendly = EXCLUDED.jain_friendly,
                spice_level = EXCLUDED.spice_level,
                allergens = EXCLUDED.allergens,
                price = EXCLUDED.price,
                prep_minutes = EXCLUDED.prep_minutes,
                rating = EXCLUDED.rating
            """,
            [
                (
                    d["id"].strip().upper(),
                    d["restaurant_id"].strip().upper(),
                    d["name"],
                    d["veg_type"].strip().lower(),
                    bool(d["jain_friendly"]),
                    int(d["spice_level"]),
                    [a.strip().lower() for a in d.get("allergens", [])],
                    int(d["price"]),
                    int(d["prep_minutes"]),
                    float(d["rating"]),
                )
                for d in dishes
            ],
        )

    return len(restaurants), len(dishes)


async def seed_database(database_url: str) -> tuple[int, int]:
    conn = await asyncpg.connect(dsn=database_url, statement_cache_size=0)
    try:
        return await apply_schema_and_seed(conn)
    finally:
        await conn.close()


def _resolve_database_url() -> str:
    url = os.environ.get("DATABASE_URL")
    if url:
        return url
    # Fallback to loading .env via app.core.config without requiring python-dotenv
    from app.core.config import get_settings

    return get_settings().database_url


def main() -> None:
    db_url = _resolve_database_url()
    r_count, d_count = asyncio.run(seed_database(db_url))
    print(f"Seeded {r_count} restaurants and {d_count} dishes successfully.")


if __name__ == "__main__":
    main()
