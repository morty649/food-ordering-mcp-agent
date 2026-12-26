"""Live city weather (Open-Meteo, free/no key) + IST time-of-day food vibes."""

from __future__ import annotations

import time
from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo

import httpx

from app.services.commerce import CITY_CENTROIDS, default_city_location

_IST = ZoneInfo("Asia/Kolkata")
_CACHE_TTL_SECONDS = 300.0
_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}

_RAIN_CODES = frozenset({51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99})
_FOG_CODES = frozenset({45, 48})


def _describe_wmo(code: int | None) -> str:
    if code is None:
        return "Clear"
    if code in _RAIN_CODES:
        return "Rainy"
    if code in _FOG_CODES:
        return "Misty"
    if code in (1, 2, 3):
        return "Cloudy"
    return "Clear"


def _time_slot(hour: int) -> tuple[str, list[str], str]:
    if 5 <= hour < 11:
        return "Morning", ["South Indian", "Healthy"], "Light breakfast picks"
    if 11 <= hour < 16:
        return "Afternoon", ["North Indian", "Biryani", "South Indian"], "Lunch favourites"
    if 16 <= hour < 19:
        return "Evening", ["Street Food", "Chinese", "Desserts"], "Evening chai-time bites"
    if 19 <= hour < 23:
        return "Dinner", ["North Indian", "Biryani", "Seafood"], "Hearty dinner picks"
    return "Late Night", ["Biryani", "Street Food", "Chinese"], "Open late-night cravings"


async def get_weather_context(city: str | None) -> dict[str, Any]:
    canonical_city, lat, lng, _ = default_city_location(city)
    if canonical_city in CITY_CENTROIDS:
        lat, lng = CITY_CENTROIDS[canonical_city]

    now_ist = datetime.now(_IST)
    slot, cuisines, headline = _time_slot(now_ist.hour)
    temp_c: float | None = None
    condition: str | None = None

    cached = _CACHE.get(canonical_city)
    if cached and (time.monotonic() - cached[0]) < _CACHE_TTL_SECONDS:
        temp_c = cached[1].get("temp_c")
        condition = cached[1].get("condition")
    else:
        try:
            async with httpx.AsyncClient(timeout=3.0) as client:
                resp = await client.get(
                    "https://api.open-meteo.com/v1/forecast",
                    params={
                        "latitude": lat,
                        "longitude": lng,
                        "current": "temperature_2m,weather_code",
                    },
                )
            if resp.status_code == 200:
                cur = (resp.json() or {}).get("current") or {}
                raw_temp = cur.get("temperature_2m")
                temp_c = round(float(raw_temp), 1) if raw_temp is not None else None
                raw_code = cur.get("weather_code")
                condition = _describe_wmo(int(raw_code) if raw_code is not None else None)
                _CACHE[canonical_city] = (time.monotonic(), {"temp_c": temp_c, "condition": condition})
        except Exception:
            pass

    if condition == "Rainy":
        cuisines = ["Street Food", "Chinese", "South Indian"]
        headline = f"Rainy {slot.lower()} — hot, spicy comfort food?"
    elif temp_c is not None and temp_c >= 33:
        cuisines = ["Healthy", "Desserts", "South Indian"]
        headline = f"Warm {slot.lower()} ({temp_c:.0f}°C) — something light or chilled?"
    elif temp_c is not None and temp_c <= 20:
        cuisines = ["North Indian", "Biryani", "Chinese"]
        headline = f"Cool {slot.lower()} ({temp_c:.0f}°C) — warm, hearty bowls?"

    vibe_prompt = (
        f"It's a {condition.lower() + ' ' if condition else ''}{slot.lower()} "
        f"in {canonical_city}"
        + (f" ({temp_c:.0f}°C)" if temp_c is not None else "")
        + f" — suggest 3 safe open picks ({', '.join(cuisines[:2])}) fitting my profile"
    )
    return {
        "ok": True,
        "city": canonical_city,
        "time_slot": slot,
        "ist_time": now_ist.strftime("%I:%M %p IST"),
        "temp_c": temp_c,
        "condition": condition,
        "headline": headline,
        "cuisines": cuisines,
        "vibe_prompt": vibe_prompt,
    }
