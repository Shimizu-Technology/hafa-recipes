"""Kick taps and contraction stops: one identity each, so phones add up and never conflict."""

import asyncio
from datetime import UTC, datetime, timedelta
from itertools import permutations
from uuid import uuid4

import pytest

from app.domains.baby.chat import local_data
from app.domains.baby.feeds import instant
from app.domains.baby.sessions import reduce_session, with_session
from tests import test_baby_integration as shared
from tests.test_baby_care_kinds import allow_new_kinds

baby_api = shared.baby_api
needs_database = pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
GEN = {**shared.GEN, "X-Baby-Client": "2"}
API = "/api/v1/baby"


def at(minute):
    return f"2026-11-01T08:{minute:02d}:00+10:00"


def item(kind, minute, target=None):
    action = {"id": str(uuid4()), "action": kind, "at": at(minute)}
    return {**action, "target": target} if target else action


def test_every_ordering_gives_one_result():
    first = item("tap", 1)
    actions = [first, item("tap", 2), item("undo", 3, first["id"]), item("finish", 9), item("finish", 5)]
    results = {str(reduce_session(list(order))) for order in permutations(actions)}
    assert results == {str({"count": 1, "end_at": at(5)})}


def test_an_undone_stop_opens_it_again_and_a_stop_behind_the_start_is_clamped():
    stop = item("finish", 5)
    assert reduce_session([stop, item("undo", 6, stop["id"])])["end_at"] is None
    started = datetime(2026, 11, 1, 8, 10, tzinfo=UTC)
    data = with_session("contraction", {"session_actions": [item("finish", 0)]}, started)
    assert datetime.fromisoformat(data["end_at"]) == started
    assert "count" not in data


def test_the_model_never_reads_each_tap():
    assert local_data({"count": 1, "session_actions": [item("tap", 1)]}, None) == {"count": 1}
    assert local_data({"end_at": at(7), "end_set": {"id": str(uuid4()), "at": at(7)}}, None) == {"end_at": at(7)}


def test_a_set_end_stands_over_every_stop_in_any_order():
    stop = item("finish", 5)
    actions = [stop, item("finish", 4), item("undo", 6, stop["id"])]
    end_set = {"id": str(uuid4()), "at": at(7), "base": None}
    results = {reduce_session(list(order), end_set)["end_at"] for order in permutations(actions)}
    assert results == {at(7)}
    # What a build that knows nothing of it reads: the stored end, worked out here.
    started = datetime.fromisoformat(at(0))
    assert with_session("contraction", {"session_actions": actions, "end_set": end_set}, started)["end_at"] == at(7)


async def create(baby_api, kind="kick_session", **data):
    await allow_new_kinds(baby_api)
    body = shared.payload(kind, occurred_at=at(0), data=data)
    response = await baby_api.client.post(f"{API}/records", headers=GEN, json=body)
    assert response.status_code == 200, response.text
    return response.json()


async def send(baby_api, record_id, action):
    payload = {"action_id": action["id"], **{key: value for key, value in action.items() if key != "id"}}
    return await baby_api.client.post(f"{API}/records/{record_id}/session-action", headers=GEN, json=payload)


@needs_database
async def test_two_phones_tapping_both_count_and_a_retry_changes_nothing(baby_api):
    row = await create(baby_api, count=1, session_actions=[item("tap", 0)])
    assert row["data"]["count"] == 1 and row["revision"] == 1
    mine, theirs = item("tap", 1), item("tap", 1)
    first = (await send(baby_api, row["id"], mine)).json()
    second = (await send(baby_api, row["id"], theirs)).json()
    assert second["data"]["count"] == 3 and second["revision"] == 3
    replay = await send(baby_api, row["id"], mine)
    assert replay.status_code == 200 and replay.json()["revision"] == 3
    assert replay.json()["data"]["count"] == 3
    # A replay after another phone's write still says which revision this tap made.
    stored = {action["id"]: action.get("revision") for action in replay.json()["data"]["session_actions"]}
    assert stored[mine["id"]] == first["revision"] == 2 and stored[theirs["id"]] == 3
    changed = await send(baby_api, row["id"], {**mine, "at": at(2)})
    assert changed.status_code == 409


@needs_database
async def test_a_session_create_replays_after_taps_have_landed(baby_api):
    await allow_new_kinds(baby_api)
    body = shared.payload("kick_session", occurred_at=at(0), data={"count": 1, "session_actions": [item("tap", 0)]})
    first = await baby_api.client.post(f"{API}/records", headers=GEN, json=body)
    assert first.json()["revision"] == 1
    assert (await send(baby_api, body["id"], item("tap", 1))).json()["data"]["count"] == 2
    replay = await baby_api.client.post(f"{API}/records", headers=GEN, json=body)
    assert replay.status_code == 200 and replay.json()["revision"] == 2 and replay.json()["data"]["count"] == 2


@needs_database
async def test_take_back_and_finish_are_order_free(baby_api):
    first = item("tap", 0)
    row = await create(baby_api, count=1, session_actions=[first])
    assert (await send(baby_api, row["id"], item("finish", 9))).json()["data"]["end_at"] == at(9)
    late = await send(baby_api, row["id"], item("tap", 8))
    assert late.json()["data"]["count"] == 2 and late.json()["data"]["end_at"] == at(9)
    gone = await send(baby_api, row["id"], item("undo", 10, first["id"]))
    assert gone.json()["data"]["count"] == 1


@needs_database
async def test_two_stops_on_one_contraction_never_conflict_and_a_start_replays(baby_api):
    await allow_new_kinds(baby_api)
    body = shared.payload("contraction", occurred_at=at(0), data={})
    for _ in range(2):
        response = await baby_api.client.post(f"{API}/records", headers=GEN, json=body)
        assert response.status_code == 200 and response.json()["revision"] == 1
    early, later = item("finish", 1), item("finish", 2)
    assert (await send(baby_api, body["id"], later)).json()["data"]["end_at"] == at(2)
    stopped = (await send(baby_api, body["id"], early)).json()
    assert stopped["data"]["end_at"] == at(1) and stopped["revision"] == 3
    undone = await send(baby_api, body["id"], item("undo", 3, later["id"]))
    assert undone.json()["data"]["end_at"] == at(1)
    assert (await send(baby_api, body["id"], item("tap", 3))).status_code == 422


@needs_database
async def test_an_old_copy_cannot_rewrite_taps_or_their_results(baby_api):
    row = await create(baby_api, count=1, session_actions=[item("tap", 0)])
    tapped = (await send(baby_api, row["id"], item("tap", 1))).json()
    edit = await baby_api.client.patch(f"{API}/records/{row['id']}", headers=GEN, json={
        "revision": tapped["revision"], "body": "Felt strong", "data": {"count": 9, "session_actions": []},
    })
    assert edit.status_code == 200, edit.text
    assert edit.json()["data"]["count"] == 2 and edit.json()["body"] == "Felt strong"
    assert len(edit.json()["data"]["session_actions"]) == 2


@needs_database
async def test_actions_are_scoped_and_bounded(baby_api):
    c = baby_api.client
    row = await create(baby_api, count=1, session_actions=[item("tap", 0)])
    url = f"{API}/records/{row['id']}/session-action"
    tap = {"action_id": str(uuid4()), "action": "tap", "at": at(1)}
    assert (await c.post(url, headers={**GEN, "X-Test-Owner": "other"}, json=tap)).status_code == 404
    assert (await c.post(url, json=tap)).status_code == 422  # No generation.
    for bad in (
        {**tap, "target": str(uuid4())},
        {"action_id": tap["action_id"], "action": "undo", "at": at(1)},
        {"action_id": tap["action_id"], "action": "start", "at": at(1)},
        {**tap, "at": (datetime.now(UTC) + timedelta(days=2)).isoformat()},
    ):
        assert (await c.post(url, headers=GEN, json=bad)).status_code == 422
    # Other kinds, and a count from before taps had identities, have nothing to add to.
    diaper = await create(baby_api, "diaper", type="wet")
    assert (await send(baby_api, diaper["id"], item("tap", 1))).status_code == 409
    counted = await create(baby_api, count=4)
    assert (await send(baby_api, counted["id"], item("tap", 1))).status_code == 409
    many = [item("tap", number % 60) for number in range(1000)]
    full = await create(baby_api, count=1000, session_actions=many)
    assert full["data"]["count"] == 1000
    assert (await send(baby_api, full["id"], item("tap", 1))).status_code == 422


async def stopped_contraction(baby_api, minute=5):
    row = await create(baby_api, "contraction")
    stopped = await send(baby_api, row["id"], item("finish", minute))
    assert stopped.status_code == 200 and stopped.json()["data"]["end_at"] == at(minute)
    return stopped.json()


@needs_database
async def test_an_edit_cannot_set_an_end_around_the_action(baby_api):
    row = await stopped_contraction(baby_api)
    forged = {"id": str(uuid4()), "at": at(9), "base": None}
    edit = await baby_api.client.patch(f"{API}/records/{row['id']}", headers=GEN, json={
        "revision": row["revision"], "body": "Note", "data": {"end_at": at(9), "end_set": forged},
    })
    assert edit.status_code == 200, edit.text
    assert edit.json()["data"]["end_at"] == at(5) and "end_set" not in edit.json()["data"]
    plain = await create(baby_api, "contraction", end_at=at(4))
    untimed = await baby_api.client.patch(f"{API}/records/{plain['id']}", headers=GEN, json={
        "revision": plain["revision"], "data": {"end_at": at(6), "end_set": forged},
    })
    assert untimed.status_code == 200 and untimed.json()["data"] == {"end_at": at(6)}


def same_end(stored, sent):
    """The same set end, earlier ones included, whatever offset its times were written in."""
    def plain(end):
        return {**end, "at": instant(end["at"]), "earlier": [{**item, "at": instant(item["at"])} for item in end.get("earlier", [])]}
    return plain(stored) == plain(sent)


@needs_database
async def test_a_contraction_holding_a_set_end_keeps_it_through_every_write(baby_api):
    """What the field alone guarantees, so a revert of what writes it leaves every such row working."""
    await allow_new_kinds(baby_api)
    stop = item("finish", 5)
    # The shape #947 writes: the end it replaced kept whole, and the revision it made.
    first, second = str(uuid4()), str(uuid4())
    end_set = {"id": str(uuid4()), "at": at(7), "base": second, "revision": 3,
               "earlier": [{"id": first, "at": at(9), "base": None}, {"id": second, "at": at(8), "base": first}]}
    body = shared.payload("contraction", occurred_at=at(0), data={"session_actions": [stop], "end_set": end_set})
    created = await baby_api.client.post(f"{API}/records", headers=GEN, json=body)
    assert created.status_code == 200, created.text
    assert created.json()["data"]["end_at"] == at(7)
    late = await send(baby_api, body["id"], item("finish", 4))
    assert late.status_code == 200 and late.json()["data"]["end_at"] == at(7)
    undone = await send(baby_api, body["id"], item("undo", 9, stop["id"]))
    assert undone.status_code == 200 and undone.json()["data"]["end_at"] == at(7)
    edit = await baby_api.client.patch(f"{API}/records/{body['id']}", headers=GEN, json={
        "revision": undone.json()["revision"], "body": "Strong one", "data": {"end_at": at(5)},
    })
    assert edit.status_code == 200, edit.text
    assert edit.json()["data"]["end_at"] == at(7) and same_end(edit.json()["data"]["end_set"], end_set)
    untimed = shared.payload("contraction", occurred_at=at(0), data={"end_at": at(4), "end_set": end_set})
    assert (await baby_api.client.post(f"{API}/records", headers=GEN, json=untimed)).status_code == 422


@needs_database
async def test_a_set_end_follows_its_start_as_an_end_at_does(baby_api):
    """Held to the start, it would sit beside an end_at it no longer gives: refused instead, on create and on a moved start."""
    await allow_new_kinds(baby_api)
    stop = item("finish", 5)

    def timed(**data):
        return shared.payload("contraction", occurred_at=at(3), data={"session_actions": [stop], **data})

    post = baby_api.client.post
    plain = await post(f"{API}/records", headers=GEN, json=shared.payload("contraction", occurred_at=at(3), data={"end_at": at(2)}))
    assert plain.status_code == 422
    for moment in (at(2), at(3)):
        refused = await post(f"{API}/records", headers=GEN, json=timed(end_set={"id": str(uuid4()), "at": moment}))
        assert refused.status_code == 422, moment
        assert [error["msg"] for error in refused.json()["detail"]] == [error["msg"] for error in plain.json()["detail"]]
    ahead = {"id": str(uuid4()), "at": (datetime.now(UTC) + timedelta(days=2)).isoformat()}
    assert (await post(f"{API}/records", headers=GEN, json=timed(end_set=ahead))).status_code == 422
    held = await post(f"{API}/records", headers=GEN, json=timed(end_set={"id": str(uuid4()), "at": at(7)}))
    assert held.status_code == 200, held.text
    untimed = await create(baby_api, "contraction", end_at=at(7))
    # Moving the start to the set end or past it is refused, as moving it past an end_at is. Nothing is dropped or clamped.
    patch = baby_api.client.patch
    past_end = await patch(f"{API}/records/{untimed['id']}", headers=GEN, json={"revision": untimed["revision"], "occurred_at": at(8)})
    assert past_end.status_code == 422
    for moment in (at(7), at(8)):
        moved = await patch(f"{API}/records/{held.json()['id']}", headers=GEN, json={"revision": 1, "occurred_at": moment})
        assert moved.status_code == 422 and moved.json() == past_end.json(), moment
    read = (await baby_api.client.get(f"{API}/records/{held.json()['id']}", headers=GEN)).json()
    assert read["revision"] == 1 and instant(read["occurred_at"]) == instant(at(3))
    assert instant(read["data"]["end_at"]) == instant(at(7))


def set_end(minute, base=None):
    return {"id": str(uuid4()), "action": "set_end", "at": at(minute), **({"base": base} if base else {})}


@needs_database
async def test_a_set_end_replaces_a_stopped_end_in_one_commit_and_its_retry_changes_nothing(baby_api):
    row = await stopped_contraction(baby_api)
    edit = set_end(7)
    first = await send(baby_api, row["id"], edit)
    assert first.status_code == 200, first.text
    data = first.json()["data"]
    # One revision, straight from one end to the next: never open in between.
    assert first.json()["revision"] == row["revision"] + 1 and data["end_at"] == at(7)
    assert data["end_set"]["id"] == edit["id"] and data["end_set"]["revision"] == first.json()["revision"]
    assert data["session_actions"] == row["data"]["session_actions"]
    # Delivered twice (the first answer lost on the way back): the same row, no new revision.
    replay = await send(baby_api, row["id"], edit)
    assert replay.status_code == 200 and replay.json() == first.json()
    assert (await send(baby_api, row["id"], {**edit, "at": at(8)})).status_code == 409
    # A stop from the other phone that arrives late, or a take-back of the stop, leaves the end she chose.
    late = await send(baby_api, row["id"], item("finish", 4))
    assert late.status_code == 200 and late.json()["data"]["end_at"] == at(7)
    stop = row["data"]["session_actions"][0]["id"]
    undone = await send(baby_api, row["id"], item("undo", 9, stop))
    assert undone.status_code == 200 and undone.json()["data"]["end_at"] == at(7)
    # An older build editing the note sends the end it last saw; the saved end stands, and it reads that end.
    old = await baby_api.client.patch(f"{API}/records/{row['id']}", headers=GEN, json={
        "revision": undone.json()["revision"], "body": "Strong one", "data": {"end_at": at(5)},
    })
    assert old.status_code == 200, old.text
    assert old.json()["data"]["end_at"] == at(7) and old.json()["data"]["end_set"]["id"] == edit["id"]
    read = await baby_api.client.get(f"{API}/records/{row['id']}", headers=GEN)
    assert read.json()["data"]["end_at"] == at(7) and read.json()["body"] == "Strong one"


@needs_database
async def test_two_phones_setting_an_end_at_once_never_silently_keep_the_earlier(baby_api):
    row = await stopped_contraction(baby_api)
    mine, theirs = set_end(7), set_end(6)
    assert (await send(baby_api, row["id"], mine)).status_code == 200
    # The other phone chose its end from the stopped one, which is gone now: refused, and the row says which stands.
    stale = await send(baby_api, row["id"], theirs)
    assert stale.status_code == 409, stale.text
    read = (await baby_api.client.get(f"{API}/records/{row['id']}", headers=GEN)).json()
    assert read["data"]["end_at"] == at(7) and read["data"]["end_set"]["id"] == mine["id"]
    # Chosen again from the newer end, it lands. Then the first one's lost answer is retried: it was in, so it's a no-op.
    again = await send(baby_api, row["id"], {**set_end(6, base=mine["id"])})
    assert again.status_code == 200 and again.json()["data"]["end_at"] == at(6)
    assert [item["id"] for item in again.json()["data"]["end_set"]["earlier"]] == [mine["id"]]
    replay = await send(baby_api, row["id"], mine)
    assert replay.status_code == 200 and replay.json()["revision"] == again.json()["revision"]
    assert replay.json()["data"]["end_at"] == at(6)
    # Its id reused with another time is no retry, replaced or not.
    assert (await send(baby_api, row["id"], {**mine, "at": at(8)})).status_code == 409


@needs_database
async def test_a_set_end_is_bounded_and_only_for_a_stopped_timed_contraction(baby_api):
    row = await stopped_contraction(baby_api)
    for bad, status in (
        (set_end(0), 422),  # Not after the start.
        (set_end(7, base=str(uuid4())), 409),  # Based on an end that was never set.
        ({**set_end(7), "at": (datetime.now(UTC) + timedelta(days=2)).isoformat()}, 422),
        ({**set_end(7), "target": str(uuid4())}, 422),
    ):
        assert (await send(baby_api, row["id"], bad)).status_code == status, bad
    open_one = await create(baby_api, "contraction")
    stop = item("finish", 3)
    assert (await send(baby_api, open_one["id"], stop)).status_code == 200
    assert (await send(baby_api, open_one["id"], item("undo", 4, stop["id"]))).json()["data"]["end_at"] is None
    never_timed = await create(baby_api, "contraction", end_at=at(4))
    kicks = await create(baby_api, count=1, session_actions=[item("tap", 0)])
    for other in (open_one, never_timed, kicks):
        assert (await send(baby_api, other["id"], set_end(7))).status_code == 409
    # Many edits in a row never touch the stops' cap, and keep a bounded list of what they replaced.
    base = None
    for minute in range(6, 36):
        edit = set_end(minute, base)
        response = await send(baby_api, row["id"], edit)
        assert response.status_code == 200, response.text
        base = edit["id"]
    data = response.json()["data"]
    assert data["end_at"] == at(35) and len(data["session_actions"]) == 1 and len(data["end_set"]["earlier"]) == 20


@needs_database
async def test_four_phones_setting_an_end_at_once_leave_exactly_one(baby_api):
    row = await stopped_contraction(baby_api)
    edits = [set_end(6 + number) for number in range(4)]
    answers = await asyncio.gather(*(send(baby_api, row["id"], edit) for edit in edits))
    statuses = [answer.status_code for answer in answers]
    assert sorted(statuses) == [200, 409, 409, 409], [answer.text for answer in answers]
    winner = edits[statuses.index(200)]
    read = (await baby_api.client.get(f"{API}/records/{row['id']}", headers=GEN)).json()
    assert read["data"]["end_set"]["id"] == winner["id"] and read["data"]["end_at"] == winner["at"]
    assert read["revision"] == row["revision"] + 1


@needs_database
async def test_a_set_end_racing_a_late_stop_and_a_take_back_keeps_the_end_she_chose(baby_api):
    row = await stopped_contraction(baby_api)
    stop = row["data"]["session_actions"][0]["id"]
    # A second stop still standing, so in whatever order the three land, taking back the first never reopens it.
    other = await send(baby_api, row["id"], item("finish", 6))
    assert other.status_code == 200
    edit = set_end(7)
    answers = await asyncio.gather(
        send(baby_api, row["id"], edit), send(baby_api, row["id"], item("finish", 4)),
        send(baby_api, row["id"], item("undo", 9, stop)),
    )
    assert [answer.status_code for answer in answers] == [200, 200, 200], [answer.text for answer in answers]
    read = (await baby_api.client.get(f"{API}/records/{row['id']}", headers=GEN)).json()
    # None of the three was lost to another: each made its own revision.
    assert read["revision"] == other.json()["revision"] + 3 and len(read["data"]["session_actions"]) == 4
    assert read["data"]["end_at"] == at(7) and read["data"]["end_set"]["id"] == edit["id"]


def test_her_notes_on_a_contraction_are_optional_and_only_what_she_can_pick():
    """Strength and position (Leon, Dec 12): additive, omitted when unset, so older rows and their creation hashes don't change."""
    from pydantic import ValidationError

    from app.domains.baby.schemas import ContractionData

    assert ContractionData.model_validate({"end_at": at(1)}).model_dump(mode="json") == {"end_at": "2026-11-01T08:01:00+10:00"}
    noted = ContractionData.model_validate({"end_at": at(1), "strength": "strong", "position": "lying"}).model_dump(mode="json")
    assert noted["strength"] == "strong" and noted["position"] == "lying"
    # Null clears, as the app sends it.
    assert "strength" not in ContractionData.model_validate({"strength": None, "position": None}).model_dump(mode="json")
    for bad in ({"strength": "severe"}, {"strength": 3}, {"position": "sitting"}, {"pain": "strong"}):
        with pytest.raises(ValidationError):
            ContractionData.model_validate(bad)


@needs_database
async def test_her_notes_on_a_contraction_survive_stops_and_an_older_builds_edit_and_clear_only_when_she_clears_them(baby_api):
    await allow_new_kinds(baby_api)
    c = baby_api.client
    body = shared.payload("contraction", occurred_at=at(0), data={"position": "lying"})
    created = await c.post(f"{API}/records", headers=GEN, json=body)
    assert created.status_code == 200, created.text
    assert created.json()["data"]["position"] == "lying"
    stopped = (await send(baby_api, body["id"], item("finish", 1))).json()
    assert stopped["data"]["position"] == "lying" and stopped["data"]["end_at"] == at(1)
    # One tap after Stop: the new build sends the whole data with its strength.
    marked = await c.patch(f"{API}/records/{body['id']}", headers=GEN, json={"revision": stopped["revision"], "data": {**stopped["data"], "strength": "strong"}})
    assert marked.status_code == 200, marked.text
    assert marked.json()["data"]["strength"] == "strong" and marked.json()["data"]["end_at"] == at(1)
    # An older build knows neither field: its edit of the note leaves both as they were.
    older = await c.patch(f"{API}/records/{body['id']}", headers=GEN, json={
        "revision": marked.json()["revision"], "body": "Felt it in my back", "data": {"end_at": at(1)}})
    assert older.status_code == 200, older.text
    assert (older.json()["data"]["strength"], older.json()["data"]["position"], older.json()["body"]) == ("strong", "lying", "Felt it in my back")
    # A late stop from the other phone keeps them too.
    late = (await send(baby_api, body["id"], item("finish", 2))).json()
    assert (late["data"]["strength"], late["data"]["position"]) == ("strong", "lying")
    # Changed, then cleared: only what she sends changes.
    changed = await c.patch(f"{API}/records/{body['id']}", headers=GEN, json={"revision": late["revision"], "data": {**late["data"], "strength": "mild"}})
    assert changed.json()["data"]["strength"] == "mild"
    cleared = await c.patch(f"{API}/records/{body['id']}", headers=GEN, json={"revision": changed.json()["revision"], "data": {**changed.json()["data"], "strength": None}})
    assert cleared.status_code == 200, cleared.text
    assert "strength" not in cleared.json()["data"] and cleared.json()["data"]["position"] == "lying"
    # One logged by hand, without the timer, keeps them through an older edit as well.
    plain = await c.post(f"{API}/records", headers=GEN, json=shared.payload("contraction", occurred_at=at(5), data={"end_at": at(6), "strength": "medium"}))
    kept = await c.patch(f"{API}/records/{plain.json()['id']}", headers=GEN, json={"revision": plain.json()["revision"], "data": {"end_at": at(6)}})
    assert kept.status_code == 200, kept.text
    assert kept.json()["data"]["strength"] == "medium"
