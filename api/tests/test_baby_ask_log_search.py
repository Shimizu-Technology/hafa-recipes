"""Ask finds care logs by what was written on them, through the same scope as every other read."""

import json

import pytest

from app.domains.baby.ask_tools import NOT_AVAILABLE, TOOL_GUIDE, TOOLS, permissions_for
from tests import test_baby_access as foundation
from tests import test_baby_family_records as records
from tests.test_baby_ask_care import chosen
from tests.test_baby_ask_child import a_family, ask, provider_saw, tool_outputs
from tests.test_baby_ask_tools import HEADERS, OTHER, add, add_child, family_setup, make_tools, run
from tests.test_baby_ask_v2 import answered, stub, tool_call  # noqa: F401

baby_api, family, pytestmark = foundation.baby_api, foundation.family, foundation.pytestmark
QUESTION = "When did Juniper first have Brandmil formula?"
BRAND_NOTE = "First time Brandmil Gentle for preemies. Hospital formula before this."


def bottle(child, at, body="", contents="formula"):
    return {"kind": "feeding", "title": "Bottle", "child_id": child, "occurred_at": at, "body": body,
            "data": {"method": "bottle", "amount": 2, "unit": "oz", "contents": contents}}


def ids(result):
    return [item["id"] for item in result["entries"]]


def test_a_question_about_notes_or_a_brand_can_search_logs():
    assert "logs" in permissions_for("Isn't it saved in the notes?")
    assert "logs" in permissions_for(QUESTION)
    offered = {tool["name"] for tool in make_tools(question=QUESTION).request_fields(True)["tools"]}
    assert "search_logs" in offered
    assert "search_logs" not in {tool["name"] for tool in make_tools(question="Summarize my tea post").request_fields(True)["tools"]}
    # The model is told notes live on care logs, and never that its search can't reach them.
    assert "search_logs" in TOOL_GUIDE and "oldest_first" in TOOL_GUIDE
    assert "Not care logs" not in TOOLS["search_saved"].schema["description"]


async def test_a_bottle_note_naming_a_brand_is_found_with_its_date_oldest_first(baby_api):
    juniper = await add_child(baby_api, HEADERS, name="Juniper")
    earlier = await add(baby_api, HEADERS, **bottle(juniper, "2026-11-01T08:00:00+10:00", "Hospital formula"))
    first = await add(baby_api, HEADERS, **bottle(juniper, "2026-11-02T09:30:00+10:00", BRAND_NOTE))
    later = await add(baby_api, HEADERS, **bottle(juniper, "2026-11-03T10:00:00+10:00", "Brandmil again, took it well"))
    baby_api.settings.baby_new_kinds_enabled = True
    await add(baby_api, HEADERS, kind="medicine", title="Medicine", child_id=juniper,
              occurred_at="2026-11-03T11:00:00+10:00", data={"name": "Vitamin drops", "dose": "1 mL"})
    await add(baby_api, OTHER, **bottle(None, "2026-10-01T08:00:00+10:00", "Brandmil THEIRS_ONLY"))
    tools = make_tools(question=QUESTION)

    found = await run(baby_api, tools, "search_logs", query="Brandmil", order="oldest_first")
    assert ids(found) == [first, later] and found["all_matches_shown"] and found["matched_words"]
    item = found["entries"][0]
    assert item["kind"] == "feeding" and item["occurred_at"].startswith("2026-11-02T09:30:00+10:00")
    assert "Brandmil Gentle" in item["excerpt"] and first in tools.citable and tools.notes[first] == BRAND_NOTE
    assert "THEIRS_ONLY" not in json.dumps(found)
    assert ids(await run(baby_api, tools, "search_logs", query="Brandmil", order="newest_first")) == [later, first]
    # More words matched comes first; a medicine is found by its name; nothing matching says so.
    assert ids(await run(baby_api, tools, "search_logs", query="hospital formula", order="oldest_first"))[:2] == [earlier, first]
    assert len(ids(await run(baby_api, tools, "search_logs", query="vitamin", order="oldest_first"))) == 1
    assert await run(baby_api, tools, "search_logs", query="zzzz", order="oldest_first") == {
        "matched_words": False, "order": "oldest_first", "entries": [], "all_matches_shown": True}


async def test_a_question_that_may_not_read_logs_cannot_search_them(baby_api):
    juniper = await add_child(baby_api, HEADERS, name="Juniper")
    await add(baby_api, HEADERS, **bottle(juniper, "2026-11-02T09:30:00+10:00", BRAND_NOTE))
    tools = make_tools(question="Summarize my tea post")
    assert await run(baby_api, tools, "search_logs", query="Brandmil", order="oldest_first") == {"error": NOT_AVAILABLE}
    assert tools.citable == {}


@pytest.mark.parametrize(("arguments"), [{"query": "", "order": "oldest_first"}, {"query": "Brandmil", "order": "sideways"},
                                         {"query": "Brandmil"}])
async def test_bad_arguments_are_refused(baby_api, arguments):
    assert await run(baby_api, make_tools(question=QUESTION), "search_logs", **arguments) == {"error": "invalid_arguments"}


async def test_only_the_child_in_focus_and_never_unassigned_or_labor(baby_api, family):
    home = await a_family(baby_api, family)
    shared = records.headers(family)
    ana_bottle = await add(baby_api, shared, **bottle(home.ana, "2026-11-02T09:30:00+10:00", "Brandmil for Ana"))
    await add(baby_api, shared, **bottle(home.bea, "2026-11-01T09:30:00+10:00", "Brandmil BEA_SECRET"))
    await add(baby_api, shared, **bottle(None, "2026-10-30T09:30:00+10:00", "Brandmil UNASSIGNED_SECRET"))
    await add(baby_api, shared, kind="journal", title="Check", body="Brandmil LABOR_SECRET", child_id=home.ana,
              data={"birth_step": "check", "check": {"dilation_cm": 5}})
    tools = chosen(make_tools(personal=home.personal, family_on=True, question=QUESTION), home.ana, home.personal)
    found = await run(baby_api, tools, "search_logs", query="Brandmil", order="oldest_first")
    assert ids(found) == [ana_bottle]
    assert not any(word in json.dumps(found) for word in ("BEA_SECRET", "UNASSIGNED_SECRET", "LABOR_SECRET"))
    # With no child in focus in a family, logs nobody was given stay out too.
    unscoped = make_tools(personal=home.personal, family_on=True, question=QUESTION)
    assert "UNASSIGNED_SECRET" not in json.dumps(await run(baby_api, unscoped, "search_logs", query="Brandmil", order="oldest_first"))


async def test_the_other_parents_private_logs_stay_theirs(baby_api, family):
    mine, theirs = await family_setup(baby_api)
    shared = records.headers(family)
    juniper = await add_child(baby_api, shared, name="Juniper")
    shared_bottle = await add(baby_api, shared, **bottle(juniper, "2026-11-02T09:30:00+10:00", "Brandmil shared"))
    baby_api.settings.baby_new_kinds_enabled = True
    await add(baby_api, records.headers(theirs, "other", 1), kind="custom", title="Blood pressure",
              body="Brandmil THEIR_PRIVATE", occurred_at="2026-11-01T09:30:00+10:00", data={"label": "Blood pressure"})
    tools = chosen(make_tools(personal=mine, family_on=True, question=QUESTION), juniper, mine)
    found = await run(baby_api, tools, "search_logs", query="Brandmil", order="oldest_first")
    assert ids(found) == [shared_bottle] and "THEIR_PRIVATE" not in json.dumps(found)
    # Their own Ask still finds it, so the search did reach it and scope kept it out.
    own = make_tools("other", personal=theirs, family_on=True, question=QUESTION)
    assert "THEIR_PRIVATE" in json.dumps(await run(baby_api, own, "search_logs", query="Brandmil", order="oldest_first"))


async def test_ask_reads_the_note_and_gets_its_date(baby_api, family, stub):  # noqa: F811
    home = await a_family(baby_api, family)
    first = await add(baby_api, records.headers(family), **bottle(home.ana, "2026-11-02T09:30:00+10:00", BRAND_NOTE))
    stub.replies = [tool_call("search_logs", json.dumps({"query": "Brandmil", "order": "oldest_first"})),
                    answered("Ana first had Brandmil on November 2 at 9:30 AM.", citation_ids=[first])]
    response = await ask(baby_api.client, home.headers, "When did she first have Brandmil formula?", ask_v2=True, child_id=home.ana)
    assert response.status_code == 200, response.text
    output = tool_outputs(stub)[0]
    assert ids(output) == [first] and output["entries"][0]["occurred_at"].startswith("2026-11-02T09:30")
    assert [citation["id"] for citation in response.json()["citations"]] == [first]
    assert not any(word in provider_saw(stub) for word in ("BEA_SECRET", "UNASSIGNED_SECRET", "LABOR_SECRET"))
