"""#1114: an opaque per-membership key on client 3 bootstrap and /changes, so a phone tells a rejoin from a reset."""
import json
from io import BytesIO
from uuid import UUID, uuid4

from PIL import Image

from app.domains.baby import storage
from app.domains.baby.access import access_for
from app.domains.baby.invites import membership_key, membership_keys
from app.domains.baby.models import BabyMembership, BabySpaceMember
from tests import test_baby_family_records as records
from tests import test_baby_integration as shared
from tests import test_baby_invites as invite_tests
from tests import test_baby_moves as moves

baby_api, enabled, pytestmark = moves.baby_api, moves.enabled, moves.pytestmark
invites = invite_tests.invites
CLIENT = {"X-Baby-Client": "3"}


async def bootstrap(api, actor):
    result = await api.client.get("/api/v1/baby/bootstrap", headers={**CLIENT, "X-Test-Owner": actor})
    assert result.status_code == 200, result.text
    return result


def space(answer, identifier):
    return next(item for item in answer["spaces"] if item["id"] == str(identifier))


async def changes(api, actor, versions=None, cursors=None):
    result = await api.client.get("/api/v1/baby/changes", headers={**CLIENT, "X-Test-Owner": actor},
        params={"cursor": json.dumps(cursors or {}), "access_version": json.dumps(versions or {})})
    assert result.status_code == 200, result.text
    return result


async def joined(api, personal):
    invitation = await invite_tests.create(api, personal)
    accepted = await invite_tests.accept(api, invitation)
    assert accepted.status_code == 200, accepted.text
    return UUID(invitation["space_id"]), accepted.json()


async def test_key_holds_through_access_changes_and_changes_after_rejoin(baby_api, invites, monkeypatch, tmp_path):
    family, first = await joined(baby_api, invites)
    answer = (await bootstrap(baby_api, "other")).json()
    key = space(answer, family)["membership_key"]
    assert key.startswith("mk1_") and "membership_key" not in space(answer, answer["personal_space_id"])
    normal = space((await changes(baby_api, "other", {str(family): first["access_version"]})).json(), family)
    reset = space((await changes(baby_api, "other", {str(family): first["access_version"] - 1})).json(), family)
    assert not normal["reset"] and reset["reset"] and normal["membership_key"] == reset["membership_key"] == key

    # A file taken off a family entry resets every parent's snapshot; the membership is the same one.
    monkeypatch.setattr(storage, "local_root", lambda: tmp_path)
    payload, upload_id = BytesIO(), str(uuid4())
    Image.new("RGB", (20, 20), "white").save(payload, "PNG")
    owner = records.headers(family, generation=first["generation"])
    uploaded = await baby_api.client.post("/api/v1/baby/attachments", headers={**owner, "Idempotency-Key": upload_id},
        files={"file": ("synthetic.png", payload.getvalue(), "image/png")})
    assert uploaded.status_code == 200, uploaded.text
    source = shared.payload("source", data={"attachment_ids": [upload_id]})
    assert (await baby_api.client.post("/api/v1/baby/records", headers=owner, json=source)).status_code == 200
    removed = await baby_api.client.patch(f"/api/v1/baby/records/{source['id']}", headers=owner,
        json={"revision": 1, "data": {"attachment_ids": []}})
    assert removed.status_code == 200, removed.text
    after = space((await changes(baby_api, "other", {str(family): first["access_version"]})).json(), family)
    assert after["access_version"] > first["access_version"] and after["reset"]
    assert after["membership_key"] == space((await bootstrap(baby_api, "other")).json(), family)["membership_key"] == key

    other = records.headers(family, "other", first["generation"])
    assert (await baby_api.client.post(f"/api/v1/baby/family/{family}/leave", headers=other)).status_code == 200
    gone = (await changes(baby_api, "other", {str(family): after["access_version"]}, {str(family): 0})).json()
    assert str(family) in gone["removed_space_ids"] and key not in json.dumps(gone)
    again, second = await joined(baby_api, invites)
    assert again == family and second["generation"] == first["generation"]
    rejoined = space((await bootstrap(baby_api, "other")).json(), family)
    page = space((await changes(baby_api, "other", {str(family): after["access_version"]})).json(), family)
    assert rejoined["membership_key"] == page["membership_key"] != key and page["reset"]


async def test_key_is_scoped_to_the_callers_parent_grant(baby_api, invites):
    family, first = await joined(baby_api, invites)
    creator = space((await bootstrap(baby_api, "owner")).json(), family)["membership_key"]
    other = space((await bootstrap(baby_api, "other")).json(), family)["membership_key"]
    assert creator != other
    for actor, mine, theirs in (("owner", creator, other), ("other", other, creator)):
        texts = (await bootstrap(baby_api, actor)).text + (await changes(baby_api, actor)).text
        assert mine in texts and theirs not in texts
    # Nothing it's made from shows: not the invitation, actor, family or any secret.
    async with baby_api.sessions() as db:
        invite_id = (await db.get(BabyMembership, "other")).profile["family_disclosures"][-1]["invite_id"]
    assert invite_id not in other and "other" not in other and str(family) not in other and len(other) == 68
    # A creator's key, with no acceptance of their own, stays put through a new invitation.
    await invite_tests.create(baby_api, invites)
    assert space((await bootstrap(baby_api, "owner")).json(), family)["membership_key"] == creator
    # A caregiver and an older client get none.
    async with baby_api.sessions() as db:
        (await db.get(BabySpaceMember, (family, "other"))).role = "caregiver"
        await db.commit()
    assert "membership_key" not in space((await bootstrap(baby_api, "other")).json(), family)
    assert "membership_key" not in space((await changes(baby_api, "other")).json(), family)
    older = await baby_api.client.get("/api/v1/baby/bootstrap", headers={"X-Baby-Client": "2", "X-Test-Owner": "owner"})
    assert older.status_code == 200 and "membership_key" not in older.text


async def test_key_holds_with_the_invite_flag_off(baby_api, invites):
    family, _ = await joined(baby_api, invites)
    key = space((await bootstrap(baby_api, "other")).json(), family)["membership_key"]
    baby_api.settings.baby_invites_enabled = False
    assert space((await bootstrap(baby_api, "other")).json(), family)["membership_key"] == key
    assert space((await changes(baby_api, "other")).json(), family)["membership_key"] == key


async def test_access_read_before_a_rejoin_gets_no_key(baby_api, invites):
    """A read that saw the old link never pairs it with the rejoined profile, or the new link with the old one."""
    family, first = await joined(baby_api, invites)
    async with baby_api.sessions() as db:
        # A GET bootstrap reads without locks, so a rejoin can commit between its access read and its key read.
        stale = await access_for(db, "other", client="3", bootstrap=True)
        before = await membership_keys(db, stale)
        other = records.headers(family, "other", first["generation"])
        assert (await baby_api.client.post(f"/api/v1/baby/family/{family}/leave", headers=other)).status_code == 200
        await joined(baby_api, invites)
        assert await membership_keys(db, stale) == {}
        await db.rollback()
        fresh = await membership_keys(db, await access_for(db, "other", client="3", bootstrap=True))
    assert set(before) == set(fresh) == {family} and before[family] != fresh[family]


def test_key_inputs_and_fail_closed():
    family, invite = uuid4(), uuid4()
    accept = {"action": "accept", "space_id": str(family), "invite_id": str(invite)}
    legacy = membership_key("member", family, 1, 1, None)
    assert legacy == membership_key("member", family, 1, 1, []) == membership_key("member", family, 1, 1, [{"action": "create", "space_id": str(family), "invite_id": str(invite)}])
    joined_key = membership_key("member", family, 1, 1, [accept])
    assert joined_key != legacy
    # Only this family's newest acceptance counts.
    assert membership_key("member", family, 1, 1, [accept, {**accept, "space_id": str(uuid4()), "invite_id": str(uuid4())}]) == joined_key
    assert membership_key("member", family, 1, 1, [accept, {**accept, "invite_id": str(uuid4())}]) != joined_key
    # An erase clears the profile and moves the account generation, so a cleared profile never repeats an older key.
    assert membership_key("member", family, 1, 2, None) not in {legacy, joined_key}
    assert len({membership_key(actor, place, generation, 1, None) for actor, place, generation in
                (("member", family, 1), ("someone", family, 1), ("member", uuid4(), 1), ("member", family, 2))}) == 4
    assert membership_key("member", family, 1, 1, [accept, {**accept, "invite_id": "not-an-id"}]) is None
    assert membership_key("member", family, 1, 1, [accept, {**accept, "invite_id": None}]) is None


def test_unreadable_disclosures_get_no_key():
    family = uuid4()
    assert membership_key("member", family, 1, 1, "corrupt") is None
    assert membership_key("member", family, 1, 1, {}) is None
