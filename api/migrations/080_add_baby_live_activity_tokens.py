"""ActivityKit push tokens, one per feed's Live Activity on one phone. Additive: one new table, nothing else changes.

Pre-migration safety:
- Running code asks for the table first: registering a token answers a retryable 503, removing one is a 204, and the
  sender does nothing.
- Requires migration 079 and a named ``MIGRATION_080_RESTORE_POINT`` in production. Apply it alone, not through
  ``migrations.run``: ``python -m migrations.080_add_baby_live_activity_tokens``.

Rollback:
- Roll the API back and leave the table: older code never reads it, and its rows stop mattering after 12 hours.
- ``revert_migration`` drops it. It holds only short-lived push tokens, never anything a family entered; running cards
  then change when their phone next syncs, as before.
"""

import asyncio

from sqlalchemy import text

from app.config import get_settings
from app.db.database import engine
from migrations._baby_expand import finish, prepare, verify

VERSION = 80
PREDECESSOR = 79
TABLE = "baby_live_activity_tokens"
DDL = (
    f"""CREATE TABLE IF NOT EXISTS {TABLE} (
        id UUID PRIMARY KEY,
        app_user_id VARCHAR(64) NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
        installation_hash VARCHAR(64) NOT NULL,
        space_id UUID NOT NULL REFERENCES baby_spaces(id) ON DELETE CASCADE,
        child_id UUID NOT NULL REFERENCES baby_children(id) ON DELETE CASCADE,
        generation INTEGER NOT NULL,
        record_id UUID NOT NULL REFERENCES baby_records(id) ON DELETE CASCADE,
        push_token VARCHAR(512) NOT NULL,
        apns_environment VARCHAR(10) NOT NULL,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        sent_revision INTEGER NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        attempt_revision INTEGER NOT NULL DEFAULT 0,
        retry_at TIMESTAMPTZ NOT NULL,
        lease_token UUID,
        CONSTRAINT uq_baby_live_activity_token UNIQUE (app_user_id, installation_hash, record_id),
        CONSTRAINT ck_baby_live_activity_environment CHECK (apns_environment IN ('production','sandbox')))""",
    f"CREATE INDEX IF NOT EXISTS ix_baby_live_activity_tokens_record ON {TABLE}(record_id)",
)
COLUMNS = {TABLE: {
    "id": "uuid", "app_user_id": "varchar", "installation_hash": "varchar", "space_id": "uuid", "child_id": "uuid",
    "generation": "int4", "record_id": "uuid", "push_token": "varchar", "apns_environment": "varchar",
    "created_at": "timestamptz", "updated_at": "timestamptz", "expires_at": "timestamptz",
    "sent_revision": "int4", "attempts": "int4", "attempt_revision": "int4", "retry_at": "timestamptz",
    "lease_token": "uuid"}}
CONSTRAINTS = {TABLE: (f"{TABLE}_pkey", "uq_baby_live_activity_token", "ck_baby_live_activity_environment")}
INDEXES = ("ix_baby_live_activity_tokens_record",)


async def run_migration(*, configured=None, migration_engine=None):
    configured = configured or get_settings()
    if not getattr(configured, "baby_api_enabled", False):
        return
    async with (migration_engine or engine).begin() as db:
        if not await prepare(db, configured, VERSION, PREDECESSOR):
            for ddl in DDL:
                await db.execute(text(ddl))
        await verify(db, COLUMNS, CONSTRAINTS, INDEXES)
        await finish(db, VERSION, "Baby Live Activity push tokens")


async def revert_migration(*, migration_engine=None):
    async with (migration_engine or engine).begin() as db:
        await db.execute(text("SET LOCAL lock_timeout = '5s'"))
        await db.execute(text("SELECT pg_advisory_xact_lock(7340051)"))
        await db.execute(text(f"DROP TABLE IF EXISTS {TABLE}"))
        await db.execute(text("DELETE FROM schema_migrations WHERE version=:version"), {"version": VERSION})


if __name__ == "__main__":
    asyncio.run(run_migration())
