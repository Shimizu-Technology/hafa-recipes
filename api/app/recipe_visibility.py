"""The account's default visibility for a new recipe (migration 071).

The column isn't mapped on AppUser: the ORM writes every mapped column when it creates an account, which would fail
until 071 has run. Everything here reads and writes it through this table construct, after checking it exists.
"""

from typing import Literal

from sqlalchemy import String, column, select, table, text, update
from sqlalchemy.ext.asyncio import AsyncSession

MIGRATION_NAME = "account default recipe visibility"
Visibility = Literal["public", "private"]
app_users = table("app_users", column("id", String), column("default_recipe_visibility", String))


async def supports_default_visibility(db: AsyncSession) -> bool:
    if "default_visibility_supported" not in db.info:
        db.info["default_visibility_supported"] = bool(await db.scalar(text("""
            SELECT EXISTS (
                SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('app_users')
                AND attname = 'default_recipe_visibility' AND NOT attisdropped
            )
        """)))
    return db.info["default_visibility_supported"]


async def chosen_default_visibility(db: AsyncSession, user_id: str) -> Visibility | None:
    """The person's saved choice, or None when they never chose (or 071 hasn't run)."""
    if not await supports_default_visibility(db):
        return None
    return await db.scalar(select(app_users.c.default_recipe_visibility).where(app_users.c.id == user_id))


async def account_default_visibility(db: AsyncSession, user_id: str) -> tuple[bool, Visibility | None]:
    """Whether the account exists, and its saved choice (None when unset or before 071), in one query."""
    if not await supports_default_visibility(db):
        return await db.scalar(select(app_users.c.id).where(app_users.c.id == user_id)) is not None, None
    row = (await db.execute(
        select(app_users.c.id, app_users.c.default_recipe_visibility).where(app_users.c.id == user_id)
    )).one_or_none()
    return row is not None, row.default_recipe_visibility if row else None


async def save_default_visibility(
    db: AsyncSession, user_id: str, visibility: Visibility, *, only_if_unset: bool = False
) -> Visibility | None:
    """Save the choice and return what the account holds afterwards. The caller commits."""
    statement = update(app_users).where(app_users.c.id == user_id)
    if only_if_unset:
        statement = statement.where(app_users.c.default_recipe_visibility.is_(None))
    await db.execute(statement.values(default_recipe_visibility=visibility))
    return await db.scalar(select(app_users.c.default_recipe_visibility).where(app_users.c.id == user_id))


async def new_recipe_is_public(db: AsyncSession, user_id: str, requested: bool | None) -> bool:
    """An explicit request wins. Otherwise the account default applies, and unset means public."""
    if requested is not None:
        return requested
    return await chosen_default_visibility(db, user_id) != "private"
