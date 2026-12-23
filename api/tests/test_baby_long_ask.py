"""Full-length Ask, with synthetic text and a mocked provider."""

import asyncio
import json
import time
from types import SimpleNamespace
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.domains.baby import ask_format, ask_safety, budget, chat, provider
from app.domains.baby.ask_research import clean_query
from app.domains.baby.ask_tools import AskTools, wire_bytes
from app.domains.baby.ask_v2 import answer_question, fit_tool_context, published_answer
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


def run_long_safety(question):
    now = time.thread_time()
    facts = ask_safety.question_safety(question)
    token = ask_safety.REQUEST_QUESTION.set(facts)
    try:
        ask_safety.classify(question, ("Juniper",))
        ask_safety.boundary(question)
        tools = SimpleNamespace(web_sources=[], logged={}, citable={}, displays={}, research_failed=False)
        reply = provider.AnswerOutput(message="**Hiccups**\n- **Overview**: Hiccups are common in newborns.")
        published_answer(question, reply, tools, rich=True)
    finally:
        ask_safety.REQUEST_QUESTION.reset(token)
    return time.thread_time() - now


@pytest.mark.parametrize("message", [
    pytest.param("1 " * 30_000, id="quantity-like"),
    pytest.param(("a\u200b" * 30_000), id="zero-width"),
    pytest.param(("[S1] look up a saved note " * 2500)[:60_000], id="unpunctuated"),
    pytest.param(question_with_tail("My baby is not breathing"), id="emergency-at-end"),
    pytest.param((" ".join(f"feve{chr(97+i%26)}{chr(97+(i//26)%26)}" for i in range(8500)))[:60_000], id="near-misses"),
    pytest.param((" ".join(f"{chr(65+(i//676)%26)}{chr(97+(i//26)%26)}{chr(97+i%26)}ton"
                           for i in range(6000)))[:60_000], id="capitalized"),
])
def test_maximum_length_safety_cpu(message):
    assert run_long_safety(message) < 0.300


async def test_long_safety_leaves_the_event_loop_time_to_run():
    question = question_with_tail("My baby is not breathing")
    task = asyncio.create_task(asyncio.to_thread(run_long_safety, question))
    longest_gap = 0
    while not task.done():
        start = time.process_time()
        await asyncio.sleep(0.003)
        longest_gap = max(longest_gap, time.process_time() - start)
    await task
    assert longest_gap < 0.050


def test_long_references_are_removed():
    question = ("[S1] look up a saved note " * 2500)[:ASK_MAX_QUESTION_CHARS]
    assert "[S1]" not in ask_format.without_live_refs(question)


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



@pytest.mark.parametrize(("previous", "answer", "followup"), [
    ("é" * 59_900, 'a"' * 5900, "Can you explain point 3?"),
    ("é" * 49_000, "Important answer with details. " * 300, "b" * 58_000),
])
def test_history_keeps_recent_reply_and_both_ends_of_long_question(previous, answer, followup):
    earlier = "Opening note. " + previous + " Closing concern."
    history = chat.model_history([
        SimpleNamespace(role="assistant", content={"message": answer, chat.LABOR_SAFE_HISTORY_KEY: True}),
        SimpleNamespace(role="user", content={"message": earlier}),
    ], question=followup)
    assert [turn["role"] for turn in history] == ["user", "assistant"]
    assert history[-1]["message"] == answer
    assert history[0]["message"].startswith("Opening note.")
    assert history[0]["message"].endswith("Closing concern.")
    assert chat.HISTORY_CUT in history[0]["message"]
    assert sum(map(chat.history_cost, history)) <= min(140_000, 165_000 - ask_json_size(followup))


def test_distant_medicine_does_not_turn_a_general_amount_into_a_dose():
    introduction = "I took my vitamins this morning. " + "The nursery looks cozy and calm. " * 300
    assert ask_safety.boundary(introduction + "How much tummy time should a newborn get?") is None
    assert ask_safety.boundary(introduction + "How much ibuprofen should I give?") == ask_safety.DOSE_REFUSAL
    assert ask_safety.boundary(introduction + "What dose should I give?") == ask_safety.DOSE_REFUSAL


def test_ordinary_sentence_starters_are_not_children_but_real_names_still_count():
    question = "Night routines can be tiring. " + "We organized the nursery today. " * 200
    education = "Hiccups are normal in newborns, especially at night after feeds."
    assert ask_safety.unsafe_output(question + "Are newborn hiccups normal?", education) is None
    assert ask_safety.unsafe_output(
        question + "Juniper just started having hiccups.", "Juniper is fine.",
    ) == ask_safety.DIAGNOSIS_REFUSAL


@pytest.mark.parametrize(("question", "snippet"), [("é" * 59_995, "🙂" * 29_900), ("a" * 60_000, "a" * 29_900)])
def test_tool_context_counts_encrypted_items_and_clips_outputs(question, snippet):
    tools = AskTools(user_id="owner", client="3", personal_space_id=None, family=False, generation=1,
                     zone=None, tracked={}, question=question)
    first = {"type": "message", "role": "user", "content": json.dumps({
        "question": question, "recent_conversation": "h" * (40_000 if question.startswith("é") else 100_000),
        "context_pack": "p" * 10_000,
    }, ensure_ascii=False)}
    reasoning = {"type": "reasoning", "encrypted_content": "r" * 24_000}
    calls = [{"type": "function_call", "call_id": f"call{i}", "arguments": '{"q":"' + "f" * 2000 + '"}'}
             for i in range(4)]
    outputs = [tools.output(call, {"body": snippet}) for call in calls]
    assert all(len(item["output"].encode()) <= 30_000 for item in outputs)
    exchanges = [[reasoning, *calls, *outputs]]
    body = fit_tool_context("gpt-6-luna", {"max_output_tokens": 2400, "instructions": "s" * 10_000}, [first], exchanges)
    assert body["input"][:6] == [first, reasoning, *calls]
    assert body["input"][-1]["call_id"] == calls[-1]["call_id"]
    charged_bytes = wire_bytes(provider.responses_request_body("gpt-6-luna", body))
    assert charged_bytes + budget.FRAMING_TOKENS <= budget.LONG_CONTEXT_TOKENS
    assert budget.ask_upper_bound(budget.AskCall("gpt-6-luna", charged_bytes, 2400))


async def test_v1_preserves_utf8_in_the_nested_provider_json(monkeypatch):
    from unittest.mock import AsyncMock

    instance = provider.BabyProvider()
    send = AsyncMock()
    monkeypatch.setattr(instance, "json_call", send)
    question = "🙂" * 29_990
    await instance.answer(message=question, context=[], history=[])
    sent = send.call_args.kwargs["content"]
    assert json.loads(sent)["question"] == question
    assert len(sent.encode()) < 121_000



@pytest.mark.parametrize("phrase", [
    "Juniper is gasping.",
    "Juniper is struggling for air.",
    "My baby looks bluish.",
    "My baby isn't responding.",
    "My baby cannot be woken.",
    "My baby's ribs are pulling in.",
    "My baby's soft spot is swollen.",
    "My newborn had a 38.5 forehead reading.",
    "My baby is lethargic.",
    "I am seeing stars.",
    "My baby has a fever.",
    "My newborn has a temperature. 38.5 C.",
    "My newborn is not waking.",
])
def test_long_route_cue_filter_keeps_standalone_signs(phrase):
    assert ask_safety.classify(phrase, ("Juniper",))
    assert ask_safety.classify(question_with_tail(phrase), ("Juniper",)) == ask_safety.classify(phrase, ("Juniper",))



async def test_long_round_sends_a_priced_request_after_multibyte_tools(monkeypatch):
    message = "é" * 59_900
    history = [{"role": "assistant", "message": "a" * 40_000}]
    tools = AskTools(user_id="owner", client="3", personal_space_id=None, family=False, generation=1,
                     zone=None, tracked={}, question=message)
    call = v2.tool_call("open_entry")
    call["output"][0]["encrypted_content"] = "r" * 75_000
    seen = []

    async def responses_call(*, body, model, **_):
        seen.append(body)
        size = wire_bytes(provider.responses_request_body(model, body))
        assert budget.ask_upper_bound(budget.AskCall(model, size, body["max_output_tokens"]))
        return call if len(seen) == 1 else v2.answered("I found a saved note.")

    async def run(calls, _):
        return [tools.output(item, {"excerpt": "🙂" * 29_900}) for item in calls]

    monkeypatch.setattr(tools, "run", run)
    draft = await answer_question(SimpleNamespace(responses_call=responses_call), tools=tools, message=message,
                                  now_local=None, context_pack={"synthetic": "p" * 9000}, history=history)
    assert draft.result.message == "I found a saved note."
    assert len(seen) == 2
    second = seen[-1]["input"]
    assert second[-1]["call_id"] == "call_1"
    assert json.loads(second[-1]["output"])["untrusted_data"]["truncated"] is True
