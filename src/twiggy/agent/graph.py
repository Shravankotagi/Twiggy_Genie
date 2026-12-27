from __future__ import annotations

import asyncio
import json
import re
import uuid
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from typing import Protocol, TypedDict, cast

import httpx
import httpx2
from google import genai
from google.genai import types
from langgraph.graph import END, START, StateGraph
from mcp.client.session import ClientSession
from mcp.client.streamable_http import streamable_http_client
from mcp.types import TextContent, Tool
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from twiggy.agent.confirmation_gate import (
    ConfirmAction,
    ConfirmationGateDecision,
    ConfirmationGateState,
    evaluate_confirmation_gate,
)
from twiggy.agent.prompt import build_genie_system_prompt
from twiggy.contracts.auth_profile import ProfileResponse
from twiggy.contracts.commerce import CartView
from twiggy.domain.cache_service import (
    CachedAnswerPayload,
    CachedDishPlanPayload,
    build_cache_key,
    delete_cached_entry,
    extract_cacheable_entry_from_turn,
    get_cached_entry,
    is_cacheable_query,
    upsert_cached_entry,
)
from twiggy.domain.errors import DomainError


@dataclass(frozen=True, slots=True)
class ModelFunctionCall:
    call_id: str
    name: str
    args: dict[str, object]


@dataclass(frozen=True, slots=True)
class ModelStepResponse:
    text: str
    function_calls: list[ModelFunctionCall]
    input_tokens: int
    output_tokens: int
    raw_content: types.Content | None = None
    retry_sleep_seconds: float = 0.0


class ModelCaller(Protocol):
    async def generate(
        self,
        *,
        model: str,
        system_instruction: str,
        contents: list[types.Content],
        tool_declarations: list[types.FunctionDeclaration],
    ) -> ModelStepResponse: ...


class GoogleGenaiCaller:
    """Official google-genai async model caller."""

    def __init__(self, api_key: str) -> None:
        self._client = genai.Client(api_key=api_key)

    async def generate(
        self,
        *,
        model: str,
        system_instruction: str,
        contents: list[types.Content],
        tool_declarations: list[types.FunctionDeclaration],
    ) -> ModelStepResponse:
        tools_arg = (
            [types.Tool(function_declarations=tool_declarations)] if tool_declarations else None
        )
        config = types.GenerateContentConfig(
            system_instruction=system_instruction,
            tools=tools_arg,
            temperature=0.1,
        )
        response = None
        slept_s = 0.0
        for attempt in range(4):
            try:
                response = await asyncio.wait_for(
                    self._client.aio.models.generate_content(
                        model=model,
                        contents=cast(list[types.Content | str], contents),
                        config=config,
                    ),
                    timeout=45.0,
                )
                break
            except Exception as err:
                msg = f"{type(err).__name__}: {err}".lower()
                if "per day" in msg or "daily" in msg or re.search(r"retry in \d+h", msg):
                    raise
                if attempt < 3 and any(
                    tok in msg
                    for tok in ("429", "quota exceeded", "rate limit", "resource_exhausted")
                ):
                    match = re.search(r"retry in ([0-9]+(?:\.[0-9]+)?)s", msg)
                    wait_s = (float(match.group(1)) + 2.0) if match else (15.0 * (attempt + 1))
                    if wait_s > 90.0:
                        raise
                    await asyncio.sleep(wait_s)
                    slept_s += wait_s
                    continue
                if attempt < 2 and any(
                    tok in msg
                    for tok in (
                        "503",
                        "unavailable",
                        "high demand",
                        "timeout",
                        "connection",
                        "reset",
                    )
                ):
                    await asyncio.sleep(2.0)
                    slept_s += 2.0
                    continue
                raise
        assert response is not None
        calls: list[ModelFunctionCall] = []
        for fc in response.function_calls or []:
            raw_args = dict(fc.args) if fc.args else {}
            calls.append(
                ModelFunctionCall(
                    call_id=fc.id or str(uuid.uuid4()),
                    name=str(fc.name),
                    args=cast(dict[str, object], raw_args),
                )
            )
        usage = response.usage_metadata
        in_tok = int(usage.prompt_token_count or 0) if usage is not None else 0
        out_tok = int(usage.candidates_token_count or 0) if usage is not None else 0
        raw_content = response.candidates[0].content if response.candidates else None
        return ModelStepResponse(
            text=(response.text or ""),
            function_calls=calls,
            input_tokens=in_tok,
            output_tokens=out_tok,
            raw_content=raw_content,
            retry_sleep_seconds=slept_s,
        )


def _parse_reset_seconds(raw_val: str | None) -> float | None:
    if not raw_val:
        return None
    val = raw_val.strip().lower()
    if re.fullmatch(r"[0-9]+(?:\.[0-9]+)?", val):
        return float(val)
    match = re.fullmatch(r"(?:(\d+)m)?([0-9]+(?:\.[0-9]+)?)s", val)
    if match:
        mins = float(match.group(1) or 0)
        secs = float(match.group(2))
        return mins * 60.0 + secs
    return None


def _contents_to_openai_messages(
    system_instruction: str, contents: list[types.Content]
) -> list[dict[str, object]]:
    messages: list[dict[str, object]] = [{"role": "system", "content": system_instruction}]
    for content in contents:
        parts = content.parts or []
        fn_responses = [p.function_response for p in parts if p.function_response is not None]
        if fn_responses:
            for idx, fr in enumerate(fn_responses):
                messages.append(
                    {
                        "role": "tool",
                        "tool_call_id": fr.id or f"call_{idx}",
                        "content": json.dumps(fr.response or {}),
                    }
                )
            continue

        text_chunks = [p.text for p in parts if p.text]
        fn_calls = [p.function_call for p in parts if p.function_call is not None]
        if content.role == "model":
            msg: dict[str, object] = {
                "role": "assistant",
                "content": ("\n".join(text_chunks) if text_chunks else None),
            }
            if fn_calls:
                msg["tool_calls"] = [
                    {
                        "id": fc.id or f"call_{idx}",
                        "type": "function",
                        "function": {
                            "name": str(fc.name or ""),
                            "arguments": json.dumps(dict(fc.args or {})),
                        },
                    }
                    for idx, fc in enumerate(fn_calls)
                ]
            messages.append(msg)
        else:
            joined = "\n".join(text_chunks).strip()
            if joined:
                messages.append({"role": "user", "content": joined})
    return messages


def _declarations_to_openai_tools(
    tool_declarations: list[types.FunctionDeclaration],
) -> list[dict[str, object]]:
    return [
        {
            "type": "function",
            "function": {
                "name": decl.name,
                "description": decl.description or "",
                "parameters": dict(
                    decl.parameters_json_schema or {"type": "object", "properties": {}}
                ),
            },
        }
        for decl in tool_declarations
    ]


_GROQ_FALLBACK_MODELS: tuple[str, ...] = ("qwen/qwen3.8-27b", "openai/gpt-oss-20b")


class GroqCaller:
    """Async Groq OpenAI-compatible Chat Completions caller supporting native tool calling."""

    def __init__(
        self,
        api_key: str,
        *,
        extra_api_keys: Sequence[str] = (),
        base_url: str = "https://api.groq.com/openai/v1",
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        keys: list[str] = []
        for raw in (api_key, *extra_api_keys):
            k = raw.strip()
            if k and k not in keys:
                keys.append(k)
        self._api_keys = keys
        self._key_idx = 0
        self._endpoint = f"{base_url.rstrip('/')}/chat/completions"
        self._http_client = http_client

    def advance_key(self) -> None:
        """Rotate to the next configured Groq API key (round-robin load balancing)."""
        if len(self._api_keys) > 1:
            self._key_idx = (self._key_idx + 1) % len(self._api_keys)

    async def _post_completion(self, payload: dict[str, object]) -> httpx.Response:
        active_key = self._api_keys[self._key_idx]
        headers = {
            "Authorization": f"Bearer {active_key}",
            "Content-Type": "application/json",
        }
        if self._http_client is not None:
            return await self._http_client.post(
                self._endpoint, headers=headers, json=payload, timeout=45.0
            )
        async with httpx.AsyncClient(timeout=45.0) as client:
            return await client.post(self._endpoint, headers=headers, json=payload)

    async def generate(
        self,
        *,
        model: str,
        system_instruction: str,
        contents: list[types.Content],
        tool_declarations: list[types.FunctionDeclaration],
    ) -> ModelStepResponse:
        payload: dict[str, object] = {
            "model": model,
            "messages": _contents_to_openai_messages(system_instruction, contents),
            "temperature": 0.1,
        }
        if tool_declarations:
            payload["tools"] = _declarations_to_openai_tools(tool_declarations)
            payload["tool_choice"] = "auto"

        resp: httpx.Response | None = None
        retried_tool_validation = False
        keys_tried_this_step = 1
        tried_models: set[str] = {model}
        slept_s = 0.0
        max_attempts = max(6, len(self._api_keys) + 5)
        for attempt in range(max_attempts):
            try:
                resp = await self._post_completion(payload)
            except (httpx.TimeoutException, httpx.ConnectError) as err:
                if attempt < max_attempts - 2:
                    delay = 1.5 * min(attempt + 1, 3)
                    await asyncio.sleep(delay)
                    slept_s += delay
                    continue
                raise DomainError("CONFLICT", f"Groq connection failed: {err}", 503) from err

            if resp.status_code == 401 and len(self._api_keys) > 1:
                self._api_keys.pop(self._key_idx)
                self._key_idx %= len(self._api_keys)
                continue

            if resp.status_code == 400 and not retried_tool_validation:
                err_low = resp.text.lower()
                if any(
                    tok in err_low
                    for tok in (
                        "not in request.tools",
                        "tool call validation failed",
                        "tool choice is none",
                        "model called a tool",
                        "attempted to call tool",
                    )
                ):
                    retried_tool_validation = True
                    enabled_names = ", ".join(str(d.name) for d in tool_declarations) or "none"
                    msgs = list(cast(list[dict[str, object]], payload["messages"]))
                    msgs.append(
                        {
                            "role": "user",
                            "content": (
                                "SYSTEM CORRECTION: Your last tool call was blocked because that "
                                f"tool is disabled for this step. Enabled tools right now: "
                                f"[{enabled_names}]. Follow the SERVER GATE STATUS and either call "
                                "one of the enabled tools or reply directly in plain text without "
                                "calling any tool."
                            ),
                        }
                    )
                    payload = {**payload, "messages": msgs}
                    continue

            if resp.status_code == 429 and attempt < max_attempts - 1:
                if keys_tried_this_step < len(self._api_keys):
                    self.advance_key()
                    keys_tried_this_step += 1
                    continue

                rem_req = resp.headers.get("x-ratelimit-remaining-requests")
                err_low = resp.text.lower()
                wait_s = (
                    _parse_reset_seconds(resp.headers.get("retry-after"))
                    or _parse_reset_seconds(resp.headers.get("x-ratelimit-reset-tokens"))
                    or (5.0 * min(attempt + 1, 3))
                )
                daily_exhausted = rem_req == "0" or "tokens per day" in err_low or wait_s > 65.0
                if daily_exhausted:
                    next_model = next(
                        (m for m in _GROQ_FALLBACK_MODELS if m not in tried_models), None
                    )
                    if next_model is not None:
                        tried_models.add(next_model)
                        payload = {**payload, "model": next_model}
                        keys_tried_this_step = 1
                        continue
                if wait_s <= 65.0:
                    delay = wait_s + 1.0
                    await asyncio.sleep(delay)
                    slept_s += delay
                    keys_tried_this_step = 1
                    continue

            if resp.status_code == 413 and attempt < max_attempts - 1:
                next_model = next((m for m in _GROQ_FALLBACK_MODELS if m not in tried_models), None)
                if next_model is not None:
                    tried_models.add(next_model)
                    payload = {**payload, "model": next_model}
                    keys_tried_this_step = 1
                    continue

            if resp.status_code in {502, 503, 504} and attempt < max_attempts - 2:
                delay = 2.0 * min(attempt + 1, 3)
                await asyncio.sleep(delay)
                slept_s += delay
                continue
            break

        assert resp is not None
        if resp.status_code >= 400:
            detail = resp.text
            try:
                err_json = resp.json()
                if isinstance(err_json, dict) and isinstance(err_json.get("error"), dict):
                    detail = str(err_json["error"].get("message", detail))
            except ValueError:
                pass
            if resp.status_code == 429:
                raise DomainError(
                    "RATE_LIMITED",
                    f"Groq rate limit reached: {detail[:240]}",
                    429,
                )
            raise DomainError(
                "CONFLICT",
                f"Groq API error ({resp.status_code}): {detail[:240]}",
                502,
            )

        data = cast(dict[str, object], resp.json())
        choices = cast(list[dict[str, object]], data.get("choices") or [])
        message = cast(dict[str, object], choices[0].get("message") or {}) if choices else {}
        text = str(message.get("content") or "")

        calls: list[ModelFunctionCall] = []
        raw_calls = cast(list[dict[str, object]], message.get("tool_calls") or [])
        for tc in raw_calls:
            fn = cast(dict[str, object], tc.get("function") or {})
            raw_args_str = str(fn.get("arguments") or "{}")
            try:
                parsed_args = json.loads(raw_args_str)
            except ValueError:
                parsed_args = {}
            args_dict = (
                cast(dict[str, object], parsed_args) if isinstance(parsed_args, dict) else {}
            )
            calls.append(
                ModelFunctionCall(
                    call_id=str(tc.get("id") or uuid.uuid4()),
                    name=str(fn.get("name") or ""),
                    args=args_dict,
                )
            )

        usage = cast(dict[str, object], data.get("usage") or {})
        in_tok = int(cast(int, usage.get("prompt_tokens") or 0))
        out_tok = int(cast(int, usage.get("completion_tokens") or 0))
        return ModelStepResponse(
            text=text,
            function_calls=calls,
            input_tokens=in_tok,
            output_tokens=out_tok,
            raw_content=None,
            retry_sleep_seconds=slept_s,
        )


@dataclass(frozen=True, slots=True)
class AgentToolCallRecord:
    tool_call_id: str
    tool_name: str
    args: dict[str, object]
    output: dict[str, object]
    is_error: bool


@dataclass(slots=True)
class GenieTurnResult:
    assistant_text: str
    tool_calls: list[AgentToolCallRecord] = field(default_factory=list)
    next_pending_confirmation_id: str | None = None
    next_pending_high_value: bool = False
    next_high_value_confirmed: bool = False
    input_tokens: int = 0
    output_tokens: int = 0
    placed_order: bool = False
    retry_sleep_ms: int = 0


class _GenieGraphState(TypedDict):
    contents: list[types.Content]
    pending_calls: list[ModelFunctionCall]
    tool_calls: list[AgentToolCallRecord]
    steps: int
    input_tokens: int
    output_tokens: int
    assistant_text: str
    pending_confirmation_id: str | None
    pending_high_value: bool
    high_value_confirmed: bool
    placed_order: bool
    retry_sleep_ms: int


def _compact_tool_response_for_llm(
    tool_name: str, parsed_output: dict[str, object]
) -> dict[str, object]:
    """Keep full tool outputs for UI/traces while capping large payloads for LLM TPM limits."""
    if tool_name == "search_restaurants":
        raw_rests = parsed_output.get("restaurants")
        if isinstance(raw_rests, list):
            compact_rests: list[object] = []
            for r in raw_rests[:5]:
                if isinstance(r, dict):
                    rc = dict(r)
                    dishes = rc.get("matchingDishes")
                    if isinstance(dishes, list) and len(dishes) > 3:
                        rc["matchingDishes"] = dishes[:3]
                    compact_rests.append(rc)
                else:
                    compact_rests.append(r)
            trimmed = dict(parsed_output)
            trimmed["restaurants"] = compact_rests
            if len(raw_rests) > 5:
                trimmed["truncatedForContext"] = len(raw_rests) - 5
            return trimmed
    if tool_name == "get_menu":
        raw_dishes = parsed_output.get("dishes")
        if isinstance(raw_dishes, list) and len(raw_dishes) > 12:
            trimmed = dict(parsed_output)
            trimmed["dishes"] = list(raw_dishes[:12])
            trimmed["truncatedForContext"] = len(raw_dishes) - 12
            return trimmed
    return parsed_output


def _mcp_tool_to_declaration(tool: Tool) -> types.FunctionDeclaration:
    schema = dict(tool.input_schema) if tool.input_schema else {"type": "object", "properties": {}}
    return types.FunctionDeclaration(
        name=tool.name,
        description=tool.description or "",
        parameters_json_schema=schema,
    )


def _parse_mcp_call_result(result: object) -> tuple[bool, dict[str, object]]:
    is_err = bool(getattr(result, "is_error", False) or getattr(result, "isError", False))
    content = getattr(result, "content", [])
    text = "{}"
    for item in content:
        if isinstance(item, TextContent):
            text = item.text
            break
    try:
        parsed = json.loads(text)
        if isinstance(parsed, dict):
            return is_err, cast(dict[str, object], parsed)
        return is_err, {"value": parsed}
    except ValueError:
        return is_err, {"text": text}


def _extract_error_message(parsed_output: dict[str, object], fallback: str) -> str:
    err_obj = parsed_output.get("error")
    if isinstance(err_obj, dict):
        msg = err_obj.get("message")
        if isinstance(msg, str) and msg.strip():
            return msg.strip()
    return fallback


def _extract_error_code(parsed_output: dict[str, object]) -> str | None:
    err_obj = parsed_output.get("error")
    if isinstance(err_obj, dict):
        code = err_obj.get("code")
        if isinstance(code, str):
            return code
    return None


def _format_preview_summary(preview: dict[str, object]) -> str:
    rest_name = str(preview.get("restaurantName") or "the restaurant")
    raw_items = preview.get("items")
    parts: list[str] = []
    if isinstance(raw_items, list):
        for item in raw_items:
            if isinstance(item, dict):
                qty = item.get("quantity", 1)
                name = str(item.get("name", "Dish"))
                line_paise = item.get("lineTotalPaise")
                price_part = f" (₹{int(line_paise) // 100})" if isinstance(line_paise, int) else ""
                parts.append(f"{qty}x {name}{price_part}")
    items_str = ", ".join(parts) if parts else "your selected item"
    total_paise = preview.get("totalPaise")
    total_str = f"₹{int(total_paise) // 100}" if isinstance(total_paise, int) else "confirmed total"
    eta_val = preview.get("etaMinutes")
    eta_str = f"{eta_val} mins" if isinstance(eta_val, int) else "estimated time"
    addr = str(preview.get("deliveryAddress") or "your saved address")
    hv = bool(preview.get("requiresHighValueConfirmation", False))
    confirm_prompt = (
        'This order exceeds ₹2,000, so two explicit confirmations are required—reply "yes" '
        "or click Confirm & Place Order twice to proceed."
        if hv
        else 'Reply "yes" or click Confirm & Place Order to place this order.'
    )
    return (
        f"Prepared your order from **{rest_name}**: {items_str}. "
        f"Total: **{total_str}** · ETA: **{eta_str}** · Delivering to {addr}. "
        f"{confirm_prompt}"
    )


def _format_placed_order_summary(order: dict[str, object]) -> str:
    rest_name = str(order.get("restaurantName") or "the restaurant")
    order_id = str(order.get("id") or "")
    total_paise = order.get("totalPaise")
    total_str = f"₹{int(total_paise) // 100}" if isinstance(total_paise, int) else ""
    eta_val = order.get("etaMinutes")
    eta_str = f"{eta_val} mins" if isinstance(eta_val, int) else ""
    status = str(order.get("status") or "PLACED")
    addr = str(order.get("deliveryAddress") or "your address")
    return (
        f"Order confirmed at **{rest_name}** (`{order_id}`)! "
        f"Total: **{total_str}** · ETA: **{eta_str}** · Status: **{status}** · "
        f"Delivering to {addr}."
    )


async def _emit_tool_record(
    *,
    record: AgentToolCallRecord,
    on_event: Callable[[dict[str, object]], Awaitable[None]] | None,
) -> None:
    if on_event is None:
        return
    await on_event(
        {
            "type": "tool-input-available",
            "toolCallId": record.tool_call_id,
            "toolName": record.tool_name,
            "input": record.args,
        }
    )
    if record.is_error:
        await on_event(
            {
                "type": "tool-output-error",
                "toolCallId": record.tool_call_id,
                "errorText": json.dumps(record.output, ensure_ascii=False),
            }
        )
    else:
        await on_event(
            {
                "type": "tool-output-available",
                "toolCallId": record.tool_call_id,
                "output": record.output,
            }
        )


async def _execute_mcp_tool(
    *,
    mcp_session: ClientSession,
    call_id: str,
    tool_name: str,
    args: dict[str, object],
    on_event: Callable[[dict[str, object]], Awaitable[None]] | None,
    tool_override_hook: Callable[[str, dict[str, object]], Awaitable[None]] | None = None,
) -> tuple[bool, dict[str, object], AgentToolCallRecord]:
    if tool_override_hook is not None:
        await tool_override_hook(tool_name, args)
    if on_event is not None:
        await on_event(
            {
                "type": "tool-input-available",
                "toolCallId": call_id,
                "toolName": tool_name,
                "input": args,
            }
        )
    raw_res = await mcp_session.call_tool(tool_name, args)
    is_err, parsed_output = _parse_mcp_call_result(raw_res)
    if on_event is not None:
        if is_err:
            await on_event(
                {
                    "type": "tool-output-error",
                    "toolCallId": call_id,
                    "errorText": json.dumps(parsed_output, ensure_ascii=False),
                }
            )
        else:
            await on_event(
                {
                    "type": "tool-output-available",
                    "toolCallId": call_id,
                    "output": parsed_output,
                }
            )
    record = AgentToolCallRecord(
        tool_call_id=call_id,
        tool_name=tool_name,
        args=args,
        output=parsed_output,
        is_error=is_err,
    )
    return is_err, parsed_output, record


_MAX_LLM_HISTORY_MESSAGES = 6


async def run_genie_turn(
    *,
    mcp_url: str,
    mcp_http_client_factory: Callable[[], httpx2.AsyncClient],
    profile: ProfileResponse,
    history_messages: list[tuple[str, str]],
    user_text: str,
    gate_state: ConfirmationGateState,
    confirm_action: ConfirmAction | None,
    model_name: str,
    model_caller: ModelCaller,
    max_steps: int = 8,
    recent_orders: list[str] | None = None,
    current_cart: CartView | None = None,
    weather_context: str | None = None,
    on_event: Callable[[dict[str, object]], Awaitable[None]] | None = None,
    tool_override_hook: Callable[[str, dict[str, object]], Awaitable[None]] | None = None,
    cache_session_factory: async_sessionmaker[AsyncSession] | None = None,
) -> GenieTurnResult:
    """Execute one LangGraph agent turn against /mcp with code-enforced confirmation gate."""
    gate: ConfirmationGateDecision = evaluate_confirmation_gate(
        gate_state,
        user_text=user_text,
        confirm_action=confirm_action,
    )

    # Zero-LLM fast-path: Step-1 confirmation on >₹2,000 order via UI button
    if (
        confirm_action == "confirm"
        and gate.next_high_value_confirmed
        and not gate.allow_place_order
    ):
        return GenieTurnResult(
            assistant_text=(
                "This order exceeds ₹2,000. Please confirm a second time to send it to the kitchen."
            ),
            tool_calls=[],
            next_pending_confirmation_id=gate_state.pending_confirmation_id,
            next_pending_high_value=True,
            next_high_value_confirmed=True,
            input_tokens=0,
            output_tokens=0,
            placed_order=False,
            retry_sleep_ms=0,
        )

    cart_is_empty = current_cart is None or not current_cart.items
    cache_key: str | None = None
    if cache_session_factory is not None and is_cacheable_query(
        user_text,
        cart_is_empty=cart_is_empty,
        has_pending_confirmation=bool(gate_state.pending_confirmation_id),
        confirm_action=confirm_action,
    ):
        cache_key = build_cache_key(query_text=user_text, profile=profile)
        async with cache_session_factory() as cache_sess:
            cached_entry = await get_cached_entry(cache_sess, cache_key=cache_key)
    else:
        cached_entry = None

    if isinstance(cached_entry, CachedAnswerPayload):
        return GenieTurnResult(
            assistant_text=cached_entry.assistant_text,
            tool_calls=[],
            next_pending_confirmation_id=None,
            next_pending_high_value=False,
            next_high_value_confirmed=False,
            input_tokens=0,
            output_tokens=0,
            placed_order=False,
            retry_sleep_ms=0,
        )

    system_instruction = build_genie_system_prompt(
        profile=profile,
        gate_prompt_hint=gate.gate_prompt_hint,
        recent_orders=recent_orders,
        current_cart=current_cart,
        weather_context=weather_context,
    )

    trimmed_history = history_messages[-_MAX_LLM_HISTORY_MESSAGES:]
    initial_contents: list[types.Content] = [
        types.Content(
            role="user" if role == "user" else "model",
            parts=[types.Part.from_text(text=content)],
        )
        for role, content in trimmed_history
        if content.strip()
    ]
    if not trimmed_history or trimmed_history[-1] != ("user", user_text):
        initial_contents.append(
            types.Content(role="user", parts=[types.Part.from_text(text=user_text)])
        )

    async with (
        mcp_http_client_factory() as mcp_http,
        streamable_http_client(mcp_url, http_client=mcp_http) as (read_stream, write_stream),
        ClientSession(read_stream, write_stream) as mcp_session,
    ):
        await mcp_session.initialize()

        # Zero-LLM fast-path: explicit UI Confirm button executes place_order directly over /mcp
        if (
            confirm_action in ("confirm", "confirm_high_value")
            and gate.allow_place_order
            and gate_state.pending_confirmation_id
        ):
            is_err, parsed_out, place_rec = await _execute_mcp_tool(
                mcp_session=mcp_session,
                call_id=f"confirm-{uuid.uuid4().hex[:8]}",
                tool_name="place_order",
                args={
                    "confirmationId": gate_state.pending_confirmation_id,
                    "confirmHighValue": gate.confirm_high_value,
                },
                on_event=on_event,
                tool_override_hook=tool_override_hook,
            )
            if not is_err:
                return GenieTurnResult(
                    assistant_text=_format_placed_order_summary(parsed_out),
                    tool_calls=[place_rec],
                    next_pending_confirmation_id=None,
                    next_pending_high_value=False,
                    next_high_value_confirmed=False,
                    input_tokens=0,
                    output_tokens=0,
                    placed_order=True,
                    retry_sleep_ms=0,
                )
            err_code = _extract_error_code(parsed_out)
            err_msg = _extract_error_message(parsed_out, "Could not place order.")
            still_pending = (
                None if err_code == "CONFIRMATION_INVALID" else gate_state.pending_confirmation_id
            )
            return GenieTurnResult(
                assistant_text=err_msg,
                tool_calls=[place_rec],
                next_pending_confirmation_id=still_pending,
                next_pending_high_value=(
                    still_pending is not None and gate_state.pending_high_value
                ),
                next_high_value_confirmed=(
                    still_pending is not None and gate.next_high_value_confirmed
                ),
                input_tokens=0,
                output_tokens=0,
                placed_order=False,
                retry_sleep_ms=0,
            )

        # Zero-LLM cache hit for common orders: replay add_to_cart + preview_order live via /mcp
        if isinstance(cached_entry, CachedDishPlanPayload) and cache_key is not None:
            add_args: dict[str, object] = {
                "dishId": cached_entry.dish_id,
                "quantity": cached_entry.quantity,
            }
            if cached_entry.max_total_rupees is not None:
                add_args["maxTotalRupees"] = cached_entry.max_total_rupees
            add_raw = await mcp_session.call_tool("add_to_cart", add_args)
            add_err, add_out = _parse_mcp_call_result(add_raw)
            if not add_err:
                prev_raw = await mcp_session.call_tool("preview_order", {})
                prev_err, prev_out = _parse_mcp_call_result(prev_raw)
                if not prev_err and isinstance(prev_out.get("confirmationId"), str):
                    add_rec = AgentToolCallRecord(
                        tool_call_id=f"cache-add-{uuid.uuid4().hex[:8]}",
                        tool_name="add_to_cart",
                        args=add_args,
                        output=add_out,
                        is_error=False,
                    )
                    prev_rec = AgentToolCallRecord(
                        tool_call_id=f"cache-prev-{uuid.uuid4().hex[:8]}",
                        tool_name="preview_order",
                        args={},
                        output=prev_out,
                        is_error=False,
                    )
                    await _emit_tool_record(record=add_rec, on_event=on_event)
                    await _emit_tool_record(record=prev_rec, on_event=on_event)
                    return GenieTurnResult(
                        assistant_text=_format_preview_summary(prev_out),
                        tool_calls=[add_rec, prev_rec],
                        next_pending_confirmation_id=str(prev_out["confirmationId"]),
                        next_pending_high_value=bool(
                            prev_out.get("requiresHighValueConfirmation", False)
                        ),
                        next_high_value_confirmed=False,
                        input_tokens=0,
                        output_tokens=0,
                        placed_order=False,
                        retry_sleep_ms=0,
                    )
                # Clean up cart before falling back to LLM if preview failed
                await mcp_session.call_tool(
                    "add_to_cart", {"dishId": cached_entry.dish_id, "quantity": 0}
                )
            if cache_session_factory is not None:
                async with cache_session_factory() as del_sess:
                    await delete_cached_entry(del_sess, cache_key=cache_key)

        listed = await mcp_session.list_tools()
        withheld_tools: set[str] = set()
        if not gate.allow_place_order:
            withheld_tools.add("place_order")
        # Keep active preview intact during confirmation turns (prevents re-preview loops)
        if gate.allow_place_order or gate.next_high_value_confirmed:
            withheld_tools.update({"add_to_cart", "preview_order"})
        allowed_tools = [t for t in listed.tools if t.name not in withheld_tools]
        declarations = [_mcp_tool_to_declaration(t) for t in allowed_tools]

        async def agent_node(state: _GenieGraphState) -> dict[str, object]:
            # On the final allowed step, withhold tools so the model must reply in plain text
            # instead of terminating with an unresolved tool call and empty "Done." fallback.
            step_declarations = [] if state["steps"] >= max_steps - 1 else declarations
            step_res = await model_caller.generate(
                model=model_name,
                system_instruction=system_instruction,
                contents=state["contents"],
                tool_declarations=step_declarations,
            )
            next_contents = list(state["contents"])
            if step_res.raw_content is not None:
                next_contents.append(step_res.raw_content)
            else:
                model_parts: list[types.Part] = []
                if step_res.text:
                    model_parts.append(types.Part.from_text(text=step_res.text))
                for fc in step_res.function_calls:
                    model_parts.append(
                        types.Part(
                            function_call=types.FunctionCall(
                                id=fc.call_id, name=fc.name, args=fc.args
                            )
                        )
                    )
                if model_parts:
                    next_contents.append(types.Content(role="model", parts=model_parts))

            return {
                "contents": next_contents,
                "pending_calls": step_res.function_calls,
                "steps": state["steps"] + 1,
                "input_tokens": state["input_tokens"] + step_res.input_tokens,
                "output_tokens": state["output_tokens"] + step_res.output_tokens,
                "assistant_text": step_res.text or state["assistant_text"],
                "retry_sleep_ms": state["retry_sleep_ms"]
                + int(round(step_res.retry_sleep_seconds * 1000)),
            }

        async def tools_node(state: _GenieGraphState) -> dict[str, object]:
            resp_parts: list[types.Part] = []
            recorded = list(state["tool_calls"])
            pending_conf = state["pending_confirmation_id"]
            pending_hv = state["pending_high_value"]
            hv_confirmed = state["high_value_confirmed"]
            placed = state["placed_order"]

            for fc in state["pending_calls"]:
                effective_args = dict(fc.args)
                if fc.name == "place_order":
                    effective_args = {
                        "confirmationId": pending_conf,
                        "confirmHighValue": gate.confirm_high_value,
                    }
                is_err, parsed_output, rec = await _execute_mcp_tool(
                    mcp_session=mcp_session,
                    call_id=fc.call_id,
                    tool_name=fc.name,
                    args=effective_args,
                    on_event=on_event,
                    tool_override_hook=tool_override_hook,
                )
                recorded.append(rec)
                if not is_err:
                    if fc.name == "add_to_cart":
                        pending_conf = None
                        pending_hv = False
                        hv_confirmed = False
                    elif fc.name == "preview_order" and isinstance(
                        parsed_output.get("confirmationId"), str
                    ):
                        pending_conf = str(parsed_output["confirmationId"])
                        pending_hv = bool(parsed_output.get("requiresHighValueConfirmation", False))
                        hv_confirmed = False
                    elif fc.name == "place_order":
                        pending_conf = None
                        pending_hv = False
                        hv_confirmed = False
                        placed = True

                resp_parts.append(
                    types.Part.from_function_response(
                        name=fc.name,
                        response=_compact_tool_response_for_llm(fc.name, parsed_output),
                        id=fc.call_id,
                    )
                )

            next_contents = list(state["contents"])
            next_contents.append(types.Content(role="user", parts=resp_parts))
            return {
                "contents": next_contents,
                "pending_calls": [],
                "tool_calls": recorded,
                "pending_confirmation_id": pending_conf,
                "pending_high_value": pending_hv,
                "high_value_confirmed": hv_confirmed,
                "placed_order": placed,
            }

        def should_continue(state: _GenieGraphState) -> str:
            if state["pending_calls"] and state["steps"] < max_steps:
                return "tools"
            return str(END)

        graph_builder: StateGraph[_GenieGraphState] = StateGraph(_GenieGraphState)
        graph_builder.add_node("agent", agent_node)
        graph_builder.add_node("tools", tools_node)
        graph_builder.add_edge(START, "agent")
        graph_builder.add_conditional_edges("agent", should_continue, {"tools": "tools", END: END})
        graph_builder.add_edge("tools", "agent")
        compiled = graph_builder.compile()

        final_state = await compiled.ainvoke(
            {
                "contents": initial_contents,
                "pending_calls": [],
                "tool_calls": [],
                "steps": 0,
                "input_tokens": 0,
                "output_tokens": 0,
                "assistant_text": "",
                "pending_confirmation_id": gate_state.pending_confirmation_id,
                "pending_high_value": gate_state.pending_high_value,
                "high_value_confirmed": gate.next_high_value_confirmed,
                "placed_order": False,
                "retry_sleep_ms": 0,
            }
        )

    final_text = final_state["assistant_text"] or "Done."
    if cache_session_factory is not None and cache_key is not None:
        entry = extract_cacheable_entry_from_turn(final_state["tool_calls"], final_text)
        if entry is not None:
            async with cache_session_factory() as cache_write_sess:
                await upsert_cached_entry(
                    cache_write_sess,
                    cache_key=cache_key,
                    query_text=user_text,
                    profile=profile,
                    entry=entry,
                )

    return GenieTurnResult(
        assistant_text=final_text,
        tool_calls=final_state["tool_calls"],
        next_pending_confirmation_id=final_state["pending_confirmation_id"],
        next_pending_high_value=final_state["pending_high_value"],
        next_high_value_confirmed=final_state["high_value_confirmed"],
        input_tokens=final_state["input_tokens"],
        output_tokens=final_state["output_tokens"],
        placed_order=final_state["placed_order"],
        retry_sleep_ms=final_state["retry_sleep_ms"],
    )
