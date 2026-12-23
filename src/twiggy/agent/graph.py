from __future__ import annotations

import asyncio
import json
import re
import uuid
from collections.abc import Awaitable, Callable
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

from twiggy.agent.confirmation_gate import (
    ConfirmAction,
    ConfirmationGateDecision,
    ConfirmationGateState,
    evaluate_confirmation_gate,
)
from twiggy.agent.prompt import build_genie_system_prompt
from twiggy.contracts.auth_profile import ProfileResponse
from twiggy.contracts.commerce import CartView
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
        for attempt in range(2):
            try:
                response = await self._client.aio.models.generate_content(
                    model=model,
                    contents=cast(list[types.Content | str], contents),
                    config=config,
                )
                break
            except Exception as err:
                msg = str(err).lower()
                if attempt == 0 and any(
                    tok in msg for tok in ("503", "unavailable", "high demand")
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
        base_url: str = "https://api.groq.com/openai/v1",
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        self._api_key = api_key
        self._endpoint = f"{base_url.rstrip('/')}/chat/completions"
        self._http_client = http_client

    async def _post_completion(self, payload: dict[str, object]) -> httpx.Response:
        headers = {
            "Authorization": f"Bearer {self._api_key}",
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
        slept_s = 0.0
        for attempt in range(4):
            try:
                resp = await self._post_completion(payload)
            except (httpx.TimeoutException, httpx.ConnectError) as err:
                if attempt < 2:
                    delay = 1.5 * (attempt + 1)
                    await asyncio.sleep(delay)
                    slept_s += delay
                    continue
                raise DomainError("CONFLICT", f"Groq connection failed: {err}", 503) from err

            if resp.status_code == 400 and not retried_tool_validation:
                err_low = resp.text.lower()
                if "not in request.tools" in err_low or "tool call validation failed" in err_low:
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
                                "one of the enabled tools or reply directly in plain text."
                            ),
                        }
                    )
                    payload = {**payload, "messages": msgs}
                    continue

            if resp.status_code == 429 and attempt < 3:
                rem_req = resp.headers.get("x-ratelimit-remaining-requests")
                wait_s = (
                    _parse_reset_seconds(resp.headers.get("retry-after"))
                    or _parse_reset_seconds(resp.headers.get("x-ratelimit-reset-tokens"))
                    or (3.0 * (attempt + 1))
                )
                if rem_req == "0" or wait_s > 35.0:
                    cur_model = str(payload.get("model", ""))
                    next_model = next((m for m in _GROQ_FALLBACK_MODELS if m != cur_model), None)
                    if next_model is not None:
                        payload = {**payload, "model": next_model}
                        continue
                if wait_s <= 35.0:
                    delay = wait_s + 0.5
                    await asyncio.sleep(delay)
                    slept_s += delay
                    continue
            if resp.status_code in {502, 503, 504} and attempt < 2:
                delay = 2.0 * (attempt + 1)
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
    on_event: Callable[[dict[str, object]], Awaitable[None]] | None = None,
    tool_override_hook: Callable[[str, dict[str, object]], Awaitable[None]] | None = None,
) -> GenieTurnResult:
    """Execute one LangGraph agent turn against /mcp with code-enforced confirmation gate."""
    gate: ConfirmationGateDecision = evaluate_confirmation_gate(
        gate_state,
        user_text=user_text,
        confirm_action=confirm_action,
    )
    system_instruction = build_genie_system_prompt(
        profile=profile,
        gate_prompt_hint=gate.gate_prompt_hint,
        recent_orders=recent_orders,
        current_cart=current_cart,
    )

    initial_contents: list[types.Content] = [
        types.Content(
            role="user" if role == "user" else "model",
            parts=[types.Part.from_text(text=content)],
        )
        for role, content in history_messages
        if content.strip()
    ]
    if not history_messages or history_messages[-1] != ("user", user_text):
        initial_contents.append(
            types.Content(role="user", parts=[types.Part.from_text(text=user_text)])
        )

    async with (
        mcp_http_client_factory() as mcp_http,
        streamable_http_client(mcp_url, http_client=mcp_http) as (read_stream, write_stream),
        ClientSession(read_stream, write_stream) as mcp_session,
    ):
        await mcp_session.initialize()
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
            step_res = await model_caller.generate(
                model=model_name,
                system_instruction=system_instruction,
                contents=state["contents"],
                tool_declarations=declarations,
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
                if tool_override_hook is not None:
                    await tool_override_hook(fc.name, effective_args)
                if on_event is not None:
                    await on_event(
                        {
                            "type": "tool-input-available",
                            "toolCallId": fc.call_id,
                            "toolName": fc.name,
                            "input": effective_args,
                        }
                    )

                raw_res = await mcp_session.call_tool(fc.name, effective_args)
                is_err, parsed_output = _parse_mcp_call_result(raw_res)
                if on_event is not None:
                    if is_err:
                        await on_event(
                            {
                                "type": "tool-output-error",
                                "toolCallId": fc.call_id,
                                "errorText": json.dumps(parsed_output, ensure_ascii=False),
                            }
                        )
                    else:
                        await on_event(
                            {
                                "type": "tool-output-available",
                                "toolCallId": fc.call_id,
                                "output": parsed_output,
                            }
                        )
                recorded.append(
                    AgentToolCallRecord(
                        tool_call_id=fc.call_id,
                        tool_name=fc.name,
                        args=effective_args,
                        output=parsed_output,
                        is_error=is_err,
                    )
                )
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

    return GenieTurnResult(
        assistant_text=final_state["assistant_text"] or "Done.",
        tool_calls=final_state["tool_calls"],
        next_pending_confirmation_id=final_state["pending_confirmation_id"],
        next_pending_high_value=final_state["pending_high_value"],
        next_high_value_confirmed=final_state["high_value_confirmed"],
        input_tokens=final_state["input_tokens"],
        output_tokens=final_state["output_tokens"],
        placed_order=final_state["placed_order"],
        retry_sleep_ms=final_state["retry_sleep_ms"],
    )
