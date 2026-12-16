"""#1207: a parent gives an older entry on no baby to one child, by an explicit edit of that same entry."""
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

from app.domains.baby.models import BabyMembership, BabyRecord, BabySpaceMember
from tests import test_baby_access as foundation
from tests import test_baby_family_records as records
from tests import test_baby_integration as shared

baby_api, family, pytestmark = foundation.baby_api, foundation.family, foundation.pytestmark
API = "/api/v1/baby"
DAY = "from=2026-10-20&to=2026-10-20"


async def add_child(c, space, name, birth_date):
    child = {"id": str(uuid4()), "name": name, "birth_date": birth_date}
    response = await c.post(f"{API}/children", headers=records.headers(space), json=child)
    assert response.status_code == 200, response.text
    return child["id"]


async def feeds(c, space, owner, child=None):
    query = f"{DAY}&child_id={child}" if child else DAY
    result = await c.get(f"{API}/care/summary?{query}", headers=records.headers(space, owner))
    assert result.status_code == 200, result.text
    return result.json()["feeding"]["count"]


async def test_both_parents_count_an_assigned_entry_once_for_the_chosen_child(baby_api, family):
    c = baby_api.client
    older = await add_child(c, family, "Synthetic Older", "2020-05-01")
    entry = shared.payload("feeding", title="Bottle", child_id=None, data={"method": "bottle", "amount": 3, "unit": "oz"})
    assert (await c.post(f"{API}/records", headers=records.headers(family), json=entry)).status_code == 200
    # Before a sibling, an older entry on no baby is nobody's: the only child's totals don't take it.
    for owner in ("owner", "other"):
        assert await feeds(c, family, owner, older) == 0 and await feeds(c, family, owner) == 1
    newborn = await add_child(c, family, "Synthetic Newborn", "2026-10-01")
    # Adding a sibling assigns nothing.
    assert (await c.get(f"{API}/records/{entry['id']}", headers=records.headers(family))).json()["child_id"] is None
    assigned = await c.patch(f"{API}/records/{entry['id']}", headers=records.headers(family, "other"),
                             json={"revision": 1, "child_id": newborn})
    assert assigned.status_code == 200, assigned.text
    body = assigned.json()
    assert body["id"] == entry["id"] and body["child_id"] == newborn and body["revision"] == 2
    assert body["space_id"] == str(family) and body["data"]["amount"] == 3 and body["title"] == "Bottle"
    # The other phone still holds revision 1 and chose the other child: it is refused, not applied on top.
    stale = await c.patch(f"{API}/records/{entry['id']}", headers=records.headers(family),
                          json={"revision": 1, "child_id": older})
    assert stale.status_code == 409
    for owner in ("owner", "other"):
        assert (await feeds(c, family, owner, newborn), await feeds(c, family, owner, older), await feeds(c, family, owner)) == (1, 0, 0)
        listed = (await c.get(f"{API}/records?child_id={newborn}", headers=records.headers(family, owner))).json()
        assert [row["id"] for row in listed["items"]] == [entry["id"]]
    async with baby_api.sessions() as db:
        assert (await db.get(BabyRecord, entry["id"])).space_id == family


async def test_a_just_me_entry_stays_private_and_cannot_take_a_family_child(baby_api, family):
    c = baby_api.client
    child = await add_child(c, family, "Synthetic Older", "2020-05-01")
    async with baby_api.sessions() as db:
        personal = (await db.get(BabyMembership, "owner")).personal_space_id
    mine = records.headers(personal, generation=1)
    entry = shared.payload("diaper", child_id=None, data={"type": "wet"})
    assert (await c.post(f"{API}/records", headers=mine, json=entry)).status_code == 200
    refused = await c.patch(f"{API}/records/{entry['id']}", headers=mine, json={"revision": 1, "child_id": child})
    # The family child isn't in this entry's space: the API says where that child is, and changes nothing.
    assert refused.status_code == 409 and refused.json()["code"] == "moved", refused.text
    # The other parent never sees it, and nothing was copied into the family.
    assert (await c.get(f"{API}/records/{entry['id']}", headers=records.headers(family, "other"))).status_code in (403, 404)
    async with baby_api.sessions() as db:
        row = await db.get(BabyRecord, entry["id"])
        assert (row.space_id, row.child_id, row.revision) == (personal, None, 1)
        assert await db.scalar(BabyRecord.__table__.select().with_only_columns(BabyRecord.id).where(
            BabyRecord.space_id == family, BabyRecord.kind == "diaper")) is None
    assert await feeds(c, family, "other", child) == 0


async def test_losing_access_refuses_the_assignment_and_its_link(baby_api, family):
    c = baby_api.client
    child = await add_child(c, family, "Synthetic Older", "2020-05-01")
    entry = shared.payload("sleep", child_id=None, data={})
    assert (await c.post(f"{API}/records", headers=records.headers(family), json=entry)).status_code == 200
    async with baby_api.sessions() as db:
        link = await db.get(BabySpaceMember, (family, "other"))
        link.status = "removed"
        await db.commit()
    h = records.headers(family, "other")
    assert (await c.patch(f"{API}/records/{entry['id']}", headers=h, json={"revision": 1, "child_id": child})).status_code == 403
    assert (await c.get(f"{API}/records/{entry['id']}", headers=h)).status_code == 403
    async with baby_api.sessions() as db:
        row = await db.get(BabyRecord, entry["id"])
        assert (row.child_id, row.revision) == (None, 1)


async def test_no_child_assigned_reads_past_newer_entries_in_spaces_it_holds(baby_api, family):
    """The phone keeps only recent entries; the list pages the server for older ones on no baby (#1207)."""
    c = baby_api.client
    child = await add_child(c, family, "Synthetic Older", "2020-05-01")
    older = shared.payload("sleep", child_id=None, occurred_at="2025-01-05T08:00:00+10:00", data={})
    photo = shared.payload("journal", child_id=None, occurred_at="2025-01-04T08:00:00+10:00", data={"moment": True, "attachment_ids": [str(uuid4())]})
    note = shared.payload("journal", child_id=None, occurred_at="2025-01-03T08:00:00+10:00", data={})
    async with baby_api.sessions() as db:
        start = datetime(2026, 11, 1, tzinfo=timezone.utc)
        # 210 newer entries already given a baby: more than a phone's cache holds.
        db.add_all([BabyRecord(id=uuid4(), app_user_id="owner", space_id=family, generation=7, kind="feeding", title="Bottle",
                               body="", child_id=UUID(child), occurred_at=start + timedelta(hours=index), data={},
                               creation_hash=f"{index:064d}") for index in range(210)])
        for entry in (older, photo, note):
            db.add(BabyRecord(id=UUID(entry["id"]), app_user_id="owner", space_id=family, generation=7, kind=entry["kind"], title="Synthetic",
                              body="", child_id=None, occurred_at=datetime.fromisoformat(entry["occurred_at"]), data=entry["data"],
                              creation_hash=entry["id"].replace("-", "").ljust(64, "0")))
        await db.commit()
    for owner in ("owner", "other"):
        page = await c.get(f"{API}/records?unassigned=true&limit=30", headers=records.headers(family, owner))
        assert page.status_code == 200, page.text
        body = page.json()
        # The first page already has them: the older log and the photo, not a plain note, not the 210 with a baby.
        assert [row["id"] for row in body["items"]] == [older["id"], photo["id"]] and body["has_more"] is False
    assert (await c.get(f"{API}/records?unassigned=true&child_id={child}", headers=records.headers(family))).status_code == 422
    # Once it's given a baby, it leaves the list; the other parent's next read agrees.
    assert (await c.patch(f"{API}/records/{older['id']}", headers=records.headers(family), json={"revision": 1, "child_id": child})).status_code == 200
    listed = (await c.get(f"{API}/records?unassigned=true", headers=records.headers(family, "other"))).json()
    assert [row["id"] for row in listed["items"]] == [photo["id"]]
    # Removed from the family: the list no longer reads its entries.
    async with baby_api.sessions() as db:
        (await db.get(BabySpaceMember, (family, "other"))).status = "removed"
        await db.commit()
    assert (await c.get(f"{API}/records?unassigned=true", headers=records.headers(family, "other"))).status_code == 403


async def test_queued_assignment_requires_parent_at_write_time(baby_api, family):
    c = baby_api.client
    child = await add_child(c, family, "Older", "2020-05-01")
    entry = shared.payload("sleep", child_id=None, data={})
    h = records.headers(family, "other")
    assert (await c.post(f"{API}/records", headers=h, json=entry)).status_code == 200
    async with baby_api.sessions() as db:
        member = await db.get(BabySpaceMember, (family, "other"))
        member.role = "caregiver"
        member.access_version += 1
        await db.commit()
    path = f"{API}/records/{entry['id']}"
    response = await c.patch(path, headers=h, json={"revision": 1, "child_id": child})
    assert response.status_code == 403, response.text
    assert (await c.get(path, headers=h)).json()["child_id"] is None
    assert (await c.patch(path, headers=h, json={"revision": 1, "body": "Nap"})).status_code == 200


async def test_unassigned_visit_papers_count_only_for_readers_who_can_open_them(baby_api, family):
    papers, plain = uuid4(), uuid4()
    async with baby_api.sessions() as db:
        member = await db.get(BabySpaceMember, (family, "other"))
        member.role = "caregiver"
        member.access_version += 1
        for key in (papers, plain):
            db.add(BabyRecord(id=key, app_user_id="owner", space_id=family, generation=7, kind="event",
                              title="Synthetic visit", body="", child_id=None, occurred_at=datetime.now(timezone.utc),
                              data={"category": "appointment", "attachment_ids": [str(uuid4())] if key == papers else []},
                              creation_hash=key.hex.ljust(64, "0")))
        await db.commit()
    for actor, expected in (("owner", [str(papers)]), ("other", [])):
        page = await baby_api.client.get(f"{API}/records?unassigned=true&kinds=event", headers=records.headers(family, actor))
        assert page.status_code == 200, page.text
        assert [item["id"] for item in page.json()["items"]] == expected
        assert not page.json()["has_more"]
