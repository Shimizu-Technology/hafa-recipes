"""Synthetic PostgreSQL tests for the locked Build 85 private family edit (#1114)."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from uuid import uuid4

import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError

from app.domains.baby import labor_build85_delete as delete_mod
from app.domains.baby import labor_build85_edit as edit_mod
from app.domains.baby.access import access_for, touch
from app.domains.baby.labor_build85_guard import Build85WriteRejected
from app.domains.baby.labor_build85_normalize import Build85NormalizeRejected
from app.domains.baby.labor_storage import BabyLaborReceipt
from app.domains.baby.models import BabyChild, BabyRecord, BabySpaceMember
from app.domains.baby.schemas import RecordPatch
from tests import test_baby_integration as shared
from tests.test_baby_labor_build85_create import (
    KEY,
    _access,
    _committed,
    _family,
    _state,
    step_wire,
)

pytestmark = pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
baby_api = shared.baby_api


def old_patch(wire, revision, *, data=None, **fields):
    """Build 85's ``save`` PATCH: every top-level field and its whole local ``data``, spread and changed."""
    sent = {key: wire[key] for key in ("title", "body", "child_id", "occurred_at")}
    sent["data"] = {**wire["data"], "just_me": True, "attachment_ids": [], **(data or {})}
    return {**sent, **fields, "revision": revision}


async def _edit(db, family_id, record_id, patch, actor="owner"):
    return await edit_mod.edit_build85_private_record(
        db, await _access(db, family_id, actor), record_id, RecordPatch.model_validate(patch),
        family_space_id=family_id, family_generation=1, key=KEY)


async def _edited(baby_api, family_id, record_id, patch):
    async with baby_api.sessions() as db:
        edited = await _edit(db, family_id, record_id, patch)
        await db.commit()
    return edited


async def _refused(baby_api, family_id, record_id, patch, error, reason=None):
    async with baby_api.sessions() as db:
        with pytest.raises(error) as caught:
            await _edit(db, family_id, record_id, patch)
        await db.rollback()
    if reason is not None:
        assert caught.value.reason == reason, caught.value


async def _original(baby_api, record_id):
    async with baby_api.sessions() as db:
        return await db.get(BabyRecord, record_id)


async def _receipts(baby_api, record_id):
    async with baby_api.sessions() as db:
        return [(row.space_id, row.generation, row.operation_id, row.operation_kind, row.request_fingerprint,
                 row.lifecycle_id, row.source_revision, row.result_revision, row.retired_at)
                for row in await db.scalars(select(BabyLaborReceipt).where(BabyLaborReceipt.record_id == record_id)
                                            .order_by(BabyLaborReceipt.source_revision))]


async def _replayed(baby_api, family_id, record_id, patch):
    """A lost-reply retry: acknowledged again with nothing written."""
    before = (await _state(baby_api, family_id, record_id), await _receipts(baby_api, record_id))
    async with baby_api.sessions() as db:
        replay = await _edit(db, family_id, record_id, patch)
        assert replay.outcome == "replay"
        assert not db.new and not db.dirty and not db.deleted
        await db.commit()
    assert (await _state(baby_api, family_id, record_id), await _receipts(baby_api, record_id)) == before
    return replay


async def _lost_reply(baby_api, *, partner=False):
    """A committed Build 85 check and a committed edit whose reply never reached the phone."""
    family_id, child_id = await _family(baby_api, partner=partner)
    record_id = uuid4()
    wire = step_wire(record_id, child_id=child_id)
    await _committed(baby_api, family_id, wire)
    patch = old_patch(wire, 1, data={"check": {"dilation_cm": 6}}, body="Synthetic note")
    await _edited(baby_api, family_id, record_id, patch)
    return family_id, child_id, record_id, wire, patch


def _ack(edited):
    """What the route would answer Build 85 with."""
    original = edited.original
    return (original.id, original.title, original.body, original.data, edited.mapping.wire_revision, edited.child_id)


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_edit_moves_original_and_mapping_together_and_a_lost_reply_retry_replays_once(baby_api):
    family_id, child_id = await _family(baby_api)
    record_id = uuid4()
    wire = step_wire(record_id, child_id=child_id)
    await _committed(baby_api, family_id, wire)
    before = await _state(baby_api, family_id, record_id)
    personal = before["personal"]

    patch = old_patch(wire, 1, data={"check": {"dilation_cm": 6}}, body="Synthetic note")
    edited = await _edited(baby_api, family_id, record_id, patch)
    assert edited.child_id == child_id and edited.mapping.wire_revision == 2
    after = await _state(baby_api, family_id, record_id)
    space_id, original_child, revision, _, _, just_me = after["original"]
    assert (space_id, original_child, revision, just_me) == (personal, None, 2, True)
    # The association, and its lifecycle, are untouched; the mapping moved with the original.
    assert after["link"] == before["link"]
    assert [(row[0], row[1], row[2], row[3], row[4]) for row in after["mappings"]] == [
        (before["link"][3], 2, 2, before["mappings"][0][3], None)]
    assert after["seqs"][personal] == before["seqs"][personal] + 1
    assert after["seqs"][family_id] == before["seqs"][family_id]
    assert after["records"] == before["records"]
    original = await _original(baby_api, record_id)
    assert (original.body, original.data["check"], original.data["attachment_ids"]) == (
        "Synthetic note", {"dilation_cm": 6}, [])

    # One content-free receipt, keyed by the legacy operation for wire revision 1, in the family's scope.
    [receipt] = await _receipts(baby_api, record_id)
    assert receipt[:4] == (family_id, 1, f"legacy:v1:update:{record_id}:rev1", "update")
    assert receipt[5:] == (before["link"][3], 1, 2, None)

    # The reply was lost: the same PATCH again gets the same acknowledgement and writes nothing.
    assert _ack(await _replayed(baby_api, family_id, record_id, patch)) == _ack(edited)
    assert _ack(await _replayed(baby_api, family_id, record_id, patch)) == _ack(edited)
    # A different PATCH at revision 1, even one that matches what's stored now, is not that edit.
    same_content = {**patch, "data": {**patch["data"]}}
    same_content.pop("title")
    for conflicting in (old_patch(wire, 1, data={"check": {"dilation_cm": 9}}), same_content):
        await _refused(baby_api, family_id, record_id, conflicting, Build85WriteRejected, "stale")
    assert await _state(baby_api, family_id, record_id) == after
    # After rereading revision 2 the next edit lands once more, and the first edit's receipt can't answer again.
    await _edited(baby_api, family_id, record_id, old_patch(wire, 2, data={"check": {"dilation_cm": 7}}))
    later = await _state(baby_api, family_id, record_id)
    assert [(row[1], row[2]) for row in later["mappings"]] == [(3, 3)]
    await _refused(baby_api, family_id, record_id, patch, Build85WriteRejected, "stale")
    assert await _state(baby_api, family_id, record_id) == later
    assert [row[6:8] for row in await _receipts(baby_api, record_id)] == [(1, 2), (2, 3)]


@pytest.mark.parametrize("baby_api", [75], indirect=True)
@pytest.mark.asyncio
async def test_fields_build85_leaves_out_are_kept(baby_api):
    family_id, child_id = await _family(baby_api)
    record_id = uuid4()
    wire = step_wire(record_id, child_id=child_id, body="Synthetic first note",
                     data={"water": {"color": "clear"}, "provenance": "clinician_instruction"})
    await _committed(baby_api, family_id, wire)
    # No body, no child, and data without its water or check details, and asking to share: none of it is lost or shared.
    await _edited(baby_api, family_id, record_id, {
        "title": "Check again", "revision": 1, "data": {"birth_step": "check", "just_me": False, "caregivers": True}})
    original = await _original(baby_api, record_id)
    assert (original.title, original.body, original.child_id) == ("Check again", "Synthetic first note", None)
    assert original.data["check"] == {"dilation_cm": 4} and original.data["water"] == {"color": "clear"}
    assert original.data["just_me"] is True and "caregivers" not in original.data

    assert original.data["provenance"] == "clinician_instruction"

    # A childless step stays childless.
    other_id = uuid4()
    childless = step_wire(other_id, step="labor", title="Labor started")
    created = await _committed(baby_api, family_id, childless)
    edited = await _edited(baby_api, family_id, other_id, old_patch(childless, 1, title="Labor started early"))
    assert edited.association is None and edited.child_id is None
    assert edited.mapping.lifecycle_id == created.mapping.lifecycle_id


@pytest.mark.parametrize("baby_api", [75], indirect=True)
@pytest.mark.asyncio
async def test_unsafe_edits_are_refused_without_writes(baby_api):
    family_id, child_id = await _family(baby_api)
    _, other_child = await _family(baby_api)
    record_id = uuid4()
    wire = step_wire(record_id, child_id=child_id)
    await _committed(baby_api, family_id, wire)
    settled = await _state(baby_api, family_id, record_id)

    refused = [
        (old_patch(wire, 1, data={"attachment_ids": [str(uuid4())]}), Build85NormalizeRejected, "asset_translation"),
        (old_patch(wire, 1, data={"event_id": str(uuid4())}), Build85NormalizeRejected, "unsafe_reference"),
        (old_patch(wire, 1, data={"own_event_id": str(uuid4())}), Build85NormalizeRejected, "unsafe_reference"),
        # Another family's child, a new child, or taking the child off would move the association.
        (old_patch(wire, 1, child_id=str(other_child)), Build85NormalizeRejected, "child_mismatch"),
        (old_patch(wire, 1, child_id=None), Build85NormalizeRejected, "child_mismatch"),
        # The step stays the private step it was, including not becoming a shareable bare milestone.
        (old_patch(wire, 1, data={"birth_step": "labor", "check": None}), Build85NormalizeRejected, "not_private_step"),
        (old_patch(wire, 1, title="Checked in", data={"birth_step": "checked_in", "check": None}),
         Build85NormalizeRejected, "not_private_step"),
        (old_patch(wire, 1, title=" "), ValidationError, None),
        (old_patch(wire, 9), Build85WriteRejected, "stale"),
    ]
    for patch, error, reason in refused:
        await _refused(baby_api, family_id, record_id, patch, error, reason)
    await _refused(baby_api, family_id, uuid4(), old_patch(wire, 1), Build85WriteRejected, "not_found")
    assert await _state(baby_api, family_id, record_id) == settled

    # Files already on the original (here written behind the mapping's back) can't be carried or dropped by Build 85.
    async with baby_api.sessions() as db:
        row = await db.get(BabyRecord, record_id)
        row.data = {**row.data, "attachment_ids": [str(uuid4())]}
        await db.commit()
    await _refused(baby_api, family_id, record_id, old_patch(wire, 1), Build85NormalizeRejected, "asset_translation")
    assert (await _state(baby_api, family_id, record_id))["mappings"] == settled["mappings"]


@pytest.mark.parametrize("baby_api", [74], indirect=True)
@pytest.mark.asyncio
async def test_missing_mapping_storage_fails_closed(baby_api):
    family_id, child_id = await _family(baby_api)
    await _refused(baby_api, family_id, uuid4(), old_patch(step_wire(uuid4(), child_id=child_id), 1),
                   Build85WriteRejected, "storage_unavailable")


@pytest.mark.parametrize("baby_api", [75], indirect=True)
@pytest.mark.asyncio
async def test_competing_and_newer_phone_edits_fail_closed(baby_api):
    family_id, child_id = await _family(baby_api)
    record_id = uuid4()
    wire = step_wire(record_id, child_id=child_id)
    await _committed(baby_api, family_id, wire)

    # Two Build 85 phones edit revision 1 at once: the second waits on the first's locks, then is stale.
    async with baby_api.sessions() as first:
        await _edit(first, family_id, record_id, old_patch(wire, 1, data={"check": {"dilation_cm": 5}}))

        async def second():
            async with baby_api.sessions() as db:
                try:
                    await _edit(db, family_id, record_id, old_patch(wire, 1, data={"check": {"dilation_cm": 9}}))
                finally:
                    await db.rollback()

        waiting = asyncio.create_task(second())
        await asyncio.sleep(0.5)
        assert not waiting.done()
        await first.commit()
    with pytest.raises(Build85WriteRejected) as caught:
        await waiting
    assert caught.value.reason == "stale"
    original = await _original(baby_api, record_id)
    assert (original.revision, original.data["check"]) == (2, {"dilation_cm": 5})

    # A newer phone edited the personal original: Build 85's revision 2 no longer describes it.
    async with baby_api.sessions() as db:
        target = (await access_for(db, "owner", client="2", write=True)).target
        row = await db.get(BabyRecord, record_id, with_for_update=True)
        row.title, row.revision = "Edited on a newer phone", row.revision + 1
        await touch(row, target)
        await db.commit()
    settled = await _state(baby_api, family_id, record_id)
    await _refused(baby_api, family_id, record_id, old_patch(wire, 2), Build85WriteRejected, "stale")
    assert await _state(baby_api, family_id, record_id) == settled


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_edits_after_leaving_or_demotion_fail_closed(baby_api):
    family_id, child_id = await _family(baby_api, partner=True)
    record_id = uuid4()
    wire = step_wire(record_id, child_id=child_id)
    await _committed(baby_api, family_id, wire)

    async with baby_api.sessions() as db:
        await db.execute(update(BabySpaceMember).where(
            BabySpaceMember.space_id == family_id, BabySpaceMember.app_user_id == "owner",
        ).values(role="caregiver", access_version=BabySpaceMember.access_version + 1))
        await db.commit()
    await _refused(baby_api, family_id, record_id, old_patch(wire, 1), Build85WriteRejected, "access_changed")
    async with baby_api.sessions() as db:
        await db.execute(update(BabySpaceMember).where(
            BabySpaceMember.space_id == family_id, BabySpaceMember.app_user_id == "owner",
        ).values(role="parent", access_version=BabySpaceMember.access_version + 1))
        await db.commit()

    response = await baby_api.client.post(f"/api/v1/baby/family/{family_id}/leave", headers={
        "X-Baby-Client": "3", "X-Baby-Space": str(family_id), "X-Baby-Generation": "1"})
    assert response.status_code == 200, response.text
    await _refused(baby_api, family_id, record_id, old_patch(wire, 1), HTTPException)
    # Rejoined with the same generations: the queued edit from before leaving stays retired.
    async with baby_api.sessions() as db:
        await db.execute(update(BabySpaceMember).where(
            BabySpaceMember.space_id == family_id, BabySpaceMember.app_user_id == "owner",
        ).values(status="active", access_version=BabySpaceMember.access_version + 1))
        await db.commit()
    await _refused(baby_api, family_id, record_id, old_patch(wire, 1), Build85WriteRejected, "tombstoned")
    # Leaving touched the original itself; the refused edits changed none of its content.
    original = await _original(baby_api, record_id)
    assert (original.deleted_at, original.title, original.data["check"]) == (None, "Check", {"dilation_cm": 4})

@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_water_details_cannot_mask_a_change_of_birth_step(baby_api):
    family_id, child_id = await _family(baby_api)
    record_id = uuid4()
    wire = step_wire(record_id, child_id=child_id, step="other", title="Water broke", data={"water": {}})
    await _committed(baby_api, family_id, wire)
    before = await _state(baby_api, family_id, record_id)
    patch = old_patch(wire, 1, title="Checked in", data={"birth_step": "checked_in"})
    await _refused(baby_api, family_id, record_id, patch, Build85NormalizeRejected, "not_private_step")
    assert await _state(baby_api, family_id, record_id) == before


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_lost_reply_replay_rechecks_everything_before_answering(baby_api):
    # A newer phone wrote the personal original after the edit.
    family_id, _, record_id, _, patch = await _lost_reply(baby_api)
    async with baby_api.sessions() as db:
        target = (await access_for(db, "owner", client="2", write=True)).target
        row = await db.get(BabyRecord, record_id, with_for_update=True)
        row.title, row.revision = "Edited on a newer phone", row.revision + 1
        await touch(row, target)
        await db.commit()
    settled = await _state(baby_api, family_id, record_id)
    await _refused(baby_api, family_id, record_id, patch, Build85WriteRejected, "stale")
    assert await _state(baby_api, family_id, record_id) == settled

    # The child was removed from the family.
    family_id, child_id, record_id, _, patch = await _lost_reply(baby_api)
    async with baby_api.sessions() as db:
        await db.execute(update(BabyChild).where(BabyChild.id == child_id).values(deleted_at=datetime.now(UTC)))
        await db.commit()
    await _refused(baby_api, family_id, record_id, patch, Build85WriteRejected, "stale")

    # The receipt was retired, or never belonged to this lifecycle.
    family_id, _, record_id, _, patch = await _lost_reply(baby_api)
    async with baby_api.sessions() as db:
        await db.execute(update(BabyLaborReceipt).where(BabyLaborReceipt.record_id == record_id)
                         .values(retired_at=BabyLaborReceipt.created_at))
        await db.commit()
    await _refused(baby_api, family_id, record_id, patch, Build85WriteRejected, "stale")
    family_id, _, record_id, _, patch = await _lost_reply(baby_api)
    async with baby_api.sessions() as db:
        await db.execute(update(BabyLaborReceipt).where(BabyLaborReceipt.record_id == record_id)
                         .values(lifecycle_id=uuid4()))
        await db.commit()
    await _refused(baby_api, family_id, record_id, patch, Build85WriteRejected, "stale")

    # Another parent sends the same PATCH: their scope has no receipt, and the mapping is not theirs.
    family_id, _, record_id, _, patch = await _lost_reply(baby_api, partner=True)
    async with baby_api.sessions() as db:
        with pytest.raises(Build85WriteRejected) as caught:
            await _edit(db, family_id, record_id, patch, actor="other")
        await db.rollback()
    assert caught.value.reason == "not_found"

    # Demoted, then promoted again with a new access version: refused, then the guard passes again.
    family_id, _, record_id, _, patch = await _lost_reply(baby_api)
    for role in ("caregiver", "parent"):
        async with baby_api.sessions() as db:
            await db.execute(update(BabySpaceMember).where(
                BabySpaceMember.space_id == family_id, BabySpaceMember.app_user_id == "owner",
            ).values(role=role, access_version=BabySpaceMember.access_version + 1))
            await db.commit()
        if role == "caregiver":
            await _refused(baby_api, family_id, record_id, patch, Build85WriteRejected, "access_changed")
    await _replayed(baby_api, family_id, record_id, patch)


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_leave_rejoin_delete_and_restore_cannot_revive_an_edit_receipt(baby_api):
    family_id, _, record_id, _, patch = await _lost_reply(baby_api, partner=True)
    response = await baby_api.client.post(f"/api/v1/baby/family/{family_id}/leave", headers={
        "X-Baby-Client": "3", "X-Baby-Space": str(family_id), "X-Baby-Generation": "1"})
    assert response.status_code == 200, response.text
    await _refused(baby_api, family_id, record_id, patch, HTTPException)
    async with baby_api.sessions() as db:
        await db.execute(update(BabySpaceMember).where(
            BabySpaceMember.space_id == family_id, BabySpaceMember.app_user_id == "owner",
        ).values(status="active", access_version=BabySpaceMember.access_version + 1))
        await db.commit()
    settled = await _state(baby_api, family_id, record_id)
    await _refused(baby_api, family_id, record_id, patch, Build85WriteRejected, "tombstoned")
    assert await _state(baby_api, family_id, record_id) == settled

    # Deleted from the personal Journal and restored there: the mapping stays retired, and so does the edit.
    family_id, _, record_id, _, patch = await _lost_reply(baby_api)
    personal = (await _state(baby_api, family_id, record_id))["personal"]
    headers = {"X-Baby-Client": "3", "X-Test-Owner": "owner", "X-Baby-Space": str(personal), "X-Baby-Generation": "1"}
    deleted = await baby_api.client.delete(f"/api/v1/baby/records/{record_id}?revision=2", headers=headers)
    assert deleted.status_code == 204, deleted.text
    retired = await _receipts(baby_api, record_id)
    assert len(retired) == 1 and retired[0][-1] is not None
    await _refused(baby_api, family_id, record_id, patch, Build85WriteRejected, "tombstoned")
    items = (await baby_api.client.get("/api/v1/baby/trash", headers=headers)).json()["items"]
    restored = await baby_api.client.post(f"/api/v1/baby/trash/{items[0]['id']}/restore", headers=headers)
    assert restored.status_code == 200, restored.text
    assert await _receipts(baby_api, record_id) == retired
    settled = await _state(baby_api, family_id, record_id)
    await _refused(baby_api, family_id, record_id, patch, Build85WriteRejected, "tombstoned")
    assert await _state(baby_api, family_id, record_id) == settled


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_queued_delete_after_a_lost_edit_reply_and_its_replay(baby_api):
    family_id, _, record_id, _, patch = await _lost_reply(baby_api)
    replay = await _replayed(baby_api, family_id, record_id, patch)
    # The queue moves on with the revision the replay acknowledged.
    async with baby_api.sessions() as db:
        removed = await delete_mod.delete_build85_private_record(
            db, await _access(db, family_id), family_space_id=family_id, family_generation=1,
            record_id=record_id, expected_wire_revision=replay.mapping.wire_revision)
        assert removed.outcome == "deleted"
        await db.commit()
    gone = await _state(baby_api, family_id, record_id)
    assert gone["mappings"][0][4] is not None
    receipts = await _receipts(baby_api, record_id)
    assert len(receipts) == 1 and receipts[0][-1] == gone["mappings"][0][4]
    # A late copy of the edit can't answer for the deleted step or bring anything back.
    await _refused(baby_api, family_id, record_id, patch, Build85WriteRejected, "tombstoned")
    assert await _state(baby_api, family_id, record_id) == gone
    original = await _original(baby_api, record_id)
    assert (original.title, original.body, original.data) == ("", "", {})


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_rollback_and_receipt_failure_leave_no_edit_and_no_receipt(baby_api, monkeypatch):
    family_id, child_id = await _family(baby_api)
    record_id = uuid4()
    wire = step_wire(record_id, child_id=child_id)
    await _committed(baby_api, family_id, wire)
    before = await _state(baby_api, family_id, record_id)
    patch = old_patch(wire, 1, data={"check": {"dilation_cm": 6}})

    # The caller rolls back a finished edit: no receipt survives to answer a retry.
    async with baby_api.sessions() as db:
        assert (await _edit(db, family_id, record_id, patch)).outcome == "edited"
        await db.rollback()
    assert (await _state(baby_api, family_id, record_id), await _receipts(baby_api, record_id)) == (before, [])

    # The receipt itself fails in the database after the original and mapping moved.
    async def broken_receipt(db, *, fingerprint, **fields):
        db.add(BabyLaborReceipt(**fields, request_fingerprint=fingerprint, status_code=500))
        await db.flush()

    real = edit_mod.record_operation_receipt
    monkeypatch.setattr(edit_mod, "record_operation_receipt", broken_receipt)
    async with baby_api.sessions() as db:
        with pytest.raises(IntegrityError):
            await _edit(db, family_id, record_id, patch)
        await db.rollback()
    assert (await _state(baby_api, family_id, record_id), await _receipts(baby_api, record_id)) == (before, [])

    # So the retry is the first edit to land, once.
    monkeypatch.setattr(edit_mod, "record_operation_receipt", real)
    edited = await _edited(baby_api, family_id, record_id, patch)
    assert edited.outcome == "edited" and edited.mapping.wire_revision == 2
    assert _ack(await _replayed(baby_api, family_id, record_id, patch)) == _ack(edited)

    # A receipt already holding this operation, which an honest step can't have, refuses the edit.
    other_id = uuid4()
    other = step_wire(other_id, child_id=child_id)
    created = await _committed(baby_api, family_id, other)
    async with baby_api.sessions() as db:
        db.add(BabyLaborReceipt(
            app_user_id="owner", space_id=family_id, generation=1, operation_id=f"legacy:v1:update:{other_id}:rev1",
            operation_kind="update", request_fingerprint="0" * 64, record_id=other_id,
            lifecycle_id=created.mapping.lifecycle_id, source_revision=1, result_revision=2))
        await db.commit()
    settled = await _state(baby_api, family_id, other_id)
    await _refused(baby_api, family_id, other_id, old_patch(other, 1), Build85WriteRejected, "conflict")
    assert await _state(baby_api, family_id, other_id) == settled
