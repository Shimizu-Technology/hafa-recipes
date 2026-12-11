"""Migration 073: Today's photos in two columns on baby_children that nothing running needs, and a way back."""
import importlib
import os
from uuid import uuid4

import pytest
from sqlalchemy import text

from app.domains.baby.models import BABY_TABLES, BabyChild
from app.domains.baby.runtime import schema_complete
from app.domains.baby.schema import ALLOWED_FORMS
from tests import test_baby_access as foundation
from tests import test_baby_family_records as records
from tests import test_baby_integration as shared

baby_api, family = shared.baby_api, foundation.family
pytestmark = pytest.mark.skipif(
    not os.environ.get("TEST_DATABASE_URL"), reason="Disposable TEST_DATABASE_URL required"
)
API = "/api/v1/baby"


def migration():
    return importlib.import_module("migrations.073_add_baby_today_photos")


async def present(api):
    async with api.engine.connect() as connection:
        return set((await connection.execute(text("""SELECT column_name FROM information_schema.columns
            WHERE table_schema='public' AND table_name='baby_children' AND column_name LIKE 'today%'"""))).scalars())


async def schema_ok(api):
    async with api.engine.connect() as connection:
        return await schema_complete(connection, tables=BABY_TABLES, allowed_forms=ALLOWED_FORMS)


async def run(api):
    await migration().run_migration(configured=api.settings, migration_engine=api.engine)


async def a_baby(api, details):
    """A baby as the running code saves it, which doesn't know the new columns."""
    identifier = uuid4()
    async with api.sessions() as db:
        space = await db.scalar(text("SELECT personal_space_id FROM baby_memberships WHERE app_user_id = 'owner'"))
        db.add(BabyChild(id=identifier, app_user_id="owner", space_id=space, generation=1, name="Mia",
                         details=details, creation_hash="0" * 64))
        await db.commit()
    return identifier


async def lists(api):
    async with api.engine.connect() as connection:
        return {row.id: (row.today_photos, row.today_revision, row.details) for row in await connection.execute(
            text("SELECT id, today_photos, today_revision, details FROM baby_children"))}


@pytest.mark.parametrize("baby_api", [69], indirect=True)
async def test_it_adds_the_columns_once_and_reverts_cleanly(baby_api):
    assert not await present(baby_api) and await schema_ok(baby_api) is True
    await run(baby_api)
    await run(baby_api)
    assert await present(baby_api) == {"today_photos", "today_revision"} and await schema_ok(baby_api) is True
    async with baby_api.engine.connect() as connection:
        assert await connection.scalar(text("SELECT count(*) FROM schema_migrations WHERE version = 73")) == 1
        assert set((await connection.execute(text("""SELECT column_name || ':' || is_nullable || ':' || column_default
            FROM information_schema.columns WHERE table_name='baby_children' AND column_name LIKE 'today%'"""))).scalars()) == {
            "today_photos:NO:'[]'::jsonb", "today_revision:NO:0"}
    await migration().revert_migration(migration_engine=baby_api.engine)
    assert not await present(baby_api) and await schema_ok(baby_api) is True
    async with baby_api.engine.connect() as connection:
        assert await connection.scalar(text("SELECT count(*) FROM schema_migrations WHERE version = 73")) == 0


@pytest.mark.parametrize("baby_api", [69], indirect=True)
async def test_a_list_an_earlier_draft_kept_in_details_moves_out_of_them(baby_api):
    assert (await baby_api.client.post(API + "/bootstrap", headers=shared.GEN)).status_code == 200
    drafted = await a_baby(baby_api, {"sex": "girl", "today_photos": ["a", "b"], "today_revision": 3})
    plain = await a_baby(baby_api, {"sex": "boy"})
    await run(baby_api)
    after = await lists(baby_api)
    assert after[drafted] == (["a", "b"], 3, {"sex": "girl"}) and after[plain] == ([], 0, {"sex": "boy"})
    # Running it again changes nothing, and a list already in the columns wins over one left in details.
    async with baby_api.engine.begin() as connection:
        await connection.execute(text("""UPDATE baby_children SET details = details || '{"today_photos": ["x"], "today_revision": 9}'
            WHERE id = :id"""), {"id": drafted})
    await run(baby_api)
    assert (await lists(baby_api))[drafted] == (["a", "b"], 3, {"sex": "girl"})


def test_no_model_maps_them_so_the_running_code_cannot_require_them():
    assert not {"today_photos", "today_revision"} & set(BabyChild.__table__.columns.keys())


@pytest.mark.parametrize("baby_api", [68], indirect=True)
async def test_it_needs_069_first(baby_api):
    with pytest.raises(RuntimeError, match="Baby069 must precede Baby073"):
        await run(baby_api)
    assert not await present(baby_api)


@pytest.mark.parametrize("baby_api", [69], indirect=True)
async def test_production_needs_a_named_restore_point(baby_api, monkeypatch):
    monkeypatch.setattr(baby_api.settings, "environment", "production")
    monkeypatch.delenv("MIGRATION_073_RESTORE_POINT", raising=False)
    with pytest.raises(RuntimeError, match="MIGRATION_073_RESTORE_POINT"):
        await run(baby_api)
    assert not await present(baby_api)
    monkeypatch.setenv("MIGRATION_073_RESTORE_POINT", "neon-branch-before-073")
    await run(baby_api)
    assert await present(baby_api) == {"today_photos", "today_revision"}


@pytest.mark.parametrize("baby_api", [69], indirect=True)
async def test_until_it_applies_each_person_keeps_her_own_list(baby_api, family):
    """Before 073 the API answers as it did: no shared Today, no list on the baby, and her profile list saves as before.
    Once it's applied, the next request shares Today, and reverting it goes back to her own list."""
    c, h = baby_api.client, records.headers(family)
    for actor in ("owner", "other"):
        assert (await c.post(API + "/bootstrap", headers={"X-Test-Owner": actor, "X-Baby-Client": "3"})).status_code == 200
    child = await c.post(API + "/children", headers=h, json={"name": "Mia"})
    assert child.status_code == 200 and "today_photos" not in child.json(), child.text
    child = child.json()["id"]
    boot = (await c.post(API + "/bootstrap", headers={"X-Test-Owner": "owner", "X-Baby-Client": "3"})).json()
    assert "shared_today" not in boot and "today_photos" not in boot["children"][0]
    saved = await c.patch(API + "/profile", headers=h, json={"today_photos_by_child": {child: ["photo1"]}})
    assert saved.status_code == 200 and saved.json()["today_photos"] == [{"id": "photo1", "child": child}], saved.text
    assert (await c.post(f"{API}/children/{child}/today-photos", headers=h, json={"add": []})).status_code == 404
    await run(baby_api)
    boot = (await c.post(API + "/bootstrap", headers={"X-Test-Owner": "owner", "X-Baby-Client": "3"})).json()
    assert boot["shared_today"] is True and boot["children"][0]["today_photos"] == []
    assert (await c.post(f"{API}/children/{child}/today-photos", headers=h, json={"add": []})).status_code == 200
    await migration().revert_migration(migration_engine=baby_api.engine)
    saved = await c.patch(API + "/profile", headers=h, json={"today_photos_by_child": {child: ["photo2"]}})
    assert saved.status_code == 200 and saved.json()["today_photos"] == [{"id": "photo2", "child": child}], saved.text
    assert "shared_today" not in (await c.get(API + "/bootstrap", headers={"X-Test-Owner": "owner", "X-Baby-Client": "3"})).json()
