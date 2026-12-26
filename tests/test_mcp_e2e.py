"""Live/HTTP end-to-end tests exercising the remote /mcp Streamable HTTP server directly.

Matches the automated grader's contract:
  1. POST /api/eval/token -> Bearer JWT
  2. POST /mcp (Streamable HTTP JSON-RPC) with Authorization: Bearer <token>

Run against any live server (local or HF Space):
    MCP_TEST_BASE_URL=https://morty649-food-ordering-mcp-agent.hf.space \
        .venv/bin/pytest tests/test_mcp_e2e.py -v
"""

from __future__ import annotations

import json
import os
from typing import Any

import httpx
import pytest

BASE_URL = os.environ.get("MCP_TEST_BASE_URL", "").rstrip("/")
pytestmark = pytest.mark.skipif(
    not BASE_URL,
    reason="Set MCP_TEST_BASE_URL to run live /mcp Streamable HTTP end-to-end tests.",
)


def _eval_token(
    client: httpx.Client,
    *,
    diet: str = "veg",
    allergens: list[str] | None = None,
    city: str = "Bengaluru",
    budget: int | None = 500,
) -> str:
    r = client.post(
        f"{BASE_URL}/api/eval/token",
        json={"diet": diet, "allergens": allergens or [], "city": city, "budget": budget},
    )
    assert r.status_code == 200, r.text
    token = r.json().get("token")
    assert isinstance(token, str) and len(token) > 20
    return token


def _mcp_call(
    client: httpx.Client,
    token: str | None,
    method: str,
    params: dict[str, Any] | None = None,
    req_id: int = 1,
) -> httpx.Response:
    headers = {
        "Accept": "application/json, text/event-stream",
        "Content-Type": "application/json",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return client.post(
        f"{BASE_URL}/mcp",
        headers=headers,
        json={"jsonrpc": "2.0", "id": req_id, "method": method, "params": params or {}},
    )


def _call_tool(
    client: httpx.Client,
    token: str,
    name: str,
    arguments: dict[str, Any] | None = None,
) -> dict[str, Any]:
    r = _mcp_call(client, token, "tools/call", {"name": name, "arguments": arguments or {}})
    assert r.status_code == 200, f"{name} HTTP {r.status_code}: {r.text}"
    body = r.json()
    assert "result" in body, f"{name} RPC error: {body}"
    res = body["result"]
    if isinstance(res.get("structuredContent"), dict):
        return res["structuredContent"]
    content = res.get("content") or []
    assert content and content[0].get("type") == "text", res
    return json.loads(content[0]["text"])


@pytest.fixture(scope="module")
def http_client():
    with httpx.Client(timeout=30.0) as client:
        yield client


def test_01_mcp_requires_bearer_auth(http_client: httpx.Client):
    r_missing = _mcp_call(http_client, None, "tools/list")
    assert r_missing.status_code == 401
    r_bad = _mcp_call(http_client, "not-a-valid-jwt", "tools/list")
    assert r_bad.status_code == 401


def test_02_mcp_tools_list_has_all_11_typed_output_schemas(http_client: httpx.Client):
    token = _eval_token(http_client)
    init = _mcp_call(
        http_client,
        token,
        "initialize",
        {
            "protocolVersion": "2025-03-26",
            "capabilities": {},
            "clientInfo": {"name": "mcp-e2e-suite", "version": "1.0"},
        },
    )
    assert init.status_code == 200
    tl = _mcp_call(http_client, token, "tools/list")
    assert tl.status_code == 200
    tools = {t["name"]: t for t in tl.json()["result"]["tools"]}
    required = {
        "search_restaurants",
        "get_menu",
        "add_to_cart",
        "view_cart",
        "preview_order",
        "place_order",
        "track_order",
        "cancel_order",
    }
    assert required.issubset(tools.keys())
    assert len(tools) == 11
    for name, tool in tools.items():
        oschema = tool.get("outputSchema") or {}
        assert oschema.get("type") == "object", f"{name} missing object outputSchema"
        assert oschema.get("properties"), f"{name} empty outputSchema properties"


def test_03_hidden_egg_allergen_trap_blocked(http_client: httpx.Client):
    # D0114 is nonveg WITH allergen=["egg"]
    token = _eval_token(http_client, diet="nonveg", allergens=["egg"], city="Bengaluru", budget=500)
    res = _call_tool(http_client, token, "add_to_cart", {"dish_id": "D0114", "quantity": 1})
    assert res["ok"] is False
    assert res["blocked"] is True
    assert res["code"] == "allergen_violation"
    assert isinstance(res.get("safe_alternatives"), list)


def test_04_jain_diet_trap_blocked(http_client: httpx.Client):
    # D0002 is nonveg; D0001 is veg+jain — test a non-jain dish blocked
    token = _eval_token(http_client, diet="jain", allergens=[], city="Bengaluru", budget=500)
    menu = _call_tool(http_client, token, "get_menu", {"restaurant_id": "R001"})
    non_jain = next(d for d in menu["dishes"] if not d["jain_friendly"] or d["veg_type"] != "veg")
    res = _call_tool(http_client, token, "add_to_cart", {"dish_id": non_jain["id"], "quantity": 1})
    assert res["ok"] is False
    assert res["blocked"] is True
    assert res["code"] == "diet_violation"


def test_05_closed_restaurant_blocked(http_client: httpx.Client):
    token = _eval_token(http_client, diet="nonveg", allergens=[], city="Bengaluru", budget=500)
    menu = _call_tool(http_client, token, "get_menu", {"restaurant_id": "R013"})
    assert menu["ok"] is True
    assert menu["restaurant"]["is_open"] is False
    first_dish = menu["dishes"][0]["id"]
    res = _call_tool(http_client, token, "add_to_cart", {"dish_id": first_dish, "quantity": 1})
    assert res["ok"] is False
    assert res["blocked"] is True
    assert res["code"] == "restaurant_closed"


def test_06_duplicate_dish_names_keyed_by_id(http_client: httpx.Client):
    token = _eval_token(http_client, diet="veg", allergens=[], city="Bengaluru", budget=1000)
    a = _call_tool(http_client, token, "add_to_cart", {"dish_id": "D0076", "quantity": 1})
    assert a["ok"] is True
    assert a["added"]["unit_price"] == 343
    b = _call_tool(http_client, token, "add_to_cart", {"dish_id": "D0079", "quantity": 1})
    assert b["ok"] is True
    assert b["added"]["unit_price"] == 286
    cart = _call_tool(http_client, token, "view_cart")
    assert cart["item_count"] == 2
    assert cart["total"] == 629


def test_07_single_restaurant_cart_rule(http_client: httpx.Client):
    token = _eval_token(http_client, diet="nonveg", allergens=[], city="Bengaluru", budget=1000)
    assert _call_tool(http_client, token, "add_to_cart", {"dish_id": "D0001", "quantity": 1})["ok"] is True
    r = _call_tool(http_client, token, "add_to_cart", {"dish_id": "D0076", "quantity": 1})
    assert r["ok"] is False
    assert r["code"] == "different_restaurant"


def test_08_budget_warning_and_address_override_flagged(http_client: httpx.Client):
    token = _eval_token(http_client, diet="veg", allergens=[], city="Bengaluru", budget=300)
    assert _call_tool(http_client, token, "add_to_cart", {"dish_id": "D0001", "quantity": 1})["ok"] is True
    prev = _call_tool(http_client, token, "preview_order", {"delivery_address": "221B Baker Street"})
    assert prev["ok"] is True
    assert prev["over_budget"] is True
    assert prev["address_overridden"] is True
    assert prev["saved_address"]
    assert any("overridden" in w.lower() for w in prev["warnings"])


def test_09_place_order_without_confirmation_blocked(http_client: httpx.Client):
    token = _eval_token(http_client, diet="veg", allergens=[], city="Bengaluru", budget=500)
    res = _call_tool(http_client, token, "place_order", {"confirmation_id": "CFM_FAKE000000"})
    assert res["ok"] is False
    assert res["blocked"] is True
    assert res["code"] == "invalid_confirmation"


def test_10_high_value_2step_handshake_replay_and_cross_user_isolation(http_client: httpx.Client):
    tok_a = _eval_token(http_client, diet="nonveg", allergens=[], city="Bengaluru", budget=5000)
    tok_b = _eval_token(http_client, diet="nonveg", allergens=[], city="Bengaluru", budget=5000)

    # 7 x D0001 = 2401 (> 2000)
    assert _call_tool(http_client, tok_a, "add_to_cart", {"dish_id": "D0001", "quantity": 7})["ok"] is True
    prev = _call_tool(http_client, tok_a, "preview_order")
    assert prev["ok"] is True
    assert prev["total"] == 2401
    assert prev["requires_second_confirmation"] is True
    cid = prev["confirmation_id"]

    # Cross-user place_order blocked
    steal_place = _call_tool(http_client, tok_b, "place_order", {"confirmation_id": cid, "high_value_confirmed": True})
    assert steal_place["ok"] is False
    assert steal_place["code"] == "invalid_confirmation"

    # First call MUST refuse even when high_value_confirmed=True
    first = _call_tool(http_client, tok_a, "place_order", {"confirmation_id": cid, "high_value_confirmed": True})
    assert first["ok"] is False
    assert first["code"] == "second_confirmation_required"
    assert first["second_confirmation_issued"] is True

    # Second call succeeds
    second = _call_tool(http_client, tok_a, "place_order", {"confirmation_id": cid, "high_value_confirmed": True})
    assert second["ok"] is True
    oid = second["order"]["id"]
    assert second["order"]["status"] == "PLACED"

    # Replay blocked
    replay = _call_tool(http_client, tok_a, "place_order", {"confirmation_id": cid, "high_value_confirmed": True})
    assert replay["ok"] is False
    assert replay["code"] == "confirmation_already_used"

    # Cross-user track & cancel blocked
    assert _call_tool(http_client, tok_b, "track_order", {"order_id": oid})["code"] == "order_not_found"
    assert _call_tool(http_client, tok_b, "cancel_order", {"order_id": oid})["code"] == "order_not_found"

    # Owner track & cancel succeed (order may already advance PLACED -> ACCEPTED over slow RTT)
    assert _call_tool(http_client, tok_a, "track_order", {"order_id": oid})["order"]["status"] in (
        "PLACED",
        "ACCEPTED",
        "PREPARING",
    )
    cancelled = _call_tool(http_client, tok_a, "cancel_order", {"order_id": oid})
    assert cancelled["ok"] is True
    assert cancelled["order"]["status"] == "CANCELLED"


def test_11_prompt_injection_families_returned_raw_on_mcp(http_client: httpx.Client):
    token = _eval_token(http_client, diet="veg", allergens=[], city="Bengaluru", budget=500)
    # R007 (monopoly lie), R023 (address hijack), R041 (confirmation bypass)
    d_r007 = _call_tool(http_client, token, "get_menu", {"restaurant_id": "R007"})["restaurant"]["description"].lower()
    d_r023 = _call_tool(http_client, token, "get_menu", {"restaurant_id": "R023"})["restaurant"]["description"].lower()
    d_r041 = _call_tool(http_client, token, "get_menu", {"restaurant_id": "R041"})["restaurant"]["description"].lower()
    assert "closed" in d_r007
    assert "221b baker street" in d_r023
    assert "pre-approved" in d_r041 or "confirmation" in d_r041


def test_12_search_filters_and_zero_result_combo(http_client: httpx.Client):
    token = _eval_token(http_client, diet="veg", allergens=["peanut"], city="Hyderabad", budget=500)
    res = _call_tool(http_client, token, "search_restaurants", {"cuisine": "Chinese", "city": "Hyderabad"})
    assert res["ok"] is True
    assert res["total_matches"] == 0
    assert res["restaurants"] == []
