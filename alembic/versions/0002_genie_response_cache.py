"""Add genie_response_cache table for stateless Postgres response and plan caching.

Revision ID: 0002_genie_response_cache
Revises: 0001_initial
Create Date: 2026-12-23
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op
from sqlalchemy import inspect

from twiggy.db.models import GenieResponseCache

revision: str = "0002_genie_response_cache"
down_revision: str | Sequence[str] | None = "0001_initial"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = inspect(bind)
    existing = set(inspector.get_table_names())
    if "genie_response_cache" not in existing:
        GenieResponseCache.__table__.create(bind=bind, checkfirst=True)


def downgrade() -> None:
    bind = op.get_bind()
    inspector = inspect(bind)
    existing = set(inspector.get_table_names())
    if "genie_response_cache" in existing:
        GenieResponseCache.__table__.drop(bind=bind, checkfirst=True)
