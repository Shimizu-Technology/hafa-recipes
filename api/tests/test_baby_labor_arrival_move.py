"""Moving a shared arrival to another space clears private labor links in the same transaction (#1114)."""

from __future__ import annotations

import asyncio
import importlib
from types import SimpleNamespace
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.domains.baby import family_router
from app.domains.baby import moves as baby_moves
from app.domains.baby import router as baby_router
from app.domains.baby.labor_projection import LABOR_ASSOCIATION_FIELD
from app.domains.baby.labor_storage import BabyLaborAssociation
from app.domains.baby.models import BabyMembership, BabySpace, BabySpaceMember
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


def _grant(kind, space_id=None, generation=2):
    return SimpleNamespace(id=space_id or uuid4(), generation=generation, space=SimpleNamespace(kind=kind))


def _arrival(source, **data):
    return SimpleNamespace(id=uuid4(), kind="journal", child_id=uuid4(), space_id=source.id,
                           generation=source.generation, data={"birth_step": "checked_in", **data})


def _access(source):
    return SimpleNamespace(enabled=True, grant=lambda _row: source)


@pytest.mark.asyncio
async def test_unit_a_move_that_keeps_an_arrival_in_place_keeps_its_links(monkeypatch):
    async def unexpected(*_args, **_kwargs):
        raise AssertionError("no labor storage lookup")

    monkeypatch.setattr(baby_moves, "labor_storage_available", unexpected)
    monkeypatch.setattr(baby_router, "arrival_anchors", unexpected)
    family = _grant("family")
    row = _arrival(family)
    assert await baby_moves.moved_arrival_anchors(None, _access(family), row, family) is None
    # Never an arrival, and still not one, wherever it goes.
    note = SimpleNamespace(**{**row.__dict__, "data": {"moment": True}})
    assert await baby_moves.moved_arrival_anchors(None, _access(family), note, _grant("personal"), just_me=True) is None
    source = SimpleNamespace(**{**row.__dict__, "kind": "source"})
    assert await baby_moves.moved_arrival_anchors(None, _access(family), source, _grant("personal")) is None
    off = SimpleNamespace(enabled=False)
    assert await baby_moves.moved_arrival_anchors(None, off, row, _grant("personal")) is None


@pytest.mark.asyncio
@pytest.mark.parametrize("destination", ["personal", "other_family"])
async def test_unit_an_arrival_leaving_its_space_reads_its_anchors(monkeypatch, destination):
    looked = []

    async def anchors(_db, _access, arrival):
        looked.append(arrival)
        return []

    monkeypatch.setattr(baby_router, "arrival_anchors", anchors)
    family = _grant("family")
    row = _arrival(family)
    target = _grant("personal" if destination == "personal" else "family")
    assert await baby_moves.moved_arrival_anchors(
        None, _access(family), row, target, just_me=destination == "personal") == []
    assert looked == [row]


@pytest.mark.asyncio
async def test_unit_an_arrival_moved_back_never_restores_old_links(monkeypatch):
    async def available(_db):
        return True

    async def unexpected(*_args, **_kwargs):
        raise AssertionError("no one is resent for links that stay hidden")

    monkeypatch.setattr(baby_moves, "labor_storage_available", available)
    monkeypatch.setattr(baby_router, "arrival_anchors", unexpected)
    personal, family = _grant("personal"), _grant("family")
    row = _arrival(personal, just_me=True)
    # In a personal space it still reads as an arrival; leaving it keeps nobody's link either.
    monkeypatch.setattr(baby_router, "arrival_anchors", lambda *_args: asyncio.sleep(0, result=[]))
    assert await baby_moves.moved_arrival_anchors(None, _access(personal), row, family) == []
    # A shared step that was kept to one parent comes back into view: old links are cleared, never resent.
    monkeypatch.setattr(baby_router, "arrival_anchors", unexpected)
    hidden = _arrival(family, just_me=True)
    assert await baby_moves.moved_arrival_anchors(None, _access(family), hidden, family) == []


async def _contract(api):
    await importlib.import_module("migrations.058_contract_baby_spaces").run_migration(
        configured=api.settings, migration_engine=api.engine)


async def _personal(api, actor):
    async with api.sessions() as db:
        return (await db.get(BabyMembership, actor)).personal_space_id


async def _move(api, record_id, *, space_id, to, actor="other", revision=1, generation=2):
    return await api.client.post(
        f"/api/v1/baby/records/{record_id}/move",
        json={"revision": revision, "space_id": str(to)},
        headers={"X-Baby-Client": "3", "X-Baby-Space": str(space_id), "X-Baby-Generation": str(generation),
                 "X-Test-Owner": actor},
    )


def _counted_relocks(monkeypatch):
    relocks = []
    original = family_router.access_for

    async def counted(*args, **kwargs):
        # The route's own dependency asks too, with no spaces beyond the mover's held ones (none here).
        if kwargs.get("extra_space_ids"):
            relocks.append(set(kwargs["extra_space_ids"]))
        return await original(*args, **kwargs)

    monkeypatch.setattr(family_router, "access_for", counted)
    return relocks


async def _seed(api):
    seeded = await _seed_family_and_checks(api, with_074=True)
    await _contract(api)
    return SimpleNamespace(**seeded.__dict__, partner_personal_id=await _personal(api, "other"))


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_db_partner_moving_arrival_to_just_me_resends_only_the_authors_unlinked_check(baby_api, monkeypatch):
    await _create_labor_tables(baby_api)
    try:
        seeded = await _seed(baby_api)
        author = await _fetch_changes(baby_api, actor="owner")
        partner = await _fetch_changes(baby_api, actor="other")
        caregiver = await _fetch_changes(baby_api, actor="caregiver")
        before = await _state(baby_api, seeded)

        # A stale revision, and someone who didn't write it, change nothing.
        stale = await _move(baby_api, seeded.arrival_a_id, space_id=seeded.family_id,
                            to=seeded.partner_personal_id, revision=5)
        assert stale.status_code == 409, stale.text
        theirs = await _move(baby_api, seeded.arrival_a_id, space_id=seeded.family_id,
                             to=seeded.personal_space_id, actor="owner")
        assert theirs.status_code == 403, theirs.text
        refused = await _move(baby_api, seeded.arrival_a_id, space_id=seeded.family_id,
                              to=seeded.partner_personal_id, actor="caregiver")
        assert refused.status_code in {403, 404}, refused.text
        unchanged = await _state(baby_api, seeded)
        assert unchanged.spaces == before.spaces
        assert unchanged.associations[seeded.check_a_id].visit_id == seeded.arrival_a_id
        assert unchanged.associations[seeded.check_a_id].revision == 1

        relocks = _counted_relocks(monkeypatch)
        response = await _move(baby_api, seeded.arrival_a_id, space_id=seeded.family_id,
                               to=seeded.partner_personal_id)
        assert response.status_code == 200, response.text
        assert relocks == [{seeded.personal_space_id}]
        # The mover reads the arrival only, never whose checks hung off it.
        assert str(seeded.check_a_id) not in response.text
        assert LABOR_ASSOCIATION_FIELD not in response.json()
        assert response.json()["data"]["just_me"] is True

        after = await _state(baby_api, seeded)
        check, deleted = after.associations[seeded.check_a_id], after.associations[seeded.deleted_check_id]
        assert check.visit_id is None and deleted.visit_id is None
        assert check.revision == 2 and check.child_id == seeded.child_id
        assert check.child_space_id == seeded.family_id
        assert after.records[seeded.check_a_id].revision == before.records[seeded.check_a_id].revision + 1
        assert after.records[seeded.check_a_id].data["check"] == {"dilation_cm": 5}
        assert after.records[seeded.check_a_id].space_id == seeded.personal_space_id
        assert after.records[seeded.deleted_check_id].revision == before.records[seeded.deleted_check_id].revision
        assert after.records[seeded.plain_note_id].revision == before.records[seeded.plain_note_id].revision
        assert after.records[seeded.arrival_a_id].space_id == seeded.partner_personal_id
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
        family = _space_page(author_next, seeded.family_id)
        assert not family.get("reset")
        assert _by_id(family)[str(seeded.arrival_a_id)].get("removed") is True

        for actor, page in (("other", partner), ("caregiver", caregiver)):
            seen = await _fetch_changes(baby_api, actor=actor, cursors=page["cursor"], versions=_versions(page))
            ids = {item["id"] for space in seen["spaces"] for item in space["items"]}
            assert str(seeded.check_a_id) not in ids
            assert all(LABOR_ASSOCIATION_FIELD not in item for space in seen["spaces"] for item in space["items"])

        # Moved back, it's shared again with its links still gone and nobody resent.
        relocks.clear()
        back = await _move(baby_api, seeded.arrival_a_id, space_id=seeded.partner_personal_id,
                           to=seeded.family_id, revision=after.records[seeded.arrival_a_id].revision,
                           generation=response.json()["generation"])
        assert back.status_code == 200, back.text
        assert relocks == []
        final = await _state(baby_api, seeded)
        assert final.records[seeded.arrival_a_id].space_id == seeded.family_id
        assert "just_me" not in final.records[seeded.arrival_a_id].data
        assert final.associations[seeded.check_a_id].visit_id is None
        assert final.associations[seeded.check_a_id].revision == 2
        assert final.records[seeded.check_a_id].revision == after.records[seeded.check_a_id].revision
        assert final.spaces[seeded.personal_space_id] == after.spaces[seeded.personal_space_id]
        settled = await _fetch_changes(
            baby_api, actor="owner", cursors=author_next["cursor"], versions=_versions(author_next))
        assert _by_id(_space_page(settled, seeded.personal_space_id)) == {}
    finally:
        await _drop_labor_tables(baby_api)


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_db_moving_a_plain_entry_or_a_second_arrival_keeps_links(baby_api, monkeypatch):
    await _create_labor_tables(baby_api)
    try:
        seeded = await _seed(baby_api)
        before = await _state(baby_api, seeded)
        relocks = _counted_relocks(monkeypatch)
        # Arrival B anchors nobody: it leaves without relocking or touching the check.
        response = await _move(baby_api, seeded.arrival_b_id, space_id=seeded.family_id,
                               to=seeded.partner_personal_id)
        assert response.status_code == 200, response.text
        assert relocks == []
        after = await _state(baby_api, seeded)
        assert after.associations[seeded.check_a_id].visit_id == seeded.arrival_a_id
        assert after.associations[seeded.check_a_id].revision == 1
        assert after.spaces[seeded.personal_space_id] == before.spaces[seeded.personal_space_id]
    finally:
        await _drop_labor_tables(baby_api)


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_db_failed_arrival_move_rolls_back_anchor_resend_and_move(baby_api, monkeypatch):
    await _create_labor_tables(baby_api)
    try:
        seeded = await _seed(baby_api)
        before = await _state(baby_api, seeded)
        clear = baby_router.clear_visit_anchor

        async def fail(db, **kwargs):
            await clear(db, **kwargs)
            raise RuntimeError("synthetic failure after anchor release")

        monkeypatch.setattr(baby_router, "clear_visit_anchor", fail)
        with pytest.raises(RuntimeError):
            await _move(baby_api, seeded.arrival_a_id, space_id=seeded.family_id, to=seeded.partner_personal_id)
        after = await _state(baby_api, seeded)
        assert after.associations[seeded.check_a_id].visit_id == seeded.arrival_a_id
        assert after.associations[seeded.check_a_id].revision == 1
        assert after.records[seeded.check_a_id].revision == before.records[seeded.check_a_id].revision
        assert after.records[seeded.arrival_a_id].space_id == seeded.family_id
        assert after.records[seeded.arrival_a_id].revision == before.records[seeded.arrival_a_id].revision
        assert after.spaces == before.spaces
        assert after.versions == before.versions
    finally:
        await _drop_labor_tables(baby_api)


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_db_arrival_move_waits_for_the_authors_personal_space_lock(baby_api):
    await _create_labor_tables(baby_api)
    try:
        seeded = await _seed(baby_api)
        async with baby_api.sessions() as holder:
            await holder.scalar(select(BabySpace.id).where(BabySpace.id == seeded.personal_space_id).with_for_update())
            pending = asyncio.create_task(_move(
                baby_api, seeded.arrival_a_id, space_id=seeded.family_id, to=seeded.partner_personal_id))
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
async def test_db_pre_074_arrival_move_is_unchanged(baby_api, monkeypatch):
    seeded = await _seed_family_and_checks(baby_api, with_074=False)
    await _contract(baby_api)
    partner_personal = await _personal(baby_api, "other")
    author = await _fetch_changes(baby_api, actor="owner")
    relocks = _counted_relocks(monkeypatch)
    response = await _move(baby_api, seeded.arrival_a_id, space_id=seeded.family_id, to=partner_personal)
    assert response.status_code == 200, response.text
    assert relocks == []
    author_next = await _fetch_changes(
        baby_api, actor="owner", cursors=author["cursor"], versions=_versions(author))
    assert _by_id(_space_page(author_next, seeded.personal_space_id)) == {}
    back = await _move(baby_api, seeded.arrival_a_id, space_id=partner_personal, to=seeded.family_id,
                       revision=response.json()["revision"], generation=response.json()["generation"])
    assert back.status_code == 200, back.text


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
@pytest.mark.parametrize("change", ["left", "caregiver", "stale_generation"])
async def test_db_invalid_anchor_is_cleared_on_move_without_touching_personal_history(baby_api, monkeypatch, change):
    await _create_labor_tables(baby_api)
    try:
        seeded = await _seed(baby_api)
        async with baby_api.sessions() as db:
            member = await db.get(BabySpaceMember, (seeded.family_id, "owner"))
            if change == "caregiver":
                member.role = change
            elif change == "stale_generation":
                (await db.get(BabyLaborAssociation, seeded.check_a_id)).child_generation += 1
            else:
                member.status = change
            await db.commit()
        relocks = _counted_relocks(monkeypatch)
        before = await _state(baby_api, seeded)
        response = await _move(baby_api, seeded.arrival_a_id, space_id=seeded.family_id,
                               to=seeded.partner_personal_id)
        assert response.status_code == 200, response.text
        # An invalid link never needs the former parent's personal space.
        assert relocks == []
        after = await _state(baby_api, seeded)
        assert after.associations[seeded.check_a_id].visit_id is None
        assert after.spaces[seeded.personal_space_id] == before.spaces[seeded.personal_space_id]
        old, new = before.records[seeded.check_a_id], after.records[seeded.check_a_id]
        assert (new.revision, new.updated_at, new.change_seq) == (old.revision, old.updated_at, old.change_seq)
    finally:
        await _drop_labor_tables(baby_api)
