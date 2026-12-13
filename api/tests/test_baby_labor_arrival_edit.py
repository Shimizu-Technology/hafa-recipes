"""Editing a shared arrival so it no longer anchors a visit clears private labor links in the same transaction (#1114)."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.domains.baby import router as baby_router
from app.domains.baby.access import access_for, touch
from app.domains.baby.labor_projection import LABOR_ASSOCIATION_FIELD
from app.domains.baby.labor_storage import BabyLaborAssociation
from app.domains.baby.models import BabyChild, BabySpace, BabySpaceMember
from tests import test_baby_integration as shared
from tests.test_baby_changes_labor_projection import (
    _by_id,
    _fetch_changes,
    _seed_family_and_checks,
    _space_page,
)
from tests.test_baby_labor_arrival_delete import (
    _create_labor_tables,
    _drop_labor_tables,
    _state,
    _versions,
)

baby_api = shared.baby_api


def _grant(kind="family"):
    return SimpleNamespace(grant=lambda _row: SimpleNamespace(space=SimpleNamespace(kind=kind)), enabled=True)


def _arrival(child_id, **data):
    return SimpleNamespace(id=uuid4(), kind="journal", child_id=child_id, space_id=uuid4(), generation=2,
                           data={"birth_step": "checked_in", **data})


@pytest.mark.asyncio
async def test_unit_edits_that_keep_an_arrival_keep_its_links(monkeypatch):
    async def unexpected(*_args, **_kwargs):
        raise AssertionError("no labor storage lookup")

    monkeypatch.setattr(baby_router, "labor_storage_available", unexpected)
    child = uuid4()
    row = _arrival(child)
    access = _grant()
    for data in ({"birth_step": "checked_in"}, {"birth_step": "admitted"}, {"birth_step": "left_home", "water": None}):
        valid = SimpleNamespace(child_id=child, data=data)
        assert await baby_router.edited_arrival_anchors(None, access, row, valid) is None
    # Never an arrival, and still not one: nothing to look up.
    note = SimpleNamespace(**{**row.__dict__, "data": {"moment": True}})
    assert await baby_router.edited_arrival_anchors(
        None, access, note, SimpleNamespace(child_id=child, data={"moment": True})) is None
    # Not a journal entry, or families off.
    event = SimpleNamespace(**{**row.__dict__, "kind": "event"})
    assert await baby_router.edited_arrival_anchors(None, access, event, SimpleNamespace(child_id=None, data={})) is None
    off = SimpleNamespace(enabled=False)
    assert await baby_router.edited_arrival_anchors(None, off, row, SimpleNamespace(child_id=None, data={})) is None


@pytest.mark.asyncio
@pytest.mark.parametrize("edit", [
    {"child_id": None, "data": {"birth_step": "checked_in"}},
    {"child_id": "other", "data": {"birth_step": "checked_in"}},
    {"child_id": "same", "data": {"birth_step": "labor"}},
    {"child_id": "same", "data": {"birth_step": None}},
    {"child_id": "same", "data": {"birth_step": "checked_in", "just_me": True}},
])
async def test_unit_edits_that_end_an_arrival_read_its_anchors(monkeypatch, edit):
    child = uuid4()
    row = _arrival(child)
    looked = []

    async def anchors(_db, _access, arrival):
        looked.append(arrival)
        return []

    monkeypatch.setattr(baby_router, "arrival_anchors", anchors)
    target = {"same": child, "other": uuid4(), None: None}[edit["child_id"]]
    assert await baby_router.edited_arrival_anchors(
        None, _grant(), row, SimpleNamespace(child_id=target, data=edit["data"])) == []
    assert looked == [row]


@pytest.mark.asyncio
async def test_unit_an_edit_back_into_an_arrival_never_restores_old_links(monkeypatch):
    async def available(_db):
        return True

    async def unexpected(*_args, **_kwargs):
        raise AssertionError("no one is resent for links that stay hidden")

    monkeypatch.setattr(baby_router, "labor_storage_available", available)
    monkeypatch.setattr(baby_router, "arrival_anchors", unexpected)
    child = uuid4()
    row = _arrival(child, birth_step="labor")
    valid = SimpleNamespace(child_id=child, data={"birth_step": "checked_in"})
    # Cleared, with nobody resent: their links already read as no visit.
    assert await baby_router.edited_arrival_anchors(None, _grant(), row, valid) == []


async def _patch(api, seeded, record_id, *, actor="other", revision=1, **changes):
    return await api.client.patch(
        f"/api/v1/baby/records/{record_id}",
        json={"revision": revision, **changes},
        headers={"X-Baby-Client": "3", "X-Baby-Space": str(seeded.family_id), "X-Baby-Generation": "2",
                 "X-Test-Owner": actor},
    )


def _counted_relocks(monkeypatch):
    relocks = []
    original = baby_router.access_for

    async def counted(*args, **kwargs):
        relocks.append(kwargs.get("extra_space_ids"))
        return await original(*args, **kwargs)

    monkeypatch.setattr(baby_router, "access_for", counted)
    return relocks


async def _second_child(api, seeded):
    async with api.sessions() as db:
        family_write = await access_for(db, "owner", client="3", space_id=seeded.family_id, write=True)
        child = BabyChild(id=uuid4(), app_user_id="owner", space_id=seeded.family_id, generation=2,
                          name="Synthetic Twin", creation_hash="h_arrival_edit_twin")
        await touch(child, family_write.target)
        await db.commit()
        return child.id


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_db_partner_ending_arrival_resends_only_the_authors_unlinked_check(baby_api, monkeypatch):
    await _create_labor_tables(baby_api)
    try:
        seeded = await _seed_family_and_checks(baby_api, with_074=True)
        author = await _fetch_changes(baby_api, actor="owner")
        partner = await _fetch_changes(baby_api, actor="other")
        caregiver = await _fetch_changes(baby_api, actor="caregiver")
        before = await _state(baby_api, seeded)

        # A stale revision, and an edit that is refused, change nothing.
        stale = await _patch(baby_api, seeded, seeded.arrival_a_id, revision=5, data={"birth_step": "labor"})
        assert stale.status_code == 409, stale.text
        refused = await _patch(baby_api, seeded, seeded.arrival_a_id, data={"birth_step": "labor", "water": "nope"})
        assert refused.status_code == 422, refused.text
        unchanged = await _state(baby_api, seeded)
        assert unchanged.spaces == before.spaces
        assert unchanged.associations[seeded.check_a_id].visit_id == seeded.arrival_a_id

        relocks = _counted_relocks(monkeypatch)
        response = await _patch(baby_api, seeded, seeded.arrival_a_id, data={"birth_step": "labor"})
        assert response.status_code == 200, response.text
        assert relocks == [{seeded.personal_space_id}]
        # The editor reads the arrival only, never whose checks hung off it.
        assert str(seeded.check_a_id) not in response.text
        assert LABOR_ASSOCIATION_FIELD not in response.json()

        after = await _state(baby_api, seeded)
        check, deleted = after.associations[seeded.check_a_id], after.associations[seeded.deleted_check_id]
        assert check.visit_id is None and deleted.visit_id is None
        assert check.revision == 2 and check.child_id == seeded.child_id
        assert after.records[seeded.check_a_id].revision == before.records[seeded.check_a_id].revision + 1
        assert after.records[seeded.check_a_id].data["check"] == {"dilation_cm": 5}
        assert after.records[seeded.deleted_check_id].revision == before.records[seeded.deleted_check_id].revision
        assert after.records[seeded.plain_note_id].revision == before.records[seeded.plain_note_id].revision
        assert after.records[seeded.arrival_a_id].data["birth_step"] == "labor"
        assert after.spaces[seeded.family_id] == before.spaces[seeded.family_id] + 1
        assert after.spaces[seeded.personal_space_id] == before.spaces[seeded.personal_space_id] + 1
        assert after.versions == before.versions

        author_next = await _fetch_changes(
            baby_api, actor="owner", cursors=author["cursor"], versions=_versions(author))
        personal = _space_page(author_next, seeded.personal_space_id)
        assert not personal.get("reset")
        items = _by_id(personal)
        assert set(items) == {str(seeded.check_a_id)}
        association = items[str(seeded.check_a_id)][LABOR_ASSOCIATION_FIELD]
        assert association["visit_id"] is None and association["revision"] == 2
        assert association["child_id"] == str(seeded.child_id)
        family = _space_page(author_next, seeded.family_id)
        assert not family.get("reset")
        assert _by_id(family)[str(seeded.arrival_a_id)]["data"]["birth_step"] == "labor"

        for actor, page in (("other", partner), ("caregiver", caregiver)):
            seen = await _fetch_changes(baby_api, actor=actor, cursors=page["cursor"], versions=_versions(page))
            ids = {item["id"] for space in seen["spaces"] for item in space["items"]}
            assert str(seeded.check_a_id) not in ids
            assert all(LABOR_ASSOCIATION_FIELD not in item for space in seen["spaces"] for item in space["items"])
            assert all(not space.get("reset") for space in seen["spaces"])

        # The same edit again, then one making it an arrival again: no relock, no resend, and the link stays gone.
        relocks.clear()
        again = await _patch(baby_api, seeded, seeded.arrival_a_id, revision=2, data={"birth_step": "labor"})
        assert again.status_code == 200, again.text
        back = await _patch(baby_api, seeded, seeded.arrival_a_id, revision=3, data={"birth_step": "checked_in"})
        assert back.status_code == 200, back.text
        assert relocks == []
        final = await _state(baby_api, seeded)
        assert final.associations[seeded.check_a_id].visit_id is None
        assert final.associations[seeded.check_a_id].revision == 2
        assert final.records[seeded.check_a_id].revision == after.records[seeded.check_a_id].revision
        assert final.spaces[seeded.personal_space_id] == after.spaces[seeded.personal_space_id]
    finally:
        await _drop_labor_tables(baby_api)


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
@pytest.mark.parametrize("move", ["whole_family", "other_baby"])
async def test_db_moving_arrival_to_another_baby_unlinks(baby_api, monkeypatch, move):
    await _create_labor_tables(baby_api)
    try:
        seeded = await _seed_family_and_checks(baby_api, with_074=True)
        target = await _second_child(baby_api, seeded) if move == "other_baby" else None
        relocks = _counted_relocks(monkeypatch)
        response = await _patch(baby_api, seeded, seeded.arrival_a_id, child_id=str(target) if target else None)
        assert response.status_code == 200, response.text
        assert relocks == [{seeded.personal_space_id}]
        after = await _state(baby_api, seeded)
        assert after.records[seeded.arrival_a_id].child_id == target
        assert after.associations[seeded.check_a_id].visit_id is None
        # The check keeps its own baby: no other visit, no other child.
        assert after.associations[seeded.check_a_id].child_id == seeded.child_id
    finally:
        await _drop_labor_tables(baby_api)


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_db_time_and_step_edits_on_the_same_baby_keep_links(baby_api, monkeypatch):
    await _create_labor_tables(baby_api)
    try:
        seeded = await _seed_family_and_checks(baby_api, with_074=True)
        author = await _fetch_changes(baby_api, actor="owner")
        before = await _state(baby_api, seeded)
        relocks = _counted_relocks(monkeypatch)
        edits = [
            {"occurred_at": "2026-12-01T23:59:00+10:00", "title": "Checked in late"},
            {"data": {"birth_step": "admitted"}},
            {"child_id": str(seeded.child_id), "data": {"birth_step": "left_home"}},
        ]
        for revision, edit in enumerate(edits, start=1):
            response = await _patch(baby_api, seeded, seeded.arrival_a_id, revision=revision, **edit)
            assert response.status_code == 200, response.text
        assert relocks == []
        after = await _state(baby_api, seeded)
        assert after.associations[seeded.check_a_id].visit_id == seeded.arrival_a_id
        assert after.associations[seeded.check_a_id].revision == before.associations[seeded.check_a_id].revision
        assert after.spaces[seeded.personal_space_id] == before.spaces[seeded.personal_space_id]
        author_next = await _fetch_changes(
            baby_api, actor="owner", cursors=author["cursor"], versions=_versions(author))
        assert _by_id(_space_page(author_next, seeded.personal_space_id)) == {}
    finally:
        await _drop_labor_tables(baby_api)


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_db_failed_arrival_edit_rolls_back_anchor_and_resend(baby_api, monkeypatch):
    await _create_labor_tables(baby_api)
    try:
        seeded = await _seed_family_and_checks(baby_api, with_074=True)
        before = await _state(baby_api, seeded)

        async def fail(*_args, **_kwargs):
            raise RuntimeError("synthetic failure after anchor release")

        monkeypatch.setattr(baby_router, "refresh_labor_media_access", fail)
        with pytest.raises(RuntimeError):
            await _patch(baby_api, seeded, seeded.arrival_a_id, data={"birth_step": "labor"})
        after = await _state(baby_api, seeded)
        assert after.associations[seeded.check_a_id].visit_id == seeded.arrival_a_id
        assert after.associations[seeded.check_a_id].revision == 1
        assert after.records[seeded.check_a_id].revision == before.records[seeded.check_a_id].revision
        assert after.records[seeded.arrival_a_id].data["birth_step"] == "checked_in"
        assert after.spaces == before.spaces
    finally:
        await _drop_labor_tables(baby_api)


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_db_arrival_edit_waits_for_the_authors_personal_space_lock(baby_api):
    await _create_labor_tables(baby_api)
    try:
        seeded = await _seed_family_and_checks(baby_api, with_074=True)
        async with baby_api.sessions() as holder:
            await holder.scalar(select(BabySpace.id).where(BabySpace.id == seeded.personal_space_id).with_for_update())
            pending = asyncio.create_task(_patch(baby_api, seeded, seeded.arrival_a_id, data={"birth_step": "labor"}))
            await asyncio.sleep(0.5)
            assert not pending.done()
            await holder.commit()
        response = await asyncio.wait_for(pending, timeout=10)
        assert response.status_code == 200, response.text
        assert (await _state(baby_api, seeded)).associations[seeded.check_a_id].visit_id is None
    finally:
        await _drop_labor_tables(baby_api)


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_db_pre_074_arrival_edit_is_unchanged(baby_api):
    seeded = await _seed_family_and_checks(baby_api, with_074=False)
    author = await _fetch_changes(baby_api, actor="owner")
    response = await _patch(baby_api, seeded, seeded.arrival_a_id, data={"birth_step": "labor"})
    assert response.status_code == 200, response.text
    author_next = await _fetch_changes(
        baby_api, actor="owner", cursors=author["cursor"], versions=_versions(author))
    assert _by_id(_space_page(author_next, seeded.personal_space_id)) == {}
    assert _by_id(_space_page(author_next, seeded.family_id))[str(seeded.arrival_a_id)]["data"]["birth_step"] == "labor"


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
@pytest.mark.parametrize("change", ["left", "caregiver", "stale_generation"])
async def test_db_invalid_anchor_is_cleared_on_edit_without_touching_personal_history(baby_api, monkeypatch, change):
    await _create_labor_tables(baby_api)
    try:
        seeded = await _seed_family_and_checks(baby_api, with_074=True)
        async with baby_api.sessions() as db:
            member = await db.get(BabySpaceMember, (seeded.family_id, "owner"))
            if change == "caregiver":
                member.role = change
            elif change == "stale_generation":
                (await db.get(BabyLaborAssociation, seeded.check_a_id)).child_generation += 1
            else:
                member.status = change
            await db.commit()

        async def unexpected_relock(*args, **kwargs):
            pytest.fail("An invalid link must not require the author's personal space")

        monkeypatch.setattr(baby_router, "access_for", unexpected_relock)
        before = await _state(baby_api, seeded)
        response = await _patch(baby_api, seeded, seeded.arrival_a_id, data={"birth_step": "labor"})
        assert response.status_code == 200, response.text
        after = await _state(baby_api, seeded)
        assert after.associations[seeded.check_a_id].visit_id is None
        assert after.spaces[seeded.personal_space_id] == before.spaces[seeded.personal_space_id]
        old, new = before.records[seeded.check_a_id], after.records[seeded.check_a_id]
        assert (new.revision, new.updated_at, new.change_seq) == (old.revision, old.updated_at, old.change_seq)
    finally:
        await _drop_labor_tables(baby_api)
