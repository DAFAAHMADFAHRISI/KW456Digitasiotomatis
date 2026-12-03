"""Repository for Project queries."""

from typing import List, Optional

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.project import Project
from app.repositories.base import BaseRepository


class ProjectRepository(BaseRepository[Project]):
    """Data access methods for digitization projects."""

    def __init__(self, db: Session) -> None:
        super().__init__(Project, db)

    def get_by_code(self, project_code: str) -> Optional[Project]:
        """Find a project by its unique project_code."""
        stmt = select(Project).where(Project.project_code == project_code)
        return self.db.scalar(stmt)

    def list_by_user(self, user_id: int, offset: int = 0, limit: int = 50) -> List[Project]:
        """List projects owned by a specific user."""
        stmt = (
            select(Project)
            .where(Project.user_id == user_id)
            .offset(offset)
            .limit(limit)
        )
        return list(self.db.scalars(stmt).all())
