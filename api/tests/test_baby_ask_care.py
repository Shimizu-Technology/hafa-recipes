"""#1211: Ask answers care and milestone questions for the chosen child, with dates, time zone, units and coverage."""

import json
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest

from app.domains.baby import ask_care, ask_tools
from app.domains.baby.ask_care import (
    END_NOT_USABLE,
    IN_PROGRESS,
    LOGGED,
    NONE_LOGGED,
    SOURCE_LIMIT,
    care_details,
    feed_details,
    observe,
    range_totals,
)
from app.domains.baby.ask_child import Focus
from app.domains.baby.ask_tools import (
    NOT_AVAILABLE,
    NOT_THIS_CHILD,
    RESULT_CHARS,
    TOOL_GUIDE,
    fitted,
    output_chars,
    permissions_for,
)
from app.domains.baby.models import BabyRecord
from app.domains.baby.stats import care_stats, custom_days, last_days, summarize
from tests import test_baby_access as foundation
from tests import test_baby_family_records as records
from tests.test_baby_ask_child import a_family, ask, consent, provider_saw, tool_outputs
from tests.test_baby_ask_tools import GUAM, add, add_child, family_setup, make_tools, run
from tests.test_baby_ask_v2 import answered, stub, tool_call  # noqa: F401

baby_api, family, needs_database = foundation.baby_api, foundation.family, foundation.pytestmark
API = "/api/v1/baby"
QUESTION = "When was the last feed, and what milestones has she had?"


def ago(**delta):
    return (datetime.now(GUAM) - timedelta(**delta)).isoformat()


def packs(stub):  # noqa: F811
    """Each context_pack the model was sent, on either path, in order."""
    found = []
    for body in stub.sent:
        for item in body.get("input") or body.get("messages") or []:
            try:
                content = json.loads(item.get("content") or "")
            except (TypeError, ValueError):
                continue
            if isinstance(content, dict) and "context_pack" in content:
                found.append(content["context_pack"])
    return found


def chosen(tools, child, personal):
    tools.focus = Focus(UUID(child) if child else None, True, personal_space=personal)
    return tools


async def set_data(baby_api, record_id, **changes):
    async with baby_api.sessions() as db:
        row = await db.get(BabyRecord, UUID(record_id))
        row.data = {**row.data, **changes}
        await db.commit()


LOG_TOOLS = {"day_log", "care_stats", "events", "latest_care"}


@pytest.mark.parametrize(("question", "milestones", "logs"), [
    ("When did she first crawl?", True, False),
    ("Has Ana rolled over yet?", True, False),
    ("Her first smile?", True, False),
    ("Which milestones have we logged?", True, False),
    ("How is she doing with her teeth?", True, False),
    ("Did we log medicine while she was teething?", True, True),
    ("Is she teething?", True, False),
    ("Any firsts this month?", True, False),
    ("What happened this month?", True, True),
    ("When was her first smile, and when did she last feed?", True, True),
    ("How much did she drink today?", True, True),
    ("What did my post say about first trimester tips?", False, False),
])
def test_milestone_words_offer_milestones_and_only_care_words_offer_logs(question, milestones, logs):
    assert ("logs" in permissions_for(question)) is logs
    offered = {tool["name"] for tool in make_tools(question=question).request_fields(True)["tools"]}
    assert ("milestones" in offered) is milestones
    assert (LOG_TOOLS & offered) == (LOG_TOOLS if logs else set())


@pytest.mark.parametrize("name", ["day_log", "care_stats", "latest_care", "events"])
async def test_a_milestone_only_question_cannot_run_a_log_read(name):
    arguments = {"day_log": {"date": "2026-12-01", "child_id": None}, "latest_care": {"child_id": None},
                 "care_stats": {"range": "7d", "from_date": None, "to_date": None, "child_id": None},
                 "events": {"from_date": "2026-12-01", "to_date": "2026-12-01", "child_id": None}}[name]
    tools = make_tools(question="Her first smile?")
    # Refused before anything is read: no database is touched.
    assert await tools.call(None, "owner", {"name": name, "arguments": json.dumps(arguments)}) == {"error": NOT_AVAILABLE}


def test_the_model_is_never_told_a_failed_read_means_nothing_was_logged():
    assert "found nothing" not in TOOL_GUIDE and "never that nothing was logged" in TOOL_GUIDE


NOW = datetime(2026, 12, 16, 2, tzinfo=UTC)  # Noon in Guam.


def local(day, hour, minute=0):
    return datetime(2026, 12, day, hour, minute, tzinfo=GUAM)


def row(kind, at, revision=1, **data):
    return SimpleNamespace(id=uuid4(), kind=kind, occurred_at=at, data=data, space_id=uuid4(), generation=1, revision=revision)


async def totals_from(monkeypatch, rows, tools=None, stats_range=None):
    async def fake_rows(*_, **__):
        return sorted(rows, key=lambda item: item.occurred_at, reverse=True)

    monkeypatch.setattr(ask_care, "care_rows", fake_rows)
    tools = tools or make_tools()
    return tools, await range_totals(tools, None, "owner", uuid4(), stats_range or last_days(7, GUAM, NOW))


async def test_a_sleep_still_going_from_yesterday_is_pending_not_nothing_logged(monkeypatch):
    _, result = await totals_from(monkeypatch, [row("sleep", local(15, 21))])
    sleep = result["coverage"]["sleep"]
    assert result["sleep"]["sleeps"] == 0 and result["sleep"]["total_minutes"] == 0
    assert sleep["status"] == IN_PROGRESS and sleep["in_progress"] == 1
    assert sleep["days_with_sleep_in_progress"] == ["2026-12-15", "2026-12-16"]
    assert "2026-12-15" not in sleep["finished_days_with_nothing_logged"]
    assert "2026-12-14" in sleep["finished_days_with_nothing_logged"]


async def test_sleep_presence_is_by_day_whatever_its_minutes(monkeypatch):
    across = row("sleep", local(12, 23), end_at=local(13, 1).isoformat())
    zero = row("sleep", local(14, 3), end_at=local(14, 3).isoformat())
    _, result = await totals_from(monkeypatch, [across, zero])
    sleep, days = result["coverage"]["sleep"], {day["date"]: day for day in result["days"]}
    # A finished sleep across midnight is minutes on both days.
    assert (days["2026-12-12"]["sleep"]["total_minutes"], days["2026-12-13"]["sleep"]["total_minutes"]) == (60, 60)
    assert sleep["status"] == LOGGED and sleep["end_not_usable"] == 1
    # A zero-length sleep adds no minutes, but the day had a sleep logged: not the same as none.
    assert days["2026-12-14"]["sleep"]["total_minutes"] == 0 and sleep["days_with_end_not_usable"] == ["2026-12-14"]
    assert not {"2026-12-12", "2026-12-13", "2026-12-14"} & set(sleep["finished_days_with_nothing_logged"])
    assert sleep["days_with_sleep_in_progress"] == []


@pytest.mark.parametrize(("rows", "status"), [
    ([], NONE_LOGGED),
    ([row("sleep", local(14, 3), end_at="not a time")], END_NOT_USABLE),
    ([row("sleep", local(16, 9))], IN_PROGRESS),
    ([row("sleep", local(16, 9)), row("sleep", local(15, 9), end_at=local(15, 10).isoformat())], LOGGED),
])
async def test_each_sleep_status_is_distinct(monkeypatch, rows, status):
    assert (await totals_from(monkeypatch, rows))[1]["coverage"]["sleep"]["status"] == status


async def test_a_running_feed_counts_its_day_and_says_it_is_going(monkeypatch):
    _, result = await totals_from(monkeypatch, [row("feeding", local(15, 23, 50), method="breast", side="left", state="running")])
    feeding = result["coverage"]["feeding"]
    assert feeding["in_progress"] == 1 and "2026-12-15" not in feeding["finished_days_with_nothing_logged"]


async def test_totals_cite_a_bounded_set_of_the_logs_they_count_and_keep_ids_out_of_the_totals(monkeypatch):
    feeds = [row("feeding", local(16, 11) - timedelta(minutes=10 * n), method="bottle", amount=3, unit="oz")
             for n in range(SOURCE_LIMIT + 2)]
    before = row("feeding", local(8, 9), method="bottle", amount=9, unit="oz")  # Before the range: not counted.
    going = row("sleep", local(8, 22))  # Began before the range and still going into it.
    tools, result = await totals_from(monkeypatch, [*feeds, before, going])
    sources = result.pop("sources")
    assert sources["per_kind_limit"] == SOURCE_LIMIT and sources["all_shown"] is False
    assert [item["record_id"] for item in sources["records"] if item["kind"] == "feeding"] == [str(item.id) for item in feeds[:SOURCE_LIMIT]]
    assert [item["record_id"] for item in sources["records"] if item["kind"] == "sleep"] == [str(going.id)]
    assert str(before.id) not in tools.citable
    first = sources["records"][0]
    assert set(first) == {"record_id", "kind", "at", "summary"} and first["summary"] == "Bottle · 3 oz" and first["at"].endswith("+10:00")
    cited = tools.citable[first["record_id"]]
    assert (cited["kind"], cited["title"], cited["excerpt"]) == ("feeding", "Feeding", "Bottle · 3 oz")
    assert tools.displays[first["record_id"]] == "Bottle · 3 oz" and not tools.notes and not tools.logged
    # Every id is under sources. The totals, days and coverage carry none.
    totals = json.dumps(result, default=str)
    assert not any(str(item.id) in totals for item in [*feeds, before, going])
    assert result["sleep"]["in_progress_since"] == [local(8, 22).isoformat()] and "open" not in result["sleep"]


async def test_a_log_read_twice_keeps_the_revision_first_read_in_either_order(monkeypatch):
    bottle = row("feeding", local(16, 9), method="bottle", amount=3, unit="oz")
    corrected = SimpleNamespace(**{**vars(bottle), "revision": 2, "data": {**bottle.data, "amount": 4}})
    # Something else read it first, then the totals read it after another phone's correction.
    tools = make_tools()
    observe(tools, bottle)
    tools, result = await totals_from(monkeypatch, [corrected], tools)
    assert result["feeding"]["bottle_oz"] == 4 and tools.tracked["records"][bottle.id][2] == 1
    # The totals first, then another read of the corrected log.
    tools, result = await totals_from(monkeypatch, [bottle])
    observe(tools, corrected)
    assert result["feeding"]["bottle_oz"] == 3 and tools.tracked["records"][bottle.id][2] == 1


async def test_a_sleep_with_no_usable_end_is_cited_without_a_made_up_length(monkeypatch):
    zero = row("sleep", local(14, 3), end_at=local(14, 3).isoformat())
    tools, result = await totals_from(monkeypatch, [zero])
    assert result["coverage"]["sleep"]["status"] == END_NOT_USABLE and result["sleep"]["total_minutes"] == 0
    assert result["sources"]["records"][0]["summary"] == "Sleep"
    assert tools.citable[str(zero.id)]["excerpt"] == tools.displays[str(zero.id)] == "Sleep"
    # latest_care says the same: logged, with an end it can't count, and no minutes.
    assert care_details("sleep", zero.data, zero.occurred_at, GUAM) == (LOGGED, {"end": "not_usable"})
    # A sleep with a usable end still shows its length.
    tools, result = await totals_from(monkeypatch, [row("sleep", local(14, 3), end_at=local(14, 4).isoformat())])
    assert result["coverage"]["sleep"]["status"] == LOGGED and result["sources"]["records"][0]["summary"] == "Sleep · 1 h"


def test_daily_detail_label_counts_toward_the_transport_limit(monkeypatch):
    result = summarize([], last_days(7, GUAM, NOW), GUAM, checkup=True)
    limit = output_chars(result)
    monkeypatch.setattr(ask_tools, "RESULT_CHARS", limit)
    shown = fitted(result)
    assert shown["daily_detail"] == "compact" and output_chars(shown) <= limit


def test_a_sparse_92_day_range_keeps_its_totals_coverage_and_sources_within_the_result_limit():
    stats_range = custom_days(NOW.date() - timedelta(days=91), NOW.date(), GUAM, NOW)
    result = summarize([], stats_range, GUAM, checkup=True)
    every_day = [day["date"] for day in result["days"]]
    result |= {
        "time_zone": "Pacific/Guam", "units": ask_care.UNITS, "child_id": str(uuid4()),
        "coverage": {"all_logs_counted": True, "today_is_partial": True,
                     **{kind: {"status": NONE_LOGGED, "finished_days_with_nothing_logged": every_day[:-1]}
                        for kind in ("feeding", "diapers", "sleep")}},
        "sources": {"records": [{"record_id": str(uuid4()), "kind": "feeding", "at": "2026-12-16T09:00:00+10:00",
                                 "summary": "Bottle · 3 oz"}] * 3 * SOURCE_LIMIT, "per_kind_limit": SOURCE_LIMIT, "all_shown": True},
    }
    assert output_chars(result) > RESULT_CHARS  # Every day in full would be refused as too large.
    shown = fitted(result)
    assert output_chars(shown) <= RESULT_CHARS and shown["daily_detail"] in {"compact", "omitted"}
    for key in ("feeding", "diapers", "sleep", "complete", "units", "coverage", "sources", "range"):
        assert shown[key] == result[key], key
    if shown["daily_detail"] == "compact":
        assert [day["date"] for day in shown["days"]] == every_day
    small = fitted(summarize([], last_days(7, GUAM, NOW), GUAM, checkup=True))
    assert small["daily_detail"] == "full" and len(small["days"]) == 8


def test_a_missing_amount_or_duration_is_never_zero():
    assert feed_details({"method": "bottle"}) == {"method": "bottle", "amount": "not_logged", "unit": None, "contents": None}
    assert feed_details({"method": "bottle", "amount": 0, "unit": "oz"})["amount"] == 0
    # Stored amounts with no unit are what the app and the totals show as mL.
    assert feed_details({"method": "bottle", "amount": 90})["unit"] == "ml"
    assert feed_details({"method": "breast", "side": "left", "state": "unknown_end"})["duration_minutes"] == "end_not_logged"
    assert feed_details({"method": "breast", "side": "left"})["duration_minutes"] == "not_logged"
    at = datetime(2026, 12, 1, 1, tzinfo=UTC)
    assert care_details("feeding", {"method": "breast", "state": "running"}, at, GUAM)[0] == IN_PROGRESS
    assert care_details("sleep", {}, at, GUAM) == (IN_PROGRESS, {})
    assert care_details("sleep", {"end_at": "2026-12-01T02:30:00+00:00"}, at, GUAM) == (
        LOGGED, {"end": "2026-12-01T12:30:00+10:00", "minutes": 90.0})
    assert care_details("sleep", {"end_at": "not a time"}, at, GUAM) == (LOGGED, {"end": "not_usable"})


async def siblings(baby_api, family):
    mine, _ = await family_setup(baby_api)
    shared = records.headers(family)
    ana, bea = await add_child(baby_api, shared, name="Ana"), await add_child(baby_api, shared, name="Bea")
    return mine, shared, ana, bea


@needs_database
async def test_latest_care_reads_only_the_chosen_child_before_and_after_an_assignment(baby_api, family):
    mine, shared, ana, bea = await siblings(baby_api, family)
    bottle = await add(baby_api, shared, kind="feeding", title="Bottle", child_id=ana, occurred_at=ago(hours=3),
                       data={"method": "bottle", "amount": 3, "unit": "oz"})
    running = await add(baby_api, shared, kind="feeding", title="Feed", child_id=bea, occurred_at=ago(minutes=20),
                        data={"method": "breast", "side": "left"})
    await set_data(baby_api, running, state="running")
    earlier = await add(baby_api, shared, kind="feeding", title="Feed", child_id=bea, occurred_at=ago(hours=4),
                        data={"method": "breast", "side": "right", "duration_minutes": 12})
    loose = await add(baby_api, shared, kind="diaper", title="Diaper", occurred_at=ago(hours=1), data={"type": "wet"})

    for_ana = await run(baby_api, chosen(make_tools(personal=mine, family_on=True, question=QUESTION), ana, mine), "latest_care", child_id=None)
    assert for_ana["time_zone"] == "Pacific/Guam" and for_ana["child_id"] == ana and "sync" in for_ana["coverage"]
    feed = for_ana["feeding"]
    assert (feed["status"], feed["record_id"], feed["amount"], feed["unit"]) == (LOGGED, bottle, 3, "oz")
    assert feed["at"].endswith("+10:00") and 2.9 <= feed["hours_ago"] <= 3.1
    # The diaper nobody was given is no child's latest, and nothing logged is not zero.
    assert for_ana["diaper"] == {"status": NONE_LOGGED} and for_ana["sleep"] == {"status": NONE_LOGGED}
    assert running not in json.dumps(for_ana) and loose not in json.dumps(for_ana)

    tools = chosen(make_tools(personal=mine, family_on=True, question=QUESTION), bea, mine)
    for_bea = await run(baby_api, tools, "latest_care", child_id=bea)
    assert (for_bea["feeding"]["status"], for_bea["feeding"]["record_id"]) == (IN_PROGRESS, running)
    assert (for_bea["feeding"]["previous"]["record_id"], for_bea["feeding"]["previous"]["duration_minutes"]) == (earlier, 12)
    assert {running, earlier} <= set(tools.citable) and bottle not in tools.citable
    # A sibling, or logs nobody was given, are not this question's to read.
    assert await run(baby_api, tools, "latest_care", child_id=ana) == {"error": NOT_THIS_CHILD}
    assert await run(baby_api, tools, "latest_care", child_id="none") == {"error": NOT_THIS_CHILD}
    assert loose not in tools.citable

    assigned = await baby_api.client.patch(f"{API}/records/{loose}", headers=shared, json={"revision": 1, "child_id": bea})
    assert assigned.status_code == 200, assigned.text
    after = chosen(make_tools(personal=mine, family_on=True, question=QUESTION), bea, mine)
    assert (await run(baby_api, after, "latest_care", child_id=None))["diaper"]["record_id"] == loose
    again = chosen(make_tools(personal=mine, family_on=True, question=QUESTION), ana, mine)
    assert (await run(baby_api, again, "latest_care", child_id=None))["diaper"] == {"status": NONE_LOGGED}


@needs_database
async def test_with_no_child_chosen_care_reads_ask_or_refuse(baby_api, family):
    mine, shared, ana, _ = await siblings(baby_api, family)
    await add(baby_api, shared, kind="feeding", title="Bottle", child_id=ana, occurred_at=ago(hours=1),
              data={"method": "bottle", "amount": 90, "unit": "ml"})
    unscoped = make_tools(personal=mine, family_on=True, question=QUESTION)
    for name in ("latest_care", "milestones"):
        arguments = {"child_id": None} if name == "latest_care" else {"child_id": None, "from_date": None, "to_date": None}
        result = await run(baby_api, unscoped, name, **arguments)
        assert result["error"] == "choose_child" and {child["name"] for child in result["children"]} == {"Ana", "Bea"}
        # Child reads switched off: a scoped question with no child reads nobody's logs.
        assert await run(baby_api, chosen(make_tools(personal=mine, family_on=True, question=QUESTION), None, mine), name, **arguments) == {
            "error": NOT_THIS_CHILD}


@needs_database
async def test_totals_say_what_they_could_not_count_and_keep_the_stats_numbers(baby_api, family):
    mine, shared, ana, bea = await siblings(baby_api, family)
    feeds = [
        {"method": "bottle", "amount": 3, "unit": "oz"},
        {"method": "bottle", "amount": 90, "unit": "ml"},
        {"method": "bottle"},
        {"method": "breast", "side": "left", "duration_minutes": 10},
        {"method": "breast", "side": "right"},
    ]
    ids = [await add(baby_api, shared, kind="feeding", title="Feed", child_id=ana, body="ANA_NOTE", occurred_at=ago(hours=hours), data=data)
           for hours, data in enumerate(feeds, start=1)]
    ended = await add(baby_api, shared, kind="feeding", title="Feed", child_id=ana, occurred_at=ago(hours=7), data={"method": "breast", "side": "left"})
    await set_data(baby_api, ended, state="unknown_end")
    going = await add(baby_api, shared, kind="feeding", title="Feed", child_id=ana, occurred_at=ago(minutes=5), data={"method": "breast", "side": "left"})
    await set_data(baby_api, going, state="running")
    sibling = await add(baby_api, shared, kind="diaper", title="Sibling", child_id=bea, occurred_at=ago(hours=2), data={"type": "dirty"})
    loose = await add(baby_api, shared, kind="diaper", title="Loose", occurred_at=ago(hours=2), data={"type": "dirty"})

    tools = chosen(make_tools(personal=mine, family_on=True, question=QUESTION), ana, mine)
    result = await run(baby_api, tools, "care_stats", range="7d", from_date=None, to_date=None, child_id=None)
    async with baby_api.sessions() as db:
        owner = await tools.scope(db)
        service = await care_stats(db, owner, tools.generation, UUID(ana), GUAM, last_days(7, GUAM, datetime.now(UTC)), checkup=True)
    assert result["feeding"] == service["feeding"] and result["days"] == service["days"]
    assert (result["feeding"]["bottle_oz"], result["feeding"]["bottle_ml"]) == (3, 90)
    assert result["time_zone"] == "Pacific/Guam" and "never converted" in result["units"]["bottle"]
    coverage = result["coverage"]
    assert coverage["feeding"] | {"finished_days_with_nothing_logged": None} == {
        "status": LOGGED, "finished_days_with_nothing_logged": None, "in_progress": 1,
        "bottles_without_amount": 1, "breast_feeds_without_duration": 2,
    }
    # The sibling's and the unassigned diapers are not Ana's: none logged, and every finished day unknown.
    assert result["diapers"]["count"] == 0 and coverage["diapers"]["status"] == NONE_LOGGED
    assert len(coverage["diapers"]["finished_days_with_nothing_logged"]) == 7
    assert coverage["today_is_partial"] is True and coverage["all_logs_counted"] is True
    assert coverage["sleep"] == {"status": NONE_LOGGED, "finished_days_with_nothing_logged": coverage["sleep"]["finished_days_with_nothing_logged"],
                                 "days_with_sleep_in_progress": [], "days_with_end_not_usable": [], "in_progress": 0, "end_not_usable": 0}
    # Each counted feed is citable by id under sources, with what the totals read and none of the notes.
    assert {item["record_id"] for item in result["sources"]["records"]} == {*ids, ended, going}
    assert result["sources"]["all_shown"] is True and result["daily_detail"] == "full"
    assert {*ids, ended, going} <= set(tools.citable) and not {sibling, loose} & set(tools.citable)
    assert "ANA_NOTE" not in json.dumps(result) + json.dumps(tools.citable) + json.dumps(tools.displays)
    assert not set(tools.notes) & {*ids, ended, going}
    aggregate = json.dumps({key: value for key, value in result.items() if key != "sources"})
    assert not any(identifier in aggregate for identifier in (*ids, ended, going, sibling, loose))


@needs_database
async def test_milestones_are_the_chosen_childs_dated_and_cited(baby_api, family):
    mine, shared, ana, bea = await siblings(baby_api, family)
    baby_api.settings.baby_new_kinds_enabled = True
    rolled = await add(baby_api, shared, kind="milestone", title="Rolls over", child_id=ana,
                       occurred_at="2026-10-02T09:00:00+10:00", data={"milestone_id": "rolls_over"})
    bath = await add(baby_api, shared, kind="milestone", title="First bath", child_id=ana,
                     occurred_at="2026-09-20T23:30:00+10:00", data={})
    walked = await add(baby_api, shared, kind="milestone", title="Walks", child_id=bea,
                       occurred_at="2026-10-05T09:00:00+10:00", data={"milestone_id": "walks"})
    tools = chosen(make_tools(personal=mine, family_on=True, question=QUESTION), ana, mine)
    result = await run(baby_api, tools, "milestones", child_id=None, from_date=None, to_date=None)
    assert [(item["record_id"], item["date"], item["type"]) for item in result["milestones"]] == [
        (rolled, "2026-10-02", "cdc"), (bath, "2026-09-20", "named_first")]
    assert result["status"] == LOGGED and result["all_shown"] is True and result["time_zone"] == "Pacific/Guam"
    assert {rolled, bath} <= set(tools.citable) and walked not in json.dumps(result) and walked not in tools.citable
    # A local day, not a UTC one: 23:30 in Guam on the 20th stays the 20th.
    october = await run(baby_api, tools, "milestones", child_id=None, from_date="2026-10-01", to_date="2026-10-31")
    assert [item["record_id"] for item in october["milestones"]] == [rolled]
    assert await run(baby_api, tools, "milestones", child_id=None, from_date="2026-10-31", to_date="2026-10-01") == {"error": "invalid_arguments"}
    assert await run(baby_api, tools, "milestones", child_id=bea, from_date=None, to_date=None) == {"error": NOT_THIS_CHILD}
    empty = await run(baby_api, tools, "milestones", child_id=None, from_date="2026-11-01", to_date="2026-11-30")
    assert empty["status"] == NONE_LOGGED and empty["milestones"] == [] and "never that it hasn't" in empty["coverage"]


@needs_database
async def test_care_reads_through_ask_never_send_a_sibling_unassigned_or_labor_entry(baby_api, family, stub):  # noqa: F811
    home, c = await a_family(baby_api, family), baby_api.client
    shared = records.headers(family)
    baby_api.settings.baby_new_kinds_enabled = True
    await add(baby_api, shared, kind="milestone", title="ANA_FIRST", child_id=home.ana, occurred_at=ago(days=2), data={})
    await add(baby_api, shared, kind="milestone", title="BEA_SECRET", child_id=home.bea, occurred_at=ago(days=2), data={})
    await add(baby_api, shared, kind="feeding", title="Feed", child_id=home.bea, body="BEA_SECRET", occurred_at=ago(hours=1),
              data={"method": "bottle", "amount": 4, "unit": "oz"})
    stub.replies = [tool_call("latest_care", json.dumps({"child_id": None})),
                    tool_call("milestones", json.dumps({"child_id": None, "from_date": None, "to_date": None}), call_id="call_2"),
                    answered()]
    response = await ask(c, home.headers, QUESTION, ask_v2=True, child_id=home.ana)
    assert response.status_code == 200, response.text
    seen = provider_saw(stub)
    assert "ANA_FIRST" in seen and not any(word in seen for word in ("BEA_SECRET", "UNASSIGNED_SECRET", "LABOR_SECRET"))
    outputs = tool_outputs(stub)
    assert outputs[-1]["milestones"][0]["title"] == "ANA_FIRST"


INTERLEAVED = {"latest_care": {"child_id": None}, "care_stats": {"range": "24h", "from_date": None, "to_date": None, "child_id": None}}


@needs_database
@pytest.mark.parametrize("first", ["latest_care", "care_stats"])
async def test_a_bottle_corrected_between_two_reads_keeps_the_revision_first_read(baby_api, family, first):
    mine, shared, ana, _ = await siblings(baby_api, family)
    bottle = await add(baby_api, shared, kind="feeding", title="Bottle", child_id=ana, occurred_at=ago(hours=1),
                       data={"method": "bottle", "amount": 3, "unit": "oz"})
    tools = chosen(make_tools(personal=mine, family_on=True, question=QUESTION), ana, mine)
    second = next(name for name in INTERLEAVED if name != first)
    await run(baby_api, tools, first, **INTERLEAVED[first])
    # "Actually 4 oz" from the other phone, before the second read of the same turn.
    corrected = await baby_api.client.patch(f"{API}/records/{bottle}", headers=shared, json={
        "revision": 1, "data": {"method": "bottle", "amount": 4, "unit": "oz"}})
    assert corrected.status_code == 200, corrected.text
    after = await run(baby_api, tools, second, **INTERLEAVED[second])
    assert (after["feeding"]["amount"] if second == "latest_care" else after["feeding"]["bottle_oz"]) == 4
    # The answer used 3 oz, so the save-time check must still compare against revision 1 and refuse.
    assert tools.tracked["records"][UUID(bottle)][2] == 1


@needs_database
async def test_day_log_keeps_the_revision_seen_before_its_totals_query(baby_api, family, monkeypatch):
    mine, shared, ana, _ = await siblings(baby_api, family)
    at = datetime.now(GUAM)
    bottle = await add(baby_api, shared, kind="feeding", title="Bottle", child_id=ana, occurred_at=at.isoformat(),
                       data={"method": "bottle", "amount": 3, "unit": "oz"})
    tools = chosen(make_tools(personal=mine, family_on=True, question=QUESTION), ana, mine)

    async def correct_then_count(*args, **kwargs):
        corrected = await baby_api.client.patch(f"{API}/records/{bottle}", headers=shared, json={
            "revision": 1, "data": {"method": "bottle", "amount": 4, "unit": "oz"}})
        assert corrected.status_code == 200, corrected.text
        return await care_stats(*args, **kwargs)

    monkeypatch.setattr(ask_tools, "care_stats", correct_then_count)
    result = await run(baby_api, tools, "day_log", date=at.date().isoformat(), child_id=None)
    assert result["entries"][0]["revision"] == 1
    assert tools.tracked["records"][UUID(bottle)][2] == 1


@pytest.mark.parametrize(("name", "extra"), [
    ("latest_care", {}), ("milestones", {}), ("care_stats", {"range": "7d"}),
])
async def test_selected_child_tools_never_accept_an_explicit_unassigned_lookup(name, extra):
    tools = make_tools(question="Show feeds and milestones")
    result = await tools.call(None, "owner", {"name": name, "arguments": json.dumps({"child_id": "none", **extra})})
    assert result == {"error": NOT_THIS_CHILD}


@needs_database
async def test_a_family_with_no_child_profile_reads_no_unassigned_care_through_ask(baby_api, family, stub):  # noqa: F811
    c, shared = baby_api.client, records.headers(family)
    mine, _ = await family_setup(baby_api)
    personal = records.headers(mine, generation=1)
    await consent(c, personal)
    baby_api.settings.baby_new_kinds_enabled = True
    loose = [
        await add(baby_api, shared, kind="feeding", title="UNASSIGNED_SECRET", body="UNASSIGNED_SECRET", occurred_at=ago(hours=1),
                  data={"method": "bottle", "amount": 4, "unit": "oz"}),
        await add(baby_api, personal, kind="diaper", title="Diaper", body="UNASSIGNED_SECRET", occurred_at=ago(hours=2), data={"type": "dirty"}),
        await add(baby_api, shared, kind="sleep", title="Sleep", occurred_at=ago(hours=3), data={}),
        await add(baby_api, shared, kind="milestone", title="UNASSIGNED_SECRET", occurred_at=ago(days=2), data={}),
    ]
    # Direct links must stop before even the question check sends a record ID.
    for v2 in (False, True):
        for identifier in loose:
            direct = await ask(c, personal, "Explain this", ask_v2=v2, record_id=identifier)
            assert direct.status_code == 404, direct.text
    assert not stub.sent and not stub.checks
    # The old path sends retrieved_records independently of the aggregate context pack.
    old = await ask(c, personal, "What do we know?", ask_v2=False)
    assert old.status_code == 200, old.text
    assert "chat/completions" in stub.urls[-1]
    assert "care_with_no_child" not in packs(stub)[0]
    assert "UNASSIGNED_SECRET" not in provider_saw(stub) and not any(key in provider_saw(stub) for key in loose)
    stub.sent.clear()
    today = datetime.now(GUAM).date().isoformat()
    stub.replies = [
        tool_call("latest_care", json.dumps({"child_id": None})),
        tool_call("milestones", json.dumps({"child_id": None, "from_date": None, "to_date": None}), call_id="call_2"),
        tool_call("care_stats", json.dumps({"range": "7d", "from_date": None, "to_date": None, "child_id": None}), call_id="call_3"),
        tool_call("day_log", json.dumps({"date": today, "child_id": None}), call_id="call_4"),
        tool_call("care_stats", json.dumps({"range": "7d", "from_date": None, "to_date": None, "child_id": "none"}), call_id="call_5"),
        answered(),
    ]
    response = await ask(c, personal, QUESTION, ask_v2=True)
    assert response.status_code == 200, response.text
    outputs = tool_outputs(stub)
    assert outputs[:3] == [{"error": NOT_THIS_CHILD}] * 3 and outputs[4] == {"error": NOT_THIS_CHILD}
    assert outputs[3]["totals"] is None and outputs[3]["entries"] == []
    seen = provider_saw(stub)
    assert "UNASSIGNED_SECRET" not in seen and not any(identifier in seen for identifier in loose)
    # Nor before the first tool call: the 4 oz bottle nobody was given is not in what the model starts with.
    pack = packs(stub)[0]
    assert pack["children"] == [] and "care_with_no_child" not in pack and "oz" not in json.dumps(pack)
    tools = make_tools(personal=mine, family_on=True, question=QUESTION)
    assert (await run(baby_api, tools, "search_saved", query="firsts"))["entries"] == []
    for identifier in loose:
        assert await run(baby_api, tools, "open_entry", record_id=identifier) == {"error": "not_found"}
    assert not tools.citable


@needs_database
@pytest.mark.parametrize("v2", [False, True])
async def test_no_profile_family_followup_drops_unverified_old_answers(baby_api, family, stub, v2):  # noqa: F811
    from sqlalchemy import select

    from app.domains.baby.ask_child import CHILD_SCOPE_KEY, HISTORY_RECORDS
    from app.domains.baby.models import BabyMessage

    mine, _ = await family_setup(baby_api)
    headers = records.headers(mine, generation=1)
    await consent(baby_api.client, headers)
    first = await ask(baby_api.client, headers, "What do we know?", ask_v2=v2)
    conversation = first.json()["conversation_id"]
    async with baby_api.sessions() as db:
        answer = await db.scalar(select(BabyMessage).where(
            BabyMessage.conversation_id == UUID(conversation), BabyMessage.role == "assistant"))
        assert answer.content[CHILD_SCOPE_KEY] == "unscoped"
        old = {key: value for key, value in answer.content.items() if key not in (CHILD_SCOPE_KEY, HISTORY_RECORDS)}
        answer.content = {**old, "message": "OLD_UNASSIGNED_FEED"}
        await db.commit()
    for question in ("Anything else about bedtime?", "And then?"):
        stub.sent.clear()
        reply = await ask(baby_api.client, headers, question, conversation_id=conversation, ask_v2=v2)
        assert reply.status_code == 200, reply.text
        assert "OLD_UNASSIGNED_FEED" not in json.dumps(stub.sent)
    assert "Anything else about bedtime?" in json.dumps(stub.sent)


@needs_database
@pytest.mark.parametrize(("question", "v2", "care"), [
    ("Her first smile?", True, False),
    ("How much did she drink today?", True, True),
    # The old path has no tools to match, so its care stays as it was.
    ("Her first smile?", False, True),
], ids=["v2_milestone", "v2_care", "old_path"])
async def test_the_first_context_has_only_the_care_the_question_may_read(baby_api, family, stub, question, v2, care):  # noqa: F811
    home = await a_family(baby_api, family)
    await add(baby_api, records.headers(family), kind="feeding", title="Feed", child_id=home.ana, occurred_at=ago(),
              data={"method": "bottle", "amount": 4, "unit": "oz"})
    response = await ask(baby_api.client, home.headers, question, ask_v2=v2, child_id=home.ana)
    assert response.status_code == 200, response.text
    pack = packs(stub)[0]
    [ana] = pack["children"]
    assert ana["name"] == "Ana" and "care_with_no_child" not in pack
    if care:
        assert ana["last_feed"]["amount"] == 4 and ana["today_totals"]["feeding"]["bottle_oz"] == 4
    else:
        assert "last_feed" not in ana and "today_totals" not in ana


@needs_database
@pytest.mark.parametrize(("v2", "second_read"), [(True, "totals"), (False, "totals"), (False, "retrieve")])
async def test_a_bottle_corrected_while_the_first_context_is_read_discards_that_answer(
        baby_api, family, stub, monkeypatch, v2, second_read):  # noqa: F811
    from app.domains.baby import chat

    home = await a_family(baby_api, family)
    shared = records.headers(family)
    bottle = await add(baby_api, shared, kind="feeding", title="Bottle", child_id=home.ana, occurred_at=ago(),
                       data={"method": "bottle", "amount": 3, "unit": "oz"})
    name = {"totals": "care_stats", "retrieve": "retrieve"}[second_read]
    real, corrections = getattr(chat, name), []

    async def corrected_first(*args, **kwargs):
        # last_feed has read revision 1. Another phone saves "actually 4 oz" before this read, once.
        if not corrections:
            # A nested request by the same user would wait on Ask's own account lock.
            async with baby_api.sessions() as other:
                row = await other.get(BabyRecord, UUID(bottle), with_for_update={"nowait": True})
                assert row.revision == 1
                row.data = {**row.data, "amount": 4}
                row.revision += 1
                await other.commit()
            corrections.append(True)
        result = await real(*args, **kwargs)
        if second_read == "retrieve":
            assert any(row["id"] == bottle and row["revision"] == 2 for row in result[0])
        return result

    monkeypatch.setattr(chat, name, corrected_first)
    response = await ask(baby_api.client, home.headers, "How much was in her bottle today?", ask_v2=v2, child_id=home.ana)
    assert response.status_code == 200, response.text
    first, second = packs(stub)
    # The first answer was built on 3 oz, so the save-time check refused it; the retry read 4 oz throughout.
    assert first["children"][0]["last_feed"]["amount"] == 3
    assert second["children"][0]["last_feed"]["amount"] == 4
    assert second["children"][0]["today_totals"]["feeding"]["bottle_oz"] == 4
