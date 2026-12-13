"""Synthetic PostgreSQL tests for the locked private Check create and its lost-reply replay (#1114)."""

from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import func, select, update

from app.domains.baby import labor_check_create as create_mod
from app.domains.baby.access import access_for, touch
from app.domains.baby.labor_build85_create import create_build85_private_record
from app.domains.baby.labor_check_create import LaborCheckCreateRejected, create_labor_check
from app.domains.baby.labor_check_input import LaborCheckInputRejected
from app.domains.baby.labor_storage import (
    BabyLaborAssociation,
    BabyLaborReceipt,
    BabyLaborRevision,
    clear_visit_anchor,
    retire_record_receipts,
)
from app.domains.baby.labor_write_target import LaborWriteTargetRejected
from app.domains.baby.models import BabyChild, BabyRecord, BabySpace, BabySpaceMember
from app.models.identity import AppUser
from tests import test_baby_integration as shared

pytestmark = pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
baby_api = shared.baby_api
KEY = b"k" * 32


def check_request(record_id, child_id, space_id, *, visit_id=None, operation_id=None, body="", **association):
    return {
        "operation_id": str(operation_id or uuid4()),
        "event_timezone": "Pacific/Guam",
        "record": {
            "id": str(record_id), "kind": "journal", "title": "Check", "body": body,
            "occurred_at": "2026-12-13T14:30:00.000Z",
            "data": {"birth_step": "check", "check": {"dilation_cm": 4}},
        },
        "association": {
            "child_id": str(child_id), "child_space_id": str(space_id), "child_generation": 1,
            "visit_id": None if visit_id is None else str(visit_id), "phase": "pre_delivery",
            "time_precision": "approximate", **association,
        },
    }


async def _family(baby_api):
    """A synthetic family with parents "owner" and "other", one child and the partner's shared check-in."""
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
        child = BabyChild(id=uuid4(), app_user_id="owner", space_id=family_id, generation=1,
                          name="Synthetic Baby", creation_hash=f"check-child-{uuid4()}")
        await touch(child, family)
        arrival = BabyRecord(
            id=uuid4(), app_user_id="other", space_id=family_id, generation=1, child_id=child.id,
            kind="journal", title="Synthetic arrival", body="", occurred_at=datetime.now(UTC),
            creation_hash=f"check-arrival-{uuid4()}", data={"birth_step": "checked_in"})
        await touch(arrival, family)
        await db.commit()
    return family_id, child.id, arrival.id


async def _access(db, space_id, actor="owner"):
    return await access_for(db, actor, client="3", space_id=space_id, generation=1, write=True)


async def _create(db, space_id, submitted, actor="owner"):
    return await create_labor_check(db, await _access(db, space_id, actor), submitted, key=KEY)


async def _committed(baby_api, space_id, submitted, actor="owner"):
    async with baby_api.sessions() as db:
        created = await _create(db, space_id, submitted, actor)
        await db.commit()
    return created


async def _rejected(baby_api, space_id, submitted, error, reason, actor="owner"):
    async with baby_api.sessions() as db:
        with pytest.raises(error) as caught:
            await _create(db, space_id, submitted, actor)
        await db.rollback()
    assert caught.value.reason == reason, caught.value


async def _state(baby_api, family_id, record_id):
    """Everything a create or replay could write, read back from a fresh session."""
    async with baby_api.sessions() as db:
        personal = (await access_for(db, "owner", client="2", write=False)).member.personal_space_id
        seqs = dict((await db.execute(select(BabySpace.id, BabySpace.change_seq)
                                      .where(BabySpace.id.in_((family_id, personal))))).all())
        original = await db.get(BabyRecord, record_id)
        link = await db.get(BabyLaborAssociation, record_id)
        revisions = list(await db.scalars(select(BabyLaborRevision).where(BabyLaborRevision.record_id == record_id)))
        receipts = list(await db.scalars(select(BabyLaborReceipt).where(BabyLaborReceipt.record_id == record_id)))
        return {
            "personal": personal, "seqs": seqs,
            "records": await db.scalar(select(func.count()).select_from(BabyRecord)),
            "original": None if original is None else (
                original.app_user_id, original.space_id, original.child_id, original.revision, original.change_seq,
                original.deleted_at, original.data),
            "link": None if link is None else (link.child_id, link.child_space_id, link.visit_id, link.phase,
                                               link.time_precision, link.lifecycle_id, link.revision),
            "revisions": [(row.lifecycle_id, row.revision, row.operation_id, row.audience, row.snapshot)
                          for row in revisions],
            "receipts": [(row.space_id, row.generation, row.operation_id, row.operation_kind, row.lifecycle_id,
                          row.result_revision, row.audience, row.retired_at) for row in receipts],
        }


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_create_then_lost_reply_replay_writes_nothing(baby_api):
    family_id, child_id, arrival_id = await _family(baby_api)
    record_id = uuid4()
    submitted = check_request(record_id, child_id, family_id, visit_id=arrival_id, body="Synthetic note")
    before = await _state(baby_api, family_id, record_id)

    created = await _committed(baby_api, family_id, submitted)
    assert created.outcome == "created"
    after = await _state(baby_api, family_id, record_id)
    personal = after["personal"]
    owner, space_id, original_child, revision, _, deleted, data = after["original"]
    assert (owner, space_id, original_child, revision, deleted) == ("owner", personal, None, 1, None)
    assert data["just_me"] is True and "event_id" not in data
    child, child_space, visit, phase, precision, lifecycle, link_revision = after["link"]
    assert (child, child_space, visit, phase, precision, link_revision) == (
        child_id, family_id, arrival_id, "pre_delivery", "approximate", 1)
    [(rev_lifecycle, rev, operation, audience, snapshot)] = after["revisions"]
    assert (rev_lifecycle, rev, operation, audience) == (lifecycle, 1, submitted["operation_id"], "just_me")
    assert (snapshot["event_timezone"], snapshot["phase"], snapshot["time_precision"]) == (
        "Pacific/Guam", "pre_delivery", "approximate")
    # Local event time with its offset; no child, visit or family identifier in personal history.
    assert snapshot["occurred_at"].startswith("2026-12-14T00:30:00") and snapshot["occurred_at"].endswith("+10:00")
    assert all(str(value) not in json.dumps(snapshot) for value in (child_id, family_id, arrival_id))
    # The receipt holds references only.
    assert after["receipts"] == [(personal, 1, submitted["operation_id"], "create", lifecycle, 1, "just_me", None)]
    assert after["seqs"][personal] == before["seqs"][personal] + 1
    assert after["seqs"][family_id] == before["seqs"][family_id]
    assert after["records"] == before["records"] + 1

    async with baby_api.sessions() as db:
        replay = await _create(db, family_id, json.loads(json.dumps(submitted)))
        assert replay.outcome == "replay" and replay.original.id == record_id
        assert replay.association.lifecycle_id == lifecycle and replay.receipt.id == created.receipt.id
        assert not db.new and not db.dirty and not db.deleted
        await db.commit()
    assert await _state(baby_api, family_id, record_id) == after


@pytest.mark.parametrize("baby_api", [74], indirect=True)
@pytest.mark.asyncio
async def test_personal_child_check_stays_ungrouped_in_the_personal_space(baby_api):
    baby_api.settings.baby_family_enabled = True
    async with baby_api.sessions() as db:
        personal = (await access_for(db, "owner", client="2", write=True)).target
        child = BabyChild(id=uuid4(), app_user_id="owner", space_id=personal.id, generation=personal.generation,
                          name="Synthetic Baby", creation_hash="check-personal-child")
        await touch(child, personal)
        await db.commit()
    record_id = uuid4()
    created = await _committed(baby_api, personal.id, check_request(record_id, child.id, personal.id))
    assert created.original.space_id == personal.id and created.original.child_id is None
    assert (created.association.child_space_id, created.association.visit_id) == (personal.id, None)
    # The partner cannot target someone else's personal child at all.
    async with baby_api.sessions() as db:
        with pytest.raises(HTTPException):
            await _create(db, personal.id, check_request(uuid4(), child.id, personal.id), actor="other")
        await db.rollback()


@pytest.mark.parametrize("baby_api", [73], indirect=True)
@pytest.mark.asyncio
async def test_missing_labor_storage_fails_closed_before_any_write(baby_api):
    family_id, child_id, _ = await _family(baby_api)
    record_id = uuid4()
    async with baby_api.sessions() as db:
        before = await db.scalar(select(func.count()).select_from(BabyRecord))
    await _rejected(baby_api, family_id, check_request(record_id, child_id, family_id),
                    LaborWriteTargetRejected, "storage_unavailable")
    async with baby_api.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(BabyRecord)) == before
        assert await db.get(BabyRecord, record_id) is None


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_divergent_reuse_and_id_collisions_are_conflicts(baby_api):
    family_id, child_id, arrival_id = await _family(baby_api)
    record_id, operation_id = uuid4(), uuid4()
    submitted = check_request(record_id, child_id, family_id, operation_id=operation_id)
    await _committed(baby_api, family_id, submitted)
    settled = await _state(baby_api, family_id, record_id)

    altered = check_request(record_id, child_id, family_id, operation_id=operation_id, body="Changed")
    regrouped = check_request(record_id, child_id, family_id, operation_id=operation_id, visit_id=arrival_id)
    reused = check_request(uuid4(), child_id, family_id, operation_id=operation_id)
    same_id = check_request(record_id, child_id, family_id)
    for request in (altered, regrouped, reused, same_id):
        await _rejected(baby_api, family_id, request, LaborCheckCreateRejected, "conflict")
    # The partner can't claim the owner's record ID, and never learns what it holds.
    await _rejected(baby_api, family_id, check_request(record_id, child_id, family_id), LaborCheckCreateRejected,
                    "conflict", actor="other")
    # A generic family record and a Build 85 private step already own their IDs.
    await _rejected(baby_api, family_id, check_request(arrival_id, child_id, family_id),
                    LaborCheckCreateRejected, "conflict")
    async with baby_api.sessions() as db:
        build85_id = uuid4()
        wire = {"id": str(build85_id), "kind": "journal", "title": "Check", "body": "", "child_id": str(child_id),
                "occurred_at": "2026-12-13T14:30:00.000Z", "data": {"birth_step": "check", "check": {}}}
        await create_build85_private_record(
            db, await _access(db, family_id), wire, family_space_id=family_id, family_generation=1, key=KEY,
            phase="unclassified", time_precision="exact")
        await db.commit()
    await _rejected(baby_api, family_id, check_request(build85_id, child_id, family_id),
                    LaborCheckCreateRejected, "conflict")
    generic_id = uuid4()
    async with baby_api.sessions() as db:
        space = (await access_for(db, "other", client="2", write=True)).target
        await touch(BabyRecord(id=generic_id, app_user_id="other", space_id=space.id, generation=space.generation,
                               kind="journal", title="Ordinary note", body="", occurred_at=datetime.now(UTC),
                               creation_hash="ordinary-note", data={}), space)
        await db.commit()
    await _rejected(baby_api, family_id, check_request(generic_id, child_id, family_id),
                    LaborCheckCreateRejected, "conflict")
    # The setup above added the Build 85 and generic records; the owner's check is untouched.
    final = await _state(baby_api, family_id, record_id)
    assert {k: v for k, v in final.items() if k not in {"records", "seqs"}} == {
        k: v for k, v in settled.items() if k not in {"records", "seqs"}}
    async with baby_api.sessions() as db:
        assert await db.get(BabyLaborAssociation, generic_id) is None
        assert await db.scalar(select(func.count()).select_from(BabyLaborReceipt)) == 1


@pytest.mark.parametrize("baby_api", [74], indirect=True)
@pytest.mark.asyncio
async def test_invalid_input_is_refused_before_any_lock_or_write(baby_api):
    family_id, child_id, _ = await _family(baby_api)
    _, other_child, other_arrival = await _family(baby_api)
    record_id = uuid4()
    before = await _state(baby_api, family_id, record_id)
    with_file = check_request(record_id, child_id, family_id)
    with_file["record"]["data"]["attachment_ids"] = [str(uuid4())]
    await _rejected(baby_api, family_id, with_file, LaborCheckInputRejected, "files")
    shared_child = check_request(record_id, child_id, family_id)
    shared_child["record"]["child_id"] = str(child_id)
    await _rejected(baby_api, family_id, shared_child, LaborCheckInputRejected, "unsafe_reference")
    # A child or arrival outside the target family is refused generically.
    await _rejected(baby_api, family_id, check_request(record_id, other_child, family_id),
                    LaborWriteTargetRejected, "unavailable")
    await _rejected(baby_api, family_id, check_request(record_id, child_id, family_id, visit_id=other_arrival),
                    LaborWriteTargetRejected, "unavailable")
    assert await _state(baby_api, family_id, record_id) == before


@pytest.mark.parametrize("baby_api", [74], indirect=True)
@pytest.mark.asyncio
@pytest.mark.parametrize("change", ["edited", "deleted", "anchor_cleared", "receipt_retired", "arrival_deleted",
                                    "child_deleted", "demoted", "left"])
async def test_lost_reply_retry_after_a_change_is_refused_without_writes(baby_api, change):
    family_id, child_id, arrival_id = await _family(baby_api)
    record_id = uuid4()
    submitted = check_request(record_id, child_id, family_id, visit_id=arrival_id)
    await _committed(baby_api, family_id, submitted)
    stamp = datetime.now(UTC)

    async def apply(db):
        if change in {"edited", "deleted"}:
            target = (await access_for(db, "owner", client="2", write=True)).target
            row = await db.get(BabyRecord, record_id, with_for_update=True)
            row.revision += 1
            if change == "deleted":
                row.deleted_at = stamp
            else:
                row.title = "Edited on a newer phone"
            await touch(row, target)
        elif change == "anchor_cleared":
            await clear_visit_anchor(db, visit_id=arrival_id)
        elif change == "receipt_retired":
            await retire_record_receipts(db, record_id=record_id)
        elif change == "arrival_deleted":
            await db.execute(update(BabyRecord).where(BabyRecord.id == arrival_id).values(deleted_at=stamp))
        elif change == "child_deleted":
            await db.execute(update(BabyChild).where(BabyChild.id == child_id).values(deleted_at=stamp))
        else:
            values = {"role": "caregiver"} if change == "demoted" else {"status": "left"}
            await db.execute(update(BabySpaceMember).where(
                BabySpaceMember.space_id == family_id, BabySpaceMember.app_user_id == "owner",
            ).values(access_version=BabySpaceMember.access_version + 1, **values))

    async with baby_api.sessions() as db:
        await apply(db)
        await db.commit()
    settled = await _state(baby_api, family_id, record_id)
    async with baby_api.sessions() as db:
        with pytest.raises((LaborCheckCreateRejected, LaborWriteTargetRejected, HTTPException)) as caught:
            await _create(db, family_id, submitted)
        await db.rollback()
    expected = {"arrival_deleted": "unavailable", "child_deleted": "unavailable"}.get(change, "stale")
    if change in {"demoted", "left"}:
        assert isinstance(caught.value, HTTPException) or caught.value.reason == "unavailable"
    else:
        assert caught.value.reason == expected, caught.value
    assert await _state(baby_api, family_id, record_id) == settled


@pytest.mark.parametrize("baby_api", [74], indirect=True)
@pytest.mark.asyncio
async def test_failure_after_staging_rolls_back_the_whole_create(baby_api, monkeypatch):
    family_id, child_id, _ = await _family(baby_api)
    record_id = uuid4()
    submitted = check_request(record_id, child_id, family_id)
    before = await _state(baby_api, family_id, record_id)

    async def fail_receipt(db, **_):
        # The original, its touch, association and revision are already flushed here.
        assert await db.scalar(select(func.count()).where(BabyLaborRevision.record_id == record_id)) == 1
        raise RuntimeError("synthetic failure before the receipt")

    real_receipt = create_mod.record_operation_receipt
    monkeypatch.setattr(create_mod, "record_operation_receipt", fail_receipt)
    async with baby_api.sessions() as db:
        with pytest.raises(RuntimeError, match="synthetic failure"):
            await _create(db, family_id, submitted)
        await db.rollback()
    assert await _state(baby_api, family_id, record_id) == before
    monkeypatch.setattr(create_mod, "record_operation_receipt", real_receipt)
    assert (await _committed(baby_api, family_id, submitted)).outcome == "created"


@pytest.mark.parametrize("baby_api", [74], indirect=True)
@pytest.mark.asyncio
async def test_generic_writer_winning_the_id_after_the_locks_is_a_conflict(baby_api, monkeypatch):
    family_id, child_id, _ = await _family(baby_api)
    record_id = uuid4()
    real_lock = create_mod.lock_labor_write_target
    # Both parents' user rows are locked by the create, so the racing writer is an unrelated synthetic user.
    space_id = uuid4()
    async with baby_api.sessions() as db:
        db.add(AppUser(id="unrelated"))
        await db.flush()
        db.add(BabySpace(id=space_id, kind="personal", created_by="unrelated", generation=1))
        await db.commit()

    async def lock_then_lose_the_race(db, access, **options):
        locked = await real_lock(db, access, **options)
        async with baby_api.sessions() as other:
            other.add(BabyRecord(
                id=record_id, app_user_id="unrelated", space_id=space_id, generation=1,
                kind="journal", title="Ordinary note", body="", occurred_at=datetime.now(UTC),
                creation_hash="ordinary-note", data={}))
            await other.commit()
        return locked

    monkeypatch.setattr(create_mod, "lock_labor_write_target", lock_then_lose_the_race)
    await _rejected(baby_api, family_id, check_request(record_id, child_id, family_id),
                    LaborCheckCreateRejected, "conflict")
    async with baby_api.sessions() as db:
        assert (await db.get(BabyRecord, record_id)).app_user_id == "unrelated"
        assert await db.get(BabyLaborAssociation, record_id) is None
        assert not list(await db.scalars(select(BabyLaborReceipt).where(BabyLaborReceipt.record_id == record_id)))


@pytest.mark.parametrize("baby_api", [74], indirect=True)
@pytest.mark.asyncio
async def test_concurrent_first_creates_make_one_original(baby_api):
    family_id, child_id, _ = await _family(baby_api)
    record_id = uuid4()
    submitted = check_request(record_id, child_id, family_id)

    async def attempt():
        async with baby_api.sessions() as db:
            created = await _create(db, family_id, json.loads(json.dumps(submitted)))
            await asyncio.sleep(0.2)
            await db.commit()
            return created.outcome

    assert sorted(await asyncio.gather(attempt(), attempt())) == ["created", "replay"]
    state = await _state(baby_api, family_id, record_id)
    assert len(state["revisions"]) == 1 and len(state["receipts"]) == 1


@pytest.mark.parametrize("baby_api", [74], indirect=True)
@pytest.mark.asyncio
async def test_foreign_row_lock_on_the_same_id_is_never_waited_on(baby_api):
    family_id, child_id, _ = await _family(baby_api)
    record_id = uuid4()
    async with baby_api.sessions() as db:
        space = (await access_for(db, "other", client="2", write=True)).target
        await touch(BabyRecord(id=record_id, app_user_id="other", space_id=space.id, generation=space.generation,
                               kind="journal", title="Ordinary note", body="", occurred_at=datetime.now(UTC),
                               creation_hash="ordinary-note", data={}), space)
        await db.commit()
    # The partner holds its own row; the owner's create must refuse at once rather than queue behind it.
    async with baby_api.sessions() as holder:
        await holder.get(BabyRecord, record_id, with_for_update=True)
        await asyncio.wait_for(_rejected(baby_api, family_id, check_request(record_id, child_id, family_id),
                                         LaborCheckCreateRejected, "conflict"), timeout=5)
        await holder.rollback()


async def _changes(baby_api, actor, *, labor):
    headers = {"X-Baby-Client": "3", "X-Test-Owner": actor, **({"X-Baby-Labor": "1"} if labor else {})}
    found, cursors = {}, {}
    for _ in range(20):
        response = await baby_api.client.get("/api/v1/baby/changes", headers=headers,
                                             params={"cursor": json.dumps(cursors), "limit": 100})
        assert response.status_code == 200, response.text
        page = response.json()
        for space in page["spaces"]:
            for item in space["items"]:
                found[item["id"]] = (UUID(space["id"]), item)
        cursors = page["cursor"]
        if not page["has_more"]:
            return found
    raise AssertionError("changes did not finish paging")


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_original_is_author_only_and_family_free(baby_api):
    family_id, child_id, arrival_id = await _family(baby_api)
    record_id = uuid4()
    await _committed(baby_api, family_id, check_request(record_id, child_id, family_id, visit_id=arrival_id))
    personal = (await _state(baby_api, family_id, record_id))["personal"]
    for labor in (False, True):
        space_id, item = (await _changes(baby_api, "owner", labor=labor))[str(record_id)]
        assert space_id == personal and item["child_id"] is None and item["data"]["just_me"] is True
        link = item.get("labor_association")
        assert (link["child_id"], link["visit_id"]) == (str(child_id), str(arrival_id)) if labor else link is None
        assert str(record_id) not in await _changes(baby_api, "other", labor=labor)
    for actor, status in (("owner", 200), ("other", 404)):
        response = await baby_api.client.get(
            f"/api/v1/baby/records/{record_id}", headers={"X-Baby-Client": "3", "X-Test-Owner": actor})
        assert response.status_code == status, response.text
