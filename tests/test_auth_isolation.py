from __future__ import annotations

import os
import uuid

import pytest
from httpx import ASGITransport, AsyncClient

from twiggy.api.deps import AppRuntime
from twiggy.db import create_db_engine, create_session_factory
from twiggy.domain.allergens import normalize_allergens
from twiggy.domain.auth import hash_password, verify_password
from twiggy.server.app import build_app


def test_allergen_synonym_normalization_and_password_hash() -> None:
    assert normalize_allergens(["nuts", "Dairy", "prawns"]) == [
        "peanut",
        "tree_nut",
        "dairy",
        "shellfish",
    ]
    hashed = hash_password("SuperSecret123!")
    assert verify_password(hashed, "SuperSecret123!") is True
    assert verify_password(hashed, "WrongPassword") is False


@pytest.mark.skipif(not os.environ.get("TEST_DATABASE_URL"), reason="TEST_DATABASE_URL not set")
async def test_auth_csrf_tokens_and_cross_user_isolation() -> None:
    db_url = os.environ["TEST_DATABASE_URL"]
    engine = create_db_engine(db_url)
    runtime = AppRuntime(
        database_url=db_url,
        engine=engine,
        session_factory=create_session_factory(engine),
        internal_mcp_secret="phase2-isolation-secret-1234567890",
        web_origin="http://localhost:3000",
    )
    app = build_app(runtime=runtime)
    transport = ASGITransport(app=app)
    email_a = f"user-a-{uuid.uuid4()}@twiggy.test"
    email_b = f"user-b-{uuid.uuid4()}@twiggy.test"

    async with AsyncClient(transport=transport, base_url="http://test") as client:
        # Unauthenticated profile fails
        unauth = await client.get("/api/profile")
        assert unauth.status_code == 401

        # Signup User A
        su_a = await client.post(
            "/api/auth/signup",
            json={
                "email": email_a,
                "password": "Password123!",
                "city": "Bengaluru",
                "diet": "veg",
                "allergens": ["nuts"],
            },
        )
        assert su_a.status_code == 201
        csrf_a = su_a.json()["csrfToken"]

        # Cookie mutation without CSRF fails 403
        no_csrf = await client.patch(
            "/api/profile",
            json={"diet": "jain"},
        )
        assert no_csrf.status_code == 403

        # Spoofed userId field in profile body fails validation
        spoof_uid = await client.patch(
            "/api/profile",
            json={"userId": str(uuid.uuid4()), "diet": "jain"},
            headers={"x-csrf-token": csrf_a},
        )
        assert spoof_uid.status_code == 400

        # Valid CSRF PATCH updates User A profile
        ok_patch = await client.patch(
            "/api/profile",
            json={"diet": "jain"},
            headers={"x-csrf-token": csrf_a},
        )
        assert ok_patch.status_code == 200
        assert ok_patch.json()["diet"] == "jain"
        assert ok_patch.json()["allergens"] == ["peanut", "tree_nut"]

        # Create API token for User A
        tok_res = await client.post(
            "/api/tokens",
            json={"name": "inspector-test", "expiresInDays": 7},
            headers={"x-csrf-token": csrf_a},
        )
        assert tok_res.status_code == 201
        bearer_a = tok_res.json()["token"]
        token_a_id = tok_res.json()["metadata"]["id"]

        # Bearer token works on /api/profile (use fresh header-only client so cookie isn't mixed)
        async with AsyncClient(transport=transport, base_url="http://test") as client_tok:
            prof_bearer = await client_tok.get(
                "/api/profile",
                headers={"Authorization": f"Bearer {bearer_a}"},
            )
            assert prof_bearer.status_code == 200
            assert prof_bearer.json()["diet"] == "jain"

        # Signup User B in separate client
        async with AsyncClient(transport=transport, base_url="http://test") as client_b:
            su_b = await client_b.post(
                "/api/auth/signup",
                json={
                    "email": email_b,
                    "password": "Password123!",
                    "city": "Mumbai",
                    "diet": "nonveg",
                },
            )
            assert su_b.status_code == 201
            csrf_b = su_b.json()["csrfToken"]

            # User B cannot revoke User A's token
            revoke_other = await client_b.delete(
                f"/api/tokens/{token_a_id}",
                headers={"x-csrf-token": csrf_b},
            )
            assert revoke_other.status_code == 404

        # User A revokes own token -> subsequent bearer call fails 401
        revoke_ok = await client.delete(
            f"/api/tokens/{token_a_id}",
            headers={"x-csrf-token": csrf_a},
        )
        assert revoke_ok.status_code == 200
        revoked_use = await client.get(
            "/api/profile",
            headers={"Authorization": f"Bearer {bearer_a}"},
        )
        assert revoked_use.status_code == 401

        # Eval token contract
        eval_res = await client.post(
            "/api/eval/token",
            json={"diet": "veg", "allergens": ["nuts"], "city": "bangalore", "budget": 500},
        )
        assert eval_res.status_code == 200
        eval_tok = eval_res.json()["token"]
        eval_prof = await client.get(
            "/api/profile",
            headers={"Authorization": f"Bearer {eval_tok}"},
        )
        assert eval_prof.status_code == 200
        assert eval_prof.json()["city"] == "Bengaluru"
        assert eval_prof.json()["defaultBudgetPaise"] == 50_000
        assert eval_prof.json()["allergens"] == ["peanut", "tree_nut"]

    await engine.dispose()
