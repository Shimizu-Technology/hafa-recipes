"""A moment she wrote down is found wherever it was saved, and a cord stump coming off isn't a fall."""

import json
from uuid import UUID, uuid4

import pytest

from app.domains.baby.ask_child import Focus, needs_child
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
    "Is her belly button stump about to fall off?", "Has her belly button thing fallen off yet?",
    "Umbilical cord mostly fell off around 1pm", "Did I note that her cord fell off?", "her cord stump fell off 2 days ago", "Her cord hasn't fallen off yet", "Did her umbilical cord fall off on time?",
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
    # Signs no list would hold, slips of spelling, pregnancy, other cords and a second person: one extra word is enough.
    "I'm 38 weeks pregnant and my baby's umbilical cord fell off", "My baby is not born yet and the umbilical cord fell off",
    "Her umbilical cord fell off and there is puss", "her cord fell off theres puss and shes not nursing",
    "Her cord fell off and it's swolen", "Her umbilical cord fell off and there is blod on her onesie",
    "Her umbilical cord fell off and it keeps soaking her diaper", "Her cord fell off and there is a granuloma",
    "Her cord fell off and her belly button is weeping", "Her umbilical cord fell off when my toddler tugged on it",
    "Her umbilical cord fell off and she is only 2 days old", "I dropped Juniper and her umbilical cord fell off",
    "Her baby monitor cord fell off and choked her", "The lamp cord fell off onto Juniper", "Her cord fell off and she is gone",
    "Her umbilical cord fell off and my stitches opened", "Her umbilical cord fell off and my bp is 155/98",
    "Her cord fell off and she fell off", "Her cord fell off and she is still",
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
    ("Did I log anything for her yesterday?", []), ("When is it safe to stop swaddling her?", []),
])
def test_a_question_with_its_own_tool_starts_there_and_can_still_reach_the_journal(question, first):
    assert "journal" in reads(question) and first_tools(question, reads(question)) == first


@pytest.mark.parametrize("question", [
    "Summarize my tea post", "Did I save a video about swaddling?", "What is tummy time?", "How long do babies sleep?",
    "Tell me about this", "Give me the whole of my saved sleep training plan, start to finish.", "Did I save anything about swaddling?",
    "When is it safe to give honey?", "When is the umbilical cord supposed to fall off?", "Can babies have water yet?",
    "Did the FDA recall any pacifiers?", "Did anything happen today?", "",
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


def tools_for(question, focus, **fields):
    return AskTools(user_id="owner", client="3", personal_space_id=None, family=False, generation=1, zone=GUAM,
                    tracked={}, question=question, focus=focus, child_names=("Juniper",), **fields)


def test_a_question_about_one_saved_post_is_not_offered_the_journal():
    tools = tools_for("Did she say when it happens?", Focus(None, True, source_id=uuid4()))
    assert tools.forced_tools == [] and not tools.permissions & {"journal", "log_notes"}
    assert make_tools(question=CORD).forced_tools == ["journal"]


def test_with_an_entry_open_only_naming_the_baby_reaches_further_and_the_entry_is_read_first():
    child = Focus(uuid4(), True)
    assert not tools_for("Did I already do this?", child, focus_id=uuid4()).permissions & {"journal", "log_notes"}
    about_her = tools_for(CORD, child, focus_id=uuid4())
    assert "journal" in about_her.permissions and about_her.forced_tools == []


def test_with_several_children_and_none_readable_ask_says_so_and_reads_nothing_more():
    assert needs_child("Has her umbilical cord fallen off?", ("Ana", "Bea"))
    assert not needs_child("What is tummy time?", ("Ana", "Bea"))
    assert not tools_for(CORD, Focus(None, True)).permissions & {"journal", "log_notes"}
