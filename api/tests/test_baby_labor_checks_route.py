"""Synthetic PostgreSQL tests for the capable client's private Check create route, POST /labor/checks (#1114)."""

from __future__ import annotations

import base64
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.domains.baby import labor_router
from app.domains.baby.access import access_for, touch
from app.domains.baby.labor_projection import LABOR_ASSOCIATION_FIELD
from app.domains.baby.models import BabyChild, BabySpace, BabySpaceMember
from app.models.identity import AppUser
from tests import test_baby_integration as shared
from tests.test_baby_labor_check_create import _family, _state, check_request

pytestmark = pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
baby_api = shared.baby_api
KEY = base64.urlsafe_b64encode(b"k" * 32).decode()
PATH = "/api/v1/baby/labor/checks"
NOTE = "Synthetic private note"


@pytest.fixture
def writes_on(baby_api, monkeypatch):
    """Turn labor writes on for this synthetic app only; production settings stay off."""
    monkeypatch.setattr(labor_router, "get_settings", lambda: baby_api.settings)
    baby_api.settings.baby_labor_private_creates_required = True
    baby_api.settings.baby_labor_writes_enabled = True
    baby_api.settings.baby_labor_receipt_hmac_key = KEY
    return baby_api


def capable(actor="owner"):
    return {"X-Baby-Client": "3", "X-Baby-Labor": "1", "X-Test-Owner": actor}


async def _fence(baby_api, actor="owner"):
    async with baby_api.sessions() as db:
        member = (await access_for(db, actor, client="2", write=False)).member
        return {"personal_space_id": str(member.personal_space_id), "personal_generation": member.generation}


async def _queued(baby_api, record_id, child_id, family_id, actor="owner", **changes):
    """A check as the phone queues it: the four create fields and the personal fence it saw."""
    changes.setdefault("time_precision", "exact")
    fence = await _fence(baby_api, actor)
    if str(family_id) != fence["personal_space_id"]:
        boot = await baby_api.client.get("/api/v1/baby/bootstrap", headers=capable(actor))
        space = next(row for row in boot.json()["spaces"] if row["id"] == str(family_id))
        fence["membership_key"] = space["membership_key"]
    return {**check_request(record_id, child_id, family_id, body=NOTE, **changes), **fence}


async def _feeds(baby_api):
    async with baby_api.sessions() as db:
        return dict((await db.execute(select(BabySpace.id, BabySpace.change_seq))).all())


def _content_free(reply):
    assert NOTE not in reply.text and "dilation" not in reply.text


@pytest.mark.parametrize("baby_api", [73, 76], indirect=True)
@pytest.mark.asyncio
async def test_paused_misconfigured_or_pre074_writes_refuse_without_any_write(baby_api, monkeypatch, request):
    monkeypatch.setattr(labor_router, "get_settings", lambda: baby_api.settings)
    family_id, child_id, _ = await _family(baby_api)
    record_id, c = uuid4(), baby_api.client
    queued = await _queued(baby_api, record_id, child_id, family_id)
    feeds = await _feeds(baby_api)
    settings = baby_api.settings
    for required, enabled, key in ((False, False, None), (True, False, KEY), (False, True, KEY),
                                   (True, True, None), (True, True, "invalid")):
        settings.baby_labor_private_creates_required = required
        settings.baby_labor_writes_enabled = enabled
        settings.baby_labor_receipt_hmac_key = key
        refused = await c.post(PATH, json=queued, headers=capable())
        assert refused.status_code == 503, refused.text
    settings.baby_labor_private_creates_required = settings.baby_labor_writes_enabled = True
    settings.baby_labor_receipt_hmac_key = KEY
    # The capability and client 3 select this route; they never grant access to it.
    for headers in ({**capable(), "X-Baby-Labor": "0"}, {**capable(), "X-Baby-Client": "2"},
                    [*capable().items(), ("X-Baby-Client", "2")],
                    [*capable().items(), ("X-Baby-Labor", "0")]):
        assert (await c.post(PATH, json=queued, headers=headers)).status_code == 403
    reply = await c.post(PATH, json=queued, headers=capable())
    if request.node.callspec.params["baby_api"] < 74:
        assert reply.status_code == 503, reply.text
        assert await _feeds(baby_api) == feeds
    else:
        assert reply.status_code == 200, reply.text
    baby_api.settings.baby_family_enabled = False
    assert (await c.post(PATH, json=queued, headers=capable())).status_code == 404


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_create_then_lost_reply_replays_once_with_the_current_association(writes_on):
    baby_api = writes_on
    family_id, child_id, arrival_id = await _family(baby_api)
    record_id, c = uuid4(), baby_api.client
    queued = await _queued(baby_api, record_id, child_id, family_id, visit_id=arrival_id)

    created = await c.post(PATH, json=queued, headers=capable())
    assert created.status_code == 200, created.text
    reply = created.json()
    personal = queued["personal_space_id"]
    assert (reply["id"], reply["space_id"], reply["child_id"], reply["revision"]) == (
        str(record_id), personal, None, 1)
    assert reply["data"]["just_me"] is True and reply["body"] == NOTE
    assert reply["event_timezone"] == "Pacific/Guam"
    assert reply["occurred_at"] == "2026-12-14T00:30:00+10:00"
    assert "event_timezone" not in reply["data"]
    link = reply[LABOR_ASSOCIATION_FIELD]
    assert link["time_precision"] == "exact"
    assert (link["child_id"], link["child_space_id"], link["visit_id"], link["phase"]) == (
        str(child_id), str(family_id), str(arrival_id), "pre_delivery")

    # The reply was lost. The same queued request replays the unchanged original and writes nothing.
    after = await _state(baby_api, family_id, record_id)
    replayed = await c.post(PATH, json=queued, headers=capable())
    assert replayed.status_code == 200, replayed.text
    assert replayed.json() == reply
    assert await _state(baby_api, family_id, record_id) == after

    # Reusing the operation for anything else is refused without content or a write.
    for changed in ({**queued, "event_timezone": "Australia/Brisbane"},
                    {**queued, "record": {**queued["record"], "body": "Different synthetic note"}}):
        conflict = await c.post(PATH, json=changed, headers=capable())
        assert conflict.status_code == 409, conflict.text
        _content_free(conflict)
    # A missing association projection is not a replay: a changed child space is unavailable.
    moved = {**queued, "association": {**queued["association"], "child_space_id": personal}}
    assert (await c.post(PATH, json=moved, headers=capable())).status_code == 422
    assert await _state(baby_api, family_id, record_id) == after
    # Without the capability the record reads back without an association.
    listed = await c.get(f"/api/v1/baby/records/{record_id}",
                         headers={"X-Baby-Client": "3", "X-Baby-Space": personal, "X-Baby-Generation": "1"})
    assert listed.status_code == 200 and LABOR_ASSOCIATION_FIELD not in listed.json()


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_malformed_and_unavailable_requests_refuse_without_any_write(writes_on):
    baby_api = writes_on
    family_id, child_id, arrival_id = await _family(baby_api)
    record_id, c = uuid4(), baby_api.client
    queued = await _queued(baby_api, record_id, child_id, family_id)
    before = await _state(baby_api, family_id, record_id)
    feeds = await _feeds(baby_api)
    stranger_space = uuid4()
    refusals = [
        ({k: v for k, v in queued.items() if k != "personal_generation"}, 422),
        ({**queued, "personal_generation": "1"}, 422),
        ({**queued, "personal_generation": True}, 422),
        ({**queued, "personal_space_id": "not-a-space"}, 422),
        ({k: v for k, v in queued.items() if k != "membership_key"}, 422),
        ({**queued, "membership_key": None}, 422),
        ({**queued, "membership_key": "bad"}, 422),
        ({**queued, "membership_key": "mk1_" + "0" * 64}, 409),
        ({**queued, "extra": 1}, 422),
        ({**queued, "record": {**queued["record"], "child_id": str(child_id)}}, 422),
        ({**queued, "record": {**queued["record"], "data": {
            **queued["record"]["data"], "attachment_ids": [str(uuid4())]}}}, 422),
        ({**queued, "association": {**queued["association"], "time_precision": "range"}}, 422),
        ({**queued, "association": {**queued["association"], "child_id": str(uuid4())}}, 404),
        ({**queued, "association": {**queued["association"], "visit_id": str(uuid4())}}, 404),
        ({**queued, "association": {**queued["association"], "child_space_id": str(stranger_space)}}, 404),
        ({**queued, "association": {**queued["association"], "child_generation": 2}}, 409),
        ({**queued, "personal_generation": 2}, 409),
        ({**queued, "personal_space_id": str(family_id)}, 409),
    ]
    for body, status in refusals:
        refused = await c.post(PATH, json=body, headers=capable())
        assert refused.status_code == status, (body, refused.text)
        _content_free(refused)
    for raw in (b"not json", b"[]", b"null"):
        sent = await c.post(PATH, content=raw, headers={**capable(), "Content-Type": "application/json"})
        assert sent.status_code == 422
    assert await _state(baby_api, family_id, record_id) == before
    assert await _feeds(baby_api) == feeds
    assert (await c.post(PATH, json=queued, headers=capable())).status_code == 200


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_partner_caregiver_and_outsider_are_isolated(writes_on):
    baby_api = writes_on
    family_id, child_id, _ = await _family(baby_api)
    c = baby_api.client
    for user in ("helper", "stranger"):
        async with baby_api.sessions() as db:
            db.add(AppUser(id=user))
            await db.commit()
        assert (await c.post("/api/v1/baby/bootstrap",
                             headers={"X-Test-Owner": user, "X-Baby-Client": "3"})).status_code == 200
    async with baby_api.sessions() as db:
        db.add(BabySpaceMember(space_id=family_id, app_user_id="helper", role="caregiver", access_version=1))
        await db.commit()

    mine = await _queued(baby_api, uuid4(), child_id, family_id)
    assert (await c.post(PATH, json=mine, headers=capable())).status_code == 200
    record_id = mine["record"]["id"]
    after = await _state(baby_api, family_id, record_id)
    feeds = await _feeds(baby_api)
    for actor, status in (("other", 409), ("helper", 404), ("stranger", 404)):
        # Their own fence, the owner's record ID and the same request fields.
        theirs = {**mine, **await _fence(baby_api, actor)}
        refused = await c.post(PATH, json=theirs, headers=capable(actor))
        assert refused.status_code == status, (actor, refused.text)
        _content_free(refused)
        # The owner's fence never stands in for theirs.
        assert (await c.post(PATH, json=mine, headers=capable(actor))).status_code in {404, 409}
        listed = await c.get("/api/v1/baby/records", params={"kind": "journal"},
                             headers={"X-Baby-Client": "3", "X-Baby-Space": str(family_id),
                                      "X-Baby-Generation": "1", "X-Test-Owner": actor})
        assert record_id not in {row["id"] for row in listed.json().get("items", [])}
    assert await _state(baby_api, family_id, record_id) == after
    assert await _feeds(baby_api) == feeds

    # The partner's own private check is theirs alone.
    partner = await _queued(baby_api, uuid4(), child_id, family_id, actor="other")
    saved = await c.post(PATH, json=partner, headers=capable("other"))
    assert saved.status_code == 200 and saved.json()["space_id"] == partner["personal_space_id"]
    assert (await c.get(f"/api/v1/baby/records/{partner['record']['id']}",
                        headers={"X-Baby-Client": "3", "X-Baby-Space": str(family_id),
                                 "X-Baby-Generation": "1"})).status_code == 404


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_check_queued_before_erase_cannot_return_after_rejoining_the_same_family(writes_on):
    """#1187's acceptance: lost reply, leave a surviving family, erase, re-enroll, rejoin the same generation."""
    baby_api = writes_on
    family_id, child_id, _ = await _family(baby_api)
    record_id, c = uuid4(), baby_api.client
    queued = await _queued(baby_api, record_id, child_id, family_id)
    assert (await c.post(PATH, json=queued, headers=capable())).status_code == 200  # Its reply is lost.

    family = {"X-Baby-Client": "3", "X-Baby-Space": str(family_id), "X-Baby-Generation": "1"}
    left = await c.post(f"/api/v1/baby/family/{family_id}/leave", headers=family)
    assert left.status_code == 200, left.text
    generation = queued["personal_generation"]
    erased = await c.delete(f"/api/v1/baby/data?generation={generation}",
                            headers={"X-Baby-Generation": str(generation)})
    assert erased.status_code == 200, erased.text
    enrolled = await c.post("/api/v1/baby/enroll", headers={"X-Baby-Generation": str(erased.json()["generation"])})
    assert enrolled.status_code == 200, enrolled.text
    async with baby_api.sessions() as db:
        link = await db.get(BabySpaceMember, (family_id, "owner"))
        assert link.status != "active"
        link.status, link.role, link.access_version = "active", "parent", link.access_version + 1
        await db.commit()
        assert (await db.get(BabySpace, family_id)).generation == 1
    fresh = await _fence(baby_api)
    assert fresh != {k: queued[k] for k in fresh}

    # The old queued operation is refused with fresh access, and nothing comes back.
    before = await _state(baby_api, family_id, record_id)
    feeds = await _feeds(baby_api)
    assert before["original"] is None and before["link"] is None and not before["receipts"]
    for _ in range(2):
        refused = await c.post(PATH, json=queued, headers=capable())
        assert refused.status_code == 409, refused.text
        _content_free(refused)
    assert await _state(baby_api, family_id, record_id) == before
    assert await _feeds(baby_api) == feeds

    # A fresh operation queued after re-enrolling saves once.
    new_id = uuid4()
    renewed = await _queued(baby_api, new_id, child_id, family_id)
    saved = await c.post(PATH, json=renewed, headers=capable())
    assert saved.status_code == 200, saved.text
    assert saved.json()["space_id"] == fresh["personal_space_id"] and saved.json()[LABOR_ASSOCIATION_FIELD]
    assert (await c.post(PATH, json=renewed, headers=capable())).json() == saved.json()
    assert (await _state(baby_api, family_id, record_id))["original"] is None

@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_pause_recovers_only_an_authorized_exact_reply(writes_on):
    api = writes_on
    family, child, visit = await _family(api)
    original, pending = uuid4(), uuid4()
    saved = await _queued(api, original, child, family, visit_id=visit)
    fresh = await _queued(api, pending, child, family)
    post = api.client.post
    first = await post(PATH, json=saved, headers=capable())
    assert first.status_code == 200
    api.settings.baby_labor_writes_enabled = False
    before = await _state(api, family, original)
    absent = await _state(api, family, pending)
    feeds = await _feeds(api)

    replay = await post(PATH, json=saved, headers=capable())
    assert replay.status_code == 200 and replay.json() == first.json()
    for body, status in ((fresh, 503), ({**saved, "event_timezone": "Asia/Tokyo"}, 409),
                         ({**saved, "personal_generation": saved["personal_generation"] + 1}, 409)):
        refused = await post(PATH, json=body, headers=capable())
        assert refused.status_code == status
        _content_free(refused)
    api.settings.baby_labor_receipt_hmac_key = None
    assert (await post(PATH, json=saved, headers=capable())).status_code == 503
    assert await _feeds(api) == feeds
    assert await _state(api, family, original) == before
    assert await _state(api, family, pending) == absent

@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_approximate_check_never_reaches_a_legacy_reader_as_an_exact_time(writes_on):
    api = writes_on
    family, child, _ = await _family(api)
    record_id = uuid4()
    queued = await _queued(api, record_id, child, family, time_precision="approximate")
    before = await _state(api, family, record_id)
    refused = await api.client.post(PATH, json=queued, headers=capable())
    assert refused.status_code == 422
    _content_free(refused)
    assert await _state(api, family, record_id) == before
    legacy = await api.client.get(f"/api/v1/baby/records/{record_id}", headers={
        "X-Baby-Client": "3", "X-Baby-Space": queued["personal_space_id"],
        "X-Baby-Generation": str(queued["personal_generation"])})
    assert legacy.status_code == 404


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_same_generation_rejoin_rejects_unsent_check_from_previous_membership(writes_on):
    from tests import test_baby_invites as invites

    api = writes_on
    api.settings.baby_invites_enabled = True
    family, child, _ = await _family(api)
    record_id = uuid4()
    old = await _queued(api, record_id, child, family, actor="other")
    headers = {**capable("other"), "X-Baby-Space": str(family), "X-Baby-Generation": "1"}
    left = await api.client.post(f"/api/v1/baby/family/{family}/leave", headers=headers)
    assert left.status_code == 200, left.text
    invitation = await invites.create(api, await invites.personal(api, "owner"))
    joined = await invites.accept(api, invitation)
    assert joined.status_code == 200, joined.text
    assert joined.json()["space_id"] == str(family) and joined.json()["generation"] == 1
    fresh = await _queued(api, uuid4(), child, family, actor="other")
    assert old["personal_space_id"] == fresh["personal_space_id"]
    assert old["personal_generation"] == fresh["personal_generation"]
    assert old["membership_key"] != fresh["membership_key"]
    feeds = await _feeds(api)
    before = await _state(api, family, record_id)
    refused = await api.client.post(PATH, json=old, headers=capable("other"))
    assert refused.status_code == 409, refused.text
    _content_free(refused)
    assert await _feeds(api) == feeds and await _state(api, family, record_id) == before
    saved = await api.client.post(PATH, json=fresh, headers=capable("other"))
    assert saved.status_code == 200, saved.text
    assert (await api.client.post(PATH, json=fresh, headers=capable("other"))).json() == saved.json()

@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_personal_child_needs_no_family_membership_key(writes_on):
    api = writes_on
    api.settings.baby_family_enabled = True
    async with api.sessions() as db:
        personal = (await access_for(db, "owner", client="2", write=True)).target
        child = BabyChild(id=uuid4(), app_user_id="owner", space_id=personal.id, generation=personal.generation,
                          name="Synthetic Baby", creation_hash="synthetic-personal")
        await touch(child, personal)
        await db.commit()
    queued = await _queued(api, uuid4(), child.id, personal.id)
    assert "membership_key" not in queued
    saved = await api.client.post(PATH, json=queued, headers=capable())
    assert saved.status_code == 200, saved.text
    assert (await api.client.post(PATH, json=queued, headers=capable())).json() == saved.json()
