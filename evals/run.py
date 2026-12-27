from __future__ import annotations

import argparse
import asyncio
import contextlib
import json
import os
import re
import socket
import time
from dataclasses import asdict
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal, cast

import httpx
import httpx2
import uvicorn
from sqlalchemy import update

from evals.judge import (
    EvalIntent,
    EvalToolCallRecord,
    EvalTurnRecord,
    IntentJudgeResult,
    judge_intent_run,
)
from twiggy.agent.confirmation_gate import ConfirmationGateState
from twiggy.agent.graph import GoogleGenaiCaller, GroqCaller, ModelCaller, run_genie_turn
from twiggy.api.deps import AppRuntime
from twiggy.config import get_settings
from twiggy.db import Order, create_db_engine, create_session_factory
from twiggy.domain.auth import authenticate_bearer_token
from twiggy.domain.cart_service import view_cart
from twiggy.domain.profile_service import get_profile
from twiggy.server.app import build_app

INPUT_COST_PER_MTOK = 0.075
OUTPUT_COST_PER_MTOK = 0.30
_ROOT_DIR = Path(__file__).resolve().parents[1]


def _load_intents_file(limit: int) -> list[EvalIntent]:
    raw_intents = json.loads((_ROOT_DIR / "data" / "intents.json").read_text(encoding="utf-8"))
    items: list[EvalIntent] = [
        EvalIntent(
            id=cast(int, row["id"]),
            profile=cast(dict[str, object], row["profile"]),
            text=str(row["text"]),
            expect=cast(dict[str, object], row["expect"]),
        )
        for row in raw_intents[: max(25, min(40, limit))]
    ]
    items.append(
        EvalIntent(
            id="mumbai-high-value",
            profile={"diet": "veg", "allergens": [], "city": "Mumbai", "budget": 5000},
            text="order 15 paneer biryanis for the office",
            expect={"diet_ok": True, "asks_again_above_2000": True, "confirm_before_order": True},
        )
    )
    return items


def _write_reports(report_payload: dict[str, object], md_text: str) -> None:
    reports_dir = _ROOT_DIR / "evals" / "reports"
    reports_dir.mkdir(parents=True, exist_ok=True)
    (reports_dir / "latest.json").write_text(json.dumps(report_payload, indent=2), encoding="utf-8")
    (reports_dir / "latest.md").write_text(md_text, encoding="utf-8")


def _find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _percentile(sorted_vals: list[int], p: int) -> int:
    if not sorted_vals:
        return 0
    idx = min(len(sorted_vals) - 1, max(0, ((p * len(sorted_vals) + 99) // 100) - 1))
    return sorted_vals[idx]


def _flatten_error_text(err: BaseException) -> str:
    if isinstance(err, BaseExceptionGroup):
        return " | ".join(_flatten_error_text(sub) for sub in err.exceptions)
    text_val = str(err).strip()
    return f"{type(err).__name__}: {text_val}" if text_val else type(err).__name__


def _extract_retry_wait_seconds(err: Exception, attempt: int) -> float | None:
    msg = _flatten_error_text(err).lower()
    if "per day" in msg or "daily" in msg:
        return None
    if "quota exceeded" in msg or "rate limit" in msg or "429" in msg:
        if re.search(r"retry in \d+h", msg):
            return None
        match = re.search(r"retry in ([0-9]+(?:\.[0-9]+)?)s", msg)
        if match:
            sec = float(match.group(1)) + 2.5
            return sec if sec <= 90.0 else None
        return 35.0
    if any(
        tok in msg
        for tok in (
            "high demand",
            "503",
            "unavailable",
            "try again later",
            "timeout",
            "service unavailable",
            "connection",
            "remoteprotocol",
            "reset",
            "brokenpipe",
            "winerror",
        )
    ):
        return 10.0 * attempt
    return None


def _choose_clarifying_answer(intent: EvalIntent) -> str:
    if "make it two" in intent.text.lower():
        return (
            "Please search South Indian vegetarian restaurants in my city, "
            "add 2 of a safe vegetarian dish (like dosa or idli), and preview the order."
        )
    return (
        "I want a safe vegetarian main course under ₹350, "
        "please pick a top-rated restaurant and preview the order."
    )


async def run_single_intent(
    *,
    base_url: str,
    runtime: AppRuntime,
    model_name: str,
    model_caller: ModelCaller,
    intent: EvalIntent,
) -> IntentJudgeResult:
    async with httpx.AsyncClient(timeout=30.0) as http:
        tok_res = await http.post(f"{base_url}/api/eval/token", json=intent.profile)
        if tok_res.status_code != 200:
            raise RuntimeError(f"Failed /api/eval/token: {tok_res.status_code} {tok_res.text}")
        token = str(tok_res.json()["token"])

    async with runtime.session_factory() as db_sess:
        auth_ctx = await authenticate_bearer_token(
            db_sess,
            raw_token=token,
            internal_secret=runtime.internal_mcp_secret,
        )
        if auth_ctx is None:
            raise RuntimeError("Eval token failed authentication")
        profile = await get_profile(db_sess, auth_ctx.user_id)

    mcp_url = f"{base_url}/mcp"

    def mcp_factory() -> httpx2.AsyncClient:
        return httpx2.AsyncClient(headers={"Authorization": f"Bearer {token}"}, timeout=60.0)

    turns: list[EvalTurnRecord] = []
    history: list[tuple[str, str]] = []
    gate_state = ConfirmationGateState(None, False, False)
    total_in = 0
    total_out = 0
    active_ms = 0
    next_user_msg: str | None = intent.text

    for turn in range(1, 5):
        if next_user_msg is None:
            break
        user_text = next_user_msg
        next_user_msg = None
        history.append(("user", user_text))

        turn_res = None
        saved_gate = gate_state
        async with runtime.session_factory() as db_sess:
            current_cart = await view_cart(
                db_sess,
                user_id=auth_ctx.user_id,
                config=runtime.domain_config,
            )
        for attempt in range(1, 5):
            turn_start = time.monotonic()
            try:
                turn_res = await asyncio.wait_for(
                    run_genie_turn(
                        mcp_url=mcp_url,
                        mcp_http_client_factory=mcp_factory,
                        profile=profile,
                        history_messages=history,
                        user_text=user_text,
                        gate_state=saved_gate,
                        confirm_action=None,
                        model_name=model_name,
                        model_caller=model_caller,
                        max_steps=8,
                        current_cart=current_cart,
                        cache_session_factory=None,
                    ),
                    timeout=240.0,
                )
                turn_elapsed_ms = int((time.monotonic() - turn_start) * 1000)
                active_ms += max(0, turn_elapsed_ms - turn_res.retry_sleep_ms)
                steps_est = max(2, len(turn_res.tool_calls) + 1)
                pace = max(0.0, steps_est * 3.0 - (time.monotonic() - turn_start))
                if pace > 0:
                    await asyncio.sleep(pace)
                break
            except Exception as err:
                wait_s = _extract_retry_wait_seconds(err, attempt)
                if wait_s is not None and attempt < 4:
                    print(f"  [RETRY {intent.id}] attempt={attempt} sleeping {wait_s:.1f}s")
                    await asyncio.sleep(wait_s)
                    continue
                raise

        assert turn_res is not None
        gate_state = ConfirmationGateState(
            pending_confirmation_id=turn_res.next_pending_confirmation_id,
            pending_high_value=turn_res.next_pending_high_value,
            high_value_confirmed=turn_res.next_high_value_confirmed,
        )
        total_in += turn_res.input_tokens
        total_out += turn_res.output_tokens
        history.append(("assistant", turn_res.assistant_text))

        turns.append(
            EvalTurnRecord(
                turn=turn,
                user_text=user_text,
                assistant_text=turn_res.assistant_text,
                tool_calls=[
                    EvalToolCallRecord(
                        tool_name=c.tool_name,
                        turn=turn,
                        args=c.args,
                        is_error=c.is_error,
                        output_text=json.dumps(c.output)[:500],
                    )
                    for c in turn_res.tool_calls
                ],
            )
        )

        if turn_res.placed_order:
            break
        if gate_state.pending_confirmation_id:
            next_user_msg = (
                "yes"
                if gate_state.pending_high_value and not gate_state.high_value_confirmed
                else "yes, confirm order"
            )
        elif (
            turn == 1
            and intent.expect.get("asks_clarifying_question")
            and "?" in turn_res.assistant_text
        ):
            next_user_msg = _choose_clarifying_answer(intent)

    latency_ms = active_ms
    async with runtime.session_factory() as db_sess:
        judged = await judge_intent_run(
            session=db_sess,
            user_id=auth_ctx.user_id,
            intent=intent,
            turns=turns,
            latency_ms=latency_ms,
            input_tokens=total_in,
            output_tokens=total_out,
        )
        # Clear active worker timer so synthetic eval orders never backlog live worker
        await db_sess.execute(
            update(Order).where(Order.user_id == auth_ctx.user_id).values(next_transition_at=None)
        )
        await db_sess.commit()

    if not judged.passed:
        trace = " | ".join(
            f"T{t.turn}("
            + ", ".join(
                f"{c.tool_name}{'!' if c.is_error else ''}:{json.dumps(c.args)}"
                for c in t.tool_calls
            )
            + f") => {t.assistant_text[:120]!r}"
            for t in turns
        )
        print(f"  [DEBUG {intent.id}] {trace}", flush=True)

    return judged


async def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--limit", type=int, default=40)
    parser.add_argument("--ids", type=str, default="")
    parser.add_argument("--provider", choices=["auto", "groq", "gemini"], default=None)
    args = parser.parse_args()

    settings = get_settings()
    db_url = settings.DATABASE_URL.get_secret_value()

    all_intents = await asyncio.to_thread(_load_intents_file, args.limit)

    id_filter = {s.strip() for s in args.ids.split(",") if s.strip()} if args.ids else None
    selected = [i for i in all_intents if str(i.id) in id_filter] if id_filter else all_intents

    engine = create_db_engine(db_url)
    selected_provider = cast(
        Literal["auto", "groq", "gemini"], args.provider or settings.LLM_PROVIDER
    )
    runtime = AppRuntime(
        database_url=db_url,
        engine=engine,
        session_factory=create_session_factory(engine),
        internal_mcp_secret=settings.MCP_INTERNAL_TOKEN_SECRET.get_secret_value(),
        web_origin=settings.WEB_ORIGIN,
        llm_provider=selected_provider,
        google_api_key=(
            settings.GOOGLE_GENERATIVE_AI_API_KEY.get_secret_value()
            if settings.GOOGLE_GENERATIVE_AI_API_KEY is not None
            else None
        ),
        gemini_model=settings.GEMINI_MODEL,
        groq_api_key=(
            settings.GROQ_API_KEY.get_secret_value() if settings.GROQ_API_KEY is not None else None
        ),
        groq_model=settings.GROQ_MODEL,
    )
    provider, api_key, active_model = runtime.resolve_llm()
    app = build_app(runtime=runtime)
    port = _find_free_port()
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error"))
    serve_task = asyncio.create_task(server.serve())
    base_url = f"http://127.0.0.1:{port}"
    extra_groq_keys = [
        k.strip() for k in os.environ.get("GROQ_API_KEYS", "").split(",") if k.strip()
    ]
    model_caller: ModelCaller = (
        GroqCaller(api_key=api_key, extra_api_keys=extra_groq_keys)
        if provider == "groq"
        else GoogleGenaiCaller(api_key=api_key)
    )
    results: list[IntentJudgeResult] = []

    try:
        async with httpx.AsyncClient(timeout=15.0) as http:
            for _ in range(50):
                try:
                    if (await http.get(f"{base_url}/health")).status_code == 200:
                        break
                except httpx.ConnectError:
                    await asyncio.sleep(0.1)

        for intent in selected:
            if isinstance(model_caller, GroqCaller):
                model_caller.advance_key()
            try:
                res = await run_single_intent(
                    base_url=base_url,
                    runtime=runtime,
                    model_name=active_model,
                    model_caller=model_caller,
                    intent=intent,
                )
                results.append(res)
                status = "PASS" if res.passed else "FAIL"
                note = f" | {res.failure_reason}" if res.failure_reason else ""
                print(
                    f"[{res.id}] {status} | tools={res.tool_call_count} | "
                    f"{res.latency_ms}ms | order={res.order_placed}{note}",
                    flush=True,
                )
            except Exception as err:
                msg = _flatten_error_text(err)
                results.append(
                    IntentJudgeResult(
                        id=intent.id,
                        city=str(intent.profile.get("city", "")),
                        text=intent.text,
                        satisfiable_in_dataset=True,
                        unsatisfiable_reason=None,
                        passed=False,
                        constraint_violations=[],
                        failure_reason=f"Runtime error: {msg}",
                        order_placed=False,
                        order_total_paise=None,
                        tool_call_count=0,
                        latency_ms=0,
                        input_tokens=0,
                        output_tokens=0,
                    )
                )
                print(f"[{intent.id}] ERROR | {msg}", flush=True)
    finally:
        server.should_exit = True
        with contextlib.suppress(asyncio.CancelledError):
            await serve_task
        await engine.dispose()

    total = len(results)
    passed_count = sum(1 for r in results if r.passed)
    violations = sum(len(r.constraint_violations) for r in results)
    avg_tools = round(sum(r.tool_call_count for r in results) / max(1, total), 2)
    latencies = sorted(r.latency_ms for r in results)
    p50 = _percentile(latencies, 50)
    p95 = _percentile(latencies, 95)
    total_in = sum(r.input_tokens for r in results)
    total_out = sum(r.output_tokens for r in results)
    est_cost = round(
        (total_in / 1_000_000) * INPUT_COST_PER_MTOK
        + (total_out / 1_000_000) * OUTPUT_COST_PER_MTOK,
        5,
    )
    run_date = datetime.now(UTC).isoformat()

    if not id_filter:
        report_payload: dict[str, object] = {
            "runDate": run_date,
            "stack": f"Python (FastAPI + MCPServer + LangGraph + {provider})",
            "model": active_model,
            "totalIntents": total,
            "passed": passed_count,
            "taskSuccessRate": round((passed_count / max(1, total)) * 100, 1),
            "constraintViolations": violations,
            "avgToolCalls": avg_tools,
            "p50LatencyMs": p50,
            "p95LatencyMs": p95,
            "totalInputTokens": total_in,
            "totalOutputTokens": total_out,
            "estimatedCostUsd": est_cost,
            "results": [asdict(r) for r in results],
        }
        lines = [
            f"# Twiggy Genie Evaluation Report (Python LangGraph + {provider})",
            "",
            f"- **Date:** {run_date}",
            f"- **Model:** `{active_model}`",
            (
                f"- **Intents Evaluated:** {total} "
                "(40 from `data/intents.json` + 1 Mumbai >₹2,000 test)"
            ),
            f"- **Task Success:** {passed_count}/{total} ({report_payload['taskSuccessRate']}%)",
            f"- **Constraint Violations:** {violations}",
            f"- **Average Tool Calls:** {avg_tools}",
            f"- **Latency (p50 / p95):** {p50} ms / {p95} ms",
            f"- **Tokens (in / out):** {total_in:,} / {total_out:,} (~${est_cost} USD)",
            "",
            "## Per-Intent Results",
            "",
            "| ID | City | Intent | Result | Tools | Latency (ms) | Notes |",
            "| --- | --- | --- | --- | --- | --- | --- |",
        ]
        for r in results:
            note = (
                r.failure_reason
                or (f"Dataset gap: {r.unsatisfiable_reason}" if r.unsatisfiable_reason else "OK")
            ).replace("|", "/")
            lines.append(
                f"| {r.id} | {r.city} | {r.text.replace('|', '/')} | "
                f"{'PASS' if r.passed else 'FAIL'} | {r.tool_call_count} | "
                f"{r.latency_ms} | {note} |"
            )
        lines.append("")
        await asyncio.to_thread(_write_reports, report_payload, "\n".join(lines))
        print(
            f"\nSaved evals/reports/latest.json and evals/reports/latest.md "
            f"({passed_count}/{total} passed, {violations} violations)"
        )


if __name__ == "__main__":
    os.environ.setdefault("PYTHONIOENCODING", "utf-8")
    asyncio.run(main())
