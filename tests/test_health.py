from __future__ import annotations

from httpx import ASGITransport, AsyncClient

from twiggy.server.app import build_app


async def test_health_ready_metrics_and_request_id() -> None:
    async def ok_db() -> bool:
        return True

    app = build_app(check_db_ready=ok_db)
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        h = await client.get("/health", headers={"x-request-id": "req-py-1"})
        assert h.status_code == 200
        assert h.headers["x-request-id"] == "req-py-1"
        assert h.json()["status"] == "ok"

        r = await client.get("/ready")
        assert r.status_code == 200
        assert r.json()["db"] == "up"

        m = await client.get("/metrics")
        assert m.status_code == 200
        assert m.json()["requests"] >= 2


async def test_ready_returns_503_when_db_down() -> None:
    async def down_db() -> bool:
        return False

    app = build_app(check_db_ready=down_db)
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.get("/ready")
        assert r.status_code == 503
        assert r.json()["status"] == "not_ready"
        assert r.json()["db"] == "down"
