"""Today's photos, one list per baby that both parents share (Leon, Dec 11). See app/domains/baby/today.py."""
import asyncio
import importlib
import json
from datetime import timedelta
from uuid import uuid4

import pytest
from sqlalchemy import text

from app.domains.baby.lifecycle import now
from app.domains.baby.models import BabyAttachment, BabyMembership
from app.domains.baby.today import without_space
from tests import test_baby_family_recheck as recheck
from tests import test_baby_integration as shared
from tests import test_baby_invites as invites

baby_api, shared_privacy_api, privacy_api, fam, pytestmark = (recheck.baby_api, recheck.shared_privacy_api,
    recheck.privacy_api, recheck.fam, recheck.pytestmark)
API = recheck.API
NOT_SHARED = "Just me photos can’t go on Today. Share the moment with the family first"


async def baby(fam):
    response = await fam.c.post(API + "/children", headers=fam.h, json={"name": "Mia"})
    assert response.status_code == 200, response.text
    assert response.json()["today_photos"] == [] and response.json()["today_more"] == []
    return response.json()["id"]


async def moment(fam, child, headers=None, space=None, actor="owner"):
    """A photo on a moment for this baby, by default in the family, and the moment's id."""
    space = space or fam.family
    photo = await recheck.upload(fam.api, space, actor)
    data = {"moment": True, "attachment_ids": [photo], **({"just_me": True} if space != fam.family else {})}
    saved = await fam.c.post(API + "/records", headers=headers or fam.h,
                             json=shared.payload("journal", title="Walk", child_id=child, data=data))
    assert saved.status_code == 200, saved.text
    return photo, saved.json()


async def change(fam, child, headers=None, **body):
    return await fam.c.post(f"{API}/children/{child}/today-photos", headers=headers or fam.h, json=body)


async def listed(fam, child, headers):
    """The baby's whole list: the first 12 builds before 32+ read, then the rest."""
    items = (await fam.c.get(API + "/children", headers=headers)).json()["items"]
    item = next(item for item in items if item["id"] == child)
    return item["today_photos"] + item["today_more"]


async def cursor(fam, headers):
    return (await fam.c.get(API + "/changes", headers=headers)).json()["cursor"]


async def kept(fam, child):
    """The baby's list as stored (migration 073's columns), and its details, which never hold it."""
    async with fam.api.engine.connect() as connection:
        row = (await connection.execute(text("SELECT today_photos, today_revision, details FROM baby_children WHERE id = :id"),
                                        {"id": child})).one()
    assert not {"today_photos", "today_revision"} & set(row.details)
    return row.today_photos, row.today_revision


async def copy(fam, actor="owner"):
    """What builds 61 to 76 read as her list: the copy her profile was last sent."""
    async with fam.api.sessions() as db:
        return [photo["id"] for photo in (await db.get(BabyMembership, actor)).profile.get("today_photos", [])]


async def test_a_photo_one_parent_adds_reaches_the_other_through_changes(fam):
    child = await baby(fam)
    photo, _ = await moment(fam, child)
    since = await cursor(fam, fam.ho)
    added = await change(fam, child, add=[photo])
    assert added.status_code == 200, added.text
    assert added.json()["today_photos"] == [photo] and added.json()["today_revision"] == 1
    # The baby's own edits aren't held up by it: its revision is the same.
    assert added.json()["revision"] == 1
    page = (await fam.c.get(API + "/changes", headers=fam.ho, params={"cursor": json.dumps(since)})).json()
    items = [item for space in page["spaces"] for item in space["items"] if item.get("entity") == "child"]
    assert [(item["id"], item["today_photos"]) for item in items] == [(child, [photo])]
    assert "today_photos" not in items[0]["details"]
    # Kept in its own columns, which an API from before this never reads or sends, so a rollback can't show it to anyone.
    assert await kept(fam, child) == ([photo], 1)
    boot = (await fam.c.post(API + "/bootstrap", headers=fam.ho)).json()
    assert boot["shared_today"] is True
    assert next(item for item in boot["children"] if item["id"] == child)["today_photos"] == [photo]
    # What builds 61 to 76 read: her own list, which is now the family's.
    assert boot["profile"]["today_photos"] == [{"id": photo, "child": child}]
    # Sending it again changes nothing.
    again = await change(fam, child, add=[photo])
    assert again.json()["today_photos"] == [photo] and again.json()["today_revision"] == 1
    # An edit of the baby can't reach it, and doesn't wait on it.
    edited = await fam.c.patch(f"{API}/children/{child}", headers=fam.ho,
                               json={"revision": 1, "name": "Mia Rose", "details": {"today_photos": [], "today_revision": 9}})
    assert edited.status_code == 200, edited.text
    assert edited.json()["today_photos"] == [photo] and edited.json()["today_revision"] == 1
    # Nor can a baby edit put them in its details (`kept` checks).
    assert await kept(fam, child) == ([photo], 1)
    # Either parent takes it off.
    off = await change(fam, child, fam.ho, remove=[photo])
    assert off.status_code == 200 and off.json()["today_photos"] == []
    assert await listed(fam, child, fam.h) == []


async def test_two_parents_adding_and_removing_at_once_keep_both_changes(fam):
    child = await baby(fam)
    photos = [(await moment(fam, child))[0] for _ in range(4)]
    assert (await change(fam, child, add=photos[:3])).json()["today_photos"] == photos[:3]
    first, second = await asyncio.gather(change(fam, child, add=[photos[3]]), change(fam, child, fam.ho, remove=[photos[0]]))
    assert first.status_code == second.status_code == 200, (first.text, second.text)
    assert await listed(fam, child, fam.h) == [photos[3], *photos[1:3]]
    assert await listed(fam, child, fam.ho) == [photos[3], *photos[1:3]]


async def test_a_just_me_photo_is_refused_and_nothing_changes(fam):
    child = await baby(fam)
    shown, _ = await moment(fam, child)
    assert (await change(fam, child, add=[shown])).status_code == 200
    mine, _ = await moment(fam, child, headers={**fam.h, "X-Baby-Space": str(fam.personal)}, space=fam.personal)
    loose = await recheck.upload(fam.api, fam.family)
    for refused in ([mine], [loose], ["not-a-photo"], [mine, shown]):
        response = await change(fam, child, add=refused)
        assert response.status_code == 422 and response.json()["detail"] == NOT_SHARED, response.text
    assert await listed(fam, child, fam.ho) == [shown]


async def test_a_caregiver_never_sees_or_changes_the_list(fam):
    child = await baby(fam)
    photo, entry = await moment(fam, child)
    assert (await change(fam, child, add=[photo])).status_code == 200
    # Even a photo they're shown is never on their copy of the list.
    shown = await fam.c.patch(f"{API}/records/{entry['id']}", headers=fam.h,
                              json={"revision": 1, "data": {**entry["data"], "caregivers": True}})
    assert shown.status_code == 200, shown.text
    answers = [await fam.c.get(API + "/children", headers=fam.hc), await fam.c.post(API + "/bootstrap", headers=fam.hc),
               await fam.c.get(API + "/bootstrap", headers=fam.hc), await fam.c.get(API + "/changes", headers=fam.hc),
               await fam.c.get(API + "/export", headers=fam.hc)]
    for answer in answers:
        assert answer.status_code == 200, answer.text
        assert "today_photos\": [\"" not in answer.text and "today_revision" not in answer.text
    babies = answers[0].json()["items"]
    assert [item["id"] for item in babies] == [child] and not {"today_photos", "today_more"} & set(babies[0])
    assert answers[1].json()["profile"]["today_photos"] == []
    refused = await change(fam, child, fam.hc, add=[photo])
    assert refused.status_code == 403
    refused = await change(fam, child, fam.hc, remove=[photo])
    assert refused.status_code == 403
    assert await listed(fam, child, fam.h) == [photo]
    # A caregiver's own old-build save can't reach it either.
    older = await fam.c.patch(API + "/profile", headers=fam.hc, json={"today_photos_by_child": {child: []}})
    assert older.status_code == 200 and older.json()["today_photos"] == []
    assert await listed(fam, child, fam.h) == [photo]


async def test_an_older_build_save_merges_and_never_wipes_the_shared_list(fam):
    """Builds 61 to 76 save her whole list, or one baby's, from what they last read. Only what that build changed counts."""
    child = await baby(fam)
    one, two, three, mine = [(await moment(fam, child))[0] for _ in range(3)] + [
        (await moment(fam, child, headers={**fam.h, "X-Baby-Space": str(fam.personal)}, space=fam.personal))[0]]
    assert (await change(fam, child, add=[one])).status_code == 200
    # Her older build reads the family's list as hers.
    assert (await fam.c.post(API + "/bootstrap", headers=fam.h)).json()["profile"]["today_photos"] == [{"id": one, "child": child}]
    # The other parent adds one; her phone hasn't read it, and adds its own.
    assert (await change(fam, child, fam.ho, add=[two])).status_code == 200
    older = await fam.c.patch(API + "/profile", headers=fam.h, json={"today_photos_by_child": {child: [three, one]}})
    assert older.status_code == 200, older.text
    assert await listed(fam, child, fam.ho) == [three, two, one]
    assert older.json()["today_photos"] == [{"id": i, "child": child} for i in (three, two, one)]
    # Another screen's save leaves it, and reads it back as it is.
    named = await fam.c.patch(API + "/profile", headers=fam.h, json={"display_name": "Kami"})
    assert [photo["id"] for photo in named.json()["today_photos"]] == [three, two, one]
    # The other parent takes one off; a stale save from her that never saw it gone doesn't bring it back, and one that
    # took off what she'd read takes only that.
    assert (await change(fam, child, fam.ho, remove=[three])).status_code == 200
    stale = await fam.c.patch(API + "/profile", headers=fam.h, json={"today_photos_by_child": {child: [three, two]}})
    assert stale.status_code == 200, stale.text
    assert await listed(fam, child, fam.ho) == [two]
    # A Just me photo from an older build is left out quietly: it has no way to say why.
    assert (await fam.c.patch(API + "/profile", headers=fam.h, json={"today_photos_by_child": {child: [mine, two]}})).status_code == 200
    assert await listed(fam, child, fam.ho) == [two]
    # The whole list from builds before #1021 adds, and clears only what it had read.
    assert (await change(fam, child, fam.ho, add=[one])).status_code == 200
    whole = await fam.c.patch(API + "/profile", headers=fam.h, json={"today_photos": []})
    assert whole.status_code == 200, whole.text
    assert await listed(fam, child, fam.ho) == [one]
    # A baby the list doesn't know is left alone, and so is everything when she's on an older build of a full Today.
    assert (await fam.c.patch(API + "/profile", headers=fam.h, json={"today_photos_by_child": {"leo": ["x"]}})).status_code == 200
    assert await listed(fam, child, fam.ho) == [one]


async def test_the_first_read_keeps_picks_saved_with_a_capital_baby_id(fam):
    """A profile save before 073 kept the baby's id as sent: one in capitals still joins the merge, and a later exit drops it."""
    child = await baby(fam)
    photo, _ = await moment(fam, child)
    async with fam.api.sessions() as db:
        member = await db.get(BabyMembership, "owner")
        member.profile = {**member.profile, "today_photos": [{"id": photo, "child": str(child).upper()}]}
        await db.commit()
        await db.execute(text("UPDATE baby_children SET today_photos = '[]', today_revision = 0 WHERE id = :id"), {"id": child})
        await db.commit()
    assert await listed(fam, child, fam.ho) == [photo]
    # The first bootstrap from a build with shared Today keeps it, and stores it as the baby's list.
    boot = (await fam.c.post(API + "/bootstrap", headers=fam.h)).json()
    assert next(item for item in boot["children"] if item["id"] == child)["today_photos"] == [photo]
    assert await kept(fam, child) == ([photo], 1)
    assert without_space({"today_photos": [{"id": photo, "child": str(child).upper()}],
                          "today_seen": {str(child).upper(): [photo]}}, [child]) == {"today_photos": [], "today_seen": {}}


async def test_the_first_read_merges_both_parents_own_picks_newest_first(fam):
    """The one-time move from each person's own list: both parents' picks for the baby, newest first, none Just me."""
    child = await baby(fam)
    photos = [(await moment(fam, child))[0] for _ in range(13)]
    other_personal = (await fam.c.post(API + "/bootstrap", headers=fam.ho)).json()["personal_space_id"]
    hers, _ = await moment(fam, child, headers={**fam.ho, "X-Baby-Space": other_personal}, space=other_personal, actor="other")
    at = now()
    async with fam.api.sessions() as db:
        for age, photo in enumerate(photos):
            (await db.get(BabyAttachment, photo)).created_at = at - timedelta(minutes=age)
        # Two files added at the same moment are ordered by id, so every read merges them the same way: here the
        # other parent's list has them the other way round.
        low, high = sorted(photos[10:12])
        (await db.get(BabyAttachment, photos[11])).created_at = at - timedelta(minutes=10)
        for actor, picks in (("owner", photos[:7]), ("other", [hers, *photos[6:10], low, high, photos[12]])):
            member = await db.get(BabyMembership, actor)
            # One entry that doesn't read, or a setting that doesn't, never stops the rest.
            junk = [{"id": "../x", "child": child}, "photo"] if actor == "other" else []
            member.profile = {**member.profile, **({"timezone": "Not/AZone"} if actor == "other" else {}),
                              "today_photos": [*junk, *({"id": photo, "child": child} for photo in picks)]}
        await db.commit()
        await db.execute(text("UPDATE baby_children SET today_photos = '[]', today_revision = 0 WHERE id = :id"), {"id": child})
        await db.commit()
    expected = [*photos[:10], high, low, photos[12]]
    # Read before anyone opens a build with it: already merged, and nothing written yet.
    assert await listed(fam, child, fam.ho) == expected
    assert await kept(fam, child) == ([], 0)
    boot = (await fam.c.post(API + "/bootstrap", headers=fam.h)).json()
    mia = next(item for item in boot["children"] if item["id"] == child)
    assert (mia["today_photos"], mia["today_more"]) == (expected[:12], expected[12:])
    assert await kept(fam, child) == (expected, 1)
    # Kept once made: her own list no longer feeds it.
    async with fam.api.sessions() as db:
        member = await db.get(BabyMembership, "other")
        member.profile = {**member.profile, "today_photos": []}
        await db.commit()
    assert await listed(fam, child, fam.ho) == expected


async def test_moved_deleted_or_removed_photos_leave_today(fam):
    child = await baby(fam)
    entries = [await moment(fam, child) for _ in range(4)]
    photos = [photo for photo, _ in entries]
    assert (await change(fam, child, add=photos)).status_code == 200
    moved, deleted, removed = (entry for _, entry in entries[:3])
    assert (await fam.c.post(f"{API}/records/{moved['id']}/move", headers=fam.h,
                             json={"space_id": str(fam.personal), "revision": 1})).status_code == 200
    assert (await fam.c.delete(f"{API}/records/{deleted['id']}?revision=1", headers=fam.ho)).status_code == 204
    taken = await fam.c.patch(f"{API}/records/{removed['id']}", headers=fam.h,
                              json={"revision": 1, "data": {**removed["data"], "attachment_ids": []}})
    assert taken.status_code == 200, taken.text
    # Gone from both parents' Today at once, and no longer counted.
    assert await listed(fam, child, fam.h) == await listed(fam, child, fam.ho) == [photos[3]]
    # The next change keeps it that way, and the moved photo can't come back while it's Just me.
    again = await change(fam, child, fam.ho, add=[photos[0]])
    assert again.status_code == 422 and again.json()["detail"] == NOT_SHARED
    assert (await change(fam, child, fam.ho, remove=[photos[3]])).json()["today_photos"] == []
    assert (await kept(fam, child))[0] == []


async def test_a_baby_only_she_has_keeps_a_list_only_she_sees(fam):
    own = {**fam.h, "X-Baby-Space": str(fam.personal)}
    response = await fam.c.post(API + "/children", headers=own, json={"name": "Only hers"})
    assert response.status_code == 200, response.text
    child = response.json()["id"]
    photo, _ = await moment(fam, child, headers=own, space=fam.personal)
    added = await change(fam, child, own, add=[photo])
    assert added.status_code == 200 and added.json()["today_photos"] == [photo]
    assert child not in (await fam.c.get(API + "/children", headers=fam.ho)).text
    assert photo not in (await fam.c.post(API + "/bootstrap", headers=fam.ho)).text
    # A family photo can't go on it: only she sees this baby.
    family_photo, _ = await moment(fam, None)
    assert (await change(fam, child, own, add=[family_photo])).status_code == 422


async def test_a_moved_babys_conflict_answer_never_carries_the_list(fam):
    """A save aimed at the space a baby has left gets 409 with the baby as it is now: without Today's photos."""
    child = await baby(fam)
    photo, _ = await moment(fam, child)
    assert (await change(fam, child, add=[photo])).status_code == 200
    caregiver = await invites.personal(fam.api, "caregiver")
    for headers in ({**fam.h, "X-Baby-Space": str(fam.personal)}, {**fam.hc, "X-Baby-Space": str(caregiver)}):
        stale = await fam.c.patch(f"{API}/children/{child}", headers=headers, json={"revision": 1, "name": "Mia Rose"})
        assert stale.status_code == 409 and stale.json()["code"] == "moved", stale.text
        assert stale.json()["record"]["id"] == child
        assert photo not in stale.text and "today_" not in stale.text


async def test_two_parents_adding_across_the_legacy_limit(fam):
    child = await baby(fam)
    photos = [(await moment(fam, child))[0] for _ in range(14)]
    assert (await change(fam, child, add=photos[:10])).status_code == 200
    first, second = await asyncio.gather(change(fam, child, add=photos[10:12]), change(fam, child, fam.ho, add=photos[12:14]))
    assert first.status_code == second.status_code == 200
    result = await listed(fam, child, fam.h)
    assert result in [photos[10:] + photos[:10], photos[12:] + photos[10:12] + photos[:10]]
    assert result == await listed(fam, child, fam.ho)
    assert await kept(fam, child) == (result, 3)



async def restore(fam, entry):
    """Recently Deleted (#1074) brings the entry and its photos back."""
    items = (await fam.c.get(API + "/trash", headers={"X-Test-Owner": "owner", "X-Baby-Client": "3"})).json()["items"]
    item = next(one for one in items if one["record_id"] == entry["id"])
    restored = await fam.c.post(f"{API}/trash/{item['id']}/restore", headers=fam.h)
    assert restored.status_code == 200, restored.text
    return restored.json()["record"]


@pytest.mark.parametrize("baby_api", [73], indirect=True)
async def test_a_photo_restored_before_the_next_change_comes_back_and_after_it_doesnt(fam):
    child = await baby(fam)
    (first, entry), (second, _), (third, _) = [await moment(fam, child) for _ in range(3)]
    assert (await change(fam, child, add=[first, second])).status_code == 200
    assert (await fam.c.delete(f"{API}/records/{entry['id']}?revision=1", headers=fam.h)).status_code == 204
    assert await listed(fam, child, fam.ho) == [second]
    stored = await kept(fam, child)
    refresh = await change(fam, child, fam.ho, add=[], remove=[])
    assert refresh.status_code == 200
    assert refresh.json()["today_photos"] == [second]
    assert refresh.json()["today_revision"] == stored[1]
    assert await kept(fam, child) == stored
    # Brought back before anyone changed the list: it's in its place again.
    entry = await restore(fam, entry)
    assert await listed(fam, child, fam.ho) == [first, second]
    # Deleted again, and this time a change stores the list without it first: brought back after that, it stays off.
    assert (await fam.c.delete(f"{API}/records/{entry['id']}?revision={entry['revision']}", headers=fam.h)).status_code == 204
    assert (await change(fam, child, fam.ho, add=[third])).json()["today_photos"] == [third, second]
    await restore(fam, entry)
    assert await listed(fam, child, fam.h) == [third, second]
    assert (await kept(fam, child))[0] == [third, second]


async def test_a_parent_who_leaves_keeps_no_copy_and_exports_none(fam):
    """Her old-build copy of a family baby's Today goes when she leaves, and her export reads Today as bootstrap does."""
    child = await baby(fam)
    photo, _ = await moment(fam, child)
    assert (await change(fam, child, add=[photo])).status_code == 200
    assert (await fam.c.post(API + "/bootstrap", headers=fam.ho)).status_code == 200
    assert await copy(fam, "other") == [photo]
    assert (await fam.c.delete(f"{API}/family/{fam.family}/members/other", headers=fam.h)).status_code == 200
    async with fam.api.sessions() as db:
        profile = (await db.get(BabyMembership, "other")).profile
    assert profile["today_photos"] == [] and child not in json.dumps(profile.get("today_seen", {}))
    # Even a copy left from before this change isn't in her export: it lists only what she can read now.
    async with fam.api.sessions() as db:
        member = await db.get(BabyMembership, "other")
        member.profile = {**member.profile, "today_photos": [{"id": photo, "child": child}]}
        await db.commit()
    own = str(await invites.personal(fam.api, "other"))
    for client in ("3", "2"):
        export = await fam.c.get(API + "/export", headers={"X-Test-Owner": "other", "X-Baby-Client": client,
                                                           **({"X-Baby-Space": own} if client == "3" else {})})
        assert export.status_code == 200, export.text
        assert photo not in export.text and export.json()["profile"]["today_photos"] == []


async def test_an_older_client_never_rewrites_her_copy_or_the_list(fam):
    """Below client 3 a phone sees only her own space: its bootstrap or save can't wipe her copy of the family's lists."""
    child = await baby(fam)
    photo, _ = await moment(fam, child)
    assert (await change(fam, child, add=[photo])).status_code == 200
    assert (await fam.c.post(API + "/bootstrap", headers=fam.h)).status_code == 200
    older = {"X-Test-Owner": "owner", "X-Baby-Client": "2", "X-Baby-Generation": "1"}
    assert (await fam.c.post(API + "/bootstrap", headers={"X-Test-Owner": "owner", "X-Baby-Client": "2"})).status_code == 200
    assert await copy(fam) == [photo]
    saved = await fam.c.patch(API + "/profile", headers=older, json={"today_photos_by_child": {child: []}})
    assert saved.status_code == 200, saved.text
    assert await copy(fam) == [photo] and await listed(fam, child, fam.ho) == [photo]
    saved = await fam.c.patch(API + "/profile", headers=older, json={"today_photos": []})
    assert saved.status_code == 200, saved.text
    assert await copy(fam) == [photo] and await listed(fam, child, fam.ho) == [photo]


async def test_her_copy_changes_only_when_a_phone_reads_or_saves_the_list(fam):
    """Another screen's save doesn't stand in for a read, so an older build's next save is still merged against what it
    showed, and doesn't take off what the other parent added since."""
    child = await baby(fam)
    one, two, three = [(await moment(fam, child))[0] for _ in range(3)]
    assert (await change(fam, child, add=[one, two])).status_code == 200
    assert (await fam.c.post(API + "/bootstrap", headers=fam.h)).status_code == 200
    assert (await change(fam, child, fam.ho, add=[three])).status_code == 200
    named = await fam.c.patch(API + "/profile", headers=fam.h, json={"display_name": "Kami"})
    assert named.status_code == 200 and [photo["id"] for photo in named.json()["today_photos"]] == [one, two]
    assert await copy(fam) == [one, two]
    # Her older build takes `two` off what it showed; the other parent's `three` stays.
    saved = await fam.c.patch(API + "/profile", headers=fam.h, json={"today_photos_by_child": {child: [one]}})
    assert saved.status_code == 200, saved.text
    assert await listed(fam, child, fam.ho) == [three, one]
    assert await copy(fam) == [three, one]


async def test_her_second_older_phone_cant_put_back_what_came_off(fam):
    """Two of her phones on builds 61 to 76: one read the list before the other parent took a photo off, the other after.
    The first one's save doesn't put it back."""
    child = await baby(fam)
    one, two, three = [(await moment(fam, child))[0] for _ in range(3)]
    assert (await change(fam, child, add=[one, two])).status_code == 200
    assert (await fam.c.post(API + "/bootstrap", headers=fam.h)).status_code == 200
    assert (await change(fam, child, fam.ho, remove=[one])).status_code == 200
    # Her second phone opens, reading the list without it.
    assert (await fam.c.post(API + "/bootstrap", headers=fam.h)).status_code == 200
    assert await copy(fam) == [two]
    # Her first phone still shows `one`, and adds `three`.
    saved = await fam.c.patch(API + "/profile", headers=fam.h, json={"today_photos_by_child": {child: [three, one, two]}})
    assert saved.status_code == 200, saved.text
    assert await listed(fam, child, fam.ho) == [three, two]


async def test_create_family_keeps_only_the_photos_that_go_with_the_baby(privacy_api):
    """A baby's list from before the family, with the ids its photos have after Create family. One that stayed Just me
    is dropped, so it can't come back if that entry is shared later."""
    api = privacy_api
    api.settings.baby_family_enabled = api.settings.baby_invites_enabled = api.settings.baby_new_kinds_enabled = True
    await importlib.import_module("migrations.058_contract_baby_spaces").run_migration(
        configured=api.settings, migration_engine=api.engine)
    assert (await api.client.post(API + "/bootstrap", headers={"X-Test-Owner": "owner"})).status_code == 200
    personal = await invites.personal(api, "owner")
    own = {"X-Test-Owner": "owner", "X-Baby-Client": "3", "X-Baby-Space": str(personal), "X-Baby-Generation": "1"}
    child = (await api.client.post(API + "/children", headers=own, json={"name": "Mia"})).json()["id"]
    going, staying, both = [await recheck.upload(api, personal) for _ in range(3)]
    for photos, data in (([going, both], {"moment": True}), ([staying, both], {"moment": True, "just_me": True})):
        saved = await api.client.post(API + "/records", headers=own, json=shared.payload(
            "journal", title="Walk", child_id=child, data={**data, "attachment_ids": photos}))
        assert saved.status_code == 200, saved.text
    added = await api.client.post(f"{API}/children/{child}/today-photos", headers=own, json={"add": [going, staying, both]})
    assert added.status_code == 200 and added.json()["today_photos"] == [going, staying, both], added.text
    await invites.create(api, personal)
    async with api.engine.connect() as connection:
        row = (await connection.execute(text("SELECT space_id, today_photos, today_revision FROM baby_children WHERE id = :id"),
                                        {"id": child})).one()
        files = dict((await connection.execute(text("SELECT id::text, space_id FROM baby_attachments"))).all())
    copied = next(identifier for identifier, space in files.items() if identifier not in (going, staying, both))
    assert row.space_id != personal and files[going] == files[copied] == row.space_id and files[staying] == personal
    assert row.today_photos == [going, copied] and row.today_revision == 2


async def test_only_an_image_on_an_entry_for_that_baby_or_no_baby_qualifies(fam):
    child = await baby(fam)
    leo = (await fam.c.post(API + "/children", headers=fam.h, json={"name": "Leo"})).json()["id"]
    hers, _ = await moment(fam, child)
    unassigned, _ = await moment(fam, None)
    his, _ = await moment(fam, leo)
    paper, _ = await moment(fam, child)
    async with fam.api.sessions() as db:
        (await db.get(BabyAttachment, paper)).mime_type = "application/pdf"
        await db.commit()
    for refused in ([his], [paper]):
        response = await change(fam, child, add=refused)
        assert response.status_code == 422 and response.json()["detail"] == NOT_SHARED, response.text
    # A photo on an entry for no baby is the one baby's when there's one (the app's `takesUnassigned`).
    assert (await change(fam, child, add=[unassigned, hers])).json()["today_photos"] == [unassigned, hers]
    assert (await change(fam, leo, add=[his])).json()["today_photos"] == [his]


async def test_a_null_list_from_an_older_build_is_refused_and_never_clears_today(fam):
    """Profile has always refused `today_photos: null`. Read as an empty whole list, it would clear what she'd read."""
    child = await baby(fam)
    photo, _ = await moment(fam, child)
    assert (await change(fam, child, add=[photo])).status_code == 200
    assert (await fam.c.post(API + "/bootstrap", headers=fam.h)).status_code == 200
    refused = await fam.c.patch(API + "/profile", headers=fam.h, json={"today_photos": None})
    assert refused.status_code == 422, refused.text
    assert await listed(fam, child, fam.ho) == [photo] and await copy(fam) == [photo]


async def test_a_long_history_never_lets_a_stale_phone_put_back_an_old_photo(fam):
    """CodeRabbit on #1079: `today_seen` keeps every photo still saved, however many came after, so a phone that read
    the list long ago still can't put back one the other parent took off. Only a file that's gone for good is let go."""
    child = await baby(fam)
    old, kept_one = [(await moment(fam, child))[0] for _ in range(2)]
    assert (await change(fam, child, add=[kept_one, old])).status_code == 200
    assert (await fam.c.post(API + "/bootstrap", headers=fam.h)).status_code == 200
    assert (await change(fam, child, fam.ho, remove=[old])).status_code == 200
    # Forty more since, newer than `old`, and one of them a file that's gone.
    async with fam.api.sessions() as db:
        member = await db.get(BabyMembership, "owner")
        later = [str(uuid4()) for _ in range(40)]
        # Her other phone has read the list since `old` came off.
        member.profile = {**member.profile, "today_photos": [{"id": kept_one, "child": child}],
                          "today_seen": {child: [*later, kept_one, old]}}
        await db.commit()
    assert (await fam.c.post(API + "/bootstrap", headers=fam.h)).status_code == 200
    async with fam.api.sessions() as db:
        assert (await db.get(BabyMembership, "owner")).profile["today_seen"] == {child: [kept_one, old]}
    stale = await fam.c.patch(API + "/profile", headers=fam.h, json={"today_photos_by_child": {child: [kept_one, old]}})
    assert stale.status_code == 200, stale.text
    assert await listed(fam, child, fam.ho) == [kept_one]


async def test_an_older_build_may_spell_a_baby_in_capitals(fam):
    """CodeRabbit on #1079: a baby's id in capitals is the same baby, and two spellings of it are one, in the order sent."""
    child = await baby(fam)
    one, two, three = [(await moment(fam, child))[0] for _ in range(3)]
    assert (await fam.c.post(API + "/bootstrap", headers=fam.h)).status_code == 200
    saved = await fam.c.patch(API + "/profile", headers=fam.h, json={"today_photos_by_child": {child.upper(): [one, two]}})
    assert saved.status_code == 200, saved.text
    assert await listed(fam, child, fam.ho) == [one, two]
    both = await fam.c.patch(API + "/profile", headers=fam.h, json={"today_photos_by_child": {child.upper(): [three], child: [one, two]}})
    assert both.status_code == 200, both.text
    assert await listed(fam, child, fam.ho) == [three, one, two]
    whole = await fam.c.patch(API + "/profile", headers=fam.h, json={"today_photos": [{"id": two, "child": child.upper()}]})
    assert whole.status_code == 200, whole.text
    assert await listed(fam, child, fam.ho) == [two]


async def test_conflicting_today_change_is_rejected_before_writing(fam):
    child = await baby(fam)
    a, b = [(await moment(fam, child))[0] for _ in range(2)]
    assert (await change(fam, child, add=[a, b], remove=[a], after=b)).status_code == 422
    assert await listed(fam, child, fam.ho) == []


async def test_resume_after_a_previous_pick_without_restoring_a_removed_photo(fam):
    child = await baby(fam)
    a, b, c, d = [(await moment(fam, child))[0] for _ in range(4)]
    assert (await change(fam, child, add=[a, b])).status_code == 200
    assert (await change(fam, child, add=[c], after=a)).status_code == 200
    assert await listed(fam, child, fam.ho) == [a, c, b]
    assert (await change(fam, child, fam.ho, remove=[c])).status_code == 200
    assert (await change(fam, child, add=[d], after=c)).status_code == 200
    assert await listed(fam, child, fam.ho) == [a, b, d]


async def test_resume_between_parts_after_other_parent_removes_first(fam):
    child = await baby(fam)
    a, b, c = [(await moment(fam, child))[0] for _ in range(3)]
    assert (await change(fam, child, add=[a, c])).status_code == 200
    assert (await change(fam, child, fam.ho, remove=[a])).status_code == 200
    assert (await change(fam, child, add=[b], after=a, before=c)).status_code == 200
    assert await listed(fam, child, fam.ho) == [b, c]


async def test_more_than_twelve_keep_her_order_and_older_builds_see_only_twelve(fam):
    """103 on one baby's Today, in the order she chose them. A build before 32+ reads the first 12 where it always did, so
    what it takes off is only ever one it showed, and the rest stay."""
    child = await baby(fam)
    # Two parents contribute to the shared rotation, within each daily upload allowance.
    photos = [(await moment(fam, child))[0] for _ in range(53)]
    photos.extend([(await moment(fam, child, fam.ho, actor="other"))[0] for _ in range(50)])
    chosen = photos[::-1]
    assert (await change(fam, child, add=chosen[100:])).status_code == 200
    added = await change(fam, child, add=chosen[:100])
    assert added.status_code == 200, added.text
    assert added.json()["today_photos"] == chosen[:12] and added.json()["today_more"] == chosen[12:]
    assert await listed(fam, child, fam.ho) == chosen and (await kept(fam, child))[0] == chosen
    # Builds 61 to 76 read 12 as hers; after overflow, omissions are ambiguous.
    assert [photo["id"] for photo in (await fam.c.post(API + "/bootstrap", headers=fam.h)).json()["profile"]["today_photos"]] == chosen[:12]
    older = await fam.c.patch(API + "/profile", headers=fam.h, json={"today_photos_by_child": {child: chosen[1:12]}})
    assert older.status_code == 409 and "Update Håfa Baby" in older.text
    assert await listed(fam, child, fam.ho) == chosen
    # A build of 77 on takes one off by name, and nothing past what it showed moves.
    assert (await change(fam, child, fam.ho, remove=[chosen[5]])).status_code == 200
    assert await listed(fam, child, fam.h) == [i for i in chosen if i != chosen[5]]


async def test_legacy_save_checks_live_overflow_before_next_mirror(fam):
    child = await baby(fam)
    assert not (await fam.c.post(API + "/bootstrap", headers=fam.h)).json()["profile"]["today_photos"]
    ids = [(await moment(fam, child))[0] for _ in range(14)]
    assert (await change(fam, child, add=ids[2:])).status_code == 200
    assert len((await fam.c.post(API + "/bootstrap", headers=fam.h)).json()["profile"]["today_photos"]) == 12
    assert (await change(fam, child, fam.ho, add=ids[1:2])).status_code == 200
    assert (await fam.c.get(API + "/bootstrap", headers=fam.h)).status_code == 200
    stale = await fam.c.patch(API + "/profile", headers=fam.h, json={"today_photos_by_child": {child: ids[:1]}})
    assert stale.status_code == 409
    assert await listed(fam, child, fam.ho) == ids[1:]


async def test_legacy_save_after_overflow_between_two_mirrors(fam):
    child = await baby(fam)
    ids = [(await moment(fam, child))[0] for _ in range(13)]
    assert (await change(fam, child, add=ids[:12])).status_code == 200
    assert (await fam.c.post(API + "/bootstrap", headers=fam.h)).status_code == 200
    assert (await change(fam, child, fam.ho, add=ids[12:])).status_code == 200
    assert (await change(fam, child, fam.ho, remove=ids[:1])).status_code == 200
    assert (await fam.c.post(API + "/bootstrap", headers=fam.h)).status_code == 200
    stale = ids[:2] + ids[3:12]
    saved = await fam.c.patch(API + "/profile", headers=fam.h, json={"today_photos_by_child": {child: stale}})
    assert saved.status_code == 409
    assert await listed(fam, child, fam.ho) == [ids[12], *ids[1:12]]


async def test_legacy_removal_after_another_parent_adds_a_second_photo(fam):
    child = await baby(fam)
    a, b = [(await moment(fam, child))[0] for _ in range(2)]
    assert (await change(fam, child, add=[a])).status_code == 200
    assert (await fam.c.post(API + "/bootstrap", headers=fam.h)).status_code == 200
    assert (await change(fam, child, fam.ho, add=[b])).status_code == 200
    assert (await fam.c.post(API + "/bootstrap", headers=fam.h)).status_code == 200
    saved = await fam.c.patch(API + "/profile", headers=fam.h, json={"today_photos_by_child": {child: [a]}})
    assert saved.status_code == 200
    assert await listed(fam, child, fam.ho) == [a]


async def test_small_mirrors_before_and_after_temporary_overflow(fam):
    child = await baby(fam)
    ids = [(await moment(fam, child))[0] for _ in range(14)]
    assert (await change(fam, child, add=ids[:1])).status_code == 200
    assert (await fam.c.post(API + "/bootstrap", headers=fam.h)).status_code == 200
    assert (await change(fam, child, fam.ho, add=ids[1:13])).status_code == 200
    assert (await change(fam, child, fam.ho, remove=ids[2:13])).status_code == 200
    assert (await fam.c.post(API + "/bootstrap", headers=fam.h)).status_code == 200
    stale = {child: [ids[-1], ids[0]]}
    saved = await fam.c.patch(API + "/profile", headers=fam.h, json={"today_photos_by_child": stale})
    assert saved.status_code == 409
    assert await listed(fam, child, fam.ho) == [ids[1], ids[0]]


async def test_legacy_empty_window_cannot_clear_another_phones_choices(fam):
    child = await baby(fam)
    assert not (await fam.c.post(API + "/bootstrap", headers=fam.h)).json()["profile"]["today_photos"]
    ids = [(await moment(fam, child))[0] for _ in range(14)]
    assert (await change(fam, child, add=ids[1:])).status_code == 200
    assert (await fam.c.post(API + "/bootstrap", headers=fam.h)).status_code == 200
    saved = await fam.c.patch(API + "/profile", headers=fam.h, json={"today_photos_by_child": {child: ids[:1]}})
    assert saved.status_code == 409
    assert await listed(fam, child, fam.ho) == ids[1:]


async def test_legacy_omission_cannot_remove_a_photo_only_another_phone_saw(fam):
    child = await baby(fam)
    ids = [(await moment(fam, child))[0] for _ in range(13)]
    assert (await change(fam, child, add=ids)).status_code == 200
    for start in (0, 1):
        profile = (await fam.c.post(API + "/bootstrap", headers=fam.h)).json()["profile"]
        assert "today_legacy_overflow" not in profile
        assert [one["id"] for one in profile["today_photos"]] == ids[start:start + 12]
        if not start:
            assert (await change(fam, child, fam.ho, remove=ids[:1])).status_code == 200
    stale = [ids[0], *ids[2:12]]
    saved = await fam.c.patch(API + "/profile", headers=fam.h, json={"today_photos_by_child": {child: stale}})
    assert saved.status_code == 409
    assert await listed(fam, child, fam.ho) == ids[1:]
    assert without_space({"today_legacy_overflow": {child: True}}, [child]) == {"today_legacy_overflow": {}}


async def test_one_change_takes_up_to_the_limit_and_no_more(fam):
    child = await baby(fam)
    ids = [str(uuid4()) for _ in range(101)]
    assert (await change(fam, child, add=ids)).status_code == 422
    assert (await change(fam, child, remove=ids)).status_code == 422
    # A hundred unknown ids are a valid request: none of them is a photo she can show, so none goes on.
    assert (await change(fam, child, add=ids[:100])).status_code == 422
    assert await listed(fam, child, fam.h) == []


async def test_next_surviving_batch_photo_keeps_newer_parent_addition_first(fam):
    child = await baby(fam)
    a, b, c, x = [(await moment(fam, child))[0] for _ in range(4)]
    assert (await change(fam, child, add=[b, c])).status_code == 200
    assert (await change(fam, child, fam.ho, add=[x], remove=[b])).status_code == 200
    assert (await change(fam, child, add=[a], before=b, before_fallback=[c])).status_code == 200
    assert await listed(fam, child, fam.ho) == [x, a, c]


async def test_lost_batch_reply_after_coparent_removes_one_photo(fam):
    child = await baby(fam)
    a, b, c, x = [(await moment(fam, child))[0] for _ in range(4)]
    assert (await change(fam, child, add=[b, c], automatic=[b, c])).status_code == 200
    assert (await change(fam, child, fam.ho, add=[x], remove=[b])).status_code == 200
    # Retry may regroup the photos. The first tail photo was already accepted.
    assert (await change(fam, child, add=[a, b], automatic=[a, b], before=c)).status_code == 200
    assert await listed(fam, child, fam.ho) == [x, a, c]
    assert (await change(fam, child, add=[b], automatic=[b])).status_code == 200
    assert await listed(fam, child, fam.h) == [x, a, c]
    assert (await change(fam, child, add=[b])).status_code == 200
    assert await listed(fam, child, fam.ho) == [b, x, a, c]
    assert (await change(fam, child, add=[], automatic=[a])).status_code == 422
    assert "today_auto_added" not in (await fam.c.get(API + "/bootstrap", headers=fam.h)).text
