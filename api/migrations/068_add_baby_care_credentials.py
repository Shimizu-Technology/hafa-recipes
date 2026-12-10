"""Care tokens for the Baby widget and Live Activity. Additive: running code works with or without this table.

Until it's applied, issuing a care token answers 503 and nothing else changes. Rollback is a code rollback; the
table can stay, since older code never reads it. To remove it as well, after that code rollback:
DROP TABLE baby_care_credentials; DELETE FROM schema_migrations WHERE version=68. No other table refers to it.

Before a code rollback past #892, revoke every live care token (#895). Code from before it can't revoke them, and its
erase removes Baby data without revoking them, so a widget or Live Activity would keep its access. Stop issuance, then:
UPDATE baby_care_credentials SET revoked_at = now() WHERE revoked_at IS NULL;
Every phone then has to re-issue. docs/PRODUCTION-MIGRATION-RUNBOOK.md, "Rollback", has the whole order.
"""
import asyncio

from sqlalchemy import text

from app.config import get_settings
from app.db.database import engine
from migrations._baby_expand import finish, prepare, verify

DDL = (
    """CREATE TABLE IF NOT EXISTS baby_care_credentials (
        id UUID PRIMARY KEY,
        app_user_id VARCHAR(64) NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
        space_id UUID NOT NULL REFERENCES baby_spaces(id) ON DELETE CASCADE,
        child_id UUID NOT NULL REFERENCES baby_children(id) ON DELETE CASCADE,
        generation INTEGER NOT NULL,
        installation_hash VARCHAR(64) NOT NULL,
        token_hash VARCHAR(64) NOT NULL,
        scope VARCHAR(160) NOT NULL,
        issued_at TIMESTAMPTZ NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        last_used_at TIMESTAMPTZ,
        revoked_at TIMESTAMPTZ,
        CONSTRAINT uq_baby_care_credential_installation UNIQUE (app_user_id, installation_hash),
        CONSTRAINT uq_baby_care_credential_token UNIQUE (token_hash),
        CONSTRAINT ck_baby_care_credential_expiry CHECK (
            expires_at > issued_at AND expires_at <= issued_at + interval '31 days'),
        CONSTRAINT ck_baby_care_credential_generation CHECK (generation > 0))""",
    """CREATE INDEX IF NOT EXISTS ix_baby_care_credentials_space ON baby_care_credentials(space_id,app_user_id)""",
    """CREATE INDEX IF NOT EXISTS ix_baby_care_credentials_child ON baby_care_credentials(child_id)""",
)
COLUMNS = {"baby_care_credentials": {
    "id": "uuid", "app_user_id": "varchar", "space_id": "uuid", "child_id": "uuid", "generation": "int4",
    "installation_hash": "varchar", "token_hash": "varchar", "scope": "varchar", "issued_at": "timestamptz",
    "expires_at": "timestamptz", "last_used_at": "timestamptz", "revoked_at": "timestamptz"}}
CONSTRAINTS = {"baby_care_credentials": (
    "baby_care_credentials_pkey", "uq_baby_care_credential_installation", "uq_baby_care_credential_token",
    "ck_baby_care_credential_expiry", "ck_baby_care_credential_generation")}
INDEXES = ("ix_baby_care_credentials_space", "ix_baby_care_credentials_child")


async def run_migration(*, configured=None, migration_engine=None):
    configured = configured or get_settings()
    if not getattr(configured, "baby_api_enabled", False):
        return
    async with (migration_engine or engine).begin() as db:
        recorded = await prepare(db, configured, 68, 61)
        if not recorded:
            for ddl in DDL:
                await db.execute(text(ddl))
        await verify(db, COLUMNS, CONSTRAINTS, INDEXES)
        await finish(db, 68, "Baby care credentials")


if __name__ == "__main__":
    asyncio.run(run_migration())
