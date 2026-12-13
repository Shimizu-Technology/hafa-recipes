"""Additive Håfa Baby labor storage groundwork (#1114).

Creates three isolated tables not listed in ``BABY_TABLES``, with zero backfill and no changes
to existing Baby tables, routes, or runtime startup checks:

- ``baby_labor_associations``: author-scoped index linking a private personal journal original
  (which keeps ``child_id = NULL`` for family children) to an accessible child, space/generation,
  nullable immutable shared arrival ``visit_id``, ``phase``, and ``time_precision``.
- ``baby_labor_revisions``: append-only immutable revision log recording actor, source revision,
  audience, lifecycle_id, operation_id, and canonical content digest.
- ``baby_labor_receipts``: content-free operation replay receipts keyed uniquely by
  ``(app_user_id, generation, operation_id)`` with request fingerprint, lifecycle_id,
  and retirement support so altered retries are rejected and deleted records are never revived.

Pre-migration safety:
- Running code before 074 never queries these tables and checks ``labor_storage_available()``
  via ``to_regclass`` before enabling any future labor storage reads/writes.
- Requires migration 073 and a named ``MIGRATION_074_RESTORE_POINT`` in production.

Rollback:
- Reverting destroys history, visit links and retry protection. Only revert before writes
  or with an approved recovery plan.
- A code rollback leaves these three additive tables harmlessly unused by older code.
- To remove the tables as well after a code rollback: call ``revert_migration`` (or drop
  ``baby_labor_receipts``, ``baby_labor_revisions``, ``baby_labor_associations`` and delete
  ``version = 74`` from ``schema_migrations``). No existing table references them.
"""

import asyncio

from sqlalchemy import text

from app.config import get_settings
from app.db.database import engine
from migrations._baby_expand import finish, prepare, verify

VERSION = 74
PREDECESSOR = 73

DDL = (
    """CREATE TABLE IF NOT EXISTS baby_labor_associations (
        record_id UUID PRIMARY KEY REFERENCES baby_records(id) ON DELETE CASCADE,
        app_user_id VARCHAR(64) NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
        personal_space_id UUID NOT NULL REFERENCES baby_spaces(id) ON DELETE CASCADE,
        personal_generation INTEGER NOT NULL,
        child_id UUID NOT NULL REFERENCES baby_children(id) ON DELETE CASCADE,
        child_space_id UUID NOT NULL REFERENCES baby_spaces(id) ON DELETE CASCADE,
        child_generation INTEGER NOT NULL,
        visit_id UUID REFERENCES baby_records(id) ON DELETE SET NULL,
        phase VARCHAR(24) NOT NULL DEFAULT 'unclassified',
        time_precision VARCHAR(16) NOT NULL DEFAULT 'exact',
        lifecycle_id UUID NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT ck_baby_labor_assoc_personal_gen CHECK (personal_generation > 0),
        CONSTRAINT ck_baby_labor_assoc_child_gen CHECK (child_generation > 0),
        CONSTRAINT ck_baby_labor_assoc_revision CHECK (revision > 0),
        CONSTRAINT ck_baby_labor_assoc_phase CHECK (phase IN ('pre_delivery','delivery','postpartum','unclassified')),
        CONSTRAINT ck_baby_labor_assoc_time_precision CHECK (time_precision IN ('exact','approximate','range','unknown')),
        CONSTRAINT ck_baby_labor_assoc_visit_not_self CHECK (visit_id IS NULL OR visit_id <> record_id))""",
    "CREATE INDEX IF NOT EXISTS ix_baby_labor_assoc_author_child ON baby_labor_associations(app_user_id, child_space_id, child_generation, child_id)",
    "CREATE INDEX IF NOT EXISTS ix_baby_labor_assoc_visit ON baby_labor_associations(visit_id) WHERE visit_id IS NOT NULL",
    "CREATE INDEX IF NOT EXISTS ix_baby_labor_assoc_personal ON baby_labor_associations(app_user_id, personal_space_id, personal_generation)",
    """CREATE TABLE IF NOT EXISTS baby_labor_revisions (
        id UUID PRIMARY KEY,
        record_id UUID NOT NULL REFERENCES baby_records(id) ON DELETE CASCADE,
        app_user_id VARCHAR(64) NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
        actor_user_id VARCHAR(64) REFERENCES app_users(id) ON DELETE SET NULL,
        space_id UUID NOT NULL REFERENCES baby_spaces(id) ON DELETE CASCADE,
        generation INTEGER NOT NULL,
        lifecycle_id UUID NOT NULL,
        revision INTEGER NOT NULL,
        source_revision INTEGER,
        audience VARCHAR(24) NOT NULL DEFAULT 'just_me',
        operation_id VARCHAR(128) NOT NULL,
        content_digest VARCHAR(64) NOT NULL,
        snapshot JSONB NOT NULL,
        attachment_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT uq_baby_labor_revisions_record_rev UNIQUE (record_id, lifecycle_id, revision),
        CONSTRAINT ck_baby_labor_rev_generation CHECK (generation > 0),
        CONSTRAINT ck_baby_labor_rev_revision CHECK (revision > 0),
        CONSTRAINT ck_baby_labor_rev_source_rev CHECK (source_revision IS NULL OR source_revision > 0),
        CONSTRAINT ck_baby_labor_rev_audience CHECK (audience IN ('just_me','parents','revoked')),
        CONSTRAINT ck_baby_labor_rev_operation_id CHECK (length(trim(operation_id)) > 0),
        CONSTRAINT ck_baby_labor_rev_digest_len CHECK (length(content_digest) = 64))""",
    "CREATE INDEX IF NOT EXISTS ix_baby_labor_revisions_record_latest ON baby_labor_revisions(record_id, revision)",
    "CREATE INDEX IF NOT EXISTS ix_baby_labor_revisions_owner ON baby_labor_revisions(app_user_id, space_id, generation)",
    """CREATE TABLE IF NOT EXISTS baby_labor_receipts (
        id UUID PRIMARY KEY,
        app_user_id VARCHAR(64) NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
        space_id UUID NOT NULL REFERENCES baby_spaces(id) ON DELETE CASCADE,
        generation INTEGER NOT NULL,
        operation_id VARCHAR(128) NOT NULL,
        operation_kind VARCHAR(24) NOT NULL,
        request_fingerprint VARCHAR(64) NOT NULL,
        record_id UUID NOT NULL REFERENCES baby_records(id) ON DELETE CASCADE,
        lifecycle_id UUID NOT NULL,
        source_revision INTEGER,
        result_revision INTEGER NOT NULL,
        audience VARCHAR(24) NOT NULL DEFAULT 'just_me',
        status_code INTEGER NOT NULL DEFAULT 200,
        retired_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT uq_baby_labor_receipts_op UNIQUE (app_user_id, generation, operation_id),
        CONSTRAINT ck_baby_labor_receipt_generation CHECK (generation > 0),
        CONSTRAINT ck_baby_labor_receipt_operation_id CHECK (length(trim(operation_id)) > 0),
        CONSTRAINT ck_baby_labor_receipt_kind CHECK (operation_kind IN ('create','update','delete','restore','share','unshare')),
        CONSTRAINT ck_baby_labor_receipt_fingerprint_len CHECK (length(request_fingerprint) = 64),
        CONSTRAINT ck_baby_labor_receipt_source_rev CHECK (source_revision IS NULL OR source_revision > 0),
        CONSTRAINT ck_baby_labor_receipt_result_rev CHECK (result_revision > 0),
        CONSTRAINT ck_baby_labor_receipt_audience CHECK (audience IN ('just_me','parents','revoked')),
        CONSTRAINT ck_baby_labor_receipt_status CHECK (status_code BETWEEN 200 AND 299))""",
    "CREATE INDEX IF NOT EXISTS ix_baby_labor_receipts_record ON baby_labor_receipts(record_id, lifecycle_id)",
    "CREATE INDEX IF NOT EXISTS ix_baby_labor_receipts_owner ON baby_labor_receipts(app_user_id, space_id, generation, created_at)",
)

# The FK can clear an anchor on physical deletion without going through the
# application's soft-delete path. Both paths must invalidate the old revision.
UNLINK_BODY = """
BEGIN
    NEW.revision := GREATEST(OLD.revision + 1, NEW.revision);
    NEW.updated_at := now();
    RETURN NEW;
END;
"""
UNLINK_FUNCTION = """
CREATE FUNCTION public.baby_labor_unlink_visit() RETURNS trigger LANGUAGE plpgsql AS $$%s$$""" % UNLINK_BODY
UNLINK_TRIGGER = """
CREATE TRIGGER baby_labor_unlink BEFORE UPDATE OF visit_id ON public.baby_labor_associations
FOR EACH ROW WHEN (OLD.visit_id IS NOT NULL AND NEW.visit_id IS NULL)
EXECUTE FUNCTION public.baby_labor_unlink_visit()"""

COLUMNS = {
    "baby_labor_associations": {
        "record_id": "uuid",
        "app_user_id": "varchar",
        "personal_space_id": "uuid",
        "personal_generation": "int4",
        "child_id": "uuid",
        "child_space_id": "uuid",
        "child_generation": "int4",
        "visit_id": "uuid",
        "phase": "varchar",
        "time_precision": "varchar",
        "lifecycle_id": "uuid",
        "revision": "int4",
        "created_at": "timestamptz",
        "updated_at": "timestamptz",
    },
    "baby_labor_revisions": {
        "id": "uuid",
        "record_id": "uuid",
        "app_user_id": "varchar",
        "actor_user_id": "varchar",
        "space_id": "uuid",
        "generation": "int4",
        "lifecycle_id": "uuid",
        "revision": "int4",
        "source_revision": "int4",
        "audience": "varchar",
        "operation_id": "varchar",
        "content_digest": "varchar",
        "snapshot": "jsonb",
        "attachment_ids": "jsonb",
        "created_at": "timestamptz",
    },
    "baby_labor_receipts": {
        "id": "uuid",
        "app_user_id": "varchar",
        "space_id": "uuid",
        "generation": "int4",
        "operation_id": "varchar",
        "operation_kind": "varchar",
        "request_fingerprint": "varchar",
        "record_id": "uuid",
        "lifecycle_id": "uuid",
        "source_revision": "int4",
        "result_revision": "int4",
        "audience": "varchar",
        "status_code": "int4",
        "retired_at": "timestamptz",
        "created_at": "timestamptz",
    },
}

CONSTRAINTS = {
    "baby_labor_associations": (
        "baby_labor_associations_pkey",
        "ck_baby_labor_assoc_personal_gen",
        "ck_baby_labor_assoc_child_gen",
        "ck_baby_labor_assoc_revision",
        "ck_baby_labor_assoc_phase",
        "ck_baby_labor_assoc_time_precision",
        "ck_baby_labor_assoc_visit_not_self",
    ),
    "baby_labor_revisions": (
        "baby_labor_revisions_pkey",
        "uq_baby_labor_revisions_record_rev",
        "ck_baby_labor_rev_generation",
        "ck_baby_labor_rev_revision",
        "ck_baby_labor_rev_source_rev",
        "ck_baby_labor_rev_audience",
        "ck_baby_labor_rev_operation_id",
        "ck_baby_labor_rev_digest_len",
    ),
    "baby_labor_receipts": (
        "baby_labor_receipts_pkey",
        "uq_baby_labor_receipts_op",
        "ck_baby_labor_receipt_generation",
        "ck_baby_labor_receipt_operation_id",
        "ck_baby_labor_receipt_kind",
        "ck_baby_labor_receipt_fingerprint_len",
        "ck_baby_labor_receipt_source_rev",
        "ck_baby_labor_receipt_result_rev",
        "ck_baby_labor_receipt_audience",
        "ck_baby_labor_receipt_status",
    ),
}

INDEXES = (
    "ix_baby_labor_assoc_author_child",
    "ix_baby_labor_assoc_visit",
    "ix_baby_labor_assoc_personal",
    "ix_baby_labor_revisions_record_latest",
    "ix_baby_labor_revisions_owner",
    "ix_baby_labor_receipts_record",
    "ix_baby_labor_receipts_owner",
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
            await db.execute(text(UNLINK_FUNCTION))
            await db.execute(text(UNLINK_TRIGGER))
        await verify(db, COLUMNS, CONSTRAINTS, INDEXES)
        key = await db.scalar(text("""
            SELECT pg_get_constraintdef(oid) FROM pg_constraint
            WHERE conrelid='public.baby_labor_receipts'::regclass
              AND conname='uq_baby_labor_receipts_op'
        """))
        if key != "UNIQUE (app_user_id, generation, operation_id)":
            raise RuntimeError("Baby schema drift: labor receipt operation key")
        if not await db.scalar(text("""
            SELECT EXISTS(SELECT 1 FROM pg_trigger
                WHERE tgrelid='public.baby_labor_associations'::regclass
                  AND tgname='baby_labor_unlink' AND tgenabled IN ('O','A')
                  AND tgfoid=to_regprocedure('public.baby_labor_unlink_visit()')
                  AND tgtype=19
                  AND tgattr::text=(SELECT attnum::text FROM pg_attribute
                      WHERE attrelid=tgrelid AND attname='visit_id' AND NOT attisdropped)
                  AND translate(pg_get_triggerdef(oid), '()', '') LIKE
                      '% WHEN old.visit_id IS NOT NULL AND new.visit_id IS NULL EXECUTE FUNCTION %')
            AND EXISTS(SELECT 1 FROM pg_constraint
                WHERE conrelid='public.baby_labor_associations'::regclass
                  AND confrelid='public.baby_records'::regclass AND contype='f'
                  AND convalidated AND confdeltype='n'
                  AND conkey=ARRAY[(SELECT attnum FROM pg_attribute
                      WHERE attrelid=conrelid AND attname='visit_id' AND NOT attisdropped)]
                  AND confkey=ARRAY[(SELECT attnum FROM pg_attribute
                      WHERE attrelid=confrelid AND attname='id' AND NOT attisdropped)])
        """)):
            raise RuntimeError("Baby schema drift: labor unlink trigger")
        body = await db.scalar(text("""
            SELECT prosrc FROM pg_proc
            WHERE oid=to_regprocedure('public.baby_labor_unlink_visit()')
              AND prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql')
        """))
        if body != UNLINK_BODY:
            raise RuntimeError("Baby schema drift: labor unlink function")
        await finish(db, VERSION, "Baby labor storage")


async def revert_migration(*, migration_engine=None):
    async with (migration_engine or engine).begin() as db:
        await db.execute(text("SET LOCAL lock_timeout = '5s'"))
        await db.execute(text("DROP TABLE IF EXISTS baby_labor_receipts"))
        await db.execute(text("DROP TABLE IF EXISTS baby_labor_revisions"))
        await db.execute(text("DROP TABLE IF EXISTS baby_labor_associations"))
        await db.execute(text("DROP FUNCTION IF EXISTS public.baby_labor_unlink_visit()"))
        await db.execute(text("DELETE FROM schema_migrations WHERE version = :version"), {"version": VERSION})


if __name__ == "__main__":
    asyncio.run(run_migration())
