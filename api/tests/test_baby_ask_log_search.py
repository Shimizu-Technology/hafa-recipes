"""Ask finds care logs by what was written on them, through the same scope as every other read."""

import json
from uuid import uuid4

import pytest

from app.domains.baby import ask_tools
from app.domains.baby.ask_child import Focus, needs_child
from app.domains.baby.ask_tools import NOT_AVAILABLE, TOOL_GUIDE, TOOLS, log_terms, permissions_for
from tests import test_baby_access as foundation
from tests import test_baby_family_records as records
from tests.test_baby_ask_care import chosen, packs, set_data
from tests.test_baby_ask_child import a_family, ask, provider_saw, tool_outputs
from tests.test_baby_ask_tools import HEADERS, OTHER, add, add_child, family_setup, make_tools, run
from tests.test_baby_ask_v2 import answered, stub, tool_call  # noqa: F401

baby_api, family, needs_database = foundation.baby_api, foundation.family, foundation.pytestmark
QUESTION = "When did Juniper first have Brandmil formula?"
BRAND_NOTE = "First time Brandmil Gentle for preemies. Hospital formula before this."
SECRETS = ("BEA_SECRET", "UNASSIGNED_SECRET", "LABOR_SECRET")


def bottle(child, at, body="", contents="formula"):
    return {"kind": "feeding", "title": "Bottle", "child_id": child, "occurred_at": at, "body": body,
            "data": {"method": "bottle", "amount": 2, "unit": "oz", "contents": contents}}


def day(number, hour=9):
    return f"2026-10-{number:02d}T{hour:02d}:30:00+10:00"


def ids(result):
    return [item["id"] for item in result["entries"]]


def offered(question):
    return {tool["name"] for tool in make_tools(question=question).request_fields(True)["tools"]}


async def search(baby_api, tools, query="Brandmil", order="oldest_first"):
    return await run(baby_api, tools, "search_logs", query=query, order=order)


@pytest.mark.parametrize(("question", "expected"), [
    # Her follow-up: logs can be searched by their words, with no care context and no child-level read.
    ("Isn't it saved in the notes?", {"saved", "log_notes"}),
    ("Summarize my tea post notes", {"saved"}),
    ("What did I note down?", {"saved", "journal", "log_notes"}),
    ("Are there any notes on her doctor visit?", {"saved", "appointments", "log_notes"}),
    ("What notes are on her shots?", {"saved", "shots", "log_notes"}),
    ("What notes are in my journal?", {"saved", "journal"}),
    # Saved reading with a time word is still about saved reading, unless it names a log too.
    ("Show my tea post notes from yesterday", {"saved"}),
    ("Summarize the videos I saved this week", {"saved"}),
    ("Show my tea post notes and yesterday's bottles", {"saved", "logs"}),
    (QUESTION, {"saved", "logs"}),
])
def test_a_question_about_notes_may_search_logs_and_nothing_more(question, expected):
    assert permissions_for(question) == expected
    tools = offered(question)
    assert ("search_logs" in tools) == bool(expected & {"logs", "log_notes"})
    if "logs" not in expected:
        # No day's logs, totals or latest care, and the first context gets no last_feed or today_totals (chat.py care=).
        assert not tools & {"day_log", "care_stats", "latest_care"}
    # With child reads off, a notes question is not one that has to name a child (the journal and a child's records are).
    if expected <= {"saved", "log_notes"}:
        assert not needs_child(question, ("Juniper", "Wren"))


def test_the_model_is_sent_to_log_notes_and_short_words_count():
    assert "search_logs" in TOOL_GUIDE and "oldest_first" in TOOL_GUIDE and "all_matches_shown" not in TOOL_GUIDE
    assert "Not care logs" not in TOOLS["search_saved"].schema["description"]
    # The medicine rules say not to restate an amount, so the tool doesn't offer one to find.
    assert "dose" not in TOOLS["search_logs"].schema["description"]
    assert log_terms("BP") == [] and "d3" in log_terms("D3 drops") and "a2" in log_terms("A2 formula")


@needs_database
async def test_a_bottle_note_naming_a_brand_is_found_with_its_date(baby_api):
    juniper = await add_child(baby_api, HEADERS, name="Juniper")
    await add(baby_api, HEADERS, **bottle(juniper, day(1), "Hospital formula"))
    first = await add(baby_api, HEADERS, **bottle(juniper, day(2), BRAND_NOTE))
    later = await add(baby_api, HEADERS, **bottle(juniper, day(3), "Brandmil again, took it well"))
    baby_api.settings.baby_new_kinds_enabled = True
    vitamin = await add(baby_api, HEADERS, kind="medicine", title="Medicine", child_id=juniper, occurred_at=day(3, 11),
                        data={"name": "Vitamin D3 drops", "dose": "1 mL"})
    await add(baby_api, OTHER, **bottle(None, day(1, 7), "Brandmil THEIRS_ONLY"))
    tools = make_tools(question=QUESTION)

    found = await search(baby_api, tools)
    assert ids(found) == [first, later] and found["all_shown"] and found["status"] == "matched"
    item = found["entries"][0]
    assert item["kind"] == "feeding" and item["occurred_at"].startswith("2026-10-02T09:30:00+10:00")
    assert item["matched_words"] == ["brandmil"] and "Brandmil Gentle" in item["excerpt"]
    assert first in tools.citable and tools.notes[first] == BRAND_NOTE and "THEIRS_ONLY" not in json.dumps(found)
    assert ids(await search(baby_api, tools, order="newest_first")) == [later, first]
    assert ids(await search(baby_api, tools, query="D3")) == [vitamin]
    assert await search(baby_api, tools, query="zzzz") == {
        "status": "none_matched", "order": "oldest_first", "entries": [], "all_shown": True}
    assert await search(baby_api, tools, query="BP") == {
        "status": "no_search_words", "order": "oldest_first", "entries": [], "all_shown": False}


@needs_database
async def test_the_first_mention_is_found_however_many_later_logs_match_more_words(baby_api):
    juniper = await add_child(baby_api, HEADERS, name="Juniper")
    started = await add(baby_api, HEADERS, **bottle(juniper, day(1), "Started Brandmil today"))
    for number in range(2, 16):
        await add(baby_api, HEADERS, **bottle(juniper, day(number), "Brandmil Gentle"))
    found = await search(baby_api, make_tools(question=QUESTION), query="Brandmil Gentle")
    # Matching more words never pushes the first mention down, or past the limit.
    assert ids(found)[0] == started and found["entries"][0]["matched_words"] == ["brandmil"]
    assert found["entries"][1]["matched_words"] == ["brandmil", "gentle"] and found["all_shown"] is False


@needs_database
async def test_a_rare_words_first_mention_comes_back_past_many_common_matches(baby_api):
    juniper = await add_child(baby_api, HEADERS, name="Juniper")
    for number in range(1, 15):
        await add(baby_api, HEADERS, **bottle(juniper, day(number), "Hospital bottle"))
    switched = await add(baby_api, HEADERS, **bottle(juniper, day(20), "Brandmil from today"))
    found = await search(baby_api, make_tools(question=QUESTION), query="Brandmil formula")
    # Every formula bottle matches "formula"; the one Brandmil log is still there, and says which words it matched.
    assert switched in ids(found) and found["entries"][-1]["matched_words"] == ["brandmil", "formula"]
    assert found["all_shown"] is False


async def common_then_rare(baby_api, body):
    juniper = await add_child(baby_api, HEADERS, name="Juniper")
    common = [await add(baby_api, HEADERS, **bottle(juniper, day(number), body)) for number in range(1, 15)]
    return common, await add(baby_api, HEADERS, **bottle(juniper, day(20), "Brandmil from today"))


@needs_database
async def test_trimming_to_fit_keeps_each_words_first_log(baby_api, monkeypatch):
    common, rare = await common_then_rare(baby_api, "Hospital bottle " + '"quoted" ' * 60)
    monkeypatch.setattr(ask_tools, "RESULT_CHARS", 2500)
    tools = make_tools(question=QUESTION)
    found = await search(baby_api, tools, query="Brandmil formula")
    # Excerpts shortened, logs no word needs dropped from the far end, and both words' first logs kept.
    assert {common[0], rare} <= set(ids(found)) and len(ids(found)) < 13
    assert "boundary_missing" not in found and found["all_shown"] is False
    assert ask_tools.output_chars(found) <= 2500 and all(len(item["excerpt"]) <= 100 for item in found["entries"])
    assert not set(common[1:]) - set(ids(found)) & set(tools.citable)


@needs_database
async def test_a_first_log_dropped_only_as_a_last_resort_is_named(baby_api, monkeypatch):
    common, rare = await common_then_rare(baby_api, "Hospital bottle")
    monkeypatch.setattr(ask_tools, "RESULT_CHARS", 700)
    found = await search(baby_api, make_tools(question=QUESTION), query="Brandmil formula")
    assert found["all_shown"] is False and found["boundary_missing"] == ["brandmil"] and rare not in ids(found)
    # The note fits too: adding it never pushes the result back over the limit.
    assert ask_tools.output_chars(found) <= 700
    assert "boundary_missing" in TOOL_GUIDE and "earliest (or latest) you can see" in TOOL_GUIDE


@needs_database
async def test_a_question_that_may_not_read_logs_cannot_search_them(baby_api):
    juniper = await add_child(baby_api, HEADERS, name="Juniper")
    note = await add(baby_api, HEADERS, **bottle(juniper, day(2), BRAND_NOTE))
    tools = make_tools(question="Summarize my tea post")
    assert await search(baby_api, tools) == {"error": NOT_AVAILABLE} and tools.citable == {}
    # A notes question searches and opens what it found, and reads no day's logs.
    notes = make_tools(question="Isn't it saved in the notes?")
    # A notes question opens a log only once search_logs has found it.
    assert await run(baby_api, notes, "open_entry", record_id=note) == {"error": NOT_AVAILABLE}
    assert ids(await search(baby_api, notes)) == [note]
    assert (await run(baby_api, notes, "open_entry", record_id=note))["id"] == note
    assert await run(baby_api, notes, "day_log", date="2026-10-02", child_id=None) == {"error": NOT_AVAILABLE}


@needs_database
@pytest.mark.parametrize(("arguments"), [{"query": "", "order": "oldest_first"}, {"query": "Brandmil", "order": "sideways"},
                                         {"query": "Brandmil"}])
async def test_bad_arguments_are_refused(baby_api, arguments):
    assert await run(baby_api, make_tools(question=QUESTION), "search_logs", **arguments) == {"error": "invalid_arguments"}


@needs_database
async def test_deleted_logs_events_and_hidden_ids_are_never_found(baby_api):
    baby_api.settings.baby_new_kinds_enabled = True
    juniper = await add_child(baby_api, HEADERS, name="Juniper")
    gone = await add(baby_api, HEADERS, **bottle(juniper, day(2), "Brandmil DELETED_WORDS"))
    deleted = await baby_api.client.delete(f"/api/v1/baby/records/{gone}", headers=HEADERS, params={"revision": 1})
    assert deleted.status_code == 204, deleted.text
    await add(baby_api, HEADERS, kind="event", title="Brandmil tasting EVENT_WORDS", occurred_at=day(3),
              data={"category": "other", "timezone": "Pacific/Guam", "all_day": False})
    kept = await add(baby_api, HEADERS, **bottle(juniper, day(4), "Brandmil kept"))
    hidden = "7c41f0e2d9b8"
    await set_data(baby_api, kept, attachment_ids=[f"00000000-0000-4000-8000-{hidden}"], from_bottle=f"aaaaaaaa-0000-4000-8000-{hidden}")
    tools = make_tools(question=QUESTION)
    found = await search(baby_api, tools)
    assert ids(found) == [kept] and "DELETED_WORDS" not in json.dumps(found) and "EVENT_WORDS" not in json.dumps(found)
    assert (await search(baby_api, tools, query=hidden))["entries"] == []


@needs_database
async def test_a_chat_about_a_saved_post_cannot_search_logs(baby_api):
    juniper = await add_child(baby_api, HEADERS, name="Juniper")
    await add(baby_api, HEADERS, **bottle(juniper, day(2), BRAND_NOTE))
    tools = make_tools(question=QUESTION)
    tools.focus = Focus(None, True, source_id=uuid4())
    assert await search(baby_api, tools) == {"error": NOT_AVAILABLE} and tools.citable == {}


@needs_database
async def test_only_the_child_in_focus_and_never_unassigned_or_labor(baby_api, family):
    home = await a_family(baby_api, family)
    shared = records.headers(family)
    ana_bottle = await add(baby_api, shared, **bottle(home.ana, day(2), "Brandmil for Ana"))
    await add(baby_api, shared, **bottle(home.bea, day(1), "Brandmil BEA_SECRET"))
    await add(baby_api, shared, **bottle(None, day(1, 7), "Brandmil UNASSIGNED_SECRET"))
    await add(baby_api, shared, kind="journal", title="Check", body="Brandmil LABOR_SECRET", child_id=home.ana,
              data={"birth_step": "check", "check": {"dilation_cm": 5}})
    tools = chosen(make_tools(personal=home.personal, family_on=True, question=QUESTION), home.ana, home.personal)
    found = await search(baby_api, tools)
    assert ids(found) == [ana_bottle] and not any(word in json.dumps(found) for word in SECRETS)


@needs_database
async def test_a_family_with_no_child_in_focus_reads_only_general_logs_nobody_was_given(baby_api, family):
    mine, _ = await family_setup(baby_api)
    shared = records.headers(family)
    baby_api.settings.baby_new_kinds_enabled = True
    loose = [
        await add(baby_api, shared, kind="medicine", title="Medicine", body="Brandmil MEDICINE_SECRET", occurred_at=day(1),
                  data={"name": "Brandmil drops"}),
        await add(baby_api, shared, kind="growth", title="Growth", body="Brandmil GROWTH_SECRET", occurred_at=day(2),
                  data={"weight": 3.1, "weight_unit": "kg"}),
        await add(baby_api, shared, kind="custom", title="Shot", body="Brandmil SHOT_SECRET", occurred_at=day(3),
                  data={"label": "Shot"}),
        await add(baby_api, shared, **bottle(None, day(4), "Brandmil UNASSIGNED_SECRET")),
    ]
    hers = await add(baby_api, records.headers(mine, generation=1), kind="custom", title="My weight",
                     body="Brandmil HER_OWN", occurred_at=day(5), data={"label": "My weight", "value": 60, "unit": "kg"})
    # No child profile yet, so nothing settles a child: the question is about nobody in particular.
    tools = make_tools(personal=mine, family_on=True, question=QUESTION)
    found = await search(baby_api, tools)
    assert ids(found) == [hers] and "SECRET" not in json.dumps(found)
    assert not set(loose) & set(tools.citable)
    # A question about notes can't open by id what its search kept out.
    notes = make_tools(personal=mine, family_on=True, question="Isn't it saved in the notes?")
    assert ids(await search(baby_api, notes)) == [hers]
    medicine, growth, _shot, feed = loose  # A custom log opens as saved content for any question, as it always has.
    for identifier in (medicine, growth, feed):
        assert await run(baby_api, notes, "open_entry", record_id=identifier) in ({"error": NOT_AVAILABLE}, {"error": "not_found"})
        assert identifier not in notes.citable
    assert (await run(baby_api, notes, "open_entry", record_id=hers))["id"] == hers


@needs_database
async def test_the_other_parents_private_logs_stay_theirs(baby_api, family):
    mine, theirs = await family_setup(baby_api)
    shared = records.headers(family)
    juniper = await add_child(baby_api, shared, name="Juniper")
    shared_bottle = await add(baby_api, shared, **bottle(juniper, day(2), "Brandmil shared"))
    baby_api.settings.baby_new_kinds_enabled = True
    await add(baby_api, records.headers(theirs, "other", 1), kind="custom", title="Blood pressure",
              body="Brandmil THEIR_PRIVATE", occurred_at=day(1), data={"label": "Blood pressure"})
    tools = chosen(make_tools(personal=mine, family_on=True, question=QUESTION), juniper, mine)
    found = await search(baby_api, tools)
    assert ids(found) == [shared_bottle] and "THEIR_PRIVATE" not in json.dumps(found)
    # Their own Ask still finds it, so the search did reach it and scope kept it out.
    own = make_tools("other", personal=theirs, family_on=True, question=QUESTION)
    assert "THEIR_PRIVATE" in json.dumps(await search(baby_api, own))


async def brandmil_family(baby_api, family):
    """a_family, with every log it keeps out naming the brand too."""
    home = await a_family(baby_api, family)
    shared = records.headers(family)
    await add(baby_api, shared, **bottle(home.bea, day(1), "Brandmil BEA_SECRET"))
    await add(baby_api, shared, **bottle(None, day(1, 7), "Brandmil UNASSIGNED_SECRET"))
    await add(baby_api, shared, kind="journal", title="Check", body="Brandmil LABOR_SECRET", child_id=home.ana,
              data={"birth_step": "check", "check": {"dilation_cm": 5}})
    return home, await add(baby_api, shared, **bottle(home.ana, day(2), BRAND_NOTE))


@needs_database
@pytest.mark.parametrize("question", ["When did she first have Brandmil formula?", "Isn't it saved in the notes?"])
async def test_ask_reads_the_note_and_gets_its_date(baby_api, family, stub, question):  # noqa: F811
    home, first = await brandmil_family(baby_api, family)
    stub.replies = [tool_call("search_logs", json.dumps({"query": "Brandmil", "order": "oldest_first"})),
                    answered("The earliest logged was October 2 at 9:30 AM.", citation_ids=[first])]
    response = await ask(baby_api.client, home.headers, question, ask_v2=True, child_id=home.ana)
    assert response.status_code == 200, response.text
    output = tool_outputs(stub)[0]
    assert ids(output) == [first] and output["entries"][0]["occurred_at"].startswith("2026-10-02T09:30")
    assert [citation["id"] for citation in response.json()["citations"]] == [first]
    assert not any(word in provider_saw(stub) for word in SECRETS)
    if question.startswith("Isn't"):
        # The notes follow-up starts with no care context: only what search_logs read.
        [ana] = packs(stub)[0]["children"]
        assert "last_feed" not in ana and "today_totals" not in ana
