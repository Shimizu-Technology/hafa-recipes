"""Synthetic PostgreSQL tests for the locked Build 85 private family edit (#1114)."""

from __future__ import annotations

import asyncio
from uuid import uuid4

import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import update

from app.domains.baby import labor_build85_edit as edit_mod
from app.domains.baby.access import access_for, touch
from app.domains.baby.labor_build85_guard import Build85WriteRejected
from app.domains.baby.labor_build85_normalize import Build85NormalizeRejected
from app.domains.baby.models import BabyRecord, BabySpaceMember
from app.domains.baby.schemas import RecordPatch
from tests import test_baby_integration as shared
from tests.test_baby_labor_build85_create import _access, _committed, _family, _state, step_wire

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
        family_space_id=family_id, family_generation=1)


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


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_edit_moves_original_and_mapping_together_and_a_lost_reply_retry_is_stale(baby_api):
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

    # The reply was lost: the same PATCH again carries the old wire revision and changes nothing.
    await _refused(baby_api, family_id, record_id, patch, Build85WriteRejected, "stale")
    assert await _state(baby_api, family_id, record_id) == after
    # After rereading revision 2 the next edit lands once more.
    await _edited(baby_api, family_id, record_id, old_patch(wire, 2, data={"check": {"dilation_cm": 7}}))
    assert [(row[1], row[2]) for row in (await _state(baby_api, family_id, record_id))["mappings"]] == [(3, 3)]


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
