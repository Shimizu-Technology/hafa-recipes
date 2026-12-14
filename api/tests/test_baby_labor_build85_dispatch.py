"""Synthetic PostgreSQL tests for routing Build 85 family saves of private steps through the real routes (#1114)."""

from __future__ import annotations

import base64
from uuid import uuid4

import pytest
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.domains.baby import labor_build85_dispatch as dispatch
from app.domains.baby.access import access_for
from app.domains.baby.labor_build85_mapping import BabyLaborBuild85Mapping
from app.domains.baby.labor_storage import BabyLaborAssociation
from app.domains.baby.models import BabyRecord, BabySpace, BabySpaceMember
from app.models.identity import AppUser
from tests import test_baby_integration as shared
from tests import test_baby_labor_build85_create as creates

pytestmark = pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
baby_api = shared.baby_api
KEY = base64.urlsafe_b64encode(b"k" * 32).decode()


@pytest.fixture
def writes_on(baby_api, monkeypatch):
    """Turn labor writes on for this synthetic app only; production settings stay off."""
    monkeypatch.setattr(dispatch, "get_settings", lambda: baby_api.settings)
    baby_api.settings.baby_labor_private_creates_required = True
    baby_api.settings.baby_labor_writes_enabled = True
    baby_api.settings.baby_labor_receipt_hmac_key = KEY
    return baby_api


def headers(family_id, actor="owner"):
    """Build 85's wire: client 3, the family as its space, and no labor capability."""
    return {"X-Baby-Client": "3", "X-Test-Owner": actor, "X-Baby-Space": str(family_id), "X-Baby-Generation": "1"}


def capable(family_id, actor="owner"):
    """An updated phone's create, which asks for the private path on the write itself."""
    return {**headers(family_id, actor), "X-Baby-Labor": "1"}


async def _personal(baby_api, actor="owner"):
    async with baby_api.sessions() as db:
        return (await access_for(db, actor, client="2", write=False)).member.personal_space_id


async def _rows(baby_api, record_id):
    async with baby_api.sessions() as db:
        original = await db.get(BabyRecord, record_id, populate_existing=True)
        mappings = list(await db.scalars(select(BabyLaborBuild85Mapping)
                                         .where(BabyLaborBuild85Mapping.record_id == record_id)))
        link = await db.get(BabyLaborAssociation, record_id)
        count = await db.scalar(select(func.count()).select_from(BabyRecord))
        return original, mappings, link, count


async def _feeds(baby_api):
    async with baby_api.sessions() as db:
        return dict((await db.execute(select(BabySpace.id, BabySpace.change_seq))).all())


async def _add_caregiver(baby_api, family_id):
    async with baby_api.sessions() as db:
        db.add(AppUser(id="helper"))
        await db.commit()
    assert (await baby_api.client.post(
        "/api/v1/baby/bootstrap", headers={"X-Test-Owner": "helper", "X-Baby-Client": "3"})).status_code == 200
    async with baby_api.sessions() as db:
        db.add(BabySpaceMember(space_id=family_id, app_user_id="helper", role="caregiver", access_version=1))
        await db.commit()


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_flag_off_preserves_legacy_saves_but_misconfiguration_fails_closed(baby_api, monkeypatch):
    monkeypatch.setattr(dispatch, "get_settings", lambda: baby_api.settings)
    family_id, child_id = await creates._family(baby_api, partner=True)
    c = baby_api.client
    off = creates.step_wire(uuid4(), child_id=child_id)
    saved = await c.post("/api/v1/baby/records", json=off, headers=headers(family_id))
    assert saved.status_code == 200 and saved.json()["space_id"] == str(family_id)
    # A reply lost before rollout can still be recovered after a rollback.
    feeds = await _feeds(baby_api)
    replay = await c.post("/api/v1/baby/records", json=off, headers=capable(family_id))
    assert replay.status_code == 200 and replay.json() == saved.json()
    conflict = await c.post("/api/v1/baby/records", json={**off, "body": "changed"}, headers=capable(family_id))
    assert conflict.status_code == 409 and await _feeds(baby_api) == feeds
    # A phone asking for a private save never gets a shared one while writes are off.
    asked = creates.step_wire(uuid4(), child_id=child_id)
    feeds = await _feeds(baby_api)
    refused = await c.post("/api/v1/baby/records", json=asked, headers=capable(family_id))
    assert refused.status_code == 503 and await _feeds(baby_api) == feeds
    ambiguous = [*capable(family_id).items(), ("X-Baby-Labor", "0")]
    assert (await c.post("/api/v1/baby/records", json=asked, headers=ambiguous)).status_code == 503
    assert (await _rows(baby_api, asked["id"]))[:3] == (None, [], None)
    bare = creates.step_wire(uuid4(), child_id=child_id, step="checked_in", title="Checked in")
    saved = await c.post("/api/v1/baby/records", json=bare, headers=capable(family_id))
    assert saved.status_code == 200 and saved.json()["space_id"] == str(family_id)

    # Explicit opt-in with broken configuration must never publish a private create.
    baby_api.settings.baby_labor_private_creates_required = True
    baby_api.settings.baby_labor_writes_enabled = True
    for bad_key in (None, "invalid"):
        baby_api.settings.baby_labor_receipt_hmac_key = bad_key
        record_id = uuid4()
        keyless = creates.step_wire(record_id, child_id=child_id)
        saved = await c.post("/api/v1/baby/records", json=keyless, headers=capable(family_id))
        assert saved.status_code == 503
        assert (await _rows(baby_api, record_id))[:3] == (None, [], None)

    # Saved shared before the switch: a lost-reply retry after it replays that row and writes nothing.
    baby_api.settings.baby_labor_receipt_hmac_key = KEY
    # Build 85 offers manual Retry for a failed Journal save. It stays refused until the phone is updated,
    # then the same payload saves once.
    assert (await c.post("/api/v1/baby/records", json=keyless, headers=headers(family_id))).status_code == 503
    retry = await c.post("/api/v1/baby/records", json=keyless, headers=capable(family_id))
    assert retry.status_code == 200 and retry.json()["space_id"] == str(await _personal(baby_api))
    _, _, _, before = await _rows(baby_api, uuid4())
    for replayed in (headers(family_id), capable(family_id)):
        again = await c.post("/api/v1/baby/records", json=off, headers=replayed)
        assert again.status_code == 200 and again.json()["space_id"] == str(family_id) and again.json()["revision"] == 1
    assert (await _rows(baby_api, uuid4()))[3] == before

    # A bare logistics step stays shared with the flag on.
    bare = creates.step_wire(uuid4(), child_id=child_id, step="checked_in", title="Checked in")
    saved = await c.post("/api/v1/baby/records", json=bare, headers=headers(family_id))
    assert saved.status_code == 200 and saved.json()["space_id"] == str(family_id)


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_lost_replies_then_queued_delete_and_stale_retries(writes_on):
    baby_api = writes_on
    family_id, child_id = await creates._family(baby_api, partner=True)
    personal = await _personal(baby_api)
    c, record_id = baby_api.client, uuid4()
    wire = creates.step_wire(record_id, child_id=child_id)
    path = f"/api/v1/baby/records/{record_id}"

    missing_id = {k: v for k, v in wire.items() if k != "id"}
    refused = await c.post("/api/v1/baby/records", json=missing_id, headers=capable(family_id))
    assert refused.status_code == 422
    assert (await _rows(baby_api, record_id))[3] == 0

    # The create commits; its reply is lost, so the queue sends it again.
    first = await c.post("/api/v1/baby/records", json=wire, headers=capable(family_id))
    assert first.status_code == 200, first.text
    reply = first.json()
    assert (reply["space_id"], reply["generation"], reply["revision"], reply["child_id"]) == (
        str(personal), 1, 1, None)
    assert reply["data"]["check"] == {"dilation_cm": 4} and reply["data"]["just_me"] is True
    original, mappings, link, count = await _rows(baby_api, record_id)
    assert (original.space_id, original.child_id, original.data["just_me"]) == (personal, None, True)
    assert link.child_id == child_id and [row.wire_revision for row in mappings] == [1]
    # An already committed create replays from its mapping, with or without the capability.
    for retried in (capable(family_id), headers(family_id)):
        replay = await c.post("/api/v1/baby/records", json=wire, headers=retried)
        assert replay.status_code == 200 and replay.json() == reply
    assert (await _rows(baby_api, record_id))[3] == count
    # The same ID with different content is refused, not saved anywhere.
    for retried in (capable(family_id), headers(family_id)):
        altered = await c.post("/api/v1/baby/records", json={**wire, "body": "changed"}, headers=retried)
        assert altered.status_code == 409

    # Read straight back: the author finds their personal original, the partner nothing.
    mine = await c.get(path, headers=headers(family_id))
    assert mine.status_code == 200 and mine.json()["space_id"] == str(personal)
    assert (await c.get(path, headers=headers(family_id, "other"))).status_code == 404

    # The edit commits; its reply is lost, so it goes again at the same wire revision.
    patch = {"revision": 1, "body": "Synthetic note", "data": {"birth_step": "check", "check": {"dilation_cm": 5}}}
    baby_api.settings.baby_labor_receipt_hmac_key = None
    assert (await c.patch(path, json=patch, headers=headers(family_id))).status_code == 503
    assert (await c.delete(path, params={"revision": 1}, headers=headers(family_id))).status_code == 503
    assert (await _rows(baby_api, record_id))[0].revision == 1
    baby_api.settings.baby_labor_receipt_hmac_key = KEY
    edited = await c.patch(path, json=patch, headers=headers(family_id))
    assert edited.status_code == 200, edited.text
    assert (edited.json()["space_id"], edited.json()["revision"], edited.json()["child_id"]) == (
        str(personal), 2, None)
    assert edited.json()["data"]["check"] == {"dilation_cm": 5} and edited.json()["body"] == "Synthetic note"
    again = await c.patch(path, json=patch, headers=headers(family_id))
    assert again.status_code == 200 and again.json() == edited.json()
    # A different edit at the old revision, or a stale one, is a conflict for review, never ``moved``.
    for stale in ({**patch, "body": "Other"}, {**patch, "revision": 7}):
        refused = await c.patch(path, json=stale, headers=headers(family_id))
        assert refused.status_code == 409 and not isinstance(refused.json().get("detail"), dict)
    # The partner can't reach it by its ID.
    assert (await c.patch(path, json=patch, headers=headers(family_id, "other"))).status_code == 404
    assert (await c.delete(path, params={"revision": 2}, headers=headers(family_id, "other"))).status_code == 404

    # The queued delete commits; its reply is lost, and the retry is acknowledged with no writes.
    assert (await c.delete(path, params={"revision": 1}, headers=headers(family_id))).status_code == 409
    assert (await c.delete(path, params={"revision": 2}, headers=headers(family_id))).status_code == 204
    gone = await _rows(baby_api, record_id)
    assert gone[0].deleted_at is not None and gone[0].space_id == personal
    assert [row.deleted_at is not None for row in gone[1]] == [True]
    assert (await c.delete(path, params={"revision": 2}, headers=headers(family_id))).status_code == 204
    assert (await _rows(baby_api, record_id))[0].revision == gone[0].revision
    # Late retries of the create and edit can't bring it back.
    for retried in (capable(family_id), headers(family_id)):
        assert (await c.post("/api/v1/baby/records", json=wire, headers=retried)).status_code == 410
    assert (await c.patch(path, json=patch, headers=headers(family_id))).status_code == 409
    assert (await c.delete(path, params={"revision": 1}, headers=headers(family_id))).status_code == 404
    final = await _rows(baby_api, record_id)
    assert final[0].deleted_at is not None and final[3] == gone[3]
    async with baby_api.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(BabyRecord).where(
            BabyRecord.space_id == family_id, BabyRecord.kind == "journal")) == 0


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_partner_and_caregiver_isolation(writes_on):
    baby_api = writes_on
    family_id, child_id = await creates._family(baby_api, partner=True)
    await _add_caregiver(baby_api, family_id)
    c = baby_api.client

    helper = creates.step_wire(uuid4(), child_id=child_id, step="labor", title="Labor started")
    _, _, _, before = await _rows(baby_api, uuid4())
    for sent in (headers(family_id, "helper"), capable(family_id, "helper")):
        refused = await c.post("/api/v1/baby/records", json=helper, headers=sent)
        assert refused.status_code == 403, refused.text
    assert (await _rows(baby_api, uuid4()))[3] == before

    mine = creates.step_wire(uuid4(), child_id=child_id)
    theirs = creates.step_wire(uuid4(), child_id=child_id, step="sent_home", title="Sent home")
    assert (await c.post("/api/v1/baby/records", json=mine, headers=capable(family_id))).status_code == 200
    assert (await c.post("/api/v1/baby/records", json=theirs, headers=capable(family_id, "other"))).status_code == 200
    for actor, own, other in (("owner", mine, theirs), ("other", theirs, mine), ("helper", None, mine)):
        listed = await c.get("/api/v1/baby/records", params={"kind": "journal"}, headers=headers(family_id, actor))
        assert listed.status_code == 200
        ids = {row["id"] for row in listed.json()["items"]}
        assert other["id"] not in ids
        assert (await c.get(f"/api/v1/baby/records/{other['id']}", headers=headers(family_id, actor))).status_code == 404
        if own:
            assert (await c.get(f"/api/v1/baby/records/{own['id']}", headers=headers(family_id, actor))).status_code == 200
    # The caregiver's edit and delete of a parent's private step find nothing.
    path = f"/api/v1/baby/records/{mine['id']}"
    assert (await c.patch(path, json={"revision": 1, "body": "x"}, headers=headers(family_id, "helper"))).status_code == 404
    assert (await c.delete(path, params={"revision": 1}, headers=headers(family_id, "helper"))).status_code == 404


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_files_are_refused_without_any_write(writes_on):
    baby_api = writes_on
    family_id, child_id = await creates._family(baby_api)
    c, record_id = baby_api.client, uuid4()
    _, _, _, before = await _rows(baby_api, record_id)
    with_file = creates.step_wire(record_id, child_id=child_id, data={"attachment_ids": [str(uuid4())]})
    refused = await c.post("/api/v1/baby/records", json=with_file, headers=capable(family_id))
    assert refused.status_code == 422
    assert await _rows(baby_api, record_id) == (None, [], None, before)

    wire = creates.step_wire(record_id, child_id=child_id)
    assert (await c.post("/api/v1/baby/records", json=wire, headers=capable(family_id))).status_code == 200
    path = f"/api/v1/baby/records/{record_id}"
    added = await c.patch(path, json={"revision": 1, "data": {"birth_step": "check", "attachment_ids": [str(uuid4())]}},
                          headers=headers(family_id))
    assert added.status_code == 422
    original, mappings, _, _ = await _rows(baby_api, record_id)
    assert original.revision == 1 and original.data.get("attachment_ids") == [] and mappings[0].wire_revision == 1


@pytest.mark.parametrize("baby_api", [73, 74], indirect=True)
@pytest.mark.asyncio
async def test_absent_storage_keeps_the_save_queued_without_a_shared_write(writes_on):
    baby_api = writes_on
    family_id, child_id = await creates._family(baby_api)
    c, record_id = baby_api.client, uuid4()
    wire = creates.step_wire(record_id, child_id=child_id)
    for sent in (headers(family_id), capable(family_id)):
        refused = await c.post("/api/v1/baby/records", json=wire, headers=sent)
        assert refused.status_code == 503
        async with baby_api.sessions() as db:
            assert await db.get(BabyRecord, record_id) is None

    # Ordinary family saves and edits carry on as before.
    note = {**shared.payload(), "child_id": str(child_id)}
    saved = await c.post("/api/v1/baby/records", json=note, headers=headers(family_id))
    assert saved.status_code == 200 and saved.json()["space_id"] == str(family_id)
    edited = await c.patch(f"/api/v1/baby/records/{note['id']}", json={"revision": 1, "body": "Edited"},
                           headers=headers(family_id))
    assert edited.status_code == 200 and edited.json()["revision"] == 2


@pytest.mark.parametrize("baby_api", [75, 76], indirect=True)
@pytest.mark.asyncio
async def test_erased_create_cannot_return_as_shared_after_reenrollment(writes_on):
    api = writes_on
    family_id, child_id = await creates._family(api, partner=True)
    record_id = uuid4()
    wire = creates.step_wire(record_id, child_id=child_id)
    path = "/api/v1/baby/records"
    c = api.client
    assert (await c.post(path, json=wire, headers=capable(family_id))).status_code == 200
    erased = await c.delete("/api/v1/baby/data?generation=1", headers=shared.GEN)
    assert erased.status_code == 200, erased.text
    enrolled = await c.post("/api/v1/baby/enroll", headers={"X-Baby-Generation": str(erased.json()["generation"])})
    assert enrolled.status_code == 200, enrolled.text
    erased_edit = await c.patch(f"{path}/{record_id}", json={"revision": 1, "body": "Old draft"},
                                headers=headers(family_id))
    assert erased_edit.status_code == 410
    for enabled in (False, True):
        api.settings.baby_labor_writes_enabled = enabled
        for payload, sent in ((wire, headers(family_id)), (wire, capable(family_id)),
                              ({**wire, "data": {}, "title": "Ordinary journal"}, headers(family_id))):
            refused = await c.post(path, json=payload, headers=sent)
            assert refused.status_code == 410, refused.text
            assert (await _rows(api, record_id))[0] is None
            assert (await c.get(f"{path}/{record_id}", headers=headers(family_id, "other"))).status_code == 404


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_disappearing_foreign_id_cannot_turn_a_private_retry_into_a_shared_insert(writes_on, monkeypatch):
    api = writes_on
    family_id, child_id = await creates._family(api)
    record_id = uuid4()
    path = "/api/v1/baby/records"
    seeded = await api.client.post(path, json=shared.payload(id=str(record_id)), headers={
        "X-Test-Owner": "other", "X-Baby-Generation": "1"})
    assert seeded.status_code == 200, seeded.text

    # Model another account erasing its row just after the first ID lookup.
    get = AsyncSession.get
    removed = False

    async def erase_after_read(db, model, ident, *args, **kwargs):
        nonlocal removed
        row = await get(db, model, ident, *args, **kwargs)
        if model is BabyRecord and ident == record_id and not removed:
            assert row.app_user_id == "other"
            async with api.sessions() as eraser:
                await eraser.execute(delete(BabyRecord).where(BabyRecord.id == record_id))
                await eraser.commit()
            removed = True
        return row

    monkeypatch.setattr(AsyncSession, "get", erase_after_read)
    wire = creates.step_wire(record_id, child_id=child_id)
    response = await api.client.post(path, json=wire, headers=headers(family_id))
    assert removed
    assert response.status_code in (404, 409), response.text
    assert (await _rows(api, record_id)) == (None, [], None, 0)


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.parametrize("personal_delete", [False, True])
@pytest.mark.asyncio
async def test_delete_winning_before_mapped_patch_keeps_the_edit_for_review(writes_on, personal_delete):
    api = writes_on
    family_id, child_id = await creates._family(api, partner=True)
    record_id = uuid4()
    path = f"/api/v1/baby/records/{record_id}"
    wire = creates.step_wire(record_id, child_id=child_id)
    created = await api.client.post("/api/v1/baby/records", json=wire, headers=capable(family_id))
    assert created.status_code == 200
    target = await _personal(api) if personal_delete else family_id
    deleted = await api.client.delete(path, params={"revision": 1}, headers=headers(target))
    assert deleted.status_code == 204
    # Build 85 drops a file-free save on 410. A plain 409 keeps it for conflict review.
    draft = {"revision": 1, "body": "Unsent instructions"}
    for _ in range(2):
        refused = await api.client.patch(path, json=draft, headers=headers(family_id))
        assert refused.status_code == 409 and isinstance(refused.json()["detail"], str)
        assert draft["body"] not in refused.text
    row, mappings, _, count = await _rows(api, record_id)
    assert count == 1 and row.deleted_at is not None and row.revision == 2 and not row.body
    assert mappings[0].deleted_at is not None
    assert (await api.client.patch(path, json=draft, headers=headers(family_id, "other"))).status_code == 404


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_invalid_merged_patch_keeps_original_and_allows_correction(writes_on):
    api = writes_on
    family_id, child_id = await creates._family(api, partner=True)
    record_id = uuid4()
    wire = creates.step_wire(record_id, child_id=child_id)
    path = f"/api/v1/baby/records/{record_id}"
    auth = headers(family_id)
    created = await api.client.post("/api/v1/baby/records", json=wire, headers=capable(family_id))
    assert created.status_code == 200
    before, _, _, _ = await _rows(api, record_id)

    invalid = {"revision": 1, "data": {"birth_step": "check", "false_alarm": True}}
    refused = await api.client.patch(path, json=invalid, headers=auth)
    assert refused.status_code == 422
    assert refused.json() == {"detail": "Enter valid details for this entry"}
    row, mappings, _, _ = await _rows(api, record_id)
    assert row.revision == mappings[0].wire_revision == mappings[0].personal_revision == 1
    assert row.data == before.data and row.change_seq == before.change_seq

    corrected = await api.client.patch(path, json={"revision": 1, "body": "Corrected"}, headers=auth)
    assert corrected.status_code == 200 and corrected.json()["revision"] == 2


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_build85_private_creates_wait_for_an_update_without_any_write(writes_on):
    baby_api = writes_on
    family_id, child_id = await creates._family(baby_api, partner=True)
    c, path = baby_api.client, "/api/v1/baby/records"
    steps = {
        "check": creates.step_wire(uuid4(), child_id=child_id),
        "water": creates.step_wire(uuid4(), child_id=child_id, step="other", title="Water broke",
                                   data={"water": {"color": "clear"}}),
        "labor": creates.step_wire(uuid4(), child_id=child_id, step="labor", title="Labor started"),
        "mixed": creates.step_wire(uuid4(), child_id=child_id, step="checked_in", title="Checked in",
                                   body="Synthetic triage note"),
        "file": creates.step_wire(uuid4(), child_id=child_id, data={"attachment_ids": [str(uuid4())]}),
        "empty sent_home": creates.step_wire(uuid4(), child_id=child_id, step="sent_home", title="Sent home",
                                             data={"sent_home": {}}),
    }
    _, _, _, count = await _rows(baby_api, uuid4())
    feeds = await _feeds(baby_api)
    # Repeated or listed values are ambiguous, so they don't count as asking for the private path.
    ambiguous = [[*headers(family_id).items(), ("X-Baby-Labor", "1"), ("X-Baby-Labor", "0")],
                 {**headers(family_id), "X-Baby-Labor": "1, 1"}, {**headers(family_id), "X-Baby-Labor": "2"}]
    for name, wire in steps.items():
        for sent in (headers(family_id), *ambiguous):
            refused = await c.post(path, json=wire, headers=sent)
            assert refused.status_code == 503, (name, refused.text)
            assert refused.json() == {"detail": "Update Baby to save this private birth-day step, then retry."}
            assert (await _rows(baby_api, wire["id"]))[:3] == (None, [], None), name
    assert (await _rows(baby_api, uuid4()))[3] == count and await _feeds(baby_api) == feeds
    assert (await c.get(path, params={"kind": "journal"}, headers=headers(family_id, "other"))).json()["items"] == []

    # Build 85 edits its kept draft and retries: still refused, still nothing written.
    edited = {**steps["empty sent_home"], "body": "Synthetic note", "data": {
        "birth_step": "sent_home", "sent_home": {"instructions": "Synthetic instructions"}}}
    assert (await c.post(path, json=edited, headers=headers(family_id))).status_code == 503
    assert (await _rows(baby_api, uuid4()))[3] == count and await _feeds(baby_api) == feeds

    # After the update the retained save goes through once, author-only, and its partner never sees it.
    personal = await _personal(baby_api)
    saved = await c.post(path, json=edited, headers=capable(family_id))
    assert saved.status_code == 200, saved.text
    assert (saved.json()["space_id"], saved.json()["child_id"], saved.json()["body"]) == (
        str(personal), None, "Synthetic note")
    assert saved.json()["data"]["sent_home"] == {"instructions": "Synthetic instructions"}
    assert (await c.post(path, json=edited, headers=capable(family_id))).json() == saved.json()
    original, mappings, link, total = await _rows(baby_api, edited["id"])
    assert original.space_id == personal and len(mappings) == 1 and link.child_id == child_id and total == count + 1
    assert (await c.get(f"{path}/{edited['id']}", headers=headers(family_id, "other"))).status_code == 404
    assert (await c.get(path, params={"kind": "journal"}, headers=headers(family_id, "other"))).json()["items"] == []
    assert (await _feeds(baby_api))[family_id] == feeds[family_id]

    # A bare milestone keeps saving to the family without the capability.
    bare = creates.step_wire(uuid4(), child_id=child_id, step="checked_in", title="Checked in")
    shared_save = await c.post(path, json=bare, headers=headers(family_id))
    assert shared_save.status_code == 200 and shared_save.json()["space_id"] == str(family_id)


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_pausing_writes_keeps_old_phone_retries_private_and_replays_committed_creates(writes_on):
    api = writes_on
    family, child = await creates._family(api, partner=True)
    path = "/api/v1/baby/records"
    pending = creates.step_wire(uuid4(), child_id=child, step="sent_home", title="Sent home",
                                data={"sent_home": {}})
    committed = creates.step_wire(uuid4(), child_id=child)
    assert (await api.client.post(path, json=pending, headers=headers(family))).status_code == 503
    saved = await api.client.post(path, json=committed, headers=capable(family))
    assert saved.status_code == 200 and saved.json()["space_id"] == str(await _personal(api))
    feeds = await _feeds(api)
    api.settings.baby_labor_writes_enabled = False
    for auth in (headers(family), capable(family)):
        for wire in (pending, {**pending, "body": "Synthetic instructions"}):
            assert (await api.client.post(path, json=wire, headers=auth)).status_code == 503
        replay = await api.client.post(path, json=committed, headers=auth)
        assert replay.status_code == 200 and replay.json() == saved.json()
        changed = await api.client.post(path, json={**committed, "body": "Different"}, headers=auth)
        assert changed.status_code == 409
    assert (await _rows(api, pending["id"]))[:3] == (None, [], None)
    assert await _feeds(api) == feeds
    assert (await api.client.get(path, params={"kind": "journal"}, headers=headers(family, "other"))).json()["items"] == []
