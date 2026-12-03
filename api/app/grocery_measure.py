"""Optional Recipes planning and shopping measure."""

from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import delete, select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.grocery import GroceryCheckoff, GroceryItem

CHST = ZoneInfo("Pacific/Guam")
MIGRATION_NAME = "weekly planned and shopped measure"


def chst_today() -> date:
    return datetime.now(CHST).date()


def week_start(day: date) -> date:
    return day - timedelta(days=day.weekday())


async def supports_grocery_measure(db: AsyncSession) -> bool:
    if "grocery_measure_supported" not in db.info:
        db.info["grocery_measure_supported"] = bool(
            await db.scalar(
                text("""
            SELECT to_regclass('grocery_checkoffs') IS NOT NULL AND EXISTS (
                SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('grocery_items')
                AND attname = 'added_from_plan' AND atttypid = 'boolean'::regtype
                AND NOT attisdropped
            )
        """)
            )
        )
    return db.info["grocery_measure_supported"]


async def set_item_checked(db: AsyncSession, item: GroceryItem, checked: bool) -> None:
    """Update the item and its evidence under the caller's grocery list lock."""
    if item.checked == checked:
        return
    item.checked = checked
    if not await supports_grocery_measure(db):
        return
    if checked:
        origin = await db.scalar(
            select(GroceryItem.added_from_plan).where(GroceryItem.id == item.id)
        )
        record = insert(GroceryCheckoff).values(
            list_id=item.list_id,
            item_id=item.id,
            week_start=week_start(chst_today()),
            added_from_plan=origin,
        )
        await db.execute(
            record.on_conflict_do_update(
                index_elements=[GroceryCheckoff.list_id, GroceryCheckoff.item_id],
                set_={
                    "week_start": record.excluded.week_start,
                    "added_from_plan": record.excluded.added_from_plan,
                },
            )
        )
    else:
        await db.execute(
            delete(GroceryCheckoff).where(
                GroceryCheckoff.list_id == item.list_id,
                GroceryCheckoff.item_id == item.id,
            )
        )
