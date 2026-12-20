"""Additive Håfa Baby caregiver record revisions (#1240).

Creates one table not listed in ``BABY_TABLES``, with no backfill and no change to existing tables:

- ``baby_record_viewer_revisions``: per record and caregiver, the canonical revisions that changed only photos hidden
  from that caregiver, and when the record last visibly changed for them.

Pre-migration safety:
- Running code reads and writes it only when ``BABY_VIEWER_REVISION_EPOCH`` is positive and ``to_regclass`` finds it,
  so it stays harmless before 077, after it, and after a rollback.
- Requires migration 073 and a named ``MIGRATION_077_RESTORE_POINT`` in production. It references only
  ``baby_records``, ``app_users`` and ``baby_spaces``, so it doesn't wait for the labor storage migrations
  074-076, which turn on labor storage and stay a separate rollout.

Rollback:
- Set ``BABY_VIEWER_REVISION_EPOCH=0`` first. Caregivers then read canonical revisions, which only go up, so a queued
  caregiver edit may ask for a refresh as it did before #1240. Re-enable with a higher number.
- The table holds no user content. Dropping it after turning the flag off loses nothing a phone needs.
"""

import asyncio

from sqlalchemy import text

from app.config import get_settings
from app.db.database import engine
from migrations._baby_expand import finish, prepare, verify

VERSION = 77
PREDECESSOR = 73

DDL = (
    """CREATE TABLE IF NOT EXISTS baby_record_viewer_revisions (
        record_id UUID NOT NULL REFERENCES baby_records(id) ON DELETE CASCADE,
        app_user_id VARCHAR(64) NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
        space_id UUID NOT NULL REFERENCES baby_spaces(id) ON DELETE CASCADE,
        epoch INTEGER NOT NULL,
        hidden_revisions INTEGER[] NOT NULL DEFAULT '{}',
        visible_updated_at TIMESTAMPTZ,
        visible_change_seq BIGINT,
        PRIMARY KEY (record_id, app_user_id),
        CONSTRAINT ck_baby_viewer_rev_epoch CHECK (epoch > 0))""",
    "CREATE INDEX IF NOT EXISTS ix_baby_viewer_rev_member ON baby_record_viewer_revisions(space_id, app_user_id)",
)

COLUMNS = {
    "baby_record_viewer_revisions": {
        "record_id": "uuid",
        "app_user_id": "varchar",
        "space_id": "uuid",
        "epoch": "int4",
        "hidden_revisions": "_int4",
        "visible_updated_at": "timestamptz",
        "visible_change_seq": "int8",
    },
}
CONSTRAINTS = {"baby_record_viewer_revisions": ("baby_record_viewer_revisions_pkey", "ck_baby_viewer_rev_epoch")}
INDEXES = ("ix_baby_viewer_rev_member",)


async def run_migration(*, configured=None, migration_engine=None):
    configured = configured or get_settings()
    if not getattr(configured, "baby_api_enabled", False):
        return
    async with (migration_engine or engine).begin() as db:
        recorded = await prepare(db, configured, VERSION, PREDECESSOR)
        if not recorded:
            for ddl in DDL:
                await db.execute(text(ddl))
        await verify(db, COLUMNS, CONSTRAINTS, INDEXES)
        await finish(db, VERSION, "Baby caregiver record revisions")


async def revert_migration(*, migration_engine=None):
    async with (migration_engine or engine).begin() as db:
        await db.execute(text("SET LOCAL lock_timeout = '5s'"))
        await db.execute(text("SELECT pg_advisory_xact_lock(7340051)"))
        await db.execute(text("DROP TABLE IF EXISTS baby_record_viewer_revisions"))
        await db.execute(text("DELETE FROM schema_migrations WHERE version=:version"), {"version": VERSION})


if __name__ == "__main__":
    asyncio.run(run_migration())
