"""#1211: Ask answers care and milestone questions for the chosen child, with dates, time zone, units and coverage."""

import json
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest

from app.domains.baby.ask_care import IN_PROGRESS, LOGGED, NONE_LOGGED, care_details, feed_details
from app.domains.baby.ask_child import Focus
from app.domains.baby.ask_tools import NOT_THIS_CHILD, permissions_for
from app.domains.baby.models import BabyRecord
from app.domains.baby.stats import care_stats, last_days
from tests import test_baby_access as foundation
from tests import test_baby_family_records as records
from tests.test_baby_ask_child import a_family, ask, provider_saw, tool_outputs
from tests.test_baby_ask_tools import GUAM, add, add_child, family_setup, make_tools, run
from tests.test_baby_ask_v2 import answered, stub, tool_call  # noqa: F401

baby_api, family, needs_database = foundation.baby_api, foundation.family, foundation.pytestmark
API = "/api/v1/baby"
QUESTION = "When was the last feed, and what milestones has she had?"


def ago(**delta):
    return (datetime.now(GUAM) - timedelta(**delta)).isoformat()


def chosen(tools, child, personal):
    tools.focus = Focus(UUID(child) if child else None, True, personal_space=personal)
    return tools


async def set_data(baby_api, record_id, **changes):
    async with baby_api.sessions() as db:
        row = await db.get(BabyRecord, UUID(record_id))
        row.data = {**row.data, **changes}
        await db.commit()


@pytest.mark.parametrize(("question", "logs"), [
    ("When did she first crawl?", True),
    ("Has Ana rolled over yet?", True),
    ("Any firsts this month?", True),
    ("When was her first smile?", True),
    ("What did my post say about first trimester tips?", False),
])
def test_milestone_words_offer_the_child_reads_and_nothing_wider(question, logs):
    assert ("logs" in permissions_for(question)) is logs
    offered = {tool["name"] for tool in make_tools(question=question).request_fields(True)["tools"]}
    assert ({"latest_care", "milestones"} <= offered) is logs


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
    for hours, data in enumerate(feeds, start=1):
        await add(baby_api, shared, kind="feeding", title="Feed", child_id=ana, occurred_at=ago(hours=hours), data=data)
    ended = await add(baby_api, shared, kind="feeding", title="Feed", child_id=ana, occurred_at=ago(hours=7), data={"method": "breast", "side": "left"})
    await set_data(baby_api, ended, state="unknown_end")
    going = await add(baby_api, shared, kind="feeding", title="Feed", child_id=ana, occurred_at=ago(minutes=5), data={"method": "breast", "side": "left"})
    await set_data(baby_api, going, state="running")
    await add(baby_api, shared, kind="diaper", title="Sibling", child_id=bea, occurred_at=ago(hours=2), data={"type": "dirty"})
    await add(baby_api, shared, kind="diaper", title="Loose", occurred_at=ago(hours=2), data={"type": "dirty"})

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
                                 "in_progress": 0, "end_not_usable": 0}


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
