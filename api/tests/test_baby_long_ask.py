"""Full-length Ask, with synthetic text and a mocked provider."""

import json
import time
from types import SimpleNamespace
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.domains.baby import ask_format, ask_safety, budget, chat
from app.domains.baby.ask_research import clean_query
from app.domains.baby.schemas import ASK_MAX_QUESTION_CHARS, ChatRequest, ask_json_size
from tests import test_baby_ask_v2 as v2
from tests import test_baby_integration as integration

baby_api, stub = v2.baby_api, v2.stub
PATH = "/api/v1/baby"
NARRATIVE = "Juniper's toy basket is beside the window. "


def question_with_tail(tail):
    count = ASK_MAX_QUESTION_CHARS - len(tail)
    return (NARRATIVE * (count // len(NARRATIVE) + 1))[:count - 2] + ". " + tail


def test_length_history_and_budget():
    text = question_with_tail("Where did I leave the blue basket?")
    request = ChatRequest(message=text)
    assert len(request.message) == 60_000 and request.message == text
    with pytest.raises(ValidationError):
        ChatRequest(message=text + "x")
    with pytest.raises(ValidationError):
        ChatRequest(message="🙂" * 60_000)

    def turn(role, content):
        return SimpleNamespace(role=role, content=content)

    last = turn("user", {"message": text})
    reply = turn("assistant", {"message": "The blue basket is by the window.", chat.LABOR_SAFE_HISTORY_KEY: True})
    private = turn("assistant", {"message": "Unverified context"})
    earlier = turn("user", {"message": "A much older question. " * 4000})
    history = chat.model_history([reply, private, last, earlier], question="What color was it?")
    assert history == [{"role": "user", "message": text}, {"role": "assistant", "message": reply.content["message"]}]
    assert ask_json_size(history) < 140_000

    same = request.model_copy(update={"message": text[:-1] + "."})
    assert chat.question_identity(request) != chat.question_identity(same)
    short = budget.ask_upper_bound(budget.AskCall("gpt-6-luna", 2000, 8000))
    full = budget.ask_upper_bound(budget.AskCall("gpt-6-luna", ask_json_size([text, history]), 8000))
    assert short < full < budget.OWNER_DAILY_CAP


def test_health_checks_read_the_tail_and_unpunctuated_runs():
    urgent = question_with_tail("My baby is not breathing.")
    assert ask_safety.classify(urgent, ("Juniper",)).message == ask_safety.MESSAGES[ask_safety.BABY_EMERGENCY]
    unpunctuated = "packing for a trip " * 2900 + "my baby is not breathing"
    assert ask_safety.classify(unpunctuated, ("Juniper",)).message == ask_safety.MESSAGES[ask_safety.BABY_EMERGENCY]
    earlier_lookup = "What did I log? "
    dose = earlier_lookup + question_with_tail("How much ibuprofen should I give?")[len(earlier_lookup):]
    assert ask_safety.boundary(dose) == ask_safety.DOSE_REFUSAL
    diagnosis = question_with_tail("Could this be eczema?")
    assert ask_safety.boundary(diagnosis) == ask_safety.DIAGNOSIS_REFUSAL
    movement = question_with_tail("What are fetal movements at the end of pregnancy?")
    assert ask_safety.unsafe_output(movement, "The baby moves less because there is less room.") == ask_safety.MOVEMENT_WARNING


def test_long_research_uses_a_clean_bounded_question():
    query = question_with_tail("How can Juniper establish a bedtime routine?")
    assert clean_query(query, names=("Juniper",)) == "How can establish a bedtime routine?"
    assert clean_query(NARRATIVE * 1500, names=("Juniper",)) is None
    assert clean_query("How can I establish a bedtime routine?") == "How can I establish a bedtime routine?"


def test_maximum_length_plain_text_checks_finish_promptly():
    # Repeated reference-like text and a long unpunctuated clause exercise the saved-ref and safety parsers.
    question = ("[S1] look up a saved note " * 2500)[:ASK_MAX_QUESTION_CHARS]
    start = time.monotonic()
    ask_safety.classify(question)
    ask_safety.boundary(question)
    ask_safety.unsafe_output(question, "I found a saved note.")
    assert "[S1]" not in ask_format.without_live_refs(question)
    assert time.monotonic() - start < 5


@integration.pytestmark
async def test_v2_checks_stores_replays_and_remembers_full_question(baby_api, stub):
    await v2.enable(baby_api)
    c = baby_api.client
    bootstrap = await c.get(PATH + "/bootstrap")
    assert bootstrap.json()["ask"] == {"max_question_chars": 60_000}
    question = question_with_tail("Where is the blue basket?")
    request_id = str(uuid4())
    body = {"request_id": request_id, "message": question, "ask_v2": True}
    stub.replies = [v2.answered("The blue basket is beside the window."), v2.answered("It was blue.")]

    result = await c.post(PATH + "/chat", headers=v2.HEADERS, json=body)
    assert result.status_code == 200, result.text
    conversation = result.json()["conversation_id"]
    assert json.loads(stub.sent[0]["input"][0]["content"])["question"] == question
    assert [json.loads(check["input"][0]["content"])["question"] for check in stub.checks] == [question, question]
    saved = (await c.get(f"{PATH}/conversations/{conversation}", headers=v2.HEADERS)).json()
    assert saved["messages"][0]["content"] == question

    assert (await c.post(PATH + "/chat", headers=v2.HEADERS, json=body)).json() == result.json()
    assert (await c.post(PATH + "/chat", headers=v2.HEADERS,
                         json={**body, "message": question[:-1] + "."})).status_code == 409
    assert len(stub.sent) == 1
    followup = await c.post(PATH + "/chat", headers=v2.HEADERS, json={
        "conversation_id": conversation, "message": "What color was it?", "ask_v2": True,
    })
    assert followup.status_code == 200, followup.text
    assert {"role": "user", "message": question} in json.loads(stub.sent[-1]["input"][0]["content"])["recent_conversation"]
