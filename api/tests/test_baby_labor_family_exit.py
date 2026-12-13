"""Leaving or being removed from a family detaches that parent's private labor links to it (#1114)."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.domains.baby import lifecycle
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
from tests import test_baby_family_recheck as recheck
from tests import test_baby_integration as shared
from tests.test_baby_changes_labor_projection import (
    NOW,
    _by_id,
    _fetch_changes,
    _seed_family_and_checks,
    _space_page,
)
from tests.test_baby_labor_arrival_delete import _create_labor_tables, _drop_labor_tables, _versions

baby_api = shared.baby_api
# The real invite flow: owner plus an accepted second parent and caregiver, flags on, 058 applied.
fam, privacy_api, shared_privacy_api = recheck.fam, recheck.privacy_api, recheck.shared_privacy_api
needs_db = pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")


@pytest.mark.asyncio
async def test_unit_release_skips_pre_074_storage(monkeypatch):
    async def absent(_db):
        return False

    monkeypatch.setattr(lifecycle, "labor_tables_exist", absent)
    # No query is issued: the database is never touched.
    await lifecycle.release_family_labor_links(None, "owner", uuid4(), ())


async def _exit(api, seeded, *, removed=False, actor="owner"):
    by = "other" if removed else actor
    headers = {"X-Baby-Client": "3", "X-Baby-Space": str(seeded.family_id), "X-Baby-Generation": "2",
               "X-Test-Owner": by}
    path = f"/api/v1/baby/family/{seeded.family_id}"
    if removed:
        return await api.client.delete(f"{path}/members/{actor}", headers=headers)
    return await api.client.post(f"{path}/leave", headers=headers)


async def _state(api, seeded, *, with_074=True):
    async with api.sessions() as db:
        associations = ({row.record_id: row for row in await db.scalars(select(BabyLaborAssociation))}
                        if with_074 else {})
        records = {row.id: row for row in await db.scalars(select(BabyRecord).where(BabyRecord.id.in_(
            [seeded.check_a_id, seeded.deleted_check_id, seeded.plain_note_id, *getattr(seeded, "extra_ids", ())])))}
        spaces = {row.id: row.change_seq for row in await db.scalars(select(BabySpace))}
        links = {(row.space_id, row.app_user_id): (row.status, row.access_version)
                 for row in await db.scalars(select(BabySpaceMember))}
    return SimpleNamespace(associations=associations, records=records, spaces=spaces, links=links)


async def _rejoin(api, seeded, actor="owner"):
    """Simulate rejoining as a parent with the same family and personal generations."""
    async with api.sessions() as db:
        link = await db.get(BabySpaceMember, (seeded.family_id, actor))
        link.status, link.role, link.access_version = "active", "parent", link.access_version + 1
        await db.commit()


async def _private_check(api, actor, family_id, child_id, generation, title):
    """A private check in `actor`'s personal space linked to a family child."""
    async with api.sessions() as db:
        member = await db.get(BabyMembership, actor)
        grant = (await access_for(db, actor, client="3", space_id=member.personal_space_id, write=True)).target
        check = BabyRecord(
            id=uuid4(), app_user_id=actor, space_id=grant.id, generation=grant.generation, kind="journal",
            title=title, body="", child_id=None, occurred_at=NOW,
            data={"birth_step": "check", "just_me": True}, creation_hash=f"h_exit_{uuid4().hex}",
        )
        await touch(check, grant)
        await db.flush()
        await upsert_labor_association(
            db, record_id=check.id, app_user_id=actor, personal_space_id=grant.id,
            personal_generation=grant.generation, child_id=child_id, child_space_id=family_id,
            child_generation=generation, visit_id=None, phase="delivery", time_precision="exact",
            expected_lifecycle_id=None, expected_revision=None,
        )
        await db.commit()
        return check.id, grant.id


async def _second_family(api):
    """Another family the owner parents, with its own child."""
    async with api.sessions() as db:
        family = BabySpace(id=uuid4(), kind="family", generation=1, created_by="owner")
        db.add(family)
        await db.flush()
        db.add(BabySpaceMember(space_id=family.id, app_user_id="owner", role="parent", access_version=1))
        await db.commit()
    async with api.sessions() as db:
        grant = (await access_for(db, "owner", client="3", space_id=family.id, write=True)).target
        child = BabyChild(id=uuid4(), app_user_id="owner", space_id=family.id, generation=1,
                          name="Synthetic Sibling", creation_hash="h_exit_sibling")
        await touch(child, grant)
        await db.commit()
    return family.id, child.id


@needs_db
@pytest.mark.asyncio
@pytest.mark.parametrize("removed", [False, True])
async def test_db_exit_resends_only_the_authors_originals_and_rejoin_revives_nothing(baby_api, removed):
    await _create_labor_tables(baby_api)
    try:
        seeded = await _seed_family_and_checks(baby_api, with_074=True)
        author = await _fetch_changes(baby_api, actor="owner")
        partner = await _fetch_changes(baby_api, actor="other")
        caregiver = await _fetch_changes(baby_api, actor="caregiver")
        key = str(seeded.check_a_id)
        assert _by_id(_space_page(author, seeded.personal_space_id))[key][LABOR_ASSOCIATION_FIELD]
        before = await _state(baby_api, seeded)

        response = await _exit(baby_api, seeded, removed=removed)
        assert response.status_code == 200, response.text
        after = await _state(baby_api, seeded)
        assert after.associations == {}
        assert after.links[(seeded.family_id, "owner")] == (
            "removed" if removed else "left", before.links[(seeded.family_id, "owner")][1] + 1)
        # The live original stays private in the personal space with its content, one revision on.
        old, new = before.records[seeded.check_a_id], after.records[seeded.check_a_id]
        assert (new.space_id, new.child_id, new.title, new.data, new.deleted_at, new.revision) == (
            old.space_id, None, old.title, old.data, None, old.revision + 1)
        for record_id in (seeded.deleted_check_id, seeded.plain_note_id):
            assert after.records[record_id].revision == before.records[record_id].revision
        assert after.spaces[seeded.personal_space_id] == before.spaces[seeded.personal_space_id] + 1

        # The author's incremental sync gets the check back once with no link.
        seen = await _fetch_changes(baby_api, actor="owner", cursors=author["cursor"], versions=_versions(author))
        personal = _space_page(seen, seeded.personal_space_id)
        assert not personal.get("reset")
        items = _by_id(personal)
        assert set(items) == {key}
        assert LABOR_ASSOCIATION_FIELD not in items[key] and items[key].get("child_id") is None

        # Neither the partner nor the caregiver learns anything about it.
        for actor, page in (("other", partner), ("caregiver", caregiver)):
            seen = await _fetch_changes(baby_api, actor=actor, cursors=page["cursor"], versions=_versions(page))
            ids = {item["id"] for space in seen["spaces"] for item in space["items"]}
            assert key not in ids and str(seeded.deleted_check_id) not in ids
            assert all(LABOR_ASSOCIATION_FIELD not in item for space in seen["spaces"] for item in space["items"])
        assert after.spaces[seeded.family_id] >= before.spaces[seeded.family_id]

        # Rejoining with the same generations finds no link to revive.
        await _rejoin(baby_api, seeded)
        page = await _fetch_changes(baby_api, actor="owner")
        item = _by_id(_space_page(page, seeded.personal_space_id))[key]
        assert LABOR_ASSOCIATION_FIELD not in item and item.get("child_id") is None
        assert (await _state(baby_api, seeded)).associations == {}
    finally:
        await _drop_labor_tables(baby_api)


@needs_db
@pytest.mark.asyncio
@pytest.mark.parametrize("removed", [False, True])
async def test_db_exit_keeps_sibling_family_and_partner_links(baby_api, removed):
    await _create_labor_tables(baby_api)
    try:
        seeded = await _seed_family_and_checks(baby_api, with_074=True)
        sibling_family, sibling_child = await _second_family(baby_api)
        own_sibling, _ = await _private_check(baby_api, "owner", sibling_family, sibling_child, 1, "Sibling check")
        partner_check, partner_space = await _private_check(
            baby_api, "other", seeded.family_id, seeded.child_id, 2, "Partner check")
        seeded.extra_ids = (own_sibling, partner_check)
        before = await _state(baby_api, seeded)

        response = await _exit(baby_api, seeded, removed=removed)
        assert response.status_code == 200, response.text
        after = await _state(baby_api, seeded)
        assert set(after.associations) == {own_sibling, partner_check}
        assert after.associations[own_sibling].child_space_id == sibling_family
        assert after.associations[partner_check].app_user_id == "other"
        for record_id in (own_sibling, partner_check):
            assert after.records[record_id].revision == before.records[record_id].revision
        assert after.spaces[partner_space] == before.spaces[partner_space]
        assert after.spaces[sibling_family] == before.spaces[sibling_family]
    finally:
        await _drop_labor_tables(baby_api)


@needs_db
@pytest.mark.asyncio
async def test_db_removal_waits_for_the_removed_parents_personal_space_lock(baby_api):
    await _create_labor_tables(baby_api)
    try:
        seeded = await _seed_family_and_checks(baby_api, with_074=True)
        async with baby_api.sessions() as holder:
            await holder.scalar(select(BabySpace.id).where(BabySpace.id == seeded.personal_space_id).with_for_update())
            pending = asyncio.create_task(_exit(baby_api, seeded, removed=True))
            await asyncio.sleep(0.5)
            assert not pending.done()
            await holder.commit()
        response = await asyncio.wait_for(pending, timeout=10)
        assert response.status_code == 200, response.text
        assert (await _state(baby_api, seeded)).associations == {}
    finally:
        await _drop_labor_tables(baby_api)


@needs_db
@pytest.mark.asyncio
async def test_db_unlocked_personal_space_conflicts_without_partial_changes(baby_api, monkeypatch):
    await _create_labor_tables(baby_api)
    try:
        seeded = await _seed_family_and_checks(baby_api, with_074=True)
        before = await _state(baby_api, seeded)
        original = lifecycle.lock_family_data

        async def without_member(db, owner, **kwargs):
            # A grant set discovered before the link existed: the removed parent's space is never locked.
            return await original(db, owner, space_id=kwargs.get("space_id"))

        monkeypatch.setattr(lifecycle, "lock_family_data", without_member)
        response = await _exit(baby_api, seeded, removed=True)
        assert response.status_code == 409, response.text
        after = await _state(baby_api, seeded)
        assert set(after.associations) == set(before.associations)
        assert after.spaces == before.spaces and after.links == before.links
    finally:
        await _drop_labor_tables(baby_api)


@needs_db
@pytest.mark.asyncio
async def test_db_last_parent_refusal_and_failed_exit_roll_back(baby_api, monkeypatch):
    await _create_labor_tables(baby_api)
    try:
        seeded = await _seed_family_and_checks(baby_api, with_074=True)
        async with baby_api.sessions() as db:
            (await db.get(BabySpaceMember, (seeded.family_id, "other"))).status = "left"
            await db.commit()
        before = await _state(baby_api, seeded)
        response = await _exit(baby_api, seeded)
        assert response.status_code == 409, response.text
        after = await _state(baby_api, seeded)
        assert set(after.associations) == set(before.associations)
        assert after.records[seeded.check_a_id].revision == before.records[seeded.check_a_id].revision
        assert after.spaces == before.spaces and after.links == before.links

        async with baby_api.sessions() as db:
            (await db.get(BabySpaceMember, (seeded.family_id, "other"))).status = "active"
            await db.commit()
        before = await _state(baby_api, seeded)

        async def fail(*_args, **_kwargs):
            raise RuntimeError("synthetic failure after links are released")

        monkeypatch.setattr(lifecycle, "erase_conversations", fail)
        with pytest.raises(RuntimeError):
            await _exit(baby_api, seeded)
        after = await _state(baby_api, seeded)
        assert set(after.associations) == set(before.associations)
        assert after.records[seeded.check_a_id].revision == before.records[seeded.check_a_id].revision
        assert after.spaces == before.spaces and after.links == before.links
    finally:
        await _drop_labor_tables(baby_api)


@needs_db
@pytest.mark.asyncio
async def test_db_removing_a_former_parent_drops_stale_links_quietly(baby_api):
    await _create_labor_tables(baby_api)
    try:
        seeded = await _seed_family_and_checks(baby_api, with_074=True)
        async with baby_api.sessions() as db:
            (await db.get(BabySpaceMember, (seeded.family_id, "owner"))).status = "left"
            await db.commit()
        before = await _state(baby_api, seeded)
        response = await _exit(baby_api, seeded, removed=True)
        assert response.status_code == 200, response.text
        after = await _state(baby_api, seeded)
        assert after.associations == {}
        assert after.spaces[seeded.personal_space_id] == before.spaces[seeded.personal_space_id]
        assert after.records[seeded.check_a_id].revision == before.records[seeded.check_a_id].revision
    finally:
        await _drop_labor_tables(baby_api)


@needs_db
@pytest.mark.asyncio
@pytest.mark.parametrize("removed", [False, True])
async def test_db_pre_074_exit_is_unchanged(baby_api, removed):
    seeded = await _seed_family_and_checks(baby_api, with_074=False)
    before = await _state(baby_api, seeded, with_074=False)
    response = await _exit(baby_api, seeded, removed=removed)
    assert response.status_code == 200, response.text
    after = await _state(baby_api, seeded, with_074=False)
    assert after.records[seeded.check_a_id].revision == before.records[seeded.check_a_id].revision
    assert after.spaces[seeded.personal_space_id] == before.spaces[seeded.personal_space_id]


@needs_db
@pytest.mark.asyncio
async def test_db_family_off_exit_routes_stay_closed(baby_api):
    seeded = await _seed_family_and_checks(baby_api, with_074=False)
    baby_api.settings.baby_family_enabled = False
    response = await _exit(baby_api, seeded)
    assert response.status_code == 404, response.text


@needs_db
@pytest.mark.asyncio
async def test_db_account_erasure_with_links_keeps_partner_data(baby_api):
    await _create_labor_tables(baby_api)
    try:
        seeded = await _seed_family_and_checks(baby_api, with_074=True)
        partner_check, _ = await _private_check(
            baby_api, "other", seeded.family_id, seeded.child_id, 2, "Partner check")
        # The Baby steps account deletion runs before it removes the account row. That row's own cascades are
        # migration 058's (the child keeps its family), which this schema predates.
        async with baby_api.sessions() as db:
            grants = await lifecycle.lock_family_data(db, "owner")
            await lifecycle.erase_baby_account(db, "owner", grants)
            await db.commit()
        async with baby_api.sessions() as db:
            assert (await db.get(BabySpaceMember, (seeded.family_id, "owner"))).status == "left"
            assert await db.get(BabySpace, seeded.personal_space_id) is None
            assert await db.get(BabyRecord, seeded.check_a_id) is None
            assert set(await db.scalars(select(BabyLaborAssociation.record_id))) == {partner_check}
            assert await db.get(BabySpace, seeded.family_id) is not None
    finally:
        await _drop_labor_tables(baby_api)


@needs_db
@pytest.mark.asyncio
async def test_db_baby_erase_after_leaving_keeps_partner_links(baby_api):
    await _create_labor_tables(baby_api)
    try:
        seeded = await _seed_family_and_checks(baby_api, with_074=True)
        partner_check, _ = await _private_check(
            baby_api, "other", seeded.family_id, seeded.child_id, 2, "Partner check")
        assert (await _exit(baby_api, seeded)).status_code == 200
        async with baby_api.sessions() as db:
            generation = (await db.get(BabyMembership, "owner")).generation
        response = await baby_api.client.delete(
            "/api/v1/baby/data", params={"generation": generation},
            headers={"X-Baby-Client": "3", "X-Test-Owner": "owner", "X-Baby-Space": str(seeded.personal_space_id),
                     "X-Baby-Generation": str(generation)})
        assert response.status_code == 200, response.text
        async with baby_api.sessions() as db:
            assert await db.get(BabyRecord, seeded.check_a_id) is None
            assert set(await db.scalars(select(BabyLaborAssociation.record_id))) == {partner_check}
    finally:
        await _drop_labor_tables(baby_api)


@needs_db
@pytest.mark.asyncio
async def test_db_real_leave_and_invite_rejoin_revives_no_link(fam):
    await _create_labor_tables(fam.api)
    try:
        async with fam.api.sessions() as db:
            grant = (await access_for(db, "owner", client="3", space_id=fam.family, write=True)).target
            child = BabyChild(id=uuid4(), app_user_id="owner", space_id=fam.family, generation=grant.generation,
                              name="Synthetic Baby", creation_hash="h_exit_rejoin_child")
            await touch(child, grant)
            await db.commit()
        check, space = await _private_check(fam.api, "other", fam.family, child.id, child.generation, "Private check")
        key = str(check)
        page = await _fetch_changes(fam.api, actor="other")
        assert _by_id(_space_page(page, space))[key][LABOR_ASSOCIATION_FIELD]["child_id"] == str(child.id)

        assert (await fam.c.post(f"/api/v1/baby/family/{fam.family}/leave", headers=fam.ho)).status_code == 200
        invite = await fam.c.post("/api/v1/baby/family/invites", headers=fam.h, json={"disclosure_version": 1})
        assert invite.status_code == 201, invite.text
        assert (await recheck.invites.accept(fam.api, invite.json(), "other")).status_code == 200
        assert await recheck.member_status(fam.api, fam.family, "other") == "active"

        page = await _fetch_changes(fam.api, actor="other")
        item = _by_id(_space_page(page, space))[key]
        assert LABOR_ASSOCIATION_FIELD not in item and item.get("child_id") is None
        async with fam.api.sessions() as db:
            assert await db.get(BabyLaborAssociation, check) is None
            assert (await db.get(BabyRecord, check)).data["just_me"] is True
    finally:
        await _drop_labor_tables(fam.api)
