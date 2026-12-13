"""Minimize Håfa Baby Build 85 erased-entry markers to the retry fence (#1114).

Every Build 85 helper refuses a tombstoned mapping on its key and ``deleted_at`` before it reads
the request HMAC, lifecycle, revisions or personal generation. Once the personal entry or space is
gone (Baby-only erasure, or a purge from Recently Deleted), only that fence stays:

- Drops NOT NULL from ``personal_generation``, ``lifecycle_id``, ``wire_revision``,
  ``personal_revision`` and ``create_request_hmac``. Their checks still hold for non-null values.
- ``ck_baby_b85_map_live_metadata`` keeps them required on every row that still points at an
  entry, so live and retired mappings keep the 075 invariants.
- A BEFORE INSERT OR UPDATE trigger, firing after 075's guard, clears them and both personal
  pointers on a tombstone missing its entry or space, and sets both timestamps to ``deleted_at``.
  It runs on every later update too, so cleared metadata can't come back.

Compatibility:
- No backfill. A marker erased before 076 keeps its metadata until an approved cleanup.
- Code from before this change writes every column on live rows and reads none of them on a
  tombstone, so it works before and after 076. The 075 guard and its verification are unchanged.
- Requires migration 075 and a named ``MIGRATION_076_RESTORE_POINT`` in production.

Rollback:
- ``revert_migration`` drops the trigger, its function, the check and the version marker. The
  columns stay nullable, because minimized markers can't take their values back; older code
  tolerates that.
"""

import asyncio

from sqlalchemy import text

from app.config import get_settings
from app.db.database import engine
from migrations._baby_expand import finish, prepare, verify

VERSION = 76
PREDECESSOR = 75

MINIMIZED_COLUMNS = (
    "personal_generation",
    "lifecycle_id",
    "wire_revision",
    "personal_revision",
    "create_request_hmac",
)

DDL = (
    "ALTER TABLE baby_labor_build85_mappings "
    + ", ".join(f"ALTER COLUMN {name} DROP NOT NULL" for name in MINIMIZED_COLUMNS),
    """ALTER TABLE baby_labor_build85_mappings ADD CONSTRAINT ck_baby_b85_map_live_metadata CHECK (
        (personal_record_id IS NULL AND personal_space_id IS NULL)
        OR (personal_generation IS NOT NULL AND lifecycle_id IS NOT NULL AND wire_revision IS NOT NULL
            AND personal_revision IS NOT NULL AND create_request_hmac IS NOT NULL))""",
)

MINIMIZE_BODY = """
BEGIN
    IF NEW.deleted_at IS NOT NULL AND (NEW.personal_record_id IS NULL OR NEW.personal_space_id IS NULL) THEN
        NEW.personal_record_id := NULL;
        NEW.personal_space_id := NULL;
        NEW.personal_generation := NULL;
        NEW.lifecycle_id := NULL;
        NEW.wire_revision := NULL;
        NEW.personal_revision := NULL;
        NEW.create_request_hmac := NULL;
        NEW.created_at := NEW.deleted_at;
        NEW.updated_at := NEW.deleted_at;
    END IF;
    RETURN NEW;
END;
"""
MINIMIZE_FUNCTION = (
    "CREATE FUNCTION public.baby_labor_b85_minimize_marker() RETURNS trigger LANGUAGE plpgsql AS $$%s$$"
    % MINIMIZE_BODY
)
# Same-timing triggers fire by name: baby_labor_b85_guard tombstones first, then this clears.
MINIMIZE_TRIGGER = """
CREATE TRIGGER baby_labor_b85_minimize BEFORE INSERT OR UPDATE ON public.baby_labor_build85_mappings
FOR EACH ROW EXECUTE FUNCTION public.baby_labor_b85_minimize_marker()"""

COLUMNS = {
    "baby_labor_build85_mappings": {
        "personal_generation": "int4",
        "lifecycle_id": "uuid",
        "wire_revision": "int4",
        "personal_revision": "int4",
        "create_request_hmac": "varchar",
    },
}
CONSTRAINTS = {"baby_labor_build85_mappings": ("ck_baby_b85_map_live_metadata",)}


async def run_migration(*, configured=None, migration_engine=None):
    configured = configured or get_settings()
    if not getattr(configured, "baby_api_enabled", False):
        return
    async with (migration_engine or engine).begin() as db:
        recorded = await prepare(db, configured, VERSION, PREDECESSOR)
        if not recorded:
            for ddl in DDL:
                await db.execute(text(ddl))
            await db.execute(text(MINIMIZE_FUNCTION))
            await db.execute(text(MINIMIZE_TRIGGER))
        await verify(db, COLUMNS, CONSTRAINTS, ())
        nullable = await db.scalar(text("""
            SELECT count(*) FROM pg_attribute
            WHERE attrelid='public.baby_labor_build85_mappings'::regclass
              AND attname = ANY(:names) AND NOT attisdropped AND NOT attnotnull
        """), {"names": list(MINIMIZED_COLUMNS)})
        if nullable != len(MINIMIZED_COLUMNS):
            raise RuntimeError("Baby schema drift: build85 marker columns")
        if not await db.scalar(text("""
            SELECT EXISTS(SELECT 1 FROM pg_trigger
                WHERE tgrelid='public.baby_labor_build85_mappings'::regclass
                  AND tgname='baby_labor_b85_minimize' AND tgenabled IN ('O','A')
                  AND tgfoid=to_regprocedure('public.baby_labor_b85_minimize_marker()')
                  AND tgtype=23 AND tgattr=''::int2vector AND tgqual IS NULL)
        """)):
            raise RuntimeError("Baby schema drift: build85 marker trigger")
        body = await db.scalar(text("""
            SELECT prosrc FROM pg_proc
            WHERE oid=to_regprocedure('public.baby_labor_b85_minimize_marker()')
              AND prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql')
        """))
        if body != MINIMIZE_BODY:
            raise RuntimeError("Baby schema drift: build85 marker function")
        await finish(db, VERSION, "Baby labor build 85 minimal markers")


async def revert_migration(*, migration_engine=None):
    async with (migration_engine or engine).begin() as db:
        await db.execute(text("SET LOCAL lock_timeout = '5s'"))
        await db.execute(text("SELECT pg_advisory_xact_lock(7340051)"))
        await db.execute(text("DROP TRIGGER IF EXISTS baby_labor_b85_minimize ON baby_labor_build85_mappings"))
        await db.execute(text("DROP FUNCTION IF EXISTS public.baby_labor_b85_minimize_marker()"))
        await db.execute(text(
            "ALTER TABLE IF EXISTS baby_labor_build85_mappings DROP CONSTRAINT IF EXISTS ck_baby_b85_map_live_metadata"))
        await db.execute(text("DELETE FROM schema_migrations WHERE version = :version"), {"version": VERSION})


if __name__ == "__main__":
    asyncio.run(run_migration())
