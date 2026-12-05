"""A family's doctor and delivery contacts, kept once on its space. Not mapped in the ORM, so running code is unaffected.

Three columns, applied while the old code runs, which doesn't read them. Until it has run, each parent keeps their own
contacts in their profile, as before (contacts.py checks). Nothing is copied here: a family whose record is still at
revision 0 shows its parents' own saves until the first save writes it (contacts.seeded).
`contacts_epoch` defaults to `gen_random_uuid()` (built into PostgreSQL 13 and later; Neon runs 17), so every space,
existing or created later, has a random epoch from the start, and nothing ever changes it. That default is volatile, so
adding the column rewrites `baby_spaces` and its indexes once. The 5s lock timeout only limits waiting for the lock: once
it's held, reads and writes of `baby_spaces` wait for the whole rewrite. That's short here, since the table has a row per
person and family. A newer build's save names the epoch with the revision, so once a revert and a second run start the
revisions over, with new epochs, a draft typed against revision 0 or 2 before the revert can't match a new revision 0
or 2.
`revert_migration` drops all three columns again, and the code goes back to profiles on its own.
"""
import asyncio

from sqlalchemy import text

from app.config import get_settings
from app.db.database import engine
from migrations._baby_expand import finish, prepare, verify

DDL = (
    "ALTER TABLE baby_spaces ADD COLUMN IF NOT EXISTS contacts JSONB NOT NULL DEFAULT '{}'::jsonb",
    "ALTER TABLE baby_spaces ADD COLUMN IF NOT EXISTS contacts_revision INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE baby_spaces ADD COLUMN IF NOT EXISTS contacts_epoch UUID NOT NULL DEFAULT gen_random_uuid()",
)
COLUMNS = {"baby_spaces": {"contacts": "jsonb", "contacts_revision": "int4", "contacts_epoch": "uuid"}}


async def run_migration(*, configured=None, migration_engine=None):
    configured = configured or get_settings()
    if not getattr(configured, "baby_api_enabled", False):
        return
    async with (migration_engine or engine).begin() as db:
        recorded = await prepare(db, configured, 69, 68)
        if not recorded:
            for ddl in DDL:
                await db.execute(text(ddl))
        await verify(db, COLUMNS, {}, ())
        await finish(db, 69, "Baby family contacts")


async def revert_migration(*, migration_engine=None):
    """Back to contacts in profiles. Every family contact saved since 069 ran is lost: the restore point is taken before 069,
    so it doesn't have them. Each parent's own profile copy stays. Before reverting, export them to a private file outside the
    repository, e.g. `\\copy (SELECT id AS space_id, contacts, contacts_revision, contacts_epoch FROM baby_spaces WHERE contacts <> '{}'::jsonb
    OR contacts_revision > 0) TO 'baby-family-contacts.csv' CSV HEADER` from psql (docs/hafa-baby/ROADMAP.md, care contacts).
    """
    async with (migration_engine or engine).begin() as db:
        await db.execute(text("SET LOCAL lock_timeout = '5s'"))
        await db.execute(text("ALTER TABLE baby_spaces DROP COLUMN IF EXISTS contacts, DROP COLUMN IF EXISTS contacts_revision, "
                              "DROP COLUMN IF EXISTS contacts_epoch"))
        await db.execute(text("DELETE FROM schema_migrations WHERE version = 69"))


if __name__ == "__main__":
    asyncio.run(run_migration())
