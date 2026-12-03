"""Per-user ingredient price cache and paid call reservations."""

from sqlalchemy import Boolean, DateTime, ForeignKey, Index, Integer, String, func
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.database import Base


class RecipeIngredientCost(Base):
    __tablename__ = "recipe_ingredient_costs"

    user_id: Mapped[str] = mapped_column(String(64), ForeignKey("app_users.id", ondelete="CASCADE"), primary_key=True)
    input_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    attempt_id = mapped_column(UUID(as_uuid=True), nullable=False)
    started_at = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    finished: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    cents: Mapped[int | None] = mapped_column(Integer)

    __table_args__ = (Index("ix_recipe_ingredient_costs_user_started", "user_id", "started_at"),)
