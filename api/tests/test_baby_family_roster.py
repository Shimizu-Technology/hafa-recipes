"""#1203: a new family child needs proof of the roster its parent reviewed, checked under the space write lock."""
import asyncio
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.domains.baby.access import access_for, touch
from app.domains.baby.models import BabyChild, BabyMembership, BabySpace, BabySpaceMember
from tests import test_baby_access as foundation
from tests import test_baby_family_records as records
from tests import test_baby_integration as shared

baby_api, family, pytestmark = foundation.baby_api, foundation.family, foundation.pytestmark
CHILDREN = "/api/v1/baby/children"


@pytest.fixture
def enforce(baby_api, family, monkeypatch):
    monkeypatch.setattr("app.domains.baby.roster.get_settings", lambda: baby_api.settings)

    def switch(on=True, ui=False):
        baby_api.settings.baby_child_roster_review_enforced = on
        baby_api.settings.baby_child_roster_review_ui_enabled = ui

    switch(False)
    return switch


async def review(c, space, owner="owner"):
    result = await c.get(f"{CHILDREN}/roster", headers=records.headers(space, owner))
    assert result.status_code == 200, result.text
    return result.json()


def child(name, roster=None, **values):
    return {"id": str(uuid4()), "name": name, **values} | ({"roster": roster} if roster else {})


def code(response):
    detail = response.json()["detail"]
    return detail["code"] if isinstance(detail, dict) else detail


async def family_children(baby_api, space):
    async with baby_api.sessions() as db:
        return set(map(str, await db.scalars(select(BabyChild.id).where(
            BabyChild.space_id == space, BabyChild.deleted_at.is_(None)))))


async def test_roster_is_parent_only_and_bound_to_actor_and_access(baby_api, family, enforce):
    c = baby_api.client
    mine, theirs = await review(c, family), await review(c, family, "other")
    assert mine["items"] == [] and mine["generation"] == 7 and len(mine["roster"]) == 64
    assert mine["roster"] != theirs["roster"]
    assert (await review(c, family))["roster"] == mine["roster"]
    result = await c.get(f"{CHILDREN}/roster", headers={"X-Test-Owner": "owner", "X-Baby-Client": "3"})
    assert result.status_code == 422
    async with baby_api.sessions() as db:
        link = await db.get(BabySpaceMember, (family, "owner"))
        link.access_version += 1
        await db.commit()
    assert (await review(c, family))["roster"] != mine["roster"]
    async with baby_api.sessions() as db:
        link = await db.get(BabySpaceMember, (family, "other"))
        link.role = "caregiver"
        await db.commit()
    assert (await c.get(f"{CHILDREN}/roster", headers=records.headers(family, "other"))).status_code == 403
    malformed = await c.post(CHILDREN, headers=records.headers(family), json=child("Synthetic", roster="not-a-proof"))
    assert malformed.status_code == 422


@pytest.mark.parametrize(("enforced", "ui"), [(False, False), (False, True), (True, False), (True, True)])
async def test_phones_offer_the_reviewed_add_only_once_enforced_and_separately_enabled(baby_api, family, enforce,
                                                                                      enforced, ui):
    enforce(enforced, ui)
    assert (await review(baby_api.client, family))["create_enabled"] is (enforced and ui)
    # The switch only tells phones: the server checks a sent roster, and its absence when enforced, either way.
    c, stale = baby_api.client, (await review(baby_api.client, family))["roster"]
    bare = await c.post(CHILDREN, headers=records.headers(family), json=child("Synthetic"))
    assert bare.status_code == (409 if enforced else 200)
    if enforced:
        assert (await c.post(CHILDREN, headers=records.headers(family), json=child("Synthetic", stale))).status_code == 200
    refused = await c.post(CHILDREN, headers=records.headers(family), json=child("Synthetic", stale))
    assert refused.status_code == 409 and code(refused) == "roster_changed"


async def test_roster_does_not_read_photos_after_the_parent_snapshot(baby_api, family, enforce, monkeypatch):
    from app.domains.baby import roster

    c = baby_api.client
    saved = await c.post(CHILDREN, headers=records.headers(family), json=child("Synthetic"))
    assert saved.status_code == 200

    async def revoke_after_snapshot(db, access):
        result = await roster.roster_snapshot(db, access)
        async with baby_api.sessions() as other:
            link = await other.get(BabySpaceMember, (family, "other"))
            link.status = "removed"
            await other.commit()
        return result

    async def late_photos(*args):
        pytest.fail("A later photo read would use the revoked grant")

    monkeypatch.setattr("app.domains.baby.router.roster_snapshot", revoke_after_snapshot)
    monkeypatch.setattr("app.domains.baby.router.today_lists", late_photos)
    item, = (await review(c, family, "other"))["items"]
    assert item["id"] == saved.json()["id"]
    assert not any(key.startswith("today_") for key in item)


@pytest.mark.parametrize("change", ["demote", "remove", "version"])
async def test_roster_rechecks_membership_after_access_discovery(baby_api, family, enforce, monkeypatch, change):
    from app.domains.baby import roster

    async def after_discovery(db, access):
        # A second transaction commits between the endpoint's grant lookup and its roster read.
        async with baby_api.sessions() as other:
            link = await other.get(BabySpaceMember, (family, "other"))
            if change == "demote":
                link.role = "caregiver"
            elif change == "remove":
                link.status = "removed"
            else:
                link.access_version += 1
            await other.commit()
        return await roster.roster_snapshot(db, access)

    monkeypatch.setattr("app.domains.baby.router.roster_snapshot", after_discovery)
    response = await baby_api.client.get(f"{CHILDREN}/roster", headers=records.headers(family, "other"))
    assert response.status_code in (403, 409)
    assert "items" not in response.json() and "roster" not in response.json()


@pytest.mark.parametrize("enforced", [False, True])
@pytest.mark.parametrize("first", ["owner", "other"])
async def test_two_parents_adding_the_same_child_see_one_and_a_review(baby_api, family, enforce, enforced, first):
    enforce(enforced)
    c, second = baby_api.client, "other" if first == "owner" else "owner"
    proofs = {owner: (await review(c, family, owner))["roster"] for owner in (first, second)}
    landed = await c.post(CHILDREN, headers=records.headers(family, first),
                          json=child("Bean", proofs[first], birth_date="2026-12-01"))
    assert landed.status_code == 200, landed.text
    draft = child("Peanut", proofs[second], birth_date="2026-12-01")
    for _ in range(2):  # Repeated Save and an offline return never refresh the proof.
        refused = await c.post(CHILDREN, headers=records.headers(family, second), json=draft)
        assert refused.status_code == 409 and code(refused) == "roster_changed"
    assert await family_children(baby_api, family) == {landed.json()["id"]}
    fresh = await review(c, family, second)
    assert [item["id"] for item in fresh["items"]] == [landed.json()["id"]]
    # A genuinely distinct sibling, confirmed after fresh review, may share the name and date.
    twin = await c.post(CHILDREN, headers=records.headers(family, second),
                        json=child("Bean", fresh["roster"], birth_date="2026-12-01"))
    assert twin.status_code == 200
    assert await family_children(baby_api, family) == {landed.json()["id"], twin.json()["id"]}


@pytest.mark.parametrize("first", ["owner", "other"])
async def test_competing_creates_on_one_roster_serialize_under_the_lock(baby_api, family, enforce, first):
    enforce(True)
    c, second = baby_api.client, "other" if first == "owner" else "owner"
    proofs = {owner: (await review(c, family, owner))["roster"] for owner in (first, second)}
    drafts = {first: child("Bean", proofs[first]), second: child("Peanut", proofs[second])}
    async with baby_api.sessions() as holder:
        await holder.execute(select(BabySpace.id).where(BabySpace.id == family).with_for_update())
        tasks = {}
        for owner in (first, second):
            tasks[owner] = asyncio.create_task(c.post(CHILDREN, headers=records.headers(family, owner), json=drafts[owner]))
            await asyncio.sleep(0.1)
        assert not any(task.done() for task in tasks.values())
        await holder.rollback()
    results = {owner: await task for owner, task in tasks.items()}
    statuses = sorted((response.status_code, code(response) if response.status_code != 200 else "") for response in results.values())
    assert statuses == [(200, ""), (409, "roster_changed")]
    winner = next(owner for owner, response in results.items() if response.status_code == 200)
    assert await family_children(baby_api, family) == {drafts[winner]["id"]}
    for owner in ("owner", "other"):
        seen = (await c.get(CHILDREN, headers=records.headers(family, owner))).json()["items"]
        assert [item["id"] for item in seen] == [drafts[winner]["id"]]


async def test_identical_replay_lands_despite_a_stale_roster_and_others_keep_denials(baby_api, family, enforce):
    enforce(True)
    c, h = baby_api.client, records.headers(family)
    proof = (await review(c, family))["roster"]
    original = child("Bean", proof)
    assert (await c.post(CHILDREN, headers=h, json=original)).status_code == 200
    other = await c.post(CHILDREN, headers=records.headers(family, "other"),
                         json=child("Peanut", (await review(c, family, "other"))["roster"]))
    assert other.status_code == 200
    # The reply was lost: the same save comes back on a roster that has changed twice since, with or without it.
    for body in (original, {key: value for key, value in original.items() if key != "roster"}):
        replay = await c.post(CHILDREN, headers=h, json=body)
        assert replay.status_code == 200 and replay.json()["id"] == original["id"] and replay.json()["revision"] == 1
    mismatch = await c.post(CHILDREN, headers=h, json={**original, "name": "Changed"})
    assert mismatch.status_code == 409 and code(mismatch) == "This save identity was already used"
    async with baby_api.sessions() as db:
        personal = (await db.get(BabyMembership, "owner")).personal_space_id
        row = await db.get(BabyChild, original["id"])
        row.space_id, row.generation = personal, 1
        await db.commit()
    moved = await c.post(CHILDREN, headers=h, json=original)
    assert moved.status_code == 200 and moved.json()["space_id"] == str(personal)
    elsewhere = BabySpace(id=uuid4(), kind="family", generation=3, created_by="other")
    async with baby_api.sessions() as db:
        db.add(elsewhere)
        row = await db.get(BabyChild, original["id"])
        row.space_id, row.generation = elsewhere.id, 3
        await db.commit()
    assert (await c.post(CHILDREN, headers=h, json=original)).status_code == 404
    deleted = other.json()
    result = await c.delete(f"{CHILDREN}/{deleted['id']}?revision=1", headers=records.headers(family, "other"))
    assert result.status_code == 204
    gone = await c.post(CHILDREN, headers=records.headers(family, "other"),
                        json={"id": deleted["id"], "name": "Peanut"})
    assert gone.status_code == 410


async def test_build_88_cannot_add_a_family_child_once_enforced(baby_api, family, enforce):
    c = baby_api.client
    enforce(False)
    legacy = child("Bean")
    assert (await c.post(CHILDREN, headers=records.headers(family), json=legacy)).status_code == 200
    enforce(True)
    old = child("Peanut")
    for _ in range(3):  # First, alone, and again after reconnecting: never a new row.
        refused = await c.post(CHILDREN, headers=records.headers(family, "other"), json=old)
        assert refused.status_code == 409 and code(refused) == "roster_review_required"
    assert await family_children(baby_api, family) == {legacy["id"]}
    updated = await c.post(CHILDREN, headers=records.headers(family),
                           json=child("Sprout", (await review(c, family))["roster"]))
    assert updated.status_code == 200
    late = await c.post(CHILDREN, headers=records.headers(family, "other"), json=child("Sprout"))
    assert late.status_code == 409 and code(late) == "roster_review_required"
    # The build 88 save that landed before enforcement still replays.
    assert (await c.post(CHILDREN, headers=records.headers(family), json=legacy)).status_code == 200
    for owner in ("owner", "other"):
        seen = (await c.get(CHILDREN, headers=records.headers(family, owner))).json()["items"]
        assert {item["id"] for item in seen} == {legacy["id"], updated.json()["id"]}


async def test_personal_creates_and_ordinary_edits_need_no_roster(baby_api, family, enforce):
    enforce(True)
    c = baby_api.client
    async with baby_api.sessions() as db:
        personal = (await db.get(BabyMembership, "owner")).personal_space_id
    created = set()
    for headers in ({"X-Test-Owner": "owner"}, {"X-Test-Owner": "owner", "X-Baby-Client": "2"},
                    records.headers(personal, generation=1)):
        result = await c.post(CHILDREN, headers={**headers, "X-Baby-Generation": "1"}, json=child("Personal"))
        assert result.status_code == 200, result.text
        created.add(result.json()["id"])
    assert await family_children(baby_api, personal) == created
    shared_child = await c.post(CHILDREN, headers=records.headers(family),
                                json=child("Bean", (await review(c, family))["roster"]))
    edit = await c.patch(f"{CHILDREN}/{shared_child.json()['id']}", headers=records.headers(family, "other"),
                         json={"revision": 1, "name": "Bean Jr"})
    assert edit.status_code == 200 and edit.json()["revision"] == 2


async def test_an_empty_roster_again_or_an_unrelated_write_needs_fresh_review(baby_api, family, enforce):
    enforce(True)
    c = baby_api.client
    empty = (await review(c, family))["roster"]
    added = await c.post(CHILDREN, headers=records.headers(family, "other"),
                         json=child("Bean", (await review(c, family, "other"))["roster"]))
    assert (await c.delete(f"{CHILDREN}/{added.json()['id']}?revision=1",
                           headers=records.headers(family, "other"))).status_code == 204
    again = await review(c, family)
    assert again["items"] == [] and again["roster"] != empty
    refused = await c.post(CHILDREN, headers=records.headers(family), json=child("Peanut", empty))
    assert refused.status_code == 409 and code(refused) == "roster_changed"
    record = await c.post("/api/v1/baby/records", headers=records.headers(family, "other"),
                          json=shared.payload("diaper", data={"type": "wet"}))
    assert record.status_code == 200
    stale = await c.post(CHILDREN, headers=records.headers(family), json=child("Peanut", again["roster"]))
    assert stale.status_code == 409 and code(stale) == "roster_changed"
    assert await family_children(baby_api, family) == set()


@pytest.mark.parametrize("updated", [False, True])
async def test_activation_boundary_is_the_space_lock(baby_api, family, enforce, updated):
    """An unenforced holder may land. A request waiting behind it is checked once it holds the lock."""
    c = baby_api.client
    proof = (await review(c, family, "other"))["roster"]
    async with baby_api.sessions() as holder:
        access = await access_for(holder, "owner", stored_space_id=family, write=True)
        legacy = BabyChild(id=uuid4(), name="Bean", app_user_id="owner", space_id=family, generation=7,
                           revision=1, details={}, creation_hash="test")
        holder.add(legacy)
        await touch(legacy, access.target)
        waiter = asyncio.create_task(c.post(CHILDREN, headers=records.headers(family, "other"),
                                            json=child("Peanut", proof if updated else None)))
        await asyncio.sleep(0.2)
        assert not waiter.done()
        enforce(True)
        await holder.commit()
    refused = await waiter
    assert refused.status_code == 409
    assert code(refused) == ("roster_changed" if updated else "roster_review_required")
    assert await family_children(baby_api, family) == {str(legacy.id)}


async def test_a_roster_without_family_access_is_refused(baby_api, monkeypatch):
    baby_api.settings.baby_family_enabled = False
    monkeypatch.setattr("app.domains.baby.access.get_settings", lambda: baby_api.settings)
    h = {"X-Test-Owner": "owner", "X-Baby-Generation": "1"}
    result = await baby_api.client.post(CHILDREN, headers=h, json=child("Bean", "0" * 64))
    assert result.status_code == 409 and code(result) == "roster_changed"
    assert (await baby_api.client.post(CHILDREN, headers=h, json=child("Bean"))).status_code == 200
