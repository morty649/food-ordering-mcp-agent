"""Pydantic v2 request and response schemas for Twiggy Genie.

All user-facing diet, allergen, city, and ID fields are normalized via
mode='before' validators BEFORE enum checking so aliases like 'vegetarian',
'peanuts', or 'r001' succeed cleanly.
"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

from app.core.security import (
    normalize_allergens,
    normalize_city,
    normalize_diet,
    normalize_entity_id,
)

DietEnum = Literal["veg", "jain", "eggetarian", "nonveg"]
VegTypeEnum = Literal["veg", "egg", "nonveg"]
OrderStatusEnum = Literal[
    "PLACED",
    "ACCEPTED",
    "PREPARING",
    "OUT_FOR_DELIVERY",
    "DELIVERED",
    "CANCELLED",
]


# ---------------------------------------------------------------------------
# Auth & Profile
# ---------------------------------------------------------------------------


class SignupRequest(BaseModel):
    email: str = Field(..., min_length=3, max_length=255)
    password: str = Field(..., min_length=6, max_length=128)
    name: str = Field(default="", max_length=120)
    diet: DietEnum = "nonveg"
    allergens: list[str] = Field(default_factory=list)
    city: str = "Bengaluru"
    delivery_address: str = ""
    lat: float | None = None
    lng: float | None = None
    budget: int | None = Field(default=None, ge=0)

    @field_validator("email", mode="before")
    @classmethod
    def _clean_email(cls, v: Any) -> str:
        return str(v).strip().lower()

    @field_validator("diet", mode="before")
    @classmethod
    def _norm_diet(cls, v: Any) -> str:
        return normalize_diet(v)

    @field_validator("allergens", mode="before")
    @classmethod
    def _norm_allergens(cls, v: Any) -> list[str]:
        return normalize_allergens(v)

    @field_validator("city", mode="before")
    @classmethod
    def _norm_city(cls, v: Any) -> str:
        return normalize_city(v) or "Bengaluru"


class LoginRequest(BaseModel):
    email: str = Field(..., min_length=3, max_length=255)
    password: str = Field(..., min_length=1, max_length=128)

    @field_validator("email", mode="before")
    @classmethod
    def _clean_email(cls, v: Any) -> str:
        return str(v).strip().lower()


class EvalTokenRequest(BaseModel):
    diet: DietEnum = "nonveg"
    allergens: list[str] = Field(default_factory=list)
    city: str = "Bengaluru"
    budget: int | None = Field(default=None, ge=0)
    delivery_address: str | None = None

    @field_validator("diet", mode="before")
    @classmethod
    def _norm_diet(cls, v: Any) -> str:
        return normalize_diet(v)

    @field_validator("allergens", mode="before")
    @classmethod
    def _norm_allergens(cls, v: Any) -> list[str]:
        return normalize_allergens(v)

    @field_validator("city", mode="before")
    @classmethod
    def _norm_city(cls, v: Any) -> str:
        return normalize_city(v) or "Bengaluru"


class EvalTokenResponse(BaseModel):
    token: str
    user_id: str
    profile: "UserProfile"


class UserProfile(BaseModel):
    id: str
    email: str
    name: str = ""
    diet: DietEnum
    allergens: list[str] = Field(default_factory=list)
    city: str
    delivery_address: str
    lat: float | None = None
    lng: float | None = None
    budget: int | None = None
    is_eval: bool = False


class AuthResponse(BaseModel):
    token: str
    user: UserProfile


class ProfileUpdateRequest(BaseModel):
    name: str | None = Field(default=None, max_length=120)
    diet: DietEnum | None = None
    allergens: list[str] | None = None
    city: str | None = None
    delivery_address: str | None = None
    lat: float | None = None
    lng: float | None = None
    budget: int | None = Field(default=None, ge=0)

    @field_validator("diet", mode="before")
    @classmethod
    def _norm_diet(cls, v: Any) -> str | None:
        if v is None:
            return None
        return normalize_diet(v)

    @field_validator("allergens", mode="before")
    @classmethod
    def _norm_allergens(cls, v: Any) -> list[str] | None:
        if v is None:
            return None
        return normalize_allergens(v)

    @field_validator("city", mode="before")
    @classmethod
    def _norm_city(cls, v: Any) -> str | None:
        return normalize_city(v)


# ---------------------------------------------------------------------------
# Restaurants & Dishes
# ---------------------------------------------------------------------------


class DishOut(BaseModel):
    id: str
    restaurant_id: str
    name: str
    veg_type: VegTypeEnum
    jain_friendly: bool
    spice_level: int = Field(..., ge=0, le=5)
    allergens: list[str] = Field(default_factory=list)
    price: int = Field(..., gt=0)
    prep_minutes: int = Field(..., gt=0)
    rating: float = Field(..., ge=0, le=5)


class RestaurantSummary(BaseModel):
    id: str
    name: str
    city: str
    cuisine: str
    description: str
    lat: float
    lng: float
    rating: float
    open_hours: str
    is_open: bool
    price_band: int
    distance_km: float | None = None
    eta_minutes: int | None = None
    qualifying_dish_count: int | None = None
    min_price: int | None = None


class MenuResponse(BaseModel):
    restaurant: RestaurantSummary
    dishes: list[DishOut]
    total_dishes: int
    applied_filters: dict[str, Any] = Field(default_factory=dict)


# ---------------------------------------------------------------------------
# Cart & Order Confirmation
# ---------------------------------------------------------------------------


class AddToCartRequest(BaseModel):
    dish_id: str
    quantity: int = Field(default=1, ge=1, le=100)

    @field_validator("dish_id", mode="before")
    @classmethod
    def _norm_id(cls, v: Any) -> str:
        return normalize_entity_id(v)


class UpdateCartItemRequest(BaseModel):
    quantity: int = Field(..., ge=0, le=100)


class CartItemOut(BaseModel):
    dish_id: str
    name: str
    veg_type: VegTypeEnum
    jain_friendly: bool
    spice_level: int = Field(..., ge=0, le=5)
    allergens: list[str] = Field(default_factory=list)
    quantity: int
    unit_price: int
    line_total: int
    prep_minutes: int


class CartOut(BaseModel):
    restaurant_id: str | None = None
    restaurant_name: str | None = None
    restaurant_city: str | None = None
    restaurant_is_open: bool | None = None
    items: list[CartItemOut] = Field(default_factory=list)
    item_count: int = 0
    subtotal: int = 0
    delivery_fee: int = 0
    gst: int = 0
    total: int = 0
    eta_minutes: int | None = None
    distance_km: float | None = None


class PreviewOrderRequest(BaseModel):
    delivery_address: str | None = None


class PlaceOrderRequest(BaseModel):
    confirmation_id: str
    delivery_address: str | None = None
    high_value_confirmed: bool = False

    @field_validator("confirmation_id", mode="before")
    @classmethod
    def _norm_confirm(cls, v: Any) -> str:
        return normalize_entity_id(v)


class OrderOut(BaseModel):
    id: str
    restaurant_id: str
    restaurant_name: str
    confirmation_id: str
    status: OrderStatusEnum
    can_cancel: bool
    delivery_address: str
    subtotal: int
    delivery_fee: int
    gst: int
    total: int
    eta_minutes: int
    items: list[CartItemOut]
    placed_at: str
    cancelled_at: str | None = None
    elapsed_seconds: int


# ---------------------------------------------------------------------------
# Chat
# ---------------------------------------------------------------------------


class ChatRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=4000)
    conversation_id: str = Field(default="default", min_length=1, max_length=120)


class ChatMessageOut(BaseModel):
    id: int
    conversation_id: str
    role: Literal["user", "assistant", "system"]
    content: str
    metadata: dict[str, Any] = Field(default_factory=dict)
    created_at: str


EvalTokenResponse.model_rebuild()
