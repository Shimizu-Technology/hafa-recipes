"""Additive Håfa Baby Build 85 private check mapping storage (#1114).

Creates one isolated table not listed in ``BABY_TABLES``, with zero backfill and no changes
to existing Baby tables, routes, or runtime startup checks:

- ``baby_labor_build85_mappings``: durable content-free compatibility mapping keyed by
  ``(app_user_id, family_space_id, family_generation, record_id)`` to the same-ID personal
  record and personal space/generation, with lifecycle_id, wire/personal revisions,
  create_request_hmac, and an irreversible deletion tombstone.

Pre-migration safety:
- Running code before 075 never queries this table and checks
  ``build85_mapping_storage_available()`` via ``to_regclass`` before enabling reads/writes.
- Requires migration 074 and a named ``MIGRATION_075_RESTORE_POINT`` in production.
- Baby-only erasure clears the personal space reference but retains the family retry fence.
- ``personal_record_id`` uses ``ON DELETE SET NULL`` plus a BEFORE UPDATE guard trigger so
  physical removal of the personal ``baby_records`` row preserves the tombstone against
  stale Build 85 create replays, while ``app_user_id`` cascades on account erase.

Rollback:
- Reverting destroys Build 85 compatibility mappings and deletion tombstones. Only revert
  before writes or with an approved recovery plan.
- A code rollback leaves this additive table harmlessly unused by older code.
- Use ``revert_migration`` for schema rollback. It removes the table, the guard trigger
  and function, and the version marker.
"""

import asyncio

from sqlalchemy import text

from app.config import get_settings
from app.db.database import engine
from migrations._baby_expand import finish, prepare, verify

VERSION = 75
PREDECESSOR = 74

DDL = (
    """CREATE TABLE IF NOT EXISTS baby_labor_build85_mappings (
        app_user_id VARCHAR(64) NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
        family_space_id UUID NOT NULL REFERENCES baby_spaces(id) ON DELETE CASCADE,
        family_generation INTEGER NOT NULL,
        record_id UUID NOT NULL,
        personal_record_id UUID REFERENCES baby_records(id) ON DELETE SET NULL,
        personal_space_id UUID REFERENCES baby_spaces(id) ON DELETE SET NULL,
        personal_generation INTEGER NOT NULL,
        lifecycle_id UUID NOT NULL,
        wire_revision INTEGER NOT NULL DEFAULT 1,
        personal_revision INTEGER NOT NULL DEFAULT 1,
        create_request_hmac VARCHAR(64) NOT NULL,
        deleted_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (app_user_id, family_space_id, family_generation, record_id),
        CONSTRAINT ck_baby_b85_map_family_gen CHECK (family_generation > 0),
        CONSTRAINT ck_baby_b85_map_personal_gen CHECK (personal_generation > 0),
        CONSTRAINT ck_baby_b85_map_distinct_spaces CHECK (personal_space_id <> family_space_id),
        CONSTRAINT ck_baby_b85_map_same_record_id CHECK (personal_record_id IS NULL OR personal_record_id = record_id),
        CONSTRAINT ck_baby_b85_map_tombstone_on_missing_record CHECK ((personal_record_id IS NOT NULL AND personal_space_id IS NOT NULL) OR deleted_at IS NOT NULL),
        CONSTRAINT ck_baby_b85_map_wire_rev CHECK (wire_revision > 0),
        CONSTRAINT ck_baby_b85_map_personal_rev CHECK (personal_revision > 0),
        CONSTRAINT ck_baby_b85_map_hmac_len CHECK (create_request_hmac ~ '^[0-9a-f]{64}$'))""",
    "CREATE INDEX IF NOT EXISTS ix_baby_b85_map_personal ON baby_labor_build85_mappings(app_user_id, personal_space_id, personal_generation, record_id)",
    "CREATE INDEX IF NOT EXISTS ix_baby_b85_map_personal_record ON baby_labor_build85_mappings(personal_record_id) WHERE personal_record_id IS NOT NULL",
)

# Keep tombstones irreversible while permitting FK ON DELETE SET NULL on
# personal_record_id when the personal baby_records row is physically purged.
GUARD_BODY = """
BEGIN
    IF OLD.deleted_at IS NOT NULL THEN
        IF NEW.deleted_at IS NULL
           OR NEW.deleted_at <> OLD.deleted_at
           OR NEW.app_user_id <> OLD.app_user_id
           OR NEW.family_space_id <> OLD.family_space_id
           OR NEW.family_generation <> OLD.family_generation
           OR NEW.record_id <> OLD.record_id
           OR (NEW.personal_space_id IS NOT NULL AND NEW.personal_space_id IS DISTINCT FROM OLD.personal_space_id)
           OR NEW.personal_generation <> OLD.personal_generation
           OR NEW.lifecycle_id <> OLD.lifecycle_id
           OR NEW.wire_revision <> OLD.wire_revision
           OR NEW.personal_revision <> OLD.personal_revision
           OR NEW.create_request_hmac <> OLD.create_request_hmac
           OR (NEW.personal_record_id IS NOT NULL AND NEW.personal_record_id IS DISTINCT FROM OLD.personal_record_id)
        THEN
            RAISE EXCEPTION 'Build 85 mapping tombstone is irreversible';
        END IF;
        RETURN NEW;
    END IF;
    IF (NEW.personal_record_id IS NULL OR NEW.personal_space_id IS NULL) AND NEW.deleted_at IS NULL THEN
        NEW.deleted_at := now();
        NEW.updated_at := now();
    END IF;
    RETURN NEW;
END;
"""
GUARD_FUNCTION = (
    "CREATE FUNCTION public.baby_labor_b85_mapping_guard() RETURNS trigger LANGUAGE plpgsql AS $$%s$$"
    % GUARD_BODY
)
GUARD_TRIGGER = """
CREATE TRIGGER baby_labor_b85_guard BEFORE UPDATE ON public.baby_labor_build85_mappings
FOR EACH ROW EXECUTE FUNCTION public.baby_labor_b85_mapping_guard()"""

COLUMNS = {
    "baby_labor_build85_mappings": {
        "app_user_id": "varchar",
        "family_space_id": "uuid",
        "family_generation": "int4",
        "record_id": "uuid",
        "personal_record_id": "uuid",
        "personal_space_id": "uuid",
        "personal_generation": "int4",
        "lifecycle_id": "uuid",
        "wire_revision": "int4",
        "personal_revision": "int4",
        "create_request_hmac": "varchar",
        "deleted_at": "timestamptz",
        "created_at": "timestamptz",
        "updated_at": "timestamptz",
    },
}

CONSTRAINTS = {
    "baby_labor_build85_mappings": (
        "baby_labor_build85_mappings_pkey",
        "ck_baby_b85_map_family_gen",
        "ck_baby_b85_map_personal_gen",
        "ck_baby_b85_map_distinct_spaces",
        "ck_baby_b85_map_same_record_id",
        "ck_baby_b85_map_tombstone_on_missing_record",
        "ck_baby_b85_map_wire_rev",
        "ck_baby_b85_map_personal_rev",
        "ck_baby_b85_map_hmac_len",
    ),
}

INDEXES = (
    "ix_baby_b85_map_personal",
    "ix_baby_b85_map_personal_record",
)


async def run_migration(*, configured=None, migration_engine=None):
    configured = configured or get_settings()
    if not getattr(configured, "baby_api_enabled", False):
        return
    async with (migration_engine or engine).begin() as db:
        recorded = await prepare(db, configured, VERSION, PREDECESSOR)
        if not recorded:
            for ddl in DDL:
                await db.execute(text(ddl))
            await db.execute(text(GUARD_FUNCTION))
            await db.execute(text(GUARD_TRIGGER))
        await verify(db, COLUMNS, CONSTRAINTS, INDEXES)
        pkey = await db.scalar(text("""
            SELECT pg_get_constraintdef(oid) FROM pg_constraint
            WHERE conrelid='public.baby_labor_build85_mappings'::regclass
              AND conname='baby_labor_build85_mappings_pkey'
        """))
        if pkey != "PRIMARY KEY (app_user_id, family_space_id, family_generation, record_id)":
            raise RuntimeError("Baby schema drift: build85 mapping primary key")
        if not await db.scalar(text("""
            SELECT EXISTS(SELECT 1 FROM pg_trigger
                WHERE tgrelid='public.baby_labor_build85_mappings'::regclass
                  AND tgname='baby_labor_b85_guard' AND tgenabled IN ('O','A')
                  AND tgfoid=to_regprocedure('public.baby_labor_b85_mapping_guard()')
                  AND tgtype=19 AND tgattr=''::int2vector AND tgqual IS NULL)
            AND EXISTS(SELECT 1 FROM pg_constraint
                WHERE conrelid='public.baby_labor_build85_mappings'::regclass
                  AND confrelid='public.baby_spaces'::regclass AND contype='f'
                  AND convalidated AND confdeltype='c'
                  AND conkey=ARRAY[(SELECT attnum FROM pg_attribute
                      WHERE attrelid=conrelid AND attname='family_space_id' AND NOT attisdropped)]
                  AND confkey=ARRAY[(SELECT attnum FROM pg_attribute
                      WHERE attrelid=confrelid AND attname='id' AND NOT attisdropped)])
            AND EXISTS(SELECT 1 FROM pg_constraint
                WHERE conrelid='public.baby_labor_build85_mappings'::regclass
                  AND confrelid='public.baby_spaces'::regclass AND contype='f'
                  AND convalidated AND confdeltype='n'
                  AND conkey=ARRAY[(SELECT attnum FROM pg_attribute
                      WHERE attrelid=conrelid AND attname='personal_space_id' AND NOT attisdropped AND NOT attnotnull)]
                  AND confkey=ARRAY[(SELECT attnum FROM pg_attribute
                      WHERE attrelid=confrelid AND attname='id' AND NOT attisdropped)])
            AND EXISTS(SELECT 1 FROM pg_constraint
                WHERE conrelid='public.baby_labor_build85_mappings'::regclass
                  AND confrelid='public.baby_records'::regclass AND contype='f'
                  AND convalidated AND confdeltype='n'
                  AND conkey=ARRAY[(SELECT attnum FROM pg_attribute
                      WHERE attrelid=conrelid AND attname='personal_record_id' AND NOT attisdropped AND NOT attnotnull)]
                  AND confkey=ARRAY[(SELECT attnum FROM pg_attribute
                      WHERE attrelid=confrelid AND attname='id' AND NOT attisdropped)])
            AND EXISTS(SELECT 1 FROM pg_constraint
                WHERE conrelid='public.baby_labor_build85_mappings'::regclass
                  AND confrelid='public.app_users'::regclass AND contype='f'
                  AND convalidated AND confdeltype='c'
                  AND conkey=ARRAY[(SELECT attnum FROM pg_attribute
                      WHERE attrelid=conrelid AND attname='app_user_id' AND NOT attisdropped)]
                  AND confkey=ARRAY[(SELECT attnum FROM pg_attribute
                      WHERE attrelid=confrelid AND attname='id' AND NOT attisdropped)])
        """)):
            raise RuntimeError("Baby schema drift: build85 mapping guard or foreign keys")
        body = await db.scalar(text("""
            SELECT prosrc FROM pg_proc
            WHERE oid=to_regprocedure('public.baby_labor_b85_mapping_guard()')
              AND prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql')
        """))
        if body != GUARD_BODY:
            raise RuntimeError("Baby schema drift: build85 mapping guard function")
        await finish(db, VERSION, "Baby labor build 85 mappings")


async def revert_migration(*, migration_engine=None):
    async with (migration_engine or engine).begin() as db:
        await db.execute(text("SET LOCAL lock_timeout = '5s'"))
        await db.execute(text("SELECT pg_advisory_xact_lock(7340051)"))
        await db.execute(text("DROP TABLE IF EXISTS baby_labor_build85_mappings"))
        await db.execute(text("DROP FUNCTION IF EXISTS public.baby_labor_b85_mapping_guard()"))
        await db.execute(text("DELETE FROM schema_migrations WHERE version = :version"), {"version": VERSION})


if __name__ == "__main__":
    asyncio.run(run_migration())
