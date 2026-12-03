"""Initial schema for ai_geospatial_digitizer

Revision ID: 0001_initial_schema
Revises:
Create Date: 2026-12-03 10:25:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import mysql

from app.models.spatial_types import MySQLGeometry

revision: str = "0001_initial_schema"
down_revision: Union[str, None] = None
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "users",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column("name", sa.String(length=150), nullable=False),
        sa.Column("email", sa.String(length=150), nullable=False),
        sa.Column("password", sa.String(length=255), nullable=False),
        sa.Column(
            "role",
            sa.Enum("admin", "operator", "viewer", name="user_role_enum"),
            server_default="viewer",
            nullable=False,
        ),
        sa.Column("avatar", sa.String(length=255), nullable=True),
        sa.Column("is_active", sa.Boolean(), server_default=sa.text("1"), nullable=False),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(),
            server_default=sa.text("CURRENT_TIMESTAMP"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.TIMESTAMP(),
            server_default=sa.text("CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("email", name="uq_users_email"),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_unicode_ci",
        mysql_engine="InnoDB",
    )

    op.create_table(
        "projects",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.BigInteger(), nullable=False),
        sa.Column("project_code", sa.String(length=50), nullable=False),
        sa.Column("project_name", sa.String(length=200), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("map_type", sa.String(length=100), nullable=False),
        sa.Column(
            "coordinate_system",
            sa.String(length=100),
            server_default="EPSG:4326",
            nullable=True,
        ),
        sa.Column(
            "status",
            sa.Enum("draft", "processing", "completed", "archived", name="project_status_enum"),
            server_default="draft",
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(),
            server_default=sa.text("CURRENT_TIMESTAMP"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.TIMESTAMP(),
            server_default=sa.text("CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name="fk_projects_user_id", onupdate="CASCADE", ondelete="RESTRICT"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("project_code", name="uq_projects_project_code"),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_unicode_ci",
        mysql_engine="InnoDB",
    )
    op.create_index("idx_projects_user_id", "projects", ["user_id"], unique=False)

    op.create_table(
        "uploaded_files",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column("project_id", sa.BigInteger(), nullable=False),
        sa.Column("uploaded_by", sa.BigInteger(), nullable=False),
        sa.Column("original_filename", sa.String(length=255), nullable=False),
        sa.Column("stored_filename", sa.String(length=255), nullable=False),
        sa.Column("file_path", sa.String(length=500), nullable=False),
        sa.Column("file_type", sa.String(length=50), nullable=False),
        sa.Column("file_size", sa.BigInteger(), nullable=False),
        sa.Column("total_pages", sa.Integer(), nullable=True),
        sa.Column("selected_page", sa.Integer(), nullable=True),
        sa.Column("image_width", sa.Integer(), nullable=True),
        sa.Column("image_height", sa.Integer(), nullable=True),
        sa.Column("coordinate_system", sa.String(length=100), nullable=True),
        sa.Column(
            "upload_status",
            sa.Enum("uploaded", "processing", "completed", "failed", name="upload_status_enum"),
            server_default="uploaded",
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(),
            server_default=sa.text("CURRENT_TIMESTAMP"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name="fk_uploaded_files_project_id",
            onupdate="CASCADE",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["uploaded_by"],
            ["users.id"],
            name="fk_uploaded_files_uploaded_by",
            onupdate="CASCADE",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id"),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_unicode_ci",
        mysql_engine="InnoDB",
    )
    op.create_index("idx_uploaded_files_project_id", "uploaded_files", ["project_id"], unique=False)
    op.create_index("idx_uploaded_files_uploaded_by", "uploaded_files", ["uploaded_by"], unique=False)

    op.create_table(
        "digitization_jobs",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column("project_id", sa.BigInteger(), nullable=False),
        sa.Column("file_id", sa.BigInteger(), nullable=False),
        sa.Column("user_id", sa.BigInteger(), nullable=False),
        sa.Column("job_code", sa.String(length=100), nullable=False),
        sa.Column("processing_type", sa.String(length=100), nullable=False),
        sa.Column("ai_model", sa.String(length=150), nullable=True),
        sa.Column(
            "processing_status",
            sa.Enum(
                "queued",
                "processing",
                "completed",
                "failed",
                "cancelled",
                name="processing_status_enum",
            ),
            server_default="queued",
            nullable=False,
        ),
        sa.Column("progress", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("total_detected", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("total_polygons", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("error_message", sa.Text(), nullable=True),
        sa.Column("started_at", sa.DateTime(), nullable=True),
        sa.Column("completed_at", sa.DateTime(), nullable=True),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(),
            server_default=sa.text("CURRENT_TIMESTAMP"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["file_id"],
            ["uploaded_files.id"],
            name="fk_digitization_jobs_file_id",
            onupdate="CASCADE",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name="fk_digitization_jobs_project_id",
            onupdate="CASCADE",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name="fk_digitization_jobs_user_id",
            onupdate="CASCADE",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("job_code", name="uq_digitization_jobs_job_code"),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_unicode_ci",
        mysql_engine="InnoDB",
    )
    op.create_index("idx_digitization_jobs_project_id", "digitization_jobs", ["project_id"], unique=False)
    op.create_index("idx_digitization_jobs_file_id", "digitization_jobs", ["file_id"], unique=False)
    op.create_index("idx_digitization_jobs_user_id", "digitization_jobs", ["user_id"], unique=False)
    op.create_index(
        "idx_digitization_jobs_processing_status",
        "digitization_jobs",
        ["processing_status"],
        unique=False,
    )

    op.create_table(
        "detected_objects",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column("job_id", sa.BigInteger(), nullable=False),
        sa.Column("object_type", sa.String(length=100), nullable=False),
        sa.Column("confidence_score", sa.Numeric(precision=6, scale=5), nullable=False),
        sa.Column("geometry", MySQLGeometry("MULTIPOLYGON", srid=4326), nullable=True),
        sa.Column("geometry_geojson", mysql.LONGTEXT(), nullable=True),
        sa.Column("area", mysql.DOUBLE(), nullable=True),
        sa.Column("perimeter", mysql.DOUBLE(), nullable=True),
        sa.Column(
            "validation_status",
            sa.Enum(
                "pending",
                "approved",
                "rejected",
                "corrected",
                name="detected_validation_status_enum",
            ),
            server_default="pending",
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(),
            server_default=sa.text("CURRENT_TIMESTAMP"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.TIMESTAMP(),
            server_default=sa.text("CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["job_id"],
            ["digitization_jobs.id"],
            name="fk_detected_objects_job_id",
            onupdate="CASCADE",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id"),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_unicode_ci",
        mysql_engine="InnoDB",
    )
    op.create_index("idx_detected_objects_job_id", "detected_objects", ["job_id"], unique=False)

    op.create_table(
        "digitized_features",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column("project_id", sa.BigInteger(), nullable=False),
        sa.Column("job_id", sa.BigInteger(), nullable=False),
        sa.Column("detected_object_id", sa.BigInteger(), nullable=True),
        sa.Column("feature_code", sa.String(length=100), nullable=False),
        sa.Column("feature_name", sa.String(length=200), nullable=True),
        sa.Column("feature_type", sa.String(length=100), nullable=False),
        sa.Column("geometry", MySQLGeometry("MULTIPOLYGON", srid=4326), nullable=False),
        sa.Column("geometry_geojson", mysql.LONGTEXT(), nullable=False),
        sa.Column("area", mysql.DOUBLE(), nullable=True),
        sa.Column("perimeter", mysql.DOUBLE(), nullable=True),
        sa.Column(
            "coordinate_system",
            sa.String(length=100),
            server_default="EPSG:4326",
            nullable=False,
        ),
        sa.Column(
            "validation_status",
            sa.Enum("pending", "approved", "rejected", name="feature_validation_status_enum"),
            server_default="pending",
            nullable=False,
        ),
        sa.Column("created_by", sa.BigInteger(), nullable=False),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(),
            server_default=sa.text("CURRENT_TIMESTAMP"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.TIMESTAMP(),
            server_default=sa.text("CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["created_by"],
            ["users.id"],
            name="fk_digitized_features_created_by",
            onupdate="CASCADE",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["detected_object_id"],
            ["detected_objects.id"],
            name="fk_digitized_features_detected_object_id",
            onupdate="CASCADE",
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["job_id"],
            ["digitization_jobs.id"],
            name="fk_digitized_features_job_id",
            onupdate="CASCADE",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name="fk_digitized_features_project_id",
            onupdate="CASCADE",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id"),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_unicode_ci",
        mysql_engine="InnoDB",
    )
    op.create_index("idx_digitized_features_project_id", "digitized_features", ["project_id"], unique=False)
    op.create_index("idx_digitized_features_job_id", "digitized_features", ["job_id"], unique=False)
    op.create_index(
        "idx_digitized_features_detected_object_id",
        "digitized_features",
        ["detected_object_id"],
        unique=False,
    )
    op.create_index("idx_digitized_features_created_by", "digitized_features", ["created_by"], unique=False)
    op.create_index(
        "idx_digitized_features_geometry",
        "digitized_features",
        ["geometry"],
        unique=False,
        mysql_prefix="SPATIAL",
    )

    op.create_table(
        "processing_logs",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column("job_id", sa.BigInteger(), nullable=False),
        sa.Column("stage", sa.String(length=100), nullable=False),
        sa.Column("message", sa.Text(), nullable=False),
        sa.Column("progress", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column(
            "log_level",
            sa.Enum("info", "warning", "error", name="log_level_enum"),
            server_default="info",
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(),
            server_default=sa.text("CURRENT_TIMESTAMP"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["job_id"],
            ["digitization_jobs.id"],
            name="fk_processing_logs_job_id",
            onupdate="CASCADE",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id"),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_unicode_ci",
        mysql_engine="InnoDB",
    )
    op.create_index("idx_processing_logs_job_id", "processing_logs", ["job_id"], unique=False)

    op.create_table(
        "export_history",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column("project_id", sa.BigInteger(), nullable=False),
        sa.Column("user_id", sa.BigInteger(), nullable=False),
        sa.Column(
            "export_format",
            sa.Enum("geojson", "shp", "gpkg", "kml", name="export_format_enum"),
            nullable=False,
        ),
        sa.Column("file_path", sa.String(length=500), nullable=False),
        sa.Column(
            "export_status",
            sa.Enum("processing", "completed", "failed", name="export_status_enum"),
            server_default="processing",
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(),
            server_default=sa.text("CURRENT_TIMESTAMP"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name="fk_export_history_project_id",
            onupdate="CASCADE",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name="fk_export_history_user_id",
            onupdate="CASCADE",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id"),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_unicode_ci",
        mysql_engine="InnoDB",
    )
    op.create_index("idx_export_history_project_id", "export_history", ["project_id"], unique=False)
    op.create_index("idx_export_history_user_id", "export_history", ["user_id"], unique=False)

    op.create_table(
        "project_collaborators",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column("project_id", sa.BigInteger(), nullable=False),
        sa.Column("user_id", sa.BigInteger(), nullable=False),
        sa.Column(
            "permission",
            sa.Enum("owner", "editor", "viewer", name="collaborator_permission_enum"),
            server_default="viewer",
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(),
            server_default=sa.text("CURRENT_TIMESTAMP"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name="fk_project_collaborators_project_id",
            onupdate="CASCADE",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name="fk_project_collaborators_user_id",
            onupdate="CASCADE",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("project_id", "user_id", name="uq_project_collaborators_project_user"),
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_unicode_ci",
        mysql_engine="InnoDB",
    )
    op.create_index("idx_project_collaborators_user_id", "project_collaborators", ["user_id"], unique=False)


def downgrade() -> None:
    op.drop_table("project_collaborators")
    op.drop_table("export_history")
    op.drop_table("processing_logs")
    op.drop_table("digitized_features")
    op.drop_table("detected_objects")
    op.drop_table("digitization_jobs")
    op.drop_table("uploaded_files")
    op.drop_table("projects")
    op.drop_table("users")
