from __future__ import annotations

import json
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Protocol, TypedDict, cast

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
        response = await self._client.aio.models.generate_content(
            model=model,
            contents=cast(list[types.Content | str], contents),
            config=config,
        )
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
        # Keep the active high-value preview intact between 1st and 2nd confirmation
        if gate.next_high_value_confirmed and not gate.allow_place_order:
            withheld_tools.update({"add_to_cart", "preview_order"})
        elif gate.allow_place_order and gate_state.pending_high_value:
            withheld_tools.add("preview_order")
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
                    model_parts.append(types.Part.from_function_call(name=fc.name, args=fc.args))
                if model_parts:
                    next_contents.append(types.Content(role="model", parts=model_parts))

            return {
                "contents": next_contents,
                "pending_calls": step_res.function_calls,
                "steps": state["steps"] + 1,
                "input_tokens": state["input_tokens"] + step_res.input_tokens,
                "output_tokens": state["output_tokens"] + step_res.output_tokens,
                "assistant_text": step_res.text or state["assistant_text"],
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
                                "errorText": json.dumps(parsed_output),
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
                        response=parsed_output,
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
    )
