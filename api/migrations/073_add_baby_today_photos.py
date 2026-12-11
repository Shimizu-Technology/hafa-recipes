"""Today's photos, one list per baby that its parents share (today.py). Not mapped in the ORM, so running code is unaffected.

Two columns on baby_children, applied while the old code runs, which never reads or sends them: an API rolled back from
shared Today can't put the list in front of a caregiver. Until this has run, today.py checks for `today_revision` and
each person keeps her own list in her profile, as before. Both defaults are constants, so adding them rewrites no rows.
Only parents read them, through `child_response`'s `today_photos` and `today_revision`.

An earlier draft of #1079 kept the list in `details` (development databases only, never production). Each run moves any
such list here and takes it out of `details`, so `details` never carries it.

Needs 069 only, so it runs before or after 072 (Recently Deleted).

`revert_migration` drops both columns again, and the code goes back to each person's profile list on its own. Every
shared list is lost: each parent keeps the copy her profile last stored, from a client-3 bootstrap POST or an older
build's Today save (a GET bootstrap doesn't store one, so it can be older than what she last saw), which is what the
profile list holds from then on.
"""
import asyncio

from sqlalchemy import text

from app.config import get_settings
from app.db.database import engine
from migrations._baby_expand import finish, prepare, verify

DDL = (
    "ALTER TABLE baby_children ADD COLUMN IF NOT EXISTS today_photos JSONB NOT NULL DEFAULT '[]'::jsonb",
    "ALTER TABLE baby_children ADD COLUMN IF NOT EXISTS today_revision INTEGER NOT NULL DEFAULT 0",
)
# The earlier draft's list, where the column hasn't one yet. Every column on the right is read as it was before the update.
CARRY = """UPDATE baby_children SET
    today_photos = CASE WHEN today_revision = 0 AND jsonb_typeof(details -> 'today_photos') = 'array'
        THEN details -> 'today_photos' ELSE today_photos END,
    today_revision = CASE WHEN today_revision = 0 AND jsonb_typeof(details -> 'today_revision') = 'number'
        THEN (details ->> 'today_revision')::numeric::int ELSE today_revision END,
    details = details - 'today_photos' - 'today_revision'
    WHERE details ? 'today_photos' OR details ? 'today_revision'"""
COLUMNS = {"baby_children": {"today_photos": "jsonb", "today_revision": "int4"}}


async def run_migration(*, configured=None, migration_engine=None):
    configured = configured or get_settings()
    if not getattr(configured, "baby_api_enabled", False):
        return
    async with (migration_engine or engine).begin() as db:
        recorded = await prepare(db, configured, 73, 69)
        if not recorded:
            for ddl in DDL:
                await db.execute(text(ddl))
        await verify(db, COLUMNS, {}, ())
        await db.execute(text(CARRY))
        await finish(db, 73, "Baby today photos")


async def revert_migration(*, migration_engine=None):
    async with (migration_engine or engine).begin() as db:
        await db.execute(text("SET LOCAL lock_timeout = '5s'"))
        await db.execute(text("ALTER TABLE baby_children DROP COLUMN IF EXISTS today_photos, "
                              "DROP COLUMN IF EXISTS today_revision"))
        await db.execute(text("DELETE FROM schema_migrations WHERE version = 73"))


if __name__ == "__main__":
    asyncio.run(run_migration())
