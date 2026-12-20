"""A co-parent's tap reaches the other phone's Live Activity: registration, payloads, fan-out, and what APNs answers."""

import asyncio
import importlib
import json
import logging
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID, uuid4

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from pydantic import SecretStr
from sqlalchemy import select, text

from app.domains.baby import live_activity_push
from app.domains.baby.feeds import instant
from app.domains.baby.lifecycle import now
from app.domains.baby.live_activities import content_state, push_payload
from app.domains.baby.live_activity_push import LiveActivityWorker
from app.domains.baby.models import BabyRecord, BabySpaceMember
from app.domains.baby.share_models import BabyLiveActivityToken
from tests import test_baby_access as foundation
from tests import test_baby_care_credentials as credentials
from tests import test_baby_care_widget as widgets
from tests import test_baby_family_records as records

baby_api, family, widget, care = foundation.baby_api, foundation.family, credentials.widget, widgets.care
needs_database = foundation.pytestmark
migrated = pytest.mark.parametrize("baby_api", [80], indirect=True)
unmigrated = pytest.mark.parametrize("baby_api", [79], indirect=True)
migration = importlib.import_module("migrations.080_add_baby_live_activity_tokens")
API, CARE, PAUSE_READER = widgets.API, widgets.CARE, widgets.PAUSE_READER
TOKEN, ROTATED = "ab" * 80, "cd" * 80
TOPIC = "com.shimizutechnology.hafababy.push-type.liveactivity"
FIXTURES = Path(__file__).parent / "fixtures/live_activity"
APP_FIXTURES = (Path(__file__).parents[2] / "baby-mobile/plugins/__tests__/fixtures/live_activity/ended.json").parent
START = datetime(2026, 12, 21, 3, 0, tzinfo=UTC)
BINDING = {"space_id": uuid4(), "child_id": uuid4(), "generation": 7}


def action(kind, minutes, side=None):
    return {"id": str(uuid4()), "action": kind, "at": (START + timedelta(minutes=minutes)).isoformat(),
            **({"side": side} if side else {})}


def row(*actions, state="running", **changes):
    values = {**BINDING, "kind": "feeding", "deleted_at": None, "updated_at": START + timedelta(minutes=14),
              "title": "Secret title", "body": "Secret notes", "data": {"method": "breast", "state": state, "actions": list(actions)}}
    return SimpleNamespace(**{**values, **changes})


LEFT, SWITCH = action("start", 0, "left"), action("switch", 5, "right")
CASES = {
    "running": row(LEFT),
    "switched": row(LEFT, SWITCH),
    "paused": row(LEFT, SWITCH, action("pause", 8)),
    "ended": row(LEFT, SWITCH, action("pause", 8), action("resume", 10), action("finish", 12), state="finished"),
}


def seconds(minutes):
    """A moment this long after START, as Swift's default Date decoding reads it."""
    return (START - datetime(2001, 1, 1, tzinfo=UTC)).total_seconds() + minutes * 60


@pytest.mark.parametrize("name", CASES)
def test_the_fixtures_both_test_suites_read_are_the_exact_payloads(name):
    payload, final = push_payload(SimpleNamespace(**BINDING), CASES[name], START + timedelta(minutes=12))
    for folder in (FIXTURES, APP_FIXTURES):
        assert json.loads((folder / f"{name}.json").read_text()) == payload, folder
    assert final is (name == "ended")
    assert "Secret" not in json.dumps(payload) and payload["aps"]["content-state"]["childLabel"] == ""


def test_content_state_has_swifts_keys_dates_and_closed_totals():
    running = content_state(CASES["running"].data, START)
    assert running == {"side": "left", "startedAt": seconds(0), "sideStartedAt": seconds(0), "leftSeconds": 0.0,
                       "rightSeconds": 0.0, "staleAt": seconds(60), "childLabel": ""}
    paused = content_state(CASES["paused"].data, START)
    assert paused == {**running, "side": "right", "sideStartedAt": seconds(8), "leftSeconds": 300.0,
                      "rightSeconds": 180.0, "staleAt": seconds(60), "paused": True}
    ended = content_state(CASES["ended"].data, START)
    assert ended == {**running, "side": "right", "sideStartedAt": seconds(12), "leftSeconds": 300.0,
                     "rightSeconds": 300.0, "staleAt": seconds(62), "endedAt": seconds(12)}
    # A newer feed took over at minute 14: closed then, its running side included.
    superseded = row(LEFT, SWITCH, state="unknown_end")
    state = content_state(superseded.data, superseded.updated_at)
    assert state["endedAt"] == state["sideStartedAt"] == seconds(14) and state["rightSeconds"] == 540.0


@pytest.mark.parametrize("change", [
    {"deleted_at": START, "child_id": None, "data": {}}, {"child_id": uuid4()}, {"space_id": uuid4()}, {"generation": 8},
    {"data": {"method": "bottle", "amount": 60, "unit": "ml"}},
])
def test_a_feed_that_is_gone_from_this_phones_baby_takes_its_card_down_at_once_and_says_nothing(change):
    payload, final = push_payload(SimpleNamespace(**BINDING), row(LEFT, SWITCH, **change), START)
    aps = payload["aps"]
    assert final and aps["event"] == "end" and aps["dismissal-date"] < aps["timestamp"] == START.timestamp()
    assert aps["content-state"]["leftSeconds"] == aps["content-state"]["rightSeconds"] == 0
    assert set(aps["content-state"]) == set(content_state(CASES["ended"].data, START))


class Apns:
    """Stands in for APNs. Nothing can reach the real service."""

    def __init__(self):
        self.requests, self.answers, self.before = [], [], None

    async def handle(self, request):
        self.requests.append(request)
        if self.before:
            await self.before()
        answer = self.answers.pop(0) if self.answers else httpx.Response(200)
        if isinstance(answer, Exception):
            raise answer
        return answer

    @property
    def sent(self):
        return [json.loads(request.content)["aps"] for request in self.requests]


def refusal(status, reason, **headers):
    return httpx.Response(status, json={"reason": reason}, headers=headers)


@pytest.fixture
async def live(care, monkeypatch):
    """"other" started a feed on their phone and its card is registered. "owner" is the co-parent with the app."""
    key = ec.generate_private_key(ec.SECP256R1())
    pem = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
    for name, value in {"baby_live_activity_push_enabled": True, "apns_key_id": "KEY1234567", "apns_team_id": "TEAM123456",
                        "apns_private_key": SecretStr(pem.decode()), "apns_topic": TOPIC}.items():
        setattr(care.api.settings, name, value)
    monkeypatch.setattr(live_activity_push, "SPACING", timedelta(0))
    apns = Apns()
    worker = LiveActivityWorker(care.api.sessions, transport=httpx.MockTransport(apns.handle))
    client = care.api.client

    async def put(record_id, token=TOKEN, environment="sandbox", bearer=None):
        return await client.put(f"{CARE}/live-activities/{record_id}", headers=auth(bearer or care.credential),
                                json={"push_token": token, "apns_environment": environment})

    async def forget(record_id, bearer=None):
        return await client.delete(f"{CARE}/live-activities/{record_id}", headers=auth(bearer or care.credential))

    async def stored():
        async with care.api.sessions() as db:
            return list(await db.scalars(select(BabyLiveActivityToken).order_by(BabyLiveActivityToken.created_at)))

    async def due():
        async with care.api.sessions() as db:
            await db.execute(text("UPDATE baby_live_activity_tokens SET retry_at = now() - interval '1 second'"))
            await db.commit()

    record = (await care.log(widgets.feed("left", minutes_ago=20))).json()
    yield SimpleNamespace(**vars(care), apns=apns, worker=worker, put=put, forget=forget, stored=stored, due=due,
                          record=record, key=key)
    await worker.stop()


def auth(credential):
    return {"Authorization": "Bearer " + credential["token"]}


async def tapped(live, kind, minutes, **fields):
    body = widgets.feed_tap(live.record, kind, minutes, **fields)
    result = await live.app_tap(live.record["id"], "feed-action", body, reader=True)
    assert result.status_code == 200, result.text
    return body


@needs_database
@migrated
async def test_a_co_parents_taps_update_and_end_the_other_phones_card(live):
    assert (await live.put(live.record["id"])).status_code == 204
    assert not await live.worker.tick(), "The card already shows the feed as it started"
    for kind, minutes, fields in (("pause", 3, {}), ("resume", 5, {}), ("switch", 8, {"side": "right"})):
        body = await tapped(live, kind, minutes, **fields)
        assert await live.worker.tick()
        # The same tap again, and a pass with nothing new, send nothing.
        assert (await live.app_tap(live.record["id"], "feed-action", body, reader=True)).status_code == 200
        assert not await live.worker.tick()
    # From the widget's own route too.
    finish = widgets.feed_tap(live.record, "finish", 12)
    assert (await live.tap(live.record["id"], "feed-action", finish, reader=True)).status_code == 200
    assert await live.worker.tick()
    pause, resume, switch, end = live.apns.sent
    assert pause["event"] == resume["event"] == switch["event"] == "update"
    assert pause["content-state"]["paused"] is True and "stale-date" not in pause
    assert "paused" not in resume["content-state"] and resume["content-state"]["leftSeconds"] == 180
    assert switch["content-state"]["side"] == "right" and switch["content-state"]["leftSeconds"] == 360
    assert end["event"] == "end" and end["dismissal-date"] == end["timestamp"] + 120
    assert end["content-state"]["rightSeconds"] == 240 and end["content-state"]["endedAt"]
    assert await live.stored() == []

    request = live.apns.requests[0]
    assert str(request.url) == f"https://api.sandbox.push.apple.com/3/device/{TOKEN}"
    assert {name: request.headers[name] for name in ("apns-push-type", "apns-topic", "apns-priority")} == {
        "apns-push-type": "liveactivity", "apns-topic": TOPIC, "apns-priority": "10"}
    assert request.headers["content-type"] == "application/json"
    assert 0 < int(request.headers["apns-expiration"]) - now().timestamp() <= 900
    signed = request.headers["authorization"].removeprefix("bearer ")
    assert jwt.get_unverified_header(signed) == {"alg": "ES256", "kid": "KEY1234567", "typ": "JWT"}
    assert jwt.decode(signed, live.key.public_key(), algorithms=["ES256"])["iss"] == "TEAM123456"
    assert len({item.headers["authorization"] for item in live.apns.requests}) == 1


@needs_database
@migrated
@pytest.mark.parametrize("path", ["edit", "replace", "delete", "newer", "move", "start_time"])
async def test_every_other_way_a_feed_changes_reaches_the_card(live, path):
    assert (await live.put(live.record["id"])).status_code == 204
    client, headers = live.api.client, {**records.headers(live.family), **PAUSE_READER}
    url = f"{API}/records/{live.record['id']}"
    current = (await client.get(url, headers=headers)).json()
    patch = {"revision": current["revision"]}
    if path == "delete":
        result = await client.delete(url, headers=headers, params=patch)
    elif path == "newer":
        result = await live.app_save(widgets.app_record(live.child["id"], "feeding", widgets.feed("right")["data"],
                                                        occurred_at=widgets.at()))
    else:
        if path == "edit":  # Corrected by hand, which makes it a plain finished entry with no taps.
            patch["data"] = {"method": "breast", "side": "left", "duration_minutes": 10}
        elif path == "replace":
            patch["data"] = {"method": "bottle", "amount": 2, "unit": "oz", "contents": "breast_milk"}
        elif path == "start_time":
            patch["occurred_at"] = (instant(current["occurred_at"]) - timedelta(minutes=5)).isoformat()
        else:
            sibling = (await client.post(API + "/children", headers=headers, json={"name": "Two"})).json()
            patch["child_id"] = sibling["id"]
        result = await client.patch(url, headers=headers, json=patch)
    assert result.status_code in {200, 204}, result.text
    assert await live.worker.tick()
    [aps] = live.apns.sent
    if path == "start_time":
        assert aps["event"] == "update" and len(await live.stored()) == 1
    else:
        assert aps["event"] == "end" and await live.stored() == []
        # No finished timer to show for one deleted, moved or no longer timed: it goes at once.
        assert (aps["dismissal-date"] > aps["timestamp"]) is (path == "newer")


@needs_database
@migrated
async def test_the_running_worker_sends_within_moments_of_the_commit_and_off_sends_nothing(live):
    assert (await live.put(live.record["id"])).status_code == 204
    live.api.settings.baby_live_activity_push_enabled = False
    await live.worker.start()
    assert live.worker.task is None and not live.worker.watching
    await tapped(live, "pause", 3)
    await asyncio.sleep(0.3)
    assert live.apns.requests == []
    live.api.settings.baby_live_activity_push_enabled = True
    await live.worker.start()
    # Owed from before it started, as after a crash; then one that only the commit wakes it for.
    await until(lambda: len(live.apns.requests) == 1)
    await asyncio.sleep(0.5)
    await tapped(live, "resume", 5)
    await until(lambda: len(live.apns.requests) == 2)
    assert "paused" not in live.apns.sent[-1]["content-state"]


async def until(ready):
    async with asyncio.timeout(5):
        while not ready():
            await asyncio.sleep(0.02)


async def test_missing_or_bad_apns_settings_never_stop_the_api(monkeypatch, caplog):
    for key in (None, SecretStr("not-a-key-SECRET")):
        settings = SimpleNamespace(baby_api_enabled=True, baby_live_activity_push_enabled=True, apns_private_key=key,
                                   apns_team_id="T", apns_key_id="K", apns_topic=TOPIC)
        monkeypatch.setattr(live_activity_push.security, "get_settings", lambda settings=settings: settings)
        worker = LiveActivityWorker(None, transport=httpx.MockTransport(lambda request: httpx.Response(200)))
        await worker.start()
        assert worker.task is None
    assert "settings missing or invalid" in caplog.text and "SECRET" not in caplog.text


@needs_database
@migrated
@pytest.mark.parametrize("status,reason", [(400, "BadDeviceToken"), (410, "Unregistered"), (410, "ExpiredToken")])
async def test_a_token_apns_says_is_dead_is_removed(live, status, reason):
    await live.put(live.record["id"])
    await tapped(live, "pause", 3)
    live.apns.answers = [refusal(status, reason)]
    assert await live.worker.tick()
    assert await live.stored() == [] and len(live.apns.requests) == 1


@needs_database
@migrated
async def test_a_busy_apns_is_retried_with_the_feed_as_it_is_by_then_and_only_so_often(live):
    await live.put(live.record["id"])
    await tapped(live, "pause", 3)
    live.apns.answers = [refusal(429, "TooManyRequests", **{"Retry-After": "40"}), httpx.Response(500),
                         httpx.ConnectError("down")]
    assert await live.worker.tick()
    [token] = await live.stored()
    assert token.retry_at > now() + timedelta(seconds=30)
    assert not await live.worker.tick(), "Waits as long as APNs asked"
    for _ in range(2):
        await live.due()
        assert await live.worker.tick()
    # Stopped meanwhile: the retry ends the card and never shows the pause.
    await tapped(live, "finish", 6)
    await live.due()
    assert await live.worker.tick()
    assert [aps["event"] for aps in live.apns.sent] == ["update"] * 3 + ["end"]
    assert await live.stored() == []


@needs_database
@migrated
async def test_it_gives_up_after_a_bounded_number_of_tries_and_a_refused_payload_is_not_retried(live):
    await live.put(live.record["id"])
    await tapped(live, "pause", 3)
    live.apns.answers = [httpx.Response(503) for _ in range(40)]
    for _ in range(live_activity_push.MAX_ATTEMPTS + 4):
        await live.due()
        await live.worker.tick()
    assert len(live.apns.requests) == live_activity_push.MAX_ATTEMPTS
    # The next change tries again.
    live.apns.answers = [refusal(400, "BadExpirationDate")]
    await tapped(live, "resume", 5)
    assert await live.worker.tick() and not await live.worker.tick()
    assert len(await live.stored()) == 1


@needs_database
@migrated
async def test_one_activity_has_one_push_in_flight_and_a_token_rotated_meanwhile_gets_its_own(live):
    await live.put(live.record["id"])
    await tapped(live, "pause", 3)
    replica = LiveActivityWorker(live.api.sessions, transport=httpx.MockTransport(live.apns.handle))

    async def meanwhile():
        live.apns.before = None
        await tapped(live, "finish", 6)
        assert not await replica.tick()
        assert (await live.put(live.record["id"], ROTATED, "production")).status_code == 204

    live.apns.before = meanwhile
    assert await live.worker.tick()
    assert await live.worker.tick()
    assert [aps["event"] for aps in live.apns.sent] == ["update", "end"]
    assert str(live.apns.requests[-1].url) == f"https://api.push.apple.com/3/device/{ROTATED}"


@needs_database
@migrated
async def test_registering_replaces_a_rotated_token_and_catches_up_one_that_came_late(live):
    for token in (TOKEN, TOKEN, ROTATED.upper()):
        assert (await live.put(live.record["id"], token)).status_code == 204
    [row] = await live.stored()
    assert row.push_token == ROTATED and timedelta(hours=11) < row.expires_at - now() <= timedelta(hours=12)
    assert row.app_user_id == "other" and str(row.child_id) == live.child["id"] and row.space_id == live.family
    # Another phone, registered after the feed was paused, hears about it; the first is owed it too.
    await tapped(live, "pause", 3)
    second = (await live.issue(owner="owner")).json()
    assert (await live.put(live.record["id"], "ef" * 80, bearer=second)).status_code == 204
    assert await live.worker.tick()
    assert len(live.apns.requests) == 2 and all(aps["content-state"]["paused"] for aps in live.apns.sent)
    # Each phone forgets only its own, and again is the same.
    for _ in range(2):
        assert (await live.forget(live.record["id"], bearer=second)).status_code == 204
    assert [row.push_token for row in await live.stored()] == [ROTATED]


@needs_database
@migrated
async def test_a_token_registers_only_for_its_own_space_child_and_generation(live):
    client, headers = live.api.client, records.headers(live.family)
    sibling = (await client.post(API + "/children", headers=headers, json={"name": "Two"})).json()
    brother = (await live.issue(child_id=sibling["id"])).json()
    diaper = (await live.log(widgets.diaper())).json()
    # Another family's feed, and one that was never saved.
    async with live.api.sessions() as db:
        personal = await db.scalar(select(BabySpaceMember.space_id).where(
            BabySpaceMember.app_user_id == "owner", BabySpaceMember.space_id != live.family))
    own = records.headers(personal, generation=1)
    stranger = (await client.post(API + "/children", headers=own, json={"name": "Elsewhere"})).json()
    foreign = widgets.app_record(stranger["id"], "feeding", widgets.feed()["data"])
    assert (await client.post(API + "/records", headers=own, json=foreign)).status_code == 200
    answers = [await live.put(live.record["id"], bearer=brother), await live.put(foreign["id"]),
               await live.put(uuid4()), await live.put(diaper["id"])]
    assert {(answer.status_code, answer.text) for answer in answers} == {(404, '{"detail":"Item unavailable"}')}
    async with live.api.sessions() as db:
        stored = await db.get(BabyRecord, UUID(live.record["id"]))
        stored.generation = 6
        await db.commit()
    assert (await live.put(live.record["id"])).status_code == 404
    for bad in ({"token": "zz" * 40}, {"token": "abc"}, {"token": "a" * 33}, {"environment": "staging"}):
        assert (await live.put(live.record["id"], **bad)).status_code == 422
    forged = {"token": live.credential["token"][:-4] + "AAAA"}
    assert (await live.put(live.record["id"], bearer=forged)).status_code == 401
    assert await live.stored() == []


@needs_database
@migrated
@pytest.mark.parametrize("ending", ["sign_out", "installation", "leave", "child", "other_child", "erase"])
async def test_a_phone_that_loses_access_gets_nothing_more(live, ending):
    client, installation = live.api.client, uuid4()
    phone = (await live.issue(owner="other", installation=installation)).json()
    assert (await live.put(live.record["id"], bearer=phone)).status_code == 204
    theirs, owner = records.headers(live.family, "other"), records.headers(live.family)
    # Renewing the same binding keeps the card's token.
    phone = (await live.issue(owner="other", installation=installation)).json()
    assert len(await live.stored()) == 1
    if ending == "sign_out":
        result = await client.delete(CARE + "/credentials/self", headers=auth(phone))
    elif ending == "installation":
        result = await client.delete(f"{CARE}/credentials/{installation}", headers=theirs)
    elif ending == "leave":
        result = await client.post(f"{API}/family/{live.family}/leave", headers=theirs)
    elif ending == "child":
        children = (await client.get(API + "/children", headers=owner)).json()
        [child] = [item for item in (children if isinstance(children, list) else children["items"]) if item["id"] == live.child["id"]]
        result = await client.delete(f"{API}/children/{child['id']}", headers=owner, params={"revision": child["revision"]})
    elif ending == "other_child":
        sibling = (await client.post(API + "/children", headers=owner, json={"name": "Two"})).json()
        result = await live.issue(owner="other", installation=installation, child_id=sibling["id"])
    else:
        from app.domains.baby.care_credentials import erase_care_credentials

        async with live.api.sessions() as db:
            await erase_care_credentials(db, "other")
            await db.commit()
        result = SimpleNamespace(status_code=204)
    assert result.status_code in {200, 201, 204}, result.text
    assert await live.stored() == []
    if ending in {"sign_out", "installation", "leave", "erase"}:
        assert (await live.put(live.record["id"], bearer=phone)).status_code == 401


@needs_database
@migrated
async def test_no_name_note_or_token_reaches_a_log_or_a_payload(live, caplog):
    caplog.set_level(logging.DEBUG)
    current = (await live.api.client.get(f"{API}/records/{live.record['id']}", headers=records.headers(live.family))).json()
    noted = await live.api.client.patch(f"{API}/records/{live.record['id']}", headers=records.headers(live.family),
                                        json={"revision": current["revision"], "body": "Cluster feeding worry", "title": "Juniper feed"})
    assert noted.status_code == 200, noted.text
    await live.put(live.record["id"])
    live.apns.answers = [refusal(500, f"{TOKEN} echoed"), refusal(410, "Unregistered")]
    for _ in range(2):
        await live.due()
        assert await live.worker.tick()
    assert "Live Activity push gone: Unregistered" in caplog.text and "http_500" in caplog.text
    signed = live.apns.requests[0].headers["authorization"].removeprefix("bearer ")
    ours = "\n".join(record.getMessage() for record in caplog.records if not record.name.startswith("sqlalchemy"))
    sent = "".join(request.content.decode() for request in live.apns.requests)
    for private in ("Cluster", "Juniper", "Baby\"", live.record["id"], live.child["id"], "other"):
        assert private not in sent
    for private in ("Cluster", "Juniper", TOKEN, signed):
        assert private not in ours


@needs_database
@unmigrated
async def test_before_the_migration_registering_waits_and_everything_else_works(live):
    waiting = await live.put(live.record["id"])
    assert waiting.status_code == 503 and waiting.headers["retry-after"]
    assert (await live.forget(live.record["id"])).status_code == 204
    await tapped(live, "pause", 3)
    assert not await live.worker.tick() and await live.worker.next_delay() == live_activity_push.IDLE_SECONDS
    assert (await live.api.client.delete(CARE + "/credentials/self", headers=auth(live.credential))).status_code == 204


@needs_database
@unmigrated
async def test_migration_080_needs_079_and_a_restore_point_reruns_and_reverts(baby_api, monkeypatch):
    production = SimpleNamespace(baby_api_enabled=True, environment="production")
    monkeypatch.delenv("MIGRATION_080_RESTORE_POINT", raising=False)
    with pytest.raises(RuntimeError, match="MIGRATION_080_RESTORE_POINT"):
        await migration.run_migration(configured=production, migration_engine=baby_api.engine)
    monkeypatch.setenv("MIGRATION_080_RESTORE_POINT", "synthetic-restore-point")

    async def present():
        async with baby_api.sessions() as db:
            return (await db.scalar(text("SELECT to_regclass('public.baby_live_activity_tokens') IS NOT NULL")),
                    await db.scalar(text("SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version=80)")))

    for _ in range(2):
        for _ in range(2):
            await migration.run_migration(configured=production, migration_engine=baby_api.engine)
        assert await present() == (True, True)
        await migration.revert_migration(migration_engine=baby_api.engine)
        assert await present() == (False, False)
    async with baby_api.sessions() as db:
        await db.execute(text("DELETE FROM schema_migrations WHERE version=79"))
        await db.commit()
    with pytest.raises(RuntimeError, match="Baby079 must precede Baby080"):
        await migration.run_migration(configured=production, migration_engine=baby_api.engine)


LAPSED = "issued_at = now() - interval '31 days', last_used_at = NULL, expires_at = now() - interval '1 second'"


async def sql(live, statement, **values):
    async with live.api.sessions() as db:
        await db.execute(text(statement), values)
        await db.commit()


@needs_database
@migrated
async def test_a_member_removed_after_their_other_phone_renewed_gets_nothing_more(live):
    """The phone whose card it is lets its care token lapse; their other phone renews, which clears the lapsed one;
    then they're removed from the family, and the owner's next tap must not reach them."""
    assert (await live.put(live.record["id"])).status_code == 204
    await sql(live, f"UPDATE baby_care_credentials SET {LAPSED} WHERE id = :id",
              id=UUID(live.credential["credential_id"]))
    assert (await live.issue(owner="other")).status_code == 201
    assert await live.stored() == [], "The lapsed card went with its care token"
    removed = await live.api.client.delete(f"{API}/family/{live.family}/members/other",
                                           headers=records.headers(live.family))
    assert removed.status_code in {200, 204}, removed.text
    await tapped(live, "pause", 3)
    assert not await live.worker.tick()
    assert live.apns.requests == [] and await live.stored() == []


@needs_database
@migrated
@pytest.mark.parametrize("lapse", ["removed", "left", "expired", "revoked", "other_child", "other_generation", "gone"])
async def test_the_sender_itself_sends_only_to_an_active_member_with_a_matching_live_care_token(live, lapse):
    """Whatever path forgot to drop the token, the claim checks the membership and the care token as it sends."""
    assert (await live.put(live.record["id"])).status_code == 204
    member = "UPDATE baby_space_members SET status = :status WHERE space_id = :space AND app_user_id = 'other'"
    credential = "UPDATE baby_care_credentials SET {} WHERE id = :id"
    ids = {"id": UUID(live.credential["credential_id"])}
    if lapse in {"removed", "left"}:
        await sql(live, member, status=lapse, space=live.family)
    elif lapse == "expired":
        await sql(live, credential.format(LAPSED), **ids)
    elif lapse == "revoked":
        await sql(live, credential.format("revoked_at = now()"), **ids)
    elif lapse == "other_child":
        sibling = (await live.api.client.post(API + "/children", headers=records.headers(live.family),
                                              json={"name": "Two"})).json()
        await sql(live, credential.format("child_id = :child"), child=UUID(sibling["id"]), **ids)
    elif lapse == "other_generation":
        await sql(live, credential.format("generation = generation + 1"), **ids)
    else:
        await sql(live, "DELETE FROM baby_care_credentials WHERE id = :id", **ids)
    await tapped(live, "pause", 3)
    assert not await live.worker.tick()
    assert live.apns.requests == [] and await live.stored() == []


@needs_database
@migrated
async def test_a_worker_that_stalls_past_its_lease_cannot_settle_over_the_next_claim(live):
    await live.put(live.record["id"])
    await tapped(live, "pause", 3)
    replica = LiveActivityWorker(live.api.sessions, transport=httpx.MockTransport(live.apns.handle))
    stalled = asyncio.Event()

    async def meanwhile():
        # The first send hangs past its lease; another replica claims the token and sends the newer feed.
        live.apns.before = None
        await tapped(live, "resume", 5)
        await live.due()
        assert await replica.tick()
        [token] = await live.stored()
        assert token.sent_revision == live_revision[0] + 1
        # Claimed again, and still in flight there: the stalled one must not touch that lease either.
        await tapped(live, "switch", 8, side="right")
        await live.due()
        live.apns.before = hang
        replica_task.append(asyncio.create_task(replica.tick()))
        await stalled.wait()

    async def hang():
        live.apns.before = None
        stalled.set()
        await release.wait()

    live_revision, replica_task, release = [], [], asyncio.Event()
    async with live.api.sessions() as db:
        live_revision.append((await db.get(BabyRecord, UUID(live.record["id"]))).revision)
    live.apns.before = meanwhile
    assert await live.worker.tick()
    [token] = await live.stored()
    async with live.api.sessions() as db:
        current = (await db.get(BabyRecord, UUID(live.record["id"]))).revision
    assert token.sent_revision == live_revision[0] + 1 < current, "Never back to the first claim's revision"
    assert token.retry_at > now() + timedelta(seconds=20), "The replica's lease stands"
    release.set()
    assert await replica_task[0]
    [token] = await live.stored()
    assert token.sent_revision == current and token.lease_token is None
    await live.due()
    assert not await live.worker.tick()
    assert [aps["content-state"].get("paused", False) for aps in live.apns.sent] == [True, False, False]


@needs_database
@migrated
async def test_tries_count_per_change_and_a_final_end_keeps_trying(live):
    await live.put(live.record["id"])
    await tapped(live, "pause", 3)
    live.apns.answers = [httpx.Response(503) for _ in range(40)]
    for _ in range(live_activity_push.MAX_ATTEMPTS - 1):
        await live.due()
        assert await live.worker.tick()
    # A new change starts its own count, rather than being given up on after one try.
    await tapped(live, "resume", 5)
    for _ in range(2):
        await live.due()
        assert await live.worker.tick()
    [token] = await live.stored()
    assert token.attempts == 2 and token.sent_revision < token.attempt_revision
    # Its waits grow to the cap.
    assert [live_activity_push.backoff_seconds(n) for n in range(1, 9)] == [10, 20, 40, 80, 160, 300, 300, 300]
    # An end is tried well past that, since nothing else takes the card down.
    await tapped(live, "finish", 6)
    for _ in range(live_activity_push.MAX_ATTEMPTS + 3):
        await live.due()
        assert await live.worker.tick()
    [token] = await live.stored()
    assert token.attempts == live_activity_push.MAX_ATTEMPTS + 3 and token.sent_revision < token.attempt_revision
    live.apns.answers = []
    await live.due()
    assert await live.worker.tick()
    assert live.apns.sent[-1]["event"] == "end" and await live.stored() == []


@needs_database
@migrated
async def test_two_people_on_one_phone_each_keep_their_own_card(live):
    installation = uuid4()
    theirs = (await live.issue(owner="other", installation=installation)).json()
    mine = (await live.issue(owner="owner", installation=installation)).json()
    assert (await live.put(live.record["id"], TOKEN, bearer=theirs)).status_code == 204
    assert (await live.put(live.record["id"], ROTATED, bearer=mine)).status_code == 204
    assert {(row.app_user_id, row.push_token) for row in await live.stored()} == {("other", TOKEN), ("owner", ROTATED)}
    assert (await live.forget(live.record["id"], bearer=mine)).status_code == 204
    assert [(row.app_user_id, row.push_token) for row in await live.stored()] == [("other", TOKEN)]


@needs_database
@migrated
async def test_registering_clears_only_this_phones_expired_tokens(live):
    other_phone = (await live.issue(owner="owner")).json()
    second_feed = (await live.log(widgets.feed("right", minutes_ago=5))).json()
    assert (await live.put(live.record["id"], bearer=other_phone)).status_code == 204
    assert (await live.put(second_feed["id"])).status_code == 204
    await sql(live, "UPDATE baby_live_activity_tokens SET expires_at = now() - interval '1 second'")
    assert (await live.put(live.record["id"], ROTATED)).status_code == 204
    assert sorted((row.app_user_id, str(row.record_id)) for row in await live.stored()) == sorted(
        [("owner", live.record["id"]), ("other", live.record["id"])])


@needs_database
@migrated
async def test_only_a_change_owed_to_a_phone_wakes_the_sender(live):
    live.worker.watch()
    assert (await live.put(live.record["id"])).status_code == 204
    assert not live.worker.event.is_set(), "The card already shows the feed as it started"
    await tapped(live, "pause", 3)
    assert live.worker.event.is_set()
    live.worker.event.clear()
    assert (await live.put(live.record["id"], ROTATED)).status_code == 204
    assert live.worker.event.is_set(), "A token rotated while behind is owed the pause"
    live.worker.event.clear()
    assert await live.worker.tick() and not await live.worker.tick()
    assert not live.worker.event.is_set(), "Its own lease and settle writes"
    assert (await live.put(live.record["id"], TOKEN)).status_code == 204
    assert not live.worker.event.is_set()
    live.worker.unwatch()


@pytest.mark.parametrize("missing", ["apns_key_id", "apns_team_id", "apns_topic"])
async def test_an_empty_apns_identifier_keeps_the_sender_off(monkeypatch, caplog, missing):
    key = ec.generate_private_key(ec.SECP256R1()).private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
    values = {"apns_key_id": "K", "apns_team_id": "T", "apns_topic": TOPIC, missing: " "}
    settings = SimpleNamespace(baby_api_enabled=True, baby_live_activity_push_enabled=True,
                               apns_private_key=SecretStr(key), **values)
    monkeypatch.setattr(live_activity_push.security, "get_settings", lambda: settings)
    worker = LiveActivityWorker(None, transport=httpx.MockTransport(lambda request: httpx.Response(200)))
    await worker.start()
    assert worker.task is None and "settings missing" in caplog.text


class Closing(httpx.AsyncBaseTransport):
    """Answers with a body that fails halfway, and records what it closed."""

    def __init__(self):
        self.closed, self.responses = False, []

    async def handle_async_request(self, request):
        stream = Broken()
        self.responses.append(stream)
        return httpx.Response(500, stream=stream)

    async def aclose(self):
        self.closed = True


class Broken(httpx.AsyncByteStream):
    closed = False

    async def __aiter__(self):
        raise httpx.ReadError("cut off")
        yield b""

    async def aclose(self):
        self.closed = True


async def test_a_response_is_closed_even_when_reading_it_fails_and_stop_closes_the_transport(monkeypatch):
    key = ec.generate_private_key(ec.SECP256R1()).private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
    settings = SimpleNamespace(baby_api_enabled=True, baby_live_activity_push_enabled=False, apns_key_id="K",
                               apns_team_id="T", apns_topic=TOPIC, apns_private_key=SecretStr(key))
    monkeypatch.setattr(live_activity_push.security, "get_settings", lambda: settings)
    transport = Closing()
    worker = LiveActivityWorker(None, transport=transport)
    push = live_activity_push.Push(uuid4(), TOKEN, "sandbox", 2, 1, {"aps": {}}, False, uuid4())
    assert (await worker.apns.send(push))[0] == "retry"
    assert transport.responses[0].closed
    await worker.stop()
    assert transport.closed
