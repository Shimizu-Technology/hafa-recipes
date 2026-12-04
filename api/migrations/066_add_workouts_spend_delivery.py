"""Expand the Workouts ledger for durable threshold delivery."""

import os

from sqlalchemy import text

from app.config import get_settings
from app.db.database import engine
from app.domains.workouts.spend_check import SpendCheckState, SpendDelivery, crossed

VERSION = 66
NAME = "Workouts spend threshold delivery"


async def run_migration(*, configured=None, migration_engine=None):
    configured = configured or get_settings()
    async with (migration_engine or engine).begin() as db:
        await db.execute(text("SET LOCAL lock_timeout = '5s'"))
        await db.execute(text("SELECT pg_advisory_xact_lock(7340066)"))
        marker = await db.scalar(text("SELECT name FROM schema_migrations WHERE version=66"))
        if marker == NAME:
            return
        if marker is not None:
            raise RuntimeError("Migration version 66 is already assigned")
        if configured.environment == "production" and not os.getenv("MIGRATION_066_RESTORE_POINT", "").strip():
            raise RuntimeError("MIGRATION_066_RESTORE_POINT must name a verified restore point")
        for table in (SpendDelivery.__table__, SpendCheckState.__table__):
            await db.run_sync(table.create)
        await db.execute(text(f"""
            CREATE INDEX ix_workouts_ai_spend_days_unsent_crossed
            ON workouts_ai_spend_days(chst_day) WHERE {crossed()}
        """))
        await db.execute(text("INSERT INTO schema_migrations(version, name) VALUES (66, :name)"), {"name": NAME})
