"""Expand Workouts attempt receipts. Drain old API and worker processes before applying."""

import argparse
import asyncio
import os

from sqlalchemy import DateTime, String, Uuid, inspect, select, text, union
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.config import get_settings
from app.db.database import engine
from app.domains.workouts.attempt_receipts import (
    RETENTION,
    SOURCES,
    WorkoutAttemptReceipt,
    preserve_attempts,
)
from app.domains.workouts.lifecycle import now
from app.models.identity import AppUser

VERSION = 66
MIGRATION_NAME = "066_add_workouts_attempt_receipts"
RESTORE_POINT_ENV = "MIGRATION_066_RESTORE_POINT"
TABLE = WorkoutAttemptReceipt.__table__


def schema_present(connection):
    schema = inspect(connection)
    if not schema.has_table(TABLE.name):
        return False
    columns = {column["name"]: column for column in schema.get_columns(TABLE.name)}
    expected = {"app_user_id": String, "kind": String, "request_id": Uuid, "admitted_at": DateTime}
    if columns.keys() != expected.keys() or any(
        not isinstance(columns[name]["type"], kind) or columns[name]["nullable"]
        for name, kind in expected.items()
    ) or any(
        columns[name]["type"].length != TABLE.c[name].type.length for name in ("kind", "app_user_id")
    ) or not columns["admitted_at"]["type"].timezone:
        raise RuntimeError("Migration066 schema drift: unexpected receipt columns")
    primary = schema.get_pk_constraint(TABLE.name)["constrained_columns"]
    foreign = schema.get_foreign_keys(TABLE.name)
    if primary != ["app_user_id", "kind", "request_id"] or len(foreign) != 1 or (
        foreign[0]["constrained_columns"] != ["app_user_id"]
        or foreign[0]["referred_table"] != "app_users"
        or foreign[0]["referred_schema"] not in (None, schema.default_schema_name)
        or foreign[0]["referred_columns"] != ["id"]
        or foreign[0]["options"].get("ondelete") != "CASCADE"
    ):
        raise RuntimeError("Migration066 schema drift: unexpected receipt keys")
    indexes = {
        index["name"]: index["column_names"]
        for index in schema.get_indexes(TABLE.name)
        if not index["unique"] and not index.get("dialect_options", {}).get("postgresql_where")
    }
    if any(indexes.get(index.name) != list(index.columns.keys()) for index in TABLE.indexes):
        raise RuntimeError("Migration066 schema drift: missing or unexpected receipt index")
    return True


async def run_migration(*, dry_run=False, configured=None, migration_engine=None):
    configured = configured or get_settings()
    if not configured.workouts_api_enabled:
        return
    async with (migration_engine or engine).begin() as db:
        if dry_run:
            await db.execute(text("SET TRANSACTION READ ONLY"))
        await db.execute(text("SET LOCAL lock_timeout = '5s'"))
        await db.execute(text("SET LOCAL statement_timeout = '60s'"))
        if not dry_run:
            await db.execute(text("SELECT pg_advisory_xact_lock(7340066)"))
        if not await db.scalar(text("SELECT to_regclass('public.workouts_schema_migrations') IS NOT NULL")) or not await db.scalar(
            text("SELECT EXISTS(SELECT 1 FROM workouts_schema_migrations WHERE version = 35)")
        ):
            raise RuntimeError("Workouts migration035 must precede066")
        marker = await db.scalar(
            text("SELECT name FROM schema_migrations WHERE version = :version"), {"version": VERSION}
        )
        if marker is not None and marker != MIGRATION_NAME:
            raise RuntimeError("Migration version 66 is already assigned")
        present = await db.run_sync(schema_present)
        if marker and not present:
            raise RuntimeError("Migration066 schema drift: recorded table is missing")
        if dry_run:
            print(f"Dry run: {TABLE.name} {'present' if present else 'missing'}. No backfill.")
            return
        if marker:
            return
        if configured.environment == "production" and not os.getenv(RESTORE_POINT_ENV, "").strip():
            raise RuntimeError(f"{RESTORE_POINT_ENV} must name a verified restore point")
        if not present:
            await db.run_sync(TABLE.create)
        if not await db.run_sync(schema_present):
            raise RuntimeError("Migration066 schema drift: receipt expansion is incomplete")
        await db.execute(
            text("INSERT INTO schema_migrations(version, name) VALUES (:version, :name)"),
            {"version": VERSION, "name": MIGRATION_NAME},
        )


async def backfill(migration_engine=engine):
    """Run after expansion, once every admission process is receipt-aware."""
    sessions = async_sessionmaker(migration_engine)
    cutoff = now() - RETENTION
    retained = union(*(select(model.app_user_id).where(model.created_at > cutoff)
                       for model in SOURCES.values())).subquery()
    cursor = None
    while True:
        page = select(retained.c.app_user_id).order_by(retained.c.app_user_id).limit(100)
        async with sessions() as db:
            owners = (await db.scalars(page if cursor is None else page.where(
                retained.c.app_user_id > cursor
            ))).all()
        if not owners:
            return
        for owner in owners:
            async with sessions.begin() as db:
                if await db.scalar(select(AppUser.id).where(AppUser.id == owner).with_for_update()):
                    for kind in SOURCES:
                        await preserve_attempts(db, owner, kind)
        cursor = owners[-1]


async def main(args):
    await run_migration(dry_run=not args.apply)
    if args.backfill and get_settings().workouts_api_enabled:
        await backfill()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="Apply schema changes (default: dry run)")
    parser.add_argument("--backfill", action="store_true", help="Also copy retained legacy attempts")
    args = parser.parse_args()
    if args.backfill and not args.apply:
        parser.error("--backfill requires --apply")
    asyncio.run(main(args))
