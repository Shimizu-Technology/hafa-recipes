"""Expand the Workouts ledger for durable threshold delivery. CLI defaults to a dry run."""

import argparse
import asyncio
import os
from importlib import import_module

from sqlalchemy import inspect, text

from app.config import get_settings
from app.db.database import engine
from app.domains.workouts.spend import SpendDay
from app.domains.workouts.spend_check import SpendCheckState, SpendDelivery

VERSION = 67
NAME = "Workouts spend threshold delivery"
TABLES = (SpendDelivery.__table__, SpendCheckState.__table__)
INDEX = "ix_workouts_ai_spend_days_unsent_crossed"
PREDICATE = "((priced_microusd > 5000000) AND (threshold_delivered_at IS NULL))"
SPEND_MIGRATION = import_module("migrations.065_add_workouts_spend")


def _inspect_expansion(connection):
    """Validate the expansion and return the number of objects already present."""
    schema = inspect(connection)
    present = 0
    for table in TABLES:
        if not schema.has_table(table.name):
            continue
        present += 1
        columns = {column["name"]: column for column in schema.get_columns(table.name)}
        expected_fks = [(["chst_day"], SpendDay.__tablename__, ["chst_day"], {})] if table is TABLES[0] else []
        foreign_keys = schema.get_foreign_keys(table.name)
        if (
            columns.keys() != set(table.columns.keys())
            or any(
                column["type"].compile(dialect=connection.dialect).upper()
                != table.c[name].type.compile(dialect=connection.dialect).upper()
                or column["nullable"] != table.c[name].nullable
                or column["default"] is not None
                or column.get("identity") is not None
                or column.get("computed") is not None
                for name, column in columns.items()
            )
            or schema.get_pk_constraint(table.name)["constrained_columns"] != list(table.primary_key.columns.keys())
            or schema.get_indexes(table.name)
            or schema.get_unique_constraints(table.name)
            or schema.get_check_constraints(table.name)
            or len(foreign_keys) != len(expected_fks)
            or [
                (key["constrained_columns"], key["referred_table"], key["referred_columns"], key["options"])
                for key in foreign_keys if key["referred_schema"] in (None, schema.default_schema_name)
            ] != expected_fks
        ):
            raise RuntimeError(f"Migration067 schema drift: {table.name}")

    index = connection.execute(text("""
        SELECT pg_get_indexdef(indexrelid), indrelid = to_regclass(:table),
               indisvalid AND indisready AND indislive
        FROM pg_index WHERE indexrelid = to_regclass(:index)
    """), {"index": INDEX, "table": SpendDay.__tablename__}).one_or_none()
    if index is not None:
        table_name = SpendDay.__tablename__
        expected = f"CREATE INDEX {INDEX} ON {{}} USING btree (chst_day) WHERE {PREDICATE}"
        if not index[1] or not index[2] or index[0] not in {
            expected.format(table_name), expected.format(f"{schema.default_schema_name}.{table_name}"),
        }:
            raise RuntimeError(f"Migration067 schema drift: {INDEX}")
        present += 1
    elif connection.scalar(text("SELECT to_regclass(:index)"), {"index": INDEX}) is not None:
        raise RuntimeError(f"Migration067 schema drift: {INDEX}")
    return present


async def run_migration(*, dry_run=False, configured=None, migration_engine=None):
    configured = configured or get_settings()
    async with (migration_engine or engine).begin() as db:
        if dry_run:
            await db.execute(text("SET TRANSACTION READ ONLY"))
        await db.execute(text("SET LOCAL lock_timeout = '5s'"))
        await db.execute(text("SET LOCAL statement_timeout = '60s'"))
        if not dry_run:
            await db.execute(text("SELECT pg_advisory_xact_lock(7340067)"))
        if not await db.scalar(text("SELECT to_regclass('schema_migrations') IS NOT NULL")):
            raise RuntimeError("Apply migration065 before migration067")
        prerequisite = await db.scalar(text("SELECT name FROM schema_migrations WHERE version=65"))
        if prerequisite != SPEND_MIGRATION.NAME or not await db.scalar(
            text("SELECT to_regclass('workouts_ai_spend_days') IS NOT NULL")
        ):
            raise RuntimeError("Apply migration065 before migration067")
        marker = await db.scalar(text("SELECT name FROM schema_migrations WHERE version=67"))
        if marker is not None and marker != NAME:
            raise RuntimeError("Migration version 67 is already assigned")
        present = await db.run_sync(_inspect_expansion)
        expected = len(TABLES) + 1
        if present != expected and (marker is not None or present):
            raise RuntimeError("Migration067 schema drift: expansion is incomplete")
        if dry_run:
            print(f"Dry run: {present}/{expected} spend delivery objects present. No backfill.")
            return
        if marker is not None:
            return
        if configured.environment == "production" and not os.getenv("MIGRATION_067_RESTORE_POINT", "").strip():
            raise RuntimeError("MIGRATION_067_RESTORE_POINT must name a verified restore point")
        if not present:
            for table in TABLES:
                await db.run_sync(table.create)
            await db.execute(text(f"""
                CREATE INDEX {INDEX} ON workouts_ai_spend_days(chst_day) WHERE {PREDICATE}
            """))
            await db.run_sync(_inspect_expansion)
        await db.execute(text("INSERT INTO schema_migrations(version, name) VALUES (67, :name)"), {"name": NAME})


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--apply", action="store_true")
    mode.add_argument("--dry-run", action="store_true")
    asyncio.run(run_migration(dry_run=not parser.parse_args().apply))
