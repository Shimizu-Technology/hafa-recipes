"""Today's photos, one list per baby that both parents share (Leon, Dec 11). See app/domains/baby/today.py."""
import asyncio
import json
from datetime import timedelta

from app.domains.baby.lifecycle import now
from app.domains.baby.models import BabyAttachment, BabyChild, BabyMembership
from tests import test_baby_family_recheck as recheck
from tests import test_baby_integration as shared

baby_api, shared_privacy_api, privacy_api, fam, pytestmark = (recheck.baby_api, recheck.shared_privacy_api,
    recheck.privacy_api, recheck.fam, recheck.pytestmark)
API = recheck.API
NOT_SHARED = "Just me photos can’t go on Today. Share the moment with the family first"
TODAY_FULL = "Today shows up to 12 photos. Take one off in Photos for Today first"


async def baby(fam):
    response = await fam.c.post(API + "/children", headers=fam.h, json={"name": "Mia"})
    assert response.status_code == 200, response.text
    assert response.json()["today_photos"] == []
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
    items = (await fam.c.get(API + "/children", headers=headers)).json()["items"]
    return next(item for item in items if item["id"] == child)["today_photos"]


async def cursor(fam, headers):
    return (await fam.c.get(API + "/changes", headers=headers)).json()["cursor"]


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
    # Twelve to a baby, all or nothing.
    more = [(await moment(fam, child))[0] for _ in range(10)]
    full = await change(fam, child, fam.ho, add=more)
    assert full.status_code == 422 and full.json()["detail"] == TODAY_FULL
    assert await listed(fam, child, fam.h) == [photos[3], *photos[1:3]]
    assert (await change(fam, child, fam.ho, add=more[:9])).json()["today_photos"] == [*more[:9], photos[3], *photos[1:3]]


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
    assert [item["id"] for item in babies] == [child] and "today_photos" not in babies[0]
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


async def test_the_first_read_merges_both_parents_own_picks_newest_first(fam):
    """The one-time move from each person's own list: both parents' picks for the baby, newest twelve, none Just me."""
    child = await baby(fam)
    photos = [(await moment(fam, child))[0] for _ in range(13)]
    other_personal = (await fam.c.post(API + "/bootstrap", headers=fam.ho)).json()["personal_space_id"]
    hers, _ = await moment(fam, child, headers={**fam.ho, "X-Baby-Space": other_personal}, space=other_personal, actor="other")
    at = now()
    async with fam.api.sessions() as db:
        for age, photo in enumerate(photos):
            (await db.get(BabyAttachment, photo)).created_at = at - timedelta(minutes=age)
        for actor, picks in (("owner", photos[:7]), ("other", [hers, *photos[6:]])):
            member = await db.get(BabyMembership, actor)
            # One entry that doesn't read, or a setting that doesn't, never stops the rest.
            junk = [{"id": "../x", "child": child}, "photo"] if actor == "other" else []
            member.profile = {**member.profile, **({"timezone": "Not/AZone"} if actor == "other" else {}),
                              "today_photos": [*junk, *({"id": photo, "child": child} for photo in picks)]}
        row = await db.get(BabyChild, child)
        row.details = {key: value for key, value in row.details.items() if not key.startswith("today_")}
        await db.commit()
    # Read before anyone opens a build with it: already merged, and nothing written yet.
    assert await listed(fam, child, fam.ho) == photos[:12]
    async with fam.api.sessions() as db:
        assert "today_revision" not in (await db.get(BabyChild, child)).details
    boot = (await fam.c.post(API + "/bootstrap", headers=fam.h)).json()
    assert next(item for item in boot["children"] if item["id"] == child)["today_photos"] == photos[:12]
    async with fam.api.sessions() as db:
        details = (await db.get(BabyChild, child)).details
        assert details["today_photos"] == photos[:12] and details["today_revision"] == 1
    # Kept once made: her own list no longer feeds it.
    async with fam.api.sessions() as db:
        member = await db.get(BabyMembership, "other")
        member.profile = {**member.profile, "today_photos": []}
        await db.commit()
    assert await listed(fam, child, fam.ho) == photos[:12]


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
    async with fam.api.sessions() as db:
        assert (await db.get(BabyChild, child)).details["today_photos"] == []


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
