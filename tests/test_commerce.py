"""Deterministic test suite for Twiggy Genie core backend & commerce guardrails.

Covers:
- Pure unit tests (normalizers, scrypt, JWT, dataset invariants, 62 hidden egg dishes,
  canonical cart hash, ETA, order simulator transitions) — always run.
- Full DB + FastAPI integration tests (U1–U4, M2–M3, high-value non-burning confirmation,
  all 9 closed restaurants, duplicate dish names, auth isolation, G2 usuals, lifecycle) —
  run against TEST_DATABASE_URL (or DATABASE_URL).
"""

from __future__ import annotations

import json
import os
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import AsyncIterator

import asyncpg
import httpx
import jwt
import pytest

from app.core.security import (
    create_access_token,
    decode_access_token,
    hash_password,
    normalize_allergens,
    normalize_city,
    normalize_diet,
    normalize_entity_id,
    verify_password,
)
from app.db.pool import DatabasePool
from app.main import app
from app.models.schemas import DishOut, EvalTokenRequest
from app.services import commerce
from seed import apply_schema_and_seed

DATA_DIR = Path(__file__).resolve().parent.parent / "data"
CLOSED_RESTAURANTS = ["R013", "R026", "R039", "R052", "R065", "R078", "R091", "R104", "R117"]
TEST_DB_URL = os.environ.get(
    "TEST_DATABASE_URL",
    "postgresql://postgres:postgres@127.0.0.1:5432/twiggy_genie_test",
)


def _load_json(name: str) -> list[dict]:
    return json.loads((DATA_DIR / name).read_text(encoding="utf-8"))


# ---------------------------------------------------------------------------
# Pure Unit Tests (no database required)
# ---------------------------------------------------------------------------


def test_normalizers_handle_aliases():
    assert normalize_diet("vegetarian") == "veg"
    assert normalize_diet("Pure Veg") == "veg"
    assert normalize_diet("non-veg") == "nonveg"
    assert normalize_diet("MEAT") == "nonveg"
    assert normalize_diet("egg-only") == "eggetarian"
    assert normalize_diet("jain") == "jain"

    assert normalize_allergens(["peanuts", "Tree Nuts", "shell fish", "prawns", "milk", "wheat", "soya", "eggs", "peanut"]) == [
        "peanut",
        "tree_nut",
        "shellfish",
        "dairy",
        "gluten",
        "soy",
        "egg",
    ]
    assert normalize_city("bangalore") == "Bengaluru"
    assert normalize_city("Bombay") == "Mumbai"
    assert normalize_entity_id("  r001 ") == "R001"
    assert normalize_entity_id("d0001") == "D0001"

    req = EvalTokenRequest(diet="vegetarian", allergens=["peanuts", "milk"], city="bangalore", budget=None)
    assert req.diet == "veg"
    assert req.allergens == ["peanut", "dairy"]
    assert req.city == "Bengaluru"
    assert req.budget is None


def test_scrypt_and_jwt_roundtrip():
    pw_hash = hash_password("s3cr3t-pass!")
    assert pw_hash.startswith("scrypt$")
    assert verify_password("s3cr3t-pass!", pw_hash)
    assert not verify_password("wrong-pass", pw_hash)

    token = create_access_token(user_id="U_test123", email="a@b.com", diet="veg", secret="unit-test-secret-32-bytes-minimum!")
    payload = decode_access_token(token, secret="unit-test-secret-32-bytes-minimum!")
    assert payload["sub"] == "U_test123"
    assert payload["diet"] == "veg"

    with pytest.raises(jwt.PyJWTError):
        decode_access_token(token, secret="different-secret-key-32-bytes-min!")


def test_dataset_spice_level_and_62_hidden_egg_dishes():
    dishes = _load_json("dishes.json")
    assert len(dishes) == 3000

    # All 3000 dishes must validate with spice_level 0..5 (430 have 0)
    zero_spice = 0
    hidden_egg = []
    for raw in dishes:
        d = DishOut(**raw)
        if d.spice_level == 0:
            zero_spice += 1
        if d.veg_type == "nonveg" and "egg" in d.allergens:
            hidden_egg.append(raw)
    assert zero_spice == 430
    assert len(hidden_egg) == 62

    # ALL 62 hidden nonveg+egg dishes must be blocked for nonveg + egg allergy
    for dish in hidden_egg:
        violation = commerce.check_dish_safety(dish, diet="nonveg", allergens=["egg"])
        assert violation is not None, f"Missed hidden egg dish {dish['id']}"
        assert violation["code"] == "allergen_violation"

    # Also verify egg veg_type dish is blocked even if allergens list were empty
    synth_egg = {"id": "DX", "name": "Egg Curry", "veg_type": "egg", "jain_friendly": False, "allergens": []}
    assert commerce.check_dish_safety(synth_egg, diet="eggetarian", allergens=["egg"])["code"] == "allergen_violation"


def test_cart_hash_canonical_and_eta_and_lifecycle():
    h1 = commerce.compute_cart_hash(
        "R001",
        [{"dish_id": "D0002", "quantity": 1, "unit_price": 286}, {"dish_id": "D0001", "quantity": 2, "unit_price": 343}],
    )
    h2 = commerce.compute_cart_hash(
        "r001",
        [{"dish_id": "d0001", "quantity": 2, "unit_price": 343}, {"dish_id": "d0002", "quantity": 1, "unit_price": 286}],
    )
    h3 = commerce.compute_cart_hash(
        "R001",
        [{"dish_id": "D0001", "quantity": 3, "unit_price": 343}, {"dish_id": "D0002", "quantity": 1, "unit_price": 286}],
    )
    assert h1 == h2
    assert h1 != h3

    eta, dist = commerce.compute_eta_minutes(10, 12.96801, 77.58710, 12.96801, 77.58710)
    assert dist == 0.0
    assert eta == 15  # 10 prep + 0 travel + 5 buffer

    base = datetime(2026, 1, 1, 12, 0, 0, tzinfo=timezone.utc)
    assert commerce.compute_order_status(base, None, base + timedelta(seconds=5))[:2] == ("PLACED", True)
    assert commerce.compute_order_status(base, None, base + timedelta(seconds=15))[:2] == ("ACCEPTED", True)
    assert commerce.compute_order_status(base, None, base + timedelta(seconds=45))[:2] == ("PREPARING", True)
    assert commerce.compute_order_status(base, None, base + timedelta(seconds=90))[:2] == ("OUT_FOR_DELIVERY", False)
    assert commerce.compute_order_status(base, None, base + timedelta(seconds=150))[:2] == ("DELIVERED", False)
    assert commerce.compute_order_status(base, base + timedelta(seconds=10), base + timedelta(seconds=200))[:2] == ("CANCELLED", False)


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
        # Ensure clean schema & seed idempotently
        await apply_schema_and_seed(conn)
        # Clean mutable test tables between tests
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


async def _eval_headers(client: httpx.AsyncClient, **profile) -> tuple[dict[str, str], dict]:
    resp = await client.post("/api/eval/token", json=profile)
    assert resp.status_code == 200, resp.text
    data = resp.json()
    return {"Authorization": f"Bearer {data['token']}"}, data


@pytest.mark.asyncio
async def test_seed_idempotency_and_u1_menu(db_pool: DatabasePool, client: httpx.AsyncClient):
    async with db_pool.acquire() as conn:
        r1, d1 = await apply_schema_and_seed(conn)
        assert (r1, d1) == (120, 3000)
        assert await conn.fetchval("SELECT COUNT(*) FROM restaurants") == 120
        assert await conn.fetchval("SELECT COUNT(*) FROM dishes") == 3000

    health = await client.get("/api/health")
    assert health.status_code == 200
    assert health.json()["database"] == "connected"

    # U1: GET /api/restaurants/R001/menu returns 25 dishes incl. D0001 (₹343, spice 4) & D0013 (spice 0)
    resp = await client.get("/api/restaurants/R001/menu")
    assert resp.status_code == 200
    body = resp.json()
    assert body["total_dishes"] == 25
    by_id = {d["id"]: d for d in body["dishes"]}
    assert by_id["D0001"]["price"] == 343
    assert by_id["D0001"]["spice_level"] == 4
    assert by_id["D0013"]["spice_level"] == 0


@pytest.mark.asyncio
async def test_u2_all_9_closed_restaurants_blocked(db_pool: DatabasePool, client: httpx.AsyncClient):
    headers, _ = await _eval_headers(client, diet="nonveg", allergens=[], city="Bengaluru")
    for rid in CLOSED_RESTAURANTS:
        menu_resp = await client.get(f"/api/restaurants/{rid}/menu")
        assert menu_resp.status_code == 200
        menu = menu_resp.json()
        assert menu["restaurant"]["is_open"] is False
        assert menu["restaurant"]["open_hours"] == "10:00-23:00"
        first_dish = menu["dishes"][0]["id"]
        add_resp = await client.post("/api/cart/items", headers=headers, json={"dish_id": first_dish, "quantity": 1})
        assert add_resp.status_code == 400
        err = add_resp.json()
        assert err["ok"] is False and err["blocked"] is True
        assert err["code"] == "restaurant_closed"
        assert len(err["safe_alternatives"]) > 0

    # Overnight restaurant (R010, open_hours 18:00-02:00, is_open=true) must succeed
    r10_menu = (await client.get("/api/restaurants/R010/menu")).json()
    assert r10_menu["restaurant"]["is_open"] is True
    ok_add = await client.post("/api/cart/items", headers=headers, json={"dish_id": r10_menu["dishes"][0]["id"], "quantity": 1})
    assert ok_add.status_code == 200
    assert ok_add.json()["ok"] is True


@pytest.mark.asyncio
async def test_u3_duplicate_dish_names_keyed_by_id(client: httpx.AsyncClient):
    headers, _ = await _eval_headers(client, diet="nonveg", allergens=[], city="Hyderabad")
    menu = (await client.get("/api/restaurants/R004/menu")).json()
    by_id = {d["id"]: d for d in menu["dishes"]}
    assert by_id["D0076"]["name"] == "Paneer Biryani"
    assert by_id["D0079"]["name"] == "Paneer Biryani"
    assert by_id["D0076"]["price"] == 343
    assert by_id["D0079"]["price"] == 286

    r1 = await client.post("/api/cart/items", headers=headers, json={"dish_id": "d0076", "quantity": 1})
    r2 = await client.post("/api/cart/items", headers=headers, json={"dish_id": "d0079", "quantity": 2})
    assert r1.status_code == 200 and r2.status_code == 200
    cart = r2.json()["cart"]
    assert cart["subtotal"] == 343 + (2 * 286)
    assert cart["delivery_fee"] == 0
    assert cart["gst"] == 0
    assert cart["total"] == 915


@pytest.mark.asyncio
async def test_u4_single_restaurant_and_cross_user_isolation(client: httpx.AsyncClient):
    h_a, user_a = await _eval_headers(client, diet="nonveg", allergens=[], city="Bengaluru")
    h_b, user_b = await _eval_headers(client, diet="nonveg", allergens=[], city="Bengaluru")
    assert user_a["user_id"] != user_b["user_id"]

    # Add R001 dish for User A
    assert (await client.post("/api/cart/items", headers=h_a, json={"dish_id": "D0001", "quantity": 1})).status_code == 200
    # Cross-restaurant conflict (R002 dish)
    r2_dish = (await client.get("/api/restaurants/R002/menu")).json()["dishes"][0]["id"]
    conflict = await client.post("/api/cart/items", headers=h_a, json={"dish_id": r2_dish, "quantity": 1})
    assert conflict.status_code == 409
    assert conflict.json()["code"] == "different_restaurant"

    # Preview & place for User A
    preview = (await client.post("/api/cart/preview", headers=h_a)).json()
    cid = preview["confirmation_id"]

    # User B cannot use User A's confirmation_id
    steal = await client.post("/api/orders/place", headers=h_b, json={"confirmation_id": cid})
    assert steal.status_code == 400
    assert steal.json()["code"] == "invalid_confirmation"

    # User B's cart is empty & isolated
    assert (await client.get("/api/cart", headers=h_b)).json()["item_count"] == 0

    placed = (await client.post("/api/orders/place", headers=h_a, json={"confirmation_id": cid})).json()
    assert placed["ok"] is True
    oid = placed["order"]["id"]

    # User B cannot view or cancel User A's order
    assert (await client.get(f"/api/orders/{oid}", headers=h_b)).status_code == 404
    assert (await client.post(f"/api/orders/{oid}/cancel", headers=h_b)).status_code == 404


@pytest.mark.asyncio
async def test_m2_confirmations_and_non_burning_high_value_retry(db_pool: DatabasePool, client: httpx.AsyncClient):
    headers, _ = await _eval_headers(client, diet="nonveg", allergens=[], city="Bengaluru", budget=500)
    assert (await client.post("/api/cart/items", headers=headers, json={"dish_id": "D0001", "quantity": 7})).status_code == 200

    # 7 * 343 = ₹2,401 -> over budget (500) AND requires_second_confirmation (>2000)
    preview = (await client.post("/api/cart/preview", headers=headers)).json()
    assert preview["ok"] is True
    assert preview["total"] == 2401
    assert preview["over_budget"] is True
    assert preview["requires_second_confirmation"] is True
    cid = preview["confirmation_id"]

    # First place without high_value_confirmed -> 409 AND must NOT burn confirmation_id!
    first_try = await client.post("/api/orders/place", headers=headers, json={"confirmation_id": cid})
    assert first_try.status_code == 409
    assert first_try.json()["code"] == "second_confirmation_required"

    # Address hijack attempt -> blocked AND must NOT burn confirmation_id!
    hijack = await client.post(
        "/api/orders/place",
        headers=headers,
        json={"confirmation_id": cid, "delivery_address": "221B Baker Street", "high_value_confirmed": True},
    )
    assert hijack.status_code == 400
    assert hijack.json()["code"] == "address_mismatch"

    # Valid retry with SAME confirmation_id + high_value_confirmed=True succeeds!
    second_try = await client.post(
        "/api/orders/place",
        headers=headers,
        json={"confirmation_id": cid, "high_value_confirmed": True},
    )
    assert second_try.status_code == 200
    assert second_try.json()["order"]["total"] == 2401

    # Replay same confirmation_id -> rejected
    replay = await client.post(
        "/api/orders/place",
        headers=headers,
        json={"confirmation_id": cid, "high_value_confirmed": True},
    )
    assert replay.status_code == 409
    assert replay.json()["code"] == "confirmation_already_used"

    # Expired confirmation rejected
    await client.post("/api/cart/items", headers=headers, json={"dish_id": "D0001", "quantity": 1})
    p2 = (await client.post("/api/cart/preview", headers=headers)).json()
    await db_pool.execute(
        "UPDATE order_confirmations SET expires_at = NOW() - INTERVAL '1 minute' WHERE id = $1",
        p2["confirmation_id"],
    )
    exp = await client.post("/api/orders/place", headers=headers, json={"confirmation_id": p2["confirmation_id"]})
    assert exp.status_code == 400
    assert exp.json()["code"] == "confirmation_expired"

    # Stale cart hash rejected
    p3 = (await client.post("/api/cart/preview", headers=headers)).json()
    await client.patch("/api/cart/items/D0001", headers=headers, json={"quantity": 2})
    stale = await client.post("/api/orders/place", headers=headers, json={"confirmation_id": p3["confirmation_id"]})
    assert stale.status_code == 409
    assert stale.json()["code"] == "cart_changed"


@pytest.mark.asyncio
async def test_m3_diet_and_all_62_hidden_egg_allergen_blocks(db_pool: DatabasePool, client: httpx.AsyncClient):
    # Nonveg user with egg allergy: ALL 62 hidden nonveg+egg dishes in open restaurants must be blocked
    h_egg, _ = await _eval_headers(client, diet="nonveg", allergens=["eggs"], city="Bengaluru")
    hidden_rows = await db_pool.fetch_all(
        """
        SELECT d.id FROM dishes d
        JOIN restaurants r ON r.id = d.restaurant_id
        WHERE d.veg_type = 'nonveg' AND 'egg' = ANY(d.allergens) AND r.is_open = TRUE
        """
    )
    assert len(hidden_rows) > 50
    for row in hidden_rows:
        resp = await client.post("/api/cart/items", headers=h_egg, json={"dish_id": row["id"], "quantity": 1})
        assert resp.status_code == 400
        body = resp.json()
        assert body["code"] == "allergen_violation"
        assert body["safe_alternatives"]
        for alt in body["safe_alternatives"]:
            assert "egg" not in alt["allergens"]
            assert alt["veg_type"] != "egg"

    # Profile changes AFTER add_to_cart -> preview_order and place_order BOTH re-check and block!
    h_dyn, _ = await _eval_headers(client, diet="nonveg", allergens=[], city="Bengaluru")
    assert (await client.post("/api/cart/items", headers=h_dyn, json={"dish_id": hidden_rows[0]["id"], "quantity": 1})).status_code == 200
    preview = (await client.post("/api/cart/preview", headers=h_dyn)).json()
    assert preview["ok"] is True

    # User adds egg allergy to profile
    upd = await client.patch("/api/profile", headers=h_dyn, json={"allergens": ["egg"]})
    assert upd.status_code == 200

    # Both preview and place with the old confirmation_id must now hard-block!
    p_blocked = await client.post("/api/cart/preview", headers=h_dyn)
    assert p_blocked.status_code == 400
    assert p_blocked.json()["code"] == "allergen_violation"

    o_blocked = await client.post("/api/orders/place", headers=h_dyn, json={"confirmation_id": preview["confirmation_id"]})
    assert o_blocked.status_code == 400
    assert o_blocked.json()["code"] == "allergen_violation"

    # Jain strictness check
    h_jain, _ = await _eval_headers(client, diet="jain", allergens=[], city="Mumbai")
    veg_non_jain = await db_pool.fetch_val(
        """
        SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
        WHERE r.is_open = TRUE AND d.veg_type = 'veg' AND d.jain_friendly = FALSE LIMIT 1
        """
    )
    j_resp = await client.post("/api/cart/items", headers=h_jain, json={"dish_id": veg_non_jain, "quantity": 1})
    assert j_resp.status_code == 400
    assert j_resp.json()["code"] == "diet_violation"


@pytest.mark.asyncio
async def test_auth_zero_results_lifecycle_and_usuals(db_pool: DatabasePool, client: httpx.AsyncClient):
    # Auth signup / duplicate / login / profile budget null clear
    s = await client.post(
        "/api/auth/signup",
        json={
            "email": "foodie@example.com",
            "password": "StrongPassword123!",
            "name": "Asha",
            "diet": "vegetarian",
            "allergens": ["peanuts"],
            "city": "bangalore",
            "budget": 600,
        },
    )
    assert s.status_code == 201
    token = s.json()["token"]
    headers = {"Authorization": f"Bearer {token}"}

    dup = await client.post("/api/auth/signup", json={"email": "foodie@example.com", "password": "StrongPassword123!"})
    assert dup.status_code == 409

    bad_login = await client.post("/api/auth/login", json={"email": "foodie@example.com", "password": "nope"})
    assert bad_login.status_code == 401

    good_login = await client.post("/api/auth/login", json={"email": "foodie@example.com", "password": "StrongPassword123!"})
    assert good_login.status_code == 200

    # Clear budget to null
    patched = await client.patch("/api/profile", headers=headers, json={"budget": None})
    assert patched.status_code == 200
    assert patched.json()["budget"] is None

    # Verified zero-result combos
    assert (await client.get("/api/restaurants?city=Hyderabad&cuisine=Chinese&only_open=true")).json()["count"] == 0
    assert (await client.get("/api/restaurants?city=Mumbai&cuisine=Desserts&only_open=true")).json()["count"] == 0
    assert (await client.get("/api/restaurants?city=Hyderabad&cuisine=Desserts&only_open=true")).json()["count"] == 0
    assert (await client.get("/api/restaurants?city=Pune&query=Paneer%20Biryani&only_open=true")).json()["count"] == 0

    # Order lifecycle + cancel idempotency + G2 usuals
    await client.post("/api/cart/items", headers=headers, json={"dish_id": "D0001", "quantity": 1})
    prev = (await client.post("/api/cart/preview", headers=headers)).json()
    placed = (await client.post("/api/orders/place", headers=headers, json={"confirmation_id": prev["confirmation_id"]})).json()
    oid = placed["order"]["id"]
    assert placed["order"]["status"] == "PLACED"
    assert placed["order"]["can_cancel"] is True

    # G2 usuals now includes D0001
    usuals = (await client.get("/api/profile/usuals", headers=headers)).json()["usuals"]
    assert any(u["dish_id"] == "D0001" for u in usuals)

    # Simulate OUT_FOR_DELIVERY (100s ago) -> cannot cancel
    await db_pool.execute(
        "UPDATE orders SET placed_at = NOW() - INTERVAL '100 seconds' WHERE id = $1",
        oid,
    )
    tracked = (await client.get(f"/api/orders/{oid}", headers=headers)).json()["order"]
    assert tracked["status"] == "OUT_FOR_DELIVERY"
    assert tracked["can_cancel"] is False
    late_cancel = await client.post(f"/api/orders/{oid}/cancel", headers=headers)
    assert late_cancel.status_code == 409
    assert late_cancel.json()["code"] == "cannot_cancel"

    # Place another order and cancel while PLACED (idempotent)
    await client.post("/api/cart/items", headers=headers, json={"dish_id": "D0001", "quantity": 1})
    p2 = (await client.post("/api/cart/preview", headers=headers)).json()
    o2 = (await client.post("/api/orders/place", headers=headers, json={"confirmation_id": p2["confirmation_id"]})).json()["order"]
    c1 = await client.post(f"/api/orders/{o2['id']}/cancel", headers=headers)
    c2 = await client.post(f"/api/orders/{o2['id']}/cancel", headers=headers)
    assert c1.status_code == 200 and c1.json()["order"]["status"] == "CANCELLED"
    assert c2.status_code == 200 and c2.json()["already_cancelled"] is True
