"""Deleting a shared arrival clears private labor visit anchors in the same transaction (#1114)."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.domains.baby import router as baby_router
from app.domains.baby.labor_projection import LABOR_ASSOCIATION_FIELD
from app.domains.baby.labor_storage import LABOR_TABLES, BabyLaborAssociation
from app.domains.baby.models import BabyRecord, BabySpace, BabySpaceMember
from tests import test_baby_integration as shared
from tests.test_baby_changes_labor_projection import (
    _by_id,
    _fetch_changes,
    _seed_family_and_checks,
    _space_page,
)

baby_api = shared.baby_api


@pytest.mark.asyncio
async def test_unit_arrival_anchors_skip_storage_when_family_off_or_not_journal(monkeypatch):
    async def unexpected(*_args, **_kwargs):
        raise AssertionError("no labor storage lookup")

    monkeypatch.setattr(baby_router, "labor_storage_available", unexpected)
    journal = SimpleNamespace(id=uuid4(), kind="journal")
    assert await baby_router.arrival_anchors(None, SimpleNamespace(enabled=False), journal) is None
    event = SimpleNamespace(id=uuid4(), kind="event")
    assert await baby_router.arrival_anchors(None, SimpleNamespace(enabled=True), event) is None


def _versions(page):
    return {space["id"]: space["access_version"] for space in page["spaces"]}


async def _create_labor_tables(api):
    async with api.engine.begin() as conn:
        await conn.run_sync(lambda sync: BabyLaborAssociation.metadata.create_all(sync, tables=list(LABOR_TABLES)))


async def _drop_labor_tables(api):
    async with api.engine.begin() as conn:
        await conn.run_sync(
            lambda sync: BabyLaborAssociation.metadata.drop_all(sync, tables=list(reversed(LABOR_TABLES))))


async def _delete(api, seeded, record_id, *, actor="other", revision=1):
    return await api.client.delete(
        f"/api/v1/baby/records/{record_id}",
        params={"revision": revision},
        headers={"X-Baby-Client": "3", "X-Baby-Space": str(seeded.family_id), "X-Baby-Generation": "2",
                 "X-Test-Owner": actor},
    )


async def _state(api, seeded):
    async with api.sessions() as db:
        associations = {row.record_id: row for row in await db.scalars(select(BabyLaborAssociation))}
        records = {row.id: row for row in await db.scalars(select(BabyRecord).where(
            BabyRecord.id.in_([seeded.check_a_id, seeded.deleted_check_id, seeded.plain_note_id, seeded.arrival_a_id])))}
        spaces = {row.id: row.change_seq for row in await db.scalars(select(BabySpace))}
        versions = {(row.space_id, row.app_user_id): row.access_version
                    for row in await db.scalars(select(BabySpaceMember))}
    return SimpleNamespace(associations=associations, records=records, spaces=spaces, versions=versions)


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_db_partner_deleting_arrival_resends_only_the_authors_unlinked_check(baby_api, monkeypatch):
    await _create_labor_tables(baby_api)
    try:
        seeded = await _seed_family_and_checks(baby_api, with_074=True)
        # Everyone is caught up before the delete.
        author = await _fetch_changes(baby_api, actor="owner")
        partner = await _fetch_changes(baby_api, actor="other")
        caregiver = await _fetch_changes(baby_api, actor="caregiver")
        before = await _state(baby_api, seeded)

        # A stale revision changes nothing.
        stale = await _delete(baby_api, seeded, seeded.arrival_a_id, revision=5)
        assert stale.status_code == 409, stale.text
        assert (await _state(baby_api, seeded)).spaces == before.spaces

        # The partner holds no lock on the author's personal space, so this takes the relock path.
        relocks = []
        original = baby_router.access_for

        async def counted(*args, **kwargs):
            relocks.append(kwargs.get("extra_space_ids"))
            return await original(*args, **kwargs)

        monkeypatch.setattr(baby_router, "access_for", counted)
        response = await _delete(baby_api, seeded, seeded.arrival_a_id)
        assert response.status_code == 204, response.text
        assert relocks == [{seeded.personal_space_id}]
        assert response.content == b""

        after = await _state(baby_api, seeded)
        check, deleted = (after.associations[seeded.check_a_id], after.associations[seeded.deleted_check_id])
        assert check.visit_id is None and deleted.visit_id is None
        assert check.revision == 2 and deleted.revision == 2
        # No other visit is picked, and the child link stays.
        assert check.child_id == seeded.child_id
        assert after.records[seeded.check_a_id].revision == before.records[seeded.check_a_id].revision + 1
        assert after.records[seeded.check_a_id].title == "Private check A"
        assert after.records[seeded.check_a_id].data["check"] == {"dilation_cm": 5}
        # A trashed original and an unanchored note aren't resent.
        assert after.records[seeded.deleted_check_id].revision == before.records[seeded.deleted_check_id].revision
        assert after.records[seeded.plain_note_id].revision == before.records[seeded.plain_note_id].revision
        assert after.records[seeded.arrival_a_id].deleted_at is not None
        # Only the arrival's own stamp moves the family feed; family access stays the same.
        assert after.spaces[seeded.family_id] == before.spaces[seeded.family_id] + 1
        assert after.spaces[seeded.personal_space_id] == before.spaces[seeded.personal_space_id] + 1
        assert after.versions == before.versions

        # The author's caught-up incremental sync gets the unlinked check, with no reset.
        author_next = await _fetch_changes(
            baby_api, actor="owner", cursors=author["cursor"], versions=_versions(author))
        personal = _space_page(author_next, seeded.personal_space_id)
        assert not personal.get("reset")
        items = _by_id(personal)
        assert set(items) == {str(seeded.check_a_id)}
        association = items[str(seeded.check_a_id)][LABOR_ASSOCIATION_FIELD]
        assert association["visit_id"] is None
        assert association["revision"] == 2
        assert association["child_id"] == str(seeded.child_id)
        family = _space_page(author_next, seeded.family_id)
        assert not family.get("reset")
        assert _by_id(family)[str(seeded.arrival_a_id)]["removed"] is True

        # The partner and the caregiver learn only that the arrival went.
        for actor, page in (("other", partner), ("caregiver", caregiver)):
            seen = await _fetch_changes(baby_api, actor=actor, cursors=page["cursor"], versions=_versions(page))
            ids = {item["id"] for space in seen["spaces"] for item in space["items"]}
            assert str(seeded.check_a_id) not in ids
            assert all(LABOR_ASSOCIATION_FIELD not in item for space in seen["spaces"] for item in space["items"])
            assert all(not space.get("reset") for space in seen["spaces"])

        # A repeated delete is gone, and nothing moves again.
        again = await _delete(baby_api, seeded, seeded.arrival_a_id, revision=2)
        assert again.status_code == 404, again.text
        assert (await _state(baby_api, seeded)).spaces == after.spaces
    finally:
        await _drop_labor_tables(baby_api)


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_db_author_deleting_arrival_clears_own_anchor_without_relock(baby_api, monkeypatch):
    await _create_labor_tables(baby_api)
    try:
        seeded = await _seed_family_and_checks(baby_api, with_074=True)
        calls = []
        original = baby_router.access_for

        async def counted(*args, **kwargs):
            calls.append(kwargs.get("extra_space_ids"))
            return await original(*args, **kwargs)

        monkeypatch.setattr(baby_router, "access_for", counted)
        response = await _delete(baby_api, seeded, seeded.arrival_a_id, actor="owner")
        assert response.status_code == 204, response.text
        assert calls == []
        after = await _state(baby_api, seeded)
        assert after.associations[seeded.check_a_id].visit_id is None
    finally:
        await _drop_labor_tables(baby_api)


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_db_failed_arrival_delete_rolls_back_anchor_and_resend(baby_api, monkeypatch):
    await _create_labor_tables(baby_api)
    try:
        seeded = await _seed_family_and_checks(baby_api, with_074=True)
        before = await _state(baby_api, seeded)

        async def fail(*_args, **_kwargs):
            raise RuntimeError("synthetic failure after anchor release")

        monkeypatch.setattr(baby_router, "refresh_labor_media_access", fail)
        with pytest.raises(RuntimeError):
            await _delete(baby_api, seeded, seeded.arrival_a_id)
        after = await _state(baby_api, seeded)
        assert after.associations[seeded.check_a_id].visit_id == seeded.arrival_a_id
        assert after.associations[seeded.check_a_id].revision == 1
        assert after.records[seeded.check_a_id].revision == before.records[seeded.check_a_id].revision
        assert after.records[seeded.arrival_a_id].deleted_at is None
        assert after.spaces == before.spaces
    finally:
        await _drop_labor_tables(baby_api)


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_db_arrival_delete_waits_for_the_authors_personal_space_lock(baby_api):
    await _create_labor_tables(baby_api)
    try:
        seeded = await _seed_family_and_checks(baby_api, with_074=True)
        async with baby_api.sessions() as holder:
            await holder.scalar(select(BabySpace.id).where(BabySpace.id == seeded.personal_space_id).with_for_update())
            pending = asyncio.create_task(_delete(baby_api, seeded, seeded.arrival_a_id))
            await asyncio.sleep(0.5)
            assert not pending.done()
            await holder.commit()
        response = await asyncio.wait_for(pending, timeout=10)
        assert response.status_code == 204, response.text
        after = await _state(baby_api, seeded)
        assert after.associations[seeded.check_a_id].visit_id is None
    finally:
        await _drop_labor_tables(baby_api)


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_db_pre_074_arrival_delete_is_unchanged(baby_api):
    seeded = await _seed_family_and_checks(baby_api, with_074=False)
    author = await _fetch_changes(baby_api, actor="owner")
    response = await _delete(baby_api, seeded, seeded.arrival_a_id)
    assert response.status_code == 204, response.text
    author_next = await _fetch_changes(
        baby_api, actor="owner", cursors=author["cursor"], versions=_versions(author))
    assert _by_id(_space_page(author_next, seeded.personal_space_id)) == {}
    assert _by_id(_space_page(author_next, seeded.family_id))[str(seeded.arrival_a_id)]["removed"] is True


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
@pytest.mark.parametrize("change", ["removed", "left", "caregiver", "stale_generation", "inactive_personal"])
async def test_db_invalid_anchor_is_cleared_without_touching_personal_history(baby_api, monkeypatch, change):
    await _create_labor_tables(baby_api)
    try:
        seeded = await _seed_family_and_checks(baby_api, with_074=True)
        async with baby_api.sessions() as db:
            member = await db.get(BabySpaceMember, (seeded.family_id, "owner"))
            if change == "caregiver":
                member.role = change
            elif change == "stale_generation":
                (await db.get(BabyLaborAssociation, seeded.check_a_id)).child_generation += 1
            elif change == "inactive_personal":
                (await db.get(BabySpace, seeded.personal_space_id)).status = "deleted"
            else:
                member.status = change
            await db.commit()

        async def unexpected_relock(*args, **kwargs):
            pytest.fail("An invalid link must not require the author's personal space")

        monkeypatch.setattr(baby_router, "access_for", unexpected_relock)
        before = await _state(baby_api, seeded)
        response = await _delete(baby_api, seeded, seeded.arrival_a_id)
        assert response.status_code == 204, response.text
        after = await _state(baby_api, seeded)
        assert after.associations[seeded.check_a_id].visit_id is None
        assert after.spaces[seeded.personal_space_id] == before.spaces[seeded.personal_space_id]
        old, new = before.records[seeded.check_a_id], after.records[seeded.check_a_id]
        assert (new.revision, new.updated_at, new.change_seq) == (old.revision, old.updated_at, old.change_seq)
    finally:
        await _drop_labor_tables(baby_api)
