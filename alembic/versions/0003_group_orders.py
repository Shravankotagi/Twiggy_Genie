"""Add group_order_sessions table and cart_items.added_by_name column.

Revision ID: 0003_group_orders
Revises: 0002_genie_response_cache
Create Date: 2026-12-25
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy import inspect

from twiggy.db.models import GroupOrderSession

revision: str = "0003_group_orders"
down_revision: str | Sequence[str] | None = "0002_genie_response_cache"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = inspect(bind)
    existing_tables = set(inspector.get_table_names())
    if "group_order_sessions" not in existing_tables:
        GroupOrderSession.__table__.create(bind=bind, checkfirst=True)
    if "cart_items" in existing_tables:
        cols = {col["name"] for col in inspector.get_columns("cart_items")}
        if "added_by_name" not in cols:
            op.add_column("cart_items", sa.Column("added_by_name", sa.Text(), nullable=True))


def downgrade() -> None:
    bind = op.get_bind()
    inspector = inspect(bind)
    existing_tables = set(inspector.get_table_names())
    if "cart_items" in existing_tables:
        cols = {col["name"] for col in inspector.get_columns("cart_items")}
        if "added_by_name" in cols:
            op.drop_column("cart_items", "added_by_name")
    if "group_order_sessions" in existing_tables:
        GroupOrderSession.__table__.drop(bind=bind, checkfirst=True)
