"""Add dwg and dxf to export_history.export_format enum

Revision ID: 0002_add_dwg_dxf_export_format
Revises: 0001_initial_schema
Create Date: 2026-12-03 11:08:00.000000

"""
from typing import Sequence, Union

from alembic import op

revision: str = "0002_add_dwg_dxf_export_format"
down_revision: Union[str, None] = "0001_initial_schema"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE `export_history` "
        "MODIFY COLUMN `export_format` "
        "ENUM('geojson', 'shp', 'gpkg', 'kml', 'dwg', 'dxf') NOT NULL"
    )


def downgrade() -> None:
    op.execute(
        "ALTER TABLE `export_history` "
        "MODIFY COLUMN `export_format` "
        "ENUM('geojson', 'shp', 'gpkg', 'kml') NOT NULL"
    )
