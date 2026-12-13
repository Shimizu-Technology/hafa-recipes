"""The last parent deleting a family detaches their private labor links to it before the space goes (#1114)."""

from __future__ import annotations

import pytest

from app.domains.baby import lifecycle
from app.domains.baby.labor_projection import LABOR_ASSOCIATION_FIELD
from app.domains.baby.models import BabySpaceMember
from tests import test_baby_integration as shared
from tests.test_baby_changes_labor_projection import (
    _by_id,
    _fetch_changes,
    _seed_family_and_checks,
    _space_page,
)
from tests.test_baby_labor_arrival_delete import _create_labor_tables, _drop_labor_tables, _versions
from tests.test_baby_labor_family_exit import _private_check, _second_family, _state

baby_api = shared.baby_api
needs_db = pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")


async def _delete_family(api, seeded, actor="owner"):
    return await api.client.delete(f"/api/v1/baby/family/{seeded.family_id}", headers={
        "X-Baby-Client": "3", "X-Baby-Space": str(seeded.family_id), "X-Baby-Generation": "2", "X-Test-Owner": actor})


async def _set_status(api, seeded, actor, status):
    async with api.sessions() as db:
        (await db.get(BabySpaceMember, (seeded.family_id, actor))).status = status
        await db.commit()


@needs_db
@pytest.mark.asyncio
async def test_db_last_parent_delete_resends_only_the_authors_originals(baby_api):
    await _create_labor_tables(baby_api)
    try:
        seeded = await _seed_family_and_checks(baby_api, with_074=True)
        sibling_family, sibling_child = await _second_family(baby_api)
        own_sibling, _ = await _private_check(baby_api, "owner", sibling_family, sibling_child, 1, "Sibling check")
        # A former parent's link that predates exits dropping them: it goes with the space, without a signal.
        former_check, former_space = await _private_check(
            baby_api, "other", seeded.family_id, seeded.child_id, 2, "Former parent check")
        await _set_status(baby_api, seeded, "other", "left")
        seeded.extra_ids = (own_sibling, former_check)
        author = await _fetch_changes(baby_api, actor="owner")
        former = await _fetch_changes(baby_api, actor="other")
        key = str(seeded.check_a_id)
        assert _by_id(_space_page(author, seeded.personal_space_id))[key][LABOR_ASSOCIATION_FIELD]
        before = await _state(baby_api, seeded)

        response = await _delete_family(baby_api, seeded)
        assert response.status_code == 200, response.text
        after = await _state(baby_api, seeded)
        assert seeded.family_id not in after.spaces
        assert set(after.associations) == {own_sibling}
        assert after.associations[own_sibling].child_space_id == sibling_family
        # The live original stays private in the personal space with its content, exactly one revision on.
        old, new = before.records[seeded.check_a_id], after.records[seeded.check_a_id]
        assert (new.space_id, new.child_id, new.title, new.data, new.deleted_at, new.revision) == (
            old.space_id, None, old.title, old.data, None, old.revision + 1)
        assert after.spaces[seeded.personal_space_id] == before.spaces[seeded.personal_space_id] + 1
        for record_id in (seeded.deleted_check_id, seeded.plain_note_id, own_sibling, former_check):
            assert after.records[record_id].revision == before.records[record_id].revision
        assert after.records[former_check].space_id == former_space
        assert after.spaces[former_space] == before.spaces[former_space]
        assert after.spaces[sibling_family] == before.spaces[sibling_family]

        # The author's incremental sync gets the check back once with no link.
        seen = await _fetch_changes(baby_api, actor="owner", cursors=author["cursor"], versions=_versions(author))
        personal = _space_page(seen, seeded.personal_space_id)
        assert not personal.get("reset")
        items = _by_id(personal)
        assert set(items) == {key}
        assert LABOR_ASSOCIATION_FIELD not in items[key] and items[key].get("child_id") is None
        # The former parent's sync carries nothing new about their own check.
        seen = await _fetch_changes(baby_api, actor="other", cursors=former["cursor"], versions=_versions(former))
        assert str(former_check) not in {item["id"] for space in seen["spaces"] for item in space["items"]}
    finally:
        await _drop_labor_tables(baby_api)


@needs_db
@pytest.mark.asyncio
@pytest.mark.parametrize(("actor", "status"), [("owner", 409), ("caregiver", 403)])
async def test_db_refused_delete_changes_nothing(baby_api, actor, status):
    await _create_labor_tables(baby_api)
    try:
        seeded = await _seed_family_and_checks(baby_api, with_074=True)
        partner_check, _ = await _private_check(
            baby_api, "other", seeded.family_id, seeded.child_id, 2, "Partner check")
        seeded.extra_ids = (partner_check,)
        before = await _state(baby_api, seeded)
        response = await _delete_family(baby_api, seeded, actor)
        assert response.status_code == status, response.text
        after = await _state(baby_api, seeded)
        assert set(after.associations) == set(before.associations)
        assert {key: row.revision for key, row in after.records.items()} == {
            key: row.revision for key, row in before.records.items()}
        assert after.spaces == before.spaces and after.links == before.links
    finally:
        await _drop_labor_tables(baby_api)


@needs_db
@pytest.mark.asyncio
async def test_db_failed_erase_after_release_rolls_back(baby_api, monkeypatch):
    await _create_labor_tables(baby_api)
    try:
        seeded = await _seed_family_and_checks(baby_api, with_074=True)
        await _set_status(baby_api, seeded, "other", "left")
        before = await _state(baby_api, seeded)
        released = []
        original = lifecycle.release_family_labor_links

        async def release(*args, **kwargs):
            await original(*args, **kwargs)
            released.append(args[2])

        async def fail(*_args, **_kwargs):
            raise RuntimeError("synthetic failure after links are released")

        monkeypatch.setattr(lifecycle, "release_family_labor_links", release)
        monkeypatch.setattr(lifecycle, "erase_space", fail)
        with pytest.raises(RuntimeError):
            await _delete_family(baby_api, seeded)
        assert released == [seeded.family_id]
        after = await _state(baby_api, seeded)
        assert set(after.associations) == set(before.associations)
        assert after.records[seeded.check_a_id].revision == before.records[seeded.check_a_id].revision
        assert after.spaces == before.spaces and after.links == before.links
    finally:
        await _drop_labor_tables(baby_api)


@needs_db
@pytest.mark.asyncio
async def test_db_pre_074_delete_is_unchanged(baby_api):
    seeded = await _seed_family_and_checks(baby_api, with_074=False)
    await _set_status(baby_api, seeded, "other", "left")
    before = await _state(baby_api, seeded, with_074=False)
    response = await _delete_family(baby_api, seeded)
    assert response.status_code == 200, response.text
    after = await _state(baby_api, seeded, with_074=False)
    assert seeded.family_id not in after.spaces
    assert after.records[seeded.check_a_id].revision == before.records[seeded.check_a_id].revision
    assert after.spaces[seeded.personal_space_id] == before.spaces[seeded.personal_space_id]
