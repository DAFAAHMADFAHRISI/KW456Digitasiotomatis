"""SQLAlchemy ORM model for project_collaborators."""

from datetime import datetime
from typing import TYPE_CHECKING

from sqlalchemy import BigInteger, Enum, ForeignKey, Index, TIMESTAMP, UniqueConstraint, text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base
from app.models.enums import CollaboratorPermission

if TYPE_CHECKING:
    from app.models.project import Project
    from app.models.user import User


class ProjectCollaborator(Base):
    """Project access control mapping users to projects."""

    __tablename__ = "project_collaborators"
    __table_args__ = (
        UniqueConstraint(
            "project_id", "user_id", name="uq_project_collaborators_project_user"
        ),
        Index("idx_project_collaborators_user_id", "user_id"),
        {
            "mysql_engine": "InnoDB",
            "mysql_charset": "utf8mb4",
            "mysql_collate": "utf8mb4_unicode_ci",
        },
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    project_id: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("projects.id", ondelete="CASCADE", onupdate="CASCADE"),
        nullable=False,
    )
    user_id: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("users.id", ondelete="CASCADE", onupdate="CASCADE"),
        nullable=False,
    )
    permission: Mapped[CollaboratorPermission] = mapped_column(
        Enum(CollaboratorPermission, name="collaborator_permission_enum"),
        nullable=False,
        default=CollaboratorPermission.viewer,
        server_default=CollaboratorPermission.viewer.value,
    )
    created_at: Mapped[datetime] = mapped_column(
        TIMESTAMP, nullable=False, server_default=text("CURRENT_TIMESTAMP")
    )

    project: Mapped["Project"] = relationship(back_populates="collaborators")
    user: Mapped["User"] = relationship(back_populates="collaborations")
