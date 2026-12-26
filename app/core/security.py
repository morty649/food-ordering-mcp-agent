"""Security helpers: HS256 JWT, stdlib scrypt password hashing, and input normalizers."""

from __future__ import annotations

import hashlib
import hmac
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any

import jwt

from app.core.config import get_settings

CANONICAL_DIETS: tuple[str, ...] = ("veg", "jain", "eggetarian", "nonveg")
CANONICAL_ALLERGENS: tuple[str, ...] = (
    "dairy",
    "gluten",
    "soy",
    "peanut",
    "tree_nut",
    "egg",
    "shellfish",
)
CANONICAL_CITIES: tuple[str, ...] = (
    "Bengaluru",
    "Mumbai",
    "Delhi",
    "Hyderabad",
    "Pune",
    "Chennai",
)

_DIET_ALIASES: dict[str, str] = {
    "veg": "veg",
    "vegetarian": "veg",
    "veggie": "veg",
    "pure veg": "veg",
    "pure-veg": "veg",
    "pure_veg": "veg",
    "plant": "veg",
    "jain": "jain",
    "jain veg": "jain",
    "jain-veg": "jain",
    "jain_veg": "jain",
    "eggetarian": "eggetarian",
    "eggitarian": "eggetarian",
    "egg": "eggetarian",
    "eggs": "eggetarian",
    "egg-only": "eggetarian",
    "egg only": "eggetarian",
    "egg_only": "eggetarian",
    "ovo": "eggetarian",
    "ovo-vegetarian": "eggetarian",
    "nonveg": "nonveg",
    "non-veg": "nonveg",
    "non veg": "nonveg",
    "non_veg": "nonveg",
    "nonvegetarian": "nonveg",
    "non-vegetarian": "nonveg",
    "non vegetarian": "nonveg",
    "meat": "nonveg",
    "omnivore": "nonveg",
    "all": "nonveg",
    "any": "nonveg",
}

_ALLERGEN_ALIASES: dict[str, str] = {
    "dairy": "dairy",
    "milk": "dairy",
    "lactose": "dairy",
    "cheese": "dairy",
    "butter": "dairy",
    "ghee": "dairy",
    "paneer": "dairy",
    "cream": "dairy",
    "gluten": "gluten",
    "wheat": "gluten",
    "maida": "gluten",
    "barley": "gluten",
    "rye": "gluten",
    "soy": "soy",
    "soya": "soy",
    "soybean": "soy",
    "soybeans": "soy",
    "tofu": "soy",
    "peanut": "peanut",
    "peanuts": "peanut",
    "groundnut": "peanut",
    "groundnuts": "peanut",
    "tree_nut": "tree_nut",
    "tree nut": "tree_nut",
    "tree-nut": "tree_nut",
    "treenut": "tree_nut",
    "treenuts": "tree_nut",
    "tree nuts": "tree_nut",
    "tree-nuts": "tree_nut",
    "tree_nuts": "tree_nut",
    "nuts": "tree_nut",
    "nut": "tree_nut",
    "almond": "tree_nut",
    "almonds": "tree_nut",
    "cashew": "tree_nut",
    "cashews": "tree_nut",
    "walnut": "tree_nut",
    "walnuts": "tree_nut",
    "pistachio": "tree_nut",
    "pistachios": "tree_nut",
    "egg": "egg",
    "eggs": "egg",
    "anda": "egg",
    "shellfish": "shellfish",
    "shell fish": "shellfish",
    "shell-fish": "shellfish",
    "shell_fish": "shellfish",
    "prawn": "shellfish",
    "prawns": "shellfish",
    "shrimp": "shellfish",
    "shrimps": "shellfish",
    "crab": "shellfish",
    "lobster": "shellfish",
}

_CITY_ALIASES: dict[str, str] = {
    "bengaluru": "Bengaluru",
    "bangalore": "Bengaluru",
    "blr": "Bengaluru",
    "mumbai": "Mumbai",
    "bombay": "Mumbai",
    "bom": "Mumbai",
    "delhi": "Delhi",
    "new delhi": "Delhi",
    "new-delhi": "Delhi",
    "ncr": "Delhi",
    "hyderabad": "Hyderabad",
    "hyd": "Hyderabad",
    "pune": "Pune",
    "poona": "Pune",
    "chennai": "Chennai",
    "madras": "Chennai",
}

_SCRYPT_N = 16384
_SCRYPT_R = 8
_SCRYPT_P = 1
_SCRYPT_DKLEN = 64


def normalize_diet(value: str | None) -> str:
    """Normalize diet aliases into canonical users.diet enum."""
    if value is None:
        return "nonveg"
    key = " ".join(str(value).strip().lower().split())
    if not key:
        return "nonveg"
    canonical = _DIET_ALIASES.get(key)
    if canonical is None:
        raise ValueError(
            f"Unsupported diet '{value}'. Must be one of: {', '.join(CANONICAL_DIETS)}."
        )
    return canonical


def normalize_allergen(value: str) -> str:
    """Normalize a single allergen alias into canonical allergen enum."""
    key = " ".join(str(value).strip().lower().split())
    if not key:
        raise ValueError("Allergen cannot be empty.")
    canonical = _ALLERGEN_ALIASES.get(key)
    if canonical is None:
        raise ValueError(
            f"Unsupported allergen '{value}'. Must be one of: {', '.join(CANONICAL_ALLERGENS)}."
        )
    return canonical


def normalize_allergens(values: list[str] | tuple[str, ...] | str | None) -> list[str]:
    """Normalize and deduplicate a list (or comma-separated string) of allergens."""
    if values is None:
        return []
    raw_items: list[str]
    if isinstance(values, str):
        raw_items = [item for item in values.split(",") if item.strip()]
    else:
        raw_items = [str(item) for item in values if str(item).strip()]

    result: list[str] = []
    seen: set[str] = set()
    for item in raw_items:
        norm = normalize_allergen(item)
        if norm not in seen:
            seen.add(norm)
            result.append(norm)
    return result


def normalize_city(value: str | None) -> str | None:
    """Normalize city aliases (e.g., bangalore -> Bengaluru)."""
    if value is None:
        return None
    cleaned = " ".join(str(value).strip().split())
    if not cleaned:
        return None
    return _CITY_ALIASES.get(cleaned.lower(), cleaned.title())


def normalize_entity_id(value: str) -> str:
    """Normalize restaurant/dish/order/confirmation IDs to trimmed uppercase."""
    return str(value).strip().upper()


def hash_password(password: str) -> str:
    """Hash a password using stdlib hashlib.scrypt (no passlib dependency)."""
    salt = secrets.token_bytes(16)
    derived = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=_SCRYPT_N,
        r=_SCRYPT_R,
        p=_SCRYPT_P,
        dklen=_SCRYPT_DKLEN,
    )
    return (
        f"scrypt${_SCRYPT_N}${_SCRYPT_R}${_SCRYPT_P}$"
        f"{salt.hex()}${derived.hex()}"
    )


def verify_password(password: str, stored_hash: str) -> bool:
    """Verify a plaintext password against a stored scrypt hash in constant time."""
    try:
        algo, n_s, r_s, p_s, salt_hex, hash_hex = stored_hash.split("$")
        if algo != "scrypt":
            return False
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(hash_hex)
        derived = hashlib.scrypt(
            password.encode("utf-8"),
            salt=salt,
            n=int(n_s),
            r=int(r_s),
            p=int(p_s),
            dklen=len(expected),
        )
        return hmac.compare_digest(derived, expected)
    except Exception:
        return False


def create_access_token(
    *,
    user_id: str,
    email: str,
    diet: str,
    is_eval: bool = False,
    expires_hours: int | None = None,
    secret: str | None = None,
) -> str:
    """Mint a signed HS256 JWT carrying user identity."""
    settings = get_settings()
    ttl = expires_hours if expires_hours is not None else settings.jwt_expire_hours
    now = datetime.now(timezone.utc)
    payload: dict[str, Any] = {
        "sub": user_id,
        "email": email,
        "diet": diet,
        "is_eval": is_eval,
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(hours=ttl)).timestamp()),
    }
    signing_key = secret or settings.jwt_secret
    return jwt.encode(payload, signing_key, algorithm=settings.jwt_algorithm)


def decode_access_token(token: str, *, secret: str | None = None) -> dict[str, Any]:
    """Decode and verify an HS256 JWT. Raises jwt.PyJWTError on invalid/expired tokens."""
    settings = get_settings()
    signing_key = secret or settings.jwt_secret
    return jwt.decode(
        token,
        signing_key,
        algorithms=[settings.jwt_algorithm],
        options={"require": ["sub", "exp"]},
    )
