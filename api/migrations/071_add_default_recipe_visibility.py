"""Add the account's default visibility for new recipes. Run with --apply after reviewing the dry run.

One nullable column on `app_users`, so adding it changes no row and doesn't rewrite the table. Null means the person
never chose, which the API treats as public. It isn't mapped in the ORM, and app/recipe_visibility.py reads it only
after checking it exists, so code deployed before this runs is unaffected and the deploy order doesn't matter.
`revert_migration` drops the column and its marker. The API keeps working, but every saved choice is gone, so a
recipe saved without an explicit visibility is public again for people who had chosen Private.
"""

import argparse
import asyncio
import os

from sqlalchemy import inspect, text

from app.config import get_settings
from app.db.database import engine
from app.recipe_visibility import MIGRATION_NAME

VERSION = 71
RESTORE_POINT_ENV = f"MIGRATION_{VERSION:03}_RESTORE_POINT"
COLUMN = "default_recipe_visibility"
CONSTRAINT = "ck_app_users_default_recipe_visibility"


def _visibility_schema(connection):
    """Return (column present, constraint present), raising on any unexpected shape."""
    schema = inspect(connection)
    column = next((c for c in schema.get_columns("app_users") if c["name"] == COLUMN), None)
    if column and (
        not column["nullable"]
        or column["default"] is not None
        or column["type"].compile(dialect=connection.dialect).upper() != "VARCHAR(16)"
    ):
        raise RuntimeError("Migration071 schema drift: expected a nullable varchar(16) with no default")
    check = next((c for c in schema.get_check_constraints("app_users") if c["name"] == CONSTRAINT), None)
    if check and not ("'public'" in check["sqltext"] and "'private'" in check["sqltext"] and COLUMN in check["sqltext"]):
        raise RuntimeError("Migration071 schema drift: unexpected default visibility constraint")
    return column is not None, check is not None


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
            raise RuntimeError("Apply the active migration chain before migration071")
        marker = (
            await db.execute(
                text("SELECT name FROM schema_migrations WHERE version = :version"), {"version": VERSION}
            )
        ).one_or_none()
        if marker is not None and marker.name != MIGRATION_NAME:
            raise RuntimeError(f"Migration version {VERSION} is already assigned")
        if marker is not None or dry_run:
            column, check = await db.run_sync(_visibility_schema)
            if marker is not None and not (column and check):
                raise RuntimeError("Migration071 schema drift: recorded expansion is incomplete")
            if dry_run:
                print(
                    f"Dry run: app_users.{COLUMN} {'present' if column else 'missing'}; "
                    f"{CONSTRAINT} {'present' if check else 'missing'}; "
                    f"migration {VERSION:03} {'recorded' if marker is not None else 'unrecorded'}. No backfill."
                )
            return
        if configured.environment == "production" and not os.getenv(RESTORE_POINT_ENV, "").strip():
            raise RuntimeError(f"{RESTORE_POINT_ENV} must name a verified restore point")

        await db.execute(text(f"ALTER TABLE app_users ADD COLUMN IF NOT EXISTS {COLUMN} varchar(16)"))
        if not (await db.run_sync(_visibility_schema))[1]:
            await db.execute(text(
                f"ALTER TABLE app_users ADD CONSTRAINT {CONSTRAINT} CHECK ({COLUMN} IN ('public', 'private'))"
            ))
        if not all(await db.run_sync(_visibility_schema)):
            raise RuntimeError("Migration071 schema drift: expansion is incomplete")
        await db.execute(
            text("INSERT INTO schema_migrations(version, name) VALUES (:version, :name)"),
            {"version": VERSION, "name": MIGRATION_NAME},
        )


async def revert_migration(*, migration_engine=None):
    """Drop the column and its marker. Every saved choice is lost; export them first if they matter:
    `\\copy (SELECT id, default_recipe_visibility FROM app_users WHERE default_recipe_visibility IS NOT NULL)
    TO 'default-recipe-visibility.csv' CSV HEADER` from psql, to a private file outside the repository.
    """
    async with (migration_engine or engine).begin() as db:
        await db.execute(text("SET LOCAL lock_timeout = '5s'"))
        await db.execute(text(f"ALTER TABLE app_users DROP COLUMN IF EXISTS {COLUMN}"))
        await db.execute(text("DELETE FROM schema_migrations WHERE version = :version"), {"version": VERSION})


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--apply", action="store_true")
    mode.add_argument("--dry-run", action="store_true", help="Report planned changes without writing (default)")
    mode.add_argument("--revert", action="store_true", help="Drop the column and its marker")
    arguments = parser.parse_args()
    asyncio.run(revert_migration() if arguments.revert else run_migration(dry_run=not arguments.apply))
