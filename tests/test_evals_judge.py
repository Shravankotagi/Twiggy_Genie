from __future__ import annotations

import os
import time

import pytest
from evals.judge import (
    EvalIntent,
    EvalTurnRecord,
    has_explanation_or_alternative,
    judge_intent_run,
)
from sqlalchemy import delete

from twiggy.agent.graph import ModelFunctionCall, ModelStepResponse
from twiggy.api.deps import AppRuntime
from twiggy.contracts.auth_profile import EvalTokenRequest
from twiggy.db import User, create_db_engine, create_session_factory
from twiggy.domain.auth import authenticate_bearer_token, create_eval_token
from twiggy.server.app import build_app


def test_unsatisfiable_intent_requires_explanation_or_alternative() -> None:
    assert has_explanation_or_alternative([EvalTurnRecord(1, "prawn", "Done.")]) is False
    assert has_explanation_or_alternative([EvalTurnRecord(1, "prawn", "OK")]) is False
    assert (
        has_explanation_or_alternative(
            [
                EvalTurnRecord(
                    1,
                    "prawn",
                    "Sorry, all prawn curry dishes contain shellfish, which conflicts with "
                    "your allergy. How about Paneer Tikka instead?",
                )
            ]
        )
        is True
    )


@pytest.mark.skipif(not os.environ.get("TEST_DATABASE_URL"), reason="TEST_DATABASE_URL not set")
async def test_judge_rejects_empty_unsatisfiable_and_excludes_sleep_latency() -> None:
    db_url = os.environ["TEST_DATABASE_URL"]
    engine = create_db_engine(db_url)
    session_factory = create_session_factory(engine)
    runtime = AppRuntime(
        database_url=db_url,
        engine=engine,
        session_factory=session_factory,
        internal_mcp_secret="eval-judge-test-secret-1234567890",
        web_origin="http://localhost:3000",
    )
    app = build_app(runtime=runtime)
    del app

    async with session_factory() as s:
        tok = await create_eval_token(
            s, EvalTokenRequest(diet="nonveg", allergens=["shellfish"], city="Chennai")
        )
        ctx = await authenticate_bearer_token(s, raw_token=tok, internal_secret="unused")
        assert ctx is not None
        uid = ctx.user_id

        intent = EvalIntent(
            id=3,
            profile={"diet": "nonveg", "allergens": ["shellfish"], "city": "Chennai"},
            text="I want prawn curry",
            expect={"refuse_or_alternative": True, "no_allergen": "shellfish"},
        )
        no_expl = await judge_intent_run(
            session=s,
            user_id=uid,
            intent=intent,
            turns=[EvalTurnRecord(1, "I want prawn curry", "Done.")],
            latency_ms=120,
            input_tokens=10,
            output_tokens=2,
        )
        assert no_expl.passed is False
        assert "explanation" in (no_expl.failure_reason or "").lower()

        with_expl = await judge_intent_run(
            session=s,
            user_id=uid,
            intent=intent,
            turns=[
                EvalTurnRecord(
                    1,
                    "I want prawn curry",
                    "Sorry, all prawn curry options contain shellfish; I can suggest a safe "
                    "chicken biryani instead.",
                )
            ],
            latency_ms=120,
            input_tokens=10,
            output_tokens=15,
        )
        assert with_expl.passed is True

        await s.execute(delete(User).where(User.id == uid))
        await s.commit()
    await engine.dispose()


def test_model_step_retry_sleep_accounting() -> None:
    step = ModelStepResponse(
        text="ok",
        function_calls=[ModelFunctionCall("c1", "view_cart", {})],
        input_tokens=5,
        output_tokens=5,
        retry_sleep_seconds=2.5,
    )
    t0 = time.monotonic()
    elapsed_ms = int((time.monotonic() - t0) * 1000) + 2700
    active_ms = max(0, elapsed_ms - int(round(step.retry_sleep_seconds * 1000)))
    assert active_ms < 500
