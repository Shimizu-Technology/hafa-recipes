"""Deleting a child profile detaches private labor links to it in the same transaction (#1114)."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.domains.baby import router as baby_router
from app.domains.baby.access import access_for, touch
from app.domains.baby.labor_projection import LABOR_ASSOCIATION_FIELD
from app.domains.baby.labor_storage import BabyLaborAssociation, upsert_labor_association
from app.domains.baby.models import (
    BabyChild,
    BabyMembership,
    BabyRecord,
    BabySpace,
    BabySpaceMember,
)
from tests import test_baby_integration as shared
from tests import test_baby_labor_build85_guard as guard_tests
from tests.test_baby_changes_labor_projection import (
    NOW,
    _by_id,
    _fetch_changes,
    _seed_family_and_checks,
    _space_page,
)
from tests.test_baby_labor_arrival_delete import _create_labor_tables, _drop_labor_tables, _versions

baby_api = shared.baby_api


@pytest.mark.asyncio
async def test_unit_child_holders_skip_storage_when_family_off(monkeypatch):
    async def unexpected(*_args, **_kwargs):
        raise AssertionError("no labor storage lookup")

    monkeypatch.setattr(baby_router, "labor_storage_available", unexpected)
    child = SimpleNamespace(id=uuid4())
    assert await baby_router.child_association_holders(None, SimpleNamespace(enabled=False), child) is None
    # Nothing to release, and no storage is touched.
    await baby_router.release_child_associations(None, SimpleNamespace(enabled=False), child, None)


async def _delete_child(api, seeded, *, actor="other", revision=None, family=True):
    if revision is None:
        async with api.sessions() as db:
            revision = (await db.get(BabyChild, seeded.child_id)).revision
    headers = {"X-Baby-Client": "3", "X-Test-Owner": actor}
    if family:
        headers |= {"X-Baby-Space": str(seeded.family_id), "X-Baby-Generation": "2"}
    return await api.client.delete(
        f"/api/v1/baby/children/{seeded.child_id}", params={"revision": revision}, headers=headers)


async def _state(api, seeded, *, with_074=True):
    async with api.sessions() as db:
        associations = ({row.record_id: row for row in await db.scalars(select(BabyLaborAssociation))}
                        if with_074 else {})
        records = {row.id: row for row in await db.scalars(select(BabyRecord).where(BabyRecord.id.in_(
            [seeded.check_a_id, seeded.deleted_check_id, seeded.plain_note_id,
             seeded.arrival_a_id, *getattr(seeded, "extra_ids", ())])))}
        spaces = {row.id: row.change_seq for row in await db.scalars(select(BabySpace))}
        versions = {(row.space_id, row.app_user_id): row.access_version
                    for row in await db.scalars(select(BabySpaceMember))}
        child = await db.get(BabyChild, seeded.child_id)
    return SimpleNamespace(associations=associations, records=records, spaces=spaces, versions=versions, child=child)


async def _add_partner_check(api, seeded):
    """The partner's own private check on the same child, in their personal space."""
    async with api.sessions() as db:
        member = await db.get(BabyMembership, "other")
        space = await db.get(BabySpace, member.personal_space_id)
        check = BabyRecord(
            id=uuid4(), app_user_id="other", space_id=space.id, generation=space.generation, kind="journal",
            title="Partner private check", body="", child_id=None, occurred_at=NOW,
            data={"birth_step": "check", "just_me": True}, creation_hash="h_child_delete_partner",
        )
        await touch(check, (await access_for(db, "other", client="3", space_id=space.id, write=True)).target)
        await db.flush()
        await upsert_labor_association(
            db, record_id=check.id, app_user_id="other", personal_space_id=space.id,
            personal_generation=space.generation, child_id=seeded.child_id, child_space_id=seeded.family_id,
            child_generation=2, visit_id=None, phase="delivery", time_precision="exact",
            expected_lifecycle_id=None, expected_revision=None,
        )
        await db.commit()
        return check.id, space.id


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_db_partner_deleting_child_resends_only_each_authors_unlinked_check(baby_api, monkeypatch):
    await _create_labor_tables(baby_api)
    try:
        seeded = await _seed_family_and_checks(baby_api, with_074=True)
        partner_check, partner_space = await _add_partner_check(baby_api, seeded)
        seeded.extra_ids = (partner_check,)
        author = await _fetch_changes(baby_api, actor="owner")
        partner = await _fetch_changes(baby_api, actor="other")
        caregiver = await _fetch_changes(baby_api, actor="caregiver")
        before = await _state(baby_api, seeded)

        # A stale revision changes nothing.
        stale = await _delete_child(baby_api, seeded, revision=before.child.revision + 4)
        assert stale.status_code == 409, stale.text
        assert (await _state(baby_api, seeded)).spaces == before.spaces

        relocks = []
        original = baby_router.access_for

        async def counted(*args, **kwargs):
            relocks.append(kwargs.get("extra_space_ids"))
            return await original(*args, **kwargs)

        monkeypatch.setattr(baby_router, "access_for", counted)
        response = await _delete_child(baby_api, seeded)
        assert response.status_code == 204, response.text
        assert response.content == b""
        # The partner already holds their own personal space; only the author's is added, once.
        assert relocks == [{seeded.personal_space_id}]

        after = await _state(baby_api, seeded)
        assert after.child.deleted_at is not None
        # Every link to the child is gone, live or trashed, so no later save can revive one.
        assert after.associations == {}
        # Private originals stay where they were, with their content, and only live ones are resent.
        for record_id in (seeded.check_a_id, partner_check):
            old, new = before.records[record_id], after.records[record_id]
            assert new.revision == old.revision + 1
            assert (new.space_id, new.child_id, new.title, new.data, new.deleted_at) == (
                old.space_id, None, old.title, old.data, None)
        assert after.records[seeded.check_a_id].data["check"] == {"dilation_cm": 5}
        assert after.records[seeded.deleted_check_id].revision == before.records[seeded.deleted_check_id].revision
        assert after.records[seeded.plain_note_id].revision == before.records[seeded.plain_note_id].revision
        assert after.spaces[seeded.personal_space_id] == before.spaces[seeded.personal_space_id] + 1
        assert after.spaces[partner_space] == before.spaces[partner_space] + 1
        assert after.versions == before.versions

        # Each author's caught-up incremental sync gets only their own check, with no link and no reset.
        for actor, page, space_id, record_id in (
            ("owner", author, seeded.personal_space_id, seeded.check_a_id),
            ("other", partner, partner_space, partner_check),
        ):
            seen = await _fetch_changes(baby_api, actor=actor, cursors=page["cursor"], versions=_versions(page))
            personal = _space_page(seen, space_id)
            assert not personal.get("reset")
            items = _by_id(personal)
            assert set(items) == {str(record_id)}
            assert LABOR_ASSOCIATION_FIELD not in items[str(record_id)]
            assert items[str(record_id)].get("child_id") is None
            assert all(not space.get("reset") for space in seen["spaces"])
            other_record = partner_check if record_id == seeded.check_a_id else seeded.check_a_id
            assert str(other_record) not in {item["id"] for space in seen["spaces"] for item in space["items"]}

        # The caregiver learns nothing about either private check.
        seen = await _fetch_changes(baby_api, actor="caregiver", cursors=caregiver["cursor"],
                                    versions=_versions(caregiver))
        ids = {item["id"] for space in seen["spaces"] for item in space["items"]}
        assert not ids & {str(seeded.check_a_id), str(partner_check)}
        assert all(LABOR_ASSOCIATION_FIELD not in item for space in seen["spaces"] for item in space["items"])

        # A repeated delete finds nothing, and nothing moves again.
        again = await _delete_child(baby_api, seeded, revision=after.child.revision)
        assert again.status_code == 404, again.text
        assert (await _state(baby_api, seeded)).spaces == after.spaces
    finally:
        await _drop_labor_tables(baby_api)


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_db_author_deleting_child_needs_no_relock(baby_api, monkeypatch):
    await _create_labor_tables(baby_api)
    try:
        seeded = await _seed_family_and_checks(baby_api, with_074=True)
        calls = []
        original = baby_router.access_for

        async def counted(*args, **kwargs):
            calls.append(kwargs.get("extra_space_ids"))
            return await original(*args, **kwargs)

        monkeypatch.setattr(baby_router, "access_for", counted)
        response = await _delete_child(baby_api, seeded, actor="owner")
        assert response.status_code == 204, response.text
        assert calls == []
        assert (await _state(baby_api, seeded)).associations == {}
    finally:
        await _drop_labor_tables(baby_api)


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_db_failed_child_delete_rolls_back_links_and_resend(baby_api, monkeypatch):
    await _create_labor_tables(baby_api)
    try:
        seeded = await _seed_family_and_checks(baby_api, with_074=True)
        before = await _state(baby_api, seeded)

        async def fail(*_args, **_kwargs):
            raise RuntimeError("synthetic failure after links are released")

        monkeypatch.setattr(baby_router, "settle_running_feeds", fail)
        with pytest.raises(RuntimeError):
            await _delete_child(baby_api, seeded)
        after = await _state(baby_api, seeded)
        assert set(after.associations) == {seeded.check_a_id, seeded.deleted_check_id}
        assert after.associations[seeded.check_a_id].revision == 1
        assert after.records[seeded.check_a_id].revision == before.records[seeded.check_a_id].revision
        assert after.child.deleted_at is None and after.child.revision == before.child.revision
        assert after.spaces == before.spaces
    finally:
        await _drop_labor_tables(baby_api)


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_db_child_delete_waits_for_the_authors_personal_space_lock(baby_api):
    await _create_labor_tables(baby_api)
    try:
        seeded = await _seed_family_and_checks(baby_api, with_074=True)
        async with baby_api.sessions() as holder:
            await holder.scalar(select(BabySpace.id).where(BabySpace.id == seeded.personal_space_id).with_for_update())
            pending = asyncio.create_task(_delete_child(baby_api, seeded))
            await asyncio.sleep(0.5)
            assert not pending.done()
            await holder.commit()
        response = await asyncio.wait_for(pending, timeout=10)
        assert response.status_code == 204, response.text
        assert (await _state(baby_api, seeded)).associations == {}
    finally:
        await _drop_labor_tables(baby_api)


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_db_access_change_between_reads_relocks_once_then_conflicts(baby_api, monkeypatch):
    await _create_labor_tables(baby_api)
    try:
        seeded = await _seed_family_and_checks(baby_api, with_074=True)
        before = await _state(baby_api, seeded)
        original = baby_router.access_for

        async def without_extra(*args, **kwargs):
            # Simulates a grant set that changed again between attempts: the author's space never gets locked.
            kwargs["extra_space_ids"] = ()
            return await original(*args, **kwargs)

        monkeypatch.setattr(baby_router, "access_for", without_extra)
        response = await _delete_child(baby_api, seeded)
        assert response.status_code == 409, response.text
        after = await _state(baby_api, seeded)
        assert set(after.associations) == {seeded.check_a_id, seeded.deleted_check_id}
        assert after.child.deleted_at is None
        assert after.spaces == before.spaces
    finally:
        await _drop_labor_tables(baby_api)


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
@pytest.mark.parametrize("change", ["removed", "left", "caregiver", "stale_generation", "inactive_personal"])
async def test_db_invalid_link_is_dropped_without_touching_personal_history(baby_api, monkeypatch, change):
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
        response = await _delete_child(baby_api, seeded)
        assert response.status_code == 204, response.text
        after = await _state(baby_api, seeded)
        assert after.associations == {}
        assert after.spaces[seeded.personal_space_id] == before.spaces[seeded.personal_space_id]
        old, new = before.records[seeded.check_a_id], after.records[seeded.check_a_id]
        assert (new.revision, new.updated_at, new.change_seq, new.title, new.data) == (
            old.revision, old.updated_at, old.change_seq, old.title, old.data)
    finally:
        await _drop_labor_tables(baby_api)


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_db_child_delete_leaves_other_childrens_links(baby_api):
    await _create_labor_tables(baby_api)
    try:
        seeded = await _seed_family_and_checks(baby_api, with_074=True)
        async with baby_api.sessions() as db:
            sibling = BabyChild(id=uuid4(), app_user_id="owner", space_id=seeded.family_id, generation=2,
                                name="Synthetic Sibling", creation_hash="h_child_delete_sibling")
            db.add(sibling)
            await db.flush()
            association = await db.get(BabyLaborAssociation, seeded.deleted_check_id)
            association.child_id, association.visit_id = sibling.id, None
            await db.commit()
        response = await _delete_child(baby_api, seeded)
        assert response.status_code == 204, response.text
        after = await _state(baby_api, seeded)
        assert set(after.associations) == {seeded.deleted_check_id}
        assert after.associations[seeded.deleted_check_id].child_id == sibling.id
    finally:
        await _drop_labor_tables(baby_api)


@pytest.mark.parametrize("baby_api", [75], indirect=True)
@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_db_build85_mapped_saves_stay_stale_after_child_delete(baby_api):
    family_id, record_id = await guard_tests._created(baby_api, with_child=True)
    async with baby_api.sessions() as db:
        # Before the delete, Build 85 can still save through its mapping.
        assert (await guard_tests._write(db, family_id, record_id)).outcome == "write"
        await db.rollback()
        association = await db.get(BabyLaborAssociation, record_id)
        child = await db.get(BabyChild, association.child_id)
        before = await db.get(BabyRecord, record_id)
        before = (before.space_id, before.title, before.data, before.revision)
    response = await baby_api.client.delete(
        f"/api/v1/baby/children/{child.id}", params={"revision": child.revision},
        headers={"X-Baby-Client": "3", "X-Test-Owner": "owner", "X-Baby-Space": str(family_id),
                 "X-Baby-Generation": "1"})
    assert response.status_code == 204, response.text
    async with baby_api.sessions() as db:
        assert await db.get(BabyLaborAssociation, record_id) is None
        original = await db.get(BabyRecord, record_id)
        assert (original.space_id, original.title, original.data, original.revision) == (*before[:3], before[3] + 1)
    # Neither a queued edit nor a lost-reply create retry can revive the link.
    await guard_tests._rejected(baby_api, "stale", lambda db: guard_tests._write(db, family_id, record_id))
    await guard_tests._rejected(baby_api, "stale", lambda db: guard_tests._create(
        db, family_id, record_id, guard_tests.FIRST))


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_db_pre_074_child_delete_is_unchanged(baby_api):
    seeded = await _seed_family_and_checks(baby_api, with_074=False)
    author = await _fetch_changes(baby_api, actor="owner")
    before = await _state(baby_api, seeded, with_074=False)
    response = await _delete_child(baby_api, seeded)
    assert response.status_code == 204, response.text
    after = await _state(baby_api, seeded, with_074=False)
    assert after.records[seeded.check_a_id].revision == before.records[seeded.check_a_id].revision
    author_next = await _fetch_changes(
        baby_api, actor="owner", cursors=author["cursor"], versions=_versions(author))
    assert _by_id(_space_page(author_next, seeded.personal_space_id)) == {}


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
@pytest.mark.parametrize("direct", [False, True])
async def test_personal_child_delete_resends_linked_check_once(baby_api, direct):
    await _create_labor_tables(baby_api)
    try:
        seeded = await _seed_family_and_checks(baby_api, with_074=True)
        space_id = seeded.personal_space_id
        async with baby_api.sessions() as db:
            grant = (await access_for(db, "owner", client="3", space_id=space_id, write=True)).target
            child = BabyChild(id=uuid4(), app_user_id="owner", space_id=space_id, generation=grant.generation,
                              name="Personal child", creation_hash="personal-child")
            await touch(child, grant)
            await db.flush()
            link = await db.get(BabyLaborAssociation, seeded.check_a_id)
            link.child_id, link.child_space_id, link.child_generation = child.id, space_id, grant.generation
            link.visit_id = None
            check = await db.get(BabyRecord, seeded.check_a_id)
            if direct:
                check.child_id = child.id
                await touch(check, grant)
            revision = check.revision
            await db.commit()

        page = await _fetch_changes(baby_api, actor="owner")
        key = str(seeded.check_a_id)
        assert _by_id(_space_page(page, space_id))[key][LABOR_ASSOCIATION_FIELD]["child_id"] == str(child.id)
        response = await baby_api.client.delete(
            f"/api/v1/baby/children/{child.id}", params={"revision": child.revision},
            headers={"X-Baby-Client": "3", "X-Test-Owner": "owner", "X-Baby-Space": str(space_id),
                     "X-Baby-Generation": str(child.generation)})
        assert response.status_code == 204, response.text
        delta = await _fetch_changes(baby_api, actor="owner", cursors=page["cursor"], versions=_versions(page))
        personal = _space_page(delta, space_id)
        assert not personal.get("reset")
        item = _by_id(personal)[key]
        assert item["revision"] == revision + 1
        assert item.get("child_id") is None and not item.get(LABOR_ASSOCIATION_FIELD)
    finally:
        await _drop_labor_tables(baby_api)
