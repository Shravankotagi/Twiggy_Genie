from __future__ import annotations

import os

import pytest

_SKIPPED_TESTS: list[str] = []


def pytest_runtest_logreport(report: pytest.TestReport) -> None:
    if report.skipped:
        _SKIPPED_TESTS.append(report.nodeid)


def pytest_sessionfinish(session: pytest.Session, exitstatus: int) -> None:
    if exitstatus != 0:
        return
    require_db = os.environ.get("REQUIRE_DB_TESTS") == "1" or os.environ.get("CI") == "true"
    if require_db and _SKIPPED_TESTS:
        joined = ", ".join(_SKIPPED_TESTS)
        print(f"\nERROR: Tests skipped while REQUIRE_DB_TESTS/CI is enabled: {joined}")
        session.exitstatus = 1
