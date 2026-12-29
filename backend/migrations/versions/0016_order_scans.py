"""Order scans: customer receipts photographed into orders while the POS can't send them.

Revision ID: 0016
Revises: 0015
Create Date: 2026-12-28
"""

import sqlalchemy as sa
from alembic import op

revision = "0016"
down_revision = "0015"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "order_scans",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("location_id", sa.String(36), sa.ForeignKey("locations.id", ondelete="CASCADE"), nullable=False),
        sa.Column("uploaded_by", sa.String(64)),
        sa.Column("status", sa.String(16), nullable=False, server_default="processing"),
        sa.Column("file_name", sa.String(300)),
        sa.Column("content_type", sa.String(100)),
        sa.Column("file_bytes", sa.LargeBinary),
        sa.Column("orders", sa.JSON, nullable=False),
        sa.Column("warnings", sa.JSON, nullable=False),
        sa.Column("error", sa.Text),
        sa.Column("order_ids", sa.JSON, nullable=False),
        sa.Column("confirmed_by", sa.String(64)),
        sa.Column("confirmed_at", sa.DateTime(timezone=True)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_order_scans_location_created", "order_scans", ["location_id", "created_at"])


def downgrade() -> None:
    op.drop_index("ix_order_scans_location_created", table_name="order_scans")
    op.drop_table("order_scans")
