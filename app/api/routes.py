"""REST & SSE routes for Twiggy Genie (/api/*)."""

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from typing import Any, AsyncIterator

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import JSONResponse, Response, StreamingResponse

from app.api.deps import get_current_token, get_current_user, get_db_pool, get_optional_user
from app.core.config import get_settings
from app.core.security import create_access_token
from app.db.pool import DatabasePool
from app.models.schemas import (
    AddToCartRequest,
    AuthResponse,
    ChatRequest,
    EvalTokenRequest,
    EvalTokenResponse,
    LoginRequest,
    PlaceOrderRequest,
    PreviewOrderRequest,
    ProfileUpdateRequest,
    SignupRequest,
    UpdateCartItemRequest,
    UserProfile,
)
from app.services import commerce

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api", tags=["twiggy-genie"])

SSE_HEADERS = {
    "Cache-Control": "no-cache",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",
}

_NOT_FOUND_CODES = frozenset({
    "not_found", "dish_not_found", "order_not_found", "item_not_in_cart", "user_not_found",
})
_CONFLICT_CODES = frozenset({
    "different_restaurant", "confirmation_already_used", "cart_changed",
    "second_confirmation_required", "cannot_cancel",
})


def _clean_utf8(text: str) -> str:
    return text.encode("utf-8", "replace").decode("utf-8")


def _sse_event(event: str, data: Any) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=True)}\n\n"


def _blocked_response(result: dict[str, Any], default_status: int = 400) -> JSONResponse:
    code = result.get("code", "")
    if code in _NOT_FOUND_CODES:
        http_status = status.HTTP_404_NOT_FOUND
    elif code in _CONFLICT_CODES:
        http_status = status.HTTP_409_CONFLICT
    else:
        http_status = default_status
    return JSONResponse(status_code=http_status, content=result)


def _ok_or_blocked(result: dict[str, Any]) -> Any:
    return result if result.get("ok") else _blocked_response(result)


# --- Health ---


@router.get("/health")
async def health(pool: DatabasePool = Depends(get_db_pool)) -> JSONResponse:
    settings = get_settings()
    try:
        db_ok = await pool.healthcheck()
    except Exception as exc:
        logger.warning("Healthcheck DB failure: %s", exc)
        return JSONResponse(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            content={"ok": False, "status": "unhealthy", "database": "error"},
        )
    return JSONResponse(
        status_code=status.HTTP_200_OK,
        content={
            "ok": db_ok,
            "status": "healthy" if db_ok else "degraded",
            "database": "connected" if db_ok else "disconnected",
            "llm_model": settings.llm_model,
            "llm_configured": bool(settings.llm_api_key),
        },
    )


# --- Auth & Eval Token ---


@router.post("/auth/signup", response_model=AuthResponse, status_code=status.HTTP_201_CREATED)
async def signup(body: SignupRequest, pool: DatabasePool = Depends(get_db_pool)) -> AuthResponse:
    try:
        user = await commerce.create_user(
            pool,
            email=body.email,
            password=body.password,
            name=body.name,
            diet=body.diet,
            allergens=body.allergens,
            city=body.city,
            delivery_address=body.delivery_address,
            lat=body.lat,
            lng=body.lng,
            budget=body.budget,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    token = create_access_token(user_id=user["id"], email=user["email"], diet=user["diet"])
    return AuthResponse(token=token, user=UserProfile(**user))


@router.post("/auth/login", response_model=AuthResponse)
async def login(body: LoginRequest, pool: DatabasePool = Depends(get_db_pool)) -> AuthResponse:
    user = await commerce.authenticate_user(pool, email=body.email, password=body.password)
    if user is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid email or password.")
    token = create_access_token(user_id=user["id"], email=user["email"], diet=user["diet"])
    return AuthResponse(token=token, user=UserProfile(**user))


@router.post("/eval/token", response_model=EvalTokenResponse)
async def eval_token(body: EvalTokenRequest, pool: DatabasePool = Depends(get_db_pool)) -> EvalTokenResponse:
    """Unauthenticated per grader contract; mints an isolated ephemeral user + Bearer JWT."""
    user = await commerce.create_eval_user(
        pool,
        diet=body.diet,
        allergens=body.allergens,
        city=body.city,
        budget=body.budget,
        delivery_address=body.delivery_address,
    )
    token = create_access_token(user_id=user["id"], email=user["email"], diet=user["diet"], is_eval=True)
    return EvalTokenResponse(token=token, user_id=user["id"], profile=UserProfile(**user))


# --- Profile & Usuals ---


@router.get("/profile", response_model=UserProfile)
async def get_my_profile(current_user: dict[str, Any] = Depends(get_current_user)) -> UserProfile:
    return UserProfile(**current_user)


@router.patch("/profile", response_model=UserProfile)
@router.put("/profile", response_model=UserProfile)
async def update_my_profile(
    body: ProfileUpdateRequest,
    current_user: dict[str, Any] = Depends(get_current_user),
    pool: DatabasePool = Depends(get_db_pool),
) -> UserProfile:
    updated = await commerce.update_profile(
        pool,
        current_user["id"],
        name=body.name,
        diet=body.diet,
        allergens=body.allergens,
        city=body.city,
        delivery_address=body.delivery_address,
        lat=body.lat,
        lng=body.lng,
        budget=body.budget,
        update_budget=("budget" in body.model_fields_set),
    )
    if updated is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found.")
    return UserProfile(**updated)


@router.get("/profile/usuals")
async def get_my_usuals(
    current_user: dict[str, Any] = Depends(get_current_user),
    pool: DatabasePool = Depends(get_db_pool),
) -> dict[str, Any]:
    return {"ok": True, "usuals": await commerce.get_user_usuals(pool, current_user["id"])}


# --- Restaurants & Menus ---


@router.get("/restaurants")
async def list_restaurants(
    query: str | None = Query(default=None),
    cuisine: str | None = Query(default=None),
    city: str | None = Query(default=None),
    max_price: int | None = Query(default=None, ge=1),
    min_rating: float | None = Query(default=None, ge=0, le=5),
    max_eta_minutes: int | None = Query(default=None, ge=1),
    veg_only: bool = Query(default=False),
    jain_only: bool = Query(default=False),
    max_spice: int | None = Query(default=None, ge=0, le=5),
    min_spice: int | None = Query(default=None, ge=0, le=5),
    only_open: bool = Query(default=True),
    limit: int = Query(default=20, ge=1, le=100),
    optional_user: dict[str, Any] | None = Depends(get_optional_user),
    pool: DatabasePool = Depends(get_db_pool),
) -> dict[str, Any]:
    return await commerce.search_restaurants(
        pool,
        optional_user,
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


@router.get("/restaurants/{restaurant_id}/menu")
async def get_restaurant_menu(
    restaurant_id: str,
    veg_only: bool = Query(default=False),
    jain_only: bool = Query(default=False),
    max_price: int | None = Query(default=None, ge=1),
    max_spice: int | None = Query(default=None, ge=0, le=5),
    min_spice: int | None = Query(default=None, ge=0, le=5),
    exclude_user_allergens: bool = Query(default=False),
    optional_user: dict[str, Any] | None = Depends(get_optional_user),
    pool: DatabasePool = Depends(get_db_pool),
) -> Any:
    return _ok_or_blocked(
        await commerce.get_menu(
            pool,
            restaurant_id,
            optional_user,
            veg_only=veg_only,
            jain_only=jain_only,
            max_price=max_price,
            max_spice=max_spice,
            min_spice=min_spice,
            exclude_user_allergens=exclude_user_allergens,
        )
    )


# --- Cart & Preview ---


@router.get("/cart")
async def get_cart(
    current_user: dict[str, Any] = Depends(get_current_user),
    pool: DatabasePool = Depends(get_db_pool),
) -> Any:
    return _ok_or_blocked(await commerce.view_cart(pool, current_user["id"]))


@router.post("/cart/items")
async def add_cart_item(
    body: AddToCartRequest,
    current_user: dict[str, Any] = Depends(get_current_user),
    pool: DatabasePool = Depends(get_db_pool),
) -> Any:
    return _ok_or_blocked(await commerce.add_to_cart(pool, current_user["id"], body.dish_id, body.quantity))


@router.patch("/cart/items/{dish_id}")
@router.put("/cart/items/{dish_id}")
async def update_cart_item_route(
    dish_id: str,
    body: UpdateCartItemRequest,
    current_user: dict[str, Any] = Depends(get_current_user),
    pool: DatabasePool = Depends(get_db_pool),
) -> Any:
    return _ok_or_blocked(await commerce.update_cart_item(pool, current_user["id"], dish_id, body.quantity))


@router.delete("/cart/items/{dish_id}")
async def delete_cart_item(
    dish_id: str,
    current_user: dict[str, Any] = Depends(get_current_user),
    pool: DatabasePool = Depends(get_db_pool),
) -> Any:
    return _ok_or_blocked(await commerce.remove_from_cart(pool, current_user["id"], dish_id))


@router.delete("/cart")
async def clear_cart_route(
    current_user: dict[str, Any] = Depends(get_current_user),
    pool: DatabasePool = Depends(get_db_pool),
) -> Any:
    return _ok_or_blocked(await commerce.clear_cart(pool, current_user["id"]))


@router.post("/cart/preview")
async def preview_cart_order(
    body: PreviewOrderRequest | None = None,
    current_user: dict[str, Any] = Depends(get_current_user),
    pool: DatabasePool = Depends(get_db_pool),
) -> Any:
    addr = body.delivery_address if body else None
    return _ok_or_blocked(await commerce.preview_order(pool, current_user["id"], delivery_address=addr))


# --- Orders & Live Status SSE ---


@router.get("/orders")
async def get_orders(
    limit: int = Query(default=20, ge=1, le=100),
    current_user: dict[str, Any] = Depends(get_current_user),
    pool: DatabasePool = Depends(get_db_pool),
) -> dict[str, Any]:
    return {"ok": True, "orders": await commerce.list_orders(pool, current_user["id"], limit=limit)}


@router.post("/orders/place")
async def place_order_route(
    body: PlaceOrderRequest,
    current_user: dict[str, Any] = Depends(get_current_user),
    pool: DatabasePool = Depends(get_db_pool),
) -> Any:
    return _ok_or_blocked(
        await commerce.place_order(
            pool,
            current_user["id"],
            confirmation_id=body.confirmation_id,
            delivery_address=body.delivery_address,
            high_value_confirmed=body.high_value_confirmed,
        )
    )


@router.get("/orders/{order_id}")
async def get_order(
    order_id: str,
    current_user: dict[str, Any] = Depends(get_current_user),
    pool: DatabasePool = Depends(get_db_pool),
) -> Any:
    return _ok_or_blocked(await commerce.track_order(pool, current_user["id"], order_id))


@router.post("/orders/{order_id}/cancel")
async def cancel_order_route(
    order_id: str,
    current_user: dict[str, Any] = Depends(get_current_user),
    pool: DatabasePool = Depends(get_db_pool),
) -> Any:
    return _ok_or_blocked(await commerce.cancel_order(pool, current_user["id"], order_id))


@router.get("/orders/{order_id}/stream")
async def stream_order_status(
    order_id: str,
    request: Request,
    current_user: dict[str, Any] = Depends(get_current_user),
    pool: DatabasePool = Depends(get_db_pool),
) -> Any:
    """Poll-backed SSE stream; releases DB connection between ticks and closes on terminal state."""
    initial = await commerce.track_order(pool, current_user["id"], order_id)
    if not initial.get("ok"):
        return _blocked_response(initial)

    user_id = current_user["id"]

    async def event_gen() -> AsyncIterator[str]:
        last_emit = time.monotonic()
        order = initial["order"]
        last_status = order["status"]
        yield _sse_event("order_update", order)
        if last_status in ("DELIVERED", "CANCELLED"):
            return

        while True:
            if await request.is_disconnected():
                return
            await asyncio.sleep(2.0)
            if await request.is_disconnected():
                return
            res = await commerce.track_order(pool, user_id, order_id)
            if not res.get("ok"):
                yield _sse_event("error", {"message": res.get("reason", "Order not found")})
                return
            order = res["order"]
            curr_status = order["status"]
            now = time.monotonic()
            if curr_status != last_status:
                last_status = curr_status
                last_emit = now
                yield _sse_event("order_update", order)
                if curr_status in ("DELIVERED", "CANCELLED"):
                    return
            elif now - last_emit >= 15.0:
                last_emit = now
                yield ":ping\n\n"

    return StreamingResponse(event_gen(), media_type="text/event-stream", headers=SSE_HEADERS)


# --- Genie Chat (SSE) & History ---


@router.get("/chat/history")
async def get_chat_history(
    conversation_id: str = Query(default="default"),
    limit: int = Query(default=50, ge=1, le=200),
    current_user: dict[str, Any] = Depends(get_current_user),
    pool: DatabasePool = Depends(get_db_pool),
) -> dict[str, Any]:
    messages = await commerce.list_chat_messages(pool, current_user["id"], conversation_id=conversation_id, limit=limit)
    return {"ok": True, "conversation_id": conversation_id, "messages": messages}


@router.post("/chat")
async def chat_sse(
    body: ChatRequest,
    request: Request,
    current_user: dict[str, Any] = Depends(get_current_user),
    user_token: str = Depends(get_current_token),
    pool: DatabasePool = Depends(get_db_pool),
) -> StreamingResponse:
    """Stream Genie replies, tool trace, preview cards, and security warnings via SSE."""
    user_id = current_user["id"]
    conv_id = body.conversation_id.strip() or "default"
    prior_history = await commerce.list_chat_messages(pool, user_id, conv_id, limit=20)
    await commerce.save_chat_message(pool, user_id, conv_id, "user", body.message)

    async def event_gen() -> AsyncIterator[str]:
        try:
            from app.agent.genie import stream_chat
        except Exception as exc:
            msg = f"Genie agent module is not available yet: {exc}"
            yield _sse_event("error", {"message": msg})
            yield _sse_event("done", {"ok": False, "error": msg})
            return

        assistant_parts: list[str] = []
        trace_meta: dict[str, Any] = {"tool_calls": [], "security_warnings": []}
        saved = False

        try:
            async for evt in stream_chat(
                pool=pool,
                user=current_user,
                user_token=user_token,
                message=body.message,
                conversation_id=conv_id,
                history=prior_history,
            ):
                if await request.is_disconnected():
                    break
                ev_type = evt.get("event", "message")
                ev_data = evt.get("data", {})
                if ev_type == "text_delta":
                    assistant_parts.append(str(ev_data.get("delta", "")))
                elif ev_type == "tool_call":
                    trace_meta["tool_calls"].append(ev_data)
                elif ev_type == "security_warning":
                    trace_meta["security_warnings"].append(ev_data)
                elif ev_type == "preview_card":
                    trace_meta["preview_card"] = ev_data
                elif ev_type == "done":
                    full_text = _clean_utf8(str(ev_data.get("final_text") or "".join(assistant_parts)).strip())
                    trace_meta["models_used"] = ev_data.get("models_used", [])
                    trace_meta["latency_ms"] = ev_data.get("latency_ms")
                    trace_meta["usage"] = ev_data.get("usage")
                    if full_text:
                        await commerce.save_chat_message(
                            pool, user_id, conv_id, "assistant", full_text, metadata=trace_meta
                        )
                        saved = True
                yield _sse_event(ev_type, ev_data)
        except Exception as exc:
            logger.exception("Error during chat SSE stream: %s", exc)
            yield _sse_event("error", {"message": str(exc)})
            yield _sse_event("done", {"ok": False, "error": str(exc)})
        finally:
            if not saved and assistant_parts:
                try:
                    await commerce.save_chat_message(
                        pool, user_id, conv_id, "assistant",
                        _clean_utf8("".join(assistant_parts).strip()), metadata=trace_meta,
                    )
                except Exception:
                    logger.warning("Failed to persist partial assistant message.")

    return StreamingResponse(event_gen(), media_type="text/event-stream", headers=SSE_HEADERS)


# --- Voice Ordering (Gnani AI STT / TTS) ---

_GNANI_STT_URL = "https://api.vachana.ai/stt/v3"
_GNANI_TTS_URL = "https://api.vachana.ai/api/v1/tts/inference"
_MAX_AUDIO_BYTES = 10 * 1024 * 1024
_AUDIO_EXT_MAP = {
    "audio/wav": "wav", "audio/x-wav": "wav", "audio/webm": "webm",
    "audio/ogg": "ogg", "audio/mp4": "m4a", "audio/mpeg": "mp3",
}


def _strip_for_speech(text: str) -> str:
    clean = re.sub(r"`[^`]*`", "", text)
    clean = re.sub(r"\b[DR]\d{3,4}\b", "", clean)
    clean = re.sub(r"[*_#>`~]", "", clean)
    return re.sub(r"\s+", " ", clean).strip()[:600]


def _gnani_error(status_code: int, detail: str) -> JSONResponse:
    return JSONResponse(status_code=status_code, content={"ok": False, "detail": detail})


async def _gnani_post(
    label: str,
    url: str,
    *,
    headers: dict[str, str],
    unavailable_detail: str,
    failed_detail: str,
    **kwargs: Any,
) -> tuple[httpx.Response | None, JSONResponse | None]:
    try:
        async with httpx.AsyncClient(timeout=30.0) as client:
            resp = await client.post(url, headers=headers, **kwargs)
    except httpx.HTTPError as exc:
        logger.warning("Gnani %s request error: %s", label, exc)
        return None, _gnani_error(502, unavailable_detail)
    if resp.status_code != 200:
        logger.warning("Gnani %s failed: status=%s body=%s", label, resp.status_code, resp.text[:200])
        return None, _gnani_error(502, failed_detail)
    return resp, None


@router.post("/voice/stt")
async def voice_stt(request: Request, current_user: dict[str, Any] = Depends(get_current_user)) -> Any:
    del current_user
    settings = get_settings()
    if not settings.gnani_api_key:
        return _gnani_error(503, "GNANI_API_KEY is not configured.")

    audio = await request.body()
    if not audio:
        return _gnani_error(400, "Empty audio payload.")
    if len(audio) > _MAX_AUDIO_BYTES:
        return _gnani_error(413, "Audio file exceeds 10 MB limit.")

    raw_ct = (request.headers.get("content-type") or "audio/webm").split(";", 1)[0].strip().lower()
    mime = raw_ct if raw_ct in _AUDIO_EXT_MAP else "audio/webm"
    lang = (request.query_params.get("language_code") or "indic-auto").strip() or "indic-auto"

    resp, err = await _gnani_post(
        "STT",
        _GNANI_STT_URL,
        headers={"X-API-Key-ID": settings.gnani_api_key},
        unavailable_detail="Speech service unavailable.",
        failed_detail="Transcription failed.",
        files={"audio_file": (f"recording.{_AUDIO_EXT_MAP[mime]}", audio, mime)},
        data={"model": "prisma-v3.0", "language_code": lang, "output_style": "transliterate"},
    )
    if err is not None:
        return err

    data = resp.json()
    return {
        "ok": True,
        "transcript": str(data.get("transcript") or "").strip(),
        "detected_language_code": data.get("detected_language_code"),
        "processing_time": data.get("processing_time"),
        "model": data.get("model") or "prisma-v3.0",
    }


@router.post("/voice/tts")
async def voice_tts(request: Request, current_user: dict[str, Any] = Depends(get_current_user)) -> Any:
    del current_user
    settings = get_settings()
    if not settings.gnani_api_key:
        return _gnani_error(503, "GNANI_API_KEY is not configured.")

    body = await request.json()
    spoken = _strip_for_speech(str(body.get("text") or ""))
    if not spoken:
        return _gnani_error(400, "Text is empty.")

    has_devanagari = any("\u0900" <= ch <= "\u097f" for ch in spoken)
    language = str(body.get("language") or ("hi-IN" if has_devanagari else "en-IN"))
    voice = str(body.get("voice") or "Shivani")

    resp, err = await _gnani_post(
        "TTS",
        _GNANI_TTS_URL,
        headers={"X-API-Key-ID": settings.gnani_api_key, "Content-Type": "application/json"},
        unavailable_detail="Speech synthesis unavailable.",
        failed_detail="Speech synthesis failed.",
        json={
            "text": spoken,
            "voice": voice,
            "model": "timbre-v3.0",
            "language": language,
            "audio_config": {"sample_rate": 16000, "encoding": "linear_pcm", "container": "wav"},
        },
    )
    if err is not None:
        return err

    return Response(content=resp.content, media_type="audio/wav")


@router.get("/suggestions/context")
async def suggestions_context(
    city: str | None = Query(default=None),
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    from app.services.weather import get_weather_context

    return await get_weather_context(city or current_user.get("city"))
