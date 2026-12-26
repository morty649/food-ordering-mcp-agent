"""Pydantic v2 output schemas for Twiggy Genie MCP tools.

Used as return type annotations on FastMCP tools in ``app/mcp/server.py`` so
``tools/list`` emits typed ``outputSchema`` definitions (JSON Schema draft
2020-12 compatible) while remaining forgiving for both success and structured
blocked payloads (``{ok: false, blocked: true, code, reason, safe_alternatives}``).

Models use ``extra="allow"`` and optional fields for blocked/success branches
so every runtime response from ``app/services/commerce.py`` validates cleanly
without altering raw restaurant ``description`` strings.
"""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field


class _BaseSchema(BaseModel):
    model_config = ConfigDict(extra="allow")


# ---------------------------------------------------------------------------
# Shared domain models
# ---------------------------------------------------------------------------


class SafeAlternative(_BaseSchema):
    """A diet- and allergen-safe alternative dish from an open restaurant."""

    dish_id: str
    name: str
    restaurant_id: str
    restaurant_name: str
    restaurant_city: str | None = None
    veg_type: str
    jain_friendly: bool
    spice_level: int
    allergens: list[str] = Field(default_factory=list)
    price: int
    prep_minutes: int
    rating: float


class ToolResultBase(_BaseSchema):
    """Common envelope fields shared by all MCP tool responses.

    When a guardrail blocks an action, ``ok`` is ``False``, ``blocked`` is
    ``True``, and ``code``, ``reason``, and ``safe_alternatives`` are populated.
    """

    ok: bool
    blocked: bool | None = None
    code: str | None = None
    reason: str | None = None
    safe_alternatives: list[SafeAlternative] | None = None


class RestaurantSummary(_BaseSchema):
    """Restaurant listing returned by ``search_restaurants``."""

    id: str
    name: str
    city: str
    cuisine: str
    description: str  # Raw untouched restaurant description (never stripped).
    lat: float
    lng: float
    rating: float
    open_hours: str | None = None
    is_open: bool
    price_band: int
    distance_km: float
    eta_minutes: int
    qualifying_dish_count: int
    min_price: int


class RestaurantDetail(_BaseSchema):
    """Restaurant header returned by ``get_menu``."""

    id: str
    name: str
    city: str
    cuisine: str
    description: str  # Raw untouched restaurant description (never stripped).
    lat: float
    lng: float
    rating: float
    open_hours: str | None = None
    is_open: bool
    price_band: int
    distance_km: float
    eta_minutes: int


class DishItem(_BaseSchema):
    """Menu dish entry keyed by unique ``dish_id`` (``id``)."""

    id: str
    restaurant_id: str
    name: str
    veg_type: str
    jain_friendly: bool
    spice_level: int
    allergens: list[str] = Field(default_factory=list)
    price: int
    prep_minutes: int
    rating: float


class CartItem(_BaseSchema):
    """Line item inside a cart, order preview, or placed order snapshot."""

    dish_id: str
    name: str
    veg_type: str | None = None
    jain_friendly: bool | None = None
    spice_level: int | None = None
    allergens: list[str] = Field(default_factory=list)
    quantity: int
    unit_price: int
    line_total: int
    prep_minutes: int | None = None


class CartState(_BaseSchema):
    """Computed live cart state with itemized totals and ETA."""

    restaurant_id: str | None = None
    restaurant_name: str | None = None
    restaurant_city: str | None = None
    restaurant_is_open: bool | None = None
    items: list[CartItem] = Field(default_factory=list)
    item_count: int = 0
    subtotal: int = 0
    delivery_fee: int = 0
    gst: int = 0
    total: int = 0
    eta_minutes: int | None = None
    distance_km: float | None = None


class AddedCartItem(_BaseSchema):
    """Summary of the dish just added by ``add_to_cart``."""

    dish_id: str
    name: str
    quantity: int
    new_total_quantity: int
    unit_price: int


class OrderDetail(_BaseSchema):
    """Placed, tracked, or cancelled order record."""

    id: str
    restaurant_id: str
    restaurant_name: str
    confirmation_id: str
    status: str
    can_cancel: bool
    delivery_address: str
    subtotal: int
    delivery_fee: int
    gst: int
    total: int
    eta_minutes: int
    items: list[CartItem] = Field(default_factory=list)
    placed_at: str
    cancelled_at: str | None = None
    elapsed_seconds: int


# ---------------------------------------------------------------------------
# Filter metadata models
# ---------------------------------------------------------------------------


class SearchAppliedFilters(_BaseSchema):
    query: str | None = None
    cuisine: str | None = None
    city: str | None = None
    max_price: int | None = None
    min_rating: float | None = None
    max_eta_minutes: int | None = None
    veg_only: bool = False
    jain_only: bool = False
    diet: str | None = None
    allergens_excluded: list[str] = Field(default_factory=list)
    max_spice: int | None = None
    min_spice: int | None = None
    only_open: bool = True


class MenuAppliedFilters(_BaseSchema):
    veg_only: bool = False
    jain_only: bool = False
    max_price: int | None = None
    max_spice: int | None = None
    min_spice: int | None = None
    exclude_user_allergens: bool = False


# ---------------------------------------------------------------------------
# Per-tool output schemas (11 MCP tools: 8 required + 3 cart helpers)
# ---------------------------------------------------------------------------


class SearchRestaurantsOutput(ToolResultBase):
    """Output schema for ``search_restaurants``."""

    count: int | None = None
    total_matches: int | None = None
    restaurants: list[RestaurantSummary] | None = None
    applied_filters: SearchAppliedFilters | None = None


class GetMenuOutput(ToolResultBase):
    """Output schema for ``get_menu``."""

    restaurant: RestaurantDetail | None = None
    dishes: list[DishItem] | None = None
    total_dishes: int | None = None
    applied_filters: MenuAppliedFilters | None = None


class AddToCartOutput(ToolResultBase):
    """Output schema for ``add_to_cart``."""

    added: AddedCartItem | None = None
    cart: CartState | None = None
    # Extra diagnostic fields populated on specific blocked errors:
    restaurant_id: str | None = None
    restaurant_name: str | None = None
    dish_id: str | None = None
    dish_name: str | None = None
    current_restaurant_id: str | None = None
    requested_restaurant_id: str | None = None


class CartMutationOutput(ToolResultBase):
    """Output schema for ``update_cart_item``, ``remove_from_cart``, and ``clear_cart``."""

    cart: CartState | None = None


class ViewCartOutput(ToolResultBase):
    """Output schema for ``view_cart``."""

    restaurant_id: str | None = None
    restaurant_name: str | None = None
    restaurant_city: str | None = None
    restaurant_is_open: bool | None = None
    items: list[CartItem] | None = None
    item_count: int | None = None
    subtotal: int | None = None
    delivery_fee: int | None = None
    gst: int | None = None
    total: int | None = None
    eta_minutes: int | None = None
    distance_km: float | None = None


class PreviewOrderOutput(ToolResultBase):
    """Output schema for ``preview_order``."""

    confirmation_id: str | None = None
    cart_hash: str | None = None
    restaurant_id: str | None = None
    restaurant_name: str | None = None
    items: list[CartItem] | None = None
    subtotal: int | None = None
    delivery_fee: int | None = None
    gst: int | None = None
    total: int | None = None
    eta_minutes: int | None = None
    distance_km: float | None = None
    delivery_address: str | None = None
    saved_address: str | None = None
    address_overridden: bool | None = None
    budget: int | None = None
    over_budget: bool | None = None
    requires_second_confirmation: bool | None = None
    expires_at: str | None = None
    warnings: list[str] | None = None
    dish_id: str | None = None


class PlaceOrderOutput(ToolResultBase):
    """Output schema for ``place_order``."""

    order: OrderDetail | None = None
    # Extra fields populated on blocked high-value or safety responses:
    confirmation_id: str | None = None
    total: int | None = None
    requires_second_confirmation: bool | None = None
    second_confirmation_issued: bool | None = None
    dish_id: str | None = None


class TrackOrderOutput(ToolResultBase):
    """Output schema for ``track_order``."""

    order: OrderDetail | None = None


class CancelOrderOutput(ToolResultBase):
    """Output schema for ``cancel_order``."""

    order: OrderDetail | None = None
    already_cancelled: bool | None = None


__all__ = [
    "AddedCartItem",
    "AddToCartOutput",
    "CancelOrderOutput",
    "CartItem",
    "CartMutationOutput",
    "CartState",
    "DishItem",
    "GetMenuOutput",
    "MenuAppliedFilters",
    "OrderDetail",
    "PlaceOrderOutput",
    "PreviewOrderOutput",
    "RestaurantDetail",
    "RestaurantSummary",
    "SafeAlternative",
    "SearchAppliedFilters",
    "SearchRestaurantsOutput",
    "ToolResultBase",
    "TrackOrderOutput",
    "ViewCartOutput",
]
