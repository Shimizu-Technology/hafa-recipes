"""Let baby_records hold the ``spit_up`` kind: spit-up and vomit, logged beside the feed it followed.

Widens ``ck_baby_record_kind`` as 055 did, in one transaction. No table, column or row changes, and every kind it
allowed before is still allowed.

Pre-migration safety:
- Running code asks the constraint itself before saving a ``spit_up`` (``lifecycle.kind_storable``) and answers a
  retryable 503 until it's widened. ``BABY_NEW_KINDS_ENABLED`` can't say so: it was already on, for 055's kinds.
- Requires migration 077 and a named ``MIGRATION_079_RESTORE_POINT`` in production. 078 is reserved for video uploads
  (#1311), which this doesn't touch, so the two can be applied in either order. 077 in turn needs 073 and not the labor
  storage migrations 074-076, so this doesn't wait for those either. Apply it alone, not through ``migrations.run``:
  ``python -m migrations.079_add_baby_spit_up_kind``.

Rollback:
- Roll the API back and leave the wider constraint: older code never writes the kind, so it changes nothing there.
- ``revert_migration`` narrows it again, and refuses while any ``spit_up`` row exists, a deleted one included. It never
  deletes a family's entries.
"""

import asyncio
import importlib

from sqlalchemy import text

from app.config import get_settings
from app.db.database import engine
from migrations._baby_expand import finish, prepare

VERSION = 79
PREDECESSOR = 77
EARLIER_KINDS = importlib.import_module("migrations.055_expand_baby_record_kinds").KINDS
KINDS = (*EARLIER_KINDS, "spit_up")


async def allow(db, kinds):
    allowed = ",".join(f"'{kind}'" for kind in kinds)
    await db.execute(text("ALTER TABLE baby_records DROP CONSTRAINT ck_baby_record_kind"))
    await db.execute(text(
        f"ALTER TABLE baby_records ADD CONSTRAINT ck_baby_record_kind CHECK (kind IN ({allowed})) NOT VALID"
    ))
    await db.execute(text("ALTER TABLE baby_records VALIDATE CONSTRAINT ck_baby_record_kind"))


async def run_migration(*, configured=None, migration_engine=None):
    configured = configured or get_settings()
    if not getattr(configured, "baby_api_enabled", False):
        return
    async with (migration_engine or engine).begin() as db:
        if not await prepare(db, configured, VERSION, PREDECESSOR):
            await allow(db, KINDS)
        definition = await db.scalar(text("""SELECT pg_get_constraintdef(oid) FROM pg_constraint
            WHERE conrelid='baby_records'::regclass AND conname='ck_baby_record_kind' AND contype='c' AND convalidated"""))
        if not definition or any(f"'{kind}'" not in definition for kind in KINDS):
            raise RuntimeError("Baby079 schema drift: record kinds constraint")
        await finish(db, VERSION, "Baby spit-up record kind")


async def revert_migration(*, migration_engine=None):
    async with (migration_engine or engine).begin() as db:
        await db.execute(text("SET LOCAL lock_timeout = '5s'"))
        await db.execute(text("SELECT pg_advisory_xact_lock(7340051)"))
        # Held to the end, so no entry is saved between the count and the narrower constraint.
        await db.execute(text("LOCK TABLE baby_records IN ACCESS EXCLUSIVE MODE"))
        if await db.scalar(text("SELECT EXISTS(SELECT 1 FROM baby_records WHERE kind='spit_up')")):
            raise RuntimeError("Baby079 can't be reverted: spit_up entries exist. Leave the wider constraint in place")
        await allow(db, EARLIER_KINDS)
        await db.execute(text("DELETE FROM schema_migrations WHERE version=:version"), {"version": VERSION})


if __name__ == "__main__":
    asyncio.run(run_migration())
