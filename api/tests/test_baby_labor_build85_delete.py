"""Synthetic PostgreSQL tests for the locked Build 85 private family delete (#1114)."""

from __future__ import annotations

from uuid import uuid4

import pytest
from sqlalchemy import func, select, update

from app.domains.baby import labor_build85_delete as delete_mod
from app.domains.baby.access import access_for, touch
from app.domains.baby.labor_build85_guard import Build85WriteRejected
from app.domains.baby.labor_build85_mapping import BabyLaborBuild85Mapping, advance_build85_mapping
from app.domains.baby.labor_build85_normalize import Build85NormalizeRejected
from app.domains.baby.labor_storage import BabyLaborAssociation
from app.domains.baby.models import BabyChild, BabyRecord, BabySpace, BabySpaceMember
from app.domains.baby.trash import BabyTrash
from tests import test_baby_integration as shared
from tests import test_baby_labor_build85_create as creates

pytestmark = pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
baby_api = shared.baby_api


async def _delete(db, family_id, record_id, revision, actor="owner"):
    return await delete_mod.delete_build85_private_record(
        db, await creates._access(db, family_id, actor), family_space_id=family_id, family_generation=1,
        record_id=record_id, expected_wire_revision=revision)


async def _deleted(baby_api, family_id, record_id, revision):
    async with baby_api.sessions() as db:
        result = await _delete(db, family_id, record_id, revision)
        await db.commit()
    return result


async def _refused(baby_api, family_id, record_id, revision, reason, *, actor="owner", error=Build85WriteRejected):
    async with baby_api.sessions() as db:
        with pytest.raises(error) as caught:
            await _delete(db, family_id, record_id, revision, actor)
        await db.rollback()
    assert caught.value.reason == reason, caught.value


async def _state(baby_api, family_id, record_id):
    """Everything a delete could write, read back from a fresh session."""
    async with baby_api.sessions() as db:
        personal = (await access_for(db, "owner", client="2", write=False)).member.personal_space_id
        seqs = dict((await db.execute(select(BabySpace.id, BabySpace.change_seq)
                                      .where(BabySpace.id.in_((family_id, personal))))).all())
        original = await db.get(BabyRecord, record_id)
        link = await db.get(BabyLaborAssociation, record_id)
        mappings = list(await db.scalars(select(BabyLaborBuild85Mapping)
                                         .where(BabyLaborBuild85Mapping.record_id == record_id)))
        kept = list(await db.scalars(select(BabyTrash).where(BabyTrash.record_id == record_id)))
        return {
            "personal": personal, "seqs": seqs,
            "original": (original.space_id, original.revision, original.deleted_at, original.title, original.data,
                         original.change_seq),
            "link": None if link is None else (link.child_id, link.lifecycle_id, link.revision),
            "mappings": [(row.wire_revision, row.personal_revision, row.deleted_at, row.updated_at)
                         for row in mappings],
            "kept": [(item.space_id, item.generation, item.deleted_by, item.kind, item.snapshot["title"])
                     for item in kept],
        }


def _personal_headers(personal):
    return {"X-Baby-Client": "3", "X-Test-Owner": "owner", "X-Baby-Space": str(personal), "X-Baby-Generation": "1"}


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_queued_delete_after_lost_create_reply_then_lost_delete_reply(baby_api):
    family_id, child_id = await creates._family(baby_api, partner=True)
    record_id = uuid4()
    wire = creates.step_wire(record_id, child_id=child_id)
    await creates._committed(baby_api, family_id, wire)
    # The create's reply was lost; the queue replays it and then sends the delete at wire revision 1.
    async with baby_api.sessions() as db:
        assert (await creates._create(db, family_id, wire)).outcome == "replay"
        await db.commit()
    before = await _state(baby_api, family_id, record_id)
    personal = before["personal"]

    deleted = await _deleted(baby_api, family_id, record_id, 1)
    assert deleted.outcome == "deleted" and deleted.record_id == record_id
    after = await _state(baby_api, family_id, record_id)
    space_id, revision, deleted_at, title, data, _ = after["original"]
    assert (space_id, revision, title, data) == (personal, 2, "", {}) and deleted_at is not None
    assert [row[:3] for row in after["mappings"]] == [(2, 2, deleted_at)]
    # A personal Journal delete: kept in the author's Recently Deleted, the link left as it was.
    assert after["kept"] == [(personal, 1, "owner", "entry", "Check")]
    assert after["link"] == before["link"]
    assert after["seqs"][personal] == before["seqs"][personal] + 1
    assert after["seqs"][family_id] == before["seqs"][family_id]

    # The delete's reply was lost too: the retry writes nothing, and the create can't come back.
    async with baby_api.sessions() as db:
        again = await _delete(db, family_id, record_id, 1)
        assert again.outcome == "already_deleted" and again.mapping.deleted_at == deleted_at
        assert not db.new and not db.dirty and not db.deleted
        await db.commit()
    assert await _state(baby_api, family_id, record_id) == after
    async with baby_api.sessions() as db:
        with pytest.raises(Build85WriteRejected) as caught:
            await creates._create(db, family_id, wire)
        await db.rollback()
    assert caught.value.reason == "tombstoned"
    assert await _state(baby_api, family_id, record_id) == after

    # The partner never saw it, before or after, and the family feed did not move.
    for labor in (False, True):
        assert str(record_id) not in await creates._changes(baby_api, "other", labor=labor)
    trash = await baby_api.client.get("/api/v1/baby/trash", headers=_personal_headers(personal))
    assert [item["record_id"] for item in trash.json()["items"]] == [str(record_id)]


@pytest.mark.parametrize("baby_api", [75], indirect=True)
@pytest.mark.asyncio
async def test_delete_follows_the_mapping_after_an_edit_advances_it(baby_api):
    family_id, _ = await creates._family(baby_api)
    record_id = uuid4()
    created = await creates._committed(
        baby_api, family_id, creates.step_wire(record_id, step="labor", title="Labor started"))
    # A queued Build 85 PATCH landed first: both revisions moved together.
    async with baby_api.sessions() as db:
        personal = (await access_for(db, "owner", client="2", write=True)).target
        await advance_build85_mapping(
            db, app_user_id="owner", family_space_id=family_id, family_generation=1, record_id=record_id,
            personal_space_id=personal.id, personal_generation=1, expected_lifecycle_id=created.mapping.lifecycle_id,
            expected_wire_revision=1, expected_personal_revision=1)
        row = await db.get(BabyRecord, record_id, with_for_update=True)
        row.body, row.revision = "Edited by the queued PATCH", 2
        await touch(row, personal)
        await db.commit()
    settled = await _state(baby_api, family_id, record_id)

    await _refused(baby_api, family_id, record_id, 1, "stale")
    assert await _state(baby_api, family_id, record_id) == settled
    assert (await _deleted(baby_api, family_id, record_id, 2)).outcome == "deleted"
    after = await _state(baby_api, family_id, record_id)
    assert after["original"][1] == 3 and after["original"][2] is not None
    assert [row[:2] for row in after["mappings"]] == [(3, 3)]
    assert after["link"] is None
    await _refused(baby_api, family_id, record_id, 1, "tombstoned")
    assert (await _deleted(baby_api, family_id, record_id, 2)).outcome == "already_deleted"
    assert await _state(baby_api, family_id, record_id) == after


@pytest.mark.parametrize("baby_api", [75], indirect=True)
@pytest.mark.asyncio
async def test_rollback_leaves_the_check_live_and_deletable(baby_api, monkeypatch):
    family_id, child_id = await creates._family(baby_api)
    record_id = uuid4()
    wire = creates.step_wire(record_id, child_id=child_id)
    await creates._committed(baby_api, family_id, wire)
    before = await _state(baby_api, family_id, record_id)

    # The caller rolls back a finished delete.
    async with baby_api.sessions() as db:
        assert (await _delete(db, family_id, record_id, 1)).outcome == "deleted"
        await db.rollback()
    assert await _state(baby_api, family_id, record_id) == before

    # A failure after the mapping was retired and the entry wiped undoes both.
    async def fail_keep(db, access, generation, row, snapshot, identifiers):
        assert row.deleted_at is not None
        assert await db.scalar(select(BabyLaborBuild85Mapping.deleted_at)
                               .where(BabyLaborBuild85Mapping.record_id == record_id)) is not None
        raise RuntimeError("synthetic failure while keeping the entry")

    real_keep = delete_mod.keep_entry
    monkeypatch.setattr(delete_mod, "keep_entry", fail_keep)
    async with baby_api.sessions() as db:
        with pytest.raises(RuntimeError, match="synthetic failure"):
            await _delete(db, family_id, record_id, 1)
        await db.rollback()
    assert await _state(baby_api, family_id, record_id) == before

    monkeypatch.setattr(delete_mod, "keep_entry", real_keep)
    async with baby_api.sessions() as db:
        assert (await creates._create(db, family_id, wire)).outcome == "replay"
        await db.rollback()
    assert (await _deleted(baby_api, family_id, record_id, 1)).outcome == "deleted"


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_restore_keeps_the_mapping_retired_and_old_retries_refused(baby_api):
    family_id, child_id = await creates._family(baby_api)
    record_id = uuid4()
    wire = creates.step_wire(record_id, child_id=child_id)
    await creates._committed(baby_api, family_id, wire)
    await _deleted(baby_api, family_id, record_id, 1)
    deleted = await _state(baby_api, family_id, record_id)
    headers = _personal_headers(deleted["personal"])

    items = (await baby_api.client.get("/api/v1/baby/trash", headers=headers)).json()["items"]
    restored = await baby_api.client.post(f"/api/v1/baby/trash/{items[0]['id']}/restore", headers=headers)
    assert restored.status_code == 200, restored.text
    assert restored.json()["record"]["title"] == "Check"
    back = await _state(baby_api, family_id, record_id)
    assert back["original"][2] is None and back["original"][1] == 3
    assert back["mappings"] == deleted["mappings"]

    # The old delete and create retries can neither take the restored entry away nor bring the mapping back.
    for revision in (1, 2):
        await _refused(baby_api, family_id, record_id, revision, "tombstoned")
    async with baby_api.sessions() as db:
        with pytest.raises(Build85WriteRejected) as caught:
            await creates._create(db, family_id, wire)
        await db.rollback()
    assert caught.value.reason == "tombstoned"
    assert await _state(baby_api, family_id, record_id) == back


@pytest.mark.parametrize("baby_api", [75], indirect=True)
@pytest.mark.asyncio
async def test_partner_stale_unauthorized_and_file_deletes_are_refused(baby_api):
    family_id, child_id = await creates._family(baby_api, partner=True)
    record_id = uuid4()
    await creates._committed(baby_api, family_id, creates.step_wire(record_id, child_id=child_id))
    settled = await _state(baby_api, family_id, record_id)

    # Another parent of the same family has no mapping for the author's check.
    await _refused(baby_api, family_id, record_id, 1, "not_found", actor="other")
    await _refused(baby_api, family_id, uuid4(), 1, "not_found")
    await _refused(baby_api, family_id, record_id, 2, "stale")
    async with baby_api.sessions() as db:
        with pytest.raises(ValueError, match="positive"):
            await _delete(db, family_id, record_id, 0)
        await db.rollback()

    # A file on the original is refused, not stripped.
    async with baby_api.sessions() as db:
        await db.execute(update(BabyRecord).where(BabyRecord.id == record_id).values(
            data=BabyRecord.data.op("||")(func.jsonb_build_object("attachment_ids", func.jsonb_build_array(
                str(uuid4()))))))
        await db.commit()
    await _refused(baby_api, family_id, record_id, 1, "asset_translation", error=Build85NormalizeRejected)
    async with baby_api.sessions() as db:
        await db.execute(update(BabyRecord).where(BabyRecord.id == record_id).values(data=settled["original"][4]))
        await db.commit()
    assert await _state(baby_api, family_id, record_id) == settled

    # A deleted child makes the mapped link stale.
    async with baby_api.sessions() as db:
        await db.execute(update(BabyChild).where(BabyChild.id == child_id).values(deleted_at=func.now()))
        await db.commit()
    await _refused(baby_api, family_id, record_id, 1, "stale")
    async with baby_api.sessions() as db:
        await db.execute(update(BabyChild).where(BabyChild.id == child_id).values(deleted_at=None))
        await db.commit()

    # Demoted to caregiver: no delete.
    async with baby_api.sessions() as db:
        await db.execute(update(BabySpaceMember).where(
            BabySpaceMember.space_id == family_id, BabySpaceMember.app_user_id == "owner",
        ).values(role="caregiver", access_version=BabySpaceMember.access_version + 1))
        await db.commit()
    await _refused(baby_api, family_id, record_id, 1, "access_changed")
    state = await _state(baby_api, family_id, record_id)
    assert state["original"] == settled["original"] and state["mappings"] == settled["mappings"]
    assert state["kept"] == []


@pytest.mark.parametrize("baby_api", [74], indirect=True)
@pytest.mark.asyncio
async def test_missing_mapping_storage_fails_closed(baby_api):
    family_id, _ = await creates._family(baby_api)
    await _refused(baby_api, family_id, uuid4(), 1, "storage_unavailable")

@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_personal_journal_delete_is_not_a_mapped_delete_reply(baby_api):
    family_id, child_id = await creates._family(baby_api)
    record_id = uuid4()
    await creates._committed(baby_api, family_id, creates.step_wire(record_id, child_id=child_id))
    headers = _personal_headers((await _state(baby_api, family_id, record_id))["personal"])
    path = f"/api/v1/baby/records/{record_id}"
    edited = await baby_api.client.patch(path, json={"revision": 1, "body": "Newer note"}, headers=headers)
    assert edited.status_code == 200, edited.text
    deleted = await baby_api.client.delete(path, params={"revision": 2}, headers=headers)
    assert deleted.status_code == 204, deleted.text
    after = await _state(baby_api, family_id, record_id)
    await _refused(baby_api, family_id, record_id, 1, "tombstoned")
    assert await _state(baby_api, family_id, record_id) == after
