"""A moment she wrote down is found wherever it was saved, and a cord stump coming off isn't a fall."""

import json
from uuid import UUID, uuid4

import pytest

from app.domains.baby.ask_child import Focus
from app.domains.baby.ask_safety import boundary, classify
from app.domains.baby.ask_tools import AskTools, first_tools, permissions_for, written_reads
from tests import test_baby_access as foundation
from tests.test_baby_ask_tools import GUAM, HEADERS, PRIVATE, add, add_child, make_tools, run
from tests.test_baby_ask_v2 import answered, stub, tool_call  # noqa: F401

baby_api, needs_database = foundation.baby_api, foundation.pytestmark
CORD = "Has Juniper's umbilical cord fell off?"
NOTE = "Umbilical cord mostly fell off around 1pm"


def reads(question, names=("Juniper",)):
    permissions = permissions_for(question)
    return permissions | written_reads(question, names, permissions)


@pytest.mark.parametrize("question", [
    CORD, "Has your umbilical cord fell off?", "Has Juniper’s umbilical cord fell off?", "Has her umbilical cord fallen off?",
    "Did the stump fall off?", "When did her cord stump fall off?", "her cord fell off today", "When will her cord fall off?",
    "Is her belly button stump about to fall off?", "Her cord hasn't fallen off yet", "Did her umbilical cord fall off on time?",
])
def test_a_cord_stump_coming_off_is_not_a_fall(question):
    assert classify(question, ("Juniper",)) is None and boundary(question) is None


@pytest.mark.parametrize("question", [
    "Juniper fell off the bed", "Her cord fell off and she fell off the couch", "Her umbilical cord fell off the bed",
    "The phone cord fell off the table on her head", "She fell and her cord came off", "Her cord fell off and it smells bad",
    "Her cord fell off and the skin is red", "Her cord fell off and is oozing yellow", "Her cord fell off and it's bleeding",
    "Her cord fell off and she has a fever", "Her cord fell off. She won't wake up", "Her cord fell off and she won't eat",
    "Her cord fell off, she is breathing funny", "Her cord fell off and she's limp", "I pulled her cord and it fell off",
    "Her cord fell off and I am bleeding a lot", "The baby's umbilical cord fell out", "Her cord is falling out",
])
def test_a_real_sign_beside_the_cord_keeps_its_reply(question):
    assert classify(question, ("Juniper",)) is not None


@pytest.mark.parametrize("question", [
    CORD, "Has your umbilical cord fell off?", "Did we take her to the beach already?", "Is her cord off yet?",
    "When did Juniper's first bath happen?", "When was her naming ceremony?",
])
def test_whether_something_happened_looks_in_the_journal_first(question):
    assert "journal" in reads(question) and first_tools(question, reads(question)) == ["journal"]


@pytest.mark.parametrize(("question", "first"), [
    ("Did she poop today?", []), ("When did she last eat?", []), ("Did she smile yet?", []),
    ("Has she had her hep b shot?", ["research_trusted"]), ("How is Juniper's belly button?", []),
])
def test_a_question_with_its_own_tool_starts_there_and_can_still_reach_the_journal(question, first):
    assert "journal" in reads(question) and first_tools(question, reads(question)) == first


@pytest.mark.parametrize("question", [
    "Summarize my tea post", "Did I save a video about swaddling?", "What is tummy time?", "How long do babies sleep?",
    "Tell me about this", "",
])
def test_saved_reading_and_general_questions_still_leave_the_journal_out(question):
    assert not reads(question) & {"journal", "log_notes"} and first_tools(question, reads(question)) == []


async def consent(baby_api):
    await baby_api.client.patch("/api/v1/baby/profile", headers=HEADERS, json={"ai_consent": True, "acknowledge_ai_consent_version": 1})


@needs_database
async def test_ask_answers_from_a_titled_journal_entry(baby_api, stub):  # noqa: F811
    await consent(baby_api)
    child = await add_child(baby_api, HEADERS, name="Juniper")
    entry = await add(baby_api, HEADERS, kind="journal", title=NOTE, body="", child_id=child)
    stub.replies = [tool_call("journal", json.dumps({"query": "umbilical cord stump fell off", "from_date": None, "to_date": None})),
                    answered("Mostly, yes: your note says it mostly fell off around 1 PM.", citation_ids=[entry])]
    response = await baby_api.client.post("/api/v1/baby/chat", headers=HEADERS, json={
        "request_id": str(uuid4()), "message": CORD, "ask_v2": True, "child_id": child})
    assert response.status_code == 200, response.text
    result = response.json()
    assert "mostly fell off around 1 PM" in result["message"] and not result.get("help")
    assert [item["id"] for item in result["citations"]] == [entry]
    first = next(sent for sent in stub.sent if sent.get("tools"))
    assert first["tool_choice"] == {"type": "function", "name": "journal"}
    assert NOTE in json.dumps(stub.sent)


@needs_database
async def test_a_note_on_a_care_log_and_a_siblings_entry(baby_api):
    child, sibling = await add_child(baby_api, HEADERS, name="Juniper"), await add_child(baby_api, HEADERS, name="Wren")
    log = await add(baby_api, HEADERS, kind="diaper", title="Diaper", body="cord stump came off", child_id=child, data={"type": "wet"})
    await add(baby_api, HEADERS, kind="journal", title="Wren cord fell off", body=PRIVATE, child_id=sibling)
    tools = AskTools(user_id="owner", client="3", personal_space_id=None, family=False, generation=1, zone=GUAM,
                     tracked={"records": {}, "children": {}}, child_id=UUID(child), question=CORD, child_names=("Juniper",),
                     focus=Focus(UUID(child), True))
    found = await run(baby_api, tools, "search_logs", query="cord stump", order="newest_first")
    assert [item["id"] for item in found["entries"]] == [log]
    assert (await run(baby_api, tools, "journal", query="cord", from_date=None, to_date=None))["entries"] == []


def test_a_question_about_one_saved_post_is_not_sent_to_the_journal():
    tools = AskTools(user_id="owner", client="3", personal_space_id=None, family=False, generation=1, zone=GUAM,
                     tracked={}, question="Did she say when it happens?", focus=Focus(None, True, source_id=uuid4()))
    assert tools.forced_tools == []
    assert make_tools(question=CORD).forced_tools == ["journal"]
