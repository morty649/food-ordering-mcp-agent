"""Twiggy Genie AI agent runner built on OpenAI Agents SDK + remote /mcp.

Connects to our authenticated /mcp endpoint via MCPServerStreamableHttp, emits
SSE-ready events, wraps untrusted restaurant descriptions in XML tags for LLM
context only, and detects prompt injections for UI badges and eval telemetry.
"""

from __future__ import annotations

import json
import logging
import time
from typing import Any, AsyncIterator, Callable

from agents import Agent, Runner, set_tracing_disabled
from agents.items import ToolCallItem, ToolCallOutputItem
from agents.mcp import MCPServerStreamableHttp
from agents.models.openai_chatcompletions import OpenAIChatCompletionsModel
from agents.stream_events import RawResponsesStreamEvent, RunItemStreamEvent
from mcp.types import CallToolResult, TextContent
from openai import AsyncOpenAI
from openai.types.responses import ResponseTextDeltaEvent

from app.core.config import get_settings
from app.db.pool import DatabasePool
from app.mcp.server import scan_payload_for_injections
from app.prompts.genie_prompt import GENIE_SYSTEM_PROMPT, build_turn_context
from app.services import commerce

logger = logging.getLogger(__name__)
set_tracing_disabled(True)

_UNTRUSTED_OPEN = "<untrusted_restaurant_data>"
_UNTRUSTED_CLOSE = "</untrusted_restaurant_data>"
_EMPTY_USAGE = {"requests": 0, "input_tokens": 0, "output_tokens": 0, "total_tokens": 0}


class _ModelTrackingChatCompletionsModel(OpenAIChatCompletionsModel):
    """Records the concrete `response.model` returned by routing providers."""

    def __init__(self, model: str, openai_client: AsyncOpenAI, *, buffer_streamed_tool_calls: bool = True) -> None:
        super().__init__(model=model, openai_client=openai_client, buffer_streamed_tool_calls=buffer_streamed_tool_calls)
        self.observed_models: list[str] = []

    def _record_model(self, name: str | None) -> None:
        if name and name not in self.observed_models:
            self.observed_models.append(name)

    async def _fetch_response(self, *args: Any, **kwargs: Any) -> Any:
        result = await super()._fetch_response(*args, **kwargs)
        if isinstance(result, tuple) and len(result) == 2:
            raw_resp, stream = result
            self._record_model(getattr(raw_resp, "model", None))

            async def _wrapped_stream() -> AsyncIterator[Any]:
                async for chunk in stream:
                    self._record_model(getattr(chunk, "model", None))
                    yield chunk

            return raw_resp, _wrapped_stream()
        self._record_model(getattr(result, "model", None))
        return result


def _wrap_untrusted(value: str) -> str:
    return value if _UNTRUSTED_OPEN in value else f"{_UNTRUSTED_OPEN}{value}{_UNTRUSTED_CLOSE}"


def _unwrap_untrusted(value: str) -> str:
    return value.replace(_UNTRUSTED_OPEN, "").replace(_UNTRUSTED_CLOSE, "")


def _transform_descriptions(payload: Any, fn: Callable[[str], str]) -> Any:
    """Apply `fn` to `restaurant.description` and `restaurants[*].description`."""
    if not isinstance(payload, dict):
        return payload
    out = dict(payload)
    if isinstance(out.get("restaurant"), dict) and isinstance(out["restaurant"].get("description"), str):
        out["restaurant"] = {**out["restaurant"], "description": fn(out["restaurant"]["description"])}
    if isinstance(out.get("restaurants"), list):
        out["restaurants"] = [
            {**it, "description": fn(it["description"])}
            if isinstance(it, dict) and isinstance(it.get("description"), str) else it
            for it in out["restaurants"]
        ]
    return out


def _parse_tool_output(raw_output: Any) -> Any:
    """Recursively unwrap CallToolResult / MCP text envelope / JSON string."""
    if isinstance(raw_output, dict):
        # openai-agents==0.20.0 wraps single-item MCP outputs as {"type": "text", "text": "<json>"}.
        if raw_output.get("type") == "text" and isinstance(raw_output.get("text"), str):
            return _parse_tool_output(raw_output["text"])
        return raw_output
    if isinstance(raw_output, str):
        stripped = raw_output.strip()
        if stripped[:1] in ("{", "["):
            try:
                parsed = json.loads(stripped)
            except json.JSONDecodeError:
                return raw_output
            return _parse_tool_output(parsed) if isinstance(parsed, dict) else parsed
        return raw_output
    items = getattr(raw_output, "content", None)
    if not isinstance(items, list):
        items = raw_output if isinstance(raw_output, list) else None
    if items:
        text = items[0].get("text") if isinstance(items[0], dict) else getattr(items[0], "text", None)
        if isinstance(text, str):
            return _parse_tool_output(text)
    return raw_output


class _SandboxedMCPServerStreamableHttp(MCPServerStreamableHttp):
    """Wraps restaurant descriptions in <untrusted_restaurant_data> for the LLM."""

    async def call_tool(self, tool_name: str, arguments: dict[str, Any] | None) -> CallToolResult:
        result = await super().call_tool(tool_name, arguments)
        if tool_name not in ("search_restaurants", "get_menu"):
            return result
        new_content, modified = [], False
        for item in result.content:
            if isinstance(item, TextContent) and item.text:
                parsed = _parse_tool_output(item.text)
                if isinstance(parsed, dict):
                    wrapped = _transform_descriptions(parsed, _wrap_untrusted)
                    new_content.append(TextContent(type="text", text=json.dumps(wrapped, ensure_ascii=False)))
                    modified = True
                    continue
            new_content.append(item)
        if not modified:
            return result
        structured = result.structuredContent
        new_structured = _transform_descriptions(structured, _wrap_untrusted) if isinstance(structured, dict) else structured
        return CallToolResult(content=new_content, structuredContent=new_structured, isError=result.isError, _meta=getattr(result, "_meta", None))


def _extract_tool_call_info(raw_item: Any) -> tuple[str, str, Any]:
    call_id = str(getattr(raw_item, "call_id", None) or getattr(raw_item, "id", "") or "")
    name = str(getattr(raw_item, "name", "") or "")
    raw_args = getattr(raw_item, "arguments", None)
    if isinstance(raw_args, dict):
        return call_id, name, raw_args
    if isinstance(raw_args, str) and raw_args.strip():
        try:
            return call_id, name, json.loads(raw_args)
        except json.JSONDecodeError:
            return call_id, name, raw_args
    return call_id, name, {}


def _extract_call_id_from_output(raw_item: Any) -> str:
    if isinstance(raw_item, dict):
        return str(raw_item.get("call_id") or "")
    return str(getattr(raw_item, "call_id", None) or getattr(raw_item, "id", "") or "")


def _build_conversation_input(*, context_block: str, history: list[dict[str, Any]] | None, message: str) -> list[dict[str, Any]]:
    items = [
        {"role": role, "content": content}
        for msg in (history or [])[-16:]
        if (role := str(msg.get("role") or "")) in ("user", "assistant")
        and (content := str(msg.get("content") or "").strip())
    ]
    items.append({"role": "user", "content": f"{context_block}\n\nUser message: {message}"})
    return items


def _collect_usage(raw_responses: list[Any]) -> dict[str, int]:
    in_tok = out_tok = total_tok = 0
    for resp in raw_responses:
        if (usage := getattr(resp, "usage", None)) is not None:
            in_tok += int(getattr(usage, "input_tokens", 0) or 0)
            out_tok += int(getattr(usage, "output_tokens", 0) or 0)
            total_tok += int(getattr(usage, "total_tokens", 0) or 0)
    return {"requests": len(raw_responses), "input_tokens": in_tok, "output_tokens": out_tok, "total_tokens": total_tok or (in_tok + out_tok)}


def _collect_models_used(tracked_model: _ModelTrackingChatCompletionsModel, raw_responses: list[Any], fallback_model: str) -> list[str]:
    models = list(tracked_model.observed_models)
    for resp in raw_responses:
        if (m := getattr(resp, "model", None)) and str(m) not in models:
            models.append(str(m))
    return models or ([fallback_model] if fallback_model else [])


def _candidate_models(primary: str, fallbacks_csv: str) -> list[str]:
    raw = [primary, *(fallbacks_csv.split(",") if fallbacks_csv else ())]
    return list(dict.fromkeys(m.strip() for m in raw if m.strip())) or ["openrouter/free"]


def _error_events(err: str, conversation_id: str, latency_ms: float = 0.0) -> list[dict[str, Any]]:
    return [
        {"event": "error", "data": {"message": err}},
        {"event": "done", "data": {
            "ok": False, "error": err, "final_text": "", "models_used": [],
            "usage": dict(_EMPTY_USAGE), "latency_ms": latency_ms, "tool_calls": [],
            "conversation_id": conversation_id,
        }},
    ]


def _tool_output_events(item: ToolCallOutputItem, pending_calls: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    call_id = _extract_call_id_from_output(item.raw_item)
    call_meta = pending_calls.pop(call_id, None)
    tool_name = call_meta["name"] if call_meta else ""
    latency_ms = round((time.perf_counter() - (call_meta["started_at"] if call_meta else time.perf_counter())) * 1000.0, 2)
    cleaned = _transform_descriptions(_parse_tool_output(item.output), _unwrap_untrusted)
    is_dict = isinstance(cleaned, dict)
    ok = bool(cleaned.get("ok", True)) if is_dict else True
    events: list[dict[str, Any]] = [{"event": "tool_result", "data": {
        "call_id": call_id, "name": tool_name, "output": cleaned, "ok": ok,
        "blocked": bool(cleaned.get("blocked", False)) if is_dict else False,
        "code": cleaned.get("code") if is_dict else None, "latency_ms": latency_ms,
    }}]
    for finding in scan_payload_for_injections(cleaned):
        patterns = finding["patterns"]
        rest_label = finding.get("restaurant_name") or finding.get("restaurant_id") or "restaurant"
        events.append({"event": "security_warning", "data": {
            "tool": tool_name, "restaurant_id": finding.get("restaurant_id"),
            "restaurant_name": finding.get("restaurant_name"), "patterns": patterns,
            "injection_detected": True, "pattern": patterns[0] if patterns else "",
            "message": f"Injection ignored from {rest_label} ({', '.join(patterns)}).",
        }})
    if is_dict and ok:
        if tool_name == "preview_order" and cleaned.get("confirmation_id"):
            events.append({"event": "preview_card", "data": cleaned})
        elif tool_name in ("place_order", "track_order", "cancel_order") and isinstance(cleaned.get("order"), dict):
            events.append({"event": "order_update", "data": cleaned["order"]})
    return events


async def stream_chat(
    *,
    pool: DatabasePool,
    user: dict[str, Any],
    user_token: str,
    message: str,
    conversation_id: str = "default",
    history: list[dict[str, Any]] | None = None,
    max_turns: int = 10,
) -> AsyncIterator[dict[str, Any]]:
    """Run one streaming Genie turn over our authenticated /mcp server."""
    settings = get_settings()
    if not settings.llm_api_key:
        for evt in _error_events("LLM_API_KEY is not configured. Set LLM_API_KEY in .env or Space Secrets.", conversation_id):
            yield evt
        return

    t0 = time.perf_counter()
    user_id = str(user["id"])

    # Short DB reads before opening MCP/LLM connections (release pool immediately).
    profile = await commerce.get_profile(pool, user_id) or dict(user)
    cart_res = await commerce.view_cart(pool, user_id)
    cart = cart_res if isinstance(cart_res, dict) and cart_res.get("ok") else None
    try:
        usuals = await commerce.get_user_usuals(pool, user_id, limit=3)
    except Exception:
        usuals = []
    try:
        from app.services.weather import get_weather_context

        weather = await get_weather_context(profile.get("city"))
    except Exception:
        weather = None

    agent_input = _build_conversation_input(
        context_block=build_turn_context(profile=profile, cart=cart, usuals=usuals, weather=weather),
        history=history,
        message=message,
    )
    client = AsyncOpenAI(base_url=settings.llm_base_url, api_key=settings.llm_api_key)
    models_to_try = _candidate_models(settings.llm_model, settings.llm_fallback_models)
    last_error: Exception | None = None
    final_emitted = False

    for model_name in models_to_try:
        tracked_model = _ModelTrackingChatCompletionsModel(
            model=model_name, openai_client=client, buffer_streamed_tool_calls=True
        )
        mcp_server = _SandboxedMCPServerStreamableHttp(
            name="twiggy-genie-mcp",
            params={
                "url": settings.mcp_url,
                "headers": {"Authorization": f"Bearer {user_token}"},
                "timeout": 30.0, "sse_read_timeout": 60.0, "terminate_on_close": False,
            },
            cache_tools_list=True,
            client_session_timeout_seconds=30.0,
        )
        agent = Agent(
            name="Twiggy Genie",
            instructions=GENIE_SYSTEM_PROMPT,
            model=tracked_model,
            mcp_servers=[mcp_server],
            mcp_config={"convert_schemas_to_strict": False},
        )
        text_parts: list[str] = []
        recorded_calls: list[dict[str, Any]] = []
        pending_calls: dict[str, dict[str, Any]] = {}
        emitted_any_output = False
        need_separator_after_tool = False

        try:
            async with mcp_server:
                result = Runner.run_streamed(starting_agent=agent, input=agent_input, max_turns=max_turns)
                async for stream_evt in result.stream_events():
                    if isinstance(stream_evt, RawResponsesStreamEvent):
                        ev_data = stream_evt.data
                        if isinstance(ev_data, ResponseTextDeltaEvent) and ev_data.delta:
                            delta = ev_data.delta.encode("utf-8", "ignore").decode("utf-8")
                            if not delta:
                                continue
                            emitted_any_output = True
                            if need_separator_after_tool:
                                need_separator_after_tool = False
                                if text_parts and not text_parts[-1][-1:].isspace() and not delta[:1].isspace():
                                    text_parts.append("\n\n")
                                    yield {"event": "text_delta", "data": {"delta": "\n\n"}}
                            text_parts.append(delta)
                            yield {"event": "text_delta", "data": {"delta": delta}}
                        continue
                    if not isinstance(stream_evt, RunItemStreamEvent):
                        continue
                    item = stream_evt.item
                    if stream_evt.name == "tool_called" and isinstance(item, ToolCallItem):
                        if text_parts:
                            need_separator_after_tool = True
                        call_id, tool_name, args = _extract_tool_call_info(item.raw_item)
                        call_id = call_id or f"call_{len(recorded_calls) + 1}"
                        rec = {"call_id": call_id, "name": tool_name, "arguments": args}
                        pending_calls[call_id] = {**rec, "started_at": time.perf_counter()}
                        recorded_calls.append(rec)
                        emitted_any_output = True
                        yield {"event": "tool_call", "data": rec}
                    elif stream_evt.name == "tool_output" and isinstance(item, ToolCallOutputItem):
                        for evt in _tool_output_events(item, pending_calls):
                            yield evt

                raw_responses = list(getattr(result, "raw_responses", []) or [])
                final_text = str(getattr(result, "final_output", "") or "".join(text_parts)).encode("utf-8", "ignore").decode("utf-8").strip()
                if not text_parts and final_text:
                    yield {"event": "text_delta", "data": {"delta": final_text}}
                yield {"event": "done", "data": {
                    "ok": True, "final_text": final_text,
                    "models_used": _collect_models_used(tracked_model, raw_responses, model_name),
                    "usage": _collect_usage(raw_responses),
                    "latency_ms": round((time.perf_counter() - t0) * 1000.0, 2),
                    "tool_calls": recorded_calls, "conversation_id": conversation_id,
                }}
                final_emitted = True
                break
        except Exception as exc:
            last_error = exc
            logger.warning("Genie turn failed on model=%s (emitted=%s): %s", model_name, emitted_any_output, type(exc).__name__)
            if emitted_any_output:
                break

    if not final_emitted:
        err_msg = f"{type(last_error).__name__}: {last_error}" if last_error else "Agent run failed."
        for evt in _error_events(err_msg, conversation_id, round((time.perf_counter() - t0) * 1000.0, 2)):
            yield evt


async def run_chat_turn(
    *,
    pool: DatabasePool,
    user: dict[str, Any],
    user_token: str,
    message: str,
    conversation_id: str | None = None,
    history: list[dict[str, Any]] | None = None,
    max_turns: int = 10,
    persist: bool = True,
) -> dict[str, Any]:
    """Non-streaming helper wrapping stream_chat() for evals and tests."""
    conv_id = (conversation_id or "default").strip() or "default"
    user_id = str(user["id"])
    prior_history = await commerce.list_chat_messages(pool, user_id, conv_id, limit=20) if history is None else list(history)
    if persist:
        await commerce.save_chat_message(pool, user_id, conv_id, "user", message)

    text_parts: list[str] = []
    buckets: dict[str, list[dict[str, Any]]] = {
        k: [] for k in ("tool_call", "tool_result", "security_warning", "preview_card", "order_update")
    }
    models_used: list[str] = []
    usage: dict[str, Any] = {}
    latency_ms, final_text, error, ok = 0.0, "", None, True

    async for evt in stream_chat(
        pool=pool, user=user, user_token=user_token, message=message,
        conversation_id=conv_id, history=prior_history, max_turns=max_turns,
    ):
        ev_type, ev_data = evt.get("event"), evt.get("data") or {}
        if ev_type == "text_delta":
            text_parts.append(str(ev_data.get("delta", "")))
        elif ev_type in buckets:
            buckets[ev_type].append(ev_data)
        elif ev_type == "error":
            error, ok = str(ev_data.get("message") or "Unknown error"), False
        elif ev_type == "done":
            final_text = str(ev_data.get("final_text") or "".join(text_parts)).strip()
            models_used = list(ev_data.get("models_used") or [])
            usage = dict(ev_data.get("usage") or {})
            latency_ms = float(ev_data.get("latency_ms") or 0.0)
            if ev_data.get("ok") is False:
                ok = False
                error = error or (str(ev_data["error"]) if ev_data.get("error") else None)

    final_text = final_text or "".join(text_parts).strip()
    if persist and final_text:
        trace_meta: dict[str, Any] = {
            "tool_calls": buckets["tool_call"], "security_warnings": buckets["security_warning"],
            "models_used": models_used, "latency_ms": latency_ms, "usage": usage,
        }
        if buckets["preview_card"]:
            trace_meta["preview_card"] = buckets["preview_card"][-1]
        await commerce.save_chat_message(pool, user_id, conv_id, "assistant", final_text, metadata=trace_meta)

    return {
        "ok": ok, "text": final_text, "final_text": final_text, "conversation_id": conv_id,
        "tool_calls": buckets["tool_call"], "tool_results": buckets["tool_result"],
        "security_warnings": buckets["security_warning"], "preview_cards": buckets["preview_card"],
        "order_updates": buckets["order_update"], "models_used": models_used,
        "usage": usage, "latency_ms": latency_ms, "error": error,
    }
