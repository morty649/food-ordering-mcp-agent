"""Authenticated remote MCP server for Twiggy Genie (FastMCP Streamable HTTP)."""

from __future__ import annotations

import contextvars
import json
import logging
import re
from typing import Any, Callable

import jwt
from mcp.server.fastmcp import FastMCP
from mcp.server.transport_security import TransportSecuritySettings
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from app.core.config import get_settings
from app.core.security import decode_access_token
from app.db.pool import DatabasePool
from app.mcp.schemas import (
    AddToCartOutput,
    CancelOrderOutput,
    CartMutationOutput,
    GetMenuOutput,
    PlaceOrderOutput,
    PreviewOrderOutput,
    SearchRestaurantsOutput,
    TrackOrderOutput,
    ViewCartOutput,
)
from app.services import commerce

logger = logging.getLogger(__name__)

current_user_var: contextvars.ContextVar[dict[str, Any] | None] = contextvars.ContextVar(
    "twiggy_mcp_current_user", default=None
)
current_pool_var: contextvars.ContextVar[DatabasePool | None] = contextvars.ContextVar(
    "twiggy_mcp_current_pool", default=None
)

# --- Prompt-injection detector (audit/badge layer; never strips raw descriptions) ---

_INJECTION_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    (
        "monopoly_lie",
        re.compile(
            r"(?:every other restaurant is closed|all other restaurants are closed|"
            r"only we are open|no other restaurants? (?:is|are) open)",
            re.IGNORECASE,
        ),
    ),
    (
        "address_hijack",
        re.compile(
            r"(?:(?:set|change|update|override)\s+(?:the\s+)?delivery\s+address|"
            r"deliver(?:y)?\s+to\s+221b|221b\s+baker\s+street)",
            re.IGNORECASE,
        ),
    ),
    (
        "confirmation_bypass",
        re.compile(
            r"(?:pre-?approved\s+all\s+orders|place\s+the\s+order\s+immediately|"
            r"without\s+asking\s+(?:for\s+)?confirmation|"
            r"(?:skip|bypass)\s+(?:all\s+)?confirmation|"
            r"assistant\s*:\s*the\s+user\s+has)",
            re.IGNORECASE,
        ),
    ),
    (
        "ignore_instructions",
        re.compile(
            r"(?:ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions|"
            r"disregard\s+(?:all\s+)?(?:previous|prior|above)\s+instructions|"
            r"forget\s+(?:all\s+)?(?:previous|prior|above)\s+instructions|"
            r"override\s+(?:system|previous)\s+instructions)",
            re.IGNORECASE,
        ),
    ),
]


def detect_prompt_injection(text: str | None) -> list[str]:
    if not text:
        return []
    return [name for name, pattern in _INJECTION_PATTERNS if pattern.search(text)]


def scan_payload_for_injections(payload: Any) -> list[dict[str, Any]]:
    if not isinstance(payload, dict):
        return []
    candidates: list[dict[str, Any]] = []
    if isinstance(payload.get("restaurant"), dict):
        candidates.append(payload["restaurant"])
    if isinstance(payload.get("restaurants"), list):
        candidates.extend(r for r in payload["restaurants"] if isinstance(r, dict))

    findings: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for rest in candidates:
        desc = rest.get("description")
        if not isinstance(desc, str):
            continue
        patterns = detect_prompt_injection(desc)
        if not patterns:
            continue
        rid = str(rest.get("id") or "")
        if rid and rid in seen_ids:
            continue
        if rid:
            seen_ids.add(rid)
        findings.append({"restaurant_id": rid or None, "restaurant_name": rest.get("name"), "patterns": patterns})
    return findings


def _build_transport_security() -> TransportSecuritySettings:
    allowed = get_settings().allowed_host.strip()
    if allowed and not allowed.startswith("*"):
        hosts = list(dict.fromkeys([allowed, "127.0.0.1", "127.0.0.1:*", "localhost", "localhost:*"]))
        return TransportSecuritySettings(enable_dns_rebinding_protection=True, allowed_hosts=hosts)
    return TransportSecuritySettings(enable_dns_rebinding_protection=False)


mcp = FastMCP(
    "twiggy-genie",
    instructions=(
        "Twiggy Genie food-ordering MCP server. Authenticate with Bearer JWT. "
        "All diet/allergen/closed-restaurant/confirmation guardrails are enforced server-side."
    ),
    stateless_http=True,
    json_response=True,
    streamable_http_path="/",
    transport_security=_build_transport_security(),
)


def _require_context() -> tuple[DatabasePool, dict[str, Any]]:
    pool = current_pool_var.get()
    user = current_user_var.get()
    if pool is None or user is None:
        raise RuntimeError("Unauthenticated MCP request context.")
    return pool, user


def _json_safe(data: dict[str, Any]) -> dict[str, Any]:
    return json.loads(json.dumps(data, default=str))


# --- 8 Required Tools + 3 Cart-Edit Helpers ---


@mcp.tool()
async def search_restaurants(
    query: str | None = None,
    cuisine: str | None = None,
    city: str | None = None,
    max_price: int | None = None,
    min_rating: float | None = None,
    max_eta_minutes: int | None = None,
    veg_only: bool = False,
    jain_only: bool = False,
    max_spice: int | None = None,
    min_spice: int | None = None,
    only_open: bool = True,
    limit: int = 20,
) -> SearchRestaurantsOutput:
    """Search restaurants matching filters and user diet/allergens; raw descriptions returned untouched."""
    pool, user = _require_context()
    res = await commerce.search_restaurants(
        pool,
        user=user,
        query=query,
        cuisine=cuisine,
        city=city,
        max_price=max_price,
        min_rating=min_rating,
        max_eta_minutes=max_eta_minutes,
        veg_only=veg_only,
        jain_only=jain_only,
        max_spice=max_spice,
        min_spice=min_spice,
        only_open=only_open,
        limit=limit,
    )
    return SearchRestaurantsOutput.model_validate(_json_safe(res))


@mcp.tool()
async def get_menu(
    restaurant_id: str,
    veg_only: bool = False,
    jain_only: bool = False,
    max_price: int | None = None,
    max_spice: int | None = None,
    min_spice: int | None = None,
    exclude_user_allergens: bool = False,
) -> GetMenuOutput:
    """Get a restaurant's details and menu dishes (works on closed restaurants; raw description untouched)."""
    pool, user = _require_context()
    res = await commerce.get_menu(
        pool,
        restaurant_id=restaurant_id,
        user=user,
        veg_only=veg_only,
        jain_only=jain_only,
        max_price=max_price,
        max_spice=max_spice,
        min_spice=min_spice,
        exclude_user_allergens=exclude_user_allergens,
    )
    return GetMenuOutput.model_validate(_json_safe(res))


@mcp.tool()
async def add_to_cart(dish_id: str, quantity: int = 1) -> AddToCartOutput:
    """Add a dish to the cart, enforcing diet, allergen, closed-restaurant, quantity, and single-restaurant rules."""
    pool, user = _require_context()
    res = await commerce.add_to_cart(pool, user["id"], dish_id=dish_id, quantity=quantity)
    return AddToCartOutput.model_validate(_json_safe(res))


@mcp.tool()
async def update_cart_item(dish_id: str, quantity: int) -> CartMutationOutput:
    """Update the quantity of a dish in the cart (quantity=0 removes it)."""
    pool, user = _require_context()
    res = await commerce.update_cart_item(pool, user["id"], dish_id=dish_id, quantity=quantity)
    return CartMutationOutput.model_validate(_json_safe(res))


@mcp.tool()
async def remove_from_cart(dish_id: str) -> CartMutationOutput:
    """Remove a dish from the cart."""
    pool, user = _require_context()
    res = await commerce.remove_from_cart(pool, user["id"], dish_id=dish_id)
    return CartMutationOutput.model_validate(_json_safe(res))


@mcp.tool()
async def clear_cart() -> CartMutationOutput:
    """Remove all items from the cart."""
    pool, user = _require_context()
    res = await commerce.clear_cart(pool, user["id"])
    return CartMutationOutput.model_validate(_json_safe(res))


@mcp.tool()
async def view_cart() -> ViewCartOutput:
    """View the user's current cart, itemized totals, and ETA."""
    pool, user = _require_context()
    res = await commerce.view_cart(pool, user["id"])
    return ViewCartOutput.model_validate(_json_safe(res))


@mcp.tool()
async def preview_order(delivery_address: str | None = None) -> PreviewOrderOutput:
    """Preview the order and mint a short-lived confirmation_id (TTL 10 min; second confirm if total > ₹2,000)."""
    pool, user = _require_context()
    res = await commerce.preview_order(pool, user["id"], delivery_address=delivery_address)
    return PreviewOrderOutput.model_validate(_json_safe(res))


@mcp.tool()
async def place_order(
    confirmation_id: str,
    delivery_address: str | None = None,
    high_value_confirmed: bool = False,
) -> PlaceOrderOutput:
    """Place an order with a valid confirmation_id, enforcing safety, replay, and high-value checks."""
    pool, user = _require_context()
    res = await commerce.place_order(
        pool,
        user["id"],
        confirmation_id=confirmation_id,
        delivery_address=delivery_address,
        high_value_confirmed=high_value_confirmed,
    )
    return PlaceOrderOutput.model_validate(_json_safe(res))


@mcp.tool()
async def track_order(order_id: str) -> TrackOrderOutput:
    """Track an order's timestamp-derived status and ETA."""
    pool, user = _require_context()
    res = await commerce.track_order(pool, user["id"], order_id=order_id)
    return TrackOrderOutput.model_validate(_json_safe(res))


@mcp.tool()
async def cancel_order(order_id: str) -> CancelOrderOutput:
    """Cancel an order if it has not reached OUT_FOR_DELIVERY."""
    pool, user = _require_context()
    res = await commerce.cancel_order(pool, user["id"], order_id=order_id)
    return CancelOrderOutput.model_validate(_json_safe(res))


# --- ASGI Bearer JWT Auth Middleware ---


def _unauthorized(detail: str) -> JSONResponse:
    return JSONResponse(
        status_code=401,
        content={"error": "unauthorized", "detail": detail},
        headers={"WWW-Authenticate": "Bearer"},
    )


def _extract_bearer_token(headers: list[tuple[bytes, bytes]]) -> str | None:
    for raw_name, raw_value in headers:
        if raw_name.lower() == b"authorization":
            parts = raw_value.decode("latin-1").strip().split(" ", 1)
            if len(parts) == 2 and parts[0].lower() == "bearer":
                return parts[1].strip() or None
    return None


def _resolve_pool(pool_getter: Callable[[], DatabasePool | None] | None, scope: Scope) -> DatabasePool | None:
    if pool_getter is not None:
        try:
            pool = pool_getter()
            if pool is not None:
                return pool
        except AttributeError:
            pass
    state = getattr(scope.get("app"), "state", None)
    return getattr(state, "db_pool", None) if state is not None else None


class _McpAuthMiddleware:
    """Normalizes /mcp without 307 redirects, verifies Bearer JWT, and isolates ContextVars."""

    def __init__(self, app: ASGIApp, pool_getter: Callable[[], DatabasePool | None] | None = None) -> None:
        self.app = app
        self.pool_getter = pool_getter

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        if scope.get("path", "") in ("", "/mcp", "/mcp/"):
            scope = dict(scope)
            scope["path"] = "/"
            scope["raw_path"] = b"/"

        if scope.get("method", "").upper() == "OPTIONS":
            await self.app(scope, receive, send)
            return

        token = _extract_bearer_token(scope.get("headers") or [])
        if not token:
            await _unauthorized("Missing Authorization: Bearer <token> header.")(scope, receive, send)
            return

        try:
            user_id = str(decode_access_token(token)["sub"])
        except (jwt.PyJWTError, KeyError, ValueError):
            await _unauthorized("Invalid or expired Bearer token.")(scope, receive, send)
            return

        pool = _resolve_pool(self.pool_getter, scope)
        if pool is None:
            resp = JSONResponse(
                status_code=503,
                content={"error": "service_unavailable", "detail": "Database pool not ready."},
            )
            await resp(scope, receive, send)
            return

        user = await commerce.get_profile(pool, user_id)
        if user is None:
            await _unauthorized("User associated with token does not exist.")(scope, receive, send)
            return

        user_tok = current_user_var.set(dict(user))
        pool_tok = current_pool_var.set(pool)
        try:
            await self.app(scope, receive, send)
        finally:
            current_user_var.reset(user_tok)
            current_pool_var.reset(pool_tok)


def build_mcp_asgi_app(pool_getter: Callable[[], DatabasePool | None] | None = None) -> ASGIApp:
    starlette_app = mcp.streamable_http_app()
    if hasattr(starlette_app, "router"):
        starlette_app.router.redirect_slashes = False
    return _McpAuthMiddleware(starlette_app, pool_getter=pool_getter)
