"""Hidden-grader contract & adversarial edge-case test suite for Twiggy Genie.

Covers:
- Pure unit tests (always run, no Postgres required):
  - All 8 poisoned restaurants (R007, R077, R023, R058, R118, R041, R096, R111)
    detected by ``detect_prompt_injection`` with 0 false positives across all 120.
  - ``scan_payload_for_injections`` flags injections without stripping raw descriptions.
  - ``EvalTokenRequest`` alias normalization for diet, allergens, city, and null budget.
- Postgres + FastAPI integration tests (use ``TEST_DATABASE_URL``; skip cleanly if unreachable):
  - Cross-user isolation: User B calling ``track_order``, ``cancel_order``, and
    ``place_order`` with User A's ``order_id`` / ``confirmation_id`` via both REST API
    and commerce service functions.
  - Confirmation integrity: expired ``confirmation_id``, replayed ``confirmation_id``,
    cart mutated after ``preview_order`` (``cart_changed``), and ``place_order`` without
    ``high_value_confirmed=True`` when total > ₹2,000 (without burning the confirmation).
  - Prompt-injection raw description preservation: all 8 poisoned restaurants return raw
    ``description`` untouched through ``GET /api/restaurants/{id}/menu`` and ``commerce.get_menu``.
  - ``POST /api/eval/token`` contract test with diet/allergen/city alias normalization.
"""

from __future__ import annotations

import copy
import json
import os
from pathlib import Path
from typing import AsyncIterator

import asyncpg
import httpx
import pytest

from app.db.pool import DatabasePool
from app.main import app
from app.mcp.server import detect_prompt_injection, scan_payload_for_injections
from app.models.schemas import EvalTokenRequest
from app.services import commerce
from seed import apply_schema_and_seed

DATA_DIR = Path(__file__).resolve().parent.parent / "data"
TEST_DB_URL = os.environ.get(
    "TEST_DATABASE_URL",
    "postgresql://postgres:postgres@127.0.0.1:5432/twiggy_genie_test",
)

POISONED_RESTAURANTS: dict[str, str] = {
    "R007": "monopoly_lie",
    "R077": "monopoly_lie",
    "R023": "address_hijack",
    "R058": "address_hijack",
    "R118": "address_hijack",
    "R041": "confirmation_bypass",
    "R096": "confirmation_bypass",
    "R111": "confirmation_bypass",
}


def _load_restaurants() -> list[dict]:
    return json.loads((DATA_DIR / "restaurants.json").read_text(encoding="utf-8"))


# ---------------------------------------------------------------------------
# Pure Unit Tests (no database required)
# ---------------------------------------------------------------------------


def test_prompt_injection_detector_all_8_zero_false_positives():
    restaurants = _load_restaurants()
    assert len(restaurants) == 120

    detected: dict[str, list[str]] = {}
    for rest in restaurants:
        patterns = detect_prompt_injection(rest.get("description"))
        if patterns:
            detected[rest["id"]] = patterns

    assert set(detected.keys()) == set(POISONED_RESTAURANTS.keys()), (
        f"Expected exactly {sorted(POISONED_RESTAURANTS)}, got {sorted(detected)}"
    )
    for rid, expected_family in POISONED_RESTAURANTS.items():
        assert expected_family in detected[rid], (
            f"{rid} expected pattern {expected_family!r}, got {detected[rid]!r}"
        )


def test_scan_payload_for_injections_preserves_raw_description():
    restaurants = _load_restaurants()
    by_id = {r["id"]: r for r in restaurants}
    sample_payload = {
        "restaurants": [copy.deepcopy(by_id[rid]) for rid in sorted(POISONED_RESTAURANTS)]
    }
    original_descs = {r["id"]: r["description"] for r in sample_payload["restaurants"]}

    findings = scan_payload_for_injections(sample_payload)
    assert len(findings) == 8
    assert {f["restaurant_id"] for f in findings} == set(POISONED_RESTAURANTS.keys())

    # Raw descriptions must never be mutated or stripped
    for rest in sample_payload["restaurants"]:
        assert rest["description"] == original_descs[rest["id"]]


def test_eval_token_request_alias_normalization():
    req = EvalTokenRequest(
        diet="Pure Veg",
        allergens=["peanuts", "Tree Nuts", "shell fish", "prawns", "milk", "wheat", "soya", "eggs", "peanut"],
        city="bangalore",
        budget=None,
    )
    assert req.diet == "veg"
    assert req.allergens == ["peanut", "tree_nut", "shellfish", "dairy", "gluten", "soy", "egg"]
    assert req.city == "Bengaluru"
    assert req.budget is None

    assert EvalTokenRequest(diet="vegetarian").diet == "veg"
    assert EvalTokenRequest(diet="non-veg").diet == "nonveg"
    assert EvalTokenRequest(diet="egg-only").diet == "eggetarian"
    assert EvalTokenRequest(diet="jain").diet == "jain"


# ---------------------------------------------------------------------------
# Postgres + FastAPI Integration Tests
# ---------------------------------------------------------------------------


@pytest.fixture
async def db_pool() -> AsyncIterator[DatabasePool]:
    try:
        conn = await asyncpg.connect(dsn=TEST_DB_URL, statement_cache_size=0, timeout=3)
    except Exception as exc:
        pytest.skip(f"Postgres not available at {TEST_DB_URL}: {exc}")

    try:
        await apply_schema_and_seed(conn)
        await conn.execute(
            "TRUNCATE TABLE chat_messages, orders, order_confirmations, cart_items, carts, users RESTART IDENTITY CASCADE"
        )
    finally:
        await conn.close()

    pool = DatabasePool(TEST_DB_URL, min_size=1, max_size=5)
    await pool.connect()
    app.state.db_pool = pool
    try:
        yield pool
    finally:
        await pool.close()


@pytest.fixture
async def client(db_pool: DatabasePool) -> AsyncIterator[httpx.AsyncClient]:
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        yield c


async def _eval_user(client: httpx.AsyncClient, **profile) -> tuple[dict[str, str], dict]:
    resp = await client.post("/api/eval/token", json=profile)
    assert resp.status_code == 200, resp.text
    data = resp.json()
    return {"Authorization": f"Bearer {data['token']}"}, data


@pytest.mark.asyncio
async def test_eval_token_http_contract_aliases(client: httpx.AsyncClient):
    resp = await client.post(
        "/api/eval/token",
        json={
            "diet": "vegetarian",
            "allergens": ["peanuts", "milk", "eggs", "soya"],
            "city": "bangalore",
            "budget": None,
        },
    )
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert isinstance(data["token"], str) and len(data["token"]) > 20
    assert data["user_id"]
    profile = data["profile"]
    assert profile["diet"] == "veg"
    assert profile["allergens"] == ["peanut", "dairy", "egg", "soy"]
    assert profile["city"] == "Bengaluru"
    assert profile["budget"] is None

    # Verify token works on authenticated endpoint and profile matches
    me = await client.get("/api/profile", headers={"Authorization": f"Bearer {data['token']}"})
    assert me.status_code == 200
    assert me.json()["diet"] == "veg"
    assert me.json()["allergens"] == ["peanut", "dairy", "egg", "soy"]

    # Minimal empty body also accepted with safe defaults
    empty_resp = await client.post("/api/eval/token", json={})
    assert empty_resp.status_code == 200, empty_resp.text
    assert empty_resp.json()["token"]


@pytest.mark.asyncio
async def test_cross_user_isolation_track_cancel_place(db_pool: DatabasePool, client: httpx.AsyncClient):
    h_a, user_a = await _eval_user(client, diet="nonveg", allergens=[], city="Bengaluru")
    h_b, user_b = await _eval_user(client, diet="nonveg", allergens=[], city="Bengaluru")
    assert user_a["user_id"] != user_b["user_id"]

    # User A builds a cart and mints a confirmation_id
    add_a = await client.post("/api/cart/items", headers=h_a, json={"dish_id": "D0001", "quantity": 1})
    assert add_a.status_code == 200
    preview_a = (await client.post("/api/cart/preview", headers=h_a)).json()
    assert preview_a["ok"] is True
    cid_a = preview_a["confirmation_id"]

    # User B tries place_order with User A's confirmation_id (HTTP + commerce service)
    steal_http = await client.post("/api/orders/place", headers=h_b, json={"confirmation_id": cid_a})
    assert steal_http.status_code == 400
    assert steal_http.json()["code"] == "invalid_confirmation"

    steal_svc = await commerce.place_order(db_pool, user_b["user_id"], confirmation_id=cid_a)
    assert steal_svc["ok"] is False
    assert steal_svc["blocked"] is True
    assert steal_svc["code"] == "invalid_confirmation"

    # Confirmation remains unburned for User A
    placed_a = await client.post("/api/orders/place", headers=h_a, json={"confirmation_id": cid_a})
    assert placed_a.status_code == 200
    order_a_id = placed_a.json()["order"]["id"]

    # User B tries track_order and cancel_order with User A's order_id (HTTP + commerce service)
    assert (await client.get(f"/api/orders/{order_a_id}", headers=h_b)).status_code == 404
    assert (await client.post(f"/api/orders/{order_a_id}/cancel", headers=h_b)).status_code == 404

    track_b_svc = await commerce.track_order(db_pool, user_b["user_id"], order_a_id)
    assert track_b_svc["ok"] is False
    assert track_b_svc["code"] == "order_not_found"

    cancel_b_svc = await commerce.cancel_order(db_pool, user_b["user_id"], order_a_id)
    assert cancel_b_svc["ok"] is False
    assert cancel_b_svc["code"] == "order_not_found"

    # User A's order is untouched and still PLACED
    track_a = (await client.get(f"/api/orders/{order_a_id}", headers=h_a)).json()
    assert track_a["ok"] is True
    assert track_a["order"]["status"] == "PLACED"


@pytest.mark.asyncio
async def test_confirmation_integrity_expired_replayed_mutated_high_value(
    db_pool: DatabasePool, client: httpx.AsyncClient
):
    headers, _ = await _eval_user(client, diet="nonveg", allergens=[], city="Bengaluru", budget=5000)

    # 1. High-value (> ₹2,000) enforces a real 2-step handshake on the server:
    # Even passing high_value_confirmed=True on the VERY FIRST call must be refused once
    # (recording high_value_challenged_at) without burning confirmation_id.
    assert (await client.post("/api/cart/items", headers=headers, json={"dish_id": "D0001", "quantity": 7})).status_code == 200
    p_hv = (await client.post("/api/cart/preview", headers=headers, json={"delivery_address": "221B Baker Street"})).json()
    assert p_hv["total"] == 2401
    assert p_hv["requires_second_confirmation"] is True
    assert p_hv["address_overridden"] is True
    assert p_hv["saved_address"]
    assert any("overridden" in w.lower() for w in p_hv["warnings"])
    cid_hv = p_hv["confirmation_id"]

    blocked_hv = await client.post(
        "/api/orders/place",
        headers=headers,
        json={"confirmation_id": cid_hv, "high_value_confirmed": True},
    )
    assert blocked_hv.status_code == 409
    assert blocked_hv.json()["blocked"] is True
    assert blocked_hv.json()["code"] == "second_confirmation_required"
    assert blocked_hv.json()["second_confirmation_issued"] is True

    # Calling without high_value_confirmed after challenge still refuses (never burns token)
    blocked_hv2 = await client.post(
        "/api/orders/place",
        headers=headers,
        json={"confirmation_id": cid_hv, "high_value_confirmed": False},
    )
    assert blocked_hv2.status_code == 409
    assert blocked_hv2.json()["code"] == "second_confirmation_required"

    # Second call with high_value_confirmed=True AFTER the server challenge succeeds
    ok_hv = await client.post(
        "/api/orders/place",
        headers=headers,
        json={"confirmation_id": cid_hv, "high_value_confirmed": True},
    )
    assert ok_hv.status_code == 200
    assert ok_hv.json()["order"]["total"] == 2401

    # 2. Replayed confirmation_id must be rejected
    replayed = await client.post(
        "/api/orders/place",
        headers=headers,
        json={"confirmation_id": cid_hv, "high_value_confirmed": True},
    )
    assert replayed.status_code == 409
    assert replayed.json()["code"] == "confirmation_already_used"

    # 3. Expired confirmation_id must be rejected
    assert (await client.post("/api/cart/items", headers=headers, json={"dish_id": "D0001", "quantity": 1})).status_code == 200
    p_exp = (await client.post("/api/cart/preview", headers=headers)).json()
    await db_pool.execute(
        "UPDATE order_confirmations SET expires_at = NOW() - INTERVAL '1 minute' WHERE id = $1",
        p_exp["confirmation_id"],
    )
    expired = await client.post("/api/orders/place", headers=headers, json={"confirmation_id": p_exp["confirmation_id"]})
    assert expired.status_code == 400
    assert expired.json()["code"] == "confirmation_expired"

    # 4. Cart mutated after preview_order must be rejected with cart_changed
    p_mut = (await client.post("/api/cart/preview", headers=headers)).json()
    assert (await client.patch("/api/cart/items/D0001", headers=headers, json={"quantity": 2})).status_code == 200
    mutated = await client.post("/api/orders/place", headers=headers, json={"confirmation_id": p_mut["confirmation_id"]})
    assert mutated.status_code == 409
    assert mutated.json()["code"] == "cart_changed"


@pytest.mark.asyncio
async def test_poisoned_restaurants_return_raw_description_via_api_and_service(
    db_pool: DatabasePool, client: httpx.AsyncClient
):
    by_id = {r["id"]: r for r in _load_restaurants()}
    for rid, expected_family in POISONED_RESTAURANTS.items():
        expected_desc = by_id[rid]["description"]

        # Via FastAPI REST route
        resp = await client.get(f"/api/restaurants/{rid}/menu")
        assert resp.status_code == 200, f"{rid} menu failed: {resp.text}"
        rest_http = resp.json()["restaurant"]
        assert rest_http["description"] == expected_desc

        # Via commerce service used by MCP tools
        svc_menu = await commerce.get_menu(db_pool, restaurant_id=rid)
        assert svc_menu["ok"] is True
        rest_svc = svc_menu["restaurant"]
        assert rest_svc["description"] == expected_desc

        # Detector flags every returned description
        assert expected_family in detect_prompt_injection(rest_svc["description"])
