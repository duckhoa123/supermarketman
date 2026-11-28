"""Prep lists: what to prep for a day, sent to one person to tick off.

Revision ID: 0015
Revises: 0014
Create Date: 2026-11-29
"""

import sqlalchemy as sa
from alembic import op

revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "prep_lists",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("location_id", sa.String(36), sa.ForeignKey("locations.id", ondelete="CASCADE"), nullable=False),
        sa.Column("for_day", sa.Date, nullable=False),
        sa.Column("created_by", sa.String(64)),
        sa.Column("assigned_to", sa.String(64)),
        sa.Column("note", sa.Text),
        sa.Column("status", sa.String(16), nullable=False, server_default="open"),
        sa.Column("lines", sa.JSON, nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("completed_at", sa.DateTime(timezone=True)),
        sa.Column("completed_by", sa.String(64)),
    )
    op.create_index("ix_prep_lists_location_id", "prep_lists", ["location_id"])
    op.create_index("ix_prep_lists_assigned_to", "prep_lists", ["assigned_to"])
    op.create_index("ix_prep_lists_created_at", "prep_lists", ["created_at"])


def downgrade() -> None:
    op.drop_table("prep_lists")
