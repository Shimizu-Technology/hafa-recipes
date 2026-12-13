"""Synthetic PostgreSQL tests for #1114 locked Build 85 mapped family save checks."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from uuid import uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import text, update

from app.domains.baby import labor_build85_guard as guard
from app.domains.baby import labor_build85_mapping as mapping_mod
from app.domains.baby.access import access_for, touch
from app.domains.baby.labor_storage import BabyLaborAssociation, upsert_labor_association
from app.domains.baby.models import BabyChild, BabyRecord, BabySpace, BabySpaceMember
from tests import test_baby_integration as shared

pytestmark = pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
baby_api = shared.baby_api
FIRST = "a" * 64
CHANGED = "b" * 64


async def _family(baby_api, *, with_child=False):
    """A synthetic family where "owner" is a parent, and optionally a child to link checks to."""
    baby_api.settings.baby_family_enabled = True
    family_id = uuid4()
    async with baby_api.sessions() as db:
        await access_for(db, "owner", client="2", write=True)
        db.add(BabySpace(id=family_id, kind="family", created_by="other", generation=1))
        await db.flush()
        db.add(BabySpaceMember(space_id=family_id, app_user_id="owner", role="parent", access_version=1))
        await db.commit()
    child_id = None
    if with_child:
        async with baby_api.sessions() as db:
            family = (await _build85_access(db, family_id)).target
            child = BabyChild(id=uuid4(), app_user_id="owner", space_id=family_id, generation=1,
                              name="Synthetic Baby", creation_hash="b85-guard-child")
            await touch(child, family)
            await db.commit()
            child_id = child.id
    return family_id, child_id


async def _build85_access(db, family_id):
    return await access_for(db, "owner", client="3", space_id=family_id, generation=1, write=True)


async def _create(db, family_id, record_id, request_hmac, *, child_id=None):
    """A Build 85 family create as the route will run it: lock, check, then normalize to personal."""
    locked = await guard.lock_build85_create(
        db, await _build85_access(db, family_id), family_space_id=family_id, family_generation=1,
        record_id=record_id, create_request_hmac=request_hmac)
    if locked.outcome != "new":
        return locked
    async with guard.build85_create_insert(db):
        personal = locked.personal
        original = BabyRecord(
            id=record_id, app_user_id="owner", space_id=personal.id, generation=personal.generation,
            kind="journal", title="Synthetic check", body="", occurred_at=datetime.now(UTC), creation_hash="b85-guard",
            data={"birth_step": "check", "check": {"dilation_cm": 3}, "just_me": True},
        )
        await touch(original, personal)
        await db.flush()
        lifecycle = None
        if child_id is not None:
            link = await upsert_labor_association(
                db, record_id=record_id, app_user_id="owner", personal_space_id=personal.id,
                personal_generation=personal.generation, child_id=child_id, child_space_id=family_id,
                child_generation=1, visit_id=None, phase="pre_delivery", time_precision="exact",
                expected_lifecycle_id=None, expected_revision=None)
            lifecycle = link.lifecycle_id
        await mapping_mod.create_build85_mapping(
            db, app_user_id="owner", family_space_id=family_id, family_generation=1, record_id=record_id,
            personal_space_id=personal.id, personal_generation=personal.generation,
            create_request_hmac=request_hmac, lifecycle_id=lifecycle)
    return locked


async def _created(baby_api, *, with_child=False):
    family_id, child_id = await _family(baby_api, with_child=with_child)
    record_id = uuid4()
    async with baby_api.sessions() as db:
        assert (await _create(db, family_id, record_id, FIRST, child_id=child_id)).outcome == "new"
        await db.commit()
    return family_id, record_id


async def _write(db, family_id, record_id, wire_revision=1):
    return await guard.lock_build85_mapped_write(
        db, await _build85_access(db, family_id), family_space_id=family_id, family_generation=1,
        record_id=record_id, expected_wire_revision=wire_revision)


async def _rejected(baby_api, reason, call):
    async with baby_api.sessions() as db:
        with pytest.raises(guard.Build85WriteRejected) as caught:
            await call(db)
        await db.rollback()
    assert caught.value.reason == reason, caught.value


async def _set_membership(baby_api, family_id, **values):
    async with baby_api.sessions() as db:
        await db.execute(update(BabySpaceMember).where(
            BabySpaceMember.space_id == family_id, BabySpaceMember.app_user_id == "owner",
        ).values(access_version=BabySpaceMember.access_version + 1, **values))
        await db.commit()


async def _newer_phone_edit(baby_api, record_id):
    async with baby_api.sessions() as db:
        target = (await access_for(db, "owner", client="2", write=True)).target
        row = await db.get(BabyRecord, record_id, with_for_update=True)
        row.title, row.revision = "Edited on a newer phone", row.revision + 1
        await touch(row, target)
        await db.commit()


@pytest.mark.parametrize("baby_api", [74], indirect=True)
@pytest.mark.asyncio
async def test_missing_mapping_schema_fails_closed_before_any_save(baby_api):
    family_id, _ = await _family(baby_api)
    record_id = uuid4()
    await _rejected(baby_api, "storage_unavailable", lambda db: _create(db, family_id, record_id, FIRST))
    await _rejected(baby_api, "storage_unavailable", lambda db: _write(db, family_id, record_id))
    async with baby_api.sessions() as db:
        assert await guard.retire_build85_mappings_for_family_access_loss(
            db, app_user_id="owner", family_space_id=family_id) == 0
        assert await db.get(BabyRecord, record_id) is None


@pytest.mark.parametrize("baby_api", [75], indirect=True)
@pytest.mark.asyncio
async def test_concurrent_first_creates_serialize_then_replay_or_conflict(baby_api):
    family_id, child_id = await _family(baby_api, with_child=True)
    record_id = uuid4()
    async with baby_api.sessions() as first:
        assert (await _create(first, family_id, record_id, FIRST, child_id=child_id)).outcome == "new"

        async def retry(request_hmac):
            async with baby_api.sessions() as db:
                try:
                    return (await _create(db, family_id, record_id, request_hmac, child_id=child_id)).outcome
                except guard.Build85WriteRejected as rejected:
                    return rejected.reason
                finally:
                    await db.rollback()

        # A lost-reply retry and a changed request both wait on the first create's space locks.
        same, changed = asyncio.create_task(retry(FIRST)), asyncio.create_task(retry(CHANGED))
        await asyncio.sleep(0.5)
        assert not same.done() and not changed.done()
        await first.commit()
        assert sorted(await asyncio.gather(same, changed)) == ["conflict", "replay"]

    async with baby_api.sessions() as db:
        replay = await _create(db, family_id, record_id, FIRST)
        assert replay.outcome == "replay" and replay.original.id == record_id
        assert replay.mapping.lifecycle_id == replay.association.lifecycle_id
        assert (replay.mapping.wire_revision, replay.mapping.personal_revision) == (1, 1)
        await db.rollback()


@pytest.mark.parametrize("baby_api", [75], indirect=True)
@pytest.mark.asyncio
async def test_create_rejects_a_taken_id_a_deleted_check_and_a_stale_replay(baby_api):
    family_id, record_id = await _created(baby_api)
    # Another family create can't claim an ID a record already uses.
    other = uuid4()
    async with baby_api.sessions() as db:
        personal = (await access_for(db, "owner", client="2", write=True)).target
        row = BabyRecord(id=other, app_user_id="owner", space_id=personal.id, generation=personal.generation,
                         kind="journal", title="Synthetic note", body="", occurred_at=datetime.now(UTC),
                         creation_hash="b85-guard-note", data={})
        await touch(row, personal)
        await db.commit()
    await _rejected(baby_api, "conflict", lambda db: _create(db, family_id, other, FIRST))

    # A lost-reply create after a newer phone's edit can't hand back the old acknowledgment.
    await _newer_phone_edit(baby_api, record_id)
    await _rejected(baby_api, "stale", lambda db: _create(db, family_id, record_id, FIRST))

    async with baby_api.sessions() as db:
        assert await mapping_mod.retire_build85_mappings_for_record(db, await db.get(BabyRecord, record_id)) == 1
        await db.commit()
    await _rejected(baby_api, "tombstoned", lambda db: _create(db, family_id, record_id, FIRST))


@pytest.mark.parametrize("baby_api", [75], indirect=True)
@pytest.mark.asyncio
async def test_mapped_write_checks_exact_revisions_and_an_intervening_edit(baby_api):
    family_id, record_id = await _created(baby_api, with_child=True)
    await _rejected(baby_api, "not_found", lambda db: _write(db, family_id, uuid4()))
    await _rejected(baby_api, "stale", lambda db: _write(db, family_id, record_id, wire_revision=2))

    async with baby_api.sessions() as db:
        locked = await _write(db, family_id, record_id)
        assert locked.outcome == "write" and locked.original.revision == 1
        await mapping_mod.advance_build85_mapping(
            db, app_user_id="owner", family_space_id=family_id, family_generation=1, record_id=record_id,
            personal_space_id=locked.personal.id, personal_generation=locked.personal.generation,
            expected_lifecycle_id=locked.mapping.lifecycle_id, expected_wire_revision=1,
            expected_personal_revision=1)
        locked.original.revision = 2
        await touch(locked.original, locked.personal)
        await db.commit()
    # The same edit retried after it committed, and a newer phone's edit after that, are both stale.
    await _rejected(baby_api, "stale", lambda db: _write(db, family_id, record_id, wire_revision=1))
    async with baby_api.sessions() as db:
        assert (await _write(db, family_id, record_id, wire_revision=2)).outcome == "write"
        await db.rollback()
    await _newer_phone_edit(baby_api, record_id)
    await _rejected(baby_api, "stale", lambda db: _write(db, family_id, record_id, wire_revision=2))


@pytest.mark.parametrize("baby_api", [75], indirect=True)
@pytest.mark.asyncio
async def test_mapped_write_rejects_a_reattached_association(baby_api):
    family_id, record_id = await _created(baby_api, with_child=True)
    async with baby_api.sessions() as db:
        link = await db.get(BabyLaborAssociation, record_id, with_for_update=True)
        values = {key: getattr(link, key) for key in (
            "app_user_id", "personal_space_id", "personal_generation", "child_id", "child_space_id",
            "child_generation", "visit_id", "phase", "time_precision")}
        await db.delete(link)
        await db.flush()
        # A newer phone's attach after a detach gets a fresh lifecycle.
        await upsert_labor_association(db, record_id=record_id, **values,
                                       expected_lifecycle_id=None, expected_revision=None)
        await db.commit()
    await _rejected(baby_api, "stale", lambda db: _write(db, family_id, record_id))
    await _rejected(baby_api, "stale", lambda db: _create(db, family_id, record_id, FIRST))


@pytest.mark.parametrize("baby_api", [75], indirect=True)
@pytest.mark.asyncio
async def test_grants_must_be_live_parent_and_locked_in_this_transaction(baby_api):
    family_id, record_id = await _created(baby_api)
    # Grants from a transaction that already ended can't vouch for a new one.
    async with baby_api.sessions() as db:
        access = await _build85_access(db, family_id)
        await db.commit()
        with pytest.raises(guard.Build85WriteRejected) as caught:
            await guard.lock_build85_mapped_write(
                db, access, family_space_id=family_id, family_generation=1, record_id=record_id,
                expected_wire_revision=1)
        assert caught.value.reason == "access_changed"
        await db.rollback()

    async def wrong_generation(db):
        return await guard.lock_build85_mapped_write(
            db, await _build85_access(db, family_id), family_space_id=family_id, family_generation=2,
            record_id=record_id, expected_wire_revision=1)

    await _rejected(baby_api, "access_changed", wrong_generation)

    # A membership change in the same transaction after access_for still counts.
    async def changed_after_access_for(db):
        access = await _build85_access(db, family_id)
        await db.execute(update(BabySpaceMember).where(
            BabySpaceMember.space_id == family_id, BabySpaceMember.app_user_id == "owner",
        ).values(access_version=BabySpaceMember.access_version + 1))
        return await guard.lock_build85_mapped_write(
            db, access, family_space_id=family_id, family_generation=1, record_id=record_id,
            expected_wire_revision=1)

    await _rejected(baby_api, "access_changed", changed_after_access_for)

    # Demotion to caregiver ends Build 85 saves.
    await _set_membership(baby_api, family_id, role="caregiver")
    await _rejected(baby_api, "access_changed", lambda db: _write(db, family_id, record_id))
    await _rejected(baby_api, "access_changed", lambda db: _create(db, family_id, uuid4(), FIRST))


@pytest.mark.parametrize("baby_api", [75], indirect=True)
@pytest.mark.asyncio
async def test_stale_mapped_writes_after_leave_and_rejoin(baby_api):
    family_id, record_id = await _created(baby_api)
    await _set_membership(baby_api, family_id, status="left")
    async with baby_api.sessions() as db:
        with pytest.raises(HTTPException):
            await _write(db, family_id, record_id)
        await db.rollback()

    # Rejoined, with an edit made while they were away: the old request is stale.
    await _newer_phone_edit(baby_api, record_id)
    await _set_membership(baby_api, family_id, status="active")
    await _rejected(baby_api, "stale", lambda db: _write(db, family_id, record_id))
    await _rejected(baby_api, "stale", lambda db: _create(db, family_id, record_id, FIRST))


@pytest.mark.parametrize("baby_api", [75, 76], indirect=True)
@pytest.mark.parametrize("removed", [False, True])
@pytest.mark.asyncio
async def test_membership_exit_retires_mapping_even_without_an_intervening_edit(baby_api, removed):
    family_id, record_id = await _created(baby_api, with_child=True)
    async with baby_api.sessions() as db:
        await access_for(db, "other", client="2", write=True)
        db.add(BabySpaceMember(space_id=family_id, app_user_id="other", role="parent", access_version=1))
        await db.commit()
    headers = {"X-Baby-Client": "3", "X-Baby-Space": str(family_id), "X-Baby-Generation": "1",
               "X-Test-Owner": "other" if removed else "owner"}
    path = f"/api/v1/baby/family/{family_id}"
    if removed:
        result = await baby_api.client.delete(f"{path}/members/owner", headers=headers)
    else:
        result = await baby_api.client.post(f"{path}/leave", headers=headers)
    assert result.status_code == 200, result.text
    # Simulate rejoining as a parent with the same family and personal generations.
    await _set_membership(baby_api, family_id, status="active")
    await _rejected(baby_api, "tombstoned", lambda db: _write(db, family_id, record_id))
    await _rejected(baby_api, "tombstoned", lambda db: _create(db, family_id, record_id, FIRST))
    async with baby_api.sessions() as db:
        original = await db.get(BabyRecord, record_id)
        assert original.deleted_at is None and original.data["just_me"] is True
        assert await guard.retire_build85_mappings_for_family_access_loss(
            db, app_user_id="owner", family_space_id=family_id) == 0


@pytest.mark.parametrize("baby_api", [75], indirect=True)
@pytest.mark.asyncio
async def test_generation_refresh_cannot_overwrite_the_expected_generation(baby_api):
    family_id, record_id = await _created(baby_api)

    async def rotated(db):
        access = await _build85_access(db, family_id)
        await db.execute(update(BabySpace).where(BabySpace.id == family_id).values(generation=2)
                         .execution_options(synchronize_session=False))
        return await guard.lock_build85_mapped_write(
            db, access, family_space_id=family_id, family_generation=1, record_id=record_id,
            expected_wire_revision=1)

    await _rejected(baby_api, "access_changed", rotated)


@pytest.mark.parametrize("baby_api", [75], indirect=True)
@pytest.mark.asyncio
async def test_wrong_child_space_rejects_even_a_matching_lifecycle(baby_api):
    family_id, record_id = await _created(baby_api, with_child=True)
    async with baby_api.sessions() as db:
        link = await db.get(BabyLaborAssociation, record_id)
        link.child_space_id = link.personal_space_id
        await db.commit()
    await _rejected(baby_api, "stale", lambda db: _write(db, family_id, record_id))
    await _rejected(baby_api, "stale", lambda db: _create(db, family_id, record_id, FIRST))


@pytest.mark.parametrize("baby_api", [75], indirect=True)
@pytest.mark.parametrize("loss", ["delete", "detach"])
@pytest.mark.asyncio
async def test_missing_child_or_detached_link_blocks_replay_and_write(baby_api, loss):
    family_id, record_id = await _created(baby_api, with_child=True)
    async with baby_api.sessions() as db:
        link = await db.get(BabyLaborAssociation, record_id)
        child_id = link.child_id
        if loss == "detach":
            await db.delete(link)
            await db.commit()
    if loss == "delete":
        result = await baby_api.client.delete(
            f"/api/v1/baby/children/{child_id}", params={"revision": 1},
            headers={"X-Baby-Client": "3", "X-Baby-Space": str(family_id), "X-Baby-Generation": "1"})
        assert result.status_code == 204, result.text
    await _rejected(baby_api, "stale", lambda db: _create(db, family_id, record_id, FIRST))
    await _rejected(baby_api, "stale", lambda db: _write(db, family_id, record_id))


@pytest.mark.parametrize("baby_api", [75], indirect=True)
@pytest.mark.asyncio
async def test_unrelated_families_cannot_both_claim_one_record_id(baby_api):
    family_id, _ = await _family(baby_api)
    other_id, record_id = uuid4(), uuid4()
    async with baby_api.sessions() as db:
        await access_for(db, "other", client="2", write=True)
        db.add(BabySpace(id=other_id, kind="family", created_by="other", generation=1))
        await db.flush()
        db.add(BabySpaceMember(space_id=other_id, app_user_id="other", role="parent", access_version=1))
        await db.commit()

    ready = asyncio.get_running_loop().create_future()

    async def competing_create():
        async with baby_api.sessions() as db:
            access = await access_for(db, "other", client="3", space_id=other_id, generation=1, write=True)
            ready.set_result(await db.scalar(text("SELECT pg_backend_pid()")))
            try:
                return (await guard.lock_build85_create(
                    db, access, family_space_id=other_id, family_generation=1,
                    record_id=record_id, create_request_hmac=FIRST)).outcome
            except guard.Build85WriteRejected as rejected:
                return rejected.reason

    async with baby_api.sessions() as first:
        assert (await _create(first, family_id, record_id, FIRST)).outcome == "new"
        pending = asyncio.create_task(competing_create())
        try:
            async with asyncio.timeout(5):
                pid = await ready
                while not await first.scalar(text("""
                    SELECT pg_backend_pid() = ANY(pg_blocking_pids(:pid)) AND EXISTS (
                        SELECT 1 FROM pg_locks WHERE pid = :pid AND locktype = 'advisory' AND NOT granted
                    )
                """), {"pid": pid}):
                    assert not pending.done(), "Competing create did not wait for the record ID"
                    await asyncio.sleep(0.01)
            await first.commit()
            assert await asyncio.wait_for(pending, timeout=5) == "conflict"
        finally:
            if not pending.done():
                pending.cancel()
            await asyncio.gather(pending, return_exceptions=True)


@pytest.mark.parametrize("baby_api", [75], indirect=True)
@pytest.mark.asyncio
async def test_rolled_back_savepoint_requires_fresh_grants(baby_api):
    family_id, record_id = await _created(baby_api)
    async with baby_api.sessions() as db:
        async with db.begin():
            savepoint = await db.begin_nested()
            stale = await _build85_access(db, family_id)
            await savepoint.rollback()
            with pytest.raises(guard.Build85WriteRejected) as caught:
                await guard.lock_build85_create(
                    db, stale, family_space_id=family_id, family_generation=1,
                    record_id=uuid4(), create_request_hmac=FIRST)
            assert caught.value.reason == "access_changed"
            with pytest.raises(guard.Build85WriteRejected) as caught:
                await guard.lock_build85_mapped_write(
                    db, stale, family_space_id=family_id, family_generation=1,
                    record_id=record_id, expected_wire_revision=1)
            assert caught.value.reason == "access_changed"
            assert (await _write(db, family_id, record_id)).outcome == "write"


@pytest.mark.parametrize("baby_api", [75], indirect=True)
@pytest.mark.asyncio
async def test_partial_create_rollback_requires_fresh_grants_for_expired_spaces(baby_api):
    family_id, record_id = await _created(baby_api)
    async with baby_api.sessions() as db:
        async with db.begin():
            access = await _build85_access(db, family_id)
            savepoint = await db.begin_nested()
            new_id = uuid4()
            locked = await guard.lock_build85_create(
                db, access, family_space_id=family_id, family_generation=1,
                record_id=new_id, create_request_hmac=FIRST)
            original = BabyRecord(
                id=new_id, app_user_id="owner", space_id=locked.personal.id, generation=locked.personal.generation,
                kind="journal", title="Synthetic check", body="", occurred_at=datetime.now(UTC),
                creation_hash="b85-partial", data={"birth_step": "check", "just_me": True},
            )
            await touch(original, locked.personal)
            await db.flush()
            await savepoint.rollback()
            with pytest.raises(guard.Build85WriteRejected) as caught:
                await guard.lock_build85_create(
                    db, access, family_space_id=family_id, family_generation=1,
                    record_id=new_id, create_request_hmac=FIRST)
            assert caught.value.reason == "access_changed"
            with pytest.raises(guard.Build85WriteRejected) as caught:
                await guard.lock_build85_mapped_write(
                    db, access, family_space_id=family_id, family_generation=1,
                    record_id=record_id, expected_wire_revision=1)
            assert caught.value.reason == "access_changed"
            assert (await _write(db, family_id, record_id)).outcome == "write"
            assert (await _create(db, family_id, new_id, FIRST)).outcome == "new"


@pytest.mark.parametrize("baby_api", [75], indirect=True)
@pytest.mark.asyncio
async def test_active_ancestor_savepoint_keeps_write_grants(baby_api):
    family_id, record_id = await _created(baby_api)
    async with baby_api.sessions() as db, db.begin(), db.begin_nested():
        access = await _build85_access(db, family_id)
        async with db.begin_nested():
            created = await guard.lock_build85_create(
                db, access, family_space_id=family_id, family_generation=1,
                record_id=uuid4(), create_request_hmac=FIRST)
            assert created.outcome == "new"
            edited = await guard.lock_build85_mapped_write(
                db, access, family_space_id=family_id, family_generation=1,
                record_id=record_id, expected_wire_revision=1)
            assert edited.outcome == "write"


@pytest.mark.parametrize("baby_api", [75], indirect=True)
@pytest.mark.asyncio
async def test_ordinary_writer_winning_after_guard_returns_conflict(baby_api):
    family_id, _ = await _family(baby_api)
    record_id = uuid4()
    async with baby_api.sessions() as db:
        locked = await guard.lock_build85_create(
            db, await _build85_access(db, family_id), family_space_id=family_id,
            family_generation=1, record_id=record_id, create_request_hmac=FIRST)
        assert locked.outcome == "new"
        async with baby_api.sessions() as other:
            space = (await access_for(other, "other", client="2", write=True)).target
            await touch(BabyRecord(
                id=record_id, app_user_id="other", space_id=space.id, generation=space.generation,
                kind="journal", title="Ordinary note", body="", occurred_at=datetime.now(UTC),
                creation_hash="ordinary-note", data={}), space)
            await other.commit()
        with pytest.raises(guard.Build85WriteRejected) as caught:
            async with guard.build85_create_insert(db):
                await touch(BabyRecord(
                    id=record_id, app_user_id="owner", space_id=locked.personal.id,
                    generation=locked.personal.generation, kind="journal", title="Synthetic check", body="",
                    occurred_at=datetime.now(UTC), creation_hash="b85-conflict",
                    data={"birth_step": "check", "just_me": True}), locked.personal)
        assert caught.value.reason == "conflict"
        assert (await db.get(BabyRecord, record_id)).app_user_id == "other"
        await db.rollback()
