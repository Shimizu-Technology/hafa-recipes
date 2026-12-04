"""Expand Recipes shopping measurement. Run with --apply after reviewing the dry run."""

import argparse
import asyncio
import os

from sqlalchemy import Boolean, Date, Uuid, inspect, text

from app.config import get_settings
from app.db.database import engine
from app.grocery_measure import MIGRATION_NAME
from app.models.grocery import GroceryCheckoff

VERSION = 64
RESTORE_POINT_ENV = f"MIGRATION_{VERSION:03}_RESTORE_POINT"


def _measure_schema(connection):
    schema = inspect(connection)
    item_columns = {column["name"]: column for column in schema.get_columns("grocery_items")}
    origin = item_columns.get("added_from_plan")
    if origin and (
        not isinstance(origin["type"], Boolean)
        or origin["nullable"]
        or origin["default"] != "false"
    ):
        raise RuntimeError(
            "Migration064 schema drift: expected a non-null boolean plan flag defaulting to false"
        )

    table = "grocery_checkoffs"
    if not schema.has_table(table):
        return origin is not None, False
    columns = {column["name"]: column for column in schema.get_columns(table)}
    expected = {"list_id": Uuid, "item_id": Uuid, "week_start": Date, "added_from_plan": Boolean}
    if columns.keys() != expected.keys() or any(
        columns[name]["nullable"] or not isinstance(columns[name]["type"], kind)
        for name, kind in expected.items()
    ):
        raise RuntimeError("Migration064 schema drift: unexpected grocery check-off columns")
    foreign_keys = schema.get_foreign_keys(table)
    if schema.get_pk_constraint(table)["constrained_columns"] != ["list_id", "item_id"] or not (
        len(foreign_keys) == 1
        and foreign_keys[0]["constrained_columns"] == ["list_id"]
        and foreign_keys[0]["referred_table"] == "grocery_lists"
        and foreign_keys[0]["referred_schema"] in (None, schema.default_schema_name)
        and foreign_keys[0]["referred_columns"] == ["id"]
        and foreign_keys[0]["options"].get("ondelete") == "CASCADE"
    ):
        raise RuntimeError("Migration064 schema drift: unexpected grocery check-off keys")
    if not any(
        index["name"] == "ix_grocery_checkoffs_list_week"
        and index["column_names"] == ["list_id", "week_start"]
        and not index["unique"]
        and not index.get("dialect_options", {}).get("postgresql_where")
        for index in schema.get_indexes(table)
    ):
        raise RuntimeError(
            "Migration064 schema drift: missing or unexpected grocery check-off week index"
        )
    return origin is not None, True


async def run_migration(*, dry_run=False, configured=None, migration_engine=None):
    configured = configured or get_settings()
    async with (migration_engine or engine).begin() as db:
        await db.execute(text("SET LOCAL lock_timeout = '5s'"))
        await db.execute(text("SET LOCAL statement_timeout = '60s'"))
        if dry_run:
            await db.execute(text("SET TRANSACTION READ ONLY"))
        else:
            await db.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": 7340000 + VERSION})
        if not await db.scalar(text("SELECT to_regclass('schema_migrations') IS NOT NULL")):
            raise RuntimeError("Apply the active migration chain before migration064")
        marker = (
            await db.execute(
                text("SELECT name FROM schema_migrations WHERE version = :version"),
                {"version": VERSION},
            )
        ).one_or_none()
        if marker is not None and marker.name != MIGRATION_NAME:
            raise RuntimeError(f"Migration version {VERSION} is already assigned")
        if marker is not None or dry_run:
            origin, table = await db.run_sync(_measure_schema)
            if marker is not None and not (origin and table):
                raise RuntimeError("Migration064 schema drift: recorded expansion is incomplete")
            if dry_run:
                print(
                    f"Dry run: grocery_items.added_from_plan {'present' if origin else 'missing'}; "
                    f"grocery_checkoffs {'present' if table else 'missing'}; "
                    f"migration {VERSION:03} {'recorded' if marker is not None else 'unrecorded'}. No backfill."
                )
            return
        if configured.environment == "production" and not os.getenv(RESTORE_POINT_ENV, "").strip():
            raise RuntimeError(f"{RESTORE_POINT_ENV} must name a verified restore point")

        await db.execute(
            text("""
            ALTER TABLE grocery_items ADD COLUMN IF NOT EXISTS added_from_plan boolean NOT NULL DEFAULT false
        """)
        )
        await db.run_sync(lambda sync: GroceryCheckoff.__table__.create(sync, checkfirst=True))
        if not all(await db.run_sync(_measure_schema)):
            raise RuntimeError("Migration064 schema drift: expansion is incomplete")
        await db.execute(
            text("INSERT INTO schema_migrations(version, name) VALUES (:version, :name)"),
            {"version": VERSION, "name": MIGRATION_NAME},
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--apply", action="store_true")
    mode.add_argument(
        "--dry-run", action="store_true", help="Report planned changes without writing (default)"
    )
    asyncio.run(run_migration(dry_run=not parser.parse_args().apply))
