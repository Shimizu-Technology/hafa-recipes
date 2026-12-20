"""Additive Håfa Baby video uploads: one table beside `baby_attachments`, for clips sent straight to storage in parts.

`baby_attachments.size` is a 32-bit integer, too small for a long clip, and widening it would fail the running API's
startup schema check. So a video's attachment row keeps `size` 0 and its real size lives here. Whose video it is and who
may see it stay on `baby_attachments` alone.

Pre-migration safety:
- Not in ``BABY_TABLES``. Running code uses it only when ``to_regclass`` finds it, and starts a video only when
  ``BABY_VIDEO_UPLOADS_ENABLED`` is also on, so it's harmless before 078, after it, and after a code rollback.
- No backfill and no change to existing tables. Requires migration 073 and a named ``MIGRATION_078_RESTORE_POINT`` in
  production. It references only ``baby_attachments``, so it doesn't wait for the labor migrations 074-076.

Rollback:
- Set ``BABY_VIDEO_UPLOADS_ENABLED=false``: no new video starts, and the table can stay.
- ``revert_migration()`` loses every video's real size and upload id, so run it only while the table is empty. It
  refuses otherwise.
"""

import asyncio

from sqlalchemy import text

from app.config import get_settings
from app.db.database import engine
from migrations._baby_expand import finish, prepare, verify

VERSION = 78
PREDECESSOR = 73

DDL = (
    """CREATE TABLE IF NOT EXISTS baby_video_uploads (
        attachment_id UUID PRIMARY KEY REFERENCES baby_attachments(id) ON DELETE CASCADE,
        size_bytes BIGINT NOT NULL,
        part_bytes INTEGER NOT NULL,
        upload_id TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT ck_baby_video_size CHECK (size_bytes > 0),
        CONSTRAINT ck_baby_video_part CHECK (part_bytes > 0))""",
)
COLUMNS = {"baby_video_uploads": {
    "attachment_id": "uuid", "size_bytes": "int8", "part_bytes": "int4", "upload_id": "text", "created_at": "timestamptz"}}
CONSTRAINTS = {"baby_video_uploads": ("baby_video_uploads_pkey", "ck_baby_video_size", "ck_baby_video_part")}


async def run_migration(*, configured=None, migration_engine=None):
    configured = configured or get_settings()
    if not getattr(configured, "baby_api_enabled", False):
        return
    async with (migration_engine or engine).begin() as db:
        recorded = await prepare(db, configured, VERSION, PREDECESSOR)
        if not recorded:
            for ddl in DDL:
                await db.execute(text(ddl))
        await verify(db, COLUMNS, CONSTRAINTS, ())
        await finish(db, VERSION, "Baby video uploads")


async def revert_migration(*, migration_engine=None):
    async with (migration_engine or engine).begin() as db:
        await db.execute(text("SET LOCAL lock_timeout = '5s'"))
        await db.execute(text("SELECT pg_advisory_xact_lock(7340051)"))
        if await db.scalar(text("SELECT to_regclass('public.baby_video_uploads') IS NOT NULL")):
            await db.execute(text("LOCK TABLE baby_video_uploads IN ACCESS EXCLUSIVE MODE"))
            if await db.scalar(text("SELECT EXISTS(SELECT 1 FROM baby_video_uploads)")):
                raise RuntimeError("Videos exist; leave migration 078 in place")
            await db.execute(text("DROP TABLE baby_video_uploads"))
        await db.execute(text("DELETE FROM schema_migrations WHERE version=:version"), {"version": VERSION})


if __name__ == "__main__":
    asyncio.run(run_migration())
