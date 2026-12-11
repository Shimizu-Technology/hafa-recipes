"""Recently Deleted: 30 days to take back a deleted entry or photo (docs/hafa-baby/RECENTLY-DELETED.md).

One new table, not in BABY_TABLES, so running code is unaffected until it's here: code checks `to_regclass` and deletes
the old way without it. A deleted row and file look exactly as before; only their content is kept here, and only the
cleanup job that erases the files waits until `purge_after`. `deleted_by` is SET NULL, so a family keeps what a former
member deleted there, as it keeps their entries.

Rollback is a code rollback; the table can stay, since older code never reads it, and every held file is still erased
on time by its own cleanup job, which doesn't depend on the table. To remove it as well, after that code rollback:
DROP TABLE baby_trash; DELETE FROM schema_migrations WHERE version=72. No other table refers to it.

Before dropping it, decide what happens to what it holds: once the table is gone nothing can be restored. To keep the
promise of 30 days, leave the jobs as they are. To erase the held files at once instead, run this first; it touches only
jobs the worker hasn't started:
UPDATE deletion_cleanup_jobs SET next_attempt_at = now(), updated_at = now()
WHERE status = 'queued' AND id IN (SELECT cleanup_job_id FROM baby_trash WHERE cleanup_job_id IS NOT NULL);
docs/hafa-baby/RECENTLY-DELETED.md, "Rollback", has the whole order.
"""
import asyncio

from sqlalchemy import text

from app.config import get_settings
from app.db.database import engine
from migrations._baby_expand import finish, prepare, verify

DDL = (
    """CREATE TABLE IF NOT EXISTS baby_trash (
        id UUID PRIMARY KEY,
        space_id UUID NOT NULL REFERENCES baby_spaces(id) ON DELETE CASCADE,
        generation INTEGER NOT NULL,
        deleted_by VARCHAR(64) REFERENCES app_users(id) ON DELETE SET NULL,
        kind VARCHAR(8) NOT NULL,
        record_id UUID NOT NULL REFERENCES baby_records(id) ON DELETE CASCADE,
        attachment_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
        snapshot JSONB NOT NULL,
        cleanup_job_id UUID REFERENCES deletion_cleanup_jobs(id) ON DELETE SET NULL,
        deleted_at TIMESTAMPTZ NOT NULL,
        purge_after TIMESTAMPTZ NOT NULL,
        CONSTRAINT ck_baby_trash_kind CHECK (kind IN ('entry','file')),
        CONSTRAINT ck_baby_trash_window CHECK (purge_after > deleted_at))""",
    "CREATE INDEX IF NOT EXISTS ix_baby_trash_person ON baby_trash(deleted_by, space_id)",
    "CREATE INDEX IF NOT EXISTS ix_baby_trash_purge ON baby_trash(purge_after)",
    "CREATE INDEX IF NOT EXISTS ix_baby_trash_record ON baby_trash(record_id)",
)
COLUMNS = {"baby_trash": {
    "id": "uuid", "space_id": "uuid", "generation": "int4", "deleted_by": "varchar", "kind": "varchar",
    "record_id": "uuid", "attachment_ids": "jsonb", "snapshot": "jsonb", "cleanup_job_id": "uuid",
    "deleted_at": "timestamptz", "purge_after": "timestamptz"}}
CONSTRAINTS = {"baby_trash": ("baby_trash_pkey", "ck_baby_trash_kind", "ck_baby_trash_window")}
INDEXES = ("ix_baby_trash_person", "ix_baby_trash_purge", "ix_baby_trash_record")


async def run_migration(*, configured=None, migration_engine=None):
    configured = configured or get_settings()
    if not getattr(configured, "baby_api_enabled", False):
        return
    async with (migration_engine or engine).begin() as db:
        recorded = await prepare(db, configured, 72, 69)
        if not recorded:
            for ddl in DDL:
                await db.execute(text(ddl))
        await verify(db, COLUMNS, CONSTRAINTS, INDEXES)
        await finish(db, 72, "Baby recently deleted")


async def revert_migration(*, migration_engine=None):
    async with (migration_engine or engine).begin() as db:
        await db.execute(text("SET LOCAL lock_timeout = '5s'"))
        await db.execute(text("DROP TABLE IF EXISTS baby_trash"))
        await db.execute(text("DELETE FROM schema_migrations WHERE version = 72"))


if __name__ == "__main__":
    asyncio.run(run_migration())
