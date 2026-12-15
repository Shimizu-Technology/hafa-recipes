"""The widget's care routes (A2): the snapshot, logging a feed or diaper, and timer taps, all with a care token."""
from datetime import date, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import update

from app.domains.baby import care_widget
from app.domains.baby.feeds import instant
from app.domains.baby.lifecycle import now
from app.domains.baby.models import BabyChild, BabyMembership, BabyRecord
from app.domains.baby.share_models import BabyCareCredential
from tests import test_baby_access as foundation
from tests import test_baby_care_credentials as credentials
from tests import test_baby_family_records as records

baby_api, family, widget = foundation.baby_api, foundation.family, credentials.widget
pytestmark = [foundation.pytestmark, pytest.mark.parametrize("baby_api", [68], indirect=True)]
API, CARE = credentials.API, credentials.CARE
PAUSE_READER = {"X-Baby-Feed-Pause": "1"}


@pytest.fixture
async def care(widget):
    """The widget routes mounted, a token for "other", and helpers that call them and the app's own routes."""
    widget.api.client._transport.app.include_router(care_widget.router)
    widget.api.settings.baby_new_kinds_enabled = True
    issued = (await widget.issue(owner="other")).json()
    # A zone where it's around noon, so "today" holds everything these tests log a few minutes back.
    offset = 12 - now().hour
    zone = f"Etc/GMT{-offset:+d}"
    async with widget.api.sessions() as db:
        member = await db.get(BabyMembership, "other")
        member.profile = {**(member.profile or {}), "timezone": zone}
        # Born yesterday: diapers and feeds are a born baby's. The expecting tests change the dates.
        child = await db.get(BabyChild, UUID(widget.child["id"]))
        child.birth_date = now().astimezone(ZoneInfo(zone)).date() - timedelta(days=1)
        await db.commit()
    bearer = {"Authorization": "Bearer " + issued["token"]}
    client = widget.api.client

    async def snapshot(reader=False, **params):
        return await client.get(CARE + "/snapshot", headers={**bearer, **(PAUSE_READER if reader else {})},
                                params=params)

    async def log(body):
        return await client.post(CARE + "/records", headers=bearer, json=body)

    async def tap(record_id, kind, body, reader=False):
        return await client.post(f"{CARE}/records/{record_id}/{kind}", headers={**bearer, **(PAUSE_READER if reader else {})},
                                 json=body)

    async def app_save(body, owner="owner"):
        return await client.post(API + "/records", headers=records.headers(widget.family, owner), json=body)

    async def app_tap(record_id, kind, body, owner="owner", reader=False):
        return await client.post(f"{API}/records/{record_id}/{kind}", json=body,
                                 headers={**records.headers(widget.family, owner), **(PAUSE_READER if reader else {})})

    async def dates(birth_date=None, due_date=None):
        async with widget.api.sessions() as db:
            child = await db.get(BabyChild, UUID(widget.child["id"]))
            child.birth_date, child.due_date = birth_date, due_date
            await db.commit()

    async def undo(record_id):
        return await client.post(f"{CARE}/records/{record_id}/undo", headers=bearer)

    today = now().astimezone(ZoneInfo(zone)).date()
    return SimpleNamespace(**vars(widget), credential=issued, zone=zone, today=today, snapshot=snapshot, log=log, tap=tap,
                           app_save=app_save, app_tap=app_tap, dates=dates, undo=undo)


def at(minutes_ago=0):
    return (now() - timedelta(minutes=minutes_ago)).isoformat()


def diaper(kind="wet", **changes):
    return {"id": str(uuid4()), "kind": "diaper", "occurred_at": at(), "data": {"type": kind}, **changes}


def feed(side="left", minutes_ago=0):
    start = {"id": str(uuid4()), "action": "start", "at": at(minutes_ago), "side": side}
    return {"id": str(uuid4()), "kind": "feeding", "occurred_at": start["at"],
            "data": {"method": "breast", "side": side, "state": "running", "actions": [start]}}


def app_record(child_id, kind, data, **changes):
    return {"id": str(uuid4()), "kind": kind, "title": kind.capitalize(), "body": "", "child_id": child_id,
            "occurred_at": at(5), "data": data, **changes}


async def test_a_logged_diaper_is_the_token_users_idempotent_and_conflicts_as_the_app_does(care):
    body = diaper("both")
    first, again = await care.log(body), await care.log(body)
    assert first.status_code == again.status_code == 200, first.text
    assert first.json() == again.json()
    saved = first.json()
    assert saved["created_by"] == "other" and saved["child_id"] == care.child["id"] and saved["data"] == {"type": "both"}
    assert set(saved) == {"id", "kind", "child_id", "occurred_at", "revision", "created_at", "updated_at",
                          "created_by", "data"}
    # The family sees it in the app as logged by the token's person.
    seen = await care.api.client.get(f"{API}/records/{saved['id']}", headers=records.headers(care.family))
    assert seen.status_code == 200 and seen.json()["created_by"] == "other" and seen.json()["title"] == "Diaper"
    # Reusing the ID for something else is the app's conflict, word for word.
    conflict = await care.log({**body, "data": {"type": "wet"}})
    app_conflict = await care.app_save({**app_record(care.child["id"], "diaper", {"type": "wet"}), "id": body["id"],
                                        "title": "Diaper"})
    assert conflict.status_code == app_conflict.status_code == 409
    assert conflict.json() == app_conflict.json()


@pytest.mark.parametrize("body", [
    diaper("dry"),
    diaper(data={"type": "dirty", "color": "green"}),
    diaper(body="Notes the widget can't send"),
    diaper(child_id=str(uuid4())),
    {"id": str(uuid4()), "kind": "sleep", "occurred_at": at(), "data": {}},
    {**feed(), "data": {"method": "bottle", "amount": 3, "unit": "oz"}},
    {**feed(), "data": {**feed()["data"], "state": "finished"}},
    {**feed(), "data": {**feed("left")["data"], "side": "right"}},
    {**feed(), "data": {**feed()["data"], "actions": [{"id": str(uuid4()), "action": "finish", "at": at()}]}},
    # The revision a tap produced is the API's to set.
    (lambda started: {**started, "data": {**started["data"], "actions": [{**started["data"]["actions"][0],
                                                                           "revision": 1}]}})(feed()),
])
async def test_only_a_running_breastfeed_or_a_wet_dirty_or_both_diaper_can_be_logged(care, body):
    result = await care.log(body)
    assert result.status_code == 422, result.text
    async with care.api.sessions() as db:
        assert await db.get(BabyRecord, body["id"]) is None


async def test_a_retry_after_the_entry_moved_to_another_child_conflicts_without_showing_it(care):
    sibling = (await care.api.client.post(API + "/children", headers=records.headers(care.family),
                                          json={"name": "Two"})).json()
    body = diaper("wet")
    saved = (await care.log(body)).json()
    moved = await care.api.client.patch(f"{API}/records/{saved['id']}", headers=records.headers(care.family),
                                        json={"child_id": sibling["id"], "revision": saved["revision"]})
    assert moved.status_code == 200, moved.text
    retried = await care.log(body)
    assert retried.status_code == 409, retried.text
    assert retried.json() == {"detail": "This save identity was already used with different content"}
    async with care.api.sessions() as db:
        row = await db.get(BabyRecord, saved["id"])
        assert str(row.child_id) == sibling["id"] and row.revision == 2


async def test_another_persons_identical_save_conflicts_without_showing_their_entry(care):
    body = diaper("dirty")
    assert (await care.log(body)).status_code == 200
    owner = (await care.issue(owner="owner")).json()
    second = await care.api.client.post(CARE + "/records", headers={"Authorization": "Bearer " + owner["token"]},
                                        json=body)
    assert second.status_code == 409, second.text
    assert second.json() == {"detail": "This save identity was already used with different content"}
    async with care.api.sessions() as db:
        assert (await db.get(BabyRecord, body["id"])).app_user_id == "other"


async def test_the_apps_own_retries_replay_as_before(care):
    sibling = (await care.api.client.post(API + "/children", headers=records.headers(care.family),
                                          json={"name": "Two"})).json()
    body = {**app_record(care.child["id"], "diaper", {"type": "wet"}), "title": "Diaper"}
    first = await care.app_save(body)
    assert first.status_code == 200, first.text
    moved = await care.api.client.patch(f"{API}/records/{body['id']}", headers=records.headers(care.family),
                                        json={"child_id": sibling["id"], "revision": 1})
    assert moved.status_code == 200, moved.text
    # The app replays a family entry for its saver and for the other parent, wherever it has moved since.
    for owner in ("owner", "other"):
        again = await care.app_save(body, owner=owner)
        assert again.status_code == 200, again.text
        assert again.json() == moved.json()


async def test_a_started_feed_takes_taps_from_the_widget_and_the_app_as_one_feed(care):
    started = await care.log(feed("left", minutes_ago=20))
    assert started.status_code == 200, started.text
    record = started.json()
    assert record["data"]["state"] == "running" and record["created_by"] == "other"
    switch = {"action_id": str(uuid4()), "action": "switch", "at": at(10), "side": "right"}
    first, again = await care.tap(record["id"], "feed-action", switch), await care.tap(record["id"], "feed-action", switch)
    assert first.status_code == again.status_code == 200, first.text
    assert first.json() == again.json() and first.json()["revision"] == 2
    # The other parent finishes it in the app; the widget's tap on the finished feed changes nothing after it.
    finish = {"action_id": str(uuid4()), "action": "finish", "at": at(1)}
    assert (await care.app_tap(record["id"], "feed-action", finish)).status_code == 200
    late = await care.tap(record["id"], "feed-action", {"action_id": str(uuid4()), "action": "finish", "at": at()})
    assert late.status_code == 200 and late.json()["data"]["state"] == "finished"
    assert instant(late.json()["data"]["end_at"]) == instant(finish["at"])
    # An ID reused for a different tap is the app's conflict.
    reused = {**switch, "side": "left"}
    widget_answer, app_answer = (await care.tap(record["id"], "feed-action", reused),
                                 await care.app_tap(record["id"], "feed-action", reused))
    assert widget_answer.status_code == app_answer.status_code == 409
    # A widget tap only switches or finishes, and never names the revision it produces.
    for body in ({**switch, "action_id": str(uuid4()), "revision": 9},
                 {"action_id": str(uuid4()), "action": "start", "at": at(), "side": "left"}):
        assert (await care.tap(record["id"], "feed-action", body)).status_code == 422
    assert widget_answer.json() == app_answer.json()


def feed_tap(record, action, minutes, **fields):
    # Exact active durations must be independent of request latency.
    when = instant(record["occurred_at"]) + timedelta(minutes=minutes)
    return {"action_id": str(uuid4()), "action": action, "at": when.isoformat(), **fields}


async def test_the_widget_pauses_and_resumes_a_feed_and_the_snapshot_says_when_its_paused(care):
    record = (await care.log(feed("left", minutes_ago=20))).json()
    pause = feed_tap(record, "pause", 3)
    first, again = (await care.tap(record["id"], "feed-action", pause, reader=True),
                    await care.tap(record["id"], "feed-action", pause, reader=True))
    assert first.status_code == again.status_code == 200, first.text
    assert first.json() == again.json() and first.json()["data"]["state"] == "running"
    running = (await care.snapshot(reader=True)).json()["running"][0]
    assert running["paused"] is True and running["current_side"] == "left"
    assert instant(running["segments"][-1]["ended_at"]) == instant(pause["at"])
    # A switch while paused does nothing; resume picks the same side back up.
    switch = feed_tap(record, "switch", 5, side="right")
    assert (await care.tap(record["id"], "feed-action", switch, reader=True)).status_code == 200
    resume = feed_tap(record, "resume", 10)
    assert (await care.app_tap(record["id"], "feed-action", resume, reader=True)).status_code == 200
    running = (await care.snapshot(reader=True)).json()["running"][0]
    assert "paused" not in running and running["current_side"] == "left" and len(running["segments"]) == 2
    finish = feed_tap(record, "finish", 15)
    done = (await care.tap(record["id"], "feed-action", finish, reader=True)).json()
    # 3 minutes before the pause and 5 after the resume.
    assert done["data"]["state"] == "finished" and done["data"]["duration_minutes"] == 8
    assert done["data"]["side"] == "left" and len(done["data"]["actions"]) == 5
    assert (await care.tap(record["id"], "feed-action", {**pause, "action_id": str(uuid4()), "side": "left"},
                           reader=True)).status_code == 422


async def test_an_older_widget_and_app_never_see_a_paused_feed_tick(care):
    record = (await care.log(feed("left", minutes_ago=20))).json()
    # Only a build that reads pauses can send one, from the widget or the app.
    pause = feed_tap(record, "pause", 3)
    assert (await care.tap(record["id"], "feed-action", pause)).status_code == 422
    assert (await care.app_tap(record["id"], "feed-action", pause)).status_code == 422
    assert (await care.tap(record["id"], "feed-action", pause, reader=True)).status_code == 200
    # The older widget shows no timer for it; the newer one shows it paused.
    old, new = (await care.snapshot()).json(), (await care.snapshot(reader=True)).json()
    assert old["running"] == [] and new["running"][0]["paused"] is True
    assert old["last_feed"] == new["last_feed"] and old["next_side"] == new["next_side"] == "right"
    # The older app reads it, one by one and in its changes, with no taps to count from.
    app = records.headers(care.family)
    alone = (await care.api.client.get(f"{API}/records/{record['id']}", headers=app)).json()
    assert alone["data"]["state"] == "running" and "actions" not in alone["data"]
    found = await care.api.client.get(f"{API}/changes", headers={"X-Baby-Client": "3", "X-Test-Owner": "owner"},
                                      params={"cursor": "{}", "access_version": "{}", "limit": 100})
    changed = {item["id"]: item for space in found.json()["spaces"] for item in space["items"]}
    assert "actions" not in changed[record["id"]]["data"]
    # An older widget's Stop lands; its answer has the true minutes and no taps.
    finish = feed_tap(record, "finish", 15)
    done = await care.tap(record["id"], "feed-action", finish)
    assert done.status_code == 200, done.text
    assert done.json()["data"]["duration_minutes"] == 3 and "actions" not in done.json()["data"]
    # Once updated, the same phone gets everything back in its first full read of changes.
    found = await care.api.client.get(f"{API}/changes", params={"cursor": "{}", "access_version": "{}", "limit": 100},
                                      headers={"X-Baby-Client": "3", "X-Test-Owner": "owner", **PAUSE_READER})
    changed = {item["id"]: item for space in found.json()["spaces"] for item in space["items"]}
    assert [item["action"] for item in changed[record["id"]]["data"]["actions"]] == ["start", "pause", "finish"]


async def test_a_tap_on_something_not_being_timed_conflicts_as_in_the_app(care):
    logged = (await care.log(diaper())).json()
    bottle = await care.app_save(app_record(care.child["id"], "feeding", {"method": "bottle", "amount": 3, "unit": "oz"}))
    feed_tap = {"action_id": str(uuid4()), "action": "switch", "at": at(), "side": "right"}
    session_tap = {"action_id": str(uuid4()), "action": "finish", "at": at()}
    for record_id, kind, body in ((logged["id"], "feed-action", feed_tap), (bottle.json()["id"], "feed-action", feed_tap),
                                  (logged["id"], "session-action", session_tap)):
        widget_answer, app_answer = await care.tap(record_id, kind, body), await care.app_tap(record_id, kind, body)
        assert widget_answer.status_code == app_answer.status_code == 409, (kind, widget_answer.text)
        assert widget_answer.json() == app_answer.json()


async def test_a_contraction_stop_is_idempotent_and_the_token_users(care):
    started = await care.app_save(app_record(care.child["id"], "contraction", {}, occurred_at=at(2)))
    assert started.status_code == 200, started.text
    stop = {"action_id": str(uuid4()), "action": "finish", "at": at()}
    first, again = (await care.tap(started.json()["id"], "session-action", stop),
                    await care.tap(started.json()["id"], "session-action", stop))
    assert first.status_code == again.status_code == 200, first.text
    assert first.json() == again.json() and instant(first.json()["data"]["end_at"]) == instant(stop["at"])
    async with care.api.sessions() as db:
        row = await db.get(BabyRecord, started.json()["id"])
        assert row.revision == 2 and row.data["session_actions"][0]["id"] == stop["action_id"]


async def test_a_widget_can_stop_a_contraction_but_never_change_its_end(care):
    started = await care.app_save(app_record(care.child["id"], "contraction", {}, occurred_at=at(3)))
    stop = {"action_id": str(uuid4()), "action": "finish", "at": at(1)}
    assert (await care.tap(started.json()["id"], "session-action", stop)).status_code == 200
    change = {"action_id": str(uuid4()), "action": "set_end", "at": at(2)}
    assert (await care.tap(started.json()["id"], "session-action", change)).status_code == 422
    # The app's own session can, in the same family.
    changed = await care.app_tap(started.json()["id"], "session-action", change)
    assert changed.status_code == 200, changed.text
    assert instant(changed.json()["data"]["end_at"]) == instant(change["at"])


async def test_taps_reach_only_the_bound_child_in_the_bound_space(care):
    sibling = await care.api.client.post(API + "/children", headers=records.headers(care.family), json={"name": "Two"})
    elsewhere = await care.app_save(app_record(sibling.json()["id"], "feeding", feed()["data"]))
    async with care.api.sessions() as db:
        personal = (await db.get(BabyMembership, "other")).personal_space_id
    mine = await care.api.client.post(API + "/records", headers=records.headers(personal, "other", generation=1),
                                      json=app_record(None, "feeding", feed()["data"]))
    assert elsewhere.status_code == mine.status_code == 200
    tap = {"action_id": str(uuid4()), "action": "finish", "at": at()}
    for record_id in (elsewhere.json()["id"], mine.json()["id"], str(uuid4())):
        for kind in ("feed-action", "session-action"):
            result = await care.tap(record_id, kind, tap)
            assert result.status_code == 404, (kind, result.text)
    async with care.api.sessions() as db:
        assert (await db.get(BabyRecord, elsewhere.json()["id"])).revision == 1


async def test_each_write_needs_its_own_scope(care):
    async with care.api.sessions() as db:
        await db.execute(update(BabyCareCredential).where(BabyCareCredential.id == UUID(care.credential["credential_id"]))
                         .values(scope="care:read_glance"))
        await db.commit()
    assert (await care.snapshot()).status_code == 200
    assert (await care.log(diaper())).status_code == 403
    assert (await care.undo(uuid4())).status_code == 403
    for kind in ("feed-action", "session-action"):
        assert (await care.tap(uuid4(), kind, {"action_id": str(uuid4()), "action": "finish", "at": at()})).status_code == 403


async def test_the_snapshot_counts_today_names_the_next_side_and_shows_whats_running(care):
    child = care.child["id"]
    empty = await care.snapshot()
    assert empty.status_code == 200, empty.text
    assert empty.json()["last_feed"] is None and empty.json()["next_side"] is None and empty.json()["running"] == []
    for kind in ("wet", "both", "dirty"):
        assert (await care.log(diaper(kind))).status_code == 200
    # The app's own diaper carries details and notes the widget never shows.
    detailed = app_record(child, "diaper", {"type": "dirty", "color": "green", "texture": "seedy"},
                          body="Private note", occurred_at=at(1))
    assert (await care.app_save(detailed)).status_code == 200
    running = (await care.log(feed("right", minutes_ago=3))).json()
    sleep = await care.app_save(app_record(child, "sleep", {}, occurred_at=at(30)))
    shown = (await care.snapshot()).json()
    assert shown["signed_in"] is True and shown["child_id"] == child and shown["space_id"] == str(care.family)
    assert shown["generation"] == 7 and shown["time_zone"] == care.zone
    assert shown["today"]["total"] == 4 and shown["today"]["wet"] == 2 and shown["today"]["dirty"] == 3
    assert shown["today"]["feeds"] == 1 and len(shown["today"]["diapers"]) == 4
    assert {item["type"] for item in shown["today"]["diapers"]} == {"wet", "both", "dirty"}
    assert shown["last_feed"]["record_id"] == running["id"] and shown["last_feed"]["method"] == "breast"
    assert shown["next_side"] == "left"
    assert [(entry["kind"], entry["record_id"], entry["mine"]) for entry in shown["running"]] == [
        ("feeding", running["id"], True), ("sleep", sleep.json()["id"], False)]
    assert shown["running"][0]["current_side"] == "right" and len(shown["running"][0]["segments"]) == 1
    assert "paused" not in shown["running"][0]
    assert shown["show_child_name"] is False and shown["child_label"] == ""
    for private in ("Private note", "green", "seedy", "Baby", "color", "texture"):
        assert private not in str(shown), private


async def test_the_childs_first_name_shows_only_when_the_phone_asks(care):
    patched = await care.api.client.patch(f"{API}/children/{care.child['id']}", headers=records.headers(care.family),
                                          json={"name": "Nara Lee", "revision": care.child["revision"]})
    assert patched.status_code == 200, patched.text
    assert (await care.snapshot()).json()["child_label"] == ""
    named = (await care.snapshot(show_child_name="true")).json()
    assert named["show_child_name"] is True and named["child_label"] == "Nara"


@pytest.mark.parametrize("change", ["removed", "moved"])
async def test_no_name_shows_for_a_child_removed_or_moved_after_the_token_was_checked(care, monkeypatch, change):
    real = care_widget.glance_rows

    async def meanwhile(db, context, moment, start):
        # The token's binding was checked; now the child goes before the name is read.
        async with care.api.sessions() as other:
            child = await other.get(BabyChild, UUID(care.child["id"]))
            if change == "removed":
                child.deleted_at = now()
            else:
                child.space_id = (await other.get(BabyMembership, "other")).personal_space_id
            await other.commit()
        return await real(db, context, moment, start)

    monkeypatch.setattr(care_widget, "glance_rows", meanwhile)
    shown = await care.snapshot(show_child_name="true")
    assert shown.status_code == 200, shown.text
    assert shown.json()["child_label"] == ""


@pytest.mark.parametrize("dates", [
    {"due_date": "in four days"},
    {},
    {"birth_date": "tomorrow", "due_date": "in four days"},
], ids=["expecting", "no dates", "birth date still ahead"])
async def test_diapers_and_feeds_are_refused_for_a_baby_not_born_yet(care, dates):
    """#938: build 53's widget logged real diapers for an unborn baby. The API refuses, whatever the phone shows."""
    days = {"in four days": 4, "tomorrow": 1}
    await care.dates(**{key: care.today + timedelta(days=days[value]) for key, value in dates.items()})
    for body in (diaper("wet"), feed("left")):
        refused = await care.log(body)
        assert refused.status_code == 409, refused.text
        assert refused.json()["detail"]["code"] == "child_not_born"
        async with care.api.sessions() as db:
            assert await db.get(BabyRecord, UUID(body["id"])) is None
    # A feed the app already has (from before this rule) takes no widget taps either.
    started = await care.app_save(app_record(care.child["id"], "feeding", feed("left", minutes_ago=5)["data"]))
    assert started.status_code == 200, started.text
    tap = await care.tap(started.json()["id"], "feed-action",
                         {"action_id": str(uuid4()), "action": "switch", "at": at(), "side": "right"})
    assert tap.status_code == 409 and tap.json()["detail"]["code"] == "child_not_born"
    # Contractions and kicks are a pregnancy's: their taps still go.
    contraction = await care.app_save(app_record(care.child["id"], "contraction", {}, occurred_at=at(2)))
    stop = await care.tap(contraction.json()["id"], "session-action", {"action_id": str(uuid4()), "action": "finish", "at": at()})
    assert stop.status_code == 200, stop.text


@pytest.mark.parametrize(("zone", "frozen", "birth_day", "allowed"), [
    # Guam is already Dec 6 at 20:00Z on Dec 5: born today there, though not yet in UTC.
    ("Pacific/Guam", "2026-12-05T20:00:00+00:00", 6, True),
    ("Pacific/Guam", "2026-12-05T20:00:00+00:00", 7, False),
    # Honolulu is still Dec 5 at 05:00Z on Dec 6: a birth date of Dec 6 is still ahead there.
    ("Pacific/Honolulu", "2026-12-06T05:00:00+00:00", 6, False),
    ("Pacific/Honolulu", "2026-12-06T05:00:00+00:00", 5, True),
])
async def test_the_refusal_reads_the_birth_date_on_the_profiles_calendar(care, monkeypatch, zone, frozen, birth_day, allowed):
    async with care.api.sessions() as db:
        member = await db.get(BabyMembership, "other")
        member.profile = {**(member.profile or {}), "timezone": zone}
        await db.commit()
    monkeypatch.setattr(care_widget, "now", lambda: datetime.fromisoformat(frozen))
    await care.dates(birth_date=date(2026, 12, birth_day))
    logged = await care.log(diaper())
    assert logged.status_code == (200 if allowed else 409), logged.text


async def test_the_birth_date_switches_logging_on(care):
    await care.dates(due_date=care.today + timedelta(days=4))
    assert (await care.log(diaper())).status_code == 409
    await care.dates(birth_date=care.today, due_date=care.today + timedelta(days=4))
    assert (await care.log(diaper())).status_code == 200


async def test_the_snapshot_says_the_stage_with_the_week_day_and_days_to_go(care):
    born = (await care.snapshot()).json()
    assert born["stage"] == "born" and born["pregnancy"] is None and born["contractions"] is None
    await care.dates(due_date=care.today + timedelta(days=4))
    shown = (await care.snapshot()).json()
    assert shown["stage"] == "expecting"
    assert shown["pregnancy"] == {"due_date": (care.today + timedelta(days=4)).isoformat(), "week": 39, "day": 3, "days_to_go": 4}
    assert shown["contractions"] is None
    # Contractions timed in the app show as a session: how many, and when the last began.
    for minutes in (25, 15, 5):
        made = await care.app_save(app_record(care.child["id"], "contraction", {}, occurred_at=at(minutes)))
        assert made.status_code == 200, made.text
    timed = (await care.snapshot()).json()
    assert timed["contractions"]["count"] == 3
    assert instant(timed["contractions"]["last_at"]) == instant(made.json()["occurred_at"])
    for private in ("Baby", "notes", "body"):
        assert private not in str(timed["pregnancy"]) + str(timed["contractions"]), private
    await care.dates()
    assert (await care.snapshot()).json()["stage"] == "unknown"
    await care.dates(due_date=care.today - timedelta(days=200))
    assert (await care.snapshot()).json()["stage"] == "needs_birth"


async def test_undo_takes_back_the_widgets_own_diaper_and_nothing_else(care):
    logged = (await care.log(diaper("wet"))).json()
    async with care.api.sessions() as db:
        saved = await db.get(BabyRecord, UUID(logged["id"]))
        # Marked as the widget's when it's made; the widget's answers still carry only the type.
        assert saved.data == {"type": "wet", "source": "widget"} and logged["data"] == {"type": "wet"}
        sequence = saved.change_seq
    undone = await care.undo(logged["id"])
    assert undone.status_code == 204, undone.text
    async with care.api.sessions() as db:
        gone = await db.get(BabyRecord, UUID(logged["id"]))
        # Deleted as the app deletes: a new revision and change for every phone to sync, and nothing of it kept.
        assert gone.deleted_at is not None and gone.revision == 2 and gone.change_seq > sequence
        assert (gone.title, gone.body, gone.data, gone.child_id) == ("", "", {}, None)
    # Again: it's gone, so nothing changes.
    assert (await care.undo(logged["id"])).status_code == 404
    # A diaper logged in the app, even by the token's own person, another person's, or a feed: not the widget's to take
    # back.
    for owner in ("other", "owner"):
        app_diaper = await care.app_save(app_record(care.child["id"], "diaper", {"type": "wet"}), owner=owner)
        assert app_diaper.status_code == 200, app_diaper.text
        assert (await care.undo(app_diaper.json()["id"])).status_code == 404, owner
        async with care.api.sessions() as db:
            assert (await db.get(BabyRecord, UUID(app_diaper.json()["id"]))).deleted_at is None
    started = (await care.log(feed("left"))).json()
    assert (await care.undo(started["id"])).status_code == 404
    # Edited since, or logged too long ago: the app's to change.
    edited = (await care.log(diaper("dirty"))).json()
    async with care.api.sessions() as db:
        row = await db.get(BabyRecord, UUID(edited["id"]))
        row.revision = 2
        old = await db.get(BabyRecord, UUID((await care.log(diaper("both"))).json()["id"]))
        old.created_at = now() - timedelta(minutes=16)
        await db.commit()
        old_id = old.id
    for record_id in (edited["id"], old_id):
        late = await care.undo(record_id)
        assert late.status_code == 409 and late.json()["detail"]["code"] == "undo_expired"


async def test_the_app_can_never_mark_a_diaper_as_the_widgets(care):
    """Only the widget's log sets data.source; the app's routes drop it on a create, a replay and an edit."""
    forged = app_record(care.child["id"], "diaper", {"type": "wet", "source": "widget"}, title="Diaper")
    for attempt in range(2):
        saved = await care.app_save(forged, owner="other")
        assert saved.status_code == 200, (attempt, saved.text)
        async with care.api.sessions() as db:
            assert (await db.get(BabyRecord, UUID(forged["id"]))).data == {"type": "wet"}, attempt
    assert (await care.undo(forged["id"])).status_code == 404
    # The widget's own diaper, edited in the app: the mark goes whether the edit sends it back or leaves data out.
    logged = (await care.log(diaper("wet"))).json()
    for revision, change in ((1, {"data": {"type": "dirty", "source": "widget"}}), (2, {"title": "Diaper change"})):
        edited = await care.api.client.patch(f"{API}/records/{logged['id']}", headers=records.headers(care.family, "other"),
                                             json={**change, "revision": revision})
        assert edited.status_code == 200, edited.text
        async with care.api.sessions() as db:
            assert "source" not in (await db.get(BabyRecord, UUID(logged["id"]))).data, change
    untouched = (await care.log(diaper("both"))).json()
    titled = await care.api.client.patch(f"{API}/records/{untouched['id']}", headers=records.headers(care.family, "other"),
                                         json={"title": "Diaper change", "revision": 1})
    assert titled.status_code == 200, titled.text
    async with care.api.sessions() as db:
        assert (await db.get(BabyRecord, UUID(untouched["id"]))).data == {"type": "both"}
    assert (await care.undo(untouched["id"])).status_code == 404


@pytest.mark.parametrize(("age", "status"), [(timedelta(minutes=14, seconds=59), 204), (timedelta(minutes=15), 409)])
async def test_undo_reaches_back_just_under_fifteen_minutes(care, monkeypatch, age, status):
    """The phone stops offering it at the same mark (BabyCareShared.undoReach)."""
    logged = (await care.log(diaper("wet"))).json()
    async with care.api.sessions() as db:
        created = (await db.get(BabyRecord, UUID(logged["id"]))).created_at
    monkeypatch.setattr(care_widget, "now", lambda: created + age)
    assert (await care.undo(logged["id"])).status_code == status


async def test_a_contraction_with_a_set_end_takes_widget_taps_and_shows_its_end(care):
    """A row #947 wrote, read and tapped by the widget with only the field in place: the end she chose stands."""
    stop = {"id": str(uuid4()), "action": "finish", "at": at(5)}
    first, second = str(uuid4()), str(uuid4())
    end_set = {"id": str(uuid4()), "at": at(3), "base": second, "revision": 3,
               "earlier": [{"id": first, "at": at(1), "base": None}, {"id": second, "at": at(2), "base": first}]}
    saved = await care.app_save(app_record(care.child["id"], "contraction", {"session_actions": [stop], "end_set": end_set}, occurred_at=at(6)))
    assert saved.status_code == 200, saved.text
    assert instant(saved.json()["data"]["end_at"]) == instant(end_set["at"])
    late = {"action_id": str(uuid4()), "action": "finish", "at": at(4)}
    back = {"action_id": str(uuid4()), "action": "undo", "target": stop["id"], "at": at(0)}
    for tap in (late, back):
        answer = await care.tap(saved.json()["id"], "session-action", tap)
        assert answer.status_code == 200, answer.text
        assert instant(answer.json()["data"]["end_at"]) == instant(end_set["at"])
        assert "end_set" not in answer.json()["data"]
    assert (await care.snapshot()).status_code == 200
    async with care.api.sessions() as db:
        row = await db.get(BabyRecord, saved.json()["id"])
        kept = row.data["end_set"]
        assert row.revision == 3 and instant(row.data["end_at"]) == instant(end_set["at"])
        assert (kept["id"], kept["base"], kept["revision"], instant(kept["at"])) == (end_set["id"], second, 3, instant(end_set["at"]))
        assert [(one["id"], instant(one["at"])) for one in kept["earlier"]] == [(one["id"], instant(one["at"])) for one in end_set["earlier"]]
