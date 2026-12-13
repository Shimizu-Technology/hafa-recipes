"""Synthetic PostgreSQL tests for the locked Build 85 private family create (#1114)."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import func, select, update

from app.domains.baby import labor_build85_create as create_mod
from app.domains.baby.access import access_for, touch
from app.domains.baby.labor_build85_guard import Build85WriteRejected
from app.domains.baby.labor_build85_mapping import BabyLaborBuild85Mapping, unlinked_lifecycle
from app.domains.baby.labor_build85_normalize import Build85NormalizeRejected
from app.domains.baby.labor_storage import BabyLaborAssociation
from app.domains.baby.models import BabyChild, BabyRecord, BabySpace, BabySpaceMember
from tests import test_baby_integration as shared

pytestmark = pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
baby_api = shared.baby_api
KEY = b"k" * 32


def step_wire(record_id, *, child_id=None, step="check", title="Check", data=None, body=""):
    """Build 85's queued ``stepWrite`` body, with no space_id on the wire."""
    defaults = {"birth_step": step, "check": {"dilation_cm": 4}} if step == "check" else {"birth_step": step}
    return {
        "id": str(record_id),
        "kind": "journal",
        "title": title,
        "body": body,
        "child_id": None if child_id is None else str(child_id),
        "occurred_at": "2026-12-13T14:30:00.000Z",
        "data": {**defaults, **(data or {})},
    }


async def _family(baby_api, *, partner=False):
    """A synthetic family where "owner" is a parent with one child, and optionally "other" a second parent."""
    baby_api.settings.baby_family_enabled = True
    family_id = uuid4()
    async with baby_api.sessions() as db:
        await access_for(db, "owner", client="2", write=True)
        db.add(BabySpace(id=family_id, kind="family", created_by="owner", generation=1))
        await db.flush()
        db.add(BabySpaceMember(space_id=family_id, app_user_id="owner", role="parent", access_version=1))
        if partner:
            await access_for(db, "other", client="2", write=True)
            db.add(BabySpaceMember(space_id=family_id, app_user_id="other", role="parent", access_version=1))
        await db.commit()
    async with baby_api.sessions() as db:
        family = (await _access(db, family_id)).target
        child = BabyChild(id=uuid4(), app_user_id="owner", space_id=family_id, generation=1,
                          name="Synthetic Baby", creation_hash="b85-create-child")
        await touch(child, family)
        await db.commit()
    return family_id, child.id


async def _access(db, family_id, actor="owner"):
    return await access_for(db, actor, client="3", space_id=family_id, generation=1, write=True)


async def _create(db, family_id, wire, *, phase="unclassified", time_precision="exact"):
    return await create_mod.create_build85_private_record(
        db, await _access(db, family_id), wire, family_space_id=family_id, family_generation=1, key=KEY,
        phase=phase, time_precision=time_precision)


async def _committed(baby_api, family_id, wire):
    async with baby_api.sessions() as db:
        created = await _create(db, family_id, wire)
        await db.commit()
    return created


async def _rejected(baby_api, family_id, wire, error, reason, **options):
    async with baby_api.sessions() as db:
        with pytest.raises(error) as caught:
            await _create(db, family_id, wire, **options)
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
        mappings = list(await db.scalars(select(BabyLaborBuild85Mapping)
                                         .where(BabyLaborBuild85Mapping.record_id == record_id)))
        records = await db.scalar(select(func.count()).select_from(BabyRecord))
        return {
            "personal": personal, "seqs": seqs, "records": records,
            "original": None if original is None else (
                original.space_id, original.child_id, original.revision, original.change_seq, original.updated_at,
                original.data.get("just_me")),
            "link": None if link is None else (link.child_id, link.visit_id, link.phase, link.lifecycle_id, link.revision),
            "mappings": [(row.lifecycle_id, row.wire_revision, row.personal_revision, row.create_request_hmac,
                          row.deleted_at, row.updated_at) for row in mappings],
        }


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_create_then_lost_reply_replay_writes_nothing(baby_api):
    family_id, child_id = await _family(baby_api)
    record_id = uuid4()
    wire = step_wire(record_id, child_id=child_id)
    before = await _state(baby_api, family_id, record_id)

    created = await _committed(baby_api, family_id, wire)
    assert created.outcome == "created" and created.child_id == child_id
    after = await _state(baby_api, family_id, record_id)
    personal = after["personal"]
    space_id, original_child, revision, _, _, just_me = after["original"]
    assert (space_id, original_child, revision, just_me) == (personal, None, 1, True)
    linked_child, visit, phase, lifecycle, _ = after["link"]
    assert (linked_child, visit, phase) == (child_id, None, "unclassified")
    assert [(row[0], row[1], row[2], row[4]) for row in after["mappings"]] == [(lifecycle, 1, 1, None)]
    # Only the author's personal feed moved; the family feed did not.
    assert after["seqs"][personal] == before["seqs"][personal] + 1
    assert after["seqs"][family_id] == before["seqs"][family_id]
    assert after["records"] == before["records"] + 1

    async with baby_api.sessions() as db:
        replay = await _create(db, family_id, json.loads(json.dumps(wire)))
        assert replay.outcome == "replay" and replay.original.id == record_id
        assert replay.child_id == child_id and replay.association.lifecycle_id == lifecycle
        assert not db.new and not db.dirty and not db.deleted
        await db.commit()
    assert await _state(baby_api, family_id, record_id) == after


@pytest.mark.parametrize("baby_api", [75], indirect=True)
@pytest.mark.asyncio
async def test_childless_create_has_no_association_and_an_unlinked_lifecycle(baby_api):
    family_id, _ = await _family(baby_api)
    record_id = uuid4()
    created = await _committed(baby_api, family_id, step_wire(record_id, step="labor", title="Labor started"))
    assert created.association is None and created.child_id is None
    state = await _state(baby_api, family_id, record_id)
    assert state["link"] is None
    assert state["mappings"][0][0] == unlinked_lifecycle(record_id, family_id, state["personal"])
    async with baby_api.sessions() as db:
        replay = await _create(db, family_id, step_wire(record_id, step="labor", title="Labor started"))
        assert replay.outcome == "replay" and replay.association is None
        await db.rollback()


@pytest.mark.parametrize("baby_api", [75], indirect=True)
@pytest.mark.asyncio
async def test_unsupported_creates_are_refused_without_writes(baby_api):
    family_id, child_id = await _family(baby_api)
    record_id = uuid4()
    before = await _state(baby_api, family_id, record_id)
    with_file = step_wire(record_id, child_id=child_id, data={"attachment_ids": [str(uuid4())]})
    await _rejected(baby_api, family_id, with_file, Build85NormalizeRejected, "asset_translation")
    bare = step_wire(record_id, child_id=child_id, step="checked_in", title="Checked in")
    await _rejected(baby_api, family_id, bare, Build85NormalizeRejected, "not_private_step")
    linked = step_wire(record_id, child_id=child_id, data={"own_event_id": str(uuid4())})
    await _rejected(baby_api, family_id, linked, Build85NormalizeRejected, "unsafe_reference")
    async with baby_api.sessions() as db:
        for options in ({"phase": "labor"}, {"time_precision": "now"}):
            with pytest.raises(ValueError, match="explicit supported phase"):
                await _create(db, family_id, step_wire(record_id, child_id=child_id), **options)
        with pytest.raises(ValidationError):
            await _create(db, family_id, {**step_wire(record_id), "space_id": str(family_id)})
        await db.rollback()
    # A child from another family, or a deleted one, can't take the save.
    _, other_child = await _family(baby_api)
    await _rejected(baby_api, family_id, step_wire(record_id, child_id=other_child), Build85WriteRejected, "stale")
    async with baby_api.sessions() as db:
        await db.execute(update(BabyChild).where(BabyChild.id == child_id).values(deleted_at=datetime.now(UTC)))
        await db.commit()
    await _rejected(baby_api, family_id, step_wire(record_id, child_id=child_id), Build85WriteRejected, "stale")
    assert await _state(baby_api, family_id, record_id) == before


@pytest.mark.parametrize("baby_api", [74], indirect=True)
@pytest.mark.asyncio
async def test_missing_mapping_storage_fails_closed(baby_api):
    family_id, child_id = await _family(baby_api)
    record_id = uuid4()
    await _rejected(baby_api, family_id, step_wire(record_id, child_id=child_id),
                    Build85WriteRejected, "storage_unavailable")
    async with baby_api.sessions() as db:
        assert await db.get(BabyRecord, record_id) is None


@pytest.mark.parametrize("baby_api", [75], indirect=True)
@pytest.mark.asyncio
async def test_conflicting_stale_and_unauthorized_retries_are_refused(baby_api):
    family_id, child_id = await _family(baby_api)
    record_id = uuid4()
    wire = step_wire(record_id, child_id=child_id)
    await _committed(baby_api, family_id, wire)
    settled = await _state(baby_api, family_id, record_id)
    changed = step_wire(record_id, child_id=child_id, data={"check": {"dilation_cm": 5}})
    await _rejected(baby_api, family_id, changed, Build85WriteRejected, "conflict")
    assert await _state(baby_api, family_id, record_id) == settled

    # A newer phone edited the original after the lost reply: the old acknowledgment is stale.
    async with baby_api.sessions() as db:
        target = (await access_for(db, "owner", client="2", write=True)).target
        row = await db.get(BabyRecord, record_id, with_for_update=True)
        row.title, row.revision = "Edited on a newer phone", row.revision + 1
        await touch(row, target)
        await db.commit()
    await _rejected(baby_api, family_id, wire, Build85WriteRejected, "stale")

    # A caregiver can't create, or replay, a Build 85 private step.
    async with baby_api.sessions() as db:
        await db.execute(update(BabySpaceMember).where(
            BabySpaceMember.space_id == family_id, BabySpaceMember.app_user_id == "owner",
        ).values(role="caregiver", access_version=BabySpaceMember.access_version + 1))
        await db.commit()
    await _rejected(baby_api, family_id, step_wire(uuid4(), child_id=child_id), Build85WriteRejected, "access_changed")


@pytest.mark.parametrize("baby_api", [75], indirect=True)
@pytest.mark.asyncio
async def test_failure_after_staging_rolls_back_the_whole_create(baby_api, monkeypatch):
    family_id, child_id = await _family(baby_api)
    record_id = uuid4()
    before = await _state(baby_api, family_id, record_id)

    async def fail_mapping(db, **_):
        # The original, its touch and association are already flushed to PostgreSQL here.
        assert await db.scalar(select(func.count()).where(BabyLaborAssociation.record_id == record_id)) == 1
        raise RuntimeError("synthetic failure before the mapping")

    real_mapping = create_mod.create_build85_mapping
    monkeypatch.setattr(create_mod, "create_build85_mapping", fail_mapping)
    async with baby_api.sessions() as db:
        with pytest.raises(RuntimeError, match="synthetic failure"):
            await _create(db, family_id, step_wire(record_id, child_id=child_id))
        await db.rollback()
    assert await _state(baby_api, family_id, record_id) == before

    monkeypatch.setattr(create_mod, "create_build85_mapping", real_mapping)
    created = await _committed(baby_api, family_id, step_wire(record_id, child_id=child_id))
    assert created.outcome == "created"


@pytest.mark.parametrize("baby_api", [75], indirect=True)
@pytest.mark.asyncio
async def test_ordinary_writer_winning_the_id_after_the_lock_is_a_conflict(baby_api, monkeypatch):
    family_id, child_id = await _family(baby_api)
    record_id = uuid4()
    real_lock = create_mod.lock_build85_create

    async def lock_then_lose_the_race(db, access, **options):
        locked = await real_lock(db, access, **options)
        async with baby_api.sessions() as other:
            space = (await access_for(other, "other", client="2", write=True)).target
            await touch(BabyRecord(
                id=record_id, app_user_id="other", space_id=space.id, generation=space.generation,
                kind="journal", title="Ordinary note", body="", occurred_at=datetime.now(UTC),
                creation_hash="ordinary-note", data={}), space)
            await other.commit()
        return locked

    monkeypatch.setattr(create_mod, "lock_build85_create", lock_then_lose_the_race)
    await _rejected(baby_api, family_id, step_wire(record_id, child_id=child_id), Build85WriteRejected, "conflict")
    async with baby_api.sessions() as db:
        assert (await db.get(BabyRecord, record_id)).app_user_id == "other"
        assert await db.get(BabyLaborAssociation, record_id) is None
        assert not list(await db.scalars(select(BabyLaborBuild85Mapping)
                                         .where(BabyLaborBuild85Mapping.record_id == record_id)))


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
async def test_original_is_author_only_and_post_leave_attempts_fail(baby_api):
    family_id, child_id = await _family(baby_api, partner=True)
    record_id = uuid4()
    wire = step_wire(record_id, child_id=child_id)
    await _committed(baby_api, family_id, wire)
    personal = (await _state(baby_api, family_id, record_id))["personal"]

    for labor in (False, True):
        space_id, item = (await _changes(baby_api, "owner", labor=labor))[str(record_id)]
        assert space_id == personal and item["data"]["just_me"] is True and "space_id" not in item["data"]
        # Only the author's capable reader sees the child link, beside the original rather than in it.
        link = item.get("labor_association")
        assert item["child_id"] is None
        assert (link["child_id"], link["visit_id"]) == (str(child_id), None) if labor else link is None
        assert str(record_id) not in await _changes(baby_api, "other", labor=labor)
    for actor, status in (("owner", 200), ("other", 404)):
        response = await baby_api.client.get(
            f"/api/v1/baby/records/{record_id}", headers={"X-Baby-Client": "3", "X-Test-Owner": actor})
        assert response.status_code == status, response.text

    response = await baby_api.client.post(f"/api/v1/baby/family/{family_id}/leave", headers={
        "X-Baby-Client": "3", "X-Baby-Space": str(family_id), "X-Baby-Generation": "1"})
    assert response.status_code == 200, response.text
    async with baby_api.sessions() as db:
        with pytest.raises(HTTPException):
            await _create(db, family_id, step_wire(uuid4(), child_id=child_id))
        await db.rollback()
    # Rejoined with the same generations: the lost-reply retry from before leaving stays retired.
    async with baby_api.sessions() as db:
        await db.execute(update(BabySpaceMember).where(
            BabySpaceMember.space_id == family_id, BabySpaceMember.app_user_id == "owner",
        ).values(status="active", access_version=BabySpaceMember.access_version + 1))
        await db.commit()
    await _rejected(baby_api, family_id, wire, Build85WriteRejected, "tombstoned")
    async with baby_api.sessions() as db:
        original = await db.get(BabyRecord, record_id)
        assert original.deleted_at is None and original.space_id == personal and original.child_id is None
