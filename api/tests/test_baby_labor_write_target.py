"""Synthetic PostgreSQL tests for #1114's locked child and arrival check before a private labor save."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from uuid import uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import text, update

from app.domains.baby.access import access_for, touch
from app.domains.baby.labor_write_target import LaborWriteTargetRejected, lock_labor_write_target
from app.domains.baby.models import BabyChild, BabyRecord, BabySpace, BabySpaceMember
from tests import test_baby_integration as shared

pytestmark = pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
baby_api = shared.baby_api


async def _family(baby_api):
    """A synthetic family with parents "owner" and "other", one child and a shared check-in for it."""
    baby_api.settings.baby_family_enabled = True
    family_id = uuid4()
    async with baby_api.sessions() as db:
        await access_for(db, "owner", client="2", write=True)
        await access_for(db, "other", client="2", write=True)
        db.add(BabySpace(id=family_id, kind="family", created_by="other", generation=1))
        await db.flush()
        db.add_all([BabySpaceMember(space_id=family_id, app_user_id=user, role="parent", access_version=1)
                    for user in ("owner", "other")])
        await db.commit()
    async with baby_api.sessions() as db:
        family = (await _access(db, family_id)).target
        child_id, twin_id = await _child(family), await _child(family)
        arrival_id = await _arrival(family, child_id, app_user_id="other")
        await db.commit()
    return family_id, child_id, twin_id, arrival_id


async def _child(space, *, actor="owner"):
    child = BabyChild(id=uuid4(), app_user_id=actor, space_id=space.id, generation=space.generation,
                      name="Synthetic Baby", creation_hash=f"target-child-{uuid4()}")
    await touch(child, space)
    return child.id


async def _arrival(space, child_id, *, app_user_id="owner", step="checked_in", **data):
    row = BabyRecord(
        id=uuid4(), app_user_id=app_user_id, space_id=space.id, generation=space.generation, child_id=child_id,
        kind="journal", title="Synthetic arrival", body="", occurred_at=datetime.now(UTC),
        creation_hash=f"target-arrival-{uuid4()}", data={"birth_step": step, **data})
    await touch(row, space)
    await space.db.flush()
    return row.id


async def _access(db, space_id, *, actor="owner", generation=1):
    return await access_for(db, actor, client="3", space_id=space_id, generation=generation, write=True)


async def _lock(db, family_id, child_id, visit_id=None, **values):
    return await lock_labor_write_target(
        db, await _access(db, family_id), actor="owner", child_space_id=family_id, child_generation=1,
        child_id=child_id, visit_id=visit_id, **values)


async def _rejected(baby_api, call, reason="unavailable"):
    async with baby_api.sessions() as db:
        with pytest.raises(LaborWriteTargetRejected) as caught:
            await call(db)
        await db.rollback()
    assert caught.value.reason == reason
    assert str(caught.value) in {"This child or visit is no longer available", "Private checks need migration 074"}


async def _edit_arrival(baby_api, family_id, arrival_id, **values):
    async with baby_api.sessions() as db:
        target = (await _access(db, family_id, actor="other")).target
        row = await db.get(BabyRecord, arrival_id, with_for_update=True)
        for key, value in values.items():
            setattr(row, key, value)
        row.revision += 1
        await touch(row, target)
        await db.commit()


@pytest.mark.parametrize("baby_api", [73], indirect=True)
@pytest.mark.asyncio
async def test_missing_labor_storage_fails_closed(baby_api):
    family_id, child_id, _, arrival_id = await _family(baby_api)
    await _rejected(baby_api, lambda db: _lock(db, family_id, child_id, arrival_id), "storage_unavailable")


@pytest.mark.parametrize("baby_api", [74], indirect=True)
@pytest.mark.asyncio
async def test_family_child_with_an_explicit_arrival_or_ungrouped(baby_api):
    family_id, child_id, _, arrival_id = await _family(baby_api)
    async with baby_api.sessions() as db:
        locked = await _lock(db, family_id, child_id, arrival_id, record_id=uuid4())
        assert (locked.child_id, locked.visit_id, locked.is_family) == (child_id, arrival_id, True)
        assert locked.child_space.id == family_id and locked.personal.space.kind == "personal"
        assert locked.personal.space.created_by == "owner"
        await db.rollback()
    # No arrival is ungrouped; nothing infers the family's only check-in as the visit.
    async with baby_api.sessions() as db:
        before = await db.scalar(text("SELECT count(*) FROM baby_records"))
        locked = await _lock(db, family_id, child_id)
        assert locked.visit_id is None
        assert await db.scalar(text("SELECT count(*) FROM baby_records")) == before
        await db.rollback()


@pytest.mark.parametrize("baby_api", [74], indirect=True)
@pytest.mark.asyncio
async def test_personal_child_accepts_the_authors_own_private_arrival(baby_api):
    baby_api.settings.baby_family_enabled = True
    async with baby_api.sessions() as db:
        personal = (await access_for(db, "owner", client="2", write=True)).target
        personal_id, generation = personal.id, personal.generation
        child_id = await _child(personal)
        arrival_id = await _arrival(personal, child_id, step="left_home", just_me=True)
        await db.commit()

    async def lock(db, visit_id=arrival_id, actor="owner"):
        return await lock_labor_write_target(
            db, await _access(db, personal_id, generation=generation), actor=actor, child_space_id=personal_id,
            child_generation=generation, child_id=child_id, visit_id=visit_id)

    async with baby_api.sessions() as db:
        locked = await lock(db)
        assert (locked.visit_id, locked.is_family, locked.child_space.id) == (arrival_id, False, personal_id)
        await db.rollback()
    await _rejected(baby_api, lambda db: lock(db, actor="other"))
    # Another parent can't target someone else's personal child at all.
    async with baby_api.sessions() as db:
        with pytest.raises(HTTPException):
            await _access(db, personal_id, actor="other", generation=generation)
        await db.rollback()


@pytest.mark.parametrize("baby_api", [74], indirect=True)
@pytest.mark.asyncio
async def test_arrival_must_be_live_same_child_shared_and_never_itself(baby_api):
    family_id, child_id, twin_id, arrival_id = await _family(baby_api)
    async with baby_api.sessions() as db:
        family = (await _access(db, family_id)).target
        twins = await _arrival(family, twin_id)
        hidden = await _arrival(family, child_id, just_me=True)
        not_arrival = await _arrival(family, child_id, step="check")
        await db.commit()
    for visit_id in (uuid4(), twins, hidden, not_arrival):
        await _rejected(baby_api, lambda db, visit_id=visit_id: _lock(db, family_id, child_id, visit_id))
    await _rejected(baby_api, lambda db: _lock(db, family_id, child_id, arrival_id, record_id=arrival_id))
    await _rejected(baby_api, lambda db: _lock(db, family_id, twin_id, arrival_id))
    # Edited into a check, the anchor is gone; edited back it anchors again by its own ID only.
    await _edit_arrival(baby_api, family_id, arrival_id, data={"birth_step": "check"})
    await _rejected(baby_api, lambda db: _lock(db, family_id, child_id, arrival_id))
    await _edit_arrival(baby_api, family_id, arrival_id, data={"birth_step": "admitted"})
    async with baby_api.sessions() as db:
        assert (await _lock(db, family_id, child_id, arrival_id)).visit_id == arrival_id
        await db.rollback()
    await _edit_arrival(baby_api, family_id, arrival_id, deleted_at=datetime.now(UTC))
    await _rejected(baby_api, lambda db: _lock(db, family_id, child_id, arrival_id))


@pytest.mark.parametrize("baby_api", [74], indirect=True)
@pytest.mark.asyncio
async def test_moved_arrival_or_rotated_family_generation_is_stale(baby_api):
    family_id, child_id, _, arrival_id = await _family(baby_api)
    async with baby_api.sessions() as db:
        personal = (await access_for(db, "other", client="2", write=True)).target
        await db.execute(update(BabyRecord).where(BabyRecord.id == arrival_id)
                         .values(space_id=personal.id, generation=personal.generation, child_id=None))
        await db.commit()
    await _rejected(baby_api, lambda db: _lock(db, family_id, child_id, arrival_id))

    # A rotation after access_for can't be refreshed into the expected generation, family or personal.
    async def rotated(db, personal=False):
        access = await _access(db, family_id)
        space_id = access.member.personal_space_id if personal else family_id
        await db.execute(update(BabySpace).where(BabySpace.id == space_id).values(generation=BabySpace.generation + 1)
                         .execution_options(synchronize_session=False))
        return await lock_labor_write_target(
            db, access, actor="owner", child_space_id=family_id, child_generation=1, child_id=child_id)

    await _rejected(baby_api, rotated)
    await _rejected(baby_api, lambda db: rotated(db, personal=True))


@pytest.mark.parametrize("baby_api", [74], indirect=True)
@pytest.mark.asyncio
async def test_wrong_or_deleted_child_and_wrong_expected_target(baby_api):
    family_id, child_id, _, _ = await _family(baby_api)
    async with baby_api.sessions() as db:
        personal = (await access_for(db, "owner", client="2", write=True)).target
        personal_id = personal.id
        personal_child = await _child(personal)
        await db.commit()
    for wrong in (uuid4(), personal_child):
        await _rejected(baby_api, lambda db, wrong=wrong: _lock(db, family_id, wrong))

    async def expecting(db, space_id, generation):
        return await lock_labor_write_target(
            db, await _access(db, family_id), actor="owner", child_space_id=space_id,
            child_generation=generation, child_id=child_id)

    await _rejected(baby_api, lambda db: expecting(db, family_id, 2))
    await _rejected(baby_api, lambda db: expecting(db, personal_id, 1))
    async with baby_api.sessions() as db:
        await db.execute(update(BabyChild).where(BabyChild.id == child_id).values(deleted_at=datetime.now(UTC)))
        await db.commit()
    await _rejected(baby_api, lambda db: _lock(db, family_id, child_id))


@pytest.mark.parametrize("baby_api", [74], indirect=True)
@pytest.mark.parametrize("change", ["caregiver", "access_version", "wrong_actor", "old_client", "committed"])
@pytest.mark.asyncio
async def test_denied_or_stale_grants_fail_closed(baby_api, change):
    family_id, child_id, _, arrival_id = await _family(baby_api)

    async def call(db):
        if change == "old_client":
            access = await access_for(db, "owner", client="2", write=True)
            return await lock_labor_write_target(
                db, access, actor="owner", child_space_id=access.target.id,
                child_generation=access.target.generation, child_id=child_id)
        access = await _access(db, family_id)
        if change == "committed":
            await db.commit()
        if change in {"caregiver", "access_version"}:
            # A change after access_for in the same transaction still counts.
            await db.execute(update(BabySpaceMember).where(
                BabySpaceMember.space_id == family_id, BabySpaceMember.app_user_id == "owner",
            ).values(access_version=BabySpaceMember.access_version + 1,
                     **({"role": "caregiver"} if change == "caregiver" else {})))
        return await lock_labor_write_target(
            db, access, actor="other" if change == "wrong_actor" else "owner", child_space_id=family_id,
            child_generation=1, child_id=child_id, visit_id=arrival_id)

    await _rejected(baby_api, call)


@pytest.mark.parametrize("baby_api", [74], indirect=True)
@pytest.mark.asyncio
async def test_left_parent_and_rolled_back_savepoint_need_fresh_grants(baby_api):
    family_id, child_id, _, arrival_id = await _family(baby_api)
    async with baby_api.sessions() as db:
        async with db.begin():
            savepoint = await db.begin_nested()
            stale = await _access(db, family_id)
            await savepoint.rollback()
            with pytest.raises(LaborWriteTargetRejected):
                await lock_labor_write_target(
                    db, stale, actor="owner", child_space_id=family_id, child_generation=1,
                    child_id=child_id, visit_id=arrival_id)
            # The same transaction with fresh grants goes ahead.
            assert (await _lock(db, family_id, child_id, arrival_id)).visit_id == arrival_id
    async with baby_api.sessions() as db:
        await db.execute(update(BabySpaceMember).where(
            BabySpaceMember.space_id == family_id, BabySpaceMember.app_user_id == "owner",
        ).values(status="left"))
        await db.commit()
    async with baby_api.sessions() as db:
        with pytest.raises(HTTPException):
            await _lock(db, family_id, child_id, arrival_id)
        await db.rollback()


@pytest.mark.parametrize("baby_api", [74], indirect=True)
@pytest.mark.parametrize("change", ["deleted", "edited"])
@pytest.mark.asyncio
async def test_concurrent_arrival_change_serializes_on_the_family_lock(baby_api, change):
    family_id, child_id, _, arrival_id = await _family(baby_api)
    values = {"deleted_at": datetime.now(UTC)} if change == "deleted" else {"data": {"birth_step": "check"}}
    started = asyncio.Event()

    async def writer():
        async with baby_api.sessions() as db:
            started.set()
            try:
                return (await _lock(db, family_id, child_id, arrival_id)).visit_id
            except LaborWriteTargetRejected as rejected:
                return rejected.reason
            finally:
                await db.rollback()

    # The partner's change holds the family space lock, so the writer waits and then sees it.
    async with baby_api.sessions() as partner:
        target = (await _access(partner, family_id, actor="other")).target
        row = await partner.get(BabyRecord, arrival_id, with_for_update=True)
        for key, value in values.items():
            setattr(row, key, value)
        row.revision += 1
        await touch(row, target)
        pending = asyncio.create_task(writer())
        await started.wait()
        await asyncio.sleep(0.5)
        assert not pending.done()
        await partner.commit()
    assert await asyncio.wait_for(pending, timeout=5) == "unavailable"


@pytest.mark.parametrize("baby_api", [74], indirect=True)
@pytest.mark.asyncio
async def test_partner_delete_waits_for_a_locked_target_and_rejection_rolls_back(baby_api):
    family_id, child_id, _, arrival_id = await _family(baby_api)
    async with baby_api.sessions() as db:
        assert (await _lock(db, family_id, child_id, arrival_id)).visit_id == arrival_id

        async def partner_delete():
            async with baby_api.sessions() as other:
                target = (await _access(other, family_id, actor="other")).target
                row = await other.get(BabyRecord, arrival_id, with_for_update=True)
                row.deleted_at, row.revision = datetime.now(UTC), row.revision + 1
                await touch(row, target)
                await other.commit()

        pending = asyncio.create_task(partner_delete())
        await asyncio.sleep(0.5)
        assert not pending.done()
        await db.rollback()
    await asyncio.wait_for(pending, timeout=5)

    # A rejection after staging nothing leaves the session usable once rolled back.
    async with baby_api.sessions() as db:
        before = await db.scalar(text("SELECT count(*) FROM baby_records"))
        with pytest.raises(LaborWriteTargetRejected):
            await _lock(db, family_id, child_id, arrival_id)
        await db.rollback()
        assert (await _lock(db, family_id, child_id)).visit_id is None
        assert await db.scalar(text("SELECT count(*) FROM baby_records")) == before
        await db.rollback()


@pytest.mark.parametrize("baby_api", [74], indirect=True)
@pytest.mark.asyncio
async def test_foreign_visit_never_waits_for_another_writers_check(baby_api):
    baby_api.settings.baby_family_enabled = True

    async def seed(actor):
        async with baby_api.sessions() as db:
            space = (await access_for(db, actor, client="2", write=True)).target
            child = await _child(space, actor=actor)
            check = await _arrival(space, None, app_user_id=actor, step="check", just_me=True)
            ids = space.id, space.generation, child, check
            await db.commit()
            return ids

    first, second = await seed("owner"), await seed("other")
    async with baby_api.sessions() as left, baby_api.sessions() as right:
        # Both writers already hold their own original before validating a supplied visit.
        writers = []
        for db, actor, own, foreign in ((left, "owner", first, second), (right, "other", second, first)):
            space, generation, child, check = own
            await db.execute(text("SET LOCAL lock_timeout = '2s'"))
            access = await _access(db, space, actor=actor, generation=generation)
            assert await db.get(BabyRecord, check, with_for_update=True) is not None
            writers.append((db, access, actor, own, foreign[3]))

        # Keep both transactions open through both rejections. Neither lookup may need the other lock.
        for db, access, actor, (space, generation, child, check), visit in writers:
            with pytest.raises(LaborWriteTargetRejected) as error:
                await lock_labor_write_target(
                    db, access, actor=actor, child_space_id=space, child_generation=generation,
                    child_id=child, visit_id=visit, record_id=check)
            assert error.value.reason == "unavailable"
            assert await db.scalar(text("SELECT 1")) == 1
