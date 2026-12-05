"""Migration 069: three columns on baby_spaces, in one transaction, that nothing running needs, and a way back."""
import importlib
import os

import pytest
from sqlalchemy import text

from app.domains.baby.models import BABY_TABLES, BabySpace
from app.domains.baby.runtime import schema_complete
from app.domains.baby.schema import ALLOWED_FORMS
from tests import test_baby_integration as shared

baby_api = shared.baby_api
pytestmark = pytest.mark.skipif(
    not os.environ.get("TEST_DATABASE_URL"), reason="Disposable TEST_DATABASE_URL required"
)


def migration():
    return importlib.import_module("migrations.069_add_baby_family_contacts")


async def present(api):
    async with api.engine.connect() as connection:
        return set((await connection.execute(text("""SELECT column_name FROM information_schema.columns
            WHERE table_schema='public' AND table_name='baby_spaces' AND column_name LIKE 'contacts%'"""))).scalars())


async def schema_ok(api):
    async with api.engine.connect() as connection:
        return await schema_complete(connection, tables=BABY_TABLES, allowed_forms=ALLOWED_FORMS)


async def run(api):
    await migration().run_migration(configured=api.settings, migration_engine=api.engine)


@pytest.mark.parametrize("baby_api", [68], indirect=True)
async def test_it_adds_the_columns_once_and_reverts_cleanly(baby_api):
    assert not await present(baby_api) and await schema_ok(baby_api) is True
    await run(baby_api)
    await run(baby_api)
    assert await present(baby_api) == {"contacts", "contacts_revision", "contacts_epoch"} and await schema_ok(baby_api) is True
    async with baby_api.engine.connect() as connection:
        assert await connection.scalar(text("SELECT count(*) FROM schema_migrations WHERE version = 69")) == 1
    await migration().revert_migration(migration_engine=baby_api.engine)
    assert not await present(baby_api) and await schema_ok(baby_api) is True
    async with baby_api.engine.connect() as connection:
        assert await connection.scalar(text("SELECT count(*) FROM schema_migrations WHERE version = 69")) == 0


@pytest.mark.parametrize("baby_api", [68], indirect=True)
async def test_every_space_has_an_epoch_from_the_start_and_a_new_one_after_a_revert_and_rerun(baby_api):
    await baby_api.client.post("/api/v1/baby/bootstrap", headers={"X-Test-Owner": "owner", "X-Baby-Client": "3"})
    epochs = "SELECT id, contacts_epoch FROM baby_spaces ORDER BY id"
    await run(baby_api)
    async with baby_api.engine.connect() as connection:
        first = dict((await connection.execute(text(epochs))).all())
        nullable = await connection.scalar(text("""SELECT is_nullable FROM information_schema.columns
            WHERE table_schema='public' AND table_name='baby_spaces' AND column_name='contacts_epoch'"""))
    assert first and all(first.values()) and len(set(first.values())) == len(first) and nullable == "NO"
    async with baby_api.sessions() as db:
        db.add(BabySpace(kind="family", created_by="owner", generation=1))
        await db.commit()
    async with baby_api.engine.connect() as connection:
        later = dict((await connection.execute(text(epochs))).all())
    assert len(later) > len(first) and all(later.values()), "a space made after 069 gets one too"
    await migration().revert_migration(migration_engine=baby_api.engine)
    await run(baby_api)
    async with baby_api.engine.connect() as connection:
        again = dict((await connection.execute(text(epochs))).all())
    assert again.keys() == later.keys() and not set(again.values()) & set(later.values())


def test_no_model_maps_them_so_the_running_code_cannot_require_them():
    assert not {"contacts", "contacts_revision", "contacts_epoch"} & set(BabySpace.__table__.columns.keys())


@pytest.mark.parametrize("baby_api", [61], indirect=True)
async def test_it_needs_068_first(baby_api):
    with pytest.raises(RuntimeError, match="Baby068 must precede Baby069"):
        await run(baby_api)
    assert not await present(baby_api)


@pytest.mark.parametrize("baby_api", [68], indirect=True)
async def test_production_needs_a_named_restore_point(baby_api, monkeypatch):
    monkeypatch.setattr(baby_api.settings, "environment", "production")
    monkeypatch.delenv("MIGRATION_069_RESTORE_POINT", raising=False)
    with pytest.raises(RuntimeError, match="MIGRATION_069_RESTORE_POINT"):
        await run(baby_api)
    assert not await present(baby_api)


@pytest.mark.parametrize("baby_api", [68], indirect=True)
async def test_the_running_api_keeps_working_while_it_applies(baby_api):
    c = baby_api.client
    assert (await c.patch("/api/v1/baby/profile/contacts", headers=shared.GEN, json={"doctor": {"phone": "671-555-0100"}})).status_code == 200
    await run(baby_api)
    assert (await c.get("/api/v1/baby/bootstrap", headers=shared.GEN)).json()["contacts"] == {"doctor": {"phone": "671-555-0100"}}
