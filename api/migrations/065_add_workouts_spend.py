"""Expand anonymous Workouts spend accounting. CLI defaults to a dry run."""

import argparse
import asyncio
import os

from sqlalchemy import inspect, text

from app.config import get_settings
from app.db.database import engine
from app.domains.workouts.spend import SpendAttempt, SpendDay

VERSION = 65
NAME = "anonymous Workouts daily AI spend"
TABLES = (SpendDay.__table__, SpendAttempt.__table__)


def _inspect_tables(connection):
    schema = inspect(connection)
    present = []
    for table in TABLES:
        if not schema.has_table(table.name):
            continue
        present.append(table)
        columns = {column["name"]: column for column in schema.get_columns(table.name)}
        indexes = [
            (index["name"], index["column_names"], index["unique"],
             {key: value for key, value in index["dialect_options"].items() if value})
            for index in schema.get_indexes(table.name)
            # Migration 067 adds only this secondary index to the original tables.
            if index["name"] != "ix_workouts_ai_spend_days_unsent_crossed" or table is not TABLES[0]
        ]
        foreign_keys = [
            (key["constrained_columns"], key["referred_table"], key["referred_columns"], key["options"])
            for key in schema.get_foreign_keys(table.name)
            if key["referred_schema"] in (None, schema.default_schema_name)
        ]
        expected_fks = [] if table is TABLES[0] else [(["chst_day"], TABLES[0].name, ["chst_day"], {})]
        if (
            columns.keys() != set(table.columns.keys())
            or any(
                column["type"].compile(dialect=connection.dialect).upper()
                != expected.type.compile(dialect=connection.dialect).upper()
                or column["nullable"] != expected.nullable
                or column["default"] != (str(expected.server_default.arg) if expected.server_default else None)
                for name, column in columns.items() for expected in (table.c[name],)
            )
            or schema.get_pk_constraint(table.name)["constrained_columns"] != list(table.primary_key.columns.keys())
            or indexes != [(index.name, list(index.columns.keys()), False, {}) for index in table.indexes]
            or foreign_keys != expected_fks
            or len(schema.get_foreign_keys(table.name)) != len(expected_fks)
            or schema.get_unique_constraints(table.name)
            or schema.get_check_constraints(table.name)
        ):
            raise RuntimeError(f"Migration065 schema drift: {table.name}")
    return present


async def run_migration(*, dry_run=False, configured=None, migration_engine=None):
    configured = configured or get_settings()
    async with (migration_engine or engine).begin() as db:
        if dry_run:
            await db.execute(text("SET TRANSACTION READ ONLY"))
        await db.execute(text("SET LOCAL lock_timeout = '5s'"))
        await db.execute(text("SET LOCAL statement_timeout = '60s'"))
        if not dry_run:
            await db.execute(text("SELECT pg_advisory_xact_lock(7340065)"))
        if not await db.scalar(text("SELECT to_regclass('schema_migrations') IS NOT NULL")):
            raise RuntimeError("Apply the active migration chain before migration065")
        marker = await db.scalar(text("SELECT name FROM schema_migrations WHERE version=65"))
        if marker is not None and marker != NAME:
            raise RuntimeError("Migration version 65 is already assigned")
        present = await db.run_sync(_inspect_tables)
        if marker is not None and len(present) != len(TABLES):
            raise RuntimeError("Migration065 schema drift: recorded expansion is incomplete")
        if dry_run:
            print(f"Dry run: {len(present)}/{len(TABLES)} spend tables present. No backfill.")
            return
        if marker is not None:
            return
        if configured.environment == "production" and not os.getenv("MIGRATION_065_RESTORE_POINT", "").strip():
            raise RuntimeError("MIGRATION_065_RESTORE_POINT must name a verified restore point")
        for table in TABLES:
            if table not in present:
                await db.run_sync(table.create)
        await db.run_sync(_inspect_tables)
        await db.execute(text("INSERT INTO schema_migrations(version, name) VALUES (65, :name)"), {"name": NAME})


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--apply", action="store_true")
    mode.add_argument("--dry-run", action="store_true")
    asyncio.run(run_migration(dry_run=not parser.parse_args().apply))
