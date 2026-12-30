"""Bottle good for (Dec 19): the usual bottle size rides with the baby, and a formula feed can say how much was made or
which bottle it came from. Older builds can't lose either, and totals still count what she drank."""
import json
from datetime import UTC, date, datetime
from importlib import import_module
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from pydantic import ValidationError

from app.domains.baby.ask_care import feed_details
from app.domains.baby.chat import excerpt_for
from app.domains.baby.models import BabyChild, BabyMembership, BabyRecord, BabySpaceMember
from app.domains.baby.schemas import RecordCreate
from app.domains.baby.stats import calendar_range, rolling_24h, summarize
from tests import test_baby_access as foundation
from tests import test_baby_child_details as details
from tests import test_baby_family_records as records
from tests import test_baby_integration as shared
from tests import test_baby_stats as stats

baby_api, family = shared.baby_api, foundation.family
needs_database = pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
API, CHILDREN = "/api/v1/baby", details.CHILDREN
MADE = {"amount": 60, "unit": "ml"}


def feed(**data):
    return RecordCreate.model_validate({"kind": "feeding", "title": "Feed", "occurred_at": "2026-12-19T08:00:00+10:00",
                                        "data": {"method": "bottle", "amount": 35, "unit": "ml", "contents": "formula", **data}}).data


def test_a_new_formula_bottle_keeps_what_was_made_and_a_leftover_feed_its_bottle():
    assert feed(made=MADE)["made"] == MADE
    assert feed(made={"amount": 2, "unit": "oz"})["made"] == {"amount": 2, "unit": "oz"}
    source = str(uuid4())
    assert feed(from_bottle=source)["from_bottle"] == source
    # Unset, neither is on the wire, so a create from before this hashes as it did.
    plain = feed()
    assert "made" not in plain and "from_bottle" not in plain


@pytest.mark.parametrize("bad", [
    {"made": {"amount": 0, "unit": "ml"}}, {"made": {"amount": 60}}, {"made": {"amount": 60, "unit": "cup"}},
    {"made": {"amount": 60, "unit": "ml", "scoops": 1}}, {"made": 60}, {"made": {"amount": 10001, "unit": "ml"}},
    {"from_bottle": "not-an-id"}, {"made": MADE, "from_bottle": str(uuid4())},
    # A real bottle's size, as a number: no switch or typed text, and no more than a litre (34 oz).
    {"made": {"amount": True, "unit": "ml"}}, {"made": {"amount": "60", "unit": "ml"}},
    {"made": {"amount": 1001, "unit": "ml"}}, {"made": {"amount": 34.5, "unit": "oz"}},
])
def test_a_bottle_that_cant_be_read_is_refused(bad):
    with pytest.raises(ValidationError):
        feed(**bad)


def test_the_biggest_bottle_is_a_litre_or_34_oz_and_a_feed_can_still_say_more_than_was_made():
    assert feed(made={"amount": 1000, "unit": "ml"})["made"] == {"amount": 1000, "unit": "ml"}
    assert feed(made={"amount": 34, "unit": "oz"})["made"] == {"amount": 34, "unit": "oz"}
    # Older builds can log more than was made, or in the other unit: what's left reads as none, never a refusal.
    assert feed(amount=90, made=MADE)["amount"] == 90
    assert feed(amount=2, unit="oz", made=MADE)["made"] == MADE


def test_ask_reads_what_she_drank_never_what_was_made_or_which_bottle():
    for data in ({"made": MADE}, {"from_bottle": str(uuid4())}):
        row = SimpleNamespace(kind="feeding", title="Feed", body="", data=feed(**data))
        excerpt = excerpt_for(row, [])
        assert '"amount": 35' in excerpt and "made" not in excerpt and "from_bottle" not in excerpt
        assert "60" not in excerpt and json.dumps(data.get("from_bottle", "none")) not in excerpt


@pytest.mark.parametrize("change", [{"contents": "breast_milk"}, {"contents": None}, {"method": "breast", "amount": None, "unit": None}])
def test_only_a_formula_bottle_keeps_them(change):
    for extra in ({"made": MADE}, {"from_bottle": str(uuid4())}):
        data = feed(**extra, **change)
        assert "made" not in data and "from_bottle" not in data


def test_one_bottle_finished_over_two_feeds_is_one_bottle_and_two_feeds():
    first, second = uuid4(), uuid4()

    def at(day, hour, minute=0, **data):
        return stats.row("feeding", stats.guam(11, day, hour, minute), **{
            "method": "bottle", "amount": 20, "unit": "ml", "contents": "formula", **data})

    def counts(*rows):
        found = summarize(rows, stats_days(3, 4), stats.GUAM)["feeding"]
        return found["count"], found["bottles"], found["bottle_contents"]["formula"]["bottles"], found["bottle_ml"]

    source, rest = at(4, 8, made=MADE), at(4, 9, 15, from_bottle=str(first))
    source.id = first
    assert counts(source, rest) == (2, 1, 1, 40)
    # Finished in three goes, long after its hour, it's still the one bottle. A new one is another.
    assert counts(source, rest, at(4, 11, from_bottle=str(first)), at(4, 12, made=MADE)) == (4, 2, 2, 80)
    # Its first feed can be on the day before the ones counted, or gone: what came from it is still from one bottle.
    assert counts(rest, at(4, 9, 40, from_bottle=str(first))) == (2, 1, 1, 40)
    assert counts(rest, at(4, 9, 40, from_bottle=str(second))) == (2, 2, 2, 40)
    # Breast milk and unmarked bottles have no link, whatever a malformed row holds, so each is its own.
    assert counts(at(4, 8, contents="breast_milk", from_bottle=str(first)), at(4, 9, contents=None), rest) == (3, 3, 1, 60)


def stats_days(first, last):
    return calendar_range("custom", date(2026, 11, first), date(2026, 11, last), stats.GUAM, stats.AT)


def test_totals_and_ask_count_what_she_drank_not_what_was_made():
    rows = [stats.row("feeding", stats.guam(11, 4, 18), method="bottle", amount=35, unit="ml", contents="formula", made=MADE),
            stats.row("feeding", stats.guam(11, 4, 18, 30), method="bottle", amount=25, unit="ml", contents="formula",
                      from_bottle=str(uuid4()))]
    feeding = summarize(rows, rolling_24h(stats.GUAM, stats.AT), stats.GUAM)["feeding"]
    assert feeding["bottle_count"] == 2 and feeding["bottle_ml"] == 60
    assert feeding["bottle_contents"]["formula"] == {"count": 2, "bottles": 2, "ml": 60, "oz": 0}
    drunk = {"method": "bottle", "amount": 35, "unit": "ml", "contents": "formula"}
    # What the bottle held and which bottle it was are named for what they are, apart from what she drank.
    assert feed_details(rows[0].data) == {**drunk, "bottle_made_with": {"amount": 60, "unit": "ml"}}
    assert feed_details(rows[1].data) == {**drunk, "amount": 25, "same_bottle_as": rows[1].data["from_bottle"]}
    assert feed_details({**drunk, "made": "malformed", "from_bottle": 5}) == drunk


@needs_database
async def test_older_edits_keep_a_bottles_made_and_link_and_a_change_of_milk_drops_them(baby_api):
    c = baby_api.client
    made = shared.payload("feeding", data={"method": "bottle", "amount": 35, "unit": "ml", "contents": "formula", "made": MADE})
    rest = shared.payload("feeding", data={"method": "bottle", "amount": 25, "unit": "ml", "contents": "formula", "from_bottle": made["id"]})
    for body in (made, rest):
        saved = await c.post(f"{API}/records", headers=shared.GEN, json=body)
        assert saved.status_code == 200, saved.text
        assert saved.json()["data"].items() >= body["data"].items()

    async def patched(body, revision, data, headers=shared.GEN):
        response = await c.patch(f"{API}/records/{body['id']}", headers=headers, json={"revision": revision, "data": data})
        assert response.status_code == 200, response.text
        async with baby_api.sessions() as db:
            assert (await db.get(BabyRecord, UUID(body["id"]))).data == response.json()["data"]
        return response.json()["data"]

    # A build from before this sends only what it knows: the amount she drank changes, the bottle stays.
    for headers in (shared.GEN, {**shared.GEN, "X-Baby-Client": "2"}):
        revision = 1 if headers is shared.GEN else 2
        assert (await patched(made, revision, {"method": "bottle", "amount": 40, "unit": "ml"}, headers))["made"] == MADE
        assert (await patched(rest, revision, {"method": "bottle", "amount": 20, "unit": "ml"}, headers))["from_bottle"] == made["id"]
    # Breast milk or nursing has no leftover to time.
    assert "made" not in await patched(made, 3, {"method": "bottle", "amount": 40, "unit": "ml", "contents": "breast_milk"})
    # Its leftover let go of it then (revision 4), keeping what she drank.
    assert "from_bottle" not in await patched(rest, 4, {"method": "breast", "side": "left"})


@needs_database
async def test_usual_bottle_is_kept_replaced_whole_checked_and_cleared(baby_api):
    c, h = baby_api.client, shared.GEN
    identifier = await details.born_with_details(baby_api, h, {"sex": "girl", "bottle": MADE})
    async with baby_api.sessions() as db:
        assert (await db.get(BabyChild, UUID(identifier))).details == {"sex": "girl", "bottle": MADE}
    # A build that doesn't know it, saving the rest of the profile, can't lose it.
    kept = await c.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": 1, "details": {"sex": "boy", "feeding": "bottle"}})
    assert kept.status_code == 200 and kept.json()["details"]["bottle"] == MADE
    changed = await c.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": 2, "details": {"bottle": {"amount": 2.5, "unit": "oz"}}})
    assert changed.status_code == 200 and changed.json()["details"]["bottle"] == {"amount": 2.5, "unit": "oz"}
    for bad in ({"amount": 0, "unit": "ml"}, {"amount": 60}, {"amount": 60, "unit": "cup"}, {"amount": 60, "unit": "ml", "x": 1}, "60 mL",
                {"amount": True, "unit": "oz"}, {"amount": "60", "unit": "ml"}, {"amount": 1001, "unit": "ml"}, {"amount": 35, "unit": "oz"}):
        refused = await c.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": 3, "details": {"bottle": bad}})
        assert refused.status_code == 422, bad
        assert refused.json()["detail"] == "Enter how much you make per bottle, in mL or oz"
    cleared = await c.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": 3, "details": {"bottle": None}})
    assert cleared.status_code == 200 and "bottle" not in cleared.json()["details"]


def bottle(child_id, **data):
    return shared.payload("feeding", child_id=child_id,
                          data={"method": "bottle", "amount": 35, "unit": "ml", "contents": "formula", **data})


async def saved(c, body, headers=shared.GEN, status=200):
    response = await c.post(f"{API}/records", headers=headers, json=body)
    assert response.status_code == status, response.text
    return response.json()


async def stored(api, identifier):
    async with api.sessions() as db:
        return await db.get(BabyRecord, UUID(str(identifier)))


async def deleted_without_unlinking(api, identifier):
    """As a bottle deleted before this, or by a path that leaves its leftovers' links."""
    async with api.sessions() as db:
        (await db.get(BabyRecord, UUID(str(identifier)))).deleted_at = datetime.now(UTC)
        await db.commit()


async def two_children(c, headers=shared.GEN):
    ids = []
    for name in ("Synthetic one", "Synthetic two"):
        made = await c.post(CHILDREN, headers=headers, json={"id": str(uuid4()), "name": name})
        assert made.status_code == 200, made.text
        ids.append(made.json()["id"])
    return ids


@needs_database
async def test_a_leftover_comes_only_from_a_live_formula_bottle_of_the_same_baby(baby_api):
    c = baby_api.client
    one, two = await two_children(c)
    source = await saved(c, bottle(one, made=MADE))
    leftover = await saved(c, bottle(one, from_bottle=source["id"]))
    refused = "Choose a formula bottle for the same baby"

    async def refuses(body, headers=shared.GEN):
        response = await c.post(f"{API}/records", headers=headers, json=body)
        assert response.status_code == 422, response.text
        assert response.json()["detail"] == refused

    await refuses(bottle(two, from_bottle=source["id"]))  # another baby's bottle
    await refuses(bottle(None, from_bottle=source["id"]))  # no baby at all
    await refuses(bottle(one, from_bottle=leftover["id"]))  # a leftover of a leftover
    await refuses(bottle(one, from_bottle=str(uuid4())))  # nothing there
    for other in (bottle(one, contents="breast_milk"), shared.payload("feeding", child_id=one, data={"method": "breast", "side": "left"}),
                  shared.payload("diaper", child_id=one, data={"type": "wet"})):
        await refuses(bottle(one, from_bottle=(await saved(c, other))["id"]))
    # Its own id, on the save that makes it.
    itself = bottle(one)
    await refuses({**itself, "data": {**itself["data"], "from_bottle": itself["id"]}})
    # Someone else's bottle, even with its id.
    others = {**shared.GEN, "X-Test-Owner": "other"}
    theirs = await c.post(CHILDREN, headers=others, json={"id": str(uuid4()), "name": "Theirs"})
    assert theirs.status_code == 200, theirs.text
    await refuses(bottle(one, from_bottle=(await saved(c, bottle(theirs.json()["id"], made=MADE), others))["id"]))
    # A bottle deleted since the other phone read it.
    gone = await saved(c, bottle(one, made=MADE))
    assert (await c.delete(f"{API}/records/{gone['id']}?revision=1", headers=shared.GEN)).status_code == 204
    await refuses(bottle(one, from_bottle=gone["id"]))

    # An edit that sets the link is checked the same way: here, to itself.
    plain = await saved(c, bottle(one))
    edited = await c.patch(f"{API}/records/{plain['id']}", headers=shared.GEN,
                           json={"revision": 1, "data": {**plain["data"], "from_bottle": plain["id"]}})
    assert edited.status_code == 422 and edited.json()["detail"] == refused
    edited = await c.patch(f"{API}/records/{plain['id']}", headers=shared.GEN,
                           json={"revision": 1, "data": {**plain["data"], "from_bottle": source["id"]}})
    assert edited.status_code == 200 and edited.json()["data"]["from_bottle"] == source["id"]

    # A link saved before its bottle went isn't checked again: this build sends it back, an older one leaves it out.
    await deleted_without_unlinking(baby_api, source["id"])
    for revision, data in ((1, leftover["data"]), (2, {"method": "bottle", "amount": 30, "unit": "ml"})):
        kept = await c.patch(f"{API}/records/{leftover['id']}", headers=shared.GEN, json={"revision": revision, "data": data})
        assert kept.status_code == 200, kept.text
        assert kept.json()["data"]["from_bottle"] == source["id"]


@needs_database
async def test_deleting_a_bottle_or_giving_it_to_another_baby_lets_go_of_its_leftovers(baby_api):
    c = baby_api.client
    one, two = await two_children(c)
    source = await saved(c, bottle(one, made=MADE))
    first = await saved(c, bottle(one, amount=10, from_bottle=source["id"]))
    second = await saved(c, bottle(one, amount=10, from_bottle=source["id"]))
    # A leftover logged on the wrong baby goes over without its link.
    moved = await c.patch(f"{API}/records/{first['id']}", headers=shared.GEN, json={"revision": 1, "child_id": two})
    assert moved.status_code == 200, moved.text
    assert "from_bottle" not in moved.json()["data"] and moved.json()["data"]["amount"] == 10
    # The bottle itself on the wrong baby: what this baby drank from it stays, unlinked.
    moved = await c.patch(f"{API}/records/{source['id']}", headers=shared.GEN, json={"revision": 1, "child_id": two})
    assert moved.status_code == 200 and moved.json()["data"]["made"] == MADE
    row = await stored(baby_api, second["id"])
    assert row.deleted_at is None and "from_bottle" not in row.data and row.data["amount"] == 10 and row.revision == 2

    # Deleting a bottle keeps every feed from it.
    source = await saved(c, bottle(one, made=MADE))
    rest = await saved(c, bottle(one, from_bottle=source["id"]))
    assert (await c.delete(f"{API}/records/{source['id']}?revision=1", headers=shared.GEN)).status_code == 204
    row = await stored(baby_api, rest["id"])
    assert row.deleted_at is None and "from_bottle" not in row.data and row.data["amount"] == 35


@needs_database
async def test_a_bottle_edited_out_of_being_a_formula_bottle_lets_go_of_its_leftovers(baby_api):
    c = baby_api.client
    one, _ = await two_children(c)
    for name, data in (("breast milk", {"method": "bottle", "amount": 35, "unit": "ml", "contents": "breast_milk"}),
                       ("nursing", {"method": "breast", "side": "left"})):
        change = name
        source = await saved(c, bottle(one, made=MADE))
        leftover = await saved(c, bottle(one, amount=20, from_bottle=source["id"]))
        edited = await c.patch(f"{API}/records/{source['id']}", headers=shared.GEN, json={"revision": 1, "data": data})
        assert edited.status_code == 200, (change, edited.text)
        row = await stored(baby_api, leftover["id"])
        assert row.deleted_at is None and "from_bottle" not in row.data and row.data["amount"] == 20, change
    # Found to be the rest of an earlier bottle, what came from it after was from that one too.
    earlier, source = await saved(c, bottle(one, made=MADE)), await saved(c, bottle(one, made=MADE))
    leftover = await saved(c, bottle(one, amount=20, from_bottle=source["id"]))
    edited = await c.patch(f"{API}/records/{source['id']}", headers=shared.GEN, json={"revision": 1, "data": {
        "method": "bottle", "amount": 35, "unit": "ml", "contents": "formula", "made": None, "from_bottle": earlier["id"]}})
    assert edited.status_code == 200 and "made" not in edited.json()["data"], edited.text
    for one_feed in (source, leftover):
        row = await stored(baby_api, one_feed["id"])
        assert row.data["from_bottle"] == earlier["id"] and row.revision == 2
    # An edit that keeps it a formula bottle (a new amount) keeps its leftovers linked.
    source = await saved(c, bottle(one, made=MADE))
    leftover = await saved(c, bottle(one, amount=20, from_bottle=source["id"]))
    edited = await c.patch(f"{API}/records/{source['id']}", headers=shared.GEN,
                           json={"revision": 1, "data": {**source["data"], "amount": 40}})
    assert edited.status_code == 200, edited.text
    assert (await stored(baby_api, leftover["id"])).data["from_bottle"] == source["id"]


@needs_database
async def test_create_family_keeps_a_leftovers_bottle_and_drops_one_that_is_gone(baby_api):
    baby_api.settings.baby_family_enabled = baby_api.settings.baby_invites_enabled = True
    await import_module("migrations.058_contract_baby_spaces").run_migration(
        configured=baby_api.settings, migration_engine=baby_api.engine)
    async with baby_api.sessions() as db:
        personal = (await db.get(BabyMembership, "owner")).personal_space_id
    c, h = baby_api.client, records.headers(personal, generation=1)
    one, _ = await two_children(c, h)
    source = await saved(c, bottle(one, made=MADE), h)
    kept = await saved(c, bottle(one, from_bottle=source["id"]), h)
    gone = await saved(c, bottle(one, made=MADE), h)
    dangling = await saved(c, bottle(one, from_bottle=gone["id"]), h)
    await deleted_without_unlinking(baby_api, gone["id"])
    made = await c.post("/api/v1/baby/family/invites", headers=h, json={"publish_shared": True, "disclosure_version": 1})
    assert made.status_code == 201, made.text
    assert (await stored(baby_api, kept["id"])).data["from_bottle"] == source["id"]
    row = await stored(baby_api, dangling["id"])
    assert str(row.space_id) == made.json()["space_id"] and "from_bottle" not in row.data


@needs_database
async def test_family_bottles_link_only_within_their_space(baby_api, family):
    c = baby_api.client
    async with baby_api.sessions() as db:
        personal = (await db.get(BabyMembership, "owner")).personal_space_id
    h, mine = records.headers(family), records.headers(personal, generation=1)
    (one, _), (own, _) = await two_children(c, h), await two_children(c, mine)
    source = await saved(c, bottle(one, made=MADE), h)
    # The other parent's phone takes from it.
    assert (await saved(c, bottle(one, from_bottle=source["id"]), records.headers(family, "other")))["data"]["from_bottle"] == source["id"]
    private = await saved(c, bottle(own, made=MADE), mine)
    response = await c.post(f"{API}/records", headers=h, json=bottle(one, from_bottle=private["id"]))
    assert response.status_code == 422 and response.json()["detail"] == "Choose a formula bottle for the same baby"


@needs_database
async def test_a_parent_sets_the_usual_bottle_and_a_caregiver_reads_it(baby_api, family):
    c = baby_api.client
    identifier = await details.born_with_details(baby_api, records.headers(family), {"sex": "girl"})
    changed = await c.patch(f"{CHILDREN}/{identifier}", headers=records.headers(family, "other"),
                            json={"revision": 1, "details": {"bottle": MADE}})
    assert changed.status_code == 200 and changed.json()["details"]["bottle"] == MADE
    async with baby_api.sessions() as db:
        (await db.get(BabySpaceMember, (family, "other"))).role = "caregiver"
        await db.commit()
    caregiver = records.headers(family, "other")
    listed = {row["id"]: row for row in (await c.get(CHILDREN, headers=caregiver)).json()["items"]}
    assert listed[identifier]["details"]["bottle"] == MADE
    refused = await c.patch(f"{CHILDREN}/{identifier}", headers=caregiver, json={"revision": 2, "details": {"bottle": None}})
    assert refused.status_code == 403
    async with baby_api.sessions() as db:
        assert (await db.get(BabyChild, UUID(identifier))).details["bottle"] == MADE


@needs_database
async def test_one_bottle_stays_one_when_its_first_feed_is_deleted_or_changed(baby_api):
    c = baby_api.client
    one, two = await two_children(c)

    async def three():
        source = await saved(c, {**bottle(one, made=MADE), "occurred_at": "2026-11-03T08:00:00+10:00"})
        later = [await saved(c, {**bottle(one, amount=10, from_bottle=source["id"]), "occurred_at": f"2026-11-03T{at}:00+10:00"})
                 for at in ("09:30", "08:40", "09:00")]
        return source, later

    async def deleted(source):
        assert (await c.delete(f"{API}/records/{source['id']}?revision=1", headers=shared.GEN)).status_code == 204

    async def edited(source, **change):
        response = await c.patch(f"{API}/records/{source['id']}", headers=shared.GEN, json={"revision": 1, **change})
        assert response.status_code == 200, response.text

    for change in (deleted, lambda row: edited(row, data={"method": "breast", "side": "left"}), lambda row: edited(row, child_id=two)):
        source, (last, first, middle) = await three()
        await change(source)
        first, middle, last = [await stored(baby_api, row["id"]) for row in (first, middle, last)]
        # The earliest feed left stands for the bottle. Nothing says how much was made, so it starts no hour.
        assert "from_bottle" not in first.data and "made" not in first.data and first.data["amount"] == 10
        assert middle.data["from_bottle"] == last.data["from_bottle"] == str(first.id)
        assert {row.revision for row in (first, middle, last)} == {2}


@needs_database
async def test_saying_a_new_bottle_or_an_earlier_one_replaces_the_other(baby_api):
    c = baby_api.client
    one, _ = await two_children(c)
    source, feed = await saved(c, bottle(one, made=MADE)), await saved(c, {**bottle(one, made=MADE), "occurred_at": "2026-11-05T12:40:00+10:00"})
    plain = {"method": "bottle", "amount": 20, "unit": "ml", "contents": "formula"}

    async def said(revision, **more):
        response = await c.patch(f"{API}/records/{feed['id']}", headers=shared.GEN, json={"revision": revision, "data": {**plain, **more}})
        assert response.status_code == 200, response.text
        return response.json()["data"]

    data = await said(1, from_bottle=source["id"])
    assert data["from_bottle"] == source["id"] and "made" not in data
    data = await said(2, made=MADE)
    assert data["made"] == MADE and "from_bottle" not in data
