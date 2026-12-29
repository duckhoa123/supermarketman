"""Photos and PDFs attached to a chat with the Restaurant Manager.

Revision ID: 0017
Revises: 0016
Create Date: 2026-12-29
"""

import sqlalchemy as sa
from alembic import op

revision = "0017"
down_revision = "0016"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "chat_photos",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("location_id", sa.String(36), sa.ForeignKey("locations.id", ondelete="CASCADE"), nullable=False),
        sa.Column("user_id", sa.String(64), nullable=False),
        sa.Column("file_name", sa.String(300)),
        sa.Column("content_type", sa.String(100), nullable=False),
        sa.Column("file_bytes", sa.LargeBinary, nullable=False),
        sa.Column("scan_kind", sa.String(16)),
        sa.Column("scan_id", sa.String(36)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_chat_photos_location_created", "chat_photos", ["location_id", "created_at"])


def downgrade() -> None:
    op.drop_table("chat_photos")
