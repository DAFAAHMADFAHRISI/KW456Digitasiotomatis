"""Generic CRUD repository base class."""

from typing import Generic, List, Optional, Type, TypeVar

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database import Base

ModelType = TypeVar("ModelType", bound=Base)


class BaseRepository(Generic[ModelType]):
    """Reusable SQLAlchemy CRUD repository."""

    def __init__(self, model: Type[ModelType], db: Session) -> None:
        self.model = model
        self.db = db

    def get_by_id(self, record_id: int) -> Optional[ModelType]:
        """Fetch a single record by primary key."""
        return self.db.get(self.model, record_id)

    def list_all(self, offset: int = 0, limit: int = 100) -> List[ModelType]:
        """List records with pagination."""
        stmt = select(self.model).offset(offset).limit(limit)
        return list(self.db.scalars(stmt).all())

    def add(self, instance: ModelType) -> ModelType:
        """Stage a new model instance in the current session."""
        self.db.add(instance)
        self.db.flush()
        self.db.refresh(instance)
        return instance

    def delete(self, instance: ModelType) -> None:
        """Delete a model instance from the current session."""
        self.db.delete(instance)
        self.db.flush()
